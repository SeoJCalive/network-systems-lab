import asyncio
import json
import tempfile
import unittest
from pathlib import Path

from nw_sim.compare import compare, conditions
from nw_sim.history import History, totals
from nw_sim.lab import Lab, Run
from nw_sim.scenario import PRESETS, load, validate
from web_ui.server import API


class HistoryTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'test.sqlite'
        self.h = History(self.path)
        self.addCleanup(self.h.db.close)
        self.s = load(PRESETS / 'triangle.json')

    def test_long_run_equal_timestamp_order_and_checkpoint_reopen(self):
        run = Run(self.s, 'dv', self.h)
        run.end = 20
        run.log('S', 'ready', pid=321, port=5000)
        run.log('S', 'route', path=['S', 'A', 'T'])
        self.h.db.execute('BEGIN')
        for i in range(120001):
            run.log('S', 'tx', id=i + 1, frame='DATA', peer='A')
        run.log('S', 'send', id=9)
        run.log('A', 'receive', id=9, peer='S')
        self.h.db.commit()
        before = self.h.view(run.key, live=run, packet=9)
        self.assertFalse(run.stop.is_set())
        self.assertEqual(before['links']['A:S']['S']['DATA'], 120001)
        run.end = 21
        run.log('S', 'route', path=['S', 'T'])
        self.h.finish(run.summary())
        h = History(self.path)
        self.addCleanup(h.db.close)
        after = h.view(run.key, 20, packet=9)
        for k in ('counts', 'nodes', 'links', 'log', 'at'):
            self.assertEqual(before[k], after[k])
        self.assertEqual([e['kind'] for e in after['log']], ['send', 'receive'])
        self.assertEqual(h.view(run.key)['nodes']['S']['path'], ['S', 'T'])

    def record(self, key, delta, sent=True):
        info = dict(key=key, status='finished', mode='dv', elapsed=900)
        log = self.h.create(self.s, info)
        f = dict(type='cut', target='A:T', fid=1)
        def add(t, kind, node='', **attrs):
            log.append(dict(t=t, kind=kind, node=node, **attrs))
        add(0, 'route', 'S', path=['S', 'A', 'T'])
        add(1, 'dispatch', 'S', id=1)
        add(1, 'send', 'S', id=1)
        add(delta - 1, 'fault', fault=f)
        add(delta, 'applied', fault=f)
        add(delta + 1, 'unreachable', 'S', peer='A')
        add(delta + 2, 'unreachable', 'A', peer='T')
        add(delta + 4, 'route', 'S', path=['S', 'T'])
        add(delta + 5, 'deliver', 'T', id=1, ms=10, path=['S', 'A', 'T'])
        if sent:
            add(delta + 10, 'dispatch', 'S', id=2)
            add(delta + 10, 'send', 'S', id=2)
            add(delta + 11, 'drop', 'S', id=2, peer='T', reason='overflow')
            add(delta + 12, 'retry', 'S', id=2, attempt=1)
            add(delta + 60, 'deliver', 'T', id=2, ms=50, path=['S', 'T'])
        add(delta + 90, 'release', fault=f)
        add(delta + 91, 'restore', fault=f)
        self.h.finish(info | totals(log.state))

    def test_alignment_and_opportunity(self):
        self.record('one', 100)
        self.record('two', 160, False)
        result = compare(self.h, ['one', 'two'])
        a, b = result['runs']
        self.assertEqual((a['zero'], b['zero']), (100, 160))
        self.assertEqual((a['latency'], a['deliver'], a['send'], a['retry'], a['drop'], a['overflow']), (30, 2, 2, 1, 1, 1))
        self.assertEqual((a['detection'], a['route'], a['routeChanges'], a['recovery']), (2, 4, 1, 60))
        self.assertEqual((b['opportunities'], b['recovery']), (0, None))
        self.assertEqual(result['spread']['dv']['latency'], dict(n=2, median=20, low=10, high=30))

    def test_copy_manual_times_and_trace_interchange(self):
        self.record('one', 100)
        trace = json.loads(json.dumps(self.h.export(['one'])))
        key, = self.h.import_trace(trace)
        self.assertNotEqual(key, 'one')
        self.assertEqual(self.h.view(key, 111, 2)['log'], self.h.view('one', 111, 2)['log'])
        new = conditions(self.h, key)
        self.assertEqual(new['faults'], [dict(type='cut', target='A:T', at=99, duration=91)])
        self.assertEqual(new['sends'], [dict(at=1, count=1), dict(at=110, count=1)])
        new['links'].clear()
        self.assertEqual(len(self.h.get('one')[0]['links']), 3)
        with self.assertRaises(ValueError):
            self.h.import_trace(trace | dict(version=2))
        trace['runs'][0]['events'][0]['path'] = ['<tag>']
        with self.assertRaises(ValueError):
            self.h.import_trace(trace)
        self.assertEqual(len(list(self.h.records())), 2)

    def test_legacy_no_invented_ports_or_confirmations(self):
        f = dict(type='cut', target='A:T', at=30, duration=50)
        key, = self.h.import_trace([dict(scenario=self.s | dict(faults=[f]), summary=dict(mode='fixed', elapsed=80),
            events=[dict(t=1, node='A', kind='open', peer='S'), dict(t=30, node='', kind='fault', fault=f),
                    dict(t=40, node='S', kind='classify', id=4)])])
        view = self.h.view(key)
        self.assertTrue(view['summary']['legacy'])
        self.assertNotIn('start', view['faults']['1'])
        self.assertNotIn('local', view['nodes']['A']['sockets']['S'])

    def test_virtual_clock_missed_boundary(self):
        run = Run(self.s | dict(faults=[dict(type='pause', target='A', at=42, duration=2)]), 'ls', self.h)
        self.assertEqual(run.due(-1, 41), ([], [42]))
        self.assertEqual(run.due(41, 42), (run.scheduled, [44]))
        self.assertEqual(run.due(42, 44), ([], []))
        self.assertEqual(run.due(41, 45), ([], []))
        self.assertEqual(run.events[-1]['kind'], 'missed')


class ReliabilityTests(unittest.IsolatedAsyncioTestCase):
    async def wait(self, predicate):
        async def until():
            while not predicate():
                await asyncio.sleep(.01)
        await asyncio.wait_for(until(), 5)

    async def launch(self, s, mode='dv'):
        lab = Lab(':memory:')
        self.addAsyncCleanup(lab.close)
        lab.start(s, mode)
        r = lab.runs[0]
        await self.wait(lambda: r.status == 'running' and r.events.state['nodes'][s['source']]['path'])
        return lab, r

    async def test_drain_and_read_only_reopen(self):
        s = load(PRESETS / 'triangle.json')
        s['links'].pop()
        lab, r = await self.launch(s)
        r.send_packets(3)
        await lab.close()
        self.assertEqual((r.summary()['deliver'], r.summary()['unfinished']), (3, 0))
        trace = lab.history.export([r.key])
        api = API(':memory:')
        key, = (await api.request('/api/import', {}, dict(trace=trace)))['keys']
        for t in (0, r.elapsed // 2, r.elapsed):
            view = (await api.request('/api/view', dict(key=[key], at=[str(t)], packet=['2']), None))['view']
            original = lab.history.view(r.key, t, 2)
            for name in ('nodes', 'log', 'counts', 'connections', 'links'):
                self.assertEqual(view[name], original[name])
        self.assertIsNone(api.lab.task)
        with self.assertRaises(ValueError):
            await api.request('/api/send', {}, dict(key=key))

    async def test_drain_timeout_is_not_drop(self):
        lab, r = await self.launch(load(PRESETS / 'triangle.json'))
        r.drain_seconds = .001
        r.send_packets()
        await lab.close()
        self.assertEqual((r.summary()['unfinished'], r.summary()['drop']), (1, 0))

    async def test_restart_modes_under_ack_loss(self):
        for remember in (True, False):
            s = load(PRESETS / 'triangle.json') | dict(timeout=500, remember=remember)
            s['links'].pop()
            lab, r = await self.launch(s)
            r.inject(dict(type='loss', target='A:T', value=100, ackOnly=True))
            await self.wait(lambda: r.applied)
            r.send_packets()
            await self.wait(lambda: r.summary()['drop'] and r.summary()['deliver'])
            r.inject(dict(type='down', target='T', duration=90))
            await self.wait(lambda: r.summary()['duplicate'] or r.summary()['redelivery'])
            self.assertEqual(r.summary()['redelivery'], int(not remember))
            self.assertEqual(r.summary()['deliver'], 1)
            r.clear('A:T')
            await lab.close()

    async def test_confirmation_tolerance_and_repeated_trials(self):
        lab = Lab(':memory:')
        self.addAsyncCleanup(lab.close)
        s = load(PRESETS / 'triangle.json') | dict(duration=1000, interval=200,
            faults=[dict(type='pause', target='A', at=253, duration=80)])
        lab.start(s, 'compare', 2)
        await lab.task
        self.assertEqual([r.mode for r in lab.runs], ['fixed', 'dv', 'ls'] * 2)
        errors = []
        for r in lab.runs:
            times = [e['t'] for e in r.events if e['kind'] in ('applied', 'restore')]
            self.assertEqual(len(times), 2)
            errors.extend([times[0] - 253, times[1] - 333])
        print('Schedule error ms:', errors)
        self.assertTrue(all(0 <= d < 60 for d in errors))
        self.assertEqual(compare(lab.history, [r.key for r in lab.runs])['spread']['ls']['latency']['n'], 2)

    async def test_impair_hello_dv_lsa_and_readvertise(self):
        for mode, frame in [('ls', 'LSA'), ('dv', 'DV')]:
            s = load(PRESETS / 'triangle.json')
            s['links'].pop()
            s['links'][1]['control'] = True
            lab, r = await self.launch(s, mode)
            r.inject(dict(type='loss', target='A:T', value=100))
            await self.wait(lambda: not r.events.state['nodes']['S']['path'])
            drops = {e.get('frame') for e in r.events if e['kind'] == 'drop'}
            self.assertTrue({'hello', frame} <= drops)
            self.assertIn('A:T', r.events.state['connections'])
            r.clear('A:T')
            await self.wait(lambda: r.events.state['nodes']['S']['path'] == ['S', 'A', 'T'])
            await lab.close()

    async def test_network_files_and_examples(self):
        api = API(':memory:')
        examples = await api.request('/api/examples', {}, None)
        for name in ('triangle', 'dual', 'line'):
            s = examples[name]
            self.assertEqual(await api.request('/api/network', {}, s), validate(s))
            self.assertIsNone(s['duration'])
        self.assertTrue(examples['line']['faults'][0]['ackOnly'])
        self.assertEqual(examples['line']['faults'][0]['target'], 'Monitor:R2')
        self.assertEqual(examples['triangle']['faults'][0]['type'], 'congestion')
        dual = examples['dual']
        self.assertEqual({n['id'] for n in dual['nodes']}, {'Host', 'Agent', 'Monitor', 'R1', 'R2', 'R1B', 'R2B'})
        self.assertIsNone(api.lab.task)
