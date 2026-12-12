"""Run sequentially: python3 tests/guard.py python3 -m tests.measure2d"""
import os
import time
from pathlib import Path

from nw_sim.history import History
from nw_sim.scenario import examples, load, PRESETS
from tests.measure import server


def graph(control=False):
    nodes = [dict(id=f'N{i}', x=300*(i%6), y=200*(i//6)) for i in range(30)]
    pairs = [(i,(i+1)%30) for i in range(30)]
    pairs += [(i,i+15) for i in range(15)]
    if control:
        pairs += [(i,i+5) for i in range(15)]
    links = [dict(a=f'N{i}',b=f'N{j}',ms=5,control=control) for i,j in pairs]
    return load(PRESETS/'triangle.json') | dict(nodes=nodes, links=links, source='N0', sink='N8')


def scale(api, mode, control):
    s = graph(control)
    start = time.monotonic()
    key = api('start', dict(mode=mode, scenario=s))['key']
    while True:
        view = api('view')['view']
        elapsed = time.monotonic()-start
        if (view['summary']['status']=='running' and len(view['connections'])==len(s['links'])
                and view['nodes']['N0']['path']):
            break
        assert elapsed < 15, (elapsed, view['summary'])
        time.sleep(.01)
    workers = [Path('/proc')/str(n['pid']) for n in view['nodes'].values()]
    def memory():
        return sum(int((p/'statm').read_text().split()[1])*os.sysconf('SC_PAGE_SIZE') for p in workers)
    rss = memory()
    api('send', dict(key=key,interval=100))
    for _ in range(20):
        time.sleep(.1)
        view = api('view')['view']
        rss = max(rss, memory())
        assert time.monotonic()-start < 30, view['summary']
    api('stop', dict(key=key))
    summary = api('view')['view']['summary']
    left = sum(p.exists() for p in workers)
    print('30',len(s['links']),mode,'ready seconds',elapsed,'peak worker bytes',rss,'sent',summary['send'],
          'delivered',summary['deliver'],'left',left,flush=True)
    assert not left and summary['status']=='stopped' and summary['recordingError'] is None and summary['send']
    assert summary['send'] >= .95 * max(20, summary['planned'])
    if not control:
        assert elapsed <= 2 and rss <= 750_000_000


def main():
    db = Path.home()/'gates.db'
    s = examples()['bottleneck']['scenario']
    with server(db) as api:
        key = api('start', dict(mode='dv',scenario=s))['key']
        while True:
            view = api('view')['view']
            assert view['summary']['status'] in ('starting','running'), view['summary']
            if view['summary']['elapsed'] >= 10000:
                break
            time.sleep(.1)
        api('stop',dict(key=key))
        h = History(db, reader=True)
        served = [e for e in h.events(key,'served') if e['node']=='A' and e['peer']=='B' and 0<=e['occurred']<10000]
        done = h.view(key)
        counts = [x['counts']['deliver'] for x in done['byFlow'].values()]
        print('A→B 10s',len(served),'flow arrivals',counts,'total',done['counts']['deliver'],flush=True)
        arrivals = [e for e in h.events(key, 'deliver') if 0 <= e['occurred'] < 10000]
        print('load arrivals', len(arrivals), flush=True)
        assert 108 <= len(arrivals) <= len(served) <= 121 and all(counts) and sum(counts)==done['counts']['deliver']
        h.db.close()
        for mode in ('dv', 'ls'):
            scale(api, mode, False)
        scale(api, 'ls', True)


if __name__ == '__main__':
    main()
