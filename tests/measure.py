"""python3 tests/guard.py python3 -m tests.measure [--long]. Sequential real HTTP workloads."""
import json
import math
import signal
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from statistics import median
from urllib.request import Request, urlopen

from nw_sim.history import History
from nw_sim.scenario import PRESETS, load


@contextmanager
def server(path):
    with subprocess.Popen([sys.executable, '-m', 'web_ui.server', '--database', path, '--web-port', '0'],
                          stdout=subprocess.PIPE, text=True) as proc:
        try:
            origin = proc.stdout.readline().strip()

            def request(action, body=None, raw=False):
                data = json.dumps(body).encode() if body is not None else None
                req = Request(origin + '/api/' + action, data, {'Origin': origin, 'Content-Type': 'application/json'})
                with urlopen(req, timeout=30) as response:
                    data = response.read()
                return data if raw else json.loads(data)

            yield request
        finally:
            proc.send_signal(signal.SIGTERM)
            proc.wait(15)


def graph(dense):
    names = [f'N{i}' for i in range(20)] if dense else list('SABT')
    links = ([dict(a=a, b=names[(i+j) % 20], ms=5, control=True)
              for i, a in enumerate(names) for j in (1, 2, 3)] if dense else
             [dict(a=a, b=b, ms=10) for a, b in zip(names, names[1:])])
    return load(PRESETS / 'triangle.json') | dict(source=names[0], sink=names[10 if dense else -1],
        nodes=[dict(id=n, x=100+i%5*160, y=50+i//5*90) for i, n in enumerate(names)], links=links)


def percentile(values, q):
    return sorted(values)[math.ceil(len(values) * q) - 1]


def run(db, label, scenario, seconds, period):
    mesh = seconds == 785
    dense = seconds == 20
    mode = 'ls' if dense or mesh else 'dv'
    samples = []
    with server(db) as api:
        key = api('start', dict(scenario=scenario, mode=mode))['key']
        deadline = time.monotonic() + 20
        while True:
            view = api('view')['view']
            if (view['summary']['status'] == 'running' and len(view['connections']) == len(scenario['links'])
                    and view['nodes'][scenario['source']]['path']):
                break
            assert time.monotonic() < deadline, view['summary']
            time.sleep(.02)
        trace = f'view?key={key}&at=60000&packet=42'
        api('send', dict(key=key, interval=100))
        start = time.monotonic()
        tick = 0
        while (elapsed := time.monotonic() - start) < seconds:
            if period:
                before = time.monotonic()
                api('view?limit=80', raw=True)
                if elapsed >= seconds - 60:
                    samples.append(1000 * (time.monotonic() - before))
            tick += 1
            time.sleep(max(0, min(start + seconds, start + tick * (period or seconds)) - time.monotonic()))
        api('repeat-stop', dict(key=key))
        if not dense:
            original = api(trace)['view']
        api('stop', dict(key=key))
    if not dense:
        with server(db) as reopened:
            replay = reopened(trace)['view']
            assert original['log'] and all(original[k] == replay[k] for k in
                ('log', 'counts', 'links', 'connections', 'nodes'))
    h = History(db)
    info = h.get(key)[1]
    sent = {e['id']: e['occurred'] for e in h.events(key, 'send')}
    dispatch = [e['t'] for e in h.events(key, 'dispatch')]
    error = median(abs(e['occurred'] - sent[e['id']] - e['ms']) for e in h.events(key, 'deliver'))
    lag = [e['t']-e['occurred'] for e in h.events(key, 'deliver')]
    recent = list(sent.values())
    gaps = [b-a for a, b in zip(recent, recent[1:]) if b >= recent[-1] - 60000]
    interval, p99, worst = median(gaps), percentile(gaps, .99), max(gaps)
    longest = max(b-a for a, b in zip(dispatch, dispatch[1:]))
    p95 = sorted(samples)[math.ceil(.95*len(samples))-1] if period else None
    print(label, dict(plan=info['planned'], instructed=len(dispatch), sent=len(sent), delivered=info['deliver'],
          gap=interval, p99=p99, max_gap=worst, max_dispatch=longest, median_error=error,
          lag95=percentile(lag, .95), lagMax=max(lag), samples=len(samples), view95=p95,
          bytes=h.storage()['bytes'], replay=not dense), flush=True)
    h.db.close()
    assert info['status'] == 'stopped' and info.get('recordingError') is None
    assert len(sent) >= .95 * max(seconds * 10, info['planned'])
    if dense:
        assert longest <= 250 and p95 <= 100
    else:
        assert 95 <= interval <= 105 and error <= 2 and (not period or p95 <= 30)
        assert percentile(lag, .95) <= 20 and max(lag) <= 100
        assert p99 <= 110 and worst <= 250
        if not mesh:
            assert len(sent) == info['deliver']
    return key, (interval, p99, worst)


def two_cuts(db):
    s = load(PRESETS / 'triangle.json') | dict(faults=[
        dict(type='cut',target='S:T',at=300,duration=200),
        dict(type='cut',target='A:T',at=1100,duration=400)])
    keys = []
    with server(db) as api:
        for delay, count in ((.75,1), (1.25,5)):
            key = api('start', dict(mode='dv', scenario=s))['key']
            keys.append(key)
            while api('view')['view']['summary']['status'] == 'starting':
                time.sleep(.01)
            time.sleep(delay)
            api('send', dict(key=key, count=count))
            time.sleep(1.65-delay)
            api('stop', dict(key=key))
        url = 'compare?key=' + '&key='.join(keys)
        a, b = api(url)['runs']
        other = api(url + '&anchor=1')['runs']
        print('First cut:', a['route'], b['route'], 'Second cut times:', [r['zero']+r['route'] for r in other])
        assert a['route'] is None and b['route'] is None
        assert [r['manualSends'][0]['count'] for r in (a,b)] == [1,5]
        assert all(1100 <= r['zero']+r['route'] < 1500 for r in other)


def main():
    db = Path.home() / 'performance.db'
    if '--long' not in sys.argv:
        two_cuts(db)
        run(db, '20/60 control LS', graph(True), 20, .1)
        return
    run(db, 'DV', graph(False), 600, .25)
    faults = [dict(type='pause', target='C', duration=4000), dict(type='cut', target='A:D', duration=4000),
              dict(type='down', target='B', duration=3000), dict(type='loss', target='C:D', value=30, duration=5000)]
    s = load(PRESETS / 'mesh.json') | dict(duration=None,
        faults=[dict(faults[i % 4], at=30000*(i+1)) for i in range(26)])
    a, polled = run(db, 'mesh A', s, 785, .12)
    b, quiet = run(db, 'mesh B', s, 785, None)
    with server(db) as api:
        data = api(f'compare?key={a}&key={b}', raw=True)
        delta = [abs(x-y) for x, y in zip(polled, quiet)]
        print('delta median/p99/max ms', delta, 'comparison bytes', len(data))
        assert delta[0] <= 5 and delta[1] <= 10 and delta[2] <= 100 and len(data) <= 128000
        assert all(len(r['series']) <= 500 for r in json.loads(data)['runs'])


if __name__ == '__main__':
    main()
