import time

from .protocol import Router, shortest


class LinkState(Router):
    label = '링크 상태'
    reason = '양쪽이 알린 링크의 최단 경로'
    columns = ['알린 노드', '이웃과 비용 (ms)']
    evidence = 'database'

    def __init__(self, name, s, send, emit):
        self.database = {}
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
        path = shortest(graph, me, self.sink)
        cost = sum(graph[a][b] for a, b in zip(path, path[1:])) if path else None
        self.publish(path, database={u: m['costs'] for u, m in self.database.items()}, cost=cost)

    @staticmethod
    def rows(e, peers):
        for name, neighbors in e['database'].items():
            yield [name, ' · '.join(f'{p} {ms}' for p, ms in neighbors.items()) or '없음']
