"""Commands of the sync: python -m garmin_sync <command>. The configuration is the .env of the project (settings.py).

  connect         Garmin login with the mail and password of the .env, asking for the MFA code if Garmin wants it
  run             reads the last days from Garmin and uploads them to the web (logs in by itself when needed)
  netlify         gives Netlify its own access to Garmin (it reads it every 15 min, without this PC) and the history
  status          what is configured and the last run
  disconnect      deletes the Garmin tokens
  install-task    runs `run` every 15 minutes (Windows Task Scheduler)
  uninstall-task  removes that task
"""

import argparse
import getpass
import logging
import subprocess
import sys
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path

from . import config, settings
from .garmin import GarminAccount, GarminError, no_mfa_prompt
from .keystore import SecretStore
from .store import StateStore
from .uploader import UploadError, upload, upload_tokens

log = logging.getLogger("garmin_sync")


def ask_mfa() -> str:
    return input("Código de verificación de Garmin: ").strip()


def interactive() -> bool:
    # pythonw (the scheduled task) has no console: nobody can type the MFA code
    return sys.stdin is not None and sys.stdin.isatty()


class Context:
    """.env, store, keys and Garmin account; replaceable in the tests."""

    def __init__(self, env_file: Path | None = None, data_dir: Path | None = None, keyring_service: str | None = None, garmin_factory=None, post=None):
        self.settings = settings.load(env_file or config.ENV_FILE)
        self.data_dir = data_dir or config.DATA_DIR
        self.store = StateStore(self.data_dir / "state.json")
        self.secrets = SecretStore(keyring_service or config.KEYRING_SERVICE)
        self.garmin = GarminAccount(self.store, self.secrets.fernet(), factory=garmin_factory)
        self.post = post


def setup_logging(data_dir: Path) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(data_dir / "sync.log", maxBytes=1_000_000, backupCount=3, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(handler)
    log.setLevel(logging.INFO)


# ------------------------------------------------------------------ commands


def cmd_connect(ctx: Context, prompt_mfa=None) -> int:
    """Login now with the .env (asks for what is missing there), to type the MFA code when Garmin asks for it."""
    email = ctx.settings.mail or input("Email de Garmin: ").strip()
    password = ctx.settings.password or getpass.getpass("Contraseña de Garmin (no se guarda): ")
    print(f"Entrando en Garmin como {email}…")

    try:
        name = ctx.garmin.connect(email, password, prompt_mfa or ask_mfa)
    except GarminError as error:
        print(error)
        return 1

    print(f"Garmin conectado{f': {name}' if name else ''}.")
    return 0


def cmd_run(ctx: Context, days: int | None = None, prompt_mfa=None) -> int:
    """The last `days` days; by default the history (HISTORY_DAYS) until it has been uploaded with the data of this
    version (HISTORY_VERSION), then DEFAULT_DAYS."""
    env = ctx.settings
    history = days is None and ctx.store.read().get("history_version") != config.HISTORY_VERSION
    days = max(1, min(days or (config.HISTORY_DAYS if history else config.DEFAULT_DAYS), config.MAX_DAYS))

    if not env.has_account:
        print(f"Falta el mail y la contraseña en {env.path}:\n  mail=tu-email@ejemplo.com\n  password=tu-contraseña")
        return 1

    if not env.web_password:
        print(f"Falta la contraseña de la web en {env.path}:\n  web_password=la-contraseña-para-entrar-en-la-web")
        return 1

    if days > config.DEFAULT_DAYS and interactive():
        print(f"Trayendo los últimos {days} días de Garmin; la primera vez tarda un poco…")

    started = datetime.now(timezone.utc).isoformat()
    try:
        records = ctx.garmin.fetch_days(days, env.mail, env.password, prompt_mfa or (ask_mfa if interactive() else no_mfa_prompt))
        secret = settings.derived_secret("sync", env.mail, env.web_password)
        # Oldest first: if an upload fails, the next run brings the history again
        for start in range(0, len(records), config.UPLOAD_DAYS):
            # The profile (the body the calories are estimated with) with the first upload
            upload(env.web, secret, records[start:start + config.UPLOAD_DAYS], post=ctx.post, profile=None if start else ctx.garmin.profile)
    except (GarminError, UploadError) as error:
        log.error("Sincronización fallida: %s", error)
        ctx.store.update(lambda current: current.__setitem__("last_run", {"at": started, "ok": False, "error": str(error)}))
        print(error)
        return 1

    today = records[-1]
    log.info("Sincronizados %d días; %s: %d pasos", len(records), today["date"], today["total"])

    def done(state: dict) -> None:
        state["last_run"] = {"at": started, "ok": True, "days": len(records)}
        state.pop("history_days", None)  # the marker of the first version
        if len(records) >= config.HISTORY_DAYS:
            state["history_version"] = config.HISTORY_VERSION

    ctx.store.update(done)
    print(f"Sincronizados {len(records)} días. {today['date']}: {today['total']:,} pasos.".replace(",", "."))
    return 0


def cmd_netlify(ctx: Context, prompt_mfa=None) -> int:
    """A Garmin login of its own for the web (its tokens, never the password) and the history of 90 days: from then on
    the web reads Garmin by itself, without this PC. Again only when the web says that Garmin cut its access."""
    env = ctx.settings
    if not env.has_account or not env.web_password:
        print(f"Faltan mail, password o web_password en {env.path}.")
        return 1
    if not env.web.startswith("https://"):
        print(f"Pon en {env.path} la dirección de tu web de Netlify:\n  web=https://tu-sitio.netlify.app")
        return 1

    try:
        tokens = ctx.garmin.new_tokens(env.mail, env.password, prompt_mfa or (ask_mfa if interactive() else no_mfa_prompt))
        upload_tokens(env.web, settings.derived_secret("sync", env.mail, env.web_password), tokens, post=ctx.post)
    except (GarminError, UploadError) as error:
        print(error)
        return 1

    print(f"{env.web} ya lee Garmin por su cuenta. Subiendo el histórico…")
    return cmd_run(ctx, days=config.HISTORY_DAYS, prompt_mfa=prompt_mfa)


def cmd_status(ctx: Context) -> int:
    env = ctx.settings
    garmin = ctx.garmin.status()
    last_run = ctx.store.read().get("last_run")

    if env.has_account:
        config_line = f"{env.path} ({env.mail})"
    elif env.path.exists():
        config_line = f"{env.path} (falta {'mail' if not env.mail else 'password'})"
    else:
        config_line = f"{env.path} (no existe)"

    if not garmin["connected"]:
        account = "sin conectar (se conecta solo en la primera sincronización)"
    elif garmin.get("name"):
        account = f"conectado ({garmin['name']})"
    else:
        account = "conectado"

    print(f".env:   {config_line}")
    print(f"Web:    {env.web}")
    print(f"Garmin: {account}")
    if last_run:
        print(f"Última: {last_run['at']} · {'OK' if last_run['ok'] else 'ERROR: ' + last_run.get('error', '')}")
    return 0


def cmd_disconnect(ctx: Context) -> int:
    ctx.garmin.disconnect()
    print("Garmin desconectado: tokens borrados.")
    return 0


def cmd_install_task() -> int:
    # pythonw: no console window every 15 minutes
    pythonw = Path(sys.executable).with_name("pythonw.exe")
    runner = config.SYNC_DIR / "run_sync.py"
    command = [
        "schtasks", "/Create", "/F",
        "/SC", "MINUTE", "/MO", str(config.TASK_MINUTES),
        "/TN", config.TASK_NAME,
        "/TR", f'"{pythonw}" "{runner}"',
    ]
    result = subprocess.run(command, capture_output=True, text=True)
    print(result.stdout.strip() or result.stderr.strip())
    return result.returncode


def cmd_uninstall_task() -> int:
    result = subprocess.run(["schtasks", "/Delete", "/F", "/TN", config.TASK_NAME], capture_output=True, text=True)
    print(result.stdout.strip() or result.stderr.strip())
    return result.returncode


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m garmin_sync", description="Sincroniza Garmin con la web.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("connect", help="login de Garmin con el .env (y el código de verificación si lo pide)")
    run = commands.add_parser("run", help="lee Garmin y sube los datos")
    run.add_argument(
        "--days", type=int, default=None,
        help=f"días hacia atrás (1-{config.MAX_DAYS}); por defecto {config.HISTORY_DAYS} la primera vez y {config.DEFAULT_DAYS} después",
    )
    commands.add_parser("netlify", help="da a la web de Netlify su propio acceso a Garmin y le sube el histórico")
    commands.add_parser("status", help="estado")
    commands.add_parser("disconnect", help="borra los tokens de Garmin")
    commands.add_parser("install-task", help=f"ejecuta run cada {config.TASK_MINUTES} min")
    commands.add_parser("uninstall-task", help="quita la tarea programada")
    args = parser.parse_args(argv)

    if args.command == "install-task":
        return cmd_install_task()
    if args.command == "uninstall-task":
        return cmd_uninstall_task()

    ctx = Context()
    setup_logging(ctx.data_dir)

    if args.command == "connect":
        return cmd_connect(ctx)
    if args.command == "run":
        return cmd_run(ctx, args.days)
    if args.command == "netlify":
        return cmd_netlify(ctx)
    if args.command == "status":
        return cmd_status(ctx)
    return cmd_disconnect(ctx)
