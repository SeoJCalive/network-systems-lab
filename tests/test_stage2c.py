import asyncio
import json
import sqlite3
from unittest.mock import patch
import tempfile
import unittest
from pathlib import Path

from nw_sim.compare import compare, conditions
from nw_sim.history import History
from nw_sim.history import totals
from nw_sim.lab import Lab, Run
from nw_sim.scenario import PRESETS, load, validate


class Boundaries(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / 'history.db'
        self.h = History(self.path)
        self.addCleanup(self.h.db.close)
        self.s = load(PRESETS / 'triangle.json')

    def test_index_and_rebuild(self):
        r = Run(self.s, 'dv', self.h)
        r.end = 100
        db = self.h.db
        with db:
            db.execute('BEGIN')
            for i in range(200000):
                r.log('S', 'tx', id=i+1, frame='DATA', peer='A')
        for _ in range(2):
            r.log('T', 'deliver', id=1, path=['S', 'T'], ms=90)
        self.assertEqual((r.summary()['deliver'], r.summary()['redelivery']), (1, 1))
        plan = db.execute('EXPLAIN QUERY PLAN SELECT 1 FROM deliveries WHERE run=? AND packet=?', (r.key, 1)).fetchall()
        print('First delivery:', plan)
        self.assertIn('run=? AND packet=?', plan[0][-1])
        self.h.finish(r.summary())
        before = self.h.view(r.key)
        db.execute("UPDATE checkpoints SET version=0,state='{}'")
        db.close()
        reopened = History(self.path)
        self.addCleanup(reopened.db.close)
        self.assertEqual(reopened.view(r.key), before)

    def test_v0_and_future(self):
        self.h.db.close()
        self.path.unlink()
        db = sqlite3.connect(self.path)
        db.executescript("""
            CREATE TABLE runs(key TEXT PRIMARY KEY,created REAL,scenario TEXT,summary TEXT,batch TEXT);
            CREATE TABLE events(run TEXT,i INTEGER,t INTEGER,kind TEXT,packet INTEGER,visible INTEGER,data TEXT,
                                PRIMARY KEY(run,i)) WITHOUT ROWID;
            CREATE TABLE checkpoints(run TEXT,i INTEGER,t INTEGER,state TEXT,PRIMARY KEY(run,i)) WITHOUT ROWID;
        """)
        info = dict(mode='dv', key='old', elapsed=100, status='finished')
        db.execute('INSERT INTO runs VALUES (?,0,?,?,NULL)', ('old', json.dumps(self.s), json.dumps(info)))
        e = dict(t=100, kind='deliver', node='T', path=['S','T'], ms=90, id=1)
        db.execute("INSERT INTO events VALUES ('old',1,100,'deliver',1,1,?)", (json.dumps(e),))
        db.execute("INSERT INTO checkpoints VALUES ('old',1,100,'{}')")
        db.commit()
        db.close()
        h = History(self.path)
        v = h.view('old', packet=1)
        self.assertEqual((v['log'], v['summary']['deliver'], v['summary']['latency']), ([e], 1, 90))
        self.assertNotIn('planned', v['summary'])
        h.db.execute('PRAGMA user_version=1000')
        h.db.close()
        original = self.path.read_bytes()
        with self.assertRaises(ValueError):
            History(self.path)
        self.assertEqual(self.path.read_bytes(), original)

    def test_parts_range_and_retention(self):
        h = self.h
        f = dict(type='pause', target='S', at=3000, duration=4000)
        r = Run(self.s | dict(faults=[f]), 'ls', h)
        for i in range(200):
            r.end = i * 100
            r.log('', 'slot', origin='manual', at=r.end, count=1)
        r.status = 'finished'
        h.finish(r.summary(), r.events.size)
        cropped = conditions(h, r.key, 4000, 6000)
        self.assertEqual(cropped['faults'], [f | dict(at=0, duration=2000)])
        self.assertEqual(cropped['sends'][0], dict(at=0, count=1))
        self.assertEqual(cropped['sends'][-1], dict(at=1900, count=1))
        with patch('nw_sim.history.CHUNK_BYTES', 4096):
            parts = [h.chunk(r.key)]
            while parts[-1]['next'] < parts[-1]['total']:
                parts.append(h.chunk(r.key, parts[-1]['next']))
            self.assertTrue(all(len(json.dumps(p)) <= 4096 for p in parts))
            for bad in (parts[0], parts[2], parts[1] | dict(digest='wrong')):
                self.assertEqual(h.import_trace(parts[0]), [])
                with self.assertRaises(ValueError):
                    h.import_trace(bad)
                self.assertEqual(len(list(h.records())), 1)
            for p in parts[:-1]:
                self.assertEqual(h.import_trace(p), [])
            key, = h.import_trace(parts[-1])
        self.assertEqual(list(h.events(key)), list(r.events))
        busy = Run(self.s, 'ls', h)
        with self.assertRaises(ValueError):
            h.delete([key, busy.key])
        self.assertEqual(h.get(key)[1]['status'], 'imported')
        self.assertIsNone(h.storage()['days'])
        h.db.execute('UPDATE runs SET created=0 WHERE key=?', (key,))
        self.assertEqual(h.retention(1, None), [key])
        h.db.execute('UPDATE runs SET size=2000000 WHERE key=?', (r.key,))
        self.assertEqual(h.retention(None, 1), [r.key])
        self.assertEqual([x['key'] for x in h.records()], [busy.key])

    def test_intervals(self):
        for key in ('a', 'b'):
            info = dict(mode='dv', key=key, elapsed=2000, status='finished')
            events = self.h.create(self.s, info)
            for i, (link, at, end) in enumerate([('S:T', 300, 500), ('A:T', 1100, 1500)]):
                f = dict(type='cut', target=link, fid=i+1)
                for t, kind in [(at, 'fault'), (at+1, 'applied')]:
                    events.append(dict(node='', kind=kind, fault=f, t=t))
                if i:
                    events.append(dict(node='S', kind='route', path=['S', 'T'], t=1102))
                events.append(dict(node='', kind='restore', fault=f, t=end))
            self.h.finish(info | totals(events.state))
        self.assertEqual([r['route'] for r in compare(self.h, ['a','b'])['runs']], [None, None])
        self.assertEqual(compare(self.h, ['a','b'], 1)['runs'][0]['route'], 1)

    def test_occurrence_bounds_and_signed_offsets(self):
        for key in ('left', 'right'):
            info = dict(key=key, mode='ls', elapsed=70000, status='finished', timing=1)
            log = self.h.create(self.s, info)
            f = dict(type='cut', target='A:T', fid=1)
            log.append(dict(kind='fault', node='', t=490, fault=f))
            log.append(dict(kind='applied', node='', t=500, fault=f))
            log.append(dict(kind='route', node='S', t=521, occurred=495, path=['S','T']))
            log.append(dict(kind='restore', node='', t=550, fault=f))
            for i, (t, ms) in enumerate([(564,50),(576,60),(578,20),(590,70),(60000,100)], 1):
                log.append(dict(kind='deliver', node='T', id=i, path=['S','T'], ms=ms, t=t, occurred=t))
            self.h.finish(info | totals(log.state))
        r = compare(self.h, ['left','right'])['runs'][0]
        self.assertEqual(r['route'], -5)
        points = self.h.points('left', 570, 59990)
        self.assertEqual(sum(p['n'] for p in points), 3)
        self.assertEqual((min(p['low'] for p in points), max(p['ms'] for p in points)), (20,70))

    def test_limits(self):
        validate(self.s | dict(duration=3600000))
        with self.assertRaises(ValueError):
            validate(self.s | dict(duration=3600001))
        r = Run(self.s, 'ls', self.h)
        r.status = 'running'
        f = dict(type='pause', target='A', duration=1)
        for _ in range(100):
            r.inject(f)
        with self.assertRaises(ValueError):
            r.inject(f)
        r.end = 2
        r.due(-1, 2)
        r.inject(f)
        self.assertEqual(r.events[-1]['fault']['fid'], 101)


class Restart(unittest.IsolatedAsyncioTestCase):
    async def test_hour_start_and_missed_slots(self):
        lab = Lab(':memory:')
        self.addAsyncCleanup(lab.close)
        for mode in ('ls', 'compare'):
            lab.start(load(PRESETS / 'triangle.json') | dict(duration=3600000,interval=100), mode)
            r = lab.runs[0]
            while r.status == 'starting':
                await asyncio.sleep(.01)
            self.assertEqual(r.status, 'running')
            r.next_send = r.elapsed - 250
            r.wake.set()
            await asyncio.sleep(.02)
            self.assertGreaterEqual(len([e for e in r.events if e.get('reason') == 'late']), 2)
            await lab.close()
            self.assertFalse(any(x.processes for x in lab.runs))

    async def test_sink_dies_before_ack(self):
        lab = Lab(':memory:')
        self.addAsyncCleanup(lab.close)
        s = load(PRESETS / 'triangle.json') | dict(links=[dict(a='S', b='T', ms=150)], timeout=500)
        lab.start(s, 'dv')
        r, = lab.runs
        async def wait_until(predicate):
            while not predicate():
                await asyncio.sleep(.005)
        await asyncio.wait_for(wait_until(lambda: r.status == 'running' and r.events.state['nodes']['S']['path']), 4)
        r.send_packets()
        await asyncio.wait_for(wait_until(lambda: r.summary()['deliver']), 2)
        r.inject(dict(type='down', target='T', duration=100))
        await asyncio.wait_for(wait_until(lambda: r.summary()['ack']), 3)
        await lab.close()
        self.assertTrue(r.summary()['retry'])
        self.assertEqual(r.summary()['unfinished'], 0)
