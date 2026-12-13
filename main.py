"""Interactive terminal trace or batch experiment, using the same lab as the web UI."""
import asyncio
import json
import os
import threading
import sys
from pathlib import Path

from nw_sim.history import DEFAULT_DB
from nw_sim.lab import Lab
from nw_sim.platforms import on_interrupt
from nw_sim.language import EVENTS, cli_parser, language, localize
from nw_sim.scenario import MODES, PRESETS, examples, load
from nw_sim.faults import FAULTS
from nw_sim.reliability import SCHEMES
from nw_sim.routing import ROUTERS


def command(lab, lang, line):
    if not line or line == 'quit':
        for run in lab.runs:
            run.stop.set()
        return
    try:
        if lab.comparing:
            raise ValueError('Comparison is read-only')
        run = lab.runs[0]
        if line.split()[0] in ('send', 'repeat', 'stop'):
            action, *args = line.split()
            flow = args[0] if args else None
            value = int(args[1]) if len(args) > 1 else None
            if action == 'stop':
                run.stop_repeat(flow)
            elif action == 'repeat':
                run.send_packets(interval=500 if value is None else value, flow=flow)
            else:
                run.send_packets(count=1 if value is None else value, flow=flow)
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
        print(localize(str(exc), lang))


async def viewer(args, lang):
    lab = Lab(args.database)
    if args.reopen:
        keys = []
        for part in args.reopen:
            keys.extend(lab.history.import_trace(json.loads(part.read_text(encoding='utf-8'))))
        if lab.history.incoming:
            raise ValueError('Select all chunks through the last one.')
        for key in keys:
            print(json.dumps(lab.history.get(key)[1]))
        return 0
    default = 'compare.json' if args.compare or args.compare_reliability else 'triangle.json'
    scenario = catalog[args.example]['scenario'] if args.example else load(args.scenario or PRESETS / default)
    if args.reliability:
        scenario['reliability'] = args.reliability
    if args.retries is not None:
        scenario['retries'] = args.retries
    mode = 'compare' if args.compare else args.mode or scenario.get('routing', 'dv')
    if args.compare_reliability:
        scenario['routing'] = mode
        mode = 'reliability'
    lab.start(scenario, mode, args.repetitions)
    loop = asyncio.get_running_loop()
    on_interrupt(lambda: asyncio.create_task(lab.close()))
    if sys.stdin.isatty():
        hint = 'send [flow [count]] | repeat flow ms | stop flow | {faults} (JSON) | clear A:T | quit'
        print(localize(hint, lang).format(faults=' / '.join(FAULTS)))
        if os.name == 'nt':
            # The Proactor loop cannot watch console handles. Keep all Lab access on the loop.
            def read_commands():
                while not lab.task.done():
                    line = sys.stdin.readline().strip()
                    if lab.task.done():
                        break
                    loop.call_soon_threadsafe(command, lab, lang, line)
                    if not line or line == 'quit':
                        break
            threading.Thread(target=read_commands, daemon=True).start()
        else:
            loop.add_reader(sys.stdin, lambda: command(lab, lang, sys.stdin.readline().strip()))
    try:
        for run in lab.runs:
            index = 0
            while True:
                for e in run.events[index:]:
                    if e['kind'] not in ('flight', 'tx', 'reachable', 'table', 'queue', 'pending', 'settled'):
                        mode = localize(ROUTERS[run.mode].label, lang) if lang == 'ko' else run.mode
                        kind = EVENTS.get(e['kind'], e['kind']) if lang == 'ko' else e['kind']
                        details = ' '.join(f"{k}={localize(v, lang) if k == 'error' and isinstance(v, str) else v}"
                                           for k, v in e.items() if k not in ('t', 'node', 'kind'))
                        print(f"{mode:5} {e['t']/1000:7.3f} {e['node']:10} {kind:12} {details}", flush=True)
                index = len(run.events)
                if run.status not in ('starting', 'running', 'draining'):
                    print(json.dumps(run.summary()))
                    break
                await asyncio.sleep(.08)
        if args.output:
            combined = len(lab.runs) > 1 and sum(r.events.size for r in lab.runs) < 12 * 1024**2
            if combined:
                with args.output.open('x', encoding='utf-8') as out:
                    json.dump(lab.history.export([r.key for r in lab.runs]), out)
            for run in ([] if combined else lab.runs):
                start = 0
                while True:
                    doc = lab.history.chunk(run.key, start)
                    suffix = f'.{run.key}.{start:010}.json'
                    path = args.output if len(lab.runs) == 1 and doc['version'] == 1 else Path(str(args.output) + suffix)
                    with path.open('x', encoding='utf-8') as out:
                        json.dump(doc, out)
                    if doc['version'] == 1 or doc['next'] == doc['total']:
                        break
                    start = doc['next']
    finally:
        if os.name != 'nt' and sys.stdin.isatty():
            loop.remove_reader(sys.stdin)
        await lab.close()
    return int(any(r.status in ('error', 'limit') for r in lab.runs))


if __name__ == '__main__':
    catalog = examples()
    lang = language()
    parser = cli_parser(lang, description=localize(__doc__, lang),
                        epilog=localize('Use NSL_LANG=ko for Korean output.', lang))
    parser.add_argument('--example', choices=catalog,
                        help='; '.join(f"{key}: {localize(item['name'], lang)} - {localize(item['description'], lang)}"
                                       for key, item in catalog.items()).replace('–', '-'))
    parser.add_argument('scenario', nargs='?', type=Path)
    parser.add_argument('--output', type=Path, help=localize('New file for the JSON trace', lang))
    group = parser.add_mutually_exclusive_group()
    parser.add_argument('--database', type=Path, default=DEFAULT_DB)
    parser.add_argument('--repetitions', type=int, default=1)
    group.add_argument('--reopen', nargs='+', type=Path, help=localize('Import JSON files in order without workers', lang))
    group.add_argument('--mode', choices=MODES)
    group.add_argument('--compare', action='store_true')
    parser.add_argument('--reliability', choices=SCHEMES)
    parser.add_argument('--retries', type=int)
    parser.add_argument('--compare-reliability', action='store_true')
    try:
        sys.exit(asyncio.run(viewer(parser.parse_args(), lang)))
    except (OSError, ValueError) as error:
        parser.error(localize(str(error), lang))
