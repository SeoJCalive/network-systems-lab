import json
import unittest
from web_ui.server import API

from nw_sim.compare import compare, conditions, measure
from nw_sim.history import History, totals
from nw_sim.lab import Lab, Run
from nw_sim.scenario import examples, load, PRESETS, validate


def triangle():
    return load(PRESETS/'triangle.json') | dict(duration=3200, flows=[
        dict(id=f'F{i}', source='S', destination=dst, pattern=dict(type='repeat', interval=100, at=0))
        for i, dst in enumerate('TA', 1)], faults=[dict(type='cut', target='A:T', at=1500, duration=1500)])


class Comparison(unittest.TestCase):
    def setUp(self):
        self.h = History(':memory:')
        self.addCleanup(self.h.db.close)

    def test_drain_not_load(self):
        info = dict(key='astra', mode='dv', elapsed=4821, status='finished', timing=1)
        log = self.h.create(examples()['bottleneck']['scenario'], info)
        for i in range(55):
            if i == 35:
                log.append(dict(t=3000, node='', kind='drain'))
            log.append(dict(t=100+i*84, node='T1', flow='F1', kind='deliver', id=i+1, ms=50))
        self.h.finish(info | totals(log.state))
        r = measure(self.h, 'astra', None, [])
        self.assertEqual((r['loadDelivered'], r['throughput'], r['deliver']), (35, 11.67, 55))
        self.assertEqual(r['byFlow']['F1']['rates']['deliver'], 11.67)

    def test_affected_only(self):
        for key, target in [('one','A:T'), ('both','A:S'), ('neither','S:T')]:
            info = dict(key=key, mode='ls', elapsed=3200, status='finished', timing=1)
            log = self.h.create(triangle(), info)
            f = dict(type='cut', target=target, fid=1)
            def add(t, kind, **attrs):
                log.append(dict(t=t, kind=kind, node='S', **attrs))
            add(0, 'route', flows=['F1'], path=['S','A','T'])
            add(0, 'route', flows=['F2'], path=['S','A'])
            add(1499, 'fault', fault=f)
            add(1500, 'applied', fault=f)
            add(1501, 'send', flow='F2', id=1)
            add(1502, 'route', flows=['F2'], path=[])
            add(1510, 'route', flows=['F1'], path=['S','T'])
            add(1521, 'deliver', flow='F2', id=1, ms=20, path=['S','A'])
            add(1600, 'send', flow='F1', id=2)
            add(1691, 'deliver', flow='F1', id=2, ms=91, path=['S','T'])
            self.h.finish(info | totals(log.state))
            replay, = self.h.import_trace(self.h.export([key]))
            r = compare(self.h, [key, replay])['runs'][0]
            if key == 'neither':
                self.assertEqual((r['affected'], r['recovery'], r['route']), ([], None, None))
            else:
                self.assertEqual((r['recovery'], r['arrival'], r['route']), (191, 2, 10))
                self.assertEqual(r['byFlow']['F2']['recovery'], 21 if key == 'both' else None)
                self.assertEqual(r['byFlow']['F2']['route'], 2 if key == 'both' else None)


class Storage(unittest.IsolatedAsyncioTestCase):
    async def test_delete_while_active_and_limit(self):
        api = API(':memory:')
        self.addAsyncCleanup(api.lab.close)
        h = api.lab.history
        old = Run(triangle(), 'dv', h)
        old.status = 'finished'
        h.finish(old.summary())
        api.lab.start(dict(triangle(), duration=None, limitMiB=1, faults=[]), 'ls')
        run, = api.lab.runs
        await api.request('/api/delete', {}, dict(keys=[old.key]))
        self.assertEqual([x['key'] for x in h.records()], [run.key])
        with self.assertRaises(ValueError):
            await api.request('/api/delete', {}, dict(keys=[run.key]))
        with h.batch():
            for i in range(10000):
                run.log('S', 'tx', id=i+1, flow='F1', frame='DATA', peer='A')
        await api.lab.task
        self.assertEqual(run.status, 'limit')
        self.assertLess(len(run.events), 10000)
        self.assertEqual(h.view(run.key)['links']['A:S']['S']['DATA'], len(run.events))
        self.assertFalse(h.db.execute('SELECT 1 FROM events WHERE run=?', (old.key,)).fetchone())
