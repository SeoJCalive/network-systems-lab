"""One interpreter per node. No access to controller state or other workers' tables."""
import asyncio
import json
import os
import random
import socket
import sys
import time
from collections import defaultdict

from .protocol import Router


def send(writer, obj):
    writer.write(json.dumps(obj, separators=(',', ':')).encode() + b'\n')


class Node:
    def __init__(self, name, control, config):
        self.name, self.control = name, control
        self.s = config['scenario']
        self.token = config['token']
        self.ports = config['ports']
        self.profiles = config['profiles']
        self.streams = {}
        self.last = {}
        self.tasks = set()
        self.rng = random.Random(f"{self.s['seed']}:{name}")
        self.queue = defaultdict(list)
        self.seen = set()
        self.pending = {}
        self.router = Router(name, self.s, config['mode'], self.advertise, self.emit)

    def task(self, coroutine):
        task = asyncio.create_task(coroutine)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def emit(self, kind, **data):
        send(self.control, dict(kind=kind, **data))

    def advertise(self, peer, message):
        send(self.streams[peer], message)
        self.emit('control', peer=peer, message=message)

    def refresh(self):
        now = time.monotonic()
        costs = {peer: self.profiles[peer]['ms'] + self.profiles[peer]['service']
                 for peer, seen in self.last.items() if now - seen < 0.55}
        for peer in self.router.costs.keys() - costs.keys():
            self.emit('unreachable', peer=peer)
        for peer in costs.keys() - self.router.costs.keys():
            self.emit('reachable', peer=peer)
        self.router.update(costs)

    def disconnect(self, peer):
        self.streams.pop(peer).close()
        self.last.pop(peer)
        self.queue.pop(peer, None)
        self.emit('close', peer=peer)
        self.refresh()

    async def connection(self, reader, writer, expected=None):
        peer = None
        try:
            if expected:
                send(writer, dict(token=self.token, name=self.name))
            hello = json.loads(await asyncio.wait_for(reader.readline(), 2))
            if not isinstance(hello, dict) or hello.get('token') != self.token:
                return
            peer = hello.get('name')
            if peer not in self.profiles or peer in self.streams or self.profiles[peer]['cut']:
                return
            if expected and peer != expected:
                return
            if not expected:
                send(writer, dict(token=self.token, name=self.name))
            self.streams[peer] = writer
            self.last[peer] = time.monotonic()
            self.emit('open', peer=peer)
            self.refresh()
            while raw := await reader.readline():
                if self.streams.get(peer) is not writer:
                    break
                msg = json.loads(raw)
                self.last[peer] = time.monotonic()
                if peer not in self.router.costs:
                    self.refresh()
                if msg['kind'] == 'hello':
                    continue
                if msg['kind'] in ('DATA', 'ACK'):
                    self.receive(peer, msg)
                else:
                    self.router.receive(peer, msg)
        except (OSError, asyncio.TimeoutError, ValueError):
            pass  # Refused, timed out or an incomplete line on a broken stream.
        finally:
            if self.streams.get(peer) is writer:
                self.disconnect(peer)
            writer.close()

    async def dial(self, peer):
        while True:
            if not self.profiles[peer]['cut']:
                try:
                    reader, writer = await asyncio.open_connection('127.0.0.1', self.ports[peer])
                    await self.connection(reader, writer, peer)
                except OSError:
                    pass  # Peer not running yet or restarting.
            await asyncio.sleep(.12)

    async def heartbeat(self):
        while True:
            self.refresh()
            for writer in self.streams.values():
                send(writer, dict(kind='hello'))
            await asyncio.sleep(.15)

    def transport(self, peer, msg):
        stream = self.streams.get(peer)
        p = self.profiles[peer]
        info = dict(peer=peer, id=msg['id'], frame=msg['kind'])
        if stream is None:
            self.emit('drop', **info, reason='closed')
            return
        now = time.monotonic()
        queue = self.queue[peer]
        queue[:] = [t for t in queue if t > now]
        if len(queue) >= 4:
            self.emit('drop', **info, reason='overflow')
            return
        ready = (queue[-1] if queue else now) + p['service'] / 1000
        queue.append(ready)
        delay = ready - now + p['ms'] / 1000
        self.emit('flight', **info, ms=round(delay * 1000))

        def transmit():
            if self.streams.get(peer) is not stream:
                self.emit('drop', **info, reason='closed')
            elif self.rng.randrange(100) < p['ack' if msg['kind'] == 'ACK' else 'loss']:
                self.emit('drop', **info, reason='loss')
            else:
                send(stream, msg)
                self.emit('tx', **info)

        asyncio.get_running_loop().call_later(delay, transmit)

    def receive(self, peer, msg):
        seq = msg['id']
        if msg['kind'] == 'ACK':
            self.emit('ack', id=seq, peer=peer)
            if seq in self.pending and peer in self.pending[seq][1]:
                self.pending[seq][0].set()
            return
        self.transport(peer, dict(kind='ACK', id=seq))
        if seq in self.seen:
            self.emit('duplicate', id=seq, peer=peer)
            return
        self.seen.add(seq)
        msg['path'].append(self.name)
        if self.name == self.s['sink']:
            self.emit('deliver', id=seq, path=msg['path'],
                      ms=round((time.monotonic() - msg['sent']) * 1000))
        else:
            if self.name == 'Agent':
                msg['event'] = 'CPU_SPIKE' if msg['cpu'] >= 90 else 'SAMPLE'
                self.emit('classify', id=seq, event=msg['event'])
            self.task(self.forward(msg))

    async def forward(self, msg):
        seq = msg['id']
        ack, attempted = asyncio.Event(), set()
        self.pending[seq] = (ack, attempted)
        previous = None
        try:
            for attempt in range(4):
                if attempt:
                    self.emit('retry', id=seq, attempt=attempt)
                route = self.router.choose(msg['path'], avoid=previous)
                if len(route) > 1:
                    previous = route[1]
                    attempted.add(previous)
                    self.transport(previous, msg)
                else:
                    self.emit('drop', id=seq, reason='no route')
                try:
                    await asyncio.wait_for(ack.wait(), self.s['timeout'] / 1000)
                    return
                except asyncio.TimeoutError:
                    self.emit('timeout', id=seq, peer=previous)
            self.emit('exhausted', id=seq)
        finally:
            del self.pending[seq]

    async def generate(self, start):
        # Sequence numbers are wall-clock slots: do not replay missed sends after a restart.
        step = self.s['interval'] / 1000
        seq = 0
        while True:
            now = time.monotonic()
            seq = max(seq, int((now - start) / step))
            await asyncio.sleep(max(0, start + seq * step - now))
            now = time.monotonic()
            if now >= start + self.s['duration'] / 1000:
                return
            seq = max(seq, int((now - start) / step)) + 1
            self.seen.add(seq)
            self.emit('send', id=seq)
            self.task(self.forward(dict(kind='DATA', id=seq, sent=now, cpu=seq * 17 % 101,
                                        path=[self.name])))

    async def run(self, listener, commands):
        async with await asyncio.start_server(self.connection, sock=listener):
            self.emit('ready', pid=os.getpid(), port=self.ports[self.name])
            self.task(self.heartbeat())
            for peer in self.profiles:
                if self.name < peer:
                    self.task(self.dial(peer))
            while raw := await commands.readline():
                cmd = json.loads(raw)
                if 'start' in cmd and self.name == self.s['source']:
                    self.task(self.generate(cmd['start']))
                if 'profiles' in cmd:
                    self.profiles = cmd['profiles']
                    for peer in list(self.streams):
                        if self.profiles[peer]['cut']:
                            self.disconnect(peer)
                    self.refresh()


async def main(name, listener, control):
    reader, writer = await asyncio.open_connection(sock=socket.socket(fileno=int(control)))
    config = json.loads(await reader.readline())
    node = Node(name, writer, config)
    await node.run(socket.socket(fileno=int(listener)), reader)


if __name__ == '__main__':
    asyncio.run(main(*sys.argv[1:]))
