"""Linux shared-server runner: python3 tests/guard.py python3 -m unittest."""
import ctypes
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path


def tree(pid):
    yield pid
    try:
        for task in Path(f'/proc/{pid}/task').iterdir():
            try:
                for child in (task / 'children').read_text().split():
                    yield from tree(int(child))
            except FileNotFoundError:
                pass
    except FileNotFoundError:
        pass


def supervise(cmd):
    # Adopt even setsid workers if the test process dies.
    if ctypes.CDLL(None).prctl(36, 1, 0, 0, 0):  # PR_SET_CHILD_SUBREAPER
        raise RuntimeError('subreaper unavailable')
    with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR') or Path.home()) as home:
        real = Path.home() / '.local/share/network-systems-lab'
        def fingerprint():
            return [(p.name, p.stat().st_mtime_ns, p.stat().st_size) for p in sorted(real.glob('history.sqlite3*'))]
        before = fingerprint()
        proc = subprocess.Popen(cmd, env=dict(os.environ, HOME=home, XDG_DATA_HOME=home, TMPDIR=home, CUDA_VISIBLE_DEVICES=''))
        peak = count = 0
        try:
            while True:
                pids = set(tree(os.getpid()))
                rss = 0
                for pid in pids:
                    try:
                        rss += int(Path(f'/proc/{pid}/statm').read_text().split()[1]) * os.sysconf('SC_PAGE_SIZE')
                    except FileNotFoundError:
                        pass
                peak, count = max(peak, rss), max(count, len(pids))
                if peak >= 1_550_000_000 or count >= 48:
                    raise RuntimeError(f'FAIL: resource guard {peak=} {count=}')
                try:
                    return proc.wait(.1)
                except subprocess.TimeoutExpired:
                    pass
        finally:
            print(f'Peak RSS sum {peak} bytes, {count} processes', flush=True)
            # Chrome double-forks helpers; reap already exited adoptees first.
            if proc.poll() is not None:
                try:
                    while os.waitpid(-1, os.WNOHANG)[0]:
                        pass
                except ChildProcessError:
                    pass
            remaining = set(tree(os.getpid())) - {os.getpid()}
            for pid in remaining:
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            proc.wait()
            if remaining:
                try:
                    while True:
                        os.wait()
                except ChildProcessError:
                    pass
                raise RuntimeError(f'FAIL: leftover processes {remaining}')
            if before != fingerprint():
                raise RuntimeError('FAIL: real record database changed')


if __name__ == '__main__':
    sys.exit(supervise(sys.argv[1:]))
