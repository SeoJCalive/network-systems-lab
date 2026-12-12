"""Ordered controller log. Live and historical views use the same checkpoint reducer."""
import json
import secrets
import sqlite3
import time
from collections.abc import Sequence
from copy import deepcopy
from pathlib import Path

from .scenario import MODES, edge, require, validate, validate_fault

DEFAULT_DB = Path.home() / '.local/share/network-systems-lab/history.sqlite3'
HIDDEN = {'table', 'queue', 'pending', 'settled', 'control', 'flight', 'tx', 'reachable', 'dispatch', 'classify'}
COUNTERS = ('send', 'deliver', 'ack', 'retry', 'duplicate', 'exhausted', 'drop', 'control',
            'redelivery', 'overflow', 'routeChanges', 'controlDrops', 'unfinished')


def worker(status='starting'):
    return dict(status=status, path=[], sockets={}, queues={}, overflow={}, pending={}, seen=[], processed=0, last=None)


def initial(s):
    links = {edge(l['a'], l['b']): {n: dict(DATA=0, ACK=0, control=0, drop=0) for n in (l['a'], l['b'])}
             for l in s['links']}
    return dict(nodes={n['id']: worker() for n in s['nodes']}, links=links, connections={},
                faults={}, counts=dict.fromkeys(COUNTERS, 0), total=0, source=s['source'], routed=False)


def apply(state, e):
    kind, name, t = e['kind'], e['node'], e['t']
    nodes, counts = state['nodes'], state['counts']
    n, peer, seq = nodes.get(name), e.get('peer'), e.get('id')
    if n and kind not in ('pause', 'resume', 'exit', 'error'):
        n['last'] = t
    if kind in counts:
        counts[kind] += 1
    if 'fault' in e:
        fault = e['fault']
        f = state['faults'].setdefault(str(fault['fid']), fault.copy())
        field = {'fault': 'requested', 'applied': 'start', 'restore': 'end', 'missed': 'end'}.get(kind)
        if field:
            f[field] = t
        if kind == 'missed':
            f['missed'] = True
            f['unconfirmed'] = e.get('unconfirmed', False)
    if kind == 'ready':
        n.update(status='running', pid=e['pid'], port=e['port'], seen=list(e.get('seen', [])), processed=e.get('processed', 0))
    elif kind == 'exit':
        for p in n['sockets']:
            state['connections'].pop(edge(name, p), None)
        nodes[name] = worker('exit')
    elif kind in ('pause', 'resume'):
        n['status'] = 'paused' if kind == 'pause' else 'running'
    elif kind == 'table':
        n.update(table=e, path=e['path'])
    elif kind == 'route':
        n['path'] = e['path']
        if name == state['source']:
            counts['routeChanges'] += int(state['routed'])
            state['routed'] = True
    elif kind == 'open':
        n['sockets'][peer] = e
        state['connections'][edge(name, peer)] = True
    elif kind == 'close':
        n['sockets'].pop(peer, None)
        n['queues'].pop(peer, None)
        state['connections'].pop(edge(name, peer), None)
    elif kind == 'queue':
        n['queues'][peer] = e['slots']
    elif kind == 'pending':
        n['pending'][str(seq)] = e
    elif kind == 'settled':
        n['pending'].pop(str(seq), None)
    elif kind in ('tx', 'drop') and peer:
        stats = state['links'][edge(name, peer)][name]
        frame = e.get('frame')
        if kind == 'tx':
            stats[frame if frame in ('DATA', 'ACK') else 'control'] += 1
        else:
            stats['drop'] += 1
            if not seq:
                counts['controlDrops'] += 1
            if e.get('reason') == 'overflow':
                counts['overflow'] += 1
                n['overflow'][peer] = n['overflow'].get(peer, 0) + 1
    elif kind in ('send', 'receive'):
        n['processed'] += 1
        n['seen'].append(seq)
        del n['seen'][:-40]
    elif kind == 'deliver':
        state['total'] += e['ms']
    elif kind == 'error':
        state['error'] = e
    elif kind == 'drained':
        counts['unfinished'] = len(e['remaining'])
    if kind in ('send', 'deliver', 'exhausted'):
        state['latest'] = e


def totals(state):
    n = state['counts']['deliver']
    return dict(state['counts'], latency=round(state['total'] / n, 1) if n else None)


class Events(Sequence):
    """List-like indexed reads for incremental clients; never retain a run's event list."""
    def __init__(self, db, key, scenario):
        self.db, self.key = db, key
        self.state = initial(scenario)
        self.count = 0

    def __len__(self):
        return self.count

    def __getitem__(self, index):
        if isinstance(index, slice):
            start, stop, step = index.indices(self.count)
            return list(self.range(start, stop))[::step] if step > 0 else list(self)[index]
        if index < 0:
            index += self.count
        if not 0 <= index < self.count:
            raise IndexError(index)
        return next(self.range(index, index + 1))

    def __eq__(self, other):
        return list(self) == other

    def __iter__(self):
        return self.range(0, self.count)

    def range(self, start, stop):
        rows = self.db.execute('SELECT data FROM events WHERE run=? AND i>? AND i<=? ORDER BY i',
                               (self.key, start, stop))
        return (json.loads(row[0]) for row in rows)

    def append(self, event):
        index, kind = self.count + 1, event['kind']
        self.db.execute('INSERT INTO events VALUES (?,?,?,?,?,?,?)',
                        (self.key, index, event['t'], kind, event.get('id'), kind not in HIDDEN, json.dumps(event)))
        apply(self.state, event)
        self.count = index
        if index % 1000 == 0:
            self.db.execute('INSERT INTO checkpoints VALUES (?,?,?,?)',
                            (self.key, index, event['t'], json.dumps(self.state)))


class History:
    def __init__(self, path=DEFAULT_DB):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, isolation_level=None)
        self.chart = None
        self.db.executescript('''
            PRAGMA journal_mode=WAL;
            PRAGMA synchronous=NORMAL;
            CREATE TABLE IF NOT EXISTS runs (
                key TEXT PRIMARY KEY, created REAL, scenario TEXT, summary TEXT, batch TEXT);
            CREATE TABLE IF NOT EXISTS events (
                run TEXT, i INTEGER, t INTEGER, kind TEXT, packet INTEGER, visible INTEGER, data TEXT,
                PRIMARY KEY(run,i)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS by_time ON events(run,t,i);
            CREATE INDEX IF NOT EXISTS by_kind ON events(run,kind,i);
            CREATE INDEX IF NOT EXISTS visible_events ON events(run,i) WHERE visible=1;
            CREATE INDEX IF NOT EXISTS by_packet ON events(run,packet,i) WHERE packet IS NOT NULL;
            CREATE TABLE IF NOT EXISTS checkpoints (
                run TEXT, i INTEGER, t INTEGER, state TEXT, PRIMARY KEY(run,i)) WITHOUT ROWID;
        ''')

    def create(self, scenario, summary, batch=None):
        key = summary['key']
        self.db.execute('INSERT INTO runs VALUES (?,?,?,?,?)',
                        (key, time.time(), json.dumps(scenario), json.dumps(summary), batch))
        return Events(self.db, key, scenario)

    def finish(self, summary):
        self.db.execute('UPDATE runs SET summary=? WHERE key=?', (json.dumps(summary), summary['key']))

    def records(self, offset=0, batch=None):
        sql = 'SELECT created,scenario,summary,batch FROM runs '
        rows = self.db.execute(sql + 'WHERE batch=? ORDER BY created', (batch,)) if batch else self.db.execute(
            sql + 'ORDER BY created DESC LIMIT 50 OFFSET ?', (offset,))
        for created, scenario, summary, group in rows:
            s = json.loads(scenario)
            yield dict(json.loads(summary), created=created, batch=group, source=s['source'], sink=s['sink'],
                       nodes=len(s['nodes']), links=len(s['links']))

    def get(self, key):
        row = self.db.execute('SELECT scenario,summary FROM runs WHERE key=?', (key,)).fetchone()
        require(row, '실행 기록이 없습니다.')
        return json.loads(row[0]), json.loads(row[1])

    def events(self, key, *kinds):
        sql = 'SELECT data FROM events WHERE run=?'
        if kinds:
            sql += ' AND kind IN (' + ','.join('?' * len(kinds)) + ')'
        return (json.loads(row[0]) for row in self.db.execute(sql + ' ORDER BY i', (key, *kinds)))

    def view(self, key, at=None, packet=None, limit=80, live=None):
        s, summary = self.get(key)
        if live:
            summary = live.summary()
        if at is None and live:
            state = deepcopy(live.events.state)
            at, stop = summary['elapsed'], len(live.events)
        else:
            at = summary['elapsed'] if at is None else min(summary['elapsed'], at)
            end = self.db.execute('SELECT i FROM events WHERE run=? AND t<=? ORDER BY t DESC,i DESC LIMIT 1',
                                  (key, at)).fetchone()
            stop = end[0] if end else 0
            row = self.db.execute('SELECT i,state FROM checkpoints WHERE run=? AND i<=? ORDER BY i DESC LIMIT 1',
                                  (key, stop)).fetchone()
            index, state = (row[0], json.loads(row[1])) if row else (0, initial(s))
            for data, in self.db.execute('SELECT data FROM events WHERE run=? AND i>? AND i<=? ORDER BY i',
                                         (key, index, stop)):
                apply(state, json.loads(data))
        sql = 'SELECT data FROM events WHERE run=? AND i<=? AND visible=1'
        if packet:
            rows = self.db.execute(sql + ' AND packet=? ORDER BY i', (key, stop, packet))
            log = [json.loads(r[0]) for r in rows]
        else:
            rows = self.db.execute(sql + ' ORDER BY i DESC LIMIT ?', (key, stop, limit + 1))
            log = [json.loads(r[0]) for r in rows][::-1]
        # Keep the whole-run chart separate from the cursor's counters.
        count = summary.get('deliver', 0)
        if not self.chart or self.chart[:2] != (key, count):
            arrivals = self.db.execute("SELECT data FROM events WHERE run=? AND kind='deliver' ORDER BY i", (key,))
            points = []
            for i, (data,) in enumerate(arrivals):
                if i % (count // 2000 + 1) == 0 or i == count - 1:
                    event = json.loads(data)
                    points.append(dict(t=event['t'], ms=event['ms']))
            self.chart = (key, count, points)
        return dict(state, summary=summary, scenario=s, at=at, log=log, arrivals=self.chart[2])

    def export(self, keys):
        runs = []
        for key in keys:
            s, summary = self.get(key)
            runs.append(dict(scenario=s, summary=summary, events=list(self.events(key))))
        return dict(version=1, runs=runs)

    def import_trace(self, trace):
        # Older CLI exports were bare arrays. Rebuild derived state; never load snapshots or IDs from files.
        legacy = isinstance(trace, list)
        if not legacy:
            require(isinstance(trace, dict) and type(trace.get('version')) is int and trace['version'] == 1,
                    '지원하지 않는 기록 버전입니다.')
            trace = trace.get('runs')
        require(isinstance(trace, list) and 1 <= len(trace) <= 30, '실행 기록을 확인하세요.')
        keys = []
        with self.db:
            self.db.execute('BEGIN')
            try:
                for run in trace:
                    s = validate(run['scenario'])
                    info = run['summary']
                    mode = info['mode']
                    require(mode in MODES and isinstance(run['events'], list), '실행 기록을 확인하세요.')
                    summary = dict(key=secrets.token_hex(8), mode=mode, status='imported',
                                   legacy=legacy or bool(info.get('legacy')),
                                   elapsed=info['elapsed'], repeat=None, faults=[])
                    require(type(summary['elapsed']) is int and 0 <= summary['elapsed'] < 2**53, '실행 시간을 확인하세요.')
                    log = self.create(s, summary)
                    last = 0
                    for e in run['events']:
                        if legacy and 'fault' in e and 'fid' not in e['fault']:
                            f = e['fault']
                            e = dict(e, fault=dict(f, fid=s['faults'].index(f) + 1))
                        validate_event(s, e, last, summary['elapsed'])
                        log.append(e)
                        last = e['t']
                    self.finish(summary | totals(log.state))
                    keys.append(summary['key'])
            except (TypeError, KeyError, AttributeError, IndexError, OverflowError) as exc:
                raise ValueError('이벤트 형식이 맞지 않습니다.') from exc
        return keys


def validate_event(s, e, last, end):
    require(isinstance(e, dict) and type(e['t']) is int and last <= e['t'] <= end, '이벤트 시각을 확인하세요.')
    nodes = {n['id'] for n in s['nodes']}
    require(e['node'] in nodes | {''} and e.get('peer') in nodes | {None}, '노드를 확인하세요.')
    require(e['kind'] in (HIDDEN | set(COUNTERS) | {'ready', 'exit', 'pause', 'resume', 'route', 'open', 'close',
            'unreachable', 'receive', 'error', 'timeout', 'plan', 'fault', 'applied', 'restore', 'missed', 'drain',
            'drained', 'skipped', 'release', 'repeat', 'repeatStop'}) - {'overflow', 'routeChanges', 'controlDrops', 'unfinished'},
            '알 수 없는 이벤트입니다.')
    if 'fault' in e:
        f = e['fault'].copy()
        require(type(f.pop('fid')) is int, '장애 번호를 확인하세요.')
        validate_fault(s, f, timed='at' in f)
    if 'id' in e:
        require(type(e['id']) is int and 0 < e['id'] < 2**53, '패킷 번호를 확인하세요.')
    if e['kind'] == 'deliver':
        require(type(e['ms']) is int and e['ms'] >= 0, '지연 기록을 확인하세요.')
    if e['kind'] in ('route', 'deliver', 'table'):
        require(isinstance(e['path'], list) and all(n in nodes for n in e['path']), '경로를 확인하세요.')
    if e['kind'] == 'table':
        require(isinstance(e['costs'], dict) and any(k in e for k in ('offers', 'database', 'paths')), '경로 근거를 확인하세요.')
        if 'offers' in e:
            require(all(isinstance(offer['path'], list) for offer in e['offers'].values()), '경로 제안을 확인하세요.')
        if 'paths' in e:
            require(isinstance(e['ready'], list) and isinstance(e['paths'], list) and
                    all(isinstance(p, list) for p in e['paths']), '고정 경로를 확인하세요.')
        if 'database' in e:
            require(all(isinstance(row, dict) for row in e['database'].values()), '링크 상태를 확인하세요.')
    if e['kind'] == 'pending':
        require(isinstance(e['peers'], list), 'ACK 대기를 확인하세요.')
    if e['kind'] == 'drained':
        require(isinstance(e['remaining'], list), '미완료 기록을 확인하세요.')
    if e['kind'] == 'ready':
        require(isinstance(e.get('seen', []), list), '처리한 ID를 확인하세요.')
    if e['kind'] in ('send', 'dispatch', 'deliver', 'pending', 'receive', 'settled'):
        require('id' in e, '패킷 번호를 확인하세요.')
    if e['kind'] in ('open', 'close', 'queue', 'unreachable', 'flight', 'tx'):
        require(e['peer'] in nodes, '이웃을 확인하세요.')
    if e['kind'] in ('fault', 'plan', 'restore', 'applied', 'missed'):
        require('fault' in e, '장애를 확인하세요.')
    # Renderers interpolate protocol fields into table cells, attributes and inline chart coordinates.
    encoded = json.dumps(e, allow_nan=False)
    require(not any(c in encoded for c in ('<', '>', '&', '\\"', "'")) or e['kind'] == 'error' and
            set(e) <= {'node', 't', 'kind', 'startup', 'error'}, '이벤트 값을 확인하세요.')
