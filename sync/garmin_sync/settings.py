"""The .env of the project (garmin-tracker/.env, next to sync/ and web/): the only configuration.

    mail=tu-email-de-garmin@ejemplo.com
    password=tu-contraseña-de-garmin
    web_password=la-contraseña-de-la-web
    web=https://tu-sitio.netlify.app        optional: http://localhost:8888 when missing

The sync logs in to Garmin with mail and password: they never leave the PC. The web has its own login, mail and
web_password, and the key that signs each upload is derived from those on both sides (derived_secret, same as
deriveSecret of web/netlify/lib/crypto.ts), so there is nothing else to share.

Read like the dotenv of netlify dev: a value with # or spaces at the ends goes between quotes.
"""

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path

DEFAULT_WEB = "http://localhost:8888"

# Same parameters as web/netlify/lib/crypto.ts
_SCRYPT = {"n": 32768, "r": 8, "p": 1, "dklen": 32, "maxmem": 64 * 1024 * 1024}

_LINE = re.compile(r"^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$")


@dataclass(frozen=True)
class Settings:
    path: Path
    mail: str = ""
    password: str = ""
    # The password of the web login: also the source of the key that signs each upload (the Garmin one never leaves the PC)
    web_password: str = ""
    web: str = DEFAULT_WEB

    @property
    def has_account(self) -> bool:
        return bool(self.mail and self.password)


def parse_env(text: str) -> dict[str, str]:
    """KEY=value lines (keys in lowercase). Quoted values are kept as they are; unquoted ones end at #."""
    values = {}
    for line in text.splitlines():
        match = _LINE.match(line)
        if not match:
            continue
        key, value = match.group(1).lower(), match.group(2).strip()
        if value[:1] in ("'", '"', "`") and value.find(value[0], 1) > 0:
            quote = value[0]
            value = value[1:value.index(quote, 1)]
            if quote == '"':
                value = value.replace("\\n", "\n")
        else:
            value = value.split("#", 1)[0].strip()
        values[key] = value
    return values


def load(path: Path) -> Settings:
    values = parse_env(path.read_text(encoding="utf-8-sig")) if path.exists() else {}
    return Settings(
        path=path,
        mail=values.get("mail", "").strip(),
        password=values.get("password", ""),
        web_password=values.get("web_password", ""),
        web=values.get("web", "").strip() or DEFAULT_WEB,
    )


def derived_secret(purpose: str, mail: str, password: str) -> str:
    """A secret for one purpose ('sync', 'session') from the mail and the password, as hex. scrypt: slow to guess."""
    salt = f"garmin-tracker:{purpose}:{mail.strip().lower()}".encode("utf-8")
    return hashlib.scrypt(password.encode("utf-8"), salt=salt, **_SCRYPT).hex()
