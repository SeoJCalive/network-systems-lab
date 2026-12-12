"""Same-origin control API on localhost. Only the asyncio thread touches Lab."""
import argparse
import asyncio
import json
import mimetypes
import signal
import sqlite3
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from nw_sim.compare import compare, conditions
from nw_sim.history import DEFAULT_DB
from nw_sim.lab import LOCAL, Lab
from nw_sim.scenario import PRESETS, load, require, validate

STATIC = Path(__file__).parent / 'static'


class API:
    def __init__(self, path=DEFAULT_DB):
        self.lab = Lab(path)
        self.presets = {name: load(PRESETS / f'{name}.json')
                        for name in ('triangle', 'dual', 'line', 'ring', 'mesh')}
        self.examples = {
            'triangle': validate(self.presets['triangle'] | dict(faults=[
                dict(type='congestion', target='A:T', value=160, at=1500, duration=2500)])),
            'line': validate(self.presets['line'] | dict(duration=None, faults=[
                dict(type='loss', target='Monitor:R2', ackOnly=True, value=100, at=1000, duration=2400)])),
            'dual': validate(self.presets['dual'] | dict(duration=None, routing='fixed', faults=[
                dict(type='pause', target='R1', at=2000, duration=2500),
                dict(type='cut', target='R1:R2', at=6000, duration=2000)])),
        }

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
                return dict(keys=history.import_trace(body.get('trace')))
            if path in ('/api/start', '/api/relaunch'):
                if path == '/api/relaunch':
                    require(lab.runs and body.get('key') == lab.runs[0].key and not lab.comparing,
                            '실행이 바뀌었습니다.')
                    validate(body.get('scenario'))
                    require(body.get('mode') in ('fixed', 'dv', 'ls'), '라우팅 방식을 선택하세요.')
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
                run.send_packets(body.get('count', 1), body.get('interval'))
            elif path == '/api/repeat-stop':
                run.repeat = None
                run.log('', 'repeatStop')
            elif path == '/api/fault':
                run.inject(body.get('fault'))
            elif path == '/api/clear':
                run.clear(body.get('target'))
            else:
                raise ValueError('Unknown command')
            return {'ok': True}
        if path == '/api/presets':
            return self.presets
        if path == '/api/examples':
            return self.examples
        def param(name, default=None):
            return query.get(name, [default])[0]

        key = param('key')
        if path == '/api/history':
            return dict(records=list(history.records(int(param('offset', 0)))))
        if path == '/api/export':
            return history.export([key])
        if path == '/api/conditions':
            return conditions(history, key)
        if path == '/api/compare':
            keys = query.get('key', [])
            if param('batch'):
                keys = [r['key'] for r in history.records(batch=param('batch')) if r['status'] == 'finished']
            require(not param('batch') or len(keys) >= 3, '비교를 마친 기록이 부족합니다.')
            require(param('batch') or len(keys) == 2, '비교할 기록 두 개를 선택하세요.')
            return compare(history, keys, int(param('anchor', 0)))
        if path == '/api/view':
            current = next((r for r in lab.runs if r.status in ('running', 'draining', 'starting')),
                           lab.runs[-1] if lab.runs else None)
            live = current if current and key in (None, current.key) else None
            result = dict(busy=busy, group=lab.runs[0].key if current else None,
                          batch=current.batch if current else None,
                          progress=[r.status for r in lab.runs])
            if not key and not current:
                return result
            limit = int(param('limit', 80))
            require(1 <= limit <= 100000, '조회 범위를 확인하세요.')
            return dict(result, view=history.view(key or current.key, int(param('at')) if param('at') else None,
                                               int(param('packet', 0)), limit, live))
        require(path == '/api/state', 'Unknown resource')
        batches = []
        for r in lab.runs:
            offset = int(query.get(r.key, ['0'])[0])
            require(0 <= offset <= len(r.events), 'Invalid event offset')
            batches.append(dict(summary=r.summary(), scenario=r.scenario, count=len(r.events),
                                events=r.events[offset:offset + 2000]))
        return {'runs': batches, 'busy': bool(lab.task and not lab.task.done())}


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
            self.reply(200, json.dumps(result).encode())
        except sqlite3.Error:
            self.reply(500, json.dumps({'error': '기록 저장소를 확인하세요.'}).encode())
        except (ValueError, RecursionError) as exc:
            self.reply(400, json.dumps({'error': str(exc)}).encode())
        except (TimeoutError, ConnectionError):
            self.close_connection = True

    do_GET = do_POST = handle_request


async def serve(port, path=DEFAULT_DB):
    with ThreadingHTTPServer((LOCAL, port), Handler) as server:
        server.api = API(path)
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
            await server.api.lab.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--web-port', type=int, default=8080)
    parser.add_argument('--database', type=Path, default=DEFAULT_DB)
    args = parser.parse_args()
    asyncio.run(serve(args.web_port, args.database))
