"""One interpreter per node. No access to controller state or other workers' tables."""
import asyncio
import json
import os
import random
import socket
import sqlite3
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
        self.key = config['key']
        self.ports = config['ports']
        self.profiles = config['profiles']
        self.streams = {}
        self.last = {}
        self.tasks = set()
        self.rng = random.Random(f"{self.s['seed']}:{name}")
        self.queue = defaultdict(list)
        path = os.path.join(config['directory'], name + '.sqlite') if self.s.get('remember', True) else ':memory:'
        self.seen = sqlite3.connect(path, isolation_level=None)
        self.seen.execute('PRAGMA journal_mode=WAL')
        self.seen.execute('PRAGMA synchronous=NORMAL')
        self.seen.execute('CREATE TABLE IF NOT EXISTS seen (id INTEGER PRIMARY KEY)')
        self.pending = {}
        self.router = Router(name, self.s, config['mode'], self.advertise, self.emit)

    def task(self, coroutine):
        task = asyncio.create_task(coroutine)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def emit(self, kind, **data):
        send(self.control, dict(kind=kind, **data))

    def advertise(self, peer, message):
        if self.profiles[peer].get('control'):
            self.transport(peer, message)
        else:
            send(self.streams[peer], message)
        if message['kind'] != 'hello':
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
            self.emit('open', peer=peer, local=writer.get_extra_info('sockname')[1],
                      remote=writer.get_extra_info('peername')[1])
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
        tick = 0
        while True:
            self.refresh()
            tick += 1
            for peer in self.streams:
                self.advertise(peer, dict(kind='hello'))
                if tick % 4 == 0 and self.profiles[peer].get('control'):
                    if self.router.offer:
                        self.advertise(peer, self.router.offer)
                    for message in self.router.database.values():
                        self.advertise(peer, message)
            await asyncio.sleep(.15)

    def release(self, peer, queue, now):
        # Ignore timers belonging to an old connection. Release service slots even
        # if this peer never gets another frame; propagation is not queue time.
        if self.queue.get(peer) is not queue or not queue or queue[0][0] > now:
            return
        while queue and queue[0][0] <= now:
            queue.pop(0)
        self.emit('queue', peer=peer, slots=[item for _, item in queue])

    def transport(self, peer, msg):
        stream = self.streams.get(peer)
        p = self.profiles[peer]
        info = dict(peer=peer, frame=msg['kind'])
        if 'id' in msg:
            info['id'] = msg['id']
        if stream is None:
            self.emit('drop', **info, reason='closed')
            return
        now = time.monotonic()
        queue = self.queue[peer]
        if queue:
            self.release(peer, queue, now)
        if len(queue) >= 4:
            self.emit('drop', **info, reason='overflow')
            return
        ready = (queue[-1][0] if queue else now) + p['service'] / 1000
        if ready > now:
            queue.append((ready, dict(id=msg.get('id'), frame=msg['kind'])))
            self.emit('queue', peer=peer, slots=[item for _, item in queue])
            asyncio.get_running_loop().call_later(ready - now, self.release, peer, queue, ready)
        delay = ready - now + p['ms'] / 1000
        self.emit('flight', **info, ms=round(delay * 1000))

        def transmit():
            if self.streams.get(peer) is not stream:
                self.emit('drop', **info, reason='closed', inFlight=True)
            elif self.rng.randrange(100) < p['ack' if msg['kind'] == 'ACK' else 'loss']:
                self.emit('drop', **info, reason='loss', inFlight=True)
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
        duplicate = not self.seen.execute('INSERT OR IGNORE INTO seen VALUES (?)', (seq,)).rowcount
        self.emit('duplicate' if duplicate else 'receive', id=seq, peer=peer)
        self.transport(peer, dict(kind='ACK', id=seq))
        if duplicate:
            return
        msg['path'].append(self.name)
        if self.name == self.s['sink']:
            self.emit('deliver', id=seq, path=msg['path'],
                      ms=round((time.monotonic() - msg['sent']) * 1000))
        else:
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
                peer = route[1] if len(route) > 1 else None
                if peer:
                    previous = peer
                    attempted.add(peer)
                self.emit('pending', id=seq, peer=peer, attempt=attempt, peers=sorted(attempted))
                if peer:
                    self.transport(peer, msg)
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
            self.emit('settled', id=seq)

    def originate(self, seq):
        self.seen.execute('INSERT INTO seen VALUES (?)', (seq,))
        self.emit('send', id=seq)
        self.task(self.forward(dict(kind='DATA', id=seq, sent=time.monotonic(), path=[self.name])))

    async def run(self, listener, commands):
        async with await asyncio.start_server(self.connection, sock=listener):
            recent = [r[0] for r in self.seen.execute('SELECT id FROM seen ORDER BY id DESC LIMIT 40')]
            self.emit('ready', pid=os.getpid(), port=self.ports[self.name], seen=recent[::-1],
                      processed=self.seen.execute('SELECT count(*) FROM seen').fetchone()[0])
            self.task(self.heartbeat())
            for peer in self.profiles:
                if self.name < peer:
                    self.task(self.dial(peer))
            while raw := await commands.readline():
                cmd = json.loads(raw)
                if cmd.get('key') != self.key:
                    continue
                if 'packet' in cmd and self.name == self.s['source']:
                    self.originate(cmd['packet'])
                if 'profiles' in cmd:
                    self.profiles = cmd['profiles']
                    for peer in list(self.streams):
                        if self.profiles[peer]['cut']:
                            self.disconnect(peer)
                    self.refresh()
                    self.emit('configured', revision=cmd['revision'])


async def main(name, listener, control):
    reader, writer = await asyncio.open_connection(sock=socket.socket(fileno=int(control)))
    config = json.loads(await reader.readline())
    node = Node(name, writer, config)
    await node.run(socket.socket(fileno=int(listener)), reader)


if __name__ == '__main__':
    asyncio.run(main(*sys.argv[1:]))
