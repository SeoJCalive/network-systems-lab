"""Never let test discovery choose a user's default history."""
import atexit
import os
import tempfile

_home = tempfile.TemporaryDirectory()
os.environ['HOME'] = _home.name
os.environ['LOCALAPPDATA'] = os.environ['XDG_DATA_HOME'] = _home.name
atexit.register(_home.cleanup)


def exited(pid):
    if os.name == 'nt':
        # os.kill(pid, 0) would terminate the target on Windows.
        import _winapi
        try:
            handle = _winapi.OpenProcess(0x100000, False, pid)  # SYNCHRONIZE
        except OSError as exc:
            if exc.winerror == 87:  # ERROR_INVALID_PARAMETER: no such PID
                return True
            raise
        try:
            return _winapi.WaitForSingleObject(handle, 0) == _winapi.WAIT_OBJECT_0
        finally:
            _winapi.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False
