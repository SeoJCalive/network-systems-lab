"""Reducer rules, display units and comparison statistics share event names."""
from dataclasses import dataclass
from statistics import median
from typing import Callable


@dataclass(frozen=True)
class Metric:
    event: str
    label: str
    unit: str = '건'
    add: Callable = lambda state, e: 1
    result: Callable = None
    statistic: Callable = median


METRICS = {
    'planned': Metric('slot', '계획', add=lambda s, e: e['count']),
    'dispatch': Metric('dispatch', '전송 요청'),
    'send': Metric('send', '실제 전송'),
    'deliver': Metric('deliver', '중복 제외 도착'),
    'latency': Metric('deliver', '평균 지연', 'ms', lambda s, e: e['ms'],
                      lambda c: round(c['latency'] / c['deliver'], 1) if c['deliver'] else None),
    'skipped': Metric('skipped', '계획 누락', add=lambda s, e: e['count']),
    'retry': Metric('retry', '재전송'),
    'drop': Metric('drop', '버림'),
    'overflow': Metric('drop', '대기열 초과', add=lambda s, e: int(e.get('reason') == 'overflow')),
    'routeChanges': Metric('route', '출발지 경로 변경', add=lambda s, e: int(s['routed'] and e['node'] == s['source'])),
    'ack': Metric('ack', 'ACK 수신'),
    'duplicate': Metric('duplicate', '중복 무시'),
    'exhausted': Metric('exhausted', '재전송 한도 도달'),
    'control': Metric('control', '경로 알림'),
    'redelivery': Metric('redelivery', '같은 패킷 다시 전달'),
    'controlDrops': Metric('drop', '제어 메시지 버림', add=lambda s, e: int('id' not in e)),
    'unfinished': Metric('drained', '미완료', add=lambda s, e: len(e['remaining'])),
    'deliveryRate': Metric(None, '최종 도착률', '%'),
    'throughput': Metric(None, '전송 중 도착', '건/초'),
    'firstArrival': Metric(None, '실행 시작 → 첫 도착', 'ms'),
    'recovery': Metric(None, '장애 후 첫 도착까지', 'ms'),  # Computed in the selected fault window.
}
BY_EVENT = {}
for key, metric in METRICS.items():
    if metric.event:
        BY_EVENT.setdefault(metric.event, []).append((key, metric.add))
