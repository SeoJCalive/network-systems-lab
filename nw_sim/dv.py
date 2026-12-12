from .protocol import Router


class DistanceVector(Router):
    label = '거리 벡터(DV)'
    reason = '이웃까지의 비용과 남은 비용의 합이 가장 작은 길'
    columns = ['이웃', '비용', '이웃의 제안', '합계 (ms)']
    evidence = 'offers'

    def compute(self, refresh=()):
        me = self.name
        # Bellman-Ford for the sink. Carry a path for loop rejection.
        candidates = [(0, [me])] if me == self.sink else []
        for peer, offer in self.offers.items():
            if offer['path'] and me not in offer['path']:
                candidates.append((self.costs[peer] + offer['cost'], [me] + offer['path']))
        cost, path = min(candidates, default=(None, []))
        self.advertise(dict(kind='DV', path=path, cost=cost), refresh)
        self.publish(path, offers=self.offers.copy(), cost=cost)

    @staticmethod
    def rows(e, peers):
        if not all(isinstance(o['path'], list) for o in e['offers'].values()):
            raise ValueError('경로 제안을 확인하세요.')
        for peer in peers:
            offer = e['offers'].get(peer)
            total, proposal = '—', '미수신'
            if offer:
                path = offer['path']
                proposal = '경로 없음'
                if path:
                    proposal = ' → '.join(path) + f" · {offer['cost']}"
                    total = ('순환 제외' if e['node'] in path else
                             str(e['costs'][peer] + offer['cost']) + (' 선택' if e['path'][1:2] == [peer] else ''))
            yield [peer, e['costs'].get(peer, '—'), proposal, total]
