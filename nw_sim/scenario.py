"""The same bounded v1 document drives the terminal, browser and workers."""
import json
import re
from pathlib import Path

from .faults import FAULTS
from .routing import ROUTERS
from .reliability import SCHEMES, MAX_RETRIES

PRESETS = Path(__file__).resolve().parents[1] / 'scenarios'
MODES = tuple(ROUTERS)


def edge(a, b):
    return ':'.join(sorted((a, b)))


def require(ok, error):
    if not ok:
        raise ValueError(error)


def fields(obj, keys):
    require(isinstance(obj, dict) and set(obj) == set(keys.split()), f'Expected fields: {keys}')


def number(obj, key, low, high):
    x = obj[key]
    require(type(x) is int and low <= x <= high, f'{key}: expected integer {low}..{high}')


def group(s, key, low, high):
    require(isinstance(s[key], list) and low <= len(s[key]) <= high, f'{key}: expected {low}..{high} items')
    return s[key]


def flows(s):
    if 'flows' in s:
        return s['flows']
    pattern = (dict(type='repeat', at=0, interval=s['interval'])
               if s.get('duration') and 'sends' not in s else dict(type='manual'))
    return [dict(id='F1', source=s['source'], destination=s['sink'], pattern=pattern)]


def check_pattern(p, end):
    require(isinstance(p, dict), 'Expected flow pattern')
    kind = p.get('type')
    if kind == 'manual':
        return fields(p, 'type')
    require(kind in ('single', 'batch', 'repeat'), 'Unknown flow pattern')
    fields(p, 'type at' + (' count' if kind == 'batch' else ' interval' if kind == 'repeat' else '')
           + (' until' if kind == 'repeat' and 'until' in p else ''))
    number(p, 'at', 0, end - 1)
    if kind == 'batch':
        number(p, 'count', 1, 20)
    if kind == 'repeat':
        number(p, 'interval', 100, 10000)
        if 'until' in p:
            number(p, 'until', p['at'] + 1, end)


def check_scheme(obj):
    value = obj.get('reliability', 'hop')
    require(isinstance(value, str) and value in SCHEMES, 'Check the reliability mode.')


def check_flow(flow):
    fields(flow, 'id source destination pattern' + (' reliability' if isinstance(flow, dict) and 'reliability' in flow else ''))
    check_scheme(flow)


def validate(s):
    require(isinstance(s, dict), 'Check the network settings.')
    options = ('remember', 'sends', 'routing', 'flows', 'limitMiB', 'repeats', 'reliability', 'retries')
    if 'retries' in s:
        number(s, 'retries', 0, MAX_RETRIES)
    check_scheme(s)
    if 'limitMiB' in s:
        number(s, 'limitMiB', 1, 16384)
    if 'flows' in s:
        first = group(s, 'flows', 1, 8)[0]
        check_flow(first)
        s = dict(s, source=first['source'], sink=first['destination'], interval=s.get('interval', 500))
    fields(s, 'version seed duration interval timeout source sink nodes links faults ' +
           ' '.join(k for k in options if k in s))
    require(type(s.get('remember', True)) is bool and s.get('routing', 'dv') in MODES, 'Check the network settings.')
    number(s, 'version', 1, 1)
    number(s, 'seed', 0, 2**31 - 1)
    if s['duration'] is not None:
        number(s, 'duration', 1000, 3600000)
    number(s, 'interval', 100, 10000)
    number(s, 'timeout', 50, 20000)
    nodes, edges = set(), set()
    for n in group(s, 'nodes', 2, 30):
        fields(n, 'id x y pinned' if isinstance(n, dict) and 'pinned' in n else 'id x y')
        require(type(n.get('pinned', False)) is bool, 'pinned: expected boolean')
        name = n['id']
        require(isinstance(name, str) and re.fullmatch('[a-zA-Z가-힣][a-zA-Z가-힣0-9_-]{0,9}', name)
                and name not in nodes, 'Invalid or duplicate node id')
        nodes.add(name)
        for axis in ('x', 'y'):
            number(n, axis, -2**31, 2**31 - 1)

    def pair(a, b):
        require(isinstance(a, str) and isinstance(b, str) and a != b and a in nodes and b in nodes,
                'Expected two distinct nodes in the graph')

    ids = set()
    end = s['duration'] or 2**31
    for flow in flows(s):
        check_flow(flow)
        fid = flow['id']
        require(isinstance(fid, str) and re.fullmatch('[A-Za-z][A-Za-z0-9_-]{0,15}', fid)
                and fid not in ids, 'Invalid or duplicate flow id')
        ids.add(fid)
        pair(flow['source'], flow['destination'])
        check_pattern(flow['pattern'], end)
    # Subsequent periods after an interrupted/restarted repeat. Only one clock per flow.
    if 'repeats' in s:
        stops = {f['id']: f['pattern'].get('until', end) if f['pattern']['type'] == 'repeat' else 0
                 for f in flows(s)}
        for item in group(s, 'repeats', 0, 10000):
            fields(item, 'flow type interval at until')
            p = item.copy()
            fid = p.pop('flow')
            require(isinstance(fid, str) and fid in ids and p['type'] == 'repeat', 'Unknown repeat')
            check_pattern(p, end)
            require(p['at'] >= stops[fid], 'Repeat intervals overlap.')
            stops[fid] = p['until']
    if 'sends' in s:
        for item in group(s, 'sends', 0, 100000):
            fields(item, 'at count flow' if isinstance(item, dict) and 'flow' in item else 'at count')
            require('flow' not in item or isinstance(item['flow'], str) and item['flow'] in ids, 'Unknown flow')
            number(item, 'at', 0, end - 1)
            number(item, 'count', 1, 20)
    for link in group(s, 'links', 0, 60):
        require(isinstance(link, dict), 'Expected link')
        fields(link, 'a b ms ' + ' '.join(k for k in ('control', 'capacity', 'slots') if k in link))
        if 'capacity' in link:
            number(link, 'capacity', 1, 1000)
        if 'slots' in link:
            number(link, 'slots', 1, 64)
        require(type(link.get('control', False)) is bool, 'control: expected boolean')
        pair(link['a'], link['b'])
        key = edge(link['a'], link['b'])
        require(key not in edges, f'Duplicate link {key}')
        edges.add(key)
        number(link, 'ms', 1, 1000)
    bounds = []
    for f in group(s, 'faults', 0, 10000):
        validate_fault(s, f, timed=True)
        bounds.extend([(f['at'], 1), (f['at']+f['duration'], -1)])
    active = 0
    for _, change in sorted(bounds):
        active += change
        require(active <= 100, 'Up to 100 faults can be active at once.')
    return s


def validate_fault(s, f, *, timed=False):
    require(isinstance(f, dict), 'Expected fault object')
    kind = f.get('type')
    keys = 'type target'
    if timed:
        keys += ' at duration'
    require(isinstance(kind, str) and kind in FAULTS, 'Unknown fault type')
    rule = FAULTS[kind]
    if rule.maximum:
        keys += ' value'
    if rule.directional:
        keys += ' sender'
    if rule.ack and 'ackOnly' in f:
        keys += ' ackOnly'
        require(type(f['ackOnly']) is bool, 'ackOnly: expected boolean')
    fields(f, keys)
    if timed:
        end = s['duration'] if s['duration'] is not None else 2**31 - 1
        number(f, 'at', 0, end - 1)
        number(f, 'duration', 1, end - f['at'])
    if 'value' in f:
        number(f, 'value', 1, rule.maximum)
    t = f['target']
    nodes = {n['id'] for n in s['nodes']}
    if kind == 'partition':
        group(f, 'target', 1, len(nodes) - 1)
        require(all(isinstance(n, str) and n in nodes for n in t) and len(set(t)) == len(t),
                'Expected a subset of distinct nodes')
    elif rule.target == 'node':
        require(isinstance(t, str) and t in nodes, 'Unknown process')
    else:

        require(any(t == edge(l['a'], l['b']) for l in s['links']), 'Expected sorted link id (A:B)')
        if rule.directional:
            require(f['sender'] in t.split(':'), 'Expected one sending endpoint')


def load(path):
    return validate(json.loads(Path(path).read_text(encoding='utf-8')))


def examples(directory=PRESETS / 'examples'):
    entries = {}
    for file in sorted(directory.glob('*.json')):
        doc = json.loads(file.read_text(encoding='utf-8'))
        require(isinstance(doc, dict) and isinstance(doc.get('name'), str) and doc['name'].strip()
                and isinstance(doc.get('description', ''), str) and isinstance(doc.get('guide', ''), str),
                'Check the example name.')
        entries[file.stem] = dict(name=doc['name'], description=doc.get('description', ''),
                                  guide=doc.get('guide', ''), scenario=validate(doc.get('scenario')))
    return entries


def profiles(s, name, faults):
    """Only incident link changes go to a worker; never send routes or remote state."""
    result = {}
    for link in s['links']:
        a, b = link['a'], link['b']
        if name not in (a, b):
            continue
        p = dict(ms=link['ms'], cut=False, loss=0, ack=0, service=0)
        if 'capacity' in link:
            p['service'] = 1000 / link['capacity']
        if 'slots' in link:
            p['slots'] = link['slots']
        if link.get('control'):
            p['control'] = True
        for f in faults:
            rule = FAULTS[f['type']]
            if not rule.touches(f['target'], a, b):
                continue
            if rule.apply:
                rule.apply(p, f)
            if rule.transmit and (not rule.directional or f['sender'] == name):
                p.setdefault('effects', []).append((f['type'], f))
        result[b if a == name else a] = p
    return result
