"""Same-origin control API on localhost. Only the asyncio thread touches Lab."""
import argparse
import asyncio
import json
import mimetypes
import signal
import sqlite3
import multiprocessing
from concurrent.futures import ProcessPoolExecutor
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from contextlib import closing
from urllib.parse import parse_qs, urlsplit

from nw_sim.compare import compare, conditions
from nw_sim.history import DEFAULT_DB, History, unpack
from nw_sim.lab import LOCAL, Lab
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
        if body is not None:
            require(isinstance(body, dict), 'Expected object')
            if path == '/api/network':
                return validate(body)
            if path == '/api/import':
                require(not busy, '실행을 마친 뒤 기록을 가져오세요.')
                keys = history.import_trace(body.get('trace'))
                if keys:
                    history.prune()
                return dict(keys=keys)
            if path in ('/api/delete', '/api/retention'):
                if path == '/api/delete':
                    history.delete(body.get('keys'), defer=busy)
                else:
                    require(not busy, '실행을 마친 뒤 보존 기준을 변경하세요.')
                    history.retention(body.get('days'), body.get('mib'))
                if not busy and any(not history.db.execute('SELECT 1 FROM runs WHERE key=?', (r.key,)).fetchone() for r in lab.runs):
                    lab.runs = []
                return dict(ok=True)
            if path in ('/api/start', '/api/relaunch'):
                if path == '/api/relaunch':
                    require(lab.runs and body.get('key') == lab.runs[0].key and not lab.comparing,
                            '실행이 바뀌었습니다.')
                    validate(body.get('scenario'))
                    require(body.get('mode') in MODES, '라우팅 방식을 선택하세요.')
                    await lab.close()
                lab.start(body.get('scenario'), body.get('mode'), body.get('repetitions', 1))
                return dict(ok=True, key=lab.runs[0].key, batch=lab.runs[0].batch)
            require(lab.runs and body.get('key') == lab.runs[0].key, '실행이 바뀌었습니다.')
            if path == '/api/stop':
                await lab.close()
                return {'ok': True}
            run = lab.runs[0]
            require(not lab.comparing and run.status == 'running' and not run.stop.is_set(),
                    '실행 중인 망이 없습니다.')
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
            return dict(modes={k: dict(label=m.label, columns=m.columns, reason=m.reason) for k, m in ROUTERS.items()},
                        reliability={k: r.label for k, r in SCHEMES.items()}, maxRetries=MAX_RETRIES,
                        faults={k: rule.public() for k, rule in FAULTS.items()},
                        metrics={k: dict(label=m.label, unit=m.unit) for k, m in METRICS.items()},
                        examples={k: dict(name=d['name'], description=d['description']) for k, d in self.catalog.items()})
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
            require(not param('batch') or len(keys) >= len(MODES), '비교를 마친 기록이 부족합니다.')
            require(param('batch') or len(keys) == 2, '비교할 기록 두 개를 선택하세요.')
            return compare(history, keys, int(param('anchor', 0)), param('flow'), param('full') == '1')
        require(path == '/api/view', 'Unknown resource')
        if not key and not live:
            return result
        limit = int(param('limit', 80))
        require(1 <= limit <= 100000, '조회 범위를 확인하세요.')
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
        try:
            body = None
            if self.command == 'POST':
                require(self.headers.get('Origin') == f'http://{host}' and
                        self.headers.get_content_type() == 'application/json', 'Expected same-origin JSON')
                size = int(self.headers.get('Content-Length', 0))
                maximum = 128 if url.path == '/api/import' else 5
                require(0 < size <= maximum * 1024**2, f'파일은 {maximum} MB 이하로 선택하세요.')
                body = json.loads(self.rfile.read(size))
                require(isinstance(body, dict), 'Expected object')
            elif not url.path.startswith('/api/'):
                file = STATIC / ('index.html' if url.path == '/' else url.path[1:])
                if file.parent != STATIC or not file.is_file():
                    self.send_error(404)
                    return
                self.reply(200, file.read_bytes(), mimetypes.guess_type(file)[0])
                return
            req = self.server.api.request(url.path, parse_qs(url.query), body)
            result = asyncio.run_coroutine_threadsafe(req, self.server.loop).result(timeout=120)
            self.reply(200, result if isinstance(result, bytes) else json.dumps(result, separators=(',', ':')).encode())
        except sqlite3.Error:
            self.reply(500, json.dumps({'error': '기록 저장소를 확인하세요.'}).encode())
        except (ValueError, RecursionError) as exc:
            self.reply(400, json.dumps({'error': str(exc)}).encode())
        except (TimeoutError, ConnectionError):
            self.close_connection = True

    do_GET = do_POST = handle_request


def checkpointer(path, done):
    # Keep WAL fsyncs out of the controller thread. PASSIVE never waits for readers.
    with closing(sqlite3.connect(path)) as db:
        while not done.wait(.5):
            db.execute('PRAGMA wal_checkpoint(PASSIVE)').fetchone()


async def serve(port, path=DEFAULT_DB):
    with (ThreadingHTTPServer((LOCAL, port), Handler) as server,
          ProcessPoolExecutor(1, mp_context=multiprocessing.get_context('spawn')) as renderer):
        server.api = API(path)
        server.api.renderer = renderer
        server.api.lab.history.db.execute('PRAGMA wal_autocheckpoint=0')
        done = threading.Event()
        maintenance = threading.Thread(target=checkpointer, args=(path, done))
        maintenance.start()
        server.loop = asyncio.get_running_loop()
        stop = asyncio.Event()
        for sig in (signal.SIGINT, signal.SIGTERM):
            server.loop.add_signal_handler(sig, stop.set)
        thread = threading.Thread(target=server.serve_forever, args=(.1,))
        thread.start()
        print(f'http://{LOCAL}:{server.server_port}', flush=True)
        try:
            await stop.wait()
        finally:
            server.shutdown()
            thread.join()
            done.set()
            maintenance.join()
            await server.api.lab.close()
            server.api.lab.history.db.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--web-port', type=int, default=8080)
    parser.add_argument('--database', type=Path, default=DEFAULT_DB)
    args = parser.parse_args()
    asyncio.run(serve(args.web_port, args.database))
