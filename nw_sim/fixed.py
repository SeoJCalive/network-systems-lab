from .protocol import Router, shortest


def fixed_paths(s):
    graph = {n['id']: {} for n in s['nodes']}
    for link in s['links']:
        a, b = link['a'], link['b']
        graph[a][b] = graph[b][a] = link['ms']
    primary = shortest(graph, s['source'], s['sink'])
    # A simple path costs <= 29,000. Minimize shared edges before latency.
    for a, b in zip(primary, primary[1:]):
        graph[a][b] += 30000
        graph[b][a] += 30000
    backup = shortest(graph, s['source'], s['sink'])
    return [primary] if primary == backup else [primary, backup]


class Fixed(Router):
    scope = ('source', 'destination')
    label = '고정 경로'
    reason = '주 경로 우선'
    columns = ['후보', '경로', '사용 여부']
    evidence = 'paths'

    def __init__(self, name, s, send, emit):
        self.paths = fixed_paths(s)
        super().__init__(name, s, send, emit)

    def compute(self, refresh=()):
        me = self.name
        # Propagate downstream availability separately for each pinned path.
        self.options = {}
        for i, route in enumerate(self.paths):
            if me not in route:
                continue
            suffix = route[route.index(me):]
            if len(suffix) == 1 or i in self.offers.get(suffix[1], {}).get('ready', []):
                self.options[i] = suffix
        path = next(iter(self.options.values()), [])
        self.advertise(dict(kind='FIXED', ready=list(self.options)), refresh)
        self.publish(path, paths=self.paths, ready=list(self.options))

    @staticmethod
    def rows(e, peers):
        ready = e['ready']
        if not isinstance(ready, list) or not isinstance(e['paths'], list):
            raise ValueError('고정 경로를 확인하세요.')
        for i, path in enumerate(e['paths']):
            if not isinstance(path, list):
                raise ValueError('고정 경로를 확인하세요.')
            status = ('불가' if not path else '경유 안 함' if e['node'] not in path else
                      '불가' if i not in ready else '선택' if i == ready[0] else '대기')
            yield ['예비' if i else '주', ' → '.join(path) or '경로 없음', status]

    def choose(self, trace, avoid=None, destination=None):
        # The trace must be an exact prefix, even where the two routes rejoin.
        choices = [suffix for i, suffix in self.options.items()
                   if self.paths[i][:len(trace)] == trace]
        return next((p for p in choices if p[1] != avoid), choices[0] if choices else [])
