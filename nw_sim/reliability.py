"""Who keeps a timer and who owes an ACK for each DATA frame."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Reliability:
    label: str
    hop: bool = False
    end: bool = False

    def waits(self, source):
        return self.hop or (self.end and source)

    def confirms(self, destination):
        return self.hop or (self.end and destination)


SCHEMES = {'none': Reliability('재전송 없음'), 'hop': Reliability('구간마다 확인', hop=True),
           'end': Reliability('목적지에서 확인', end=True)}
MAX_RETRIES = 10


def scheme(s, flow):
    return flow.get('reliability', s.get('reliability', 'hop'))


def signature(s):
    return dict(reliability=s.get('reliability', 'hop'), retries=s.get('retries', 3),
                overrides={f['id']: f['reliability'] for f in s.get('flows', []) if 'reliability' in f})
