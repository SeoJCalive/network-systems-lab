"""One destination per experiment. Only the fixed planner reads the initial graph."""
import heapq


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


class Router:
    """Shared publication and loop rejection; modes own their evidence and advertisements."""
    def __init__(self, name, s, send, emit):
        self.name, self.sink = name, s['sink']
        self.send, self.emit = send, emit
        self.costs = {}
        self.offers = {}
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
        self.compute(added)

    def receive(self, peer, msg):
        if self.offers.get(peer) != msg:
            self.offers[peer] = msg
            self.compute()

    def refresh(self):
        return [self.offer] if self.offer else []

    def publish(self, path, **table):
        self.emit('table', costs=self.costs, path=path, **table)
        if path != self.path:
            self.path = path
            self.emit('route', path=path)

    def advertise(self, msg, refresh):
        for peer in self.costs if msg != self.offer else refresh:
            self.send(peer, msg)
        self.offer = msg

    def choose(self, trace, avoid=None):
        return self.path if not set(self.path[1:]).intersection(trace) else []
