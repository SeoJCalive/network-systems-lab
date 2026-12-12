"""Same-origin control API on localhost. Only the asyncio thread touches Lab."""
import argparse
import asyncio
import json
import mimetypes
import signal
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from nw_sim.lab import LOCAL, Lab
from nw_sim.scenario import PRESETS, load, require

STATIC = Path(__file__).parent / 'static'


class API:
    def __init__(self):
        self.lab = Lab()
        self.presets = {name: load(PRESETS / f'{name}.json')
                        for name in ('triangle', 'dual', 'line', 'ring', 'mesh')}

    async def request(self, path, query, body):
        lab = self.lab
        if body is not None:
            require(isinstance(body, dict), 'Expected object')
            if path == '/api/start':
                lab.start(body.get('scenario'), body.get('mode'))
                return {'ok': True, 'key': lab.runs[0].key}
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
            elif path == '/api/fault':
                run.inject(body.get('fault'))
            elif path == '/api/clear':
                run.clear(body.get('target'))
            else:
                raise ValueError('Unknown command')
            return {'ok': True}
        if path == '/api/presets':
            return self.presets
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
                require(0 < size <= 262144, 'Invalid request size')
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
            result = asyncio.run_coroutine_threadsafe(req, self.server.loop).result(timeout=10)
            self.reply(200, json.dumps(result).encode())
        except (ValueError, RecursionError) as exc:
            self.reply(400, json.dumps({'error': str(exc)}).encode())
        except (TimeoutError, ConnectionError):
            self.close_connection = True

    do_GET = do_POST = handle_request


async def serve(port):
    with ThreadingHTTPServer((LOCAL, port), Handler) as server:
        server.api = API()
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
    asyncio.run(serve(parser.parse_args().web_port))
