from .dv import DistanceVector
from .fixed import Fixed
from .ls import LinkState

ROUTERS = dict(fixed=Fixed, dv=DistanceVector, ls=LinkState)


def evidence(s, mode, table):
    node = table['node']
    peers = [l['b'] if node == l['a'] else l['a'] for l in s['links'] if node in (l['a'], l['b'])]
    router = ROUTERS[mode]
    if router.evidence not in table:
        raise ValueError('Check the route evidence.')
    return list(router.rows(table, peers))
