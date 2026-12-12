"""Interactive terminal trace or batch experiment, using the same lab as the web UI."""
import argparse
import asyncio
import json
import signal
import sys
from pathlib import Path

from nw_sim.lab import Lab
from nw_sim.scenario import MODES, PRESETS, load


def command(lab):
    line = sys.stdin.readline().strip()
    if not line or line == 'quit':
        for run in lab.runs:
            run.stop.set()
        return
    try:
        if lab.comparing:
            raise ValueError('Comparison is read-only')
        run = lab.runs[0]
        if line == 'send':
            run.send_packets()
            return
        if line.startswith('clear '):
            run.clear(line.split(maxsplit=1)[1])
            return
        if line.startswith('{'):
            fault = json.loads(line)
        else:
            kind, target, *values = line.split()
            fault = dict(type=kind, target=target)
            if values:
                fault['duration'] = int(values[0])
        run.inject(fault)
    except ValueError as exc:
        print(exc)


async def viewer(args):
    lab = Lab()
    default = 'compare.json' if args.compare else 'triangle.json'
    lab.start(load(args.scenario or PRESETS / default), 'compare' if args.compare else args.mode)
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, lambda: asyncio.create_task(lab.close()))
    if sys.stdin.isatty():
        print('send | pause A 5000 | down A | cut A:T | clear A:T | JSON fault | quit')
        loop.add_reader(sys.stdin, command, lab)
    try:
        for run in lab.runs:
            index = 0
            while True:
                for e in run.events[index:]:
                    if e['kind'] not in ('flight', 'tx', 'reachable', 'table', 'queue', 'pending', 'settled'):
                        details = ' '.join(f'{k}={v}' for k, v in e.items() if k not in ('t', 'node', 'kind'))
                        print(f"{run.mode:5} {e['t']/1000:7.3f} {e['node']:10} {e['kind']:12} {details}", flush=True)
                index = len(run.events)
                if run.status not in ('starting', 'running'):
                    print(json.dumps(run.summary()))
                    break
                await asyncio.sleep(.08)
        if args.output:
            with args.output.open('x', encoding='utf-8') as out:
                json.dump([dict(summary=r.summary(), scenario=r.scenario, events=r.events) for r in lab.runs], out)
    finally:
        if sys.stdin.isatty():
            loop.remove_reader(sys.stdin)
        await lab.close()
    return int(any(r.status in ('error', 'limit') for r in lab.runs))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('scenario', nargs='?', type=Path)
    parser.add_argument('--output', type=Path, help='New file for the JSON trace')
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--mode', choices=MODES, default='dv')
    group.add_argument('--compare', action='store_true')
    try:
        sys.exit(asyncio.run(viewer(parser.parse_args())))
    except (OSError, ValueError) as error:
        parser.error(str(error))
