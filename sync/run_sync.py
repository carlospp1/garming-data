"""Entry point of the scheduled task (pythonw, no console): python -m garmin_sync run."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from garmin_sync.cli import main  # noqa: E402

sys.exit(main(["run"]))
