"""Reproducible inputs versus measured outcomes on the controller's monotonic clock."""
from statistics import median

from .scenario import edge, require, validate


def conditions(history, key):
    s, info = history.get(key)
    s['routing'] = info['mode']
    planned, manual, sends = [], {}, []
    stop = info['elapsed']
    for e in history.events(key, 'plan', 'fault', 'release', 'restore', 'dispatch', 'send', 'drain', 'skipped'):
        kind, t = e['kind'], e['t']
        if kind == 'drain':
            stop = t
        elif kind == 'skipped':
            sends.append(dict(at=e['at'], count=e['count']))
        elif kind == ('send' if info.get('legacy') else 'dispatch'):
            if sends and sends[-1]['at'] == t and sends[-1]['count'] < 20:
                sends[-1]['count'] += 1
            else:
                sends.append(dict(at=t, count=1))
        elif 'fault' in e:
            f = e['fault'].copy()
            fid = f.pop('fid')
            if kind == 'plan':
                planned.append(f)
            elif kind == 'fault' and 'at' not in f:
                manual[fid] = dict(f, at=t)
            elif fid in manual:
                item = manual.pop(fid)
                planned.append(dict(item, duration=max(1, t - item['at'])))
    for item in manual.values():
        planned.append(dict(item, duration=max(1, stop - item['at'])))
    s.update(sends=sends, faults=sorted(planned or s['faults'], key=lambda f: f['at']))
    if s['duration'] is not None:
        s['duration'] = max([s['duration'], *(item['at'] + 1 for item in sends)])
    return validate(s)


def signature(f):
    target = f['target']
    return f['type'], tuple(sorted(target)) if isinstance(target, list) else target, bool(f.get('ackOnly'))


def touches(f, node, peer):
    target = f['target']
    if f['type'] == 'partition':
        return (node in target) != (peer in target)
    return target == peer or target == edge(node, peer)


def measure(history, key, anchor):
    s, info = history.get(key)
    zero = anchor['t'] if anchor else 0
    detection = route = recovery = arrival = None
    opportunities = set()
    sent = 0
    changes, series = [], []
    # Link endpoints can report a route change just BEFORE the last configuration ACK.
    # Preserve signed offsets rather than replacing observations with the planned time.
    since = anchor['request'] if anchor else 0
    for e in history.events(key, 'unreachable', 'route', 'send', 'deliver'):
        t, kind = e['t'], e['kind']
        if kind == 'route' and e['node'] == s['source']:
            changes.append(dict(t=t - zero, path=e['path']))
            if anchor and t >= since and route is None:
                route = t - zero
        elif kind == 'unreachable' and anchor and detection is None and t >= since:
            if touches(anchor['fault'], e['node'], e['peer']):
                detection = t - zero
        elif kind == 'send' and anchor and t >= zero:
            sent += 1
            if recovery is None:
                opportunities.add(e['id'])
        elif kind == 'deliver':
            series.append(dict(t=t - zero, ms=e['ms'], id=e['id']))
            if anchor and recovery is None and e['id'] in opportunities:
                recovery, arrival = t - zero, e['id']
    plans = [e['fault'] for e in history.events(key, 'plan')]
    if plans:
        s['faults'] = plans
    actions = [dict(e['fault'], at=e['t']) for e in history.events(key, 'fault') if 'at' not in e['fault']]
    return dict(info, scenario=s, manual=actions, zero=zero, series=series, changes=changes, detection=detection,
                route=route, recovery=recovery, arrival=arrival, opportunities=sent)


def compare(history, keys, index=0):
    require(2 <= len(keys) <= 30 and len(set(keys)) == len(keys), '서로 다른 기록을 선택하세요.')
    anchors = []
    for key in keys:
        requests, faults, occurrences = {}, {}, {}
        for e in history.events(key, 'fault', 'applied'):
            f = e['fault']
            if e['kind'] == 'fault':
                requests[f['fid']] = e['t']
            else:
                sig = signature(f)
                occurrences[sig] = occurrences.get(sig, 0) + 1
                faults[sig, occurrences[sig]] = dict(e, request=requests.get(f['fid'], e['t']))
        anchors.append(faults)
    common = [sig for sig in anchors[0] if all(sig in group for group in anchors)]
    require(index == 0 or 0 < index < len(common), '장애를 선택하세요.')
    runs = [measure(history, key, group[common[index]] if common else None) for key, group in zip(keys, anchors)]
    spread = {}
    for mode in dict.fromkeys(r['mode'] for r in runs):
        series = [r for r in runs if r['mode'] == mode and r['status'] == 'finished']
        metrics = {}
        for name in ('latency', 'deliver', 'send', 'retry', 'drop', 'overflow', 'routeChanges', 'recovery'):
            values = [r[name] for r in series if r.get(name) is not None]
            if values:
                metrics[name] = dict(median=median(values), low=min(values), high=max(values), n=len(values))
        spread[mode] = metrics
    return dict(runs=runs, faults=[anchors[0][sig]['fault'] for sig in common], spread=spread)
