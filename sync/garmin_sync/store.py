"""data/state.json, written atomically (temporary file + replace) under a lock."""

import json
import os
import tempfile
import threading
from pathlib import Path


class StateStore:
    def __init__(self, path: Path):
        self.path = path
        self._lock = threading.RLock()

    def read(self) -> dict:
        with self._lock:
            if not self.path.exists():
                return {}
            with open(self.path, encoding="utf-8") as handle:
                return json.load(handle)

    def update(self, change) -> dict:
        """Applies change(state) and saves the result. Returns the new state."""
        with self._lock:
            state = self.read()
            change(state)
            self._write(state)
            return state

    def _write(self, state: dict) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=self.path.parent, prefix=".state-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(state, handle, indent=2)
            os.replace(tmp, self.path)
        except BaseException:
            if os.path.exists(tmp):
                os.remove(tmp)
            raise
