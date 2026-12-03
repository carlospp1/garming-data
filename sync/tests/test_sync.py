"""Sync of the PC with a temporary .env, an in-memory keyring, a fake Garmin and a fake web (no real account nor site)."""

import json
from datetime import date, datetime, timedelta, timezone

import keyring
import pytest
from garminconnect import GarminConnectAuthenticationError
from keyring.backend import KeyringBackend

from garmin_sync import cli
from garmin_sync.garmin import walking_calories
from garmin_sync.settings import DEFAULT_WEB, derived_secret, load, parse_env
from garmin_sync.uploader import UploadError, signature, validate_site_url

MAIL = "yo@example.com"
GARMIN_PASSWORD = "garmin-ok-1234"
WEB_PASSWORD = "web-distinta-5678"
TOKENS = json.dumps({"di_token": "access-1", "di_refresh_token": "refresh-secret-1", "di_client_id": "client"})


class MemoryKeyring(KeyringBackend):
    priority = 1

    def __init__(self):
        super().__init__()
        self.values = {}

    def get_password(self, service, username):
        return self.values.get((service, username))

    def set_password(self, service, username, password):
        self.values[(service, username)] = password

    def delete_password(self, service, username):
        self.values.pop((service, username), None)


class FakeTokens:
    def __init__(self):
        self.value = None

    def dumps(self):
        return self.value


class FakeGarmin:
    """Like garminconnect: the saved tokens first; without them, or rejected, the mail and password."""

    mfa = False  # the account asks for the verification code
    expired = False
    refresh = False
    logins = 0

    def __init__(self, email=None, password=None, prompt_mfa=None, **kwargs):
        self.username = email
        self.password = password
        self.prompt_mfa = prompt_mfa
        self.client = FakeTokens()

    def login(self, tokenstore=None):
        if tokenstore and not FakeGarmin.expired:
            self.client.value = tokenstore
            if FakeGarmin.refresh:
                self.client.value = TOKENS.replace("access-1", "access-2")
            return None, None

        if not self.username or not self.password:
            raise GarminConnectAuthenticationError("Username and password are required")
        if (self.username, self.password) != (MAIL, GARMIN_PASSWORD):
            raise GarminConnectAuthenticationError("401")
        if FakeGarmin.mfa and self.prompt_mfa() != "123456":
            raise GarminConnectAuthenticationError("MFA")
        FakeGarmin.logins += 1
        FakeGarmin.expired = False
        self.client.value = TOKENS
        return None, None

    def get_full_name(self):
        return "Persona Test"

    def today(self):
        return date(2026, 12, 3)

    def now(self):
        return datetime(2026, 12, 3, 12, 0, tzinfo=timezone(timedelta(hours=1)))

    def get_daily_steps(self, start, end):
        return [{"calendarDate": "2026-12-02", "totalSteps": 9000, "stepGoal": 8000, "totalDistance": 7000}, {"calendarDate": "2026-12-03", "totalSteps": 4321, "stepGoal": 8000, "totalDistance": 3150}]

    def get_steps_data(self, cdate):
        return [
            {"startGMT": f"{cdate}T07:15:00.0", "steps": 500},
            {"startGMT": f"{cdate}T07:30:00.0", "steps": 0},
        ]

    def get_user_summary(self, cdate):
        if cdate == "2026-12-01":
            raise RuntimeError("sin resumen ese día")
        return {
            "activeKilocalories": 468.0,
            "totalKilocalories": 2729.0,
            "floorsAscended": 14.59449,
            "restingHeartRate": 50,
            "averageStressLevel": -1,  # Garmin: no data
            "bodyBatteryHighestValue": None,
            "privacyProtected": False,
            "displayName": "no-se-envia",
        }

    activities_fail = False
    profile = {"userData": {"weight": 92400.0, "height": 172.0, "gender": "MALE", "birthDate": "1996-01-01"}}

    def get_user_profile(self):
        return FakeGarmin.profile

    def get_activities_by_date(self, startdate, enddate):
        if FakeGarmin.activities_fail:
            raise RuntimeError("sin actividades")
        return [
            {"startTimeLocal": "2026-12-03 19:00:00", "activityType": {"typeKey": "strength_training"}, "calories": 300.0, "bmrCalories": 100.0},
            {"startTimeLocal": "2026-12-03 21:00:00", "activityType": {"typeKey": "treadmill_running"}, "calories": 150.0, "bmrCalories": 20.0, "steps": 1321},
            {"startTimeLocal": "2026-12-03 08:00:00", "activityType": {"typeKey": "walking"}, "calories": 120.0, "bmrCalories": 30.0},
            {"startTimeLocal": "2026-12-02 22:00:00", "activityType": {"typeKey": "breathwork"}, "calories": None, "bmrCalories": None},
        ]


class FakeResponse:
    def __init__(self, status=200, data=None):
        self.status_code = status
        self._data = data if data is not None else {"saved": 3}

    def json(self):
        return self._data


@pytest.fixture
def make_ctx(tmp_path):
    previous = keyring.get_keyring()
    keyring.set_keyring(MemoryKeyring())
    FakeGarmin.mfa = FakeGarmin.expired = FakeGarmin.refresh = FakeGarmin.activities_fail = False
    FakeGarmin.profile = {"userData": {"weight": 92400.0, "height": 172.0, "gender": "MALE", "birthDate": "1996-01-01"}}
    FakeGarmin.logins = 0

    def make(env_text=f"mail={MAIL}\npassword={GARMIN_PASSWORD}\nweb_password={WEB_PASSWORD}\nweb=https://mi-garmin.netlify.app\n"):
        env_file = tmp_path / ".env"
        env_file.write_text(env_text, encoding="utf-8")
        sent = []

        def post(url, data, headers, timeout):
            sent.append({"url": url, "body": data.decode("utf-8"), "headers": headers})
            return FakeResponse()

        context = cli.Context(env_file=env_file, data_dir=tmp_path / "data", keyring_service="garmin-sync-tests", garmin_factory=FakeGarmin, post=post)
        context.sent = sent
        return context

    yield make
    keyring.set_keyring(previous)


@pytest.fixture
def ctx(make_ctx):
    return make_ctx()


def no_mfa():
    raise AssertionError("no debería pedir el código")


# ------------------------------------------------------------------ .env and keys


def test_same_signature_as_the_web():
    # Same test vector as web/tests/api.test.ts
    assert signature("test-secret-0123456789-abcdefghijklmnop", "1764763200000", '{"days":[]}') == "bc7989409f04ce734b0eea03a11a44e65fc2a67981c8e7ff39cf4b090b57dc57"


def test_same_derived_keys_as_the_web():
    # Same test vectors as web/tests/api.test.ts: the mail without spaces nor capitals
    assert derived_secret("sync", " Yo@Example.com ", "una-clave-muy-larga-123") == "a0013cacd880f2915cf26d5186c4c7dc8c6b4e093b37ccbc038d6610600241d3"
    assert derived_secret("session", "yo@example.com", "una-clave-muy-larga-123") == "1ae35f19952edaccd0a097550d783f36d7e585be4620821daff6dab018b52958"


def test_env_file_like_dotenv():
    values = parse_env(
        "﻿# comentario\n"
        "MAIL = yo@example.com \n"
        "export password='con # y espacios '\n"
        'otra="a#b"\n'
        "sin_comillas=abc # comentario\n"
        "basura\n"
    )
    assert values == {"mail": "yo@example.com", "password": "con # y espacios ", "otra": "a#b", "sin_comillas": "abc"}


def test_web_defaults_to_netlify_dev(tmp_path):
    env_file = tmp_path / ".env"
    env_file.write_text(f"mail={MAIL}\npassword={GARMIN_PASSWORD}\n", encoding="utf-8")
    assert load(env_file).web == DEFAULT_WEB == "http://localhost:8888"
    assert load(tmp_path / "no-existe").has_account is False


def test_only_https_addresses():
    assert validate_site_url("https://mi-garmin.netlify.app/") == "https://mi-garmin.netlify.app"
    assert validate_site_url("http://localhost:8888") == "http://localhost:8888"
    for bad in ("http://mi-garmin.netlify.app", "ftp://x", "https://mi-garmin.netlify.app/api", "mi-garmin.netlify.app"):
        with pytest.raises(UploadError):
            validate_site_url(bad)


# ------------------------------------------------------------------ run


def test_run_logs_in_with_the_env_and_uploads_the_days_signed(ctx):
    assert cli.cmd_run(ctx, days=3, prompt_mfa=no_mfa) == 0

    (call,) = ctx.sent
    assert call["url"] == "https://mi-garmin.netlify.app/api/ingest"
    # Signed with the password of the web: the one of Garmin is not needed there
    secret = derived_secret("sync", MAIL, WEB_PASSWORD)
    assert call["headers"]["X-Sync-Signature"] == signature(secret, call["headers"]["X-Sync-Timestamp"], call["body"])
    assert GARMIN_PASSWORD not in call["body"] and WEB_PASSWORD not in call["body"]

    days = json.loads(call["body"])["days"]
    assert [day["date"] for day in days] == ["2026-12-01", "2026-12-02", "2026-12-03"]
    assert [day["total"] for day in days] == [0, 9000, 4321]
    assert days[-1]["intervals"] == [{"start": "08:15", "steps": 500}], "GMT to the user's time, empty intervals out"
    assert ctx.store.read()["last_run"]["ok"] is True
    assert ctx.garmin.status()["name"] == "Persona Test"


def test_without_the_web_password_nothing_is_uploaded(make_ctx):
    ctx = make_ctx(f"mail={MAIL}\npassword={GARMIN_PASSWORD}\n")
    assert cli.cmd_run(ctx, days=3, prompt_mfa=no_mfa) == 1
    assert ctx.sent == []


def test_the_first_run_brings_90_days_in_uploads_of_31_and_the_next_ones_3(ctx):
    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 0

    uploads = [json.loads(call["body"])["days"] for call in ctx.sent]
    assert [len(days) for days in uploads] == [31, 31, 28]
    dates = [day["date"] for days in uploads for day in days]
    assert dates[0] == "2026-09-05" and dates[-1] == "2026-12-03" and dates == sorted(dates)
    timestamps = [int(call["headers"]["X-Sync-Timestamp"]) for call in ctx.sent]
    assert timestamps == sorted(set(timestamps)), "each upload with a newer timestamp (the web rejects repeated ones)"

    ctx.sent.clear()
    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 0
    assert [len(json.loads(call["body"])["days"]) for call in ctx.sent] == [3]


def test_a_failed_history_is_tried_again(ctx):
    ctx.post = lambda url, data, headers, timeout: FakeResponse(500, {"detail": "caída"})
    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 1

    sent = []
    ctx.post = lambda url, data, headers, timeout: sent.append(data) or FakeResponse()
    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 0
    assert len(sent) == 3


def test_each_day_carries_the_daily_summary(ctx):
    assert cli.cmd_run(ctx, days=3, prompt_mfa=no_mfa) == 0

    days = json.loads(ctx.sent[0]["body"])["days"]
    # Only the known numeric fields, without Garmin's "no data" codes nor other fields
    assert days[-1]["summary"] == {"calories_active": 468.0, "calories_total": 2729.0, "floors": 14.6, "hr_resting": 50.0, "calories_workouts": 330.0, "calories_walking": 98.9}
    assert days[0]["summary"] == {}, "a day without summary keeps its steps"
    assert days[0]["total"] == 0 and days[1]["total"] == 9000


def test_the_active_calories_of_the_workouts_are_counted_apart(ctx):
    assert cli.cmd_run(ctx, days=3, prompt_mfa=no_mfa) == 0

    days = json.loads(ctx.sent[0]["body"])["days"]
    # Strength 300 - 100 and running 150 - 20; the walk is walking, breathwork has no calories
    assert days[-1]["summary"]["calories_workouts"] == 330.0
    assert days[1]["summary"]["calories_workouts"] == 0.0, "a day without workouts: all of its active calories are walking"


def test_the_calories_of_walking_come_from_the_steps_weight_and_height():
    # 15.294 steps at 1,72 m (0,714 m each) are 10,9 km; at 92,4 kg, 0,0005 kcal per kg and meter
    assert walking_calories(15294, 92.4, 172, True) == 504.4
    assert walking_calories(0, 92.4, 172, True) == 0
    assert walking_calories(10000, 60, 160, False) < walking_calories(10000, 60, 160, True) + 1


def test_the_running_steps_are_not_walking(ctx):
    assert cli.cmd_run(ctx, days=3, prompt_mfa=no_mfa) == 0
    days = json.loads(ctx.sent[0]["body"])["days"]
    # 4.321 steps of the day minus the 1.321 of the treadmill: 3.000
    assert days[-1]["summary"]["calories_walking"] == walking_calories(3000, 92.4, 172, True)
    assert days[1]["summary"]["calories_walking"] == walking_calories(9000, 92.4, 172, True)


def test_without_the_profile_the_walking_is_not_estimated(ctx):
    FakeGarmin.profile = {"userData": {"weight": None, "height": 172.0}}
    assert cli.cmd_run(ctx, days=3, prompt_mfa=no_mfa) == 0
    assert "calories_walking" not in json.loads(ctx.sent[0]["body"])["days"][-1]["summary"]


def test_without_the_activities_the_workouts_are_unknown(ctx):
    FakeGarmin.activities_fail = True
    assert cli.cmd_run(ctx, days=3, prompt_mfa=no_mfa) == 0

    days = json.loads(ctx.sent[0]["body"])["days"]
    assert "calories_workouts" not in days[-1]["summary"] and days[-1]["summary"]["calories_active"] == 468.0


def test_a_new_history_version_brings_the_90_days_again(ctx):
    ctx.store.update(lambda state: state.__setitem__("history_days", 90))  # synced with the first version

    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 0
    assert len(ctx.sent) == 3
    assert ctx.store.read()["history_version"] == cli.config.HISTORY_VERSION and "history_days" not in ctx.store.read()


def test_the_next_runs_use_the_saved_tokens(ctx):
    cli.cmd_run(ctx, prompt_mfa=no_mfa)
    cli.cmd_run(ctx, prompt_mfa=no_mfa)
    assert FakeGarmin.logins == 1


def test_only_encrypted_tokens_are_saved(ctx):
    cli.cmd_run(ctx, prompt_mfa=no_mfa)

    raw = (ctx.data_dir / "state.json").read_text(encoding="utf-8")
    for secret in ("refresh-secret-1", GARMIN_PASSWORD, MAIL):
        assert secret not in raw


def test_run_needs_mail_and_password(make_ctx, capsys):
    ctx = make_ctx("web=https://mi-garmin.netlify.app\n")
    assert cli.cmd_run(ctx) == 1
    assert ctx.sent == []
    assert "Falta el mail y la contraseña" in capsys.readouterr().out


def test_wrong_garmin_password(make_ctx):
    ctx = make_ctx(f"mail={MAIL}\npassword=mal\nweb_password={WEB_PASSWORD}\n")
    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 1
    assert "Revisa el .env" in ctx.store.read()["last_run"]["error"]


def test_expired_tokens_log_in_again_with_the_env(ctx):
    cli.cmd_run(ctx, prompt_mfa=no_mfa)
    FakeGarmin.expired = True

    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 0
    assert FakeGarmin.logins == 2


def test_mfa_in_the_scheduled_task_asks_to_run_connect(ctx, monkeypatch):
    FakeGarmin.mfa = True
    # Without a console (pythonw), as the scheduled task
    monkeypatch.setattr(cli, "interactive", lambda: False)

    assert cli.cmd_run(ctx) == 1
    assert "sync.bat connect" in ctx.store.read()["last_run"]["error"]
    assert ctx.sent == []


def test_connect_asks_for_the_mfa_code_and_then_run_does_not(ctx):
    FakeGarmin.mfa = True

    assert cli.cmd_connect(ctx, prompt_mfa=lambda: "123456") == 0
    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 0


def test_refreshed_tokens_are_saved(ctx):
    cli.cmd_run(ctx, prompt_mfa=no_mfa)
    before = ctx.store.read()["garmin"]

    FakeGarmin.refresh = True
    cli.cmd_run(ctx, prompt_mfa=no_mfa)

    assert ctx.store.read()["garmin"] != before


def test_web_errors_are_reported(ctx):
    ctx.post = lambda url, data, headers, timeout: FakeResponse(401, {"detail": "Firma no válida."})

    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 1
    assert "Firma no válida" in ctx.store.read()["last_run"]["error"]


def test_disconnect_deletes_the_tokens(ctx):
    cli.cmd_run(ctx, prompt_mfa=no_mfa)
    cli.cmd_disconnect(ctx)
    assert "garmin" not in ctx.store.read()


# ------------------------------------------------------------------ netlify


def test_netlify_gets_tokens_of_its_own_and_the_history(ctx):
    cli.cmd_run(ctx, days=3, prompt_mfa=no_mfa)  # this PC already logged in
    ctx.sent.clear()

    assert cli.cmd_netlify(ctx, prompt_mfa=no_mfa) == 0

    tokens, *days = ctx.sent
    assert tokens["url"] == "https://mi-garmin.netlify.app/api/garmin-tokens"
    assert json.loads(tokens["body"]) == {"di_token": "access-1", "di_refresh_token": "refresh-secret-1", "di_client_id": "client"}
    secret = derived_secret("sync", MAIL, WEB_PASSWORD)
    assert tokens["headers"]["X-Sync-Signature"] == signature(secret, tokens["headers"]["X-Sync-Timestamp"], tokens["body"])
    assert GARMIN_PASSWORD not in tokens["body"], "never the password"
    assert FakeGarmin.logins == 2, "a login of its own: the refreshes of Netlify and of this PC do not clash"
    assert len(days) == 3 and all(call["url"].endswith("/api/ingest") for call in days), "the 90 days, in 3 uploads"


def test_netlify_needs_the_address_of_the_site(make_ctx):
    ctx = make_ctx(f"mail={MAIL}\npassword={GARMIN_PASSWORD}\nweb_password={WEB_PASSWORD}\n")
    assert cli.cmd_netlify(ctx, prompt_mfa=no_mfa) == 1
    assert ctx.sent == []


def test_the_profile_goes_with_the_first_upload(ctx):
    assert cli.cmd_run(ctx, prompt_mfa=no_mfa) == 0
    first, *rest = [json.loads(call["body"]) for call in ctx.sent]
    assert first["profile"] == {"sex": "male", "height_cm": 172.0, "weight_kg": 92.4, "birth_date": "1996-01-01"}
    assert all("profile" not in body for body in rest)
