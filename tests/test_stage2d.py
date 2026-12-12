import asyncio
import unittest

from nw_sim.compare import compare, conditions
from nw_sim.lab import Lab
from nw_sim.scenario import examples, profiles, validate


class Traffic(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.s = examples()['bottleneck']['scenario']
        self.lab = Lab(':memory:')
        self.addAsyncCleanup(self.lab.close)

    def test_bounds_and_cost(self):
        s = self.s
        first = s['flows'][0]
        for bad in [[], [first]*2, [dict(first, id=f'F{i}') for i in range(9)],
                    [dict(first, destination='X')], [dict(first, pattern=dict(type='batch', at=0, count=21))],
                    [dict(first, pattern=dict(type='repeat', at=0, interval=99))],
                    [dict(first, pattern=dict(type='repeat', at=1, interval=100, until=1))]]:
            with self.assertRaises(ValueError):
                validate(dict(s, flows=bad))
        for bad in [dict(slots=0), dict(slots=65), dict(capacity=0), dict(capacity=1001)]:
            with self.assertRaises(ValueError):
                validate(dict(s, links=[s['links'][0] | bad]))
        self.assertEqual(profiles(s, 'A', [])['B']['service'], 1000/12)
        for value in (10, 120):
            p = profiles(s, 'B', [dict(type='congestion', target='A:B', value=value)])
            self.assertEqual(p['A']['service'], max(value, 1000/12))

    async def test_independent_clocks_real_hops_and_replay(self):
        self.s['flows'][0]['pattern']['until'] = 400
        self.s['flows'][1]['pattern']['until'] = 650
        self.lab.start(dict(self.s, duration=1100), 'compare')
        await self.lab.task
        h = self.lab.history
        for r in self.lab.runs:
            self.assertEqual(r.status, 'finished')
            log = list(r.events)
            sent = {e['id']: e['flow'] for e in log if e['kind']=='send'}
            self.assertEqual(len(sent), 10)
            self.assertTrue(all(sent[e['id']] == e['flow'] for e in log if 'id' in e))
            self.assertTrue(any(e['kind']=='queue' and {x['flow'] for x in e['slots']} == {'F1','F2'} for e in log))
            self.assertEqual({(e['flow'],e['node']) for e in log if e['kind']=='deliver'}, {('F1','T1'),('F2','T2')})
            self.assertTrue(any(e['kind']=='ack' and e['flow']=='F2' for e in log))
            if r.mode != 'fixed':
                table = next(e for e in log if e['kind']=='table' and e['node']=='A' and 'B' in e['costs'])
                self.assertAlmostEqual(table['costs']['B'], 10+1000/12)
            replay, = h.import_trace(h.export([r.key]))
            view = h.view(replay, flow='F2')
            self.assertEqual(view['counts']['send'], 6)
            self.assertEqual(sum(p['n'] for p in view['arrivals']), view['counts']['deliver'])
            self.assertEqual(view['byFlow'], h.view(r.key)['byFlow'])
            copy = conditions(h, r.key)
            self.assertEqual([x['flow'] for x in copy['sends']].count('F1'), 4)
            self.assertEqual(copy['flows'][0]['pattern']['type'], 'manual')
        result = compare(h, [r.key for r in self.lab.runs])
        self.assertEqual(result['flowSpread']['F1']['ls']['send']['median'], 4)
        self.assertEqual(result['flowSpread']['F2']['dv']['send']['median'], 6)

    async def test_eight_flows_shared_destinations_and_reverse(self):
        s = self.s
        s['flows'] = [dict(id=f'F{i}', source='S' if i<4 else 'B', destination='B' if i<4 else 'S',
                           pattern=dict(type='manual')) for i in range(8)]
        self.lab.start(s, 'dv')
        r, = self.lab.runs
        async def ready():
            while r.status == 'starting' or not r.events.state['nodes']['S']['path']:
                await asyncio.sleep(.01)
        await asyncio.wait_for(ready(), 3)
        for f in s['flows']:
            r.send_packets(interval=100, flow=f['id'])
        await asyncio.sleep(.16)
        r.stop_repeat('F1')
        self.assertEqual(set(r.summary()['repeats']), set(r.flows)-{'F1'})
        await asyncio.sleep(.1)
        await self.lab.close()
        self.assertEqual({e['node'] for e in r.events if e['kind']=='served' and e['frame']=='DATA'}, {'A','B'})
        self.assertEqual({e['flow'] for e in r.events if e['kind']=='send'}, set(r.flows))
        self.assertTrue(r.summary()['overflow'])
        self.assertFalse(r.processes)
