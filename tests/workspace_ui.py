"""Run with python3 tests/guard.py python3 tests/workspace_ui.py (Playwright Chromium)."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

from playwright.sync_api import sync_playwright, expect


SIZES = [(1280, 720), (1024, 600), (1920, 1080)]
AUDIT = Path(__file__).with_name('overflow.js').read_text(encoding='utf-8')


def pseudo(text, code):
    # Preserve positional placeholders, punctuation and numbers in both variants.
    def replace(match):
        word = match[0]
        if code == 'qps-long':
            return word + 'x' * round(len(word) * .48)
        return '字' * max(1, round(len(word) / 4))
    return re.sub(r'[A-Za-z]+', replace, text)


def prepare_locales(root):
    # Only the isolated server sees these files. Exercise the real engine and UI together.
    for folder in ('web_ui', 'nw_sim', 'scenarios'):
        shutil.copytree(folder, root / folder, ignore=shutil.ignore_patterns('__pycache__'))
    shutil.copy('desktop.py', root)
    static = root / 'web_ui/static'
    registry = static / 'languages.json'
    codes = json.loads(registry.read_bytes())
    for code in ('qps-long', 'qps-cjk'):
        codes[code] = dict(name=code, locale='en-US')
        data = json.loads((static / 'en.json').read_bytes())
        for section in ('ui', 'engine'):
            data[section] = {key: pseudo(value, code) for key, value in data[section].items()}
        (static / f'{code}.json').write_text(json.dumps(data), encoding='utf-8')
    registry.write_text(json.dumps(codes), encoding='utf-8')
    return codes


def exercise(page, url, language, data, failures, output=None):
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(5000)
    locate = page.locator

    def click(selector, **options):
        if re.fullmatch('#[a-zA-Z]+', selector) and locate(selector + '.folded').count():
            page.click('#more')
            selector = f'#overflow [data-command="{selector[1:]}"]'
        page.click(selector, **options)

    checks = 0
    before = len(failures)

    def text(en, ko):
        if language in ('en', 'ko'):
            return ko if language == 'ko' else en
        if en in ('Pause', 'Terminate', 'Partition', 'Dual paths'):
            return data['engine'][en]
        ui = data['ui']
        if en == 'Nodes 30':
            return ui['nodes_30_links_60'].format(30, 49)
        if en in ('Arrived', 'Read-only'):
            template = ui['arrived_ms' if en == 'Arrived' else 'read_only']
            return re.compile('.*'.join(map(re.escape, template.split('{0}'))))
        key = {'Delay': 'delay_1_1_000_ms', 'Check the experiment file': 'check_the_experiment_file'}.get(en)
        return ui[key or re.sub('[^a-z]+', '_', en.lower()).strip('_')]

    def capture(name):
        nonlocal checks
        assert not errors, errors
        for width, height in SIZES + [(400, 844), (1360, 880)]:
            page.set_viewport_size(dict(width=width, height=height))
            page.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))))')
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (name, width)
            if (width, height) in SIZES:
                checks += 1
                for issue in page.evaluate(AUDIT):
                    failure = f'{language} {width}x{height} {name}: {issue}'
                    failures.append(failure)
                    print(failure, flush=True)
            if language == 'en':
                body = locate('body').inner_text().replace('한국어', '')
                assert not re.search('[가-힣]', body), (name, width, re.findall(r'\S*[가-힣]\S*', body))
                clipped = page.evaluate('''() => Array.from(document.querySelectorAll('button:not(.pick)'), b =>
                    !b.closest('details:not([open])') && b.clientWidth && b.scrollWidth > b.clientWidth + 2 ? b.textContent : null).filter(Boolean)''')
                assert not clipped, (name, width, clipped)
            if output and (width, height) in SIZES:
                folder = output / str(width)
                folder.mkdir(parents=True, exist_ok=True)
                page.mouse.move(0, 0)
                page.evaluate('window.scrollTo(0, 0)')
                page.screenshot(path=folder / f'{name}.png')

    def switch(lang):
        click('#preferences')
        locate('#language').select_option(lang)
        expect(locate('html')).to_have_attribute('lang', lang)
        expect(locate('#language')).to_be_enabled()
        click('#options button')

    page.goto(url)
    expect(locate('#run')).to_be_enabled()
    expect(locate('html')).to_have_attribute('lang', 'en')
    expect(locate('#run')).to_have_text('Run')
    if language != 'en':
        switch(language)
        page.reload()
    expect(locate('html')).to_have_attribute('lang', language)
    expect(locate('#run')).to_be_enabled()
    expect(locate('#run')).to_have_text(text('Run', '실행'))
    capture('first-screen')
    click('#preferences')
    capture('preferences')
    locate('#uiScale').select_option('125')
    page.reload()
    expect(locate('#run')).to_be_enabled()
    click('#preferences')
    expect(locate('#uiScale')).to_have_value('125')
    for width, height in [(1024, 600), (1280, 720), (1920, 1080)]:
        page.set_viewport_size(dict(width=width, height=height))
        for scale in ['125', '110', '100', '90', '80', 'auto']:
            locate('#uiScale').select_option(scale)
            expected = min(width / 1280, height / 720, 1 if scale == 'auto' else int(scale) / 100)
            page.wait_for_function('s => Math.abs(Number(document.body.style.zoom) - s) < .001', arg=expected)
            assert page.evaluate('document.body.getBoundingClientRect().bottom <= innerHeight + 1')
    click('#options button')
    page.set_viewport_size(dict(width=1360, height=880))
    click('#records')
    expect(locate('#recordsList')).to_contain_text(text('No run records yet.', '아직 실행 기록이 없습니다.'))
    capture('empty')
    click('#closeReview')
    click('#new')
    expect(locate('#run')).to_be_disabled()
    capture('blank')
    click('#graph', position=dict(x=240, y=170))
    click('#add')
    click('#graph', position=dict(x=690, y=300))
    click('#connect')
    click('[data-id=N1]')
    click('[data-id=N2]')
    locate('#capacity').fill('12')
    locate('#capacity').press('Tab')
    capture('editing')
    locate('#delay').fill('0')
    expect(locate('#validation')).to_contain_text(text('Delay', '지연'))
    locate('#delay').fill('30')
    locate('#delay').press('Tab')
    click('#faultPanel')
    for kind in ['cut', 'loss', 'congestion', 'jitter', 'duplicate', 'reorder', 'oneway', 'latency']:
        locate('#type').select_option(kind)
        expect(locate('#inject')).to_be_enabled()
    locate('#type').select_option('latency')
    capture('fault-sheet')
    click('#configure')
    click('#addFlow')
    expect(locate('#pair')).to_contain_text('F2')
    click('#removeFlow')
    click('#partition')
    click('[data-id=N1]')
    expect(locate('#group input').first).to_be_checked()
    click('#inject')
    expect(locate('#plans')).to_contain_text(text('Partition', '망 분할'))
    # Keep an edited multi-flow experiment and its schedule distinct from a run trace.
    click('#configure')
    click('#addFlow')
    with page.expect_download() as saved:
        click('#save')
    file = saved.value
    assert file.suggested_filename.endswith('.network.json')
    scenario = json.loads(file.path().read_bytes())
    assert len(scenario['flows']) == 2 and scenario['faults'][0]['type'] == 'partition'
    click('#new')
    with page.expect_file_chooser() as opening:
        click('#open')
    opening.value.set_files(dict(name=file.suggested_filename, mimeType='application/json', buffer=file.path().read_bytes()))
    expect(locate('#plans')).to_contain_text(text('Partition', '망 분할'))
    expect(locate('#flow option[value=F2]')).to_have_count(1)
    locate('#networkFile').set_input_files(dict(name='bad.json', mimeType='application/json', buffer=b'{}'))
    expect(locate('#notice')).to_contain_text(text('Check the experiment file', '실험 파일'))
    with page.expect_download() as reopened:
        click('#save')
    assert json.loads(reopened.value.path().read_bytes()) == scenario
    click('#example')
    expect(locate('[data-example=dual]')).to_contain_text(text('Dual paths', '원본 이중 경로'))
    capture('examples')
    click('[data-example=dual]')
    guide = next(k for k in data['engine'] if 'Agent switches to R1B' in k)
    expect(locate('#nextStep')).to_contain_text('R1B' if language in ('en', 'ko') else data['engine'][guide])
    capture('example-start')
    click('#configure')
    capture('settings')
    click('#closeSettings')
    click('[aria-controls=plan]')
    capture('schedule')
    # Replace the preset schedule with a fault injected directly on the map.
    while locate('[data-remove]').count():
        locate('[data-remove]').first.click()
    click('#run')
    expect(locate('#send')).to_be_enabled()
    page.wait_for_function('document.querySelectorAll("#graph line.emphasis").length===4')
    capture('running')
    click('[data-id=R1]')
    click('#faultPanel')
    capture('inject')
    click('#inject')
    expect(locate('.stopped [data-id=R1]')).to_be_visible()
    click('[data-id=Agent]')
    expect(locate('#brief')).to_contain_text('R1B')
    capture('detour')
    click('#send')
    expect(locate('#packet')).to_contain_text(text('Arrived', '도착'))
    capture('run')
    click('#packet button')
    expect(locate('#steps button')).to_have_count(5)
    capture('hop0')
    click('#nextHop')
    expect(locate('#steps [aria-current=true] b')).to_have_text('Agent')
    capture('hop1')
    click('#nextHop')
    expect(locate('#graph [aria-pressed=true] small')).to_have_text('R1B')
    expect(locate('#steps [aria-current=true] b')).to_have_text('R1B')
    expect(locate('#send')).not_to_be_visible()
    expect(locate('#inject')).not_to_be_visible()
    capture('trace')
    click('#nextHop')
    expect(locate('#steps [aria-current=true] b')).to_have_text('R2B')
    capture('hop3')
    click('#nextHop')
    expect(locate('#steps [aria-current=true] b')).to_have_text('Monitor')
    capture('hop4')
    click('#untrace')
    expect(locate('#send')).to_be_enabled()
    click('.fault button:visible')
    expect(locate('.stopped')).to_have_count(0)
    click('[aria-controls=summaryLine]')
    capture('recent')
    click('#logs')
    expect(locate('#eventList .event').first).to_be_visible()
    capture('timeline')
    click('[aria-controls=flows]')
    click('[data-id=Agent]')
    click('#expand')
    expect(locate('#observation')).to_contain_text('127.0.0.1:')
    capture('inspector')
    click('#draft')
    expect(locate('#run')).to_have_text(text('Stop and restart', '중지 후 새로 실행'))
    click('#draft')
    expect(locate('#send')).to_be_enabled()
    click('#run')
    expect(locate('#run')).to_have_text(text('Run', '실행'))
    expect(locate('#run')).to_be_enabled()
    click('#copy')
    expect(locate('#plans')).to_contain_text(text('Pause', '일시 정지'))
    click('#configure')
    locate('#mode').select_option('dv')
    click('#run')
    expect(locate('#send')).to_be_enabled()
    expect(locate('#packet')).to_contain_text(text('Arrived', '도착'), timeout=9000)
    expect(locate('.stopped')).to_have_count(0)
    click('#run')
    expect(locate('#run')).to_have_text(text('Run', '실행'))
    expect(locate('#run')).to_be_enabled()
    click('#records')
    boxes = locate('.record input')
    boxes.nth(1).check()
    boxes.first.check()
    capture('records')
    click('#manage summary')
    capture('manage')
    click('#manage summary')
    click('#compare')
    expect(locate('#matched')).to_have_attribute('aria-busy', 'false')
    compare_at = locate('#aligned').input_value()
    other = 'ko' if language == 'en' else 'en'
    switch(other)
    expect(locate('#reviewTitle')).to_have_text('실행 비교' if other == 'ko' else 'Compare runs')
    expect(locate('#aligned')).to_have_value(compare_at)
    switch(language)
    expect(locate('#matched')).to_have_attribute('aria-busy', 'false')
    capture('compare')
    click('.allMetrics summary')
    capture('metrics')
    click('.allMetrics summary')
    click('#change')
    expect(locate('#matched')).to_have_attribute('aria-busy', 'false')
    times = locate('.maps [data-at]').evaluate_all('buttons => buttons.map(b => Number(b.dataset.at))')
    assert len(times) == 2
    locate('.maps [data-open]').first.click()
    expect(locate('#status')).to_contain_text(text('Read-only', '읽기 전용'))
    assert int(locate('#moment').input_value()) == times[0]
    switch(other)
    expect(locate('#status')).to_contain_text('읽기 전용' if other == 'ko' else 'Read-only')
    assert int(locate('#moment').input_value()) == times[0]
    switch(language)
    expect(locate('#status')).to_contain_text(text('Read-only', '읽기 전용'))
    click('[data-id=Agent]')
    expect(locate('#faultPanel')).not_to_be_visible()
    capture('replay')
    click('#return')
    capture('back')
    if not locate('#modes').is_visible():
        click('#configure')
    click('#modes')
    capture('trials')
    click('#startTrials')
    expect(locate('#comparison:visible .maps .graph')).to_have_count(3, timeout=35000)
    expect(locate('#matched')).to_have_attribute('aria-busy', 'false')
    capture('three-mode')
    click('.allMetrics summary')
    capture('three-metrics')
    click('#closeReview')
    net = json.loads(Path('scenarios/triangle.json').read_text())
    net.update(nodes=[dict(id=f'N{i}', x=80+i%6*157, y=40+i//6*72) for i in range(30)],
               links=[dict(a=f'N{i}', b=f'N{i+j}', ms=10) for i in range(30)
                      for j in [1, 6] if i+j < 30 and (j == 6 or i%6 < 5)], source='N0', sink='N29')
    locate('#networkFile').set_input_files(dict(name='grid.json', mimeType='application/json', buffer=json.dumps(net).encode()))
    expect(locate('#counts')).to_contain_text(text('Nodes 30', '노드 30'))
    capture('30-node')
    click('[data-id=N15]')
    click('#near')
    expect(locate('#graph .node:visible')).to_have_count(5)
    capture('near')
    click('#mapFit')
    expect(locate('#graph .node:visible')).to_have_count(30)
    page.set_viewport_size(dict(width=400, height=844))
    click('#new')
    expect(locate('#run')).to_be_disabled()
    click('#example')
    click('[data-example=triangle]')
    click('.pick[data-id=A]')
    click('#faultPanel')
    locate('#type').select_option('down')
    click('#inject')
    expect(locate('#plans')).to_contain_text(text('Terminate', '강제 종료'))
    click('#new')
    click('#example')
    click('[data-example=triangle]')
    click('#run')
    expect(locate('#send')).to_be_enabled()
    click('#partition')
    click('[data-id=S]')
    click('#inject')
    expect(locate('#incidents')).to_contain_text(text('Partition', '망 분할'))
    click('#incidents button')
    expect(locate('#incidents')).to_be_empty()
    click('#draft')
    click('[data-id=A]')
    locate('#name').fill('Relay')
    locate('#name').press('Enter')
    click('#run')
    expect(locate('#send')).to_be_enabled()
    expect(locate('[data-id=Relay]')).to_be_visible()
    click('#run')
    expect(locate('#run')).to_have_text(text('Run', '실행'))
    click('#example')
    click('[data-example=bottleneck]')
    capture('bottleneck')
    click('#run')
    expect(locate('#send')).to_be_enabled()
    page.wait_for_function('document.querySelectorAll("#graph line.emphasis").length >= 3')
    locate('#find').select_option('A:B')
    expect(locate('#send')).to_have_text(text('Stop repeating', '반복 중단'))
    expect(locate('#packet')).to_contain_text(text('Arrived', '도착'), timeout=9000)
    capture('load')
    click('[data-id=A]')
    click('#configure')
    capture('flow')
    click('#run')
    expect(locate('#run')).to_have_text(text('Run', '실행'))
    click('#example')
    click('[data-example=triangle]')
    click('#run')
    expect(locate('#send')).to_be_enabled()
    locate('#find').select_option('A:S')
    for kind in ['cut', 'loss', 'congestion', 'down']:
        target = 'A' if kind == 'down' else 'A:S'
        if kind == 'down':
            click('[data-id=A]')
        click('#faultPanel')
        locate('#type').select_option(kind)
        if kind == 'congestion':
            locate('#value').fill('100')
        click('#inject')
        expect(locate('#active')).to_contain_text(text('Applied', '적용됨'))
        capture(kind)
        clear = locate(f'.item:has(> .pick[data-id="{target}"]) .fault button:visible')
        clear.click()
        expect(clear).to_have_count(0)
    click('#run')
    expect(locate('#run')).to_have_text(text('Run', '실행'))
    assert not errors, errors
    print(f'Workspace UI ({language}): {checks} checks, {len(failures)-before} issues', flush=True)


if __name__ == '__main__':
    output = Path(sys.argv[1]) if len(sys.argv) > 1 else None
    failures = []
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as playwright:
        root = Path(tmp)
        codes = prepare_locales(root)
        browser = playwright.chromium.launch(headless=True, args=['--disable-gpu', '--disable-dev-shm-usage'])
        try:
            for lang in codes:
                # Windows terminate() bypasses the renderer shutdown. Use the desktop's
                # input pipe there so all children exit before removing the workspace.
                if os.name == 'nt':
                    command = ['desktop.py', '--headless']
                else:
                    command = ['-m', 'web_ui.server', '--web-port', '0', '--database', str(root / f'{lang}.sqlite3')]
                server = subprocess.Popen([sys.executable, *command], cwd=root, stdin=subprocess.PIPE,
                                          env=dict(os.environ, LOCALAPPDATA=str(root / lang)),
                                          stdout=subprocess.PIPE, text=True)
                page = browser.new_page(viewport=dict(width=1360, height=880), locale='ko-KR')
                try:
                    data = json.loads((root / f'web_ui/static/{lang}.json').read_bytes())
                    exercise(page, server.stdout.readline().strip(), lang, data, failures, output / lang if output else None)
                except Exception:
                    print(page.locator('body').inner_text()[:900])
                    raise
                finally:
                    page.close()
                    if os.name != 'nt':
                        server.terminate()
                    server.communicate(timeout=15)
                    assert server.returncode == 0, server.returncode
        finally:
            browser.close()
    assert not failures, '\n'.join(failures)
