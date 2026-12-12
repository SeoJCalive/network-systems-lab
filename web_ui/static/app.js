import { catalog, configure, modes, states, kinds, faultText, pathText, targetText, seconds } from './copy.js';
import { edge, observe, packetTrace, activeFaults, affects } from './trace.js';
import { review, download } from './review.js';
import { nodeDetails, linkDetails } from './inspector.js';
import { timeline, eventList, controls, windowQuery } from './timeline.js';
import { topology } from './map.js';

const $ = (id) => document.getElementById(id);
const graph = $('graph');
const undo = [];
let presets, examples, s, mode, map, frame, selected, tool, first, drag;
const validName = /^[a-zA-Z가-힣][a-zA-Z가-힣0-9_-]{0,9}$/;
let busy = false, pending, timer, request = 0;
let past, packetId, eventLimit = 80;
const partition = ':partition:';
let archive, workspace, draft, group, batchId, progress, cursor;
const locked = () => (busy && !draft) || !!pending || !!past || !!archive;
const live = () => !draft && !batchId && !archive && !past && busy && frame?.summary.status === 'running';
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
  cursor = past = packetId = null;
  $('eventList').scrollTop = 0;
  if (archive) {
    archive = frame = null;
    load(workspace.scenario, workspace.mode);
  } else poll();
};
function scrub(t) {
  if (pending || !frame || batchId) return;
  cursor = Math.min(past?.horizon ?? frame.summary.elapsed, t);
  $('eventList').scrollTop = 0;
  tool = first = null;
  poll();
}
controls(scrub, () => poll(), copy);
$('untrace').onclick = () => { packetId = null; poll(); };
document.querySelector('main').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  if (button.dataset.packet) {
    packetId = +button.dataset.packet;
    tab(true);
    poll();
  } else if (button.dataset.time) scrub(+button.dataset.time);
  else if (button.id === 'older') { eventLimit += 80; poll(); }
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

function load(scenario, routing = scenario.routing || 'dv') {
  s = structuredClone(scenario);
  $('seed').value = s.seed;
  $('remember').value = s.remember === false ? 'reset' : 'keep';
  $('end').value = s.duration ? s.duration / 1000 : '';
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
    $('when').value = locked() ? 'now' : 'plan';
    $('at').value = 1;
    $('plane').hidden = !l;
    $('control').value = l?.control ? 'all' : 'data';
    $('nameField').hidden = !n;
    $('delayField').hidden = !l;
    $('name').value = n?.id || '';
    $('delay').value = l?.ms || '';
    $('remove').textContent = n ? '노드 삭제' : '링크 삭제';
    const choices = Object.keys(kinds).filter((k) => catalog.faults[k].target === (group ? 'group' : n ? 'node' : 'link'));
    $('type').replaceChildren(...choices.map((k) => new Option(kinds[k], k)));
    parameters();
  }
  render();
}

function validation() {
  if (!$('timeout').validity.valid) return 'ACK 대기: 50~20,000 ms';
  if (!$('seed').validity.valid) return '시드: 0~2147483647';
  if (!$('end').validity.valid) return '종료: 1~3,600초 또는 빈칸';
  if (s.duration && s.duration < lastPlan()) return '마지막 일정보다 늦게 종료하세요.';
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
$('examples').ontoggle = () => {
  const rect = $('example').getBoundingClientRect();
  $('examples').style.top = rect.bottom + 6 + 'px';
  $('examples').style.left = Math.max(8, Math.min(innerWidth - 296, rect.right - 282)) + 'px';
};
$('examples').onclick = (e) => {
  const name = e.target.closest('button')?.dataset.example;
  if (!name || locked()) return;
  $('examples').hidePopover();
  remember();
  load(examples[name]);
};
$('open').onclick = () => $('networkFile').click();
$('networkFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const scenario = await api('network', JSON.parse(await file.text()));
    if (locked()) return;
    remember();
    load(scenario);
  } catch (error) { notice('망 파일을 확인하세요. ' + error.message); }
};
$('save').onclick = () => download(`${s.source}-${s.sink}.network.json`, { ...s, routing: mode });
for (const id of ['seed', 'remember', 'end', 'control']) {
  $(id).oninput = render;
  $(id).onchange = () => {
    if (!$(id).validity.valid) return;
    remember();
    if (id === 'end') s.duration = millis(id) || null;
    if (id === 'seed') s.seed = +$(id).value;
    if (id === 'control') link(selected).control = $(id).value === 'all';
    if (id === 'remember') s.remember = $(id).value === 'keep';
    render();
  };
}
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
  s.faults = s.faults.filter((f) => Array.isArray(f.target)
    ? !f.target.includes(selected) && f.target.length < s.nodes.length
    : !f.target.split(':').includes(selected) && f.target !== selected);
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
      const rename = (id) => id === selected ? name : id;
      for (const f of s.faults) f.target = Array.isArray(f.target) ? f.target.map(rename)
        : f.target.split(':').map(rename).sort().join(':');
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
  if (archive || !pick || tool || !e.isPrimary || e.button !== 0) return;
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
  const rule = catalog.faults[kind];
  $('valueField').hidden = !rule.maximum;
  $('parameter').textContent = rule.parameter;
  $('value').max = rule.maximum;
  $('value').value = Math.min(100, rule.maximum / 2);
  $('unit').textContent = rule.unit;
  $('ackField').hidden = !rule.ack;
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
  if (catalog.faults[fault.type].ack) fault.ackOnly = $('ackOnly').checked;
  if (locked()) command('fault', { fault });
  else {
    remember();
    s.faults.push(fault);
    render();
  }
};
$('active').onclick = (e) => {
  const fault = frame.faults.get(+e.target.dataset.clear);
  if (fault) command('clear', { target: fault.target });
};
$('run').onclick = () => {
  if (draft) return command('relaunch', { scenario: s, mode });
  if (busy) return command('stop');
  select(selected);
  $('when').value = 'now';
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
  update('observation', !view ? '' : group ? '분리할 노드' : node(selected) ? nodeDetails(view, selected)
    : linkDetails(view, selected, link(selected), relevant));
  update('active', relevant.map((f) => {
    const target = f.type === 'partition' ? targetText(f.target) + ' · ' : '';
    const state = f.start == null ? '적용 중' : '적용됨';
    const clear = catalog.faults[f.type].clear;
    return `<p><b>${target}${faultText(f)} · ${state}</b>${f.duration ? `${seconds(f.at + f.duration)}초까지`
      : `<button data-clear="${f.fid}"${live() && !pending ? '' : ' disabled'}>${clear}</button>`}</p>`;
  }).join(''));
  const schedule = $('when').value === 'plan';
  $('apply').hidden = !!past || !!batchId || (!group && relevant.some((f) => !f.duration && f.target === selected));
  $('apply').disabled = locked() && (!live() || !!pending);
  $('schedule').hidden = !schedule;
  $('inject').textContent = schedule ? '장애 예약' : '지금 적용';
  let invalid = '';
  if (!$('apply').hidden) {
    if (group && (!groupMembers().length || groupMembers().length === s.nodes.length)) invalid = '전체 중 일부 노드를 선택하세요.';
    else if (!$('valueField').hidden && !$('value').validity.valid) invalid = `1~${$('value').max} 사이의 정수를 입력하세요.`;
    else if (schedule && (!$('at').validity.valid || millis('at') <= (view?.summary.elapsed ?? -1))) invalid = '시작 시각을 확인하세요.';
    else if (schedule && s.duration && millis('at') + millis('duration') > s.duration) invalid = '실행 시간 안으로 정하세요.';
    else if (schedule && (view?.summary.reserved ?? s.faults.length) >= 100) invalid = '대기·진행 중인 예약은 100개까지 가능합니다.';
    else if (schedule && !$('duration').validity.valid) invalid = '기간은 0.001초 이상입니다.';
  }
  $('inject').disabled = !!invalid;
  return invalid;
}

function render() {
  const view = past || frame;
  const r = view?.summary;
  const frozen = locked();
  const running = (busy && !draft) || past ? view : null;
  const start = pending?.path === 'start';
  const error = view?.error;
  const faults = running ? activeFaults(view) : [];
  const trace = view && packetId ? packetTrace(view, packetId) : null;
  map.draw(running, first || selected, faults, error, trace, live() && !pending);
  $('highlight').textContent = trace ? `#${trace.id} · 통과한 링크 ${trace.links.size}` : '';
  $('history').hidden = $('tabs').hidden = !frame;
  $('partition').hidden = !!archive || !!batchId;
  $('partition').disabled = s.nodes.length < 2 || (frozen && !live()) || !!pending;
  $('return').hidden = !past && !archive;
  $('return').textContent = archive ? '작업대로' : busy ? '실시간으로' : '편집으로';
  document.querySelector('main').classList.toggle('observing', !!running);
  if (view) {
    timeline(frame, past?.summary.elapsed, past?.horizon, view.arrivals);
    eventList(view, trace, eventLimit);
    $('scrub').disabled = !!pending || !!batchId;
  }
  $('status').textContent = start ? states.starting : pending?.path === 'stop' ? '중지 중'
    : error ? `${error.node} ${error.startup ? '기동 실패' : '실행 오류'}` : states[r?.status] || '실행 전';
  $('run').textContent = busy ? '중지' : '실행';
  if (past) $('status').textContent = `${archive ? '읽기 전용' : '다시 보기'} · ${seconds(r.elapsed)}초`;
  if (draft) {
    $('status').textContent = '실행 중 · 초안';
    $('run').textContent = '중지 후 새로 실행';
  }
  if (batchId && busy) $('status').textContent = `${progress} · ${$('mode').selectedOptions[0].text} · ${states[r?.status] || states.starting}`;
  $('run').disabled = !!past || !!pending || ((!busy || draft) && !!validation());
  $('run').hidden = !!archive;
  $('records').disabled = !!pending || busy;
  $('draft').hidden = !busy || !!batchId || !!past;
  $('draft').disabled = !!pending;
  $('draft').textContent = draft ? '실행 화면으로' : '초안 편집';
  $('copy').hidden = busy || !frame;
  $('modes').hidden = frozen || !!draft;
  $('modes').disabled = !!validation();
  $('save').disabled = frozen || !!validation();
  $('auto').textContent = s.duration && !s.sends ? `자동 전송 · ${s.interval} ms마다` : '';
  for (const key of ['new', 'example', 'timeout', 'mode', 'seed', 'remember', 'end', 'open']) $(key).disabled = frozen;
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
  $('edit').hidden = frozen || selected === partition;
  $('inspect').hidden = !running;
  $('when').hidden = !frozen;
  $('plan').hidden = frozen;
  if (!frozen) plans();
  let invalid = frozen ? '' : validation();
  if (selected && (running || !frozen)) {
    if (!running) $('when').value = 'plan';
    const faultError = inspect(running, faults);
    invalid ||= faultError;
  }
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
  $('send').hidden = !!archive;
  $('send').textContent = repeat ? '반복 중단' : '보내기';
  const badAmount = (!$('batch').hidden && !$('amount').validity.valid) || (!$('repeat').hidden && !$('interval').validity.valid);
  $('send').disabled = !live() || !!pending || (!repeat && (src.status !== 'running' || badAmount));
  const counts = view?.counts;
  $('totals').textContent = `보냄 ${counts?.send || 0}　도착 ${counts?.deliver || 0}　재전송 ${counts?.retry || 0}`;
  $('packet').textContent = !past && badAmount ? ($('batch').hidden ? '간격: 100~10,000 ms' : '묶음: 2~20건') : view?.packet || '';
}

async function api(path, body) {
  const response = await fetch('/api/' + path, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}

function lastPlan() {
  let end = 0;
  for (const f of s.faults) end = Math.max(end, f.at + f.duration);
  for (const item of s.sends || []) end = Math.max(end, item.at + 1);
  return end;
}
function plans() {
  const items = s.faults.map((f, i) => `<div>${seconds(f.at)}–${seconds(f.at + f.duration)}초
    <b>${targetText(f.target)} · ${faultText(f)}</b><button data-remove="${i}">삭제</button></div>`);
  if (s.sends?.length) items.push(`<div>전송 ${s.sends.reduce((n, x) => n + x.count, 0)}건
    <details><summary>시각별 전송</summary>${s.sends.map((x, i) => `<div>${seconds(x.at)}초 · ${x.count}건
    <button data-unsend="${i}">삭제</button></div>`).join('')}</details><button data-unsend="all">전송 일정 비우기</button></div>`);
  update('plans', items.join(''));
  $('scheduleFault').disabled = !s.nodes.length;
  $('scheduleSend').disabled = !$('sendAt').validity.valid || !!validation() || $('delivery').value === 'repeat'
    || ($('delivery').value === 'batch' && !$('amount').validity.valid) || (s.duration && millis('sendAt') >= s.duration);
}
$('plans').onclick = (event) => {
  const { remove, unsend } = event.target.dataset;
  if (remove == null && unsend == null) return;
  remember();
  if (remove != null) s.faults.splice(+remove, 1);
  else if (unsend === 'all') delete s.sends;
  else s.sends.splice(+unsend, 1);
  render();
};
$('sendAt').oninput = render;
$('scheduleSend').onclick = () => {
  remember();
  s.sends ??= [];
  s.sends.push({ at: millis('sendAt'), count: $('delivery').value === 'batch' ? +$('amount').value : 1 });
  s.sends.sort((a, b) => a.at - b.at);
  render();
};
$('scheduleFault').onclick = () => {
  if (!selected) select(s.links.length ? linkId(s.links[0]) : s.source);
  $('type').focus();
};
$('modes').onclick = () => {
  $('trialEnd').value = (s.duration || Math.max(6000, lastPlan() + 1000)) / 1000;
  $('trialInterval').value = $('interval').value || s.interval;
  $('autoSend').hidden = !!s.sends?.length;
  $('trialInfo').textContent = `장애 ${s.faults.length}건 · 시드 ${s.seed} · ${s.sends?.length ? '예약한 전송만 실행' : '간격 반복'}`;
  $('trials').showModal();
};
$('cancelTrials').onclick = () => $('trials').close();
$('startTrials').onclick = () => {
  if (['trialEnd', 'trialsCount', 'trialInterval'].some((id) => !$(id).reportValidity())) return;
  const scenario = { ...s, duration: millis('trialEnd'), interval: +$('trialInterval').value };
  if (!scenario.sends?.length) delete scenario.sends;
  if (lastPlan() > scenario.duration) {
    $('trialInfo').textContent = '마지막 일정보다 늦게 종료하세요.';
    return;
  }
  $('trials').close();
  workspace = { scenario: s, mode };
  command('start', { mode: 'compare', scenario, repetitions: +$('trialsCount').value });
};
let savedDraft;
$('draft').onclick = () => {
  clearTimeout(timer);
  request++;
  if (draft) {
    savedDraft = { scenario: s, mode };
    draft = false;
    poll(true);
  } else {
    const next = savedDraft || { scenario: s, mode };
    draft = true;
    packetId = frame = null;
    undo.length = 0;
    load(next.scenario, next.mode);
  }
};
function openRecord(key, at, packet) {
  if (!archive) workspace = { scenario: s, mode };
  archive = key;
  cursor = at;
  frame = past = null;
  packetId = packet;
  eventLimit = 80;
  poll();
}
async function copy(key, range) {
  try {
    const query = range ? `&from=${range[0]}&to=${range[1]}` : '';
    const scenario = await api(`conditions?key=${key}${query}`);
    if (busy) return;
    const previous = archive ? workspace : null;
    archive = past = cursor = null;
    if (previous) load(previous.scenario, previous.mode);
    remember();
    load(scenario);
    if (range) notice(`${seconds(range[0])}–${seconds(range[1])}초를 0초부터 복사했습니다. 경계에 걸친 장애는 구간 안의 시간만 남겼습니다.`);
  } catch (e) { notice(e.message); }
}
const records = review(api, openRecord, copy);
$('records').onclick = () => records.list();
$('copy').onclick = () => copy(frame.summary.key);

async function command(path, body = {}) {
  if (pending || past || archive) return;
  clearTimeout(timer);
  request++;
  pending = { path };
  notice();
  render();
  try {
    await api(path, { key: group, ...body });
    if (path === 'start' || path === 'relaunch') {
      draft = savedDraft = frame = packetId = null;
      if (selected === partition) select();
      eventLimit = 80;
      $('when').value = 'now';
    }
    if (body.fault?.duration) $('when').value = 'now';
  } catch (e) {
    notice(e.message);
    pending = null;
    render();
    if (busy && !draft) poll();
    return;
  }
  await poll();
}

async function poll(initial = false) {
  clearTimeout(timer);
  const ticket = ++request;
  try {
    if (!catalog.modes) {
      configure(await api('catalog'));
      $('mode').replaceChildren(...Object.entries(modes).map(([k, name]) => new Option(name, k)));
      $('trialOrder').textContent = Object.values(modes).join(' → ') + ' 순으로 같은 망과 시드, 일정을 씁니다.';
      $('examples').replaceChildren(...Object.entries(catalog.examples).map(([key, { name, description }]) => {
        const button = document.createElement('button'), label = document.createElement('b');
        label.textContent = name;
        button.dataset.example = key;
        button.append(label, description);
        return button;
      }));
    }
    presets ??= await api('presets');
    examples ??= await api('examples');
    const query = new URLSearchParams({ limit: eventLimit });
    if (archive) query.set('key', archive);
    windowQuery(query, archive || frame?.summary.key);
    if (packetId) query.set('packet', packetId);
    if (cursor != null && frame && !busy) {
      query.set('key', frame.summary.key);
      query.set('at', cursor);
      const result = await api('view?' + query);
      if (ticket !== request) return;
      past = observe(result.view);
      past.summary = { ...past.summary, elapsed: past.at, status: 'replay', repeat: null };
      past.horizon = frame.summary.elapsed;
      render();
      return;
    }
    const state = await api('view?' + query);
    if (ticket !== request) return;
    const wasBatch = batchId;
    const changed = frame?.summary.key !== state.view?.summary.key;
    busy = !archive && state.busy;
    group = state.group;
    batchId = busy && state.batch;
    pending = null;
    if ($('notice').textContent === '서버와 연결이 끊어졌습니다.') notice();
    if (initial && !busy) load(savedDraft?.scenario || presets.triangle, savedDraft?.mode);
    else if (wasBatch && !busy) {
      frame = past = packetId = cursor = null;
      load(workspace?.scenario || s, workspace?.mode || mode);
      if (state.progress.every((status) => status === 'finished')) records.modes(wasBatch);
      else records.list();
    } else if (state.view) {
      frame = observe(state.view);
      if (batchId) progress = `${state.progress.indexOf(frame.summary.status) + 1}/${state.progress.length}`;
      if (changed) {
        past = null;
        if (!archive) packetId = null;
        if (archive || initial || batchId || !s) load(frame.scenario, frame.summary.mode);
        if (batchId) cursor = null;
        if (archive) cursor ??= Math.max(0, frame.summary.elapsed - 1);
      }
      if (cursor != null) {
        query.set('key', frame.summary.key);
        query.set('at', cursor);
        const result = await api('view?' + query);
        if (ticket !== request) return;
        const horizon = past?.horizon ?? frame.summary.elapsed;
        past = observe(result.view);
        past.summary = { ...past.summary, elapsed: past.at, status: 'replay', repeat: null };
        past.horizon = horizon;
        if (changed && packetId) tab(true);
      }
      if (!past && frame.summary.repeat) {
        $('delivery').value = 'repeat';
        $('interval').value = frame.summary.repeat;
      }
      if (frame.summary.recordingError != null) notice(`${seconds(frame.summary.recordingError)}초에 기록 중단 · 저장 공간을 확인하세요.`);
      if (!busy && !past && selected === partition) select();
      else render();
    }
    document.querySelector('main').hidden = false;
    if (busy) timer = setTimeout(poll, 120);
  } catch (e) {
    if (ticket !== request) return;
    console.error(e);
    notice(e.message);
    if (!archive) timer = setTimeout(() => poll(initial), 1000);
  }
}
poll(true);
