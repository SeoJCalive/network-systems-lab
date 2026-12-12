"""Replay is in controller receipt order; intervals use monotonic occurrence time."""
from collections import Counter
from statistics import median

from .faults import FAULTS
from .metrics import METRICS
from .scenario import require, validate


def conditions(history, key, start=0, end=None):
    s, info = history.get(key)
    s['routing'] = info['mode']
    planned, manual, sends = [], {}, []
    stop = info['elapsed']
    send = 'slot' if info.get('timing') else 'send' if info.get('legacy') else 'dispatch'
    for e in history.events(key, 'plan', 'fault', 'release', 'restore', send, 'drain', 'skipped'):
        kind, t = e['kind'], e['t']
        if kind == 'drain':
            stop = t
        elif kind == send or (kind == 'skipped' and send != 'slot'):
            at = e.get('at', t)
            if at < start or end is not None and at >= end:
                continue
            count = e.get('count', 1)
            if sends and sends[-1]['at'] == at-start and sends[-1]['count'] + count <= 20:
                sends[-1]['count'] += count
            else:
                sends.append(dict(at=at-start, count=count))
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
    faults = planned or s['faults']
    if end is not None:
        require(0 <= start < end <= info['elapsed'], '복사할 구간을 확인하세요.')
        cropped = []
        for f in faults:
            a, b = max(f['at'], start), min(f['at'] + f['duration'], end)
            if a < b:
                cropped.append(dict(f, at=a-start, duration=b-a))
        faults = cropped
        s['duration'] = max(1000, end-start) if end-start <= 3600000 else None
    else:
        require(not start, '끝 시각을 지정하세요.')
    s.update(sends=sends, faults=sorted(faults, key=lambda f: f['at']))
    if s['duration'] is not None:
        s['duration'] = max([s['duration'], *(item['at']+1 for item in sends),
                             *(f['at']+f['duration'] for f in faults)])
    return validate(s)


def interventions(history, key):
    entries, matched, occurrences = {}, {}, Counter()
    for e in history.events(key, 'fault', 'applied', 'release', 'restoring', 'restore', 'missed'):
        f, kind, t = e['fault'], e['kind'], e['t']
        fid = f['fid']
        if kind == 'fault':
            sig = FAULTS[f['type']].signature(f)
            occurrences[sig] += 1
            entries[fid] = dict(fault=f, request=t, pair=(sig, occurrences[sig]))
        elif fid in entries:
            item = entries[fid]
            if kind == 'applied':
                item['zero'] = t
                matched[item['pair']] = item
            else:
                item.setdefault('until', t)
                if kind == 'restore':
                    item['restored'] = t
    return list(entries.values()), matched


def window(anchor, entries, end, events, source, restoring=False):
    f = anchor['fault']
    zero = anchor.get('restored') if restoring else anchor['zero']
    if zero is None:
        return None
    since = anchor['until'] if restoring else anchor['request']
    boundary = end if restoring else anchor.get('until', end)
    overlap = False
    for other in entries:
        if other is anchor:
            continue
        when, until = other['request'], other.get('until', end)
        if when < (since + 1 if restoring else boundary) and since < until:
            overlap = True
        if when > since:
            boundary = min(boundary, when)
    detection = route = first = packet = None
    opportunities = set()
    for t, e in events:
        if t < since:
            continue
        if t >= boundary:
            break
        kind = e['kind']
        if kind == 'route' and e['node'] == source and route is None:
            route = t - zero
        if kind == ('reachable' if restoring else 'unreachable') and detection is None:
            if FAULTS[f['type']].touches(f['target'], e['node'], e['peer']):
                detection = t - zero
        if t >= zero and kind == 'send':
            opportunities.add(e['id'])
        if kind == 'deliver' and e['id'] in opportunities and first is None:
            first, packet = t-zero, e['id']
    return dict(detection=None if overlap else detection, route=None if overlap else route,
                recovery=None if overlap else first, arrival=None if overlap else packet,
                opportunities=len(opportunities), overlap=overlap, until=boundary)


def measure(history, key, anchor, entries):
    s, info = history.get(key)
    zero = anchor['zero'] if anchor else 0
    observed, manual, intervals, changes = [], [], [], []
    stop = info['elapsed']
    reasons = Counter()
    for e in history.events(key, 'unreachable', 'reachable', 'route', 'send', 'deliver', 'slot',
                            'repeat', 'repeatStop', 'drain', 'skipped'):
        t, kind = e.get('occurred', e['t']), e['kind']
        if kind == 'drain':
            stop = t
        elif kind in ('repeat', 'repeatStop'):
            intervals.append(dict(at=t, interval=e.get('interval')))
        elif kind == 'slot':
            if e['origin'] == 'manual':
                manual.append(dict(at=e['at'], count=e['count']))
        elif kind == 'skipped':
            reasons[e.get('reason', 'unknown')] += e['count']
        else:
            observed.append((t, e))
            if kind == 'route' and e['node'] == s['source']:
                changes.append(dict(t=t-zero, received=e['t'], path=e['path']))
    observed.sort(key=lambda item: item[0])
    times = [t for t, e in observed if e['kind'] == 'send']
    gaps = [b-a for a, b in zip(times, times[1:])] if info.get('timing') else []
    if not info.get('timing'):
        info['planned'] = None
        if info.get('legacy'):
            info['dispatch'] = None
    load = {name: round(info[name]*1000/stop, 2) if info.get(name) is not None and stop else None
            for name in ('planned', 'dispatch', 'send', 'deliver')}
    plans = [e['fault'] for e in history.events(key, 'plan')]
    if plans:
        s['faults'] = plans
    actions = [dict(a['fault'], at=a['request'], end=a.get('until')) for a in entries if 'at' not in a['fault']]
    result = dict(info, scenario=s, manual=actions, manualSends=manual, intervals=intervals, rates=load,
                  medianGap=median(gaps) if gaps else None, maxGap=max(gaps, default=None), misses=reasons,
                  zero=zero, series=history.points(key, 0, info['elapsed'], zero), changes=changes,
                  detection=None, route=None, recovery=None, arrival=None, opportunities=0)
    if anchor:
        args = (anchor, entries, info['elapsed']+1, observed, s['source'])
        result.update(window(*args), restored=window(*args, restoring=True))
    return result


def compare(history, keys, index=0):
    require(2 <= len(keys) <= 30 and len(set(keys)) == len(keys), '서로 다른 기록을 선택하세요.')
    anchors = [interventions(history, key) for key in keys]
    common = [sig for sig in anchors[0][1] if all(sig in group for _, group in anchors)]
    require(index == 0 or 0 < index < len(common), '장애를 선택하세요.')
    runs = [measure(history, key, group[common[index]] if common else None, entries)
            for key, (entries, group) in zip(keys, anchors)]
    spread = {}
    for mode in dict.fromkeys(r['mode'] for r in runs):
        series = [r for r in runs if r['mode'] == mode and r['status'] == 'finished']
        metrics = {}
        for name, rule in METRICS.items():
            values = [r[name] for r in series if r.get(name) is not None]
            if values:
                metrics[name] = dict(median=rule.statistic(values), low=min(values), high=max(values), n=len(values))
        spread[mode] = metrics
    return dict(runs=runs, faults=[anchors[0][1][sig]['fault'] for sig in common], spread=spread)
