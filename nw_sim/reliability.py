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


SCHEMES = {'none': Reliability('No retries'), 'hop': Reliability('Hop-by-hop ACK', hop=True),
           'end': Reliability('End-to-end ACK', end=True)}
MAX_RETRIES = 10


def scheme(s, flow):
    return flow.get('reliability', s.get('reliability', 'hop'))


def signature(s):
    return dict(reliability=s.get('reliability', 'hop'), retries=s.get('retries', 3),
                overrides={f['id']: f['reliability'] for f in s.get('flows', []) if 'reliability' in f})
