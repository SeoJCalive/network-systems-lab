"""One destination per experiment. Only the fixed planner reads the initial graph."""
import heapq
import time


def shortest(graph, src, dst):
    queue = [(0, [src])]
    visited = set()
    while queue:
        cost, path = heapq.heappop(queue)
        u = path[-1]
        if u == dst:
            return path
        if u in visited:
            continue
        visited.add(u)
        for v, weight in graph.get(u, {}).items():
            if v not in visited:
                heapq.heappush(queue, (cost + weight, path + [v]))
    return []


def fixed_paths(s):
    graph = {n['id']: {} for n in s['nodes']}
    for link in s['links']:
        a, b = link['a'], link['b']
        graph[a][b] = graph[b][a] = link['ms']
    primary = shortest(graph, s['source'], s['sink'])
    # A simple path costs <= 19,000. Minimize shared edges before latency.
    for a, b in zip(primary, primary[1:]):
        graph[a][b] += 20000
        graph[b][a] += 20000
    backup = shortest(graph, s['source'], s['sink'])
    return [primary] if primary == backup else [primary, backup]


class Router:
    def __init__(self, name, s, mode, send, emit):
        self.name, self.sink = name, s['sink']
        self.mode, self.send, self.emit = mode, send, emit
        self.costs = {}
        self.offers = {}
        self.database = {}
        self.paths = fixed_paths(s) if mode == 'fixed' else []
        self.options = {}
        self.path = []
        self.offer = None
        self.compute()

    def update(self, costs):
        if costs == self.costs:
            return
        added = costs.keys() - self.costs.keys()
        for peer in self.costs.keys() - costs.keys():
            self.offers.pop(peer, None)
        self.costs = costs
        if self.mode == 'ls':
            for peer in added:
                for msg in self.database.values():
                    if msg['origin'] != self.name:
                        self.send(peer, msg)
            self.receive(None, dict(kind='LSA', origin=self.name, seq=time.monotonic_ns(), costs=costs))
        else:
            self.compute(refresh=added)

    def receive(self, peer, msg):
        if self.mode == 'ls':
            origin = msg['origin']
            if self.database.get(origin, {}).get('seq', -1) >= msg['seq']:
                return
            self.database[origin] = msg
            for neighbor in self.costs:
                if neighbor != peer:
                    self.send(neighbor, msg)
        else:
            self.offers[peer] = msg
        self.compute()

    def compute(self, refresh=()):
        me = self.name
        if self.mode == 'ls':
            # Require both endpoints to advertise the adjacency, including after a partition.
            graph = {u: {v: w for v, w in m['costs'].items()
                         if u in self.database.get(v, {}).get('costs', {})}
                     for u, m in self.database.items()}
            path = shortest(graph, me, self.sink)
            cost = sum(graph[a][b] for a, b in zip(path, path[1:])) if path else None
            table = dict(database={u: m['costs'] for u, m in self.database.items()}, cost=cost)
        elif self.mode == 'dv':
            # Bellman-Ford for the sink. Carry a path for loop rejection.
            candidates = [(0, [me])] if me == self.sink else []
            for peer, offer in self.offers.items():
                if offer['path'] and me not in offer['path']:
                    candidates.append((self.costs[peer] + offer['cost'], [me] + offer['path']))
            cost, path = min(candidates, default=(None, []))
            self.advertise(dict(kind='DV', path=path, cost=cost), refresh)
            table = dict(offers=self.offers.copy(), cost=cost)
        else:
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
            table = dict(paths=self.paths, ready=list(self.options))
        # An offer, adjacency or backup can change without changing the best path.
        self.emit('table', costs=self.costs, path=path, **table)
        if path != self.path:
            self.path = path
            self.emit('route', path=path)

    def advertise(self, msg, refresh):
        for peer in self.costs if msg != self.offer else refresh:
            self.send(peer, msg)
        self.offer = msg

    def choose(self, trace, avoid=None):
        if self.mode != 'fixed':
            return self.path if not set(self.path[1:]).intersection(trace) else []
        # The trace must be an exact prefix, even where the two routes rejoin.
        choices = [suffix for i, suffix in self.options.items()
                   if self.paths[i][:len(trace)] == trace]
        return next((p for p in choices if p[1] != avoid), choices[0] if choices else [])
