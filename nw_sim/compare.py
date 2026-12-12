"""Replay is in controller receipt order; intervals use monotonic occurrence time."""
from collections import Counter
from statistics import median

from .faults import FAULTS
from .metrics import METRICS
from .scenario import flows, require, validate
from .history import totals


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
            tag = dict(flow=e['flow']) if 'flows' in s else {}
            if (sends and sends[-1]['at'] == at-start and sends[-1]['count'] + count <= 20
                    and sends[-1].get('flow') == tag.get('flow')):
                sends[-1]['count'] += count
            else:
                sends.append(dict(at=at-start, count=count, **tag))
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
    for f in s.get('flows', []):
        f['pattern'] = dict(type='manual')  # slots already include automatic and interrupted repeats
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


def window(anchor, entries, end, events, restoring=False):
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
        if kind == 'route' and route is None:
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


def measure(history, key, anchor, entries, flow=None, full=False):
    s, info = history.get(key)
    zero = anchor['zero'] if anchor else 0
    specs = {f['id']: f for f in flows(s)}
    first = next(iter(specs))
    parts = (history.view(key, limit=1, window=(0, 0))['byFlow'] if len(specs) > 1 else {})
    observed, manual, intervals, changes = [], [], [], []
    stop = info['elapsed']
    reasons = Counter()
    for e in history.events(key, 'unreachable', 'reachable', 'route', 'send', 'deliver', 'slot',
                            'repeat', 'repeatStop', 'drain', 'skipped'):
        t, kind = e.get('occurred', e['t']), e['kind']
        if kind == 'drain':
            stop = t
        elif kind in ('repeat', 'repeatStop'):
            intervals.append(dict(flow=e.get('flow', first), at=e.get('at', t), interval=e.get('interval')))
        elif kind == 'slot':
            if e['origin'] == 'manual':
                manual.append(dict(flow=e.get('flow', first), at=e['at'], count=e['count']))
        elif kind == 'skipped':
            reasons[e.get('reason', 'unknown')] += e['count']
            if parts:
                parts[e['flow']].setdefault('misses', Counter())[e.get('reason', 'unknown')] += e['count']
        elif kind == 'route':
            for fid in e.get('flows', [first]):
                if e['node'] == specs[fid]['source']:
                    observed.append((t, dict(e, flow=fid)))
                    changes.append(dict(flow=fid, t=t-zero, received=e['t'], path=e['path']))
        else:
            observed.append((t, e))
    observed.sort(key=lambda item: item[0])
    # Limit sampling before binning. Keep the full-resolution seek key separate from displayed offsets.
    low, high = 0, info['elapsed']
    if anchor and not full:
        span = max(1000, min(30000, anchor.get('until', zero+2000) - zero))
        low, high = max(0, zero-span), min(high, zero+2*span)
    if not info.get('timing'):
        info['planned'] = None
        if info.get('legacy'):
            info['dispatch'] = None
    def metrics(counts, events):
        times = [t for t, e in events if e['kind'] == 'send']
        gaps = [b-a for a, b in zip(times, times[1:])] if info.get('timing') else []
        rates = {k: round(counts[k]*1000/stop, 2) if counts.get(k) is not None and stop else None
                 for k in ('planned', 'dispatch', 'send', 'deliver')}
        values = dict(counts, rates=rates, throughput=rates['deliver'],
                      deliveryRate=round(100*counts['deliver']/counts['send'], 2) if counts.get('send') else None,
                      medianGap=median(gaps) if gaps else None, maxGap=max(gaps, default=None),
                      detection=None, route=None, recovery=None, arrival=None, opportunities=0,
                      firstArrival=next((t for t, e in events if e['kind'] == 'deliver'), None))
        if anchor:
            args = anchor, entries, info['elapsed']+1, events
            values.update(window(*args), restored=window(*args, restoring=True))
        return values
    plans = [e['fault'] for e in history.events(key, 'plan')]
    if plans:
        s['faults'] = plans
    actions = [dict(a['fault'], at=a['request'], end=a.get('until')) for a in entries if 'at' not in a['fault']]
    by_flow = {}
    for fid, part in parts.items():
        events = [(t, e) for t, e in observed if e.get('flow', fid) == fid]
        by_flow[fid] = dict(metrics(totals(part), events), misses=part.get('misses', {}))
    selected = flow if flow in parts else None
    result = metrics(info, observed)
    if selected:
        result.update(by_flow[selected])
        intervals = [e for e in intervals if e['flow'] == selected]
        changes = [e for e in changes if e['flow'] == selected]
        reasons = result['misses']
    return dict(result, scenario=s, manual=actions, manualSends=manual, intervals=intervals, misses=reasons,
                zero=zero, domain=[low-zero, high-zero], series=history.points(key, low, high, zero, selected),
                changes=changes, byFlow=by_flow)


def compare(history, keys, index=0, flow=None, full=False):
    require(2 <= len(keys) <= 30 and len(set(keys)) == len(keys), '서로 다른 기록을 선택하세요.')
    anchors = [interventions(history, key) for key in keys]
    common = [sig for sig in anchors[0][1] if all(sig in group for _, group in anchors)]
    require(index == 0 or 0 < index < len(common), '장애를 선택하세요.')
    runs = [measure(history, key, group[common[index]] if common else None, entries, flow, full)
            for key, (entries, group) in zip(keys, anchors)]
    common_ids = [f['id'] for f in flows(runs[0]['scenario'])
                  if all(f['id'] in {item['id'] for item in flows(r['scenario'])} for r in runs)]
    require(not flow or flow in common_ids, 'Unknown flow')
    by_flow = {fid: spread([dict(r['byFlow'].get(fid, r), mode=r['mode'], status=r['status']) for r in runs])
               for fid in common_ids} if any(r['byFlow'] for r in runs) else {}
    return dict(runs=runs, faults=[anchors[0][1][sig]['fault'] for sig in common], spread=spread(runs),
                flowSpread=by_flow, flow=flow)


def spread(runs):
    result = {}
    for mode in dict.fromkeys(r['mode'] for r in runs):
        series = [r for r in runs if r['mode'] == mode and r['status'] == 'finished']
        metrics = {}
        for name, rule in METRICS.items():
            values = [r[name] for r in series if r.get(name) is not None]
            if values:
                metrics[name] = dict(median=rule.statistic(values), low=min(values), high=max(values), n=len(values))
        result[mode] = metrics
    return result
