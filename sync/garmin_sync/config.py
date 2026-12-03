"""Paths and limits of the sync. Environment variables override them (the tests use their own)."""

import os
from pathlib import Path

SYNC_DIR = Path(__file__).resolve().parent.parent

# The .env of the project, shared with the web: mail and password of Garmin, and the address of the web (settings.py)
ENV_FILE = Path(os.environ.get("GARMIN_SYNC_ENV_FILE", SYNC_DIR.parent / ".env"))
# data/state.json: the encrypted Garmin tokens and the last run; data/sync.log: log of each run
DATA_DIR = Path(os.environ.get("GARMIN_SYNC_DATA_DIR", SYNC_DIR / "data"))
# Windows Credential Manager entry with the encryption key of the tokens
KEYRING_SERVICE = os.environ.get("GARMIN_SYNC_KEYRING_SERVICE", "garmin-tracker-sync")

DEFAULT_DAYS = 3  # today and the 2 days before: catches the steps the watch syncs late
HISTORY_DAYS = 90  # the first run brings this many days (what the web shows at most)
# Bumped when a day gets new data (2: the daily summary; 3: the calories of the
# workouts; 4: the estimated calories of walking): the next run brings the
# whole history again
HISTORY_VERSION = 4
MAX_DAYS = 90
UPLOAD_DAYS = 31  # the web accepts up to 31 days per request: longer runs go in several uploads
TASK_NAME = "GarminTrackerSync"
TASK_MINUTES = 15
