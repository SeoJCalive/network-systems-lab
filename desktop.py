"""Run the normal web workspace until its only window closes."""
import multiprocessing
import sys


def window(url):
    import webview

    if sys.platform == 'win32':
        from webview.platforms import winforms
        if winforms.renderer != 'edgechromium':
            raise RuntimeError('Install the Microsoft Edge WebView2 Runtime and .NET Framework 4.6.2 or later.')
    webview.settings['ALLOW_DOWNLOADS'] = True
    webview.create_window('Network Systems Lab', url, width=1360, height=900, min_size=(720, 520))
    webview.start()


def launch():
    import asyncio
    from concurrent.futures import Future, ThreadPoolExecutor, FIRST_COMPLETED, wait
    from web_ui.server import serve

    # The GUI must own the main thread. Surface startup errors instead of waiting for a URL forever.
    ready = Future()
    with ThreadPoolExecutor(1) as executor:
        server = executor.submit(asyncio.run, serve(0, ready=ready))
        wait((server, ready), return_when=FIRST_COMPLETED)
        if server.done():
            return server.result()
        url, stop = ready.result()
        try:
            if sys.argv[1:] == ['--headless']:
                # Packaging smoke test: closing the input pipe stands in for closing the window.
                if sys.platform == 'win32':
                    # Don't pass a pipe with a pending read to the spawned renderer.
                    import os
                    with os.fdopen(os.dup(0)) as lifetime, open(os.devnull) as empty:
                        os.dup2(empty.fileno(), 0)
                        print(url, flush=True)
                        lifetime.readline()
                else:
                    print(url, flush=True)
                    sys.stdin.readline()
            else:
                window(url)
        finally:
            stop()
            server.result()


if __name__ == '__main__':
    multiprocessing.freeze_support()
    if sys.argv[1:2] == ['--worker']:
        import asyncio
        from nw_sim.worker import main
        asyncio.run(main(*sys.argv[2:]))
    else:
        launch()
