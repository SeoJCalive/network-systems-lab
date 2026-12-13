from .protocol import Router


class DistanceVector(Router):
    label = 'Distance vector (DV)'
    reason = 'Lowest total cost through a neighbor'
    columns = ['Neighbor', 'Cost', "Neighbor's offer", 'Total (ms)']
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
            raise ValueError('Check the route offer.')
        for peer in peers:
            offer = e['offers'].get(peer)
            total, proposal = '—', 'Not received'
            if offer:
                path = offer['path']
                proposal = 'No route'
                if path:
                    proposal = ' → '.join(path) + f" · {offer['cost']}"
                    total = ('Loop excluded' if e['node'] in path else
                             str(e['costs'][peer] + offer['cost']) + (' selected' if e['path'][1:2] == [peer] else ''))
            yield [peer, e['costs'].get(peer, '—'), proposal, total]
