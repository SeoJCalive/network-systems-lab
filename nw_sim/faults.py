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
    clear: str = '해제'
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
    'pause': Fault('일시 정지', 'node', action='suspend', clear='해제 · 재개'),
    'down': Fault('강제 종료', 'node', action='terminate', clear='해제 · 재시작'),
    'cut': Fault('연결 끊기', 'link', cut),
    'latency': Fault('지연 추가', 'link', lambda p, f: p.update(ms=p['ms'] + f['value']),
                     parameter='추가 지연', unit='ms', maximum=2000),
    'loss': Fault('손실', 'link', loss, parameter='손실률', unit='%', maximum=100, ack=True),
    'congestion': Fault('혼잡', 'link', lambda p, f: p.update(service=max(p['service'], f['value'])),
                        parameter='건당 처리 시간', unit='ms', maximum=2000),
    'partition': Fault('망 분할', 'group', cut),
    'jitter': Fault('지연 변동(지터)', 'link', parameter='추가 지연 0~', unit='ms', maximum=2000, transmit=jitter),
    'reorder': Fault('순서 역전', 'link', parameter='두 프레임 역전율', unit='%', maximum=100, transmit=reorder),
    'duplicate': Fault('복제', 'link', parameter='복제율', unit='%', maximum=100, transmit=duplicate),
    'oneway': Fault('단방향 차단', 'link', directional=True, transmit=block),
}
