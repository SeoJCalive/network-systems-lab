import asyncio
import os
import socket
import unittest
from pathlib import Path

from nw_sim.lab import Lab, LOCAL, Run
from nw_sim.history import History
from nw_sim.scenario import PRESETS, load


def config(preset='dual', duration=2000):
    s = load(PRESETS / f'{preset}.json')
    for link in s['links']:
        link['ms'] //= 10
    return s | dict(duration=duration, interval=110, timeout=100, faults=[])


def matching(run, **fields):
    return [e for e in run.events if all(e.get(k) == v for k, v in fields.items())]


class LiveTests(unittest.IsolatedAsyncioTestCase):
    async def launch(self, s, mode='fixed'):
        run = Run(s, mode, History(':memory:'))
        task = asyncio.create_task(run.execute())
        self.addAsyncCleanup(self.close_run, run, task)
        await self.until(lambda: run.status == 'running')
        return run

    async def close_run(self, run, task):
        run.stop.set()
        await task
        self.assertFalse(run.processes)
        self.assertNotEqual(run.status, 'error', matching(run, kind='error'))

    async def until(self, condition):
        async def check():
            while not condition():
                await asyncio.sleep(.02)
        await asyncio.wait_for(check(), 4)

    async def test_tcp_process_pause_failover_and_resume(self):
        run = await self.launch(config(duration=5000))
        await self.until(lambda: matching(run, kind='deliver'))
        ready = matching(run, kind='ready')
        self.assertEqual({e['pid'] for e in ready}, {p.pid for p in run.processes.values()})
        self.assertEqual(len({e['pid'] for e in ready} - {os.getpid()}), 7)
        with socket.create_connection((LOCAL, run.ports['R1']), timeout=1) as sock:
            self.assertEqual(sock.family, socket.AF_INET)
        proc = run.processes['R1']
        run.inject(dict(type='pause', target='R1', duration=1400))
        await self.until(lambda: 'R1' in run.paused)
        if Path('/proc/self/stat').exists():
            await self.until(lambda: Path(f'/proc/{proc.pid}/stat').read_text().split()[2] == 'T')
        await self.until(lambda: matching(run, kind='deliver', path=['Host', 'Agent', 'R1B', 'R2B', 'Monitor']))
        await self.until(lambda: matching(run, kind='resume'))
        self.assertIsNone(proc.poll())
        await self.until(lambda: matching(run, kind='route', node='Agent')[-1]['path'][1:2] == ['R1'])

    async def test_cut_closes_sockets_and_kill_replaces_process(self):
        run = await self.launch(config('line', 4000))
        await self.until(lambda: matching(run, kind='deliver'))
        run.inject(dict(type='cut', target='R1:R2', duration=400))
        await self.until(lambda: matching(run, kind='close', node='R1', peer='R2'))
        await self.until(lambda: len(matching(run, kind='open', node='R2', peer='R1')) == 2)
        old = run.processes['R2']
        run.inject(dict(type='down', target='R2', duration=500))
        await self.until(lambda: old.poll() is not None)
        with self.assertRaises(OSError):
            socket.create_connection((LOCAL, run.ports['R2']), timeout=.2)
        await self.until(lambda: len(matching(run, kind='ready', node='R2')) == 2)
        self.assertNotEqual(old.pid, run.processes['R2'].pid)
        await self.until(lambda: any(e['t'] > 1300 for e in matching(run, kind='deliver')))

    async def test_lost_ack_retries_three_times_without_duplicate_delivery(self):
        s = config('line')
        s['faults'] = [dict(type='loss', target='R1:R2', value=100, ackOnly=True, at=0, duration=1600)]
        run = await self.launch(s)
        await self.until(lambda: matching(run, kind='exhausted', id=1, node='R1'))
        self.assertEqual([e['attempt'] for e in matching(run, kind='retry', id=1)], [1, 2, 3])
        self.assertEqual(len(matching(run, kind='duplicate', id=1, node='R2')), 3)
        self.assertEqual(len(matching(run, kind='deliver', id=1)), 1)
        self.assertEqual(len(matching(run, kind='drop', frame='ACK', reason='loss', id=1)), 4)

    async def test_latency_on_tcp_data_and_congestion_overflow(self):
        s = config('line', 4000) | dict(timeout=800)
        s['faults'] = [dict(type='latency', target='R1:R2', value=150, at=0, duration=800),
                       dict(type='congestion', target='R1:R2', value=600, at=900, duration=2300)]
        run = await self.launch(s)
        await self.until(lambda: matching(run, kind='drop', reason='overflow'))
        self.assertGreaterEqual(matching(run, kind='deliver', id=1)[0]['ms'], 178)

    async def test_dynamic_convergence_partition_and_recovery(self):
        for mode, message in [('dv', 'DV'), ('ls', 'LSA')]:
            with self.subTest(mode=mode):
                run = await self.launch(config('mesh', 5000), mode)
                await self.until(lambda: matching(run, kind='deliver', path=['Host', 'A', 'D', 'Sink']))
                self.assertTrue(any(e['message']['kind'] == message for e in matching(run, kind='control')))
                run.inject(dict(type='latency', target='A:D', value=200, duration=2500))
                await self.until(lambda: matching(run, kind='deliver', path=['Host', 'A', 'C', 'D', 'Sink']))
                run.inject(dict(type='partition', target=['Host', 'A', 'B'], duration=450))
                await self.until(lambda: matching(run, kind='route', node='Host')[-1]['path'] == [])
                await self.until(lambda: any(e['t'] > 1100 for e in matching(run, kind='deliver')))
                run.stop.set()
                await self.until(lambda: run.status == 'stopped')

    async def test_route_evidence_and_socket_endpoints(self):
        for mode in ('fixed', 'dv', 'ls'):
            with self.subTest(mode=mode):
                run = await self.launch(load(PRESETS / 'triangle.json'), mode)

                def table():
                    return matching(run, kind='table', node='S')[-1]

                await self.until(lambda: table()['path'] == ['S', 'A', 'T'] and len(table()['costs']) == 2)
                self.assertEqual(table()['costs'], {'A': 20, 'T': 90})
                sock = matching(run, kind='open', node='S', peer='A')[0]
                other = matching(run, kind='open', node='A', peer='S')[0]
                self.assertEqual((sock['local'], sock['remote']), (other['remote'], other['local']))
                if mode == 'fixed':
                    await self.until(lambda: table()['ready'] == [0, 1])
                    self.assertEqual(table()['paths'], [['S', 'A', 'T'], ['S', 'T']])
                elif mode == 'dv':
                    await self.until(lambda: 'T' in table()['offers'])
                    self.assertEqual(table()['offers']['A']['cost'], 20)
                    self.assertEqual(table()['cost'], 40)
                else:
                    self.assertEqual(table()['database']['A']['T'], 20)
                    self.assertEqual(table()['database']['T']['A'], 20)
                run.inject(dict(type='cut', target='A:T'))
                await self.until(lambda: table()['path'] == ['S', 'T'])
                run.send_packets()
                await self.until(lambda: matching(run, kind='deliver', path=table()['path']))
                run.stop.set()
                await self.until(lambda: run.status == 'stopped')

    async def test_service_slots_pending_and_receipts(self):
        s = load(PRESETS / 'triangle.json') | dict(timeout=3000)
        s['links'].pop()
        run = await self.launch(s, 'dv')
        run.inject(dict(type='congestion', target='A:T', value=160))
        await self.until(lambda: matching(run, kind='applied') and
                         matching(run, kind='table', node='S')[-1].get('cost') == 200)
        run.send_packets(5)
        await self.until(lambda: matching(run, kind='drop', node='A', reason='overflow'))
        full = matching(run, kind='queue', node='A', peer='T')[3]
        self.assertEqual(full['slots'], [dict(frame='DATA', id=i) for i in range(1, 5)])
        self.assertTrue(matching(run, kind='drop', node='A', reason='overflow', id=5))
        self.assertEqual([e['id'] for e in matching(run, kind='pending', node='A', peer='T')], [1, 2, 3, 4, 5])
        await self.until(lambda: len(matching(run, kind='settled', node='A')) == 4)
        self.assertEqual(matching(run, kind='queue', node='A', peer='T')[-1]['slots'], [])
        self.assertEqual([e['id'] for e in matching(run, kind='receive', node='T')], [1, 2, 3, 4])
        self.assertEqual([e['id'] for e in matching(run, kind='ack', node='A')], [1, 2, 3, 4])
        self.assertFalse(matching(run, kind='settled', node='A', id=5))

    async def test_absolute_schedule_and_manual_partition(self):
        run = await self.launch(load(PRESETS / 'triangle.json'), 'dv')
        f = dict(type='pause', target='A', at=run.elapsed + 180, duration=220)
        run.inject(f)
        self.assertEqual(matching(run, kind='plan')[0]['fault']['at'], f['at'])
        await self.until(lambda: matching(run, kind='restore'))
        self.assertGreaterEqual(matching(run, kind='applied')[0]['t'], f['at'])
        self.assertGreaterEqual(matching(run, kind='restore')[0]['t'], f['at'] + f['duration'])
        with self.assertRaises(ValueError):
            run.inject(f)
        run.inject(dict(type='partition', target=['A', 'S']))
        await self.until(lambda: run.summary()['faults'][0]['applied'])
        self.assertTrue(matching(run, kind='close', node='T', peer='A'))
        self.assertTrue(matching(run, kind='close', node='S', peer='T'))
        self.assertFalse(matching(run, kind='close', node='S', peer='A'))
        run.clear(['S', 'A'])
        await self.until(lambda: matching(run, kind='table', node='S')[-1]['path'] == ['S', 'A', 'T'])

    async def test_sequential_comparison_isolated_logs_and_reaping(self):
        lab = Lab(':memory:')
        self.addAsyncCleanup(lab.close)
        lab.start(config('ring', 1000), 'compare')
        with self.assertRaises(ValueError):
            lab.start(config(), 'ls')
        await asyncio.wait_for(asyncio.shield(lab.task), 10)
        self.assertEqual([r.mode for r in lab.runs], ['fixed', 'dv', 'ls'])
        for r in lab.runs:
            self.assertEqual(r.status, 'finished')
            self.assertEqual(r.summary()['deliver'], len(matching(r, kind='deliver')))
            self.assertGreater(r.summary()['deliver'], 3)
            for event in matching(r, kind='ready'):
                with self.assertRaises(ProcessLookupError):
                    os.kill(event['pid'], 0)
