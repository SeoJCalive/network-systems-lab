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
    label = 'Fixed route'
    reason = 'Prefer the primary route'
    columns = ['Option', 'Route', 'Status']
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
            raise ValueError('Check the fixed route.')
        for i, path in enumerate(e['paths']):
            if not isinstance(path, list):
                raise ValueError('Check the fixed route.')
            status = ('Unavailable' if not path else 'Bypasses node' if e['node'] not in path else
                      'Unavailable' if i not in ready else 'Active' if i == ready[0] else 'Standby')
            yield ['Backup' if i else 'Primary', ' → '.join(path) or 'No route', status]

    def choose(self, trace, avoid=None, destination=None):
        # The trace must be an exact prefix, even where the two routes rejoin.
        choices = [suffix for i, suffix in self.options.items()
                   if self.paths[i][:len(trace)] == trace]
        return next((p for p in choices if p[1] != avoid), choices[0] if choices else [])
