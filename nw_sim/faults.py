"""A fault owns its UI, matching conditions and incident profile or process action.
Profiles are rebuilt from the active set, so removal undoes only that contribution.
"""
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
        return f['type'], tuple(sorted(t)) if isinstance(t, list) else t, f.get('value'), f.get('ackOnly', False)

    def public(self):
        return {k: v for k, v in vars(self).items() if k not in ('apply', 'transmit')}


def loss(p, f):
    p['ack'] = max(p['ack'], f['value'])
    if not f.get('ackOnly'):
        p['loss'] = max(p['loss'], f['value'])


def cut(p, f):
    p['cut'] = True


FAULTS = {
    'pause': Fault('일시 정지', 'node', action='suspend', clear='해제 · 재개'),
    'down': Fault('강제 종료', 'node', action='terminate', clear='해제 · 재시작'),
    'cut': Fault('단절', 'link', cut),
    'latency': Fault('지연 추가', 'link', lambda p, f: p.update(ms=p['ms'] + f['value']),
                     parameter='추가 지연', unit='ms', maximum=2000),
    'loss': Fault('손실', 'link', loss, parameter='손실률', unit='%', maximum=100, ack=True),
    'congestion': Fault('혼잡', 'link', lambda p, f: p.update(service=max(p['service'], f['value'])),
                        parameter='건당 처리 시간', unit='ms', maximum=2000),
    'partition': Fault('망 분할', 'group', cut),
}
