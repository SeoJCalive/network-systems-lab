"""Same-origin control API on localhost. Only the asyncio thread touches Lab."""
import asyncio
import json
import mimetypes
import sqlite3
import multiprocessing
from concurrent.futures import ProcessPoolExecutor
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from contextlib import closing
from urllib.parse import parse_qs, urlsplit

from nw_sim import __version__
from nw_sim.compare import compare, conditions
from nw_sim.history import DEFAULT_DB, History, unpack
from nw_sim.lab import LOCAL, Lab
from nw_sim.platforms import on_interrupt
from nw_sim.language import LANGUAGES, cli_parser, evidence, language, localize
from nw_sim.scenario import PRESETS, MODES, examples, load, require, validate
from nw_sim.faults import FAULTS
from nw_sim.routing import ROUTERS
from nw_sim.metrics import METRICS
from nw_sim.reliability import SCHEMES, MAX_RETRIES

STATIC = Path(__file__).parent / 'static'


def render_view(database, query, live, result):
    # Read a consistent snapshot and encode it without contending for the scheduler's GIL.
    reader = History(database, reader=True)
    try:
        data = API.read(reader, '/api/view', query, live, result)
    finally:
        reader.db.close()
    return json.dumps(data, separators=(',', ':')).encode()


class API:
    renderer = None
    desktop = False

    def __init__(self, path=DEFAULT_DB):
        self.lab = Lab(path)
        self.presets = {name: load(PRESETS / f'{name}.json')
                        for name in ('triangle', 'dual', 'line', 'ring', 'mesh')}
        self.catalog = examples()
        self.examples = {k: entry['scenario'] for k, entry in self.catalog.items()}

    async def request(self, path, query, body):
        lab = self.lab
        history = lab.history
        busy = bool(lab.task and not lab.task.done())
        if path == '/api/preferences':
            if not self.desktop:
                return None  # Browser profiles keep independent settings in localStorage.
            db = history.db
            db.execute('CREATE TABLE IF NOT EXISTS preferences (id INTEGER PRIMARY KEY, language TEXT, scale TEXT)')
            if body is not None:
                code, scale = body.get('language'), body.get('scale')
                require(isinstance(code, str) and code in LANGUAGES and
                        scale in ('auto', '80', '90', '100', '110', '125'), 'Expected fields: language, scale')
                db.execute('INSERT OR REPLACE INTO preferences VALUES (1,?,?)', (code, scale))
            row = db.execute('SELECT language,scale FROM preferences WHERE id=1').fetchone()
            return dict(language=row[0], scale=row[1]) if row else {}
        if body is not None:
            require(isinstance(body, dict), 'Expected object')
            if path == '/api/network':
                return validate(body)
            if path == '/api/import':
                require(not busy, 'Finish the run before importing records.')
                keys = history.import_trace(body.get('trace'))
                if keys:
                    history.prune()
                return dict(keys=keys)
            if path in ('/api/delete', '/api/retention'):
                if path == '/api/delete':
                    history.delete(body.get('keys'), defer=busy)
                else:
                    require(not busy, 'Finish the run before changing retention limits.')
                    history.retention(body.get('days'), body.get('mib'))
                if not busy and any(not history.db.execute('SELECT 1 FROM runs WHERE key=?', (r.key,)).fetchone() for r in lab.runs):
                    lab.runs = []
                return dict(ok=True)
            if path in ('/api/start', '/api/relaunch'):
                if path == '/api/relaunch':
                    require(lab.runs and body.get('key') == lab.runs[0].key and not lab.comparing,
                            'The current run changed.')
                    validate(body.get('scenario'))
                    require(body.get('mode') in MODES, 'Select a routing method.')
                    await lab.close()
                lab.start(body.get('scenario'), body.get('mode'), body.get('repetitions', 1))
                return dict(ok=True, key=lab.runs[0].key, batch=lab.runs[0].batch)
            require(lab.runs and body.get('key') == lab.runs[0].key, 'The current run changed.')
            if path == '/api/stop':
                await lab.close()
                return {'ok': True}
            run = lab.runs[0]
            require(not lab.comparing and run.status == 'running' and not run.stop.is_set(),
                    'No network is running.')
            if path == '/api/send':
                run.send_packets(body.get('count', 1), body.get('interval'), body.get('flow'))
            elif path == '/api/repeat-stop':
                run.stop_repeat(body.get('flow'))
            elif path == '/api/fault':
                run.inject(body.get('fault'))
            elif path == '/api/clear':
                run.clear(body.get('target'))
            else:
                raise ValueError('Unknown command')
            return {'ok': True}
        if path == '/api/catalog':
            lang = language(query.get('lang', ['en'])[0])

            def copy(value):
                if isinstance(value, dict):
                    return {k: copy(v) for k, v in value.items()}
                if isinstance(value, list):
                    return [copy(v) for v in value]
                return localize(value, lang) if isinstance(value, str) else value

            data = copy(dict(modes={k: dict(label=m.label, columns=m.columns, reason=m.reason) for k, m in ROUTERS.items()},
                             reliability={k: r.label for k, r in SCHEMES.items()}, maxRetries=MAX_RETRIES,
                             faults={k: rule.public() for k, rule in FAULTS.items()},
                             metrics={k: dict(label=m.label, unit=m.unit) for k, m in METRICS.items()},
                             examples={k: dict(name=d['name'], description=d['description'], guide=d['guide'])
                                       for k, d in self.catalog.items()}))
            data['evidence'] = evidence(lang)
            data['version'] = __version__
            return data
        if path == '/api/presets':
            return self.presets
        if path == '/api/examples':
            return self.examples
        def param(name, default=None):
            return query.get(name, [default])[0]

        key = param('key')
        if path != '/api/state':
            current = next((r for r in lab.runs if r.status in ('running', 'draining', 'starting')),
                           lab.runs[-1] if lab.runs else None)
            live = current.summary() if current and key in (None, current.key) else None
            result = dict(busy=busy, group=lab.runs[0].key if current else None,
                          batch=current.batch if current else None, progress=[r.status for r in lab.runs])
            if path == '/api/view' and busy and live and not param('at'):
                # Immutable handoff. The reader only needs to replay rows committed after this sequence.
                live['_snapshot'] = len(current.events), json.dumps(current.events.state)
            if path == '/api/history' and busy and live:
                live['size'] = current.events.measure()
            if history.path == ':memory:':
                return self.read(history, path, query, live, result)
            if self.renderer and busy and path == '/api/view':
                return await asyncio.get_running_loop().run_in_executor(
                    self.renderer, render_view, history.path, query, live, result)
            return await asyncio.to_thread(history.read, self.read, path, query, live, result)
        snapshots = []
        for r in lab.runs:
            offset = int(query.get(r.key, ['0'])[0])
            require(0 <= offset <= len(r.events), 'Invalid event offset')
            snapshots.append((r.summary(), r.scenario, len(r.events), offset))
        if history.path == ':memory:':
            return self.incremental(history, snapshots, busy)
        return await asyncio.to_thread(history.read, self.incremental, snapshots, busy)

    @staticmethod
    def incremental(history, snapshots, busy):
        batches = []
        for summary, scenario, count, offset in snapshots:
            rows = history.db.execute('SELECT data FROM events WHERE run=? AND i>? AND i<=? ORDER BY i LIMIT 2000',
                                      (summary['key'], offset, count))
            batches.append(dict(summary=summary, scenario=scenario, count=count,
                                events=[unpack(data) for data, in rows]))
        return dict(runs=batches, busy=busy)

    @staticmethod
    def read(history, path, query, live, result):
        def param(name, default=None):
            return query.get(name, [default])[0]

        key = param('key')
        if path == '/api/history':
            records = list(history.records(int(param('offset', 0))))
            for r in records:
                if live and r['key'] == live['key']:
                    r.update(live)
            return dict(records=records, storage=history.storage(), busy=result['busy'])
        if path == '/api/export':
            return history.chunk(key, int(param('part', 0)))
        if path == '/api/conditions':
            return conditions(history, key, int(param('from', 0)), int(param('to')) if param('to') else None)
        if path == '/api/compare':
            keys = query.get('key', [])
            if param('batch'):
                keys = [r['key'] for r in history.records(batch=param('batch')) if r['status'] == 'finished']
            require(not param('batch') or len(keys) >= len(MODES), 'Not enough finished runs to compare.')
            require(param('batch') or len(keys) == 2, 'Select two records to compare.')
            return compare(history, keys, int(param('anchor', 0)), param('flow'), param('full') == '1')
        require(path == '/api/view', 'Unknown resource')
        if not key and not live:
            return result
        limit = int(param('limit', 80))
        require(1 <= limit <= 100000, 'Check the query range.')
        window = (int(param('from')), int(param('to'))) if param('from') and param('to') else None
        return dict(result, view=history.view(key or live['key'], int(param('at')) if param('at') else None,
                                               int(param('packet', 0)), limit, live, window, param('flow')))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, data, mime='application/json'):
        self.send_response(code)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(data)

    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def handle_request(self):
        host = self.headers.get('Host')
        port = self.server.server_port
        if host not in (f'{LOCAL}:{port}', f'localhost:{port}'):
            self.send_error(403)
            return
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        lang = language(query.get('lang', ['en'])[0])
        try:
            body = None
            if self.command == 'POST':
                require(self.headers.get('Origin') == f'http://{host}' and
                        self.headers.get_content_type() == 'application/json', 'Expected same-origin JSON')
                size = int(self.headers.get('Content-Length', 0))
                maximum = 128 if url.path == '/api/import' else 5
                require(0 < size <= maximum * 1024**2, f'Select a file no larger than {maximum} MB.')
                body = json.loads(self.rfile.read(size))
                require(isinstance(body, dict), 'Expected object')
            elif not url.path.startswith('/api/'):
                file = STATIC / ('index.html' if url.path == '/' else url.path[1:])
                if file.parent != STATIC or not file.is_file():
                    self.send_error(404)
                    return
                # The Windows MIME registry may map .js to text/plain or omit .svg.
                types = {'.js': 'text/javascript', '.svg': 'image/svg+xml', '.css': 'text/css'}
                self.reply(200, file.read_bytes(), types.get(file.suffix) or mimetypes.guess_type(file)[0])
                return
            req = self.server.api.request(url.path, query, body)
            result = asyncio.run_coroutine_threadsafe(req, self.server.loop).result(timeout=120)
            self.reply(200, result if isinstance(result, bytes) else json.dumps(result, separators=(',', ':')).encode())
        except sqlite3.Error:
            self.reply(500, json.dumps({'error': localize('Check the records database.', lang)}).encode())
        except (ValueError, RecursionError) as exc:
            self.reply(400, json.dumps({'error': localize(str(exc), lang)}).encode())
        except (TimeoutError, ConnectionError):
            self.close_connection = True

    do_GET = do_POST = handle_request


def checkpointer(path, done):
    # Keep WAL fsyncs out of the controller thread. PASSIVE never waits for readers.
    with closing(sqlite3.connect(path)) as db:
        while not done.wait(.5):
            db.execute('PRAGMA wal_checkpoint(PASSIVE)').fetchone()


async def serve(port, path=DEFAULT_DB, *, ready=None):
    with (ThreadingHTTPServer((LOCAL, port), Handler) as server,
          ProcessPoolExecutor(1, mp_context=multiprocessing.get_context('spawn')) as renderer):
        server.api = API(path)
        server.api.desktop = ready is not None
        server.api.renderer = renderer
        server.api.lab.history.db.execute('PRAGMA wal_autocheckpoint=0')
        done = threading.Event()
        maintenance = threading.Thread(target=checkpointer, args=(path, done))
        maintenance.start()
        server.loop = asyncio.get_running_loop()
        stop = asyncio.Event()
        server.daemon_threads = False
        thread = threading.Thread(target=server.serve_forever, args=(.1,))
        thread.start()
        try:
            url = f'http://{LOCAL}:{server.server_port}'
            if ready is None:
                on_interrupt(stop.set)
                print(url, flush=True)
            else:
                ready.set_result((url, lambda: server.loop.call_soon_threadsafe(stop.set)))
            await stop.wait()
        finally:
            server.shutdown()
            thread.join()
            # Drain in-progress commands while the asyncio loop can still service them.
            await asyncio.to_thread(server.server_close)
            done.set()
            maintenance.join()
            await server.api.lab.close()
            server.api.lab.history.db.close()


if __name__ == '__main__':
    lang = language()
    parser = cli_parser(lang, description=localize(__doc__, lang),
                        epilog=localize('Use NSL_LANG=ko for Korean output.', lang))
    parser.add_argument('--web-port', type=int, default=8080)
    parser.add_argument('--database', type=Path, default=DEFAULT_DB)
    args = parser.parse_args()
    asyncio.run(serve(args.web_port, args.database))
