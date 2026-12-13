"""OS services used by the controller and its worker processes."""
import asyncio
import contextlib
import os
import signal

if os.name == 'nt':
    import ctypes


def pause_process(proc, paused):
    if os.name != 'nt':
        proc.send_signal(signal.SIGSTOP if paused else signal.SIGCONT)
        return
    ntdll = ctypes.windll.ntdll
    action = ntdll.NtSuspendProcess if paused else ntdll.NtResumeProcess
    # Use Popen's own process handle, not a reopened (potentially reused) PID.
    status = action(ctypes.c_void_p(int(proc._handle)))
    if status < 0:
        raise ctypes.WinError(ntdll.RtlNtStatusToDosError(status))


@contextlib.contextmanager
def precise_timers():
    # Windows rounds short IOCP waits up to a tick (~15.6 ms by default).
    if os.name != 'nt' or ctypes.windll.winmm.timeBeginPeriod(1) != 0:
        yield
        return
    try:
        yield
    finally:
        ctypes.windll.winmm.timeEndPeriod(1)


def on_interrupt(callback):
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        if os.name == 'nt':
            signal.signal(sig, lambda *_: loop.call_soon_threadsafe(callback))
        else:
            loop.add_signal_handler(sig, callback)
