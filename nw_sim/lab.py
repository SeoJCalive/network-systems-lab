"""Local process supervisor and append-only, controller-clock observation log."""
import asyncio
import contextlib
import json
import os
import secrets
import socket
import subprocess
import sys
import sqlite3
import tempfile
import time
from collections import Counter
from copy import deepcopy

from .history import DEFAULT_DB, History, totals, used_bytes
from .scenario import MODES, PRESETS, flows, number, profiles, require, validate, validate_fault
from .worker import send
from .platforms import pause_process, precise_timers
from .reliability import SCHEMES
from .faults import FAULTS

LOCAL = '127.0.0.1'


def start_worker(name, listener, peer):
    if getattr(sys, 'frozen', False):
        cmd = [sys.executable, '--worker']
    else:
        # A Windows venv launcher owns a different PID from the worker receiving the sockets.
        python = sys._base_executable if os.name == 'nt' and sys.prefix != sys.base_prefix else sys.executable
        cmd = [python, '-m', 'nw_sim.worker']
    cmd.append(name)
    if os.name != 'nt':
        fds = (listener.fileno(), peer.fileno())
        return subprocess.Popen([*cmd, *map(str, fds)], pass_fds=fds, cwd=PRESETS.parent,
                                stdin=subprocess.DEVNULL, start_new_session=True)
    # Winsock duplicates must target an existing PID. Only the new worker reads this pipe.
    proc = subprocess.Popen(cmd, cwd=PRESETS.parent, stdin=subprocess.PIPE,
                            creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        with proc.stdin:
            proc.stdin.write(json.dumps([sock.share(proc.pid).hex() for sock in (listener, peer)]).encode())
    except OSError:
        proc.kill()
        proc.wait()
        raise
    return proc


class Run:
    def __init__(self, scenario, mode, history=None, batch=None):
        require(mode in MODES, 'Unknown routing mode')
        self.scenario = deepcopy(validate(scenario))
        self.mode = mode
        self.key = secrets.token_hex(8)
        self.token = secrets.token_hex(24)
        self.processes = {}
        self.channels = {}
        self.frames = []
        self.flush_timer = None
        self.ports = {}
        self.paused = set()
        self.active = []
        self.scheduled = []
        self.changes = {}
        self.applied = set()
        self.fault_id = 0
        self.manual = {}
        self.revision = 0
        self.configured = {}
        self.installed = {}
        self.ready = set()
        self.sequence = 0
        self.flows = {f['id']: f for f in flows(self.scenario)}
        self.first = next(iter(self.flows))
        self.clocks = {}
        self.periods = {fid: [] for fid in self.flows}
        self.history = history or History()
        self.batch = batch
        self.recording_error = None
        self.limit = None if self.scenario['duration'] else self.scenario.get('limitMiB', 1024) * 1024**2
        self.limited = False
        self.saved = 0
        self.wake = asyncio.Event()
        self.inflight = Counter()
        self.generations = Counter()
        self.retired = set()
        self.waiting = set()
        self.drain_seconds = 2
        self.start = None
        self.end = None
        self.stop = asyncio.Event()
        self.status = 'starting'
        self.events = self.history.create(self.scenario, dict(key=self.key, mode=mode, status='starting', elapsed=0), batch)
        self.backlog = []
        for fault in self.scenario['faults']:
            self.schedule(fault)
        if len(self.scheduled) > 100:
            self.scheduled.sort(key=lambda f: f['at'])
            self.backlog = self.scheduled[:99:-1]
            del self.scheduled[100:]

    @property
    def elapsed(self):
        if self.end is not None:
            return self.end
        return max(0, int((time.monotonic() - self.start) * 1000)) if self.start else 0

    def log(self, node, kind, **details):
        received = self.elapsed
        stamp = details.pop('stamp', None)
        if stamp is not None and self.start is not None:
            details['occurred'] = round((stamp - self.start) * 1000)
        if kind == 'signal' and details['seenAt'] is not None:
            details['seenAt'] = round((details['seenAt'] - self.start) * 1000)
        seq = details.get('id')
        if seq is not None:
            generation = details.setdefault('generation', self.generations[node])
            flow = details.setdefault('flow', self.first)
            if kind in ('dispatch', 'receive') and node != self.flows[flow]['destination']:
                self.waiting.add((node, generation, seq))
            elif kind == 'settled':
                self.waiting.discard((node, generation, seq))
            # Notifications can arrive in either order across management sockets.
            if 'hop' in details and (kind in ('flight', 'receive', 'duplicate', 'ack', 'relayAck') or details.get('inFlight')):
                a, ga, b, gb, attempt = details['hop']
                if (a, ga) not in self.retired and (b, gb) not in self.retired:
                    frame = (a, ga, b, gb, attempt, details.get('frame', 'ACK' if kind == 'ack' else 'DATA'), seq)
                    self.inflight[frame] += 1 if kind == 'flight' else -1
                    if not self.inflight[frame]:
                        del self.inflight[frame]
        if self.recording_error is not None or self.limited:
            return
        try:
            with self.history.batch():
                self.events.append(dict(t=received, node=node, kind=kind, **details))
                if self.limit and len(self.events) % 32 == 0 and self.events.measure() >= self.limit:
                    self.limited = True
                    self.stop.set()
                    self.wake.set()
        except sqlite3.Error as exc:
            self.failed(exc)
        else:
            if not self.history.db.in_transaction:
                self.saved = received

    def failed(self, exc):
        self.recording_error = self.saved
        print(f'{self.key}: recording stopped after {self.saved} ms: {exc}', file=sys.stderr)
        self.stop.set()

    def summary(self):
        faults = [dict(f, applied=f['fid'] in self.applied) for f in self.manual.values()]
        return dict(key=self.key, mode=self.mode, status=self.status, elapsed=self.elapsed,
                    controller=os.getpid(), faults=faults, repeat=self.clocks.get(self.first, {}).get('interval'),
                    repeats={k: v['interval'] for k, v in self.clocks.items()}, batch=self.batch,
                    recordingError=self.recording_error, reserved=sum(f['at'] + f['duration'] > self.elapsed
                        for f in self.scheduled), timing=1, **totals(self.events.state))

    def flush_frames(self):
        if not self.frames:
            return
        self.flush_timer.cancel()
        frames, self.frames = self.frames, []
        try:
            # Batch across worker sockets, but never hold a SQLite transaction across await.
            with self.history.batch():
                for name, line in frames:
                    for event in json.loads(line):
                        if event['kind'] == 'configured':
                            self.configured[name] = event['revision']
                            if event['revision'] in self.installed:
                                self.installed[event['revision']].setdefault(name, event['stamp'])
                            self.confirm_changes()
                            continue
                        if event['kind'] == 'ready':
                            self.ready.add(name)
                        self.log(name, **event)
            if self.recording_error is None:
                self.saved = self.events.last_time
        except sqlite3.Error as exc:
            self.failed(exc)

    async def collect(self, name, reader):
        try:
            tail = b''
            while data := await reader.read(65536):
                lines = (tail + data).split(b'\n')
                tail = lines.pop()
                if lines and not self.frames:
                    self.flush_timer = asyncio.get_running_loop().call_later(.001, self.flush_frames)
                self.frames.extend((name, line) for line in lines)
                if len(self.frames) >= 16:
                    self.flush_frames()
                if len(data) == 65536:
                    await asyncio.sleep(0)
        except ConnectionError:
            pass  # Killing a process with unread commands can reset its TCP socket.
        finally:
            self.flush_frames()  # Retire this generation only after its last notifications.

    async def spawn(self, name, listener):
        # Pass both descriptors rather than closing and racing to reclaim ephemeral ports.
        with socket.create_server((LOCAL, 0)) as server, socket.create_connection(server.getsockname()) as peer:
            parent, _ = server.accept()
            with parent:
                reader, writer = await asyncio.open_connection(sock=parent.dup())
            try:
                proc = start_worker(name, listener, peer)
            except OSError:
                writer.close()
                raise
        self.generations[name] += 1
        self.processes[name] = proc
        self.channels[name] = writer, asyncio.create_task(self.collect(name, reader))
        send(writer, dict(scenario=self.scenario | {'faults': [], 'sends': []}, token=self.token, ports=self.ports,
                          directory=self.directory, generation=self.generations[name],
                          key=self.key, mode=self.mode, profiles=profiles(self.scenario, name, self.active)))

    async def terminate(self, name):
        proc = self.processes.pop(name)
        self.paused.discard(name)
        proc.kill()  # Works for SIGSTOP'd children as well.
        proc.wait()
        writer, collector = self.channels.pop(name)
        writer.close()
        await collector
        self.ready.discard(name)
        self.configured.pop(name, None)
        dead = name, self.generations[name]
        self.retired.add(dead)
        self.log(name, 'exit', pid=proc.pid, code=proc.returncode, generation=dead[1])
        self.waiting = {item for item in self.waiting if item[:2] != dead}
        for frame in list(self.inflight):
            if dead in (frame[:2], frame[2:4]):
                del self.inflight[frame]

    @property
    def next_send(self):
        return self.clocks[self.first]['at']

    @next_send.setter
    def next_send(self, value):
        self.clocks[self.first]['at'] = value

    def flow_id(self, flow):
        if flow is None:
            return self.first
        require(isinstance(flow, str) and flow in self.flows, 'Unknown flow')
        return flow

    def source_ready(self, flow=None):
        src = self.flows[self.flow_id(flow)]['source']
        return src in self.ready and src in self.channels and src not in self.paused and src not in self.manual

    def stop_repeat(self, flow=None, at=None):
        fid = self.flow_id(flow)
        self.clocks.pop(fid, None)
        self.log('', 'repeatStop', flow=fid, at=self.elapsed if at is None else at)
        self.wake.set()

    def send_packets(self, count=1, interval=None, flow=None):
        fid = self.flow_id(flow)
        require(self.status == 'running' and not self.stop.is_set() and self.source_ready(fid), 'The source node is not running.')
        number({'count': count}, 'count', 1, 20)
        now = self.elapsed
        if interval is not None:
            number({'interval': interval}, 'interval', 100, 10000)
            require(count == 1 and fid not in self.clocks, 'Expected one active interval per flow')
            self.clocks[fid] = dict(interval=interval, at=now + interval)
            self.log('', 'repeat', flow=fid, interval=interval, at=now)
            self.wake.set()
        self.slot(fid, now, count, 'repeat' if interval else 'manual')

    def slot(self, flow, at, count, origin, reason=None):
        slot = dict(flow=flow, at=at, count=count, origin=origin)
        self.log('', 'slot', **slot)
        if reason or not self.source_ready(flow):
            self.log('', 'skipped', **slot, reason=reason or 'source')
            return
        src = self.flows[flow]['source']
        writer = self.channels[src][0]
        for _ in range(count):
            self.sequence += 1
            self.log(src, 'dispatch', flow=flow, id=self.sequence)
            send(writer, dict(key=self.key, packet=self.sequence, flow=flow))

    def traffic(self):
        sends = {fid: [] for fid in self.flows}
        for item in reversed(self.scenario.get('repeats', ())):
            self.periods[item['flow']].append(item)
        for item in self.scenario.get('sends', ()):
            sends[item.get('flow', self.first)].append(item)
        for fid, flow in self.flows.items():
            p = flow['pattern']
            if p['type'] == 'repeat':
                self.clocks[fid] = p.copy()
                self.log('', 'repeat', flow=fid, at=p['at'], interval=p['interval'], automatic=True)
            elif p['type'] != 'manual':
                sends[fid].append(dict(at=p['at'], count=p.get('count', 1)))
            sends[fid].sort(key=lambda item: -item['at'])
        return sends

    def dispatch_due(self, sends, now, deadlines, finished):
        for fid, items in sends.items():
            while items and now >= items[-1]['at']:
                item = items.pop()
                late = finished or (items and item['at'] < items[-1]['at'] <= now)
                self.slot(fid, item['at'], item['count'], 'schedule', 'late' if late else None)
            if items:
                deadlines.append(items[-1]['at'])
            periods = self.periods[fid]
            while True:
                clock = self.clocks.get(fid)
                if not clock:
                    if not periods:
                        break
                    if periods[-1]['at'] > now:
                        deadlines.append(periods[-1]['at'])
                        break
                    self.clocks[fid] = clock = periods.pop().copy()
                    self.log('', 'repeat', flow=fid, at=clock['at'], interval=clock['interval'], automatic=True)
                until = clock.get('until', self.scenario['duration'] or float('inf'))
                if periods:
                    until = min(until, periods[-1]['at'])
                while clock['at'] <= now and clock['at'] < until:
                    at = clock['at']
                    clock['at'] += clock['interval']
                    late = finished or now >= until or clock['at'] <= now
                    self.slot(fid, at, 1, 'interval', 'late' if late else None)
                if now >= until:
                    if 'until' in clock or periods:
                        self.stop_repeat(fid, until)
                    else:
                        del self.clocks[fid]
                else:
                    deadlines.append(min(clock['at'], until))
                    break

    def identify(self, fault):
        self.fault_id += 1
        return dict(fault, fid=self.fault_id)

    def schedule(self, fault):
        entry = self.identify(fault)
        self.scheduled.append(entry)
        self.log('', 'plan', fault=entry)
        self.wake.set()

    def inject(self, fault):
        require(self.status == 'running' and isinstance(fault, dict), 'No live run')
        if 'duration' in fault:
            now = self.elapsed
            f = {'at': now, **fault}
            end = self.scenario['duration']
            if 'at' not in fault and end is not None and type(f['duration']) is int:
                f['duration'] = min(f['duration'], end - now)
            validate_fault(self.scenario, f, timed=True)
            require(f['at'] >= now, 'The start time has passed.')
            require(not self.backlog and sum(e['at'] + e['duration'] > now for e in self.scheduled) < 100,
                    'Up to 100 pending or active faults.')
            self.schedule(f)
            return
        validate_fault(self.scenario, fault)
        target = self.target_key(fault['target'])
        require(target not in self.manual, 'Clear the fault on this target first.')
        self.manual[target] = self.identify(fault)
        self.wake.set()

    @staticmethod
    def target_key(target):
        if isinstance(target, list) and all(isinstance(n, str) for n in target):
            return tuple(sorted(target))
        require(isinstance(target, str), 'Unknown target')
        return target

    def clear(self, target):
        target = self.target_key(target)
        require(target in self.manual, 'No fault to clear.')
        self.log('', 'release', fault=self.manual.pop(target))
        self.wake.set()

    def endpoints(self, f):
        return FAULTS[f['type']].endpoints(self.scenario, f['target'])

    def confirm_changes(self):
        # Signals take effect in apply(); link profiles need acknowledgements from
        # every affected endpoint. A newer revision includes earlier changes.
        for fid, (f, restoring, endpoints, revision) in list(self.changes.items()):
            if any(self.configured.get(n, 0) < revision for n in endpoints):
                continue
            del self.changes[fid]
            # A cut can reroute packets before the second endpoint even responds.
            # Keep receipt time for replay, first installation for elapsed times.
            stamps = self.installed[revision]
            targets = [f['sender']] if 'sender' in f else endpoints
            if FAULTS[f['type']].action:
                targets = [f['target']]
            stamp = min((stamps[n] for n in targets if n in stamps), default=None)
            if restoring:
                self.applied.discard(fid)
                self.log('', 'restore', fault=f, stamp=stamp)
            else:
                self.applied.add(fid)
                self.log('', 'applied', fault=f, stamp=stamp)
        pending = {change[3] for change in self.changes.values()}
        for rev in list(self.installed):
            if rev < self.revision and rev not in pending:
                del self.installed[rev]

    async def apply(self, active):
        self.revision += 1
        stamps = self.installed[self.revision] = {}
        for f in active:
            if f not in self.active:
                self.log('', 'fault', fault=f)
        for f in self.active:
            if f not in active:
                self.log('', 'restoring', fault=f)
        down = {f['target'] for f in active if FAULTS[f['type']].action == 'terminate'}
        pause = {f['target'] for f in active if FAULTS[f['type']].action == 'suspend'}
        for name, port in self.ports.items():
            if name in down:
                if name in self.processes:
                    stamps[name] = time.monotonic()
                    await self.terminate(name)
                continue
            if name not in self.processes:
                stamps[name] = time.monotonic()
                with socket.create_server((LOCAL, port)) as listener:
                    await self.spawn(name, listener)
            proc = self.processes[name]
            if name in pause and name not in self.paused:
                stamps[name] = time.monotonic()
                pause_process(proc, True)
                self.paused.add(name)
                self.log(name, 'pause', pauseId=self.revision)
                for peer in profiles(self.scenario, name, []):
                    if peer in self.channels and peer not in pause | down:
                        send(self.channels[peer][0], dict(key=self.key, observe=name, pauseId=self.revision))
            elif name not in pause and name in self.paused:
                stamps[name] = time.monotonic()
                pause_process(proc, False)
                self.paused.remove(name)
                self.log(name, 'resume')
            send(self.channels[name][0], dict(key=self.key, revision=self.revision,
                                              profiles=profiles(self.scenario, name, active)))
        for f in self.active:
            if f not in active:
                if self.changes.pop(f['fid'], None):
                    self.log('', 'missed', fault=f, unconfirmed=True)
                else:
                    self.changes[f['fid']] = (f, True, self.endpoints(f), self.revision)
        for f in active:
            if f not in self.active:
                self.changes[f['fid']] = (f, False, self.endpoints(f), self.revision)
        self.confirm_changes()
        self.active = active

    def due(self, previous, now):
        active, deadlines = [], []
        if self.backlog:
            free = 100 - sum(f['at'] + f['duration'] > now for f in self.scheduled)
            while self.backlog and free:
                item = self.backlog.pop()
                self.scheduled.append(item)
                free -= item['at'] + item['duration'] > now
        for f in self.scheduled:
            start = f['at']
            stop = start + f['duration']
            if now < start:
                deadlines.append(start)
            elif now < stop:
                deadlines.append(stop)
                active.append(f)
            elif previous < start:
                self.log('', 'missed', fault=f)
        return active + list(self.manual.values()), deadlines

    async def drain(self):
        self.flush_frames()
        self.status = 'draining'
        self.clocks.clear()
        self.log('', 'drain')
        deadline = time.monotonic() + self.drain_seconds
        while (self.inflight or self.waiting) and time.monotonic() < deadline:
            await asyncio.sleep(.005)
        remaining = {seq for _, _, seq in self.waiting} | {frame[-1] for frame in self.inflight}
        by_flow = Counter()
        for seq in remaining:
            row = self.history.db.execute('''SELECT flow FROM events INDEXED BY by_packet
                WHERE run=? AND packet=? AND kind='dispatch' LIMIT 1''', (self.key, seq)).fetchone()
            if row:
                by_flow[row[0]] += 1
        self.log('', 'drained', remaining=sorted(remaining), byFlow=by_flow)

    async def execute(self):
        name = ''
        # Comparison runs are constructed together but occupy pages sequentially.
        if self.batch:
            self.events.base = used_bytes(self.history.db)
        directory = tempfile.TemporaryDirectory()
        self.directory = directory.name
        try:
            with contextlib.ExitStack() as stack:
                listeners = {n['id']: stack.enter_context(socket.create_server((LOCAL, 0)))
                             for n in self.scenario['nodes']}
                self.ports = {k: sock.getsockname()[1] for k, sock in listeners.items()}
                for name, listener in listeners.items():
                    await self.spawn(name, listener)
                deadline = time.monotonic() + 8
                while len(self.ready) < len(listeners):
                    if self.stop.is_set():
                        return
                    for name in listeners.keys() - self.ready:
                        if self.processes[name].poll() is not None or time.monotonic() > deadline:
                            raise RuntimeError('Worker failed to start')
                    await asyncio.sleep(.01)
            self.history.db.execute('UPDATE runs SET created=? WHERE key=?', (time.time(), self.key))
            if any(f['pattern']['type'] != 'manual' for f in self.flows.values()):
                # Keep the original route-convergence warm-up outside the timed load.
                await asyncio.sleep(.16)
            self.start = time.monotonic()
            self.status = 'running'
            end = self.scenario['duration']
            sends = self.traffic()
            previous = -1
            while not self.stop.is_set():
                self.wake.clear()
                now = self.elapsed
                active, deadlines = self.due(previous, now)
                self.scheduled = [f for f in self.scheduled if f['at'] + f['duration'] > now]
                previous = now
                if end is not None:
                    deadlines.append(end)
                for name, proc in self.processes.items():
                    if proc.poll() is not None:
                        raise RuntimeError(f'{name} exited unexpectedly: {proc.returncode}')
                if active != self.active:
                    await self.apply(active)
                if self.stop.is_set():
                    break
                now = self.elapsed
                finished = end is not None and now >= end
                with self.history.batch():
                    self.dispatch_due(sends, now, deadlines, finished)
                if finished:
                    break
                # Absolute monotonic deadlines, with an independent process-health watchdog.
                # A wait_for timeout adds cancellation and join turns behind pending reads.
                # Wake the scheduler directly on the absolute slot deadline instead.
                deadline = self.start + min([now + 40, *deadlines]) / 1000
                if deadline > time.monotonic():
                    timer = asyncio.get_running_loop().call_at(deadline, self.wake.set)
                    try:
                        await self.wake.wait()
                    finally:
                        timer.cancel()
            if not self.stop.is_set() and self.active != active:
                await self.apply(active)
            await self.drain()
        except Exception as exc:
            self.log(name if self.start is None else '', 'error', startup=self.start is None, error=str(exc))
            self.status = 'error'
        finally:
            self.end = self.elapsed
            self.clocks.clear()
            self.manual.clear()
            await asyncio.gather(*(self.terminate(n) for n in list(self.processes)))
            directory.cleanup()
            if self.status != 'error':
                self.status = 'limit' if self.limited else 'stopped' if self.stop.is_set() else 'finished'
            try:
                self.history.finish(self.summary(), self.events.measure())
            except sqlite3.Error as exc:
                self.failed(exc)


class Lab:
    """One group at a time, with logs for the current experiment or comparison."""
    def __init__(self, path=DEFAULT_DB):
        self.history = History(path)
        self.history.prune()
        self.runs = []
        self.task = None
        self.comparing = False

    def start(self, scenario, mode, repetitions=1):
        require(not self.task or self.task.done(), 'Stop the running network first.')
        comparing = mode in ('compare', 'reliability')
        if comparing:
            require(validate(scenario)['duration'] is not None, 'Comparison needs a duration')
        number({'repetitions': repetitions}, 'repetitions', 1, 10 if comparing else 1)
        group = secrets.token_hex(8) if comparing else None
        if mode == 'reliability':
            s = deepcopy(scenario)
            for f in s.get('flows', []):
                f.pop('reliability', None)
            cases = [(dict(s, reliability=k), s.get('routing', 'dv')) for k in SCHEMES]
        else:
            cases = [(scenario, m) for m in (MODES if comparing else (mode,))]
        self.runs = [Run(s, m, self.history, group) for s, m in cases * repetitions]
        self.comparing = comparing
        self.task = asyncio.create_task(self.sequence())

    async def sequence(self):
        for run in self.runs:
            if run.stop.is_set():
                run.status = 'skipped'
                self.history.finish(run.summary())
            else:
                with precise_timers():
                    await run.execute()
        removed = self.history.prune()
        self.runs = [r for r in self.runs if r.key not in removed]

    async def close(self):
        if self.task:
            for run in self.runs:
                run.stop.set()
                run.wake.set()
            await self.task
