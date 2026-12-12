"""Sequential HTTP gates: python3 tests/guard.py python3 -m tests.measure2e [--long]."""
import json
import os
import shutil
import sys
import time
from collections import Counter
from pathlib import Path

from nw_sim.compare import measure
from nw_sim.history import History
from nw_sim.scenario import examples, load, PRESETS
from tests.measure import server, percentile
from tests.measure2d import graph
from tests.test_stage2e import triangle


def comparison(db):
    with server(db) as api:
        for s, mode in [(dict(examples()['bottleneck']['scenario'], duration=3000), 'dv'), (triangle(), 'compare')]:
            run = api('start', dict(scenario=s, mode=mode))
            deadline = time.monotonic() + 25
            while api('view?limit=1')['busy']:
                assert time.monotonic() < deadline
                time.sleep(.08)
            if mode == 'dv':
                h = History(db, reader=True)
                key = run['key']
                r = measure(h, key, None, [])
                served = sum(e['node']=='A' and e['peer']=='B' and 0<=e['occurred']<3000 for e in h.events(key,'served'))
                arrivals = sum(0<=e['occurred']<3000 for e in h.events(key,'deliver'))
                print('3s served / load / final / rate', served, arrivals, r['deliver'], r['throughput'], flush=True)
                assert r['send'] == 60 and 33 <= arrivals <= served <= 37 and arrivals < r['deliver']
                assert arrivals == r['loadDelivered'] and r['throughput'] == round(arrivals/3, 2)
                h.db.close()
            else:
                url = 'compare?batch=' + run['batch']
                data = api(url)
                assert len(data['runs']) == 3
                for r, one in zip(data['runs'], api(url+'&flow=F1')['runs']):
                    print('triangle', r['mode'], r['affected'], r['route'], r['recovery'], flush=True)
                    assert r['affected']==['F1'] and r['route'] is not None and r['recovery'] is not None
                    assert r['route'] >= 0 and r['zero'] <= r['confirmed'] + 1
                    assert r['byFlow']['F2']['route'] is None and r['byFlow']['F2']['recovery'] is None
                    assert all(r[k]==one[k] for k in ('route','recovery','arrival'))


def mesh():
    s = load(PRESETS/'mesh.json')
    for link in s['links']:
        if (link['a'],link['b']) == ('C','D'):
            link.update(capacity=40, slots=8)
        if (link['a'],link['b']) == ('A','C'):
            link.update(control=True)
    faults = [dict(type='pause', target='C'), dict(type='cut', target='A:D'), dict(type='down', target='B'),
              dict(type='loss', target='C:D', value=30), dict(type='jitter', target='A:C', value=80),
              dict(type='reorder', target='C:E', value=50), dict(type='duplicate', target='D:Sink', value=40),
              dict(type='oneway', target='B:E', sender='B')]
    return dict(s, duration=None, faults=[dict(faults[i%8], at=30000*(i+1), duration=4000) for i in range(24)])


def stress(db, large, seconds):
    assert shutil.disk_usage(db.parent).free >= 2*1024**3
    pairs = ([(f'N{i}',f'N{i+6}') for i in range(8)] if large else
             [('Host','Sink'), ('A','Sink'), ('B','D'), ('Host','D'), ('E','A'), ('Sink','C')])
    flows = [dict(id=f'F{i}', source=a, destination=b, pattern=dict(type='manual'))
             for i,(a,b) in enumerate(pairs, 1)]
    s = dict(graph() if large else mesh(), flows=flows)
    views = []
    with server(db) as api:
        key = api('start', dict(mode='ls',scenario=s))['key']
        deadline = time.monotonic()+15
        while True:
            v = api('view?limit=1')['view']
            if (v['summary']['status']=='running' and len(v['connections'])==len(s['links']) and
                    all(v['nodes'][a]['tables'].get(f['id'],{}).get('path') for f,(a,b) in zip(flows,pairs))):
                break
            assert time.monotonic() < deadline, v['summary']
            time.sleep(.03)
        stat = Path('/proc') / str(v['summary']['controller']) / 'stat'
        def cpu():
            return sum(map(int,stat.read_text().split()[13:15]))/os.sysconf('SC_CLK_TCK')
        before = cpu()
        for f in flows:
            api('send', dict(key=key,flow=f['id'],interval=100))
        start = time.monotonic()
        tick = 0
        while time.monotonic()-start < seconds:
            t = time.monotonic()
            api('view?limit=80', raw=True)
            views.append(1000*(time.monotonic()-t))
            tick += 1
            time.sleep(max(0, start+min(seconds, tick*.12)-time.monotonic()))
        usage = 100*(cpu()-before)/(time.monotonic()-start)
        api('stop', dict(key=key))
    h = History(db, reader=True)
    r = next(h.records())
    actual = db.stat().st_size
    cp, = h.db.execute('SELECT coalesce(sum(length(state)),0) FROM checkpoints WHERE run=?',(key,)).fetchone()
    events, = h.db.execute('SELECT count(*) FROM events WHERE run=?',(key,)).fetchone()
    rate = actual * 60 / seconds / 1024**2
    lag = [x['t']-x['occurred'] for x in h.events(key,'deliver')]
    misses = Counter(x['reason'] for x in h.events(key,'skipped'))
    times = {f['id']: [] for f in flows}
    for x in h.events(key,'send'):
        times[x['flow']].append(x['occurred'])
    gaps = [[b-a for a,b in zip(t,t[1:])] for t in times.values()]
    p99 = max(percentile(g,.99) for g in gaps)
    lag95, view95 = percentile(lag,.95), percentile(views,.95)
    print('LS',len(s['nodes']),seconds,dict(events=events, file=actual, size=r['size'], MiBmin=rate,
          checkpoint=cp, pct=100*cp/actual, CPU=usage, samples=len(views), view95=view95, lag95=lag95,
          maxLag=max(lag), p99=p99, worst=max(map(max,gaps)), planned=r['planned'], sent=r['send'],
          delivered=r['deliver'], unfinished=r['unfinished'], misses=dict(misses)), flush=True)
    h.db.close()
    assert r['status']=='stopped' and r['recordingError'] is None and not r['unfinished']
    assert all(len(t)>=seconds*9.5 for t in times.values()) and not misses['late']
    assert cp <= .30*actual and abs(r['size']-actual)<=.05*actual
    assert rate <= (215/3 if large else 36)
    assert lag95 <= 20 and max(lag)<=100 and p99<=110 and view95<=100
    if large:
        assert r['send']==r['deliver']
    else:
        with server(db) as api:
            copied = api('conditions?key='+key)
            assert not copied['sends'] and all(f['pattern']['type']=='repeat' for f in copied['flows'])
            assert len(json.dumps(copied)) <= 128000


if __name__ == '__main__':
    home = Path.home()
    comparison(home/'comparison.db')
    stress(home/'upper.db', True, 90)
    if '--long' in sys.argv:
        stress(home/'mesh.db', False, 750)
