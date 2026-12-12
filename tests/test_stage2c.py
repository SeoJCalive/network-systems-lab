import asyncio
import sqlite3
import tempfile
import unittest
from pathlib import Path

from nw_sim.compare import compare, conditions
from nw_sim.history import History, totals
from nw_sim.lab import Lab, Run
from nw_sim.scenario import PRESETS, load, validate


class Boundaries(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / 'history.db'
        self.h = History(self.path)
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
        self.assertEqual(History(self.path).view(r.key), before)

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
