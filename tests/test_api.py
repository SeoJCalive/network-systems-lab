import asyncio
from pathlib import Path
import tempfile
from tests import exited
import unittest

from web_ui.server import API
from nw_sim.scenario import PRESETS, load
from nw_sim.reliability import MAX_RETRIES


class ControlTests(unittest.IsolatedAsyncioTestCase):
    async def test_desktop_preferences_survive_new_server_but_do_not_override_browser(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / 'records.sqlite3'
            saved = dict(language='ko', scale='125')
            for first in (True, False):
                api = API(path)
                try:
                    self.assertIsNone(await api.request('/api/preferences', {}, None))
                    api.desktop = True
                    if first:
                        await api.request('/api/preferences', {}, saved)
                        with self.assertRaises(ValueError):
                            await api.request('/api/preferences', {}, dict(language='ko', scale='150'))
                    self.assertEqual(await api.request('/api/preferences', {}, None), saved)
                finally:
                    await api.lab.close()
                    api.lab.history.db.close()

    async def test_catalog_localizes_labels_without_changing_codes_or_limits(self):
        api = API(':memory:')
        self.addAsyncCleanup(api.lab.close)
        en = await api.request('/api/catalog', {}, None)
        ko = await api.request('/api/catalog', {'lang': ['ko']}, None)
        self.assertEqual(en['modes']['dv']['label'], 'Distance vector (DV)')
        self.assertEqual(ko['modes']['dv']['label'], '거리 벡터(DV)')
        self.assertEqual(en['examples']['bottleneck']['name'], 'Shared bottleneck')
        self.assertEqual(ko['examples']['bottleneck']['name'], '병목 나눠 쓰기')
        for catalog in (en, ko):
            self.assertEqual(catalog['faults']['loss']['unit'], '%')
            self.assertEqual(catalog['faults']['loss']['maximum'], 100)
            self.assertEqual(catalog['faults']['loss']['target'], 'link')
            self.assertEqual(catalog['maxRetries'], MAX_RETRIES)

    async def test_bad_scenario_cannot_start_processes(self):
        api = API(':memory:')
        for doc in [None, {}, {'nodes': True}, api.presets['line'] | {'source': 'unknown'}]:
            with self.assertRaises(ValueError):
                await api.request('/api/start', {}, dict(mode='fixed', scenario=doc))
        self.assertIsNone(api.lab.task)

    async def test_incremental_log_and_stale_control(self):
        api = API(':memory:')
        self.addAsyncCleanup(api.lab.close)
        await api.request('/api/start', {}, dict(mode='dv', scenario=load(PRESETS / 'compare.json')))
        run = api.lab.runs[0]
        while run.status == 'starting':
            await asyncio.sleep(.02)
        batch = (await api.request('/api/state', {}, None))['runs'][0]
        fault = dict(type='down', target='Host', duration=100)
        with self.assertRaises(ValueError):
            await api.request('/api/fault', {}, dict(key='old', fault=fault))
        self.assertNotIn('Host', [f['target'] for f in run.scenario['faults']])
        await api.request('/api/stop', {}, dict(key=run.key))
        tail = (await api.request('/api/state', {run.key: [str(batch['count'])]}, None))['runs'][0]
        self.assertEqual(batch['events'] + tail['events'], run.events)
        self.assertEqual({e['pid'] for e in tail['events'] if e['kind'] == 'exit'},
                         {e['pid'] for e in batch['events'] if e['kind'] == 'ready'})
        self.assertEqual(tail['summary']['status'], 'stopped')


class SandboxTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.api = API(':memory:')
        self.addAsyncCleanup(self.api.lab.close)
        self.scenario = self.api.presets['triangle']

    async def start(self):
        result = await self.api.request('/api/start', {}, dict(mode='dv', scenario=self.scenario))
        self.key = result['key']
        await self.until(lambda b: b['summary']['status'] == 'running')

    async def command(self, action, **payload):
        return await self.api.request('/api/' + action, {}, {'key': self.key, **payload})

    async def until(self, check):
        async def poll():
            while True:
                batch = (await self.api.request('/api/state', {}, None))['runs'][0]
                if check(batch):
                    return batch
                await asyncio.sleep(.01)
        return await asyncio.wait_for(poll(), 4)

    async def route(self, path):
        def matches(batch):
            return next((e['path'] for e in reversed(batch['events']) if e['kind'] == 'route'
                         and e['node'] == batch['scenario']['source']), None) == path
        return await self.until(matches)

    async def test_edit_send_cut_and_restore(self):
        self.assertFalse((await self.api.request('/api/state', {}, None))['busy'])
        s = self.scenario
        s['nodes'][1]['id'] = '중계'
        s['links'][0].update(b='중계', ms=12)
        s['links'][1].update(a='중계', ms=13)
        s.update(source='T', sink='S')
        await self.start()
        s['links'].clear()  # The next edit must not change the running network.
        normal = ['T', '중계', 'S']
        batch = await self.route(normal)
        self.assertEqual(batch['summary']['send'], 0)
        self.assertEqual(len(batch['scenario']['links']), 3)
        await self.command('send')
        await self.until(lambda b: b['summary']['deliver'] == 1)
        await self.command('fault', fault=dict(type='cut', target='T:중계'))
        await self.until(lambda b: b['summary']['faults'][0]['applied'])
        await self.route(['T', 'S'])
        await self.command('send')
        await self.until(lambda b: b['summary']['deliver'] == 2)
        await self.command('clear', target='T:중계')
        await self.route(normal)
        await self.command('send')
        batch = await self.until(lambda b: b['summary']['deliver'] == 3)
        self.assertEqual(batch['summary']['faults'], [])
        self.assertEqual([e['path'] for e in batch['events'] if e['kind'] == 'deliver'],
                         [normal, ['T', 'S'], normal])
        await self.command('stop')
        for event in batch['events']:
            if event['kind'] == 'ready':
                self.assertTrue(exited(event['pid']))

    async def test_restart_source_preserves_sequence_and_repeat_can_stop(self):
        await self.start()
        first = await self.route(['S', 'A', 'T'])
        old = next(e['pid'] for e in first['events'] if e['kind'] == 'ready' and e['node'] == 'S')
        await self.command('send', count=2)
        await self.until(lambda b: b['summary']['deliver'] == 2)
        await self.command('fault', fault=dict(type='down', target='S'))
        await self.until(lambda b: b['summary']['faults'][0]['applied'])
        with self.assertRaises(ValueError):
            await self.command('send')
        await self.command('clear', target='S')
        await self.until(lambda b: any(e['kind'] == 'ready' and e['node'] == 'S' and e['pid'] != old
                                       for e in b['events']))
        await self.route(['S', 'A', 'T'])
        await self.command('send', interval=100)
        batch = await self.until(lambda b: b['summary']['deliver'] >= 4)
        await self.command('repeat-stop')
        self.assertEqual([e['id'] for e in batch['events'] if e['kind'] == 'send'][:4], [1, 2, 3, 4])
        await asyncio.sleep(.25)
        still = await self.until(lambda b: b['summary']['repeat'] is None)
        self.assertEqual(still['summary']['send'], batch['summary']['send'])
        self.assertEqual(still['summary']['status'], 'running')

    async def test_disconnected_network_and_stale_commands(self):
        self.scenario['links'] = []
        await self.start()
        for action in ('send', 'repeat-stop', 'fault', 'clear', 'stop'):
            with self.subTest(action=action), self.assertRaises(ValueError):
                await self.command(action, key='old', target='A', fault=dict(type='pause', target='A'))
        for payload in ({'interval': 0}, {'count': True}, {'count': 21}):
            with self.assertRaises(ValueError):
                await self.command('send', **payload)
        await self.command('send')
        batch = await self.until(lambda b: any(e.get('reason') == 'no route' for e in b['events']))
        self.assertEqual(batch['summary']['status'], 'running')
        self.assertEqual(batch['summary']['send'], 1)
        self.assertEqual(batch['summary']['faults'], [])
        self.assertFalse(any(e['kind'] == 'open' for e in batch['events']))

    async def test_failed_worker_start_reaps_the_group(self):
        lab = self.api.lab
        lab.start(self.scenario, 'ls')
        run = lab.runs[0]
        while not run.processes and not lab.task.done():
            await asyncio.sleep(0)
        run.processes['S'].kill()
        await asyncio.wait_for(lab.task, 4)
        self.assertEqual(run.status, 'error')
        self.assertTrue(any(e.get('startup') and e['node'] == 'S' for e in run.events))
        self.assertFalse(run.processes)
