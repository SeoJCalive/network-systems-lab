"""Ordered controller log. Live and historical views use the same checkpoint reducer."""
import base64
import hashlib
import json
import os
import sys
import tempfile
import secrets
from contextlib import contextmanager
import sqlite3
import zlib
import time
from collections.abc import Sequence


from .metrics import METRICS, BY_EVENT
from .routing import evidence
from pathlib import Path

from .scenario import MODES, edge, flows, require, validate, validate_fault

if os.name == 'nt':
    DATA = Path(os.environ.get('LOCALAPPDATA') or Path.home() / 'AppData/Local')
elif sys.platform == 'darwin':
    DATA = Path.home() / 'Library/Application Support'
else:
    DATA = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
DEFAULT_DB = DATA / 'network-systems-lab/history.sqlite3'
HIDDEN = {'table', 'queue', 'pending', 'settled', 'control', 'flight', 'tx', 'reachable', 'dispatch', 'classify'}
HIDDEN.update({'slot', 'signal', 'restoring', 'served'})
COUNTERS = tuple(k for k, m in METRICS.items() if m.event)
EVENTS = HIDDEN | BY_EVENT.keys() | {'relayAck', 'effect', 'ready', 'exit', 'pause', 'resume', 'open', 'close', 'unreachable',
    'receive', 'error', 'timeout', 'plan', 'fault', 'applied', 'restore', 'missed', 'drain', 'release', 'repeat', 'repeatStop'}


def worker(status='starting'):
    return dict(status=status, path=[], tables={}, sockets={}, queues={}, overflow={}, pending={},
                seen=[], seenFlows={}, processed=0, last=None)


def initial(s):
    links = {edge(l['a'], l['b']): {n: dict(DATA=0, ACK=0, control=0, drop=0) for n in (l['a'], l['b'])}
             for l in s['links']}
    by_flow = {f['id']: dict(source=f['source'], destination=f['destination'], routed=False,
                             counts=dict.fromkeys(COUNTERS, 0)) for f in flows(s)}
    return dict(nodes={n['id']: worker() for n in s['nodes']}, links=links, connections={},
                byFlow=by_flow, first=next(iter(by_flow)), faults={}, counts=dict.fromkeys(COUNTERS, 0),
                total=0, source=s['source'], routed=False)


def apply(state, e):
    kind, name, t = e['kind'], e['node'], e['t']
    nodes, counts = state['nodes'], state['counts']
    n, peer, seq = nodes.get(name), e.get('peer'), e.get('id')
    if n and kind not in ('pause', 'resume', 'exit', 'error'):
        n['last'] = t
    groups = state['byFlow']
    first = state['first']
    fid = e.get('flow', first)
    group = groups[fid]
    targets = e.get('flows', [fid])
    if kind == 'route':
        for target in targets:
            part = groups[target]
            if name == part['source']:
                for key, add in BY_EVENT[kind]:
                    value = add(part, e)
                    part['counts'][key] += value
                    counts[key] += value
                part['routed'] = True
    else:
        for key, add in BY_EVENT.get(kind, ()):
            value = add(state, e)
            counts[key] += value
            if len(groups) == 1 or 'flow' in e:
                group['counts'][key] += value
            elif kind == 'drained':
                for target, value in e.get('byFlow', {}).items():
                    groups[target]['counts'][key] += value
    if 'fault' in e:
        fault = e['fault']
        f = state['faults'].setdefault(str(fault['fid']), fault.copy())
        field = {'fault': 'requested', 'applied': 'start', 'restore': 'end', 'missed': 'end'}.get(kind)
        if field:
            f[field] = t
        if kind == 'missed':
            f['missed'] = True
            f['unconfirmed'] = e.get('unconfirmed', False)
    if kind == 'effect':
        fault = state['faults'][str(e['fid'])]
        stats = fault.setdefault('observed', dict(trials=0, taken=0))
        stats['trials'] += 1
        stats['taken'] += int(e['taken'])
        if 'extra' in e:
            stats['low'] = min(stats.get('low', e['extra']), e['extra'])
            stats['high'] = max(stats.get('high', 0), e['extra'])
    if kind == 'ready':
        n.update(status='running', pid=e['pid'], port=e['port'], seen=list(e.get('seen', [])), processed=e.get('processed', 0))
    elif kind == 'exit':
        for p in n['sockets']:
            state['connections'].pop(edge(name, p), None)
        nodes[name] = worker('exit')
    elif kind in ('pause', 'resume'):
        n['status'] = 'paused' if kind == 'pause' else 'running'
        if kind == 'pause':
            n.update(pausedAt=t, pauseId=e.get('pauseId'), signals={})
    elif kind == 'signal' and nodes[peer].get('pauseId') == e['pauseId']:
        nodes[peer]['signals'][name] = e['seenAt']
    elif kind == 'table':
        if 'database' in e:
            e = e.copy()
            n['database'] = e.pop('database')
        for target in targets:
            n['tables'][target] = e
        if first in targets:
            n.update(table=e, path=e['path'])
    elif kind == 'route' and first in targets:
        n['path'] = e['path']
        if name == state['source']:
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

            if e.get('reason') == 'overflow':

                n['overflow'][peer] = n['overflow'].get(peer, 0) + 1
                if seq:
                    lost = stats.setdefault('overflow', {})
                    lost[fid] = lost.get(fid, 0) + 1
    elif kind in ('send', 'receive'):
        n['processed'] += 1
        n['seen'].append(seq)
        n['seenFlows'][str(seq)] = fid
        if len(n['seen']) > 40:
            n['seenFlows'].pop(str(n['seen'].pop(0)), None)
    elif kind == 'deliver':
        state['total'] += e['ms']
    elif kind == 'error':
        state['error'] = e

    if kind in ('send', 'deliver', 'exhausted'):
        state['latest'] = e
        group['latest'] = e


def totals(state):
    counts = state['counts'].copy()
    for name, rule in METRICS.items():
        if rule.result:
            counts[name] = rule.result(counts)
    return counts


# v3 hot rows: omit repeated field names, never drop optional trace details.
# Anything not matching the stored shape stays a JSON object (also the interchange format).
COLUMNS = {kind: ('kind t node generation occurred id flow ' + extra).split() for kind, extra in {
    'send': '', 'settled': '', 'pending': 'peer attempt peers', 'ack': 'peer hop',
    'receive': 'peer hop', 'deliver': 'path ms', 'flight': 'peer frame hop wait service ms',
    'tx': 'peer frame hop', 'served': 'peer frame hop', 'duplicate': 'peer hop',
}.items()}
COLUMNS.update(dispatch='kind t node generation id flow'.split(), slot='kind t node flow at count origin'.split(),
               queue='kind t node generation occurred peer slots'.split())
encode = json.JSONEncoder(separators=(',', ':')).encode


def packed(event):
    keys = COLUMNS.get(event['kind'])
    if keys and len(keys) == len(event):
        try:
            return encode([event[k] for k in keys])
        except KeyError:
            pass
    return encode(event)


def unpack(data):
    row = json.loads(data)
    return dict(zip(COLUMNS[row[0]], row)) if isinstance(row, list) else row


def used_bytes(db):
    # Exclude reusable pages and transient WAL copies. Only one run writes at a time.
    pages = db.execute('PRAGMA page_count').fetchone()[0] - db.execute('PRAGMA freelist_count').fetchone()[0]
    return pages * db.execute('PRAGMA page_size').fetchone()[0]


class Events(Sequence):
    """List-like indexed reads for incremental clients; never retain a run's event list."""
    def __init__(self, db, key, scenario):
        self.db, self.key = db, key
        self.state = initial(scenario)
        self.count = 0
        self.base = used_bytes(db)
        self.pending_bytes = self.checkpoint_at = 0
        self.size = 0
        self.last_time = 0

    def measure(self):
        self.size = max(0, used_bytes(self.db) - self.base)
        return self.size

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
        return (unpack(row[0]) for row in rows)

    def append(self, event, *, rebuild=False):
        index = self.count + 1
        if event['kind'] == 'deliver':
            t = event.get('occurred', event['t'])
            packet, ms = event['id'], event['ms']
            flow = event.get('flow', self.state['first'])
            first = self.db.execute('INSERT OR IGNORE INTO deliveries VALUES (?,?,?,?,?,?)',
                                    (self.key, packet, index, t, ms, flow)).rowcount
            if first:
                scopes = ('', flow) if len(self.state['byFlow']) > 1 else ('',)
                self.db.executemany('''INSERT INTO buckets VALUES (?,?,?,?,1,?,?,?)
                    ON CONFLICT(run,flow,width,bin) DO UPDATE SET n=n+1,
                    low=min(low,excluded.low), high=max(high,excluded.high),
                    packet=CASE WHEN excluded.high>high THEN excluded.packet ELSE packet END''',
                    [(self.key, scope, width, t // width * width, ms, ms, packet)
                     for scope in scopes for width in WIDTHS])
            else:
                event = dict(event, kind='redelivery')
        kind = event['kind']
        data = packed(event)
        if not rebuild:
            self.db.execute('INSERT INTO events VALUES (?,?,?,?,?,?,?,?)',
                            (self.key, index, event['t'], kind, event.get('id'), kind not in HIDDEN, data,
                             event.get('flow')))
        self.pending_bytes += len(data)
        apply(self.state, event)
        self.count = index
        self.last_time = event['t']
        if self.pending_bytes >= 1024**2 or (self.pending_bytes >= 65536 and event['t'] - self.checkpoint_at >= 2000):
            self.pending_bytes = 0
            self.checkpoint_at = event['t']
            state = zlib.compress(json.dumps(self.state, separators=(',', ':')).encode(), 1)
            self.db.execute('INSERT INTO checkpoints VALUES (?,?,?,?,?)',
                            (self.key, index, event['t'], state, CHECKPOINT))


CHUNK_BYTES = 32 * 1024**2
SCHEMA = 3
CHECKPOINT = 3
WIDTHS = (100, 1000, 10000, 60000)
FINISHED = {'stopped', 'finished', 'error', 'imported', 'skipped', 'limit'}



class History:
    def __init__(self, path=DEFAULT_DB, *, reader=False):
        self.path = str(path)
        self.incoming = None
        if reader:
            self.db = sqlite3.connect(Path(path).resolve().as_uri() + '?mode=ro', uri=True, isolation_level=None)
            self.db.execute('BEGIN')
            return
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, isolation_level=None)
        db = self.db
        version = db.execute('PRAGMA user_version').fetchone()[0]
        if version > SCHEMA:
            db.close()
            raise ValueError('This version cannot open a newer records database.')
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('PRAGMA synchronous=NORMAL')
        with db:
            if version == 0:
                db.executescript('''
                    BEGIN IMMEDIATE;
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
                    ALTER TABLE checkpoints ADD COLUMN version INTEGER DEFAULT 0;
                    ALTER TABLE runs ADD COLUMN size INTEGER DEFAULT 0;
                    CREATE TABLE deliveries (run TEXT,packet INTEGER,i INTEGER,t INTEGER,ms INTEGER,
                        PRIMARY KEY(run,packet)) WITHOUT ROWID;
                    CREATE INDEX arrival_time ON deliveries(run,t);
                    CREATE TABLE buckets (run TEXT,width INTEGER,bin INTEGER,n INTEGER,low INTEGER,high INTEGER,
                        packet INTEGER, PRIMARY KEY(run,width,bin)) WITHOUT ROWID;
                    CREATE TABLE settings (id INTEGER PRIMARY KEY, days INTEGER, mib INTEGER);
                    PRAGMA user_version=1;
                ''')
            else:
                db.execute('BEGIN')
            if version < 2:
                db.execute('ALTER TABLE events ADD COLUMN flow TEXT')
                db.execute('ALTER TABLE deliveries ADD COLUMN flow TEXT')
                db.execute('CREATE INDEX flow_time ON deliveries(run,flow,t)')
                db.execute('DROP TABLE buckets')  # derived cache; rebuild below even for short runs
                db.execute('''CREATE TABLE buckets (run TEXT,flow TEXT,width INTEGER,bin INTEGER,n INTEGER,
                    low INTEGER,high INTEGER,packet INTEGER, PRIMARY KEY(run,flow,width,bin)) WITHOUT ROWID''')
                db.execute('PRAGMA user_version=2')
            if version < 3:
                # New writes may contain positional JSON. Original object rows stay readable.
                db.execute('PRAGMA user_version=3')
            for key, in db.execute('SELECT key FROM runs').fetchall():
                stale = db.execute('SELECT 1 FROM checkpoints WHERE run=? AND version!=? LIMIT 1',
                                   (key, CHECKPOINT)).fetchone()
                if version < 2 or stale:
                    self.rebuild(key)

    @contextmanager
    def batch(self):
        if self.db.in_transaction:
            yield
        else:
            with self.db:
                self.db.execute('BEGIN')
                yield

    def rebuild(self, key):
        s, summary = self.get(key)
        old_size, = self.db.execute('SELECT size FROM runs WHERE key=?', (key,)).fetchone()
        before = used_bytes(self.db)
        for table in ('checkpoints', 'deliveries', 'buckets'):
            self.db.execute(f'DELETE FROM {table} WHERE run=?', (key,))
        log = Events(self.db, key, s)
        for event in self.events(key):
            log.append(event, rebuild=True)
        stats = totals(log.state)
        if not summary.get('timing'):
            stats.pop('planned')
            if summary.get('legacy'):
                stats.pop('dispatch')
                stats.pop('unfinished')
        self.finish(summary | stats, max(0, old_size + used_bytes(self.db) - before))

    def read(self, fn, *args):
        reader = History(self.path, reader=True)
        try:
            return fn(reader, *args)
        finally:
            reader.db.close()


    def create(self, scenario, summary, batch=None):
        key = summary['key']
        self.db.execute('INSERT INTO runs(key,created,scenario,summary,batch) VALUES (?,?,?,?,?)',
                        (key, time.time(), json.dumps(scenario), json.dumps(summary), batch))
        return Events(self.db, key, scenario)

    def finish(self, summary, size=0):
        self.db.execute('UPDATE runs SET summary=?,size=? WHERE key=?', (json.dumps(summary), size, summary['key']))

    def records(self, offset=0, batch=None):
        sql = 'SELECT created,scenario,summary,batch,size FROM runs '
        rows = self.db.execute(sql + 'WHERE batch=? ORDER BY created', (batch,)) if batch else self.db.execute(
            sql + 'ORDER BY created DESC LIMIT 50 OFFSET ?', (offset,))
        for created, scenario, summary, group, size in rows:
            s = json.loads(scenario)
            yield dict(json.loads(summary), size=size, created=created, batch=group, source=s['source'], sink=s['sink'],
                       nodes=len(s['nodes']), links=len(s['links']), flowCount=len(flows(s)),
                       reliability=s.get('reliability', 'hop'), retries=s.get('retries', 3))

    def get(self, key):
        row = self.db.execute('SELECT scenario,summary FROM runs WHERE key=?', (key,)).fetchone()
        require(row, 'Run record not found.')
        return json.loads(row[0]), json.loads(row[1])

    def events(self, key, *kinds):
        sql = 'SELECT data FROM events WHERE run=?'
        if kinds:
            sql += ' AND kind IN (' + ','.join('?' * len(kinds)) + ')'
        return (unpack(row[0]) for row in self.db.execute(sql + ' ORDER BY i', (key, *kinds)))

    def points(self, key, start, end, zero=0, flow=None):
        # Coarsen only display data. Include both extrema, the count and a drill-down ID.
        span = max(1, end - start + 1)
        width = max((w for w in WIDTHS if w * 500 <= span), default=0)
        where = 'run=? AND flow=?' if flow else 'run=?'
        args = (key, flow) if flow else (key,)
        select = 'SELECT t,1,ms,ms,packet FROM deliveries WHERE ' + where
        if width:
            # Only fully covered bins; read partial ends via the time index.
            first = ((start + width - 1) // width) * width
            last = ((end + 1) // width) * width
            rows = self.db.execute(f'''{select} AND t>=? AND t<?
                UNION ALL SELECT bin,n,low,high,packet FROM buckets
                WHERE run=? AND flow=? AND width=? AND bin>=? AND bin<?
                UNION ALL {select} AND t BETWEEN ? AND ? ORDER BY 1''',
                (*args,start,first,key,flow or '',width,first,last,*args,last,end))
        else:
            rows = self.db.execute(select + ' AND t BETWEEN ? AND ? ORDER BY t', (*args, start, end))
        result = []
        last = None
        for t, n, low, high, packet in rows:
            bucket = max(0, t - start) * 500 // span
            if bucket != last:
                result.append(dict(t=max(start, t)-zero, n=n, low=low, ms=high, id=packet))
                last = bucket
            else:
                point = result[-1]
                point['n'] += n
                point['low'] = min(low, point['low'])
                if point['ms'] < high:
                    point.update(ms=high, id=packet)
        return result

    def view(self, key, at=None, packet=None, limit=80, live=None, window=None, flow=None):
        s, summary = self.get(key)
        if live and summary['status'] not in FINISHED:
            summary = live if isinstance(live, dict) else live.summary()
        end = self.db.execute('SELECT i,t FROM events WHERE run=? ORDER BY i DESC LIMIT 1', (key,)).fetchone()
        horizon = max(summary['elapsed'], end[1] if end else 0)
        summary['elapsed'] = horizon
        if at is None:
            at, stop = horizon, end[0] if end else 0
        else:
            at = min(horizon, at)
            end = self.db.execute('SELECT i FROM events WHERE run=? AND t<=? ORDER BY t DESC,i DESC LIMIT 1',
                                  (key, at)).fetchone()
            stop = end[0] if end else 0
        snapshot = live.pop('_snapshot', None) if isinstance(live, dict) else None
        if snapshot and snapshot[0] <= stop:
            index, state = snapshot[0], json.loads(snapshot[1])
        else:
            row = self.db.execute('SELECT i,state FROM checkpoints WHERE run=? AND i<=? AND version=? ORDER BY i DESC LIMIT 1',
                                  (key, stop, CHECKPOINT)).fetchone()
            index, state = (row[0], json.loads(zlib.decompress(row[1]))) if row else (0, initial(s))
        for data, in self.db.execute('SELECT data FROM events WHERE run=? AND i>? AND i<=? ORDER BY i',
                                     (key, index, stop)):
            apply(state, unpack(data))
        if live and at == horizon and summary['status'] not in FINISHED:
            summary.update(totals(state))
        groups = state['byFlow']
        require(not flow or flow in groups, 'Unknown flow')
        if len(groups) == 1:
            flow = None
        for node in state['nodes'].values():
            table = node['tables'].get(flow or state['first'])
            if 'database' in node:
                node['rows'] = evidence(s, summary['mode'], next(iter(node['tables'].values())) | {'database': node.pop('database')})
            else:
                for entry in node['tables'].values():
                    entry['rows'] = evidence(s, summary['mode'], entry)
            if table:
                node['table'] = table
                if 'rows' in table:
                    node['rows'] = table['rows']
                if flow:
                    node['path'] = table['path']
        if flow:
            state.update(counts=groups[flow]['counts'], latest=groups[flow].get('latest'))
        start_recent = max(0, at-2000)
        for fid, part in groups.items():
            n = self.db.execute('SELECT count(*) FROM deliveries WHERE run=? AND flow=? AND t>? AND t<=? AND i<=?',
                                (key, fid, start_recent, at, stop)).fetchone()[0]
            part['rate'] = round(n * 1000 / max(1, at-start_recent), 1)
        if packet:
            rows = self.db.execute('''SELECT data FROM events INDEXED BY by_packet
                WHERE run=? AND packet=? AND i<=? AND (visible=1 OR kind IN ('flight','served'))
                ORDER BY i''', (key, packet, stop))
            log = [unpack(r[0]) for r in rows]
        else:
            rows = self.db.execute('''SELECT data FROM events INDEXED BY visible_events
                WHERE run=? AND i<=? AND visible=1 AND (? IS NULL OR flow IS NULL OR flow=?)
                ORDER BY i DESC LIMIT ?''', (key, stop, flow, flow, limit + 1))
            log = [unpack(r[0]) for r in rows][::-1]
            if flow:
                log = [e for e in log if 'flows' not in e or flow in e['flows']]
        start, end = window or (0, horizon)
        return dict(state, sequence=stop, summary=summary, scenario=s, at=at, log=log,
                    flow=flow, arrivals=self.points(key, start, end, flow=flow))

    def storage(self):
        row = self.db.execute('SELECT days,mib FROM settings WHERE id=1').fetchone()
        total = 0
        for suffix in ('', '-wal', '-shm', '-journal'):
            try:
                total += Path(self.path + suffix).stat().st_size
            except FileNotFoundError:
                pass
        return dict(bytes=total, days=row[0] if row else None, mib=row[1] if row else None)

    def delete(self, keys, *, defer=False):
        require(isinstance(keys, list) and keys and all(isinstance(k, str) for k in keys), 'Select records.')
        with self.batch():
            for key in keys:
                require(self.get(key)[1]['status'] in FINISHED, 'Only finished runs can be deleted.')
            self.db.execute('CREATE TABLE IF NOT EXISTS removed (key TEXT PRIMARY KEY)')
            for key in keys:
                self.db.execute('INSERT INTO removed VALUES (?)', (key,))
                self.db.execute('DELETE FROM runs WHERE key=?', (key,))
        if not defer:
            self.reclaim()

    def reclaim(self):
        # A crash between logical deletion and idle cleanup leaves a durable work list.
        if not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='removed'").fetchone():
            return
        with self.batch():
            for table in ('events', 'deliveries', 'checkpoints', 'buckets'):
                self.db.execute(f'DELETE FROM {table} WHERE run IN (SELECT key FROM removed)')
            self.db.execute('DROP TABLE removed')
        self.db.execute('VACUUM')
        self.db.execute('PRAGMA wal_checkpoint(TRUNCATE)')

    def retention(self, days, mib):
        for value in (days, mib):
            require(value is None or type(value) is int and 1 <= value <= 1000000, 'Check the retention limits.')
        self.db.execute('INSERT OR REPLACE INTO settings VALUES (1,?,?)', (days, mib))
        return self.prune()

    def prune(self):
        self.reclaim()
        row = self.db.execute('SELECT days,mib FROM settings WHERE id=1').fetchone()
        if not row or not any(row):
            return []
        days, mib = row
        expired, used = [], 0
        for key, created, size, info in self.db.execute('SELECT key,created,size,summary FROM runs ORDER BY created DESC'):
            if json.loads(info)['status'] not in FINISHED:
                continue
            used += size
            if (days and created < time.time() - days * 86400) or (mib and used > mib * 1024**2):
                expired.append(key)
        if expired:
            self.delete(expired[::-1])
        return expired

    def chunk(self, key, part=0):
        s, summary = self.get(key)
        require(summary['status'] in FINISHED, 'Select a finished run.')
        total = self.db.execute('SELECT coalesce(max(i),0) FROM events WHERE run=?', (key,)).fetchone()[0]
        require(0 <= part < total or part == total == 0, 'Check the chunk order.')
        # part is the zero-based event offset. Newline records stream back through the v1 validator.
        data = bytearray()
        if not part:
            data.extend(json.dumps(dict(scenario=s, summary=summary)).encode() + b'\n')
        stop = part
        for text, in self.db.execute('SELECT data FROM events WHERE run=? AND i>? ORDER BY i', (key, part)):
            line = (encode(unpack(text)) if text.startswith('[') else text).encode() + b'\n'
            if len(data) + len(line) > (CHUNK_BYTES - 1024) * 3 // 4:
                break
            data.extend(line)
            stop += 1
        require(stop > part or not total, 'An event exceeds the chunk size limit.')
        if part == 0 and stop == total and len(data) < CHUNK_BYTES // 2:
            legacy = self.export([key])
            if len(json.dumps(legacy)) <= CHUNK_BYTES:
                return legacy
        return dict(version=2, run=key, part=part, next=stop, total=total,
                    digest=hashlib.sha256(data).hexdigest(), data=base64.b64encode(data).decode())

    def import_chunk(self, chunk):
        require(len(json.dumps(chunk)) <= CHUNK_BYTES, 'Chunks must be 32 MiB or smaller.')
        keep = False
        try:
            run, start, stop, total = (chunk.get(k) for k in ('run', 'part', 'next', 'total'))
            require(isinstance(run, str) and all(type(i) is int for i in (start, stop, total))
                    and 0 <= start < stop <= total and isinstance(chunk.get('data'), str), 'Check the chunk number.')
            data = base64.b64decode(chunk['data'], validate=True)
            require(data.endswith(b'\n') and data.count(b'\n') == stop-start + int(start == 0)
                    and hashlib.sha256(data).hexdigest() == chunk.get('digest'), 'This chunk is corrupted.')
            if not self.incoming:
                require(start == 0, 'Select the first chunk first.')
                self.incoming = (run, total, 0, tempfile.TemporaryFile())
            require(self.incoming[:3] == (run, total, start), 'Chunk missing or duplicated.')
            stream = self.incoming[-1]
            stream.write(data)
            if stop < total:
                self.incoming = run, total, stop, stream
                keep = True
                return []
            stream.seek(0)
            header = json.loads(stream.readline())
            require(isinstance(header, dict) and isinstance(header.get('summary'), dict)
                    and header['summary'].get('key') == run, 'Check the run ID.')
            header['events'] = map(json.loads, stream)
            return self.import_runs([header], False)
        finally:
            if self.incoming and not keep:
                self.incoming[-1].close()
                self.incoming = None

    def export(self, keys):
        runs = []
        for key in keys:
            s, summary = self.get(key)
            runs.append(dict(scenario=s, summary=summary, events=list(self.events(key))))
        return dict(version=1, runs=runs)

    def import_trace(self, trace):
        # Older CLI exports were bare arrays. Rebuild derived state; never load snapshots or IDs from files.
        if isinstance(trace, dict) and trace.get('version') == 2 and 'part' in trace:
            return self.import_chunk(trace)
        legacy = isinstance(trace, list)
        if not legacy:
            require(isinstance(trace, dict) and type(trace.get('version')) is int and trace['version'] == 1,
                    'Unsupported record version.')
            trace = trace.get('runs')
        require(isinstance(trace, list) and 1 <= len(trace) <= 30, 'Check the run record.')
        require(all(isinstance(r, dict) and isinstance(r.get('events'), list) for r in trace), 'Check the run record.')
        return self.import_runs(trace, legacy)

    def import_runs(self, trace, legacy):
        keys = []
        with self.db:
            self.db.execute('BEGIN')
            try:
                for run in trace:
                    s = validate(run['scenario'])
                    info = run['summary']
                    mode = info['mode']
                    require(mode in MODES, 'Check the run record.')
                    summary = dict(key=secrets.token_hex(8), mode=mode, status='imported',
                                   legacy=legacy or bool(info.get('legacy')),
                                   elapsed=info['elapsed'], repeat=None, faults=[])
                    require(type(summary['elapsed']) is int and 0 <= summary['elapsed'] < 2**53, 'Check the run time.')
                    log = self.create(s, summary)
                    last = 0
                    for e in run['events']:
                        if legacy and 'fault' in e and 'fid' not in e['fault']:
                            f = e['fault']
                            e = dict(e, fault=dict(f, fid=s['faults'].index(f) + 1))
                        validate_event(s, e, last, summary['elapsed'], mode)
                        log.append(e)
                        last = e['t']
                    stats = totals(log.state)
                    if info.get('timing') == 1:
                        summary['timing'] = 1
                    else:
                        stats.pop('planned')
                    if summary['legacy']:
                        stats.pop('dispatch')
                        stats.pop('unfinished')
                    self.finish(summary | stats, log.measure())
                    keys.append(summary['key'])
            except (TypeError, KeyError, AttributeError, IndexError, OverflowError) as exc:
                raise ValueError('Invalid event format.') from exc
        return keys


def validate_event(s, e, last, end, mode):
    require(isinstance(e, dict) and type(e['t']) is int and last <= e['t'] <= end, 'Check the event time.')
    nodes = {n['id'] for n in s['nodes']}
    require(e['node'] in nodes | {''} and e.get('peer') in nodes | {None}, 'Check the node.')
    require(e['kind'] in EVENTS, 'Unknown event.')
    ids = {f['id'] for f in flows(s)}
    if 'flow' in e or len(ids) > 1 and ('id' in e or e['kind'] in ('slot','skipped','repeat','repeatStop')):
        require(e.get('flow') in ids, 'Unknown flow')
    if 'flows' in e:
        require(isinstance(e['flows'], list) and set(e['flows']) <= ids, 'Unknown route group')
    if e['kind'] == 'effect':
        require(type(e['fid']) is int and type(e['taken']) is bool and e['peer'] in nodes, 'Invalid effect')
        if 'extra' in e:
            require(type(e['extra']) is int and 0 <= e['extra'] <= 2000, 'Invalid delay')
    if e['kind'] == 'queue':
        require(isinstance(e['slots'], list) and len(e['slots']) <= 64 and
                all(isinstance(slot, dict) and slot.get('flow') in ids | {None} for slot in e['slots']), 'Invalid queue')
    if 'fault' in e:
        f = e['fault'].copy()
        require(type(f.pop('fid')) is int, 'Check the fault ID.')
        validate_fault(s, f, timed='at' in f)
    if 'id' in e:
        require(type(e['id']) is int and 0 < e['id'] < 2**53, 'Check the packet ID.')
    if 'occurred' in e:
        require(type(e['occurred']) is int and abs(e['occurred']) < 2**53, 'Check when the event occurred.')
    if e['kind'] in ('slot', 'skipped'):
        require(type(e.get('count')) is int and 1 <= e['count'] <= 20 and type(e.get('at')) is int
                and 0 <= e['at'] <= end, 'Check the send schedule.')
    if e['kind'] == 'slot':
        require(e.get('origin') in ('manual', 'repeat', 'schedule', 'interval'), 'Check the send type.')
    if e['kind'] == 'signal':
        require(e.get('peer') in nodes and type(e.get('pauseId')) is int and
                (e.get('seenAt') is None or type(e['seenAt']) is int), 'Check the signal time.')
    if e['kind'] in ('deliver', 'redelivery'):
        require(type(e['ms']) is int and e['ms'] >= 0, 'Check the delay record.')
    if e['kind'] in ('route', 'deliver', 'table'):
        require(isinstance(e['path'], list) and all(n in nodes for n in e['path']), 'Check the route.')
    if e['kind'] == 'table':
        require(isinstance(e['costs'], dict), 'Check the route evidence.')
        if mode != 'ls' or e.get('shared') is not True or 'database' in e:
            evidence(s, mode, e)
    if e['kind'] == 'pending':
        require(isinstance(e['peers'], list), 'Check the pending ACKs.')
    if e['kind'] == 'drained':
        require(isinstance(e['remaining'], list), 'Check the unfinished packets.')
    if e['kind'] == 'ready':
        require(isinstance(e.get('seen', []), list), 'Check the processed IDs.')
    if e['kind'] in ('send', 'dispatch', 'deliver', 'pending', 'receive', 'settled'):
        require('id' in e, 'Check the packet ID.')
    if e['kind'] in ('open', 'close', 'queue', 'unreachable', 'flight', 'tx'):
        require(e['peer'] in nodes, 'Check the neighbor.')
    if e['kind'] in ('fault', 'plan', 'restore', 'applied', 'missed', 'restoring', 'release'):
        require('fault' in e, 'Check the fault.')
    # Renderers interpolate protocol fields into table cells, attributes and inline chart coordinates.
    encoded = json.dumps(e, allow_nan=False)
    require(not any(c in encoded for c in ('<', '>', '&', '\\"', "'")) or e['kind'] == 'error' and
            set(e) <= {'node', 't', 'kind', 'startup', 'error'}, 'Check the event values.')
