"""Replay is in controller receipt order; intervals use monotonic occurrence time."""
from collections import Counter
from statistics import median

from .faults import FAULTS
from .metrics import METRICS
from .scenario import flows, require, validate
from .history import totals
from .reliability import signature


def conditions(history, key, start=0, end=None):
    s, info = history.get(key)
    s['routing'] = info['mode']
    planned, manual, sends = [], {}, []
    stop = info['elapsed']
    patterns = {f['id']: [] for f in flows(s)}
    first = next(iter(patterns))
    send = 'slot' if info.get('timing') else 'send' if info.get('legacy') else 'dispatch'
    for e in history.events(key, 'plan', 'fault', 'release', 'restore', send, 'drain', 'skipped', 'repeat', 'repeatStop'):
        kind, t = e['kind'], e['t']
        if kind == 'drain':
            stop = t
        elif kind in ('repeat', 'repeatStop') and send == 'slot':
            periods = patterns[e.get('flow', first)]
            at = e.get('at', t)
            if periods:
                periods[-1].setdefault('until', at)
            if kind == 'repeat':
                periods.append(dict(type='repeat', at=at, interval=e['interval']))
        elif kind == send or (kind == 'skipped' and send != 'slot'):
            if kind == 'slot' and e['origin'] in ('interval', 'repeat') and patterns[e.get('flow', first)]:
                continue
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
        require(0 <= start < end <= info['elapsed'], 'Check the range to copy.')
        cropped = []
        for f in faults:
            a, b = max(f['at'], start), min(f['at'] + f['duration'], end)
            if a < b:
                cropped.append(dict(f, at=a-start, duration=b-a))
        faults = cropped
        s['duration'] = max(1000, end-start) if end-start <= 3600000 else None
    else:
        require(not start, 'Specify an end time.')
    if 'flows' in s or any(patterns.values()):
        s['flows'] = flows(s)
    s.pop('repeats', None)
    s.update(sends=sends, faults=sorted(faults, key=lambda f: f['at']))
    for f in s.get('flows', []):
        f['pattern'] = dict(type='manual')
        for p in patterns[f['id']]:
            # Keep the original phase, including when the selection starts between slots.
            step = p['interval']
            at = p['at'] + max(0, (start - p['at'] + step - 1) // step) * step
            until = min(stop, end or stop, p.get('until', stop), start + (s['duration'] or stop))
            if at >= until:
                continue
            period = dict(type='repeat', at=at-start, interval=step, until=until-start)
            if f['pattern']['type'] == 'manual':
                f['pattern'] = period
            else:
                s.setdefault('repeats', []).append(dict(period, flow=f['id']))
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
                item['zero'] = e.get('occurred', t)
                item['confirmed'] = t
                item['installed'] = 'occurred' in e
                matched[item['pair']] = item
            else:
                item.setdefault('until', t)
                if kind == 'restore':
                    item['restored'] = e.get('occurred', t)
    return list(entries.values()), matched


def traverses(fault, path):
    rule = FAULTS[fault['type']]
    if rule.target == 'node':
        return fault['target'] in path
    return any(rule.touches(fault['target'], a, b) and (not rule.directional or fault['sender'] == a)
               for a, b in zip(path, path[1:]))


def maximum(parts):
    # Keep the packet drill-down paired with the slowest measured arrival.
    slowest = max((p for p in parts if p['recovery'] is not None), key=lambda p: p['recovery'], default={})
    return dict(route=max((p['route'] for p in parts if p['route'] is not None), default=None),
                recovery=slowest.get('recovery'), arrival=slowest.get('arrival'),
                opportunities=sum(p['opportunities'] for p in parts))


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
            if FAULTS[f['type']].observes(f, e['node'], e['peer']):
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
    sent = {fid: [] for fid in specs}
    paths = {}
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
                    if anchor and t < anchor['request']:
                        paths[fid] = e['path']
                    observed.append((t, dict(e, flow=fid)))
                    changes.append(dict(flow=fid, t=t-zero, received=e['t'], path=e['path']))
        else:
            if kind == 'send':
                sent[e.get('flow', first)].append(t)
            if anchor and t >= anchor['request']:
                observed.append((t, e))
    if s['duration']:
        stop = min(stop, s['duration'])
    affected = [fid for fid, path in paths.items() if anchor and traverses(anchor['fault'], path)]
    if anchor and not parts and first not in paths:  # Older single-flow logs may have no initial route.
        affected.append(first)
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
    def metrics(counts, events, fid=None):
        times = sent[fid] if fid else sorted(t for times in sent.values() for t in times)
        gaps = [b-a for a, b in zip(times, times[1:])] if info.get('timing') else []
        rates = {k: round(counts[k]*1000/stop, 2) if counts.get(k) is not None and stop else None
                 for k in ('planned', 'dispatch', 'send', 'deliver')}
        sql = 'SELECT count(*), min(t) FROM deliveries WHERE run=?' + (' AND flow=?' if fid else '')
        args = (key, fid) if fid else (key,)
        arrivals, initial = history.db.execute(sql + ' AND t>=0 AND t<?', (*args, stop)).fetchone()
        if initial is None:
            initial = history.db.execute(sql, args).fetchone()[1]
        rates['deliver'] = round(arrivals*1000/stop, 2) if stop else None
        values = dict(counts, rates=rates, throughput=rates['deliver'], loadMs=stop, loadDelivered=arrivals,
                      deliveryRate=round(100*counts['deliver']/counts['send'], 2) if counts.get('send') else None,
                      medianGap=median(gaps) if gaps else None, maxGap=max(gaps, default=None),
                      detection=None, route=None, recovery=None, arrival=None, opportunities=0,
                      firstArrival=initial)
        if anchor:
            targets = [k for k in affected if not fid or k == fid]
            # Detection is link-level. Never mix packet or route events across flows.
            if not targets or (parts and not fid):
                events = [(t, e) for t, e in events if e['kind'] in ('reachable', 'unreachable')]
            args = anchor, entries, info['elapsed']+1, events
            values.update(window(*args), restored=window(*args, restoring=True), affected=targets)
            if parts and not fid:
                selected = [by_flow[k] for k in targets]
                values.update(maximum(selected))
                if values['restored']:
                    values['restored'].update(maximum([p['restored'] for p in selected]))
        return values
    plans = [e['fault'] for e in history.events(key, 'plan')]
    if plans:
        s['faults'] = plans
    actions = [dict(a['fault'], at=a['request'], end=a.get('until')) for a in entries if 'at' not in a['fault']]
    by_flow = {}
    for fid, part in parts.items():
        events = [(t, e) for t, e in observed if e.get('flow', fid) == fid]
        by_flow[fid] = dict(metrics(totals(part), events, fid), misses=part.get('misses', {}))
    selected = flow if flow in parts else None
    result = metrics(info, observed)
    if selected:
        result.update(by_flow[selected])
        intervals = [e for e in intervals if e['flow'] == selected]
        changes = [e for e in changes if e['flow'] == selected]
        reasons = result['misses']
    return dict(result, scenario=s, policy=signature(s), manual=actions, manualSends=manual, intervals=intervals, misses=reasons,
                zero=zero, confirmed=anchor.get('confirmed') if anchor else None,
                installed=bool(anchor and anchor.get('installed')),
                domain=[low-zero, high-zero], series=history.points(key, low, high, zero, selected),
                changes=changes, byFlow=by_flow)


def compare(history, keys, index=0, flow=None, full=False):
    require(2 <= len(keys) <= 30 and len(set(keys)) == len(keys), 'Select different records.')
    anchors = [interventions(history, key) for key in keys]
    common = [sig for sig in anchors[0][1] if all(sig in group for _, group in anchors)]
    require(index == 0 or 0 < index < len(common), 'Select a fault.')
    runs = [measure(history, key, group[common[index]] if common else None, entries, flow, full)
            for key, (entries, group) in zip(keys, anchors)]
    common_ids = [f['id'] for f in flows(runs[0]['scenario'])
                  if all(f['id'] in {item['id'] for item in flows(r['scenario'])} for r in runs)]
    require(not flow or flow in common_ids, 'Unknown flow')
    axis = 'reliability' if len({r['policy']['reliability'] for r in runs}) > 1 else 'routing'
    for r in runs:
        r['variant'] = r['policy']['reliability'] if axis == 'reliability' else r['mode']
        r['created'], = history.db.execute('SELECT created FROM runs WHERE key=?', (r['key'],)).fetchone()
    by_flow = {fid: spread([dict(r['byFlow'].get(fid, r), variant=r['variant'], status=r['status']) for r in runs])
               for fid in common_ids} if any(r['byFlow'] for r in runs) else {}
    return dict(runs=runs, faults=[anchors[0][1][sig]['fault'] for sig in common], spread=spread(runs),
                flowSpread=by_flow, flow=flow, axis=axis)


def spread(runs):
    result = {}
    for mode in dict.fromkeys(r['variant'] for r in runs):
        series = [r for r in runs if r['variant'] == mode and r['status'] == 'finished']
        metrics = {}
        for name, rule in METRICS.items():
            values = [r[name] for r in series if r.get(name) is not None]
            if values:
                metrics[name] = dict(median=rule.statistic(values), low=min(values), high=max(values), n=len(values))
        result[mode] = metrics
    return result
