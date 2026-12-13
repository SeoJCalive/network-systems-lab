"""Reducer rules, display units and comparison statistics share event names."""
from dataclasses import dataclass
from statistics import median
from typing import Callable


@dataclass(frozen=True)
class Metric:
    event: str
    label: str
    unit: str = 'packets'
    add: Callable = lambda state, e: 1
    result: Callable = None
    statistic: Callable = median


METRICS = {
    'planned': Metric('slot', 'Planned', add=lambda s, e: e['count']),
    'dispatch': Metric('dispatch', 'Send requests'),
    'send': Metric('send', 'Sent'),
    'deliver': Metric('deliver', 'Unique arrivals'),
    'latency': Metric('deliver', 'Mean latency', 'ms', lambda s, e: e['ms'],
                      lambda c: round(c['latency'] / c['deliver'], 1) if c['deliver'] else None),
    'skipped': Metric('skipped', 'Missed sends', add=lambda s, e: e['count']),
    'retry': Metric('retry', 'Retries'),
    'drop': Metric('drop', 'Drops'),
    'overflow': Metric('drop', 'Queue overflow', add=lambda s, e: int(e.get('reason') == 'overflow')),
    'routeChanges': Metric('route', 'Source route changes', add=lambda s, e: int(s['routed'] and e['node'] == s['source'])),
    'ack': Metric('ack', 'ACKs received'),
    'duplicate': Metric('duplicate', 'Duplicates ignored'),
    'exhausted': Metric('exhausted', 'Retry limit reached'),
    'control': Metric('control', 'Route updates'),
    'redelivery': Metric('redelivery', 'Redeliveries'),
    'controlDrops': Metric('drop', 'Control messages dropped', add=lambda s, e: int('id' not in e)),
    'unfinished': Metric('drained', 'Unfinished', add=lambda s, e: len(e['remaining'])),
    'deliveryRate': Metric(None, 'Final delivery rate', '%'),
    'throughput': Metric(None, 'Arrivals while sending', 'packets/s'),
    'firstArrival': Metric(None, 'Run start to first arrival', 'ms'),
    'recovery': Metric(None, 'Fault to first arrival', 'ms'),  # Computed in the selected fault window.
}
BY_EVENT = {}
for key, metric in METRICS.items():
    if metric.event:
        BY_EVENT.setdefault(metric.event, []).append((key, metric.add))
