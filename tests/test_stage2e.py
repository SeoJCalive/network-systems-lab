import asyncio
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

    def test_route_after_cut_before_confirmation(self):
        info = dict(key='cut', mode='dv', elapsed=3200, status='finished', timing=1)
        log = self.h.create(triangle(), info)
        fault = dict(type='cut', target='A:T', fid=1)
        log.append(dict(t=0, node='S', kind='route', flows=['F1'], path=['S','A','T']))
        log.append(dict(t=1499, node='', kind='fault', fault=fault))
        log.append(dict(t=1504, node='', kind='applied', fault=fault, occurred=1500))
        log.append(dict(t=1505, node='S', kind='route', flows=['F1'], path=['S','T'], occurred=1502))
        self.h.finish(info | totals(log.state))
        replay, = self.h.import_trace(self.h.export(['cut']))
        for r in compare(self.h, ['cut', replay])['runs']:
            self.assertEqual((r['zero'], r['confirmed'], r['route']), (1500, 1504, 2))
            self.assertEqual(r['byFlow']['F1']['route'], 2)
            self.assertEqual(r['changes'][-1]['received'], 1505)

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


    def test_copy_hour(self):
        s = triangle() | dict(duration=3600000, flows=[dict(triangle()['flows'][0], id=f'F{i}') for i in range(8)],
                              faults=[dict(type='cut', target='A:T', at=2*i, duration=1) for i in range(101)])
        r = Run(s, 'ls', self.h)
        r.traffic()
        with self.h.batch():
            for at in range(0, s['duration'], 100):
                for flow in r.flows:
                    r.events.append(dict(t=at, node='', kind='slot', at=at, flow=flow, count=1, origin='interval'))
        r.status, r.end = 'finished', s['duration']
        self.h.finish(r.summary())
        new = conditions(self.h, r.key)
        self.assertEqual(new['sends'], [])
        self.assertEqual(len(new['faults']), 101)
        self.assertEqual(sum(len(range(p['at'], p['until'], p['interval'])) for p in
                             (f['pattern'] for f in new['flows'])), 288000)
        copies = [Run(new, 'ls', self.h) for _ in range(2)]
        for item in copies:
            item.traffic()
            self.h.finish(item.summary())
        for result in [new, self.h.view(copies[0].key), compare(self.h, [x.key for x in copies])]:
            self.assertLess(len(json.dumps(result)), 128000)

    def test_copy_restart_and_partial_phase(self):
        r = Run(triangle(), 'ls', self.h)
        r.traffic()
        r.end = 420
        r.stop_repeat('F1')
        r.log('', 'slot', at=420, count=3, origin='manual', flow='F1')
        r.end = 600
        r.log('', 'repeat', flow='F1', interval=250)
        r.end = 1000
        self.h.finish(r.summary())
        s = conditions(self.h, r.key, 75, 975)
        self.assertEqual(s['sends'], [dict(flow='F1', at=345, count=3)])
        self.assertEqual(s['flows'][0]['pattern'], dict(type='repeat', at=25, until=345, interval=100))
        new = Run(s, 'ls', self.h)
        sends = new.traffic()
        for at in range(1001):
            new.end = at
            new.dispatch_due(sends, at, [], False)
        self.assertEqual([x['at'] for x in new.events if x['kind']=='slot' and x['flow']=='F1'],
                         [25,125,225,325,345,525,775])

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
        while run.status == 'starting':
            await asyncio.sleep(.01)
        self.assertEqual(run.status, 'running')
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
        self.assertEqual(h.view(run.key)['links']['A:S']['S']['DATA'], sum(e['kind']=='tx' for e in run.events))
        self.assertFalse(h.db.execute('SELECT 1 FROM events WHERE run=?', (old.key,)).fetchone())


class Reliability(unittest.IsolatedAsyncioTestCase):
    def test_bounds(self):
        for config in (dict(reliability='other'), dict(retries=-1), dict(retries=11), dict(retries=True)):
            with self.assertRaises(ValueError):
                validate(triangle() | config)

    async def test_loss_and_kill(self):
        lab = Lab(':memory:')
        self.addAsyncCleanup(lab.close)
        h = lab.history
        for fault in [dict(type='loss', target='A:T', value=100), dict(type='down', target='A')]:
            s = load(PRESETS/'triangle.json')
            s.update(links=s['links'][:2], duration=1400, timeout=300, retries=3, routing='ls',
                     sends=[dict(at=300, count=1)], faults=[dict(fault, at=150, duration=400)])
            lab.start(s, 'reliability')
            await lab.task
            result = compare(h, [r.key for r in lab.runs])
            self.assertEqual(set(result['spread']), {'none','hop','end'})
            for r in lab.runs:
                policy = r.scenario['reliability']
                self.assertEqual(r.status, 'finished')
                self.assertEqual(r.summary()['unfinished'], 0)
                self.assertEqual(r.summary()['deliver'], int(policy!='none'))
                retries = [e['node'] for e in r.events if e['kind']=='retry']
                if policy == 'none':
                    self.assertFalse(retries or r.summary()['ack'])
                else:
                    self.assertTrue(retries and r.summary()['ack'])
                    if policy == 'end':
                        self.assertEqual(set(retries), {'S'})
                        self.assertEqual([e['node'] for e in r.events if e['kind']=='ack'], ['S'])
                    elif fault['type']=='loss':
                        self.assertEqual(set(retries), {'A'})
                if fault['type']=='down':
                    self.assertEqual(len({e['pid'] for e in r.events if e['node']=='A' and e['kind']=='ready'}), 2)
                key, = h.import_trace(h.export([r.key]))
                self.assertEqual(conditions(h, key)['reliability'], policy)
                self.assertEqual(h.view(key, packet=1)['log'], h.view(r.key, packet=1)['log'])

    async def test_mixed_flows_ack_loss(self):
        lab = Lab(':memory:')
        self.addAsyncCleanup(lab.close)
        s = triangle()
        s.update(duration=1100, timeout=180, reliability='none', retries=2,
                 faults=[dict(type='loss', target='A:T', value=100, ackOnly=True, at=0, duration=950)])
        s['flows'][0]['reliability'] = 'end'
        for f in s['flows']:
            f['pattern'] = dict(type='single', at=250)
        lab.start(s, 'dv')
        await lab.task
        r, = lab.runs
        self.assertEqual((r.summary()['retry'], r.summary()['exhausted'], r.summary()['deliver']), (2, 1, 2))
        self.assertEqual(r.summary()['duplicate'], 2)
        self.assertFalse(any(e['kind']=='pending' and e['flow']=='F2' for e in r.events))
