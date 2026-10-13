import asyncio
import unittest

from web_ui.server import API
from nw_sim.scenario import PRESETS, load


class ControlTests(unittest.IsolatedAsyncioTestCase):
    async def test_bad_scenario_cannot_start_processes(self):
        api = API()
        for doc in [None, {}, {'nodes': True}, api.presets['line'] | {'source': 'unknown'}]:
            with self.assertRaises(ValueError):
                await api.request('/api/start', {}, dict(mode='fixed', scenario=doc))
        self.assertIsNone(api.lab.task)

    async def test_incremental_log_and_stale_control(self):
        api = API()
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
        await api.request('/api/stop', {}, {})
        tail = (await api.request('/api/state', {run.key: [str(batch['count'])]}, None))['runs'][0]
        self.assertEqual(batch['events'] + tail['events'], run.events)
        self.assertEqual({e['pid'] for e in tail['events'] if e['kind'] == 'exit'},
                         {e['pid'] for e in batch['events'] if e['kind'] == 'ready'})
        self.assertEqual(tail['summary']['status'], 'stopped')
