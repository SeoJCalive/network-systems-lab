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

from .routing import ROUTERS
from .platforms import precise_timers
from .scenario import flows
from .faults import FAULTS
from .reliability import SCHEMES, scheme


def send(writer, obj):
    writer.write(json.dumps(obj, separators=(',', ':')).encode() + b'\n')


class Transmission:
    """Post-service actions share the real write, drop and attempt accounting paths."""
    def __init__(self, node, stream, info, drop):
        self.node, self.stream, self.info, self.drop = node, stream, info, drop

    def record(self, fault, taken, **details):
        self.node.emit('effect', **self.info, fid=fault['fid'], effect=fault['type'], taken=taken, **details)

    def draw(self, fault, **details):
        draw = self.node.rng.randrange(100)
        taken = draw < fault['value']
        self.record(fault, taken, draw=draw, **details)
        return taken

    def copy(self):
        self.node.emit('flight', **self.info, ms=0, copy=True)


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
        # Node IDs can be Windows device names or differ only in case.
        path = os.path.join(config['directory'], name.encode().hex() + '.sqlite') if self.s.get('remember', True) else ':memory:'
        self.seen = sqlite3.connect(path, isolation_level=None)
        self.seen.execute('PRAGMA journal_mode=WAL')
        self.seen.execute('PRAGMA synchronous=NORMAL')
        self.seen.execute('CREATE TABLE IF NOT EXISTS seen (id INTEGER PRIMARY KEY)')
        self.pending = {}
        self.generation = config['generation']
        self.peers = {}
        self.attempt = 0
        self.outbox = []
        self.advertising = set()
        self.held = {}
        self.refresh_at = defaultdict(int)
        self.flows = {f['id']: f for f in flows(self.s)}
        self.policies = {fid: SCHEMES[scheme(self.s, f)] for fid, f in self.flows.items()}
        if any(p.end for p in self.policies.values()):
            self.seen.execute('CREATE TABLE IF NOT EXISTS relayed (id, attempt, PRIMARY KEY(id,attempt)) WITHOUT ROWID')
        router = ROUTERS[config['mode']]
        groups = defaultdict(list)
        for fid, flow in self.flows.items():
            groups[tuple(flow[k] for k in router.scope)].append(fid)
        self.routers = {ids[0]: self.routing(router, ids) for ids in groups.values()}
        self.forwarding = {fid: self.routers[ids[0]] for ids in groups.values() for fid in ids}
        self.costs = {}

    def routing(self, router, ids):
        # The first ID in each group is the wire key shared by all workers.
        flow = self.flows[ids[0]]
        def publish(kind, destination, **data):
            targets = [i for i in ids if self.flows[i]['destination'] == destination]
            self.emit(kind, flows=targets, destination=destination, **data)
        def advertise(peer, msg):
            self.advertise(peer, dict(msg, group=ids[0]))
        return router(self.name, dict(self.s, source=flow['source'], sink=flow['destination']), advertise, publish)

    def task(self, coroutine):
        task = asyncio.create_task(coroutine)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def emit(self, kind, **data):
        data.setdefault('stamp', time.monotonic())
        if not self.outbox:
            asyncio.get_running_loop().call_soon(self.flush)
        self.outbox.append(dict(kind=kind, generation=self.generation, **data))

    def flush(self):
        # One management write per event-loop turn; DATA and ACK remain individual TCP frames.
        send(self.control, self.outbox)
        self.outbox.clear()

    def advertise(self, peer, message):
        if self.profiles[peer].get('control'):
            token = (peer, self.streams[peer], message.get('seq')) if 'origin' in message else None
            if token:
                if token in self.advertising:
                    return
                self.advertising.add(token)
            self.transport(peer, message, token)
        else:
            send(self.streams[peer], message)
        if message['kind'] != 'hello':
            self.emit('control', peer=peer, message=message)

    def refresh(self):
        now = time.monotonic()
        costs = {peer: self.profiles[peer]['ms'] + self.profiles[peer]['service']
                 for peer, seen in self.last.items() if now - seen < 0.55}
        for peer in self.costs.keys() - costs.keys():
            self.emit('unreachable', peer=peer)
        for peer in costs.keys() - self.costs.keys():
            self.emit('reachable', peer=peer)
        self.costs = costs
        for router in self.routers.values():
            router.update(costs)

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
                send(writer, dict(token=self.token, name=self.name, generation=self.generation))
            hello = json.loads(await asyncio.wait_for(reader.readline(), 2))
            if not isinstance(hello, dict) or hello.get('token') != self.token:
                return
            peer = hello.get('name')
            if peer not in self.profiles or peer in self.streams or self.profiles[peer]['cut']:
                return
            if expected and peer != expected:
                return
            if not expected:
                send(writer, dict(token=self.token, name=self.name, generation=self.generation))
            self.peers[peer] = hello['generation']
            self.streams[peer] = writer
            self.last[peer] = time.monotonic()
            self.emit('open', peer=peer, local=writer.get_extra_info('sockname')[1],
                      remote=writer.get_extra_info('peername')[1])
            self.refresh()
            while raw := await reader.readline():
                if self.streams.get(peer) is not writer:
                    break
                stamp = time.monotonic()
                msg = json.loads(raw)
                self.last[peer] = stamp
                if peer not in self.costs:
                    self.refresh()
                if msg['kind'] == 'hello':
                    continue
                if msg['kind'] in ('DATA', 'ACK'):
                    self.receive(peer, msg, stamp)
                else:
                    self.routers[msg['group']].receive(peer, msg)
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
            # Interleave full refreshes across neighbors. Changes still flood immediately.
            peers = sorted(self.streams)
            for peer in peers:
                self.advertise(peer, dict(kind='hello'))
            if peers:
                peer = peers[tick % len(peers)]
                if self.profiles[peer].get('control'):
                    for group, router in self.routers.items():
                        # Bound periodic work per heartbeat, not the change flood. Advance
                        # separately for each peer so all origins are advertised even after loss.
                        messages = router.refresh()
                        start = self.refresh_at[peer, group]
                        for message in messages[start:start+6]:
                            router.send(peer, message)
                        self.refresh_at[peer, group] = start+6 if start+6 < len(messages) else 0
            await asyncio.sleep(.15)

    def release(self, peer, queue, now):
        # Ignore timers belonging to an old connection. Release service slots even
        # if this peer never gets another frame; propagation is not queue time.
        if self.queue.get(peer) is not queue or not queue or queue[0][0] > now:
            return
        while queue and queue[0][0] <= now:
            queue.pop(0)
        self.emit('queue', peer=peer, slots=[item for _, item in queue])

    def transport(self, peer, msg, token=None):
        stream = self.streams.get(peer)
        p = self.profiles[peer]
        info = dict(peer=peer, frame=msg['kind'])
        if 'id' in msg:
            info.update(id=msg['id'], hop=msg['hop'], flow=msg['flow'])
        def dropped(reason, **details):
            if token:
                self.advertising.discard(token)
            self.emit('drop', **info, reason=reason, **details)
        if stream is None:
            dropped('closed')
            return
        now = time.monotonic()
        queue = self.queue[peer]
        if queue:
            self.release(peer, queue, now)
        if len(queue) >= p.get('slots', 4):
            dropped('overflow')
            return
        start = queue[-1][0] if queue else now
        ready = start + p['service'] / 1000
        loop = asyncio.get_running_loop()
        if ready > now:
            slot = dict(id=msg.get('id'), frame=msg['kind'])
            if 'flows' in self.s:
                slot['flow'] = msg.get('flow')
            queue.append((ready, slot))
            self.emit('queue', peer=peer, slots=[item for _, item in queue])
        self.emit('flight', **info, wait=round((start-now)*1000, 2), service=p['service'],
                  ms=round((ready-now)*1000 + p['ms']))

        def transmit():
            if token:
                self.advertising.discard(token)
            if self.streams.get(peer) is not stream:
                dropped('closed', inFlight=True)
            elif self.rng.randrange(100) < p['ack' if msg['kind'] == 'ACK' else 'loss']:
                dropped('loss', inFlight=True)
            else:
                send(stream, msg)
                self.emit('tx', **info)

        def propagate():
            if self.streams.get(peer) is not stream:
                dropped('closed', inFlight=True)
                return
            if ready > now:
                self.release(peer, queue, ready)
                self.emit('served', **info)
            callback = transmit
            if 'effects' in p:
                wire = Transmission(self, stream, info, dropped)
                for kind, fault in reversed(p['effects']):
                    action = FAULTS[kind].transmit
                    callback = lambda f=fault, fn=action, then=callback: fn(wire, f, then)
            loop.call_later(p['ms'] / 1000, callback)

        if ready > now:
            loop.call_at(ready, propagate)
        else:
            propagate()

    def next_hop(self, peer):
        self.attempt += 1
        return (self.name, self.generation, peer, self.peers.get(peer), self.attempt)

    def return_ack(self, msg):
        # Follow this attempt's actual path in reverse, through the same queues and faults.
        peer = msg['back'].pop()
        msg['hop'] = self.next_hop(peer)
        self.transport(peer, msg)

    def receive(self, peer, msg, stamp):
        seq, flow = msg['id'], msg['flow']
        policy = self.policies[flow]
        if msg['kind'] == 'ACK':
            if msg.get('back'):
                self.emit('relayAck', flow=flow, id=seq, peer=peer, hop=msg['hop'], frame='ACK', stamp=stamp)
                self.return_ack(msg)
                return
            self.emit('ack', flow=flow, id=seq, peer=peer, hop=msg['hop'], stamp=stamp)
            if seq in self.pending and tuple(msg.get('origin', msg['hop'])) in self.pending[seq][1]:
                self.pending[seq][0].set()
            return
        destination = self.name == self.flows[flow]['destination']
        if policy.end and not destination:
            # Suppress copies of an attempt, not the source's next attempt at the same packet.
            duplicate = not self.seen.execute('INSERT OR IGNORE INTO relayed VALUES (?,?)', (seq, msg['attempt'])).rowcount
        else:
            duplicate = not self.seen.execute('INSERT OR IGNORE INTO seen VALUES (?)', (seq,)).rowcount
        self.emit('duplicate' if duplicate else 'receive', flow=flow, id=seq, peer=peer, hop=msg['hop'], stamp=stamp)
        if policy.confirms(destination):
            ack = dict(kind='ACK', flow=flow, id=seq, hop=msg['hop'])
            if policy.end:
                self.return_ack(dict(ack, origin=msg['origin'], back=msg['path'].copy()))
            else:
                self.transport(peer, ack)
        if duplicate:
            return
        msg['path'].append(self.name)
        if destination:
            self.emit('deliver', flow=flow, id=seq, path=msg['path'],
                      stamp=stamp, ms=round((stamp - msg['sent']) * 1000))
        else:
            self.task(self.forward(msg))

    async def forward(self, msg):
        seq, flow = msg['id'], msg['flow']
        policy = self.policies[flow]
        waits = policy.waits(len(msg['path']) == 1)
        ack, attempted, hops = asyncio.Event(), set(), set()
        if waits:
            self.pending[seq] = (ack, hops)
        previous = None
        try:
            for attempt in range(1 + self.s.get('retries', 3)):
                if attempt:
                    self.emit('retry', flow=flow, id=seq, attempt=attempt)
                route = self.forwarding[flow].choose(msg['path'], previous, self.flows[flow]['destination'])
                peer = route[1] if len(route) > 1 else None
                if peer:
                    previous = peer
                    attempted.add(peer)
                if waits:
                    self.emit('pending', flow=flow, id=seq, peer=peer, attempt=attempt, peers=sorted(attempted))
                if peer:
                    hop = self.next_hop(peer)
                    hops.add(hop)
                    if waits and policy.end:
                        msg.update(origin=hop, attempt=attempt)
                    self.transport(peer, dict(msg, hop=hop))
                else:
                    self.emit('drop', flow=flow, id=seq, reason='no route')
                if not waits:
                    return
                try:
                    await asyncio.wait_for(ack.wait(), self.s['timeout'] / 1000)
                    return
                except asyncio.TimeoutError:
                    self.emit('timeout', flow=flow, id=seq, peer=previous)
            self.emit('exhausted', flow=flow, id=seq)
        finally:
            if waits:
                del self.pending[seq]
            self.emit('settled', flow=flow, id=seq)

    def originate(self, seq, flow):
        self.seen.execute('INSERT INTO seen VALUES (?)', (seq,))
        stamp = time.monotonic()
        self.emit('send', flow=flow, id=seq, stamp=stamp)
        self.task(self.forward(dict(kind='DATA', flow=flow, id=seq, sent=stamp, path=[self.name])))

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
                if 'packet' in cmd and self.name == self.flows[cmd['flow']]['source']:
                    self.originate(cmd['packet'], cmd['flow'])
                if 'observe' in cmd:
                    peer = cmd['observe']
                    self.emit('signal', peer=peer, pauseId=cmd['pauseId'], seenAt=self.last.get(peer))
                if 'profiles' in cmd:
                    installed = time.monotonic()
                    self.profiles = cmd['profiles']
                    for peer in list(self.streams):
                        if self.profiles[peer]['cut']:
                            self.disconnect(peer)
                    self.refresh()
                    self.emit('configured', revision=cmd['revision'], stamp=installed)


async def main(name, *fds):
    if os.name == 'nt':
        listener, control = (socket.fromshare(bytes.fromhex(data)) for data in json.load(sys.stdin.buffer))
    else:
        listener, control = (socket.socket(fileno=int(fd)) for fd in fds)
    reader, writer = await asyncio.open_connection(sock=control)
    config = json.loads(await reader.readline())
    node = Node(name, writer, config)
    with precise_timers():
        await node.run(listener, reader)


if __name__ == '__main__':
    asyncio.run(main(*sys.argv[1:]))
