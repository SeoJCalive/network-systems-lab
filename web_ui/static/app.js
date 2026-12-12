import { states, kinds, faultText, pathText, targetText, seconds } from './copy.js';
import { edge, observe, atTime, packetTrace, activeFaults, affects } from './trace.js';
import { nodeDetails, linkDetails } from './inspector.js';
import { timeline, eventList } from './timeline.js';
import { topology } from './map.js';

const $ = (id) => document.getElementById(id);
const graph = $('graph');
const undo = [];
let presets, s, mode, map, frame, selected, tool, first, drag;
const validName = /^[a-zA-Z가-힣][a-zA-Z가-힣0-9_-]{0,9}$/;
let busy = false, pending, timer, request = 0;
let past, packetId, eventLimit = 80;
const partition = ':partition:';
const locked = () => busy || !!pending || !!past;
const live = () => !past && busy && frame?.summary.status === 'running';
const linkId = (l) => edge(l.a, l.b);
const node = (id) => s.nodes.find((n) => n.id === id);
const link = (id) => s.links.find((l) => linkId(l) === id);
function tab(history) {
  document.querySelector('main').classList.toggle('history-tab', history);
  $('detailsTab').setAttribute('aria-pressed', !history);
  $('historyTab').setAttribute('aria-pressed', history);
}
$('detailsTab').onclick = () => tab(false);
$('historyTab').onclick = () => tab(true);
$('partition').onclick = () => select(partition);
$('return').onclick = () => {
  past = null;
  $('eventList').scrollTop = 0;
  if (frame.summary.repeat) {
    $('delivery').value = 'repeat';
    $('interval').value = frame.summary.repeat;
  }
  if (!busy && selected === partition) select();
  else render();
};
function scrub(t) {
  if (pending || !frame) return;
  const horizon = past?.horizon ?? frame.summary.elapsed;
  past = atTime(frame, Math.min(horizon, t));
  past.horizon = horizon;
  $('eventList').scrollTop = 0;
  tool = first = null;
  render();
}
$('scrub').oninput = (e) => scrub(+e.target.value);
$('untrace').onclick = () => { packetId = null; render(); };
document.querySelector('main').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  if (button.dataset.packet) {
    packetId = +button.dataset.packet;
    tab(true);
    render();
  } else if (button.dataset.time) scrub(+button.dataset.time);
  else if (button.id === 'older') { eventLimit += 80; render(); }
});

function notice(message = '') {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function saveLayout() {
  if (undo.length === 50) undo.shift();
  undo.push({ scenario: structuredClone(s), mode });
}

function remember() {
  saveLayout();
  packetId = frame = null;
  notice();
}

function load(scenario, routing = 'dv') {
  s = structuredClone(scenario);
  $('mode').value = mode = routing;
  $('timeout').value = s.timeout;
  $('interval').value = s.interval;
  $('delivery').value = 'single';
  rebuild();
}

function rebuild(id) {
  map = topology(graph, s, (target) => command('clear', { target }));
  for (const key of ['source', 'sink']) {
    $(key).replaceChildren(...s.nodes.map((n) => new Option(n.id, n.id)));
    $(key).value = s[key];
  }
  select(id);
}

function select(id) {
  tab(false);
  selected = id;
  document.querySelector('aside').scrollTop = 0;
  first = tool = null;
  $('settings').hidden = !!id;
  $('detail').hidden = !id;
  if (id) {
    const n = node(id), l = link(id);
    const group = id === partition;
    $('target').textContent = group ? kinds.partition : n ? `노드 ${id}` : `링크 ${l.a} – ${l.b}`;
    $('group').hidden = !group;
    if (group) $('group').innerHTML = s.nodes.map((point) =>
      `<label><input type="checkbox" value="${point.id}">${point.id}</label>`).join('');
    $('when').value = 'now';
    $('nameField').hidden = !n;
    $('delayField').hidden = !l;
    $('name').value = n?.id || '';
    $('delay').value = l?.ms || '';
    $('remove').textContent = n ? '노드 삭제' : '링크 삭제';
    const choices = group ? ['partition'] : n ? ['pause', 'down'] : ['cut', 'latency', 'loss', 'congestion'];
    $('type').replaceChildren(...choices.map((k) => new Option(kinds[k], k)));
    parameters();
  }
  render();
}

function validation() {
  if (!$('timeout').validity.valid) return 'ACK 대기: 50~20,000 ms';
  if (node(selected)) {
    const name = $('name').value.trim();
    if (!validName.test(name))
      return '첫 글자는 한글이나 영문으로, 10자 안에서 숫자와 - _ 도 쓸 수 있습니다.';
    if (name !== selected && node(name)) return '이미 쓰는 이름입니다.';
  }
  if (link(selected) && !$('delay').validity.valid) return '지연: 1~1,000 ms';
  if (s.nodes.length < 2) return '실행하려면 노드가 두 개 이상 필요합니다.';
  return '';
}

$('new').onclick = () => {
  remember();
  load({ ...presets.triangle, nodes: [], links: [], source: '', sink: '' });
};
$('example').onchange = () => {
  const example = presets[$('example').value];
  if (!example) return;
  remember();
  load({ ...example, duration: null, faults: [] });
  $('example').value = '';
};
$('undo').onclick = () => {
  const prev = undo.pop();
  packetId = frame = null;
  load(prev.scenario, prev.mode);
};
$('back').onclick = () => select();
$('remove').onclick = () => {
  remember();
  s.links = s.links.filter((l) => linkId(l) !== selected && l.a !== selected && l.b !== selected);
  s.nodes = s.nodes.filter((n) => n.id !== selected);
  for (const [key, other] of [['source', 'sink'], ['sink', 'source']]) {
    if (s[key] === selected) s[key] = s.nodes.find((n) => n.id !== s[other])?.id || '';
  }
  rebuild();
};
for (const [key, other] of [['source', 'sink'], ['sink', 'source']]) {
  $(key).onchange = () => {
    remember();
    if ($(key).value === s[other]) $(other).value = s[other] = s[key];
    s[key] = $(key).value;
    render();
  };
}
$('mode').onchange = () => {
  remember();
  mode = $('mode').value;
  render();
};
for (const key of ['name', 'delay', 'timeout']) {
  $(key).oninput = render;
  $(key).onchange = () => {
    if (key === 'name') {
      const name = $('name').value.trim();
      if (name === selected || node(name) || !validName.test(name)) return;
      remember();
      node(selected).id = name;
      for (const l of s.links) {
        if (l.a === selected) l.a = name;
        if (l.b === selected) l.b = name;
      }
      if (s.source === selected) s.source = name;
      if (s.sink === selected) s.sink = name;
      rebuild(name);
    } else if ($(key).validity.valid) {
      remember();
      if (key === 'delay') link(selected).ms = +$('delay').value;
      else s.timeout = +$('timeout').value;
      render();
    }
  };
  $(key).onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) e.target.blur(); };
}

function choose(action) {
  const next = tool === action ? null : action;
  select();
  tool = next;
  render();
}
$('add').onclick = () => choose('add');
$('connect').onclick = () => choose('connect');
document.onkeydown = (e) => { if (e.key === 'Escape') select(); };

function position(e) {
  const r = graph.getBoundingClientRect();
  return {
    x: Math.max(60, Math.min(900, Math.round((e.clientX - r.left) * 960 / r.width))),
    y: Math.max(50, Math.min(325, Math.round((e.clientY - r.top) * 375 / r.height))),
  };
}
graph.onclick = (e) => {
  if (pending || e.target.closest('.fault') || (drag?.moved && e.detail)) return;
  const id = e.target.closest('[data-id]')?.dataset.id;
  if ((tool === 'add' || !s.nodes.length) && !id) {
    let i = 1;
    while (node('N' + i)) i++;
    const name = 'N' + i;
    remember();
    s.nodes.push({ id: name, ...position(e) });
    if (!s.source) s.source = name;
    else if (!s.sink) s.sink = name;
    rebuild(name);
  } else if (tool === 'connect' && node(id)) {
    if (!first) {
      first = id;
      render();
    } else if (id === first || link(edge(first, id))) {
      $('hint').textContent = id === first ? '다른 노드를 선택하세요.' : '이미 연결된 노드입니다.';
    } else {
      remember();
      s.links.push({ a: first, b: id, ms: 20 });
      rebuild(edge(first, id));
    }
  } else select(id);
};
graph.onpointerdown = (e) => {
  const pick = e.target.closest('.node .pick');
  if (!pick || tool || !e.isPrimary || e.button !== 0) return;
  drag = { point: node(pick.dataset.id), x: e.clientX, y: e.clientY, pointer: e.pointerId };
  pick.setPointerCapture(e.pointerId);
};
graph.onpointermove = (e) => {
  if (drag?.pointer !== e.pointerId || !e.buttons) return;
  if (!drag.moved) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
    saveLayout();
    drag.moved = true;
  }
  Object.assign(drag.point, position(e));
  map.position();
};
graph.onlostpointercapture = (e) => {
  if (drag?.pointer !== e.pointerId) return;
  const finished = drag;
  // A pointer click follows release. Moving a node must not reset the inspector.
  setTimeout(() => { if (drag === finished) drag = null; }, 0);
};

function parameters() {
  const kind = $('type').value;
  const loss = kind === 'loss';
  $('valueField').hidden = !['loss', 'latency', 'congestion'].includes(kind);
  $('parameter').textContent = loss ? '손실률' : kind === 'latency' ? '추가 지연' : '건당 처리 시간';
  $('value').max = loss ? 100 : 2000;
  $('value').value = loss ? 50 : 100;
  $('unit').textContent = loss ? '%' : 'ms';
  $('ackField').hidden = !loss;
  $('ackOnly').checked = false;
}
$('type').onchange = () => { parameters(); render(); };
$('when').onchange = () => {
  $('at').value = Math.ceil(frame.summary.elapsed / 1000) + 5;
  render();
};
$('value').oninput = $('at').oninput = $('duration').oninput = $('group').onchange = render;
const groupMembers = () => [...$('group').querySelectorAll(':checked')].map((c) => c.value);
const millis = (id) => Math.round(+$(id).value * 1000);
$('inject').onclick = () => {
  const fault = { target: selected === partition ? groupMembers() : selected, type: $('type').value };
  if ($('when').value === 'plan') Object.assign(fault, { at: millis('at'), duration: millis('duration') });
  if (!$('valueField').hidden) fault.value = +$('value').value;
  if (fault.type === 'loss') fault.ackOnly = $('ackOnly').checked;
  command('fault', { fault });
};
$('active').onclick = (e) => {
  const fault = frame.faults.get(+e.target.dataset.clear);
  if (fault) command('clear', { target: fault.target });
};
$('run').onclick = () => {
  if (busy) return command('stop');
  select(selected);
  command('start', { scenario: s, mode });
};
$('delivery').onchange = $('interval').oninput = $('amount').oninput = render;
$('send').onclick = () => {
  if (frame.summary.repeat) return command('repeat-stop');
  const delivery = $('delivery').value;
  command('send', delivery === 'repeat' ? { interval: +$('interval').value }
    : delivery === 'batch' ? { count: +$('amount').value } : {});
};

function update(id, html) {
  // Preserve focused packet and clear buttons across unchanged polls.
  const el = $(id);
  if (el.innerHTML !== html) el.innerHTML = html;
}

function inspect(view, faults) {
  const group = selected === partition;
  const relevant = faults.filter((f) => group ? f.type === 'partition' : affects(f, selected));
  update('observation', group ? '분리할 노드' : node(selected) ? nodeDetails(view, selected)
    : linkDetails(view, selected, link(selected), relevant));
  update('active', relevant.map((f) => {
    const target = f.type === 'partition' ? targetText(f.target) + ' · ' : '';
    const state = f.start == null ? '적용 중' : '적용됨';
    const clear = f.type === 'down' ? '해제 · 재시작' : f.type === 'pause' ? '해제 · 재개' : '해제';
    return `<p><b>${target}${faultText(f)} · ${state}</b>${f.duration ? `${seconds(f.at + f.duration)}초까지`
      : `<button data-clear="${f.fid}"${live() && !pending ? '' : ' disabled'}>${clear}</button>`}</p>`;
  }).join(''));
  const schedule = $('when').value === 'plan';
  $('apply').hidden = !!past || (!group && relevant.some((f) => !f.duration && f.target === selected));
  $('apply').disabled = !live() || !!pending;
  $('schedule').hidden = !schedule;
  $('inject').textContent = schedule ? '장애 예약' : '지금 적용';
  let invalid = '';
  if (!$('apply').hidden) {
    if (group && (!groupMembers().length || groupMembers().length === s.nodes.length)) invalid = '전체 중 일부 노드를 선택하세요.';
    else if (!$('valueField').hidden && !$('value').validity.valid) invalid = `1~${$('value').max} 사이의 정수를 입력하세요.`;
    else if (schedule && (!$('at').validity.valid || millis('at') <= view.summary.elapsed)) invalid = '시작 시각은 현재보다 나중으로 정하세요.';
    else if (schedule && !$('duration').validity.valid) invalid = '기간은 0.001초 이상입니다.';
  }
  $('inject').disabled = !!invalid;
  return invalid;
}

function render() {
  const view = past || frame;
  const r = view?.summary;
  const frozen = locked();
  const running = busy || past ? view : null;
  const start = pending?.path === 'start';
  const error = view?.error;
  const faults = running ? activeFaults(view) : [];
  const trace = view && packetId ? packetTrace(view, packetId) : null;
  map.draw(running, first || selected, faults, error, trace, live() && !pending);
  $('highlight').textContent = trace ? `#${trace.id} · 통과한 링크 ${trace.links.size}` : '';
  $('history').hidden = $('tabs').hidden = !frame;
  $('partition').hidden = !running;
  $('partition').disabled = !live() || !!pending;
  $('return').hidden = !past;
  $('return').textContent = busy ? '실시간으로' : '편집으로';
  document.querySelector('main').classList.toggle('observing', !!running);
  if (view) {
    timeline(frame, past?.summary.elapsed, past?.horizon);
    eventList(view, trace, eventLimit);
    $('scrub').disabled = !!pending;
  }
  $('status').textContent = start ? states.starting : pending?.path === 'stop' ? '중지 중'
    : error ? `${error.node} ${error.startup ? '기동 실패' : '실행 오류'}` : states[r?.status] || '실행 전';
  $('run').textContent = busy ? '중지' : '실행';
  if (past) $('status').textContent = `다시 보기 ${seconds(r.elapsed)}초`;
  $('run').disabled = !!past || !!pending || (!busy && !!validation());
  for (const key of ['new', 'example', 'timeout', 'mode']) $(key).disabled = frozen;
  $('source').disabled = $('sink').disabled = frozen || s.nodes.length < 2;
  $('add').disabled = frozen || s.nodes.length >= 20;
  $('connect').disabled = frozen || s.nodes.length < 2 || s.links.length >= 60;
  $('undo').disabled = frozen || !undo.length;
  for (const action of ['add', 'connect']) $(action).setAttribute('aria-pressed', tool === action);
  graph.dataset.tool = tool || '';
  $('counts').textContent = `노드 ${s.nodes.length} · 링크 ${s.links.length}`;
  $('hint').textContent = start ? '노드를 기동하고 TCP 연결을 확인합니다.'
    : past ? (busy ? '다시 보는 동안에도 망은 계속 실행됩니다.' : '다시 보기')
    : frozen ? '노드를 끌어 옮기거나, 노드와 링크를 눌러 내부 상태를 확인하세요.'
    : tool === 'add' || !s.nodes.length ? '빈 곳을 눌러 노드를 놓으세요.'
    : tool === 'connect' ? (first ? `${first}에 연결할 노드를 선택하세요.` : '연결할 두 노드를 차례로 선택하세요.')
    : selected ? '빈 곳을 누르면 망 설정으로 돌아갑니다.'
    : '노드를 끌어 옮기거나, 노드와 링크를 눌러 편집하세요.';
  $('edit').hidden = frozen;
  $('inspect').hidden = !running;
  let invalid = frozen ? '' : validation();
  if (running && selected) invalid = inspect(view, faults);
  $('validation').textContent = invalid;
  const src = running?.nodes.get(s.source);
  $('route').textContent = error ? (error.startup ? '기동 실패' : '실행 오류')
    : live() || past ? (src.status === 'running' ? pathText(src.path) : `출발 노드 ${states[src.status]}`)
    : frozen ? '확인 중' : '실행 후 표시';
  $('pair').textContent = `${s.source || '—'} → ${s.sink || '—'}`;
  $('batch').hidden = $('delivery').value !== 'batch';
  $('repeat').hidden = $('delivery').value !== 'repeat';
  const repeat = !!r?.repeat;
  $('delivery').disabled = $('interval').disabled = $('amount').disabled = repeat || !!past;
  $('send').textContent = repeat ? '반복 중단' : '보내기';
  const badAmount = (!$('batch').hidden && !$('amount').validity.valid) || (!$('repeat').hidden && !$('interval').validity.valid);
  $('send').disabled = !live() || !!pending || (!repeat && (src.status !== 'running' || badAmount));
  const counts = view?.counts;
  $('totals').textContent = `보냄 ${counts?.send || 0}　도착 ${counts?.deliver || 0}　재전송 ${counts?.retry || 0}`;
  $('packet').textContent = !past && badAmount ? ($('batch').hidden ? '간격: 100~10,000 ms' : '묶음: 2~20건') : view?.packet || '';
}

async function api(path, body) {
  const response = await fetch('/api/' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}

async function command(path, body = {}) {
  if (pending || past) return;
  clearTimeout(timer);
  request++;
  pending = { path, ...body };
  notice();
  render();
  try {
    const result = await api(path, { key: frame?.summary.key, ...body });
    if (path === 'start') pending.key = result.key;
    if (body.fault?.duration) $('when').value = 'now';
  } catch (e) {
    notice(e.message);
  }
  await poll();
}

async function poll(initial = false) {
  const ticket = ++request;
  try {
    presets ??= await api('presets');
    const query = frame ? `?${frame.summary.key}=${frame.index}` : '';
    const state = await api('state' + query);
    if (ticket !== request) return;
    const batch = state.runs[0];
    const changed = batch && frame?.summary.key !== batch.summary.key;
    busy = state.busy;
    if ($('notice').textContent === '서버와 연결이 끊어졌습니다.') notice();
    if (initial && !busy) load(presets.triangle);
    const started = batch && pending?.key === batch.summary.key;
    if (batch && (busy || started || !changed)) {
      const redraw = changed || pending || batch.events.length || frame.summary.status !== batch.summary.status ||
        frame.summary.repeat !== batch.summary.repeat || $('when').value === 'plan';
      if (changed) {
        past = packetId = null;
        eventLimit = 80;
      }
      frame = observe(frame, batch);
      if (changed && !started) load(batch.scenario, batch.summary.mode);
      if (frame.index < batch.count) {
        timer = setTimeout(poll, 0);
        return;
      }
      if ((!redraw || past) && busy) {
        if (!past) timeline(frame);
        timer = setTimeout(poll, 120);
        return;
      }
      if (!past && frame.summary.repeat) {
        $('delivery').value = 'repeat';
        $('interval').value = frame.summary.repeat;
      }
    }
    pending = null;
    if (!busy && !past && selected === partition) select();
    else render();
    document.querySelector('main').hidden = false;
    if (busy) timer = setTimeout(poll, 120);
  } catch (e) {
    if (ticket !== request) return;
    console.error(e);
    notice('서버와 연결이 끊어졌습니다.');
    timer = setTimeout(() => poll(initial), 1000);
  }
}
poll(true);
