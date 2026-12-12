"""Local process supervisor and append-only, controller-clock observation log."""
import asyncio
import contextlib
import json
import os
import secrets
import signal
import socket
import subprocess
import sys
import time
from collections import Counter
from copy import deepcopy

from .scenario import MODES, PRESETS, number, profiles, require, validate, validate_fault
from .worker import send

LOCAL = '127.0.0.1'


class Run:
    def __init__(self, scenario, mode):
        require(mode in MODES, 'Unknown routing mode')
        self.scenario = deepcopy(validate(scenario))
        self.mode = mode
        self.key = secrets.token_hex(8)
        self.token = secrets.token_hex(24)
        self.processes = {}
        self.channels = {}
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
        self.ready = set()
        self.sequence = 0
        self.repeat = None
        self.next_send = 0
        self.events = []
        self.start = None
        self.end = None
        self.stop = asyncio.Event()
        self.status = 'starting'
        self.counts = Counter()
        self.delivered = set()
        self.total_ms = 0
        for fault in self.scenario['faults']:
            self.schedule(fault)

    @property
    def elapsed(self):
        if self.end is not None:
            return self.end
        return max(0, int((time.monotonic() - self.start) * 1000)) if self.start else 0

    def log(self, node, kind, **details):
        if kind == 'deliver':
            if details['id'] in self.delivered:
                kind = 'redelivery'
            else:
                self.delivered.add(details['id'])
                self.total_ms += details['ms']
        self.counts[kind] += 1
        self.events.append(dict(t=self.elapsed, node=node, kind=kind, **details))
        if len(self.events) >= 120000:
            self.status = 'limit'
            self.stop.set()

    def summary(self):
        counts = {k: self.counts[k] for k in ('send', 'deliver', 'ack', 'retry', 'duplicate',
                                              'exhausted', 'drop', 'control', 'redelivery')}
        mean = round(self.total_ms / len(self.delivered), 1) if self.delivered else None
        faults = [dict(f, applied=f['fid'] in self.applied) for f in self.manual.values()]
        return dict(key=self.key, mode=self.mode, status=self.status, elapsed=self.elapsed,
                    latency=mean, controller=os.getpid(), faults=faults, repeat=self.repeat, **counts)

    async def collect(self, name, reader):
        try:
            while line := await reader.readline():
                event = json.loads(line)
                if event['kind'] == 'configured':
                    self.configured[name] = event['revision']
                    self.confirm_changes()
                    continue
                if event['kind'] == 'ready':
                    self.ready.add(name)
                self.log(name, **event)
        except ConnectionError:
            pass  # Killing a process with unread commands can reset its TCP socket.

    async def spawn(self, name, listener):
        # Pass both descriptors rather than closing and racing to reclaim ephemeral ports.
        with socket.create_server((LOCAL, 0)) as server, socket.create_connection(server.getsockname()) as peer:
            parent, _ = server.accept()
            with parent:
                reader, writer = await asyncio.open_connection(sock=parent.dup())
            fds = (listener.fileno(), peer.fileno())
            try:
                proc = subprocess.Popen([sys.executable, '-m', 'nw_sim.worker', name, *map(str, fds)],
                                        pass_fds=fds, cwd=PRESETS.parent, stdin=subprocess.DEVNULL,
                                        start_new_session=True)
            except OSError:
                writer.close()
                raise
        self.processes[name] = proc
        self.channels[name] = writer, asyncio.create_task(self.collect(name, reader))
        send(writer, dict(scenario=self.scenario | {'faults': []}, token=self.token, ports=self.ports,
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
        self.log(name, 'exit', pid=proc.pid, code=proc.returncode)

    def source_ready(self):
        src = self.scenario['source']
        return src in self.ready and src in self.channels and src not in self.paused and src not in self.manual

    def send_packets(self, count=1, interval=None):
        require(self.status == 'running' and self.source_ready(), '출발 노드가 실행 중이 아닙니다.')
        number({'count': count}, 'count', 1, 20)
        if interval is not None:
            number({'interval': interval}, 'interval', 100, 10000)
            require(count == 1, 'Expected a single packet per interval')
            self.repeat = interval
            self.next_send = self.elapsed + interval
        writer = self.channels[self.scenario['source']][0]
        for _ in range(count):
            self.sequence += 1
            send(writer, dict(key=self.key, packet=self.sequence))

    def identify(self, fault):
        self.fault_id += 1
        return dict(fault, fid=self.fault_id)

    def schedule(self, fault):
        entry = self.identify(fault)
        self.scheduled.append(entry)
        self.log('', 'plan', fault=entry)

    def inject(self, fault):
        require(self.status == 'running' and isinstance(fault, dict), 'No live run')
        if 'duration' in fault:
            now = self.elapsed
            f = {'at': now, **fault}
            end = self.scenario['duration']
            if 'at' not in fault and end is not None and type(f['duration']) is int:
                f['duration'] = min(f['duration'], end - now)
            validate_fault(self.scenario, f, timed=True)
            require(f['at'] >= now, '시작 시각이 지났습니다.')
            require(len(self.scheduled) < 100, '장애 예약은 100개까지 가능합니다.')
            self.schedule(f)
            return
        validate_fault(self.scenario, fault)
        target = self.target_key(fault['target'])
        require(target not in self.manual, '먼저 이 대상의 장애를 해제하세요.')
        self.manual[target] = self.identify(fault)

    @staticmethod
    def target_key(target):
        if isinstance(target, list) and all(isinstance(n, str) for n in target):
            return tuple(sorted(target))
        require(isinstance(target, str), 'Unknown target')
        return target

    def clear(self, target):
        target = self.target_key(target)
        require(target in self.manual, '해제할 장애가 없습니다.')
        del self.manual[target]

    def endpoints(self, f):
        target = f['target']
        if f['type'] == 'partition':
            return {n for l in self.scenario['links'] if (l['a'] in target) != (l['b'] in target)
                    for n in (l['a'], l['b'])}
        return set(target.split(':')) if ':' in target else set()

    def confirm_changes(self):
        # Signals take effect in apply(); link profiles need acknowledgements from
        # every affected endpoint. A newer revision includes earlier changes.
        for fid, (f, restoring, endpoints, revision) in list(self.changes.items()):
            if any(self.configured.get(n, 0) < revision for n in endpoints):
                continue
            del self.changes[fid]
            if restoring:
                self.applied.discard(fid)
                self.log('', 'restore', fault=f)
            else:
                self.applied.add(fid)
                self.log('', 'applied', fault=f)

    async def apply(self, active):
        self.revision += 1
        for f in active:
            if f not in self.active:
                self.log('', 'fault', fault=f)
        down = {f['target'] for f in active if f['type'] == 'down'}
        pause = {f['target'] for f in active if f['type'] == 'pause'}
        for name, port in self.ports.items():
            if name in down:
                if name in self.processes:
                    await self.terminate(name)
                continue
            if name not in self.processes:
                with socket.create_server((LOCAL, port)) as listener:
                    await self.spawn(name, listener)
            proc = self.processes[name]
            if name in pause and name not in self.paused:
                proc.send_signal(signal.SIGSTOP)
                self.paused.add(name)
                self.log(name, 'pause')
            elif name not in pause and name in self.paused:
                proc.send_signal(signal.SIGCONT)
                self.paused.remove(name)
                self.log(name, 'resume')
            send(self.channels[name][0], dict(key=self.key, revision=self.revision,
                                              profiles=profiles(self.scenario, name, active)))
        for f in self.active:
            if f not in active:
                if self.changes.pop(f['fid'], None):
                    self.log('', 'missed', fault=f)
                else:
                    self.changes[f['fid']] = (f, True, self.endpoints(f), self.revision)
        for f in active:
            if f not in self.active:
                self.changes[f['fid']] = (f, False, self.endpoints(f), self.revision)
        self.confirm_changes()
        self.active = active

    async def execute(self):
        name = ''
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
            self.start = time.monotonic()
            self.status = 'running'
            end = self.scenario['duration']
            if end is not None:  # Timed v1 scenarios also request periodic traffic.
                self.repeat = self.scenario['interval']
                self.next_send = 160
            previous = -1
            while not self.stop.is_set():
                now = self.elapsed
                for f in self.scheduled:
                    if previous < f['at'] and f['at'] + f['duration'] <= now:
                        self.log('', 'missed', fault=f)
                previous = now
                if end is not None and now >= end:
                    break
                for name, proc in self.processes.items():
                    if proc.poll() is not None:
                        raise RuntimeError(f'{name} exited unexpectedly: {proc.returncode}')
                active = [f for f in self.scheduled if f['at'] <= now < f['at'] + f['duration']]
                active.extend(self.manual.values())
                if active != self.active:
                    await self.apply(active)
                if self.repeat and now >= self.next_send:
                    if self.source_ready():
                        self.send_packets()
                    self.next_send = now + self.repeat
                await asyncio.sleep(.01)
        except Exception as exc:
            self.log(name if self.start is None else '', 'error', startup=self.start is None, error=str(exc))
            self.status = 'error'
        finally:
            self.end = self.elapsed
            self.repeat = None
            self.manual.clear()
            await asyncio.gather(*(self.terminate(n) for n in list(self.processes)))
            if self.status in ('starting', 'running'):
                self.status = 'stopped' if self.stop.is_set() else 'finished'


class Lab:
    """One group at a time, with logs for the current experiment or comparison."""
    def __init__(self):
        self.runs = []
        self.task = None
        self.comparing = False

    def start(self, scenario, mode):
        require(not self.task or self.task.done(), '실행 중인 망을 먼저 중지하세요.')
        if mode == 'compare':
            require(validate(scenario)['duration'] is not None, 'Comparison needs a duration')
        modes = MODES if mode == 'compare' else (mode,)
        self.runs = [Run(scenario, m) for m in modes]
        self.comparing = mode == 'compare'
        self.task = asyncio.create_task(self.sequence())

    async def sequence(self):
        for run in self.runs:
            if run.stop.is_set():
                run.status = 'skipped'
            else:
                await run.execute()

    async def close(self):
        if self.task:
            for run in self.runs:
                run.stop.set()
            await self.task
