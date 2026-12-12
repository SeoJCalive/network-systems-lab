"""Never let test discovery choose a user's default history."""
import atexit
import os
import tempfile

_home = tempfile.TemporaryDirectory()
os.environ['HOME'] = _home.name
atexit.register(_home.cleanup)
