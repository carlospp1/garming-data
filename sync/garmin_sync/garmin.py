"""Garmin Connect through garminconnect (login of the Garmin Connect mobile app, with MFA).

The mail and password come from the .env of the project. The tokens of the login (they give access to the account) are
saved encrypted (Fernet: AES + HMAC) with the key of the Windows Credential Manager, and the library refreshes them on
its own. When they are missing or expire, the library logs in again with the mail and password: only a Garmin that asks
for the verification code (MFA) needs the user, through `connect`.
"""

import json
import logging
from datetime import datetime, timedelta, timezone

from cryptography.fernet import Fernet, InvalidToken
from garminconnect import (
    Garmin,
    GarminConnectAuthenticationError,
    GarminConnectConnectionError,
    GarminConnectTooManyRequestsError,
)

from .store import StateStore

logging.getLogger("garminconnect").setLevel(logging.WARNING)

MFA_NEEDED = "Garmin pide el código de verificación: ejecuta sync.bat connect y escríbelo."

# Daily summary of Garmin (get_user_summary): our key -> Garmin's field. Same keys as SUMMARY_LIMITS of
# web/netlify/lib/steps.ts, which drops any other one.
SUMMARY_FIELDS = {
    "calories_active": "activeKilocalories",
    "calories_total": "totalKilocalories",
    "calories_resting": "bmrKilocalories",
    "floors": "floorsAscended",
    "floors_goal": "userFloorsAscendedGoal",
    "intensity_moderate": "moderateIntensityMinutes",
    "intensity_vigorous": "vigorousIntensityMinutes",
    "intensity_goal": "intensityMinutesGoal",
    "hr_resting": "restingHeartRate",
    "hr_min": "minHeartRate",
    "hr_max": "maxHeartRate",
    "hr_resting_7d": "lastSevenDaysAvgRestingHeartRate",
    "stress_avg": "averageStressLevel",
    "bb_high": "bodyBatteryHighestValue",
    "bb_low": "bodyBatteryLowestValue",
    "bb_now": "bodyBatteryMostRecentValue",
    "bb_wake": "bodyBatteryAtWakeTime",
    "bb_charged": "bodyBatteryChargedValue",
    "bb_drained": "bodyBatteryDrainedValue",
    "sleep_seconds": "sleepingSeconds",
    "spo2_avg": "averageSpo2",
    "spo2_low": "lowestSpo2",
    "respiration_avg": "avgWakingRespirationValue",
    "active_seconds": "activeSeconds",
    "highly_active_seconds": "highlyActiveSeconds",
    "sedentary_seconds": "sedentarySeconds",
}

# Activities whose calories are walking ones (typeKey of Garmin: walking, casual_walking, speed_walking, hiking...)
WALKING_ACTIVITIES = ("walk", "hiking")


class GarminError(Exception):
    pass


class NotConnected(GarminError):
    pass


class MfaNeeded(GarminConnectAuthenticationError):
    """Raised by the prompt of the MFA code when nobody can type it (scheduled task): an auth error stops the library."""


def no_mfa_prompt() -> str:
    raise MfaNeeded(MFA_NEEDED)


def _caused_by(error: BaseException, kind: type) -> bool:
    seen = set()
    while error is not None and id(error) not in seen:
        if isinstance(error, kind):
            return True
        seen.add(id(error))
        error = error.__cause__ or error.__context__
    return False


def _translate(error: Exception) -> GarminError:
    if _caused_by(error, MfaNeeded):
        return NotConnected(MFA_NEEDED)
    if isinstance(error, GarminConnectTooManyRequestsError):
        return GarminError("Garmin está limitando los intentos. Espera unos minutos.")
    if isinstance(error, GarminConnectAuthenticationError):
        return NotConnected("Garmin no acepta el mail, la contraseña o el código. Revisa el .env.")
    if isinstance(error, GarminConnectConnectionError):
        return GarminError("No se pudo conectar con Garmin. Inténtalo más tarde.")
    return GarminError(f"Error inesperado con Garmin: {type(error).__name__}")


class GarminAccount:
    def __init__(self, store: StateStore, fernet: Fernet, factory=None):
        self.profile = None  # of the last fetch_days
        self._store = store
        self._fernet = fernet
        self._factory = factory or Garmin

    # ---------------------------------------------------------------- connection

    def status(self) -> dict:
        data = self._load()
        if not data:
            return {"connected": False}
        return {"connected": True, "name": data.get("name"), "connected_at": data.get("connected_at")}

    def connect(self, email: str, password: str, prompt_mfa) -> str | None:
        """A new login (asking for the MFA code with prompt_mfa when Garmin wants it) that replaces the saved tokens."""
        garmin = self._login(None, email, password, prompt_mfa)
        return self._save_login(garmin, None)

    def new_tokens(self, email: str, password: str, prompt_mfa) -> dict:
        """The tokens of a new login, not saved here: for Netlify. A login of its own, so that the token refreshes of
        Netlify and of this PC do not invalidate each other."""
        garmin = self._login(None, email, password, prompt_mfa)
        try:
            data = json.loads(garmin.client.dumps() or "{}")
        except (TypeError, ValueError):
            data = {}
        tokens = {key: data.get(key) for key in ("di_token", "di_refresh_token", "di_client_id")}
        if not all(isinstance(value, str) and value for value in tokens.values()):
            raise GarminError("Garmin no ha dado tokens de la app móvil: no se pueden pasar a Netlify.")
        return tokens

    def disconnect(self) -> None:
        self._store.update(lambda state: state.pop("garmin", None))

    # ---------------------------------------------------------------- steps

    def fetch_days(self, days: int, email: str = "", password: str = "", prompt_mfa=no_mfa_prompt) -> list[dict]:
        """The last `days` days ending today (Garmin timezone), oldest first, with the 15-minute intervals.

        With the saved tokens; without them, or when Garmin rejects them, with the mail and password.
        """
        data = self._load()
        if not data and not (email and password):
            raise NotConnected("Falta el mail y la contraseña de Garmin en el .env.")

        garmin = self._login(data, email, password, prompt_mfa)
        try:
            end = garmin.today()
            start = end - timedelta(days=days - 1)
            offset = garmin.now().utcoffset() or timedelta(0)
            totals = {row.get("calendarDate"): row for row in garmin.get_daily_steps(start.isoformat(), end.isoformat()) or []}
            workouts = _workouts(garmin, start.isoformat(), end.isoformat())
            self.profile = _profile(garmin)
            body = self.profile and {"weight_kg": self.profile["weight_kg"], "height_cm": self.profile["height_cm"], "male": self.profile["sex"] == "male"}

            records = []
            for index in range(days):
                day = (start + timedelta(days=index)).isoformat()
                row = totals.get(day, {})
                summary = _day_summary(garmin, day)
                if summary and workouts is not None:
                    done = workouts.get(day, {})
                    summary["calories_workouts"] = round(done.get("kcal", 0.0), 1)
                    if body:
                        steps = max(int(row.get("totalSteps") or 0) - done.get("steps", 0), 0)
                        summary["calories_walking"] = walking_calories(steps, **body)
                records.append({
                    "date": day,
                    "total": int(row.get("totalSteps") or 0),
                    "goal": int(row.get("stepGoal") or 0),
                    "distance_m": float(row.get("totalDistance") or 0),
                    "intervals": _intervals(garmin.get_steps_data(day) or [], offset),
                    "summary": summary,
                })
        except Exception as error:
            raise _translate(error) from None
        finally:
            self._save_login(garmin, data)

        return records

    # ---------------------------------------------------------------- internals

    def _login(self, data: dict | None, email: str, password: str, prompt_mfa):
        garmin = self._factory(email=email or None, password=password or None, prompt_mfa=prompt_mfa)
        try:
            garmin.login(tokenstore=data["tokens"] if data else None)
        except Exception as error:
            raise _translate(error) from None
        # The password is not needed anymore
        garmin.username = None
        garmin.password = None
        return garmin

    def _save_login(self, garmin, data: dict | None) -> str | None:
        """Saves the tokens of a new login and the refreshed ones. Returns the name of the account."""
        try:
            tokens = garmin.client.dumps()
        except Exception:
            return data.get("name") if data else None
        if not tokens or (data and tokens == data["tokens"]):
            return data.get("name") if data else None

        if data:
            self._write({**data, "tokens": tokens})
            return data.get("name")

        try:
            name = garmin.get_full_name()
        except Exception:
            name = None
        self._write({"tokens": tokens, "name": name, "connected_at": datetime.now(timezone.utc).isoformat()})
        return name

    def _write(self, data: dict) -> None:
        blob = self._fernet.encrypt(json.dumps(data).encode()).decode()
        self._store.update(lambda state: state.__setitem__("garmin", blob))

    def _load(self):
        blob = self._store.read().get("garmin")
        if not blob:
            return None
        try:
            return json.loads(self._fernet.decrypt(blob.encode()))
        except InvalidToken:
            # Encrypted with another key (the Credential Manager entry was deleted): log in again
            return None


def _day_summary(garmin, day: str) -> dict:
    """The SUMMARY_FIELDS of one day; empty when Garmin has no summary for it. Login and rate errors go up."""
    try:
        raw = garmin.get_user_summary(day) or {}
    except (GarminConnectAuthenticationError, GarminConnectTooManyRequestsError):
        raise
    except Exception:
        return {}
    return _summary(raw)


def walking_calories(steps: int, weight_kg: float, height_cm: float, male: bool) -> float:
    """Estimated calories of walking `steps`, over those of resting (Garmin does not give them apart).

    Step length from the height (0.415 of it for men, 0.413 for women), and the ACSM cost of walking on the flat:
    0.1 ml of oxygen per kg and meter, 5 kcal per liter, so 0.0005 kcal per kg and meter. The age only changes the
    resting calories, not these.
    """
    meters = steps * height_cm / 100 * (0.415 if male else 0.413)
    return round(0.0005 * weight_kg * meters, 1)


def _profile(garmin) -> dict | None:
    """Sex, height, weight (and birth date, VO2 max, threshold heart rate) of the Garmin profile, as the web keeps it
    (parseProfile of web/netlify/lib/steps.ts); None when weight, height or sex is missing."""
    try:
        data = (garmin.get_user_profile() or {}).get("userData") or {}
    except (GarminConnectAuthenticationError, GarminConnectTooManyRequestsError):
        raise
    except Exception:
        return None
    weight, height = _number(data.get("weight")) / 1000, _number(data.get("height"))  # grams, cm
    if not (20 <= weight <= 400 and 100 <= height <= 250):
        return None
    profile = {"sex": "female" if str(data.get("gender") or "").upper() == "FEMALE" else "male", "height_cm": height, "weight_kg": round(weight, 1)}
    for key, field in (("birth_date", "birthDate"), ("vo2max", "vo2MaxRunning"), ("lt_hr", "lactateThresholdHeartRate")):
        if data.get(field) not in (None, ""):
            profile[key] = data[field]
    return profile


def _workouts(garmin, start: str, end: str) -> dict[str, dict] | None:
    """Per day, the active calories (calories - bmrCalories) and the steps of the recorded workouts, walks left out:
    Garmin's day counts them too. None when Garmin does not give the activities."""
    try:
        activities = garmin.get_activities_by_date(start, end) or []
    except (GarminConnectAuthenticationError, GarminConnectTooManyRequestsError):
        raise
    except Exception:
        return None

    result: dict[str, dict] = {}
    for activity in activities:
        kind = str((activity.get("activityType") or {}).get("typeKey") or "")
        day = str(activity.get("startTimeLocal") or "")[:10]
        if not day or any(word in kind for word in WALKING_ACTIVITIES):
            continue
        done = result.setdefault(day, {"kcal": 0.0, "steps": 0})
        done["kcal"] += max(_number(activity.get("calories")) - _number(activity.get("bmrCalories")), 0)
        done["steps"] += int(_number(activity.get("steps")))
    return result


def _number(value) -> float:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else 0.0


def _summary(raw: dict) -> dict:
    # Garmin marks a missing value with null or a negative code (stress -1, -2): left out
    result = {}
    for key, field in SUMMARY_FIELDS.items():
        value = raw.get(field)
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value >= 0:
            result[key] = round(float(value), 1)
    return result


def _intervals(items: list[dict], offset: timedelta) -> list[dict]:
    """15-minute intervals with their GMT start moved to the user's time ('HH:MM'). Empty intervals are left out."""
    result = []
    for item in items:
        steps = int(item.get("steps") or 0)
        start = item.get("startGMT")
        if not start or steps <= 0:
            continue
        moment = datetime.fromisoformat(start.split(".")[0]) + offset
        result.append({"start": moment.strftime("%H:%M"), "steps": steps})
    return result
