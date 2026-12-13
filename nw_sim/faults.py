"""A fault owns its UI, matching conditions and incident profile or process action.
Profiles are rebuilt from the active set, so removal undoes only that contribution.
"""
import asyncio
from dataclasses import dataclass
from typing import Callable


@dataclass(frozen=True)
class Fault:
    label: str
    target: str
    apply: Callable = None
    action: str = ''
    clear: str = 'Clear'
    parameter: str = ''
    unit: str = ''
    maximum: int = 0
    ack: bool = False
    transmit: Callable = None
    directional: bool = False

    def touches(self, t, a, b):
        if self.target == 'group':
            return (a in t) != (b in t)
        if self.target == 'node':
            return b == t
        return t == ':'.join(sorted((a, b)))

    def endpoints(self, s, target):
        if self.action:
            return set()
        return {n for l in s['links'] if self.touches(target, l['a'], l['b']) for n in (l['a'], l['b'])}

    def signature(self, f):
        t = f['target']
        return f['type'], tuple(sorted(t)) if isinstance(t, list) else t, f.get('value'), f.get('ackOnly', False), f.get('sender')

    def observes(self, f, node, peer):
        return self.touches(f['target'], node, peer) and (not self.directional or peer == f['sender'])

    def public(self):
        return {k: v for k, v in vars(self).items() if k not in ('apply', 'transmit')}


def loss(p, f):
    p['ack'] = max(p['ack'], f['value'])
    if not f.get('ackOnly'):
        p['loss'] = max(p['loss'], f['value'])


def cut(p, f):
    p['cut'] = True


def jitter(wire, f, write):
    delay = wire.node.rng.randint(0, f['value'])
    wire.record(f, True, extra=delay)
    asyncio.get_running_loop().call_later(delay/1000, write)


def duplicate(wire, f, write):
    if wire.draw(f):
        wire.copy()
        write()
    write()


def reorder(wire, f, write):
    # One opportunity per adjacent pair on this stream. Never hold a lone ACK indefinitely.
    key = (wire.stream, f['fid'])
    held = wire.node.held
    if key not in held:
        def release():
            del held[key]
            write()
        timer = asyncio.get_running_loop().call_later(.25, release)
        held[key] = timer, write, wire.info.get('id')
        return
    timer, first, packet = held.pop(key)
    timer.cancel()
    if wire.draw(f, previous=packet):
        write()
        first()
    else:
        first()
        write()


def block(wire, f, write):
    wire.record(f, True)
    wire.drop('oneway', inFlight=True)


FAULTS = {
    'pause': Fault('Pause', 'node', action='suspend', clear='Clear · Resume'),
    'down': Fault('Terminate', 'node', action='terminate', clear='Clear · Restart'),
    'cut': Fault('Cut link', 'link', cut),
    'latency': Fault('Add delay', 'link', lambda p, f: p.update(ms=p['ms'] + f['value']),
                     parameter='Extra delay', unit='ms', maximum=2000),
    'loss': Fault('Loss', 'link', loss, parameter='Loss rate', unit='%', maximum=100, ack=True),
    'congestion': Fault('Congestion', 'link', lambda p, f: p.update(service=max(p['service'], f['value'])),
                        parameter='Service time per frame', unit='ms', maximum=2000),
    'partition': Fault('Partition', 'group', cut),
    'jitter': Fault('Jitter', 'link', parameter='Extra delay 0–', unit='ms', maximum=2000, transmit=jitter),
    'reorder': Fault('Reordering', 'link', parameter='Frame pair swap rate', unit='%', maximum=100, transmit=reorder),
    'duplicate': Fault('Duplication', 'link', parameter='Duplication rate', unit='%', maximum=100, transmit=duplicate),
    'oneway': Fault('One-way block', 'link', directional=True, transmit=block),
}
