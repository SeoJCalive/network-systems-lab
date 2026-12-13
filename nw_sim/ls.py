import time

from .protocol import Router, shortest


class LinkState(Router):
    scope = ()  # one LSDB and one flood per node
    label = 'Link state (LS)'
    reason = 'Shortest path over links advertised by both ends'
    columns = ['Advertising node', 'Neighbors and costs (ms)']
    evidence = 'database'

    def __init__(self, name, s, send, emit):
        self.database = {}
        self.destinations = dict.fromkeys(f['destination'] for f in s['flows']) if 'flows' in s else [s['sink']]
        super().__init__(name, s, send, emit)

    def update(self, costs):
        if costs == self.costs:
            return
        added = costs.keys() - self.costs.keys()
        self.costs = costs
        for peer in added:
            for msg in self.database.values():
                if msg['origin'] != self.name:
                    self.send(peer, msg)
        self.receive(None, dict(kind='LSA', origin=self.name, seq=time.monotonic_ns(), costs=costs))

    def receive(self, peer, msg):
        origin = msg['origin']
        if self.database.get(origin, {}).get('seq', -1) >= msg['seq']:
            return
        self.database[origin] = msg
        for neighbor in self.costs:
            if neighbor != peer:
                self.send(neighbor, msg)
        self.compute()

    def refresh(self):
        return list(self.database.values())

    def compute(self):
        me = self.name
        # Require both endpoints to advertise the adjacency, including after a partition.
        graph = {u: {v: w for v, w in m['costs'].items()
                     if u in self.database.get(v, {}).get('costs', {})}
                 for u, m in self.database.items()}
        database = {u: m['costs'] for u, m in self.database.items()}
        for i, dst in enumerate(self.destinations):
            path = shortest(graph, me, dst)
            cost = sum(graph[a][b] for a, b in zip(path, path[1:])) if path else None
            # The ordered stream replaces the node's LSDB before its dependent paths.
            self.publish(path, dst, cost=cost, **(dict(shared=True) if i else dict(database=database)))

    @staticmethod
    def rows(e, peers):
        for name, neighbors in e['database'].items():
            yield [name, ' · '.join(f'{p} {ms}' for p, ms in neighbors.items()) or 'None']
