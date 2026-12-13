import { bindStaticCopy, language, setLanguage, tr } from './language.js';
import { catalog, configure, modes, states, kinds, faultText, pathText, targetText, seconds, gauge, symbol } from './copy.js';
import { edge, observe, packetTrace, activeFaults, affects } from './trace.js';
import { review, download } from './review.js';
import { nodeDetails, linkDetails, nodeBrief, linkBrief } from './inspector.js';
import { timeline, eventList, controls, windowQuery, overview, journey } from './timeline.js';
import { topology, arrange } from './map.js';

const $ = (id) => document.getElementById(id);
const languageKey = 'nsl.language';
const catalogs = {};
bindStaticCopy(document.body);
// Private webviews may have no persistent storage.
setLanguage(localStorage?.getItem(languageKey));
$('language').value = language;
const graph = $('graph');
const undo = [];
let presets, examples, s, mode, map, frame, selected, tool, first, drag;
const validName = /^[a-zA-Z가-힣][a-zA-Z가-힣0-9_-]{0,9}$/;
let busy = false, pending, timer, request = 0;
let past, packetId, eventLimit = 80;
let trace, beforeTrace, hop = 0;
const partition = ':partition:';
let archive, workspace, draft, group, batchId, progress, cursor;
let scope = '', editing = 'F1';
let exampleName = '';
const main = document.querySelector('main');
const panel = document.querySelector('aside');
new ResizeObserver(() => { if (trace && !main.hidden) journey(trace,hop); }).observe(graph);
let settingsOpen = false, expanded = false, applying = false;
const flows = () => s.flows || [{ id:'F1', source:s.source, destination:s.sink, pattern: s.duration && !s.sends
  ? { type:'repeat', at:0, interval:s.interval } : { type:'manual' } }];
const current = () => flows().find(f => f.id === editing) || flows()[0];
const flowInputs = ['pattern', 'flowStart', 'flowEnd', 'period', 'flowCount'];
function syncFlows() {
  const items = flows();
  if (!items.some(f => f.id === scope)) scope = '';
  editing = scope || current().id;
  const f = current(), p = f.pattern;
  s.source = items[0].source;
  s.sink = items[0].destination;
  $('scopeBar').hidden = items.length < 2;
  $('flow').replaceChildren(new Option(tr("All flows", "모든 흐름"), ''), ...items.map(x => new Option(`${x.id} · ${x.source} → ${x.destination}`, x.id)));
  $('editFlow').replaceChildren(...items.map(x => new Option(x.id, x.id)));
  $('flow').value = scope;
  $('editFlow').value = editing;
  $('source').value = f.source;
  $('sink').value = f.destination;
  $('pattern').value = p.type;
  $('flowReliability').value = f.reliability || '';
  $('flowStart').value = (p.at || 0) / 1000;
  $('flowEnd').value = p.until ? p.until / 1000 : '';
  $('period').value = p.interval || s.interval;
  $('flowCount').value = p.count || 3;
  $('startField').hidden = p.type === 'manual';
  $('stopField').hidden = $('periodField').hidden = p.type !== 'repeat';
  $('countField').hidden = p.type !== 'batch';
}
function focusFlow(id) {
  scope = id;
  packetId = null;
  eventLimit = 80;
  $('eventList').scrollTop = 0;
  syncFlows();
  if (frame) poll(); else render();
}
$('flow').onchange = $('editFlow').onchange = e => focusFlow(e.target.value);
$('addFlow').onclick = () => {
  remember();
  s.flows ??= flows();
  let i = 1;
  while (s.flows.some(f => f.id === `F${i}`)) i++;
  const id = `F${i}`;
  s.flows.push({ ...current(), id, pattern:{ type:'manual' } });
  focusFlow(id);
};
$('removeFlow').onclick = () => {
  remember();
  const first = s.flows[0].id;
  s.flows = s.flows.filter(f => f.id !== editing);
  if (s.repeats) s.repeats = s.repeats.filter(x => x.flow !== editing);
  if (s.sends) s.sends = s.sends.filter(x => (x.flow || first) !== editing);
  focusFlow(s.flows[0].id);
};
for (const id of flowInputs) {
  $(id).oninput = render;
  $(id).onchange = () => {
    if (!$(id).validity.valid) return;
    remember();
    s.flows ??= flows();
    const type = $('pattern').value, p = { type };
    if (type !== 'manual') p.at = millis('flowStart');
    if (type === 'repeat') {
      p.interval = +$('period').value;
      if ($('flowEnd').value) p.until = millis('flowEnd');
    }
    if (type === 'batch') p.count = +$('flowCount').value;
    current().pattern = p;
    syncFlows();
    render();
  };
}
const locked = () => (busy && !draft) || !!pending || !!past || !!archive;
const live = () => !draft && !batchId && !archive && !past && busy && frame?.summary.status === 'running';
const linkId = (l) => edge(l.a, l.b);
const node = (id) => s.nodes.find((n) => n.id === id);
const link = (id) => s.links.find((l) => linkId(l) === id);
$('configure').onclick = () => {
  if (locked()) {
    $('flowState').hidden = !$('flowState').hidden;
    render();
  } else select(null, !settingsOpen);
};
$('closeSettings').onclick = () => select();
$('expand').onclick = () => { expanded = !expanded; applying = false; render(); };
$('faultPanel').onclick = () => { applying = !applying; expanded = false; render(); };
$('find').onchange = e => {
  map.fit();
  select(e.target.value);
};
$('near').onclick = () => map.nearby(selected);
$('partition').onclick = () => select(partition);
$('return').onclick = () => {
  cursor = past = packetId = null;
  $('eventList').scrollTop = 0;
  trace = null;
  if (archive) {
    archive = frame = null;
    scope = workspace.scope;
    exampleName = workspace.exampleName;
    load(workspace.scenario, workspace.mode);
  } else poll();
};
function scrub(t) {
  if (pending || !frame || batchId) return;
  if (trace) hop = Math.max(0,trace.steps.findLastIndex(e => e.t <= t));
  cursor = Math.min(past?.horizon ?? frame.summary.elapsed, t);
  $('eventList').scrollTop = 0;
  tool = first = null;
  poll();
}
controls(scrub, () => poll(), copy);
$('moment').oninput = e => {
  const time = +e.target.value;
  scrub(time);
};
$('logs').onclick = () => {
  const open = $('logPanel').hidden;
  $('logPanel').hidden = !open;
  $('logs').setAttribute('aria-expanded', open);
  $('logs').textContent = open ? tr("Collapse ▴", "접기 ▴") : tr("Timeline · All events ›", "시간축 · 전체 사건 ›");
  if (open) $('logPanel').scrollIntoView({block:'nearest'});
};
$('untrace').onclick = () => {
  packetId = trace = null;
  cursor = beforeTrace;
  if (cursor == null) past = null;
  poll();
};
function goHop(i) {
  if (!trace?.steps[i]) return;
  hop = i;
  scrub(trace.steps[i].t);
}
$('previousHop').onclick = () => goHop(hop-1);
$('nextHop').onclick = () => goHop(hop+1);
document.querySelector('main').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  if (button.dataset.hop != null) return goHop(+button.dataset.hop);
  if (button.dataset.packet && !batchId && !pending) {
    if (button.dataset.flow) {
      scope = button.dataset.flow;
      syncFlows();
    }
    select();
    trace = null;
    beforeTrace = cursor;
    packetId = +button.dataset.packet;
    window.scrollTo(0,0);
    poll();
  } else if (button.dataset.scope) focusFlow(button.dataset.scope);
  else if (button.dataset.time) scrub(+button.dataset.time);
  else if (button.id === 'older') { eventLimit += 80; poll(); }
});

function notice(message = '') {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function saveLayout() {
  if (draft) draftChanged = true;
  if (undo.length === 50) undo.shift();
  undo.push({ scenario: structuredClone(s), mode, exampleName });
}

function remember() {
  saveLayout();
  exampleName = '';
  packetId = frame = null;
  notice();
}

function load(scenario, routing = scenario.routing || 'dv') {
  s = structuredClone(scenario);
  if (!archive && !batchId && !busy && scenario !== workspace?.scenario) scope = '';
  editing = scope || flows()[0].id;
  $('seed').value = s.seed;
  $('remember').value = s.remember === false ? 'reset' : 'keep';
  $('end').value = s.duration ? s.duration / 1000 : '';
  $('mode').value = mode = routing;
  $('timeout').value = s.timeout;
  $('limitMiB').value = s.limitMiB ?? 1024;
  $('reliability').value = s.reliability ?? 'hop';
  $('retries').value = s.retries ?? 3;
  $('interval').value = s.interval;
  $('delivery').value = 'single';
  rebuild();
}

function rebuild(id) {
  map?.disconnect();
  map = topology(graph, s, (target) => command('clear', { target }));
  $('find').replaceChildren(new Option(tr("Find on map", "지도에서 찾기"), ''), ...s.nodes.map(n => new Option(n.id,n.id)),
    ...s.links.map(l => new Option(`${l.a} – ${l.b}`,linkId(l))));
  for (const key of ['source', 'sink']) {
    $(key).replaceChildren(...s.nodes.map((n) => new Option(n.id, n.id)));
    $(key).value = s[key];
  }
  syncFlows();
  select(id);
}

function select(id, settings = false) {
  settingsOpen = settings;
  expanded = false;
  applying = id === partition;
  $('find').value = id && id !== partition ? id : '';
  selected = id;
  document.querySelector('aside').scrollTop = 0;
  first = tool = null;
  $('settings').hidden = !!id;
  $('detail').hidden = !id;
  $('apply').hidden = true;
  if (id) {
    const n = node(id), l = link(id);
    const group = id === partition;
    $('target').textContent = group ? kinds.partition : n ? id : `${l.a} – ${l.b}`;
    $('group').hidden = !group;
    if (group) $('group').innerHTML = s.nodes.map((point) =>
      `<label><input type="checkbox" value="${point.id}">${point.id}</label>`).join('');
    $('when').value = locked() ? 'now' : 'plan';
    $('at').value = 1;
    $('plane').hidden = !l;
    $('control').value = l?.control ? 'all' : 'data';
    $('nameField').hidden = !n;
    $('pinField').hidden = !n;
    $('pin').checked = !!n?.pinned;
    $('delayField').hidden = !l;
    $('name').value = n?.id || '';
    $('delay').value = l?.ms || '';
    $('capacityField').hidden = $('slotsField').hidden = !l;
    $('capacity').value = l?.capacity || '';
    $('slots').value = l?.slots || 4;
    $('remove').textContent = n ? tr("Delete node", "노드 삭제") : tr("Delete link", "링크 삭제");
    const choices = Object.keys(kinds).filter((k) => catalog.faults[k].target === (group ? 'group' : n ? 'node' : 'link'));
    $('type').replaceChildren(...choices.map((k) => new Option(kinds[k], k)));
    parameters();
  }
  render();
}

function validation() {
  if (!$('timeout').validity.valid) return tr("ACK wait: 50–20,000 ms", "ACK 대기: 50~20,000 ms");
  if (!s.duration && !$('limitMiB').validity.valid) return tr("Record limit: 1–16,384 MiB", "기록 한도: 1~16,384 MiB");
  if (!$('retries').validity.valid) return tr("Retries: 0–{0}", "재전송: 0~{0} 회", catalog.maxRetries);
  if (!$('seed').validity.valid) return tr("Random seed: 0–2147483647", "난수 시작값: 0~2147483647");
  if (!$('end').validity.valid) return tr("End: 1–3,600 s or blank", "종료: 1~3,600 초 또는 빈칸");
  if (s.duration && s.duration < lastPlan()) return tr("End the run after the last scheduled action.", "마지막 일정보다 늦게 종료하세요.");
  if (flowInputs.some(id => !$(id).closest('label').hidden && !$(id).validity.valid)) return tr("Check the flow settings.", "흐름 설정을 확인하세요.");
  if (flows().some(f => f.pattern.until != null && f.pattern.until <= f.pattern.at)) return tr("Check the stop time.", "중단 시각을 확인하세요.");
  if (link(selected) && (!$('capacity').validity.valid || !$('slots').validity.valid)) return tr("Capacity 1–1,000 · Queue 1–64 slots", "용량 1~1,000 · 대기열 1~64 칸");
  if (node(selected)) {
    const name = $('name').value.trim();
    if (!validName.test(name))
      return tr("Use up to 10 characters. Start with a Korean or Latin letter; digits, - and _ are allowed after it.", "첫 글자는 한글이나 영문으로, 10자 안에서 숫자와 - _ 도 쓸 수 있습니다.");
    if (name !== selected && node(name)) return tr("That name is already in use.", "이미 쓰는 이름입니다.");
  }
  if (link(selected) && !$('delay').validity.valid) return tr("Delay: 1–1,000 ms", "지연: 1~1,000 ms");
  if (s.nodes.length < 2) return tr("Add and connect at least two nodes.", "노드를 두 개 이상 놓고 연결하세요.");
  return '';
}

$('new').onclick = () => {
  remember();
  load({ ...presets.triangle, nodes: [], links: [], source: '', sink: '' });
};
function placeExamples() {
  const menu = $('examples');
  if (!menu.matches(':popover-open')) return;
  const rect = $('example').getBoundingClientRect();
  menu.style.top = Math.min(rect.bottom + 6, innerHeight - menu.offsetHeight - 8) + 'px';
  menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, rect.left)) + 'px';
}
$('examples').onbeforetoggle = ({ newState, target }) => {
  if (newState === 'open') {
    target.style.left = '8px';
    target.style.top = '8px';
  }
};
$('examples').ontoggle = placeExamples;
window.addEventListener('resize', placeExamples);
function openExample(name) {
  if (!name || locked()) return;
  if ($('examples').matches(':popover-open')) $('examples').hidePopover();
  remember();
  exampleName = name;
  load(examples[name]);
  $('run').focus();
}
$('examples').onclick = e => openExample(e.target.closest('button')?.dataset.example);
$('bottleneck').onclick = () => openExample('bottleneck');
$('open').onclick = () => $('networkFile').click();
$('networkFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    if (file.size > 5 * 1024 ** 2) throw Error(tr('Choose a file up to 5 MB.', '5 MB 이하 파일을 선택하세요.'));
    const scenario = await api('network', JSON.parse(await file.text()));
    if (locked()) return;
    remember();
    load(scenario);
  } catch (error) { notice(tr("Check the experiment file. ", "실험 파일을 확인하세요. ") + error.message); }
};
$('save').onclick = async () => {
  try {
    const scenario = await api('network', { ...s, routing: mode });
    download(`${scenario.source}-${scenario.sink}.network.json`, scenario);
    notice();
  } catch (error) { notice(error.message); }
};
for (const id of ['seed', 'remember', 'end', 'control', 'capacity', 'slots', 'limitMiB', 'reliability', 'flowReliability', 'retries']) {
  $(id).oninput = render;
  $(id).onchange = () => {
    if (!$(id).validity.valid) return;
    remember();
    if (id === 'end') { s.duration = millis(id) || null; syncFlows(); }
    if (id === 'capacity' || id === 'slots') {
      if ($(id).value) link(selected)[id] = +$(id).value;
      else delete link(selected)[id];
    }
    if (['seed', 'limitMiB', 'retries'].includes(id)) s[id] = +$(id).value;
    if (id === 'reliability') s.reliability = $(id).value;
    if (id === 'flowReliability') {
      s.flows ??= flows();
      if ($(id).value) current().reliability = $(id).value;
      else delete current().reliability;
    }
    if (id === 'control') link(selected).control = $(id).value === 'all';
    if (id === 'remember') s.remember = $(id).value === 'keep';
    render();
  };
}
$('undo').onclick = () => {
  const prev = undo.pop();
  packetId = frame = null;
  exampleName = prev.exampleName;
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
  for (const f of s.flows || []) {
    if (f.source === selected) f.source = s.nodes.find(n => n.id !== f.destination)?.id || '';
    if (f.destination === selected) f.destination = s.nodes.find(n => n.id !== f.source)?.id || '';
  }
  rebuild();
};
for (const key of ['source', 'sink']) {
  $(key).onchange = () => {
    remember();
    const f = current(), k = key === 'sink' ? 'destination' : 'source';
    const other = k === 'source' ? 'destination' : 'source';
    if ($(key).value === f[other]) f[other] = f[k];
    f[k] = $(key).value;
    if (!s.flows) Object.assign(s, { source:f.source, sink:f.destination });
    syncFlows();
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
      for (const f of s.faults) if (f.sender) f.sender = rename(f.sender);
      for (const f of s.faults) f.target = Array.isArray(f.target) ? f.target.map(rename)
        : f.target.split(':').map(rename).sort().join(':');
      for (const f of s.flows || []) {
        f.source = rename(f.source);
        f.destination = rename(f.destination);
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
document.onkeydown = (e) => {
   if (e.key !== 'Escape' || $('examples').matches(':popover-open')) return;
   if ($('workbench').getAttribute('aria-pressed') === 'false') records.back();
   else select();
 };

$('pin').onchange = () => {
  remember();
  node(selected).pinned = $('pin').checked;
  render();
};
$('layout').onclick = () => {
  remember();
  arrange(s);
  map.fit();
  render();
};
$('mapFit').onclick = () => map.fit();
$('in').onclick = () => map.zoom(1.65, selected);
$('out').onclick = () => map.zoom(1/1.65);
graph.onwheel = e => {
  if (e.ctrlKey) return;
  e.preventDefault();
  map.zoom(e.deltaY < 0 ? 1.25 : .8, null, e);
};
graph.onclick = (e) => {
  if (pending || e.target.closest('.fault') || (drag?.moved && e.detail)) return;
  const id = e.target.closest('[data-id]')?.dataset.id;
  if (trace) {
    goHop(trace.steps.findIndex(e => e.node === id));
    return;
  }
  if (selected === partition && node(id)) {
    const input = $('group').querySelector(`[value="${id}"]`);
    input.checked = !input.checked;
    render();
    return;
  }
  if ((tool === 'add' || !s.nodes.length) && !id) {
    let i = 1;
    while (node('N' + i)) i++;
    const name = 'N' + i;
    remember();
    s.nodes.push({ id: name, ...map.world(e) });
    if (!s.source) s.source = name;
    else if (!s.sink) s.sink = name;
    for (const f of s.flows || []) {
      if (!f.source) f.source = name;
      else if (!f.destination) f.destination = name;
    }
    rebuild(name);
  } else if (tool === 'connect' && node(id)) {
    if (!first) {
      first = id;
      render();
    } else if (id === first || link(edge(first, id))) {
      $('hint').textContent = id === first ? tr("Select another node.", "다른 노드를 선택하세요.") : tr("These nodes are already linked.", "이미 연결된 노드입니다.");
    } else {
      remember();
      s.links.push({ a: first, b: id, ms: 20 });
      rebuild(edge(first, id));
    }
  } else select(id);
};
graph.onpointerdown = (e) => {
  const pick = e.target.closest('.node .pick');
  if (tool || !e.isPrimary || e.button !== 0 || e.target.closest('.fault')) return;
  drag = { point: !locked() && pick ? node(pick.dataset.id) : null, x: e.clientX, y: e.clientY, pointer: e.pointerId };
  e.target.setPointerCapture(e.pointerId);
};
graph.onpointermove = (e) => {
  if (drag?.pointer !== e.pointerId || !e.buttons) return;
  if (!drag.moved) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
    if (drag.point) saveLayout();
    drag.moved = true;
  }
  if (drag.point) {
    Object.assign(drag.point, map.world(e));
    map.position();
  } else {
    map.pan(e.clientX-drag.x, e.clientY-drag.y);
    drag.x = e.clientX;
    drag.y = e.clientY;
  }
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
  $('directionField').hidden = !rule.directional;
  if (rule.directional) {
    const ends = selected.split(':');
    $('direction').replaceChildren(...ends.map((n,i) => new Option(`${n} → ${ends[1-i]}`,n)));
  }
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
  if (catalog.faults[fault.type].directional) fault.sender = $('direction').value;
  if (locked()) {
    if (pending) return;
    applying = false;
    command('fault', { fault });
  }
  else {
    remember();
    s.faults.push(fault);
    render();
  }
};
$('incidents').onclick = (e) => {
  const fault = frame.faults.get(+e.target.dataset.clear);
  if (fault) command('clear', { target: fault.target });
};
$('run').onclick = () => {
  if (draft) {
    settingsOpen = false;
    return command('relaunch', { scenario: s, mode });
  }
  if (busy) return command('stop');
  settingsOpen = false;
  select(selected);
  $('when').value = 'now';
  command('start', { scenario: s, mode });
};
$('delivery').onchange = () => {
  if (!locked() && $('delivery').value === 'repeat') {
    select(null,true);
    $('pattern').value = 'repeat';
    $('pattern').onchange();
    $('delivery').value = 'single';
    $('period').focus();
  }
  render();
};
$('interval').oninput = $('amount').oninput = render;
$('send').onclick = () => {
  const flow = current().id;
  if (frame.summary.repeats[flow]) return command('repeat-stop', { flow });
  const delivery = $('delivery').value;
  command('send', { flow, count: delivery === 'batch' ? +$('amount').value : 1,
    interval: delivery === 'repeat' ? +$('interval').value : null });
};

function update(id, html) {
  // Preserve focused packet and clear buttons across unchanged polls.
  const el = $(id);
  if (el.innerHTML !== html) el.innerHTML = html;
}

function inspect(view, faults) {
  const group = selected === partition;
  const relevant = faults.filter((f) => group ? f.type === 'partition' : affects(f, selected));
  const isNode = node(selected);
  const n = view?.nodes.get(selected);
  const state = n && (past && n.status === 'running' ? archive ? tr("Replay", "기록 재생") : tr("Replay", "다시 보기") : states[n.status]);
  $('identity').textContent = !view ? isNode ? tr("Node", "노드") : group ? tr("Choose the nodes for one side.", "한쪽에 둘 노드를 선택하세요.") : tr("Link", "링크")
    : n ? `${state}${n.pid ? ` · PID ${n.pid} · TCP :${n.port}` : ''}`
    : group ? tr("Choose the nodes for one side.", "한쪽에 둘 노드를 선택하세요.") : view.connections.has(selected) ? tr("TCP connected", "TCP 연결됨") : tr("TCP disconnected", "TCP 미연결");
  $('expand').hidden = group || !view;
  $('expand').textContent = expanded ? tr("Hide details", "상세 접기") : isNode ? tr("Process details ›", "프로세스 상세 ›") : tr("Link details ›", "링크 상세 ›");
  $('expand').setAttribute('aria-expanded', expanded);
  $('observation').hidden = !view || !expanded;
  if (view && !group) {
    update('brief', n ? nodeBrief(view, selected, current()) : linkBrief(view, link(selected)));
    if (expanded) update('observation', n ? nodeDetails(view, selected, state) : linkDetails(view, selected, link(selected), relevant));
  } else update('brief','');
  update('active', relevant.map(f => `<b>${faultText(f)} · ${f.start == null ? tr("Applying", "적용 중") : tr("Applied", "적용됨")}</b>`).join('<br>'));
  const schedule = $('when').value === 'plan';
  const blocked = !!past || !!batchId || !!archive || relevant.some(f => !f.duration && f.target === selected);
  $('faultPanel').hidden = group || blocked;
  $('faultPanel').textContent = applying ? tr("Collapse ▴", "접기 ▴") : view ? tr("Inject fault ▾", "장애 주입 ▾") : tr("Schedule fault ▾", "장애 예약 ▾");
  $('faultPanel').setAttribute('aria-expanded', applying);
  $('apply').hidden = blocked || !applying;
  $('apply').disabled = locked() && (!live() || !!pending);
  $('schedule').hidden = !schedule;
  $('inject').textContent = schedule ? tr("Schedule fault", "장애 예약") : tr("Apply now", "지금 적용");
  let invalid = '';
  if (!$('apply').hidden) {
    if (group && (!groupMembers().length || groupMembers().length === s.nodes.length)) invalid = tr("Select some but not all nodes.", "전체 중 일부 노드를 선택하세요.");
    else if (!$('valueField').hidden && !$('value').validity.valid) invalid = tr("Enter an integer from 1 to {0}.", "1~{0} 사이의 정수를 입력하세요.", $('value').max);
    else if (schedule && (!$('at').validity.valid || millis('at') <= (view?.summary.elapsed ?? -1))) invalid = tr("Check the start time.", "시작 시각을 확인하세요.");
    else if (schedule && s.duration && millis('at') + millis('duration') > s.duration) invalid = tr("Choose a time within the run.", "실행 시간 안으로 정하세요.");
    else if (schedule && view?.summary.reserved >= 100) invalid = tr("Up to 100 pending or active faults.", "대기·진행 중인 예약은 100개까지 가능합니다.");
    else if (schedule && !view && s.faults.length >= 10000) invalid = tr("Up to 10,000 faults can be scheduled.", "장애 일정은 10,000개까지 저장할 수 있습니다.");
    else if (schedule && !$('duration').validity.valid) invalid = tr("Duration must be at least 0.001 s.", "기간은 0.001 초 이상입니다.");
  }
  $('inject').disabled = !!invalid;
  return invalid;
}

function render() {
  const view = past || frame;
  main.classList.toggle('trial', !!batchId);
  const r = view?.summary;
  const frozen = locked();
  const running = (busy && !draft) || past ? view : null;
  const start = pending?.path === 'start';
  const error = view?.error;
  const faults = running ? activeFaults(view) : [];
  if (!packetId) trace = null;
  main.classList.toggle('tracing', !!trace);
  $('journey').hidden = $('traceTitle').hidden = $('hopNote').hidden = !trace;
  panel.hidden = !selected && (!settingsOpen || frozen);
  const obstructs = selected && (faults.some(f => affects(f,selected)) || innerWidth < 1160 || innerHeight < 830);
  main.classList.toggle('docked', !panel.hidden && (!running || expanded || applying || obstructs || s.nodes.length >= 10));
  main.classList.toggle('editing', !frozen);
  $('near').hidden = !selected || selected === partition;
  const focus = trace ? trace.steps[hop]?.node : selected === partition ? groupMembers() : first || selected;
  map.draw(running, focus, faults, error, trace, live() && !pending);
  if (trace) journey(trace,hop);
  $('mapFit').disabled = !s.nodes.length;
  const choice = graph.querySelector('.node .pick[aria-pressed=true],.link .pick[aria-pressed=true]');
  if (choice && !main.classList.contains('docked')) {
    const item = choice.parentElement;
    panel.classList.toggle('right', item.offsetLeft > graph.clientWidth / 2);
    panel.classList.toggle('lower', item.offsetTop < graph.clientHeight * .43);
  }
  update('incidents', faults.map(f => `<div class="row" data-kind="${f.type}"><b>${targetText(f.target)} · ${faultText(f)}</b>${f.duration ? tr("Until {0} s", "{0} 초까지", seconds(f.at+f.duration)) : live() ? `<button data-clear="${f.fid}" ${pending ? 'disabled' : ''}>${catalog.faults[f.type].clear}</button>` : ''}</div>`).join(''));
  $('history').hidden = !frame;
  $('partition').hidden = !!archive || !!batchId;
  $('partition').disabled = s.nodes.length < 2 || (frozen && !live()) || !!pending;
  $('return').hidden = !past && !archive;
  $('return').textContent = archive ? tr("Back to bench", "작업대로") : busy ? tr("Back to live", "실시간으로") : tr("Back to editing", "편집으로");
  document.querySelector('main').classList.toggle('observing', !!running);
  if (view) {
    overview(view, past?.horizon ?? frame.summary.elapsed, view.at, trace);
    $('moment').disabled = !!pending || !!batchId;
    timeline(frame, past?.summary.elapsed, past?.horizon, view.arrivals);
    eventList(view, trace, eventLimit);
    $('scrub').disabled = !!pending || !!batchId;
  }
  $('status').textContent = start ? states.starting : pending?.path === 'stop' ? tr("Stopping", "중지 중")
    : error ? `${error.node} ${error.startup ? tr("Failed to start", "기동 실패") : tr("Run error", "실행 오류")}` : states[r?.status] || tr("Not started", "실행 전");
  if (live() && !pending) $('status').textContent = tr('Running · {0} s', '실행 중　{0} 초', seconds(r.elapsed));
  $('status').dataset.state = past ? 'replay' : error ? 'error' : start ? 'starting' : pending?.path === 'stop' ? 'draining' : r?.status || '';
  $('run').textContent = busy ? tr("Stop run", "실행 중지") : tr("Run", "실행");
  if (past) $('status').textContent = tr("{0} · Read-only", "{0} · 읽기 전용", archive ? tr("Record", "기록") : tr("Replay", "다시 보기"));
  if (draft) {
    $('status').textContent = tr("Running · Draft", "실행 중 · 초안");
    $('run').textContent = tr("Stop and restart", "중지 후 새로 실행");
  }
  if (batchId && busy) {
    const [round,total] = String(progress).split('/').map(Number);
    update('status', `${gauge(round,total,total)}${progress} · ${$('mode').selectedOptions[0].text} · ${states[r?.status] || states.starting}`);
  }
  $('run').disabled = !!past || !!pending || ((!busy || draft) && !!validation());
  $('run').hidden = !!archive || !!past;
  $('records').disabled = !!pending;
  $('results').disabled = !!pending || busy;
  $('draft').hidden = !busy || !!batchId || !!past;
  $('draft').disabled = !!pending;
  $('draft').textContent = draft ? tr("Back to run", "실행 화면으로") : savedDraft ? tr("Resume editing draft", "초안 이어서 편집") : tr("Edit draft", "초안 편집");
  $('copy').hidden = busy || !frame;
  $('modes').hidden = frozen || !!draft;
  $('modes').disabled = !!validation();
  $('manualLimit').hidden = !!s.duration;
  for (const id of ['limitMiB','reliability','flowReliability','retries']) $(id).disabled = frozen;
  $('save').disabled = frozen || !!validation();
  $('auto').textContent = !s.flows && s.duration && !s.sends ? tr("Auto-send · Every {0} ms", "자동 전송 · {0} ms마다", s.interval) : '';
  for (const id of [...flowInputs, 'editFlow']) $(id).disabled = frozen;
  $('addFlow').disabled = frozen || flows().length >= 8 || s.nodes.length < 2;
  $('removeFlow').disabled = frozen || flows().length <= 1;
  for (const key of ['new', 'example', 'timeout', 'mode', 'seed', 'remember', 'end', 'open']) $(key).disabled = frozen;
  $('source').disabled = $('sink').disabled = frozen || s.nodes.length < 2;
  $('add').disabled = frozen || s.nodes.length >= 30;
  $('layout').disabled = frozen || s.nodes.length < 2;
  $('connect').disabled = frozen || s.nodes.length < 2 || s.links.length >= 60;
  $('undo').disabled = frozen || !undo.length;
  for (const action of ['add', 'connect']) $(action).setAttribute('aria-pressed', tool === action);
  graph.dataset.tool = tool || '';
  update('counts', tr("Nodes {0} / 30 · Links {1} / 60", "노드 {0} / 30 · 링크 {1} / 60", s.nodes.length, s.links.length));
  $('startHere').hidden = frozen || !!view || !!selected || !!tool || s.nodes.length < 2;
  $('networkName').textContent = catalog.examples[exampleName]?.name || (archive ? tr("Replay", "기록 재생") : draft ? tr("Draft", "초안") : s.nodes.length ? tr("My network · {0}", "내 망 · {0}", s.nodes.length) : tr("New network", "새 망"));
  const policy = s.reliability || 'hop';
  update('context', `${symbol(mode)}${modes[mode]}　/　${symbol(policy)}${catalog.reliability[policy]}`);
  $('intro').textContent = `${current().source} → ${current().destination}`;
  $('bottleneck').hidden = !!exampleName || !examples?.bottleneck;
  const automatic = flows().some(f => f.pattern.type !== 'manual') || s.sends?.length || s.repeats?.length;
  $('nextStep').textContent = catalog.examples[exampleName]?.guide || (automatic
    ? tr("Start the run to send packets on schedule.", "실행하면 일정에 따라 자동으로 보냅니다.")
    : tr("Start the run, then select Send to send a packet.", "실행 후 보내기를 눌러 패킷을 전송하세요."));
  $('editFlow').hidden = flows().length === 1;
  $('removeFlow').hidden = $('removeFlow').disabled;
  $('editFlow').parentElement.hidden = frozen && flows().length === 1;
  $('configure').textContent = frozen ? ($('flowState').hidden ? tr("Flow details", "흐름 상세") : tr("Hide flow details", "흐름 접기")) : tr("Flow and network settings", "흐름과 망 설정");
  $('configure').setAttribute('aria-expanded', frozen ? !$('flowState').hidden : settingsOpen);
  if (!frozen) $('flowState').hidden = true;
  $('hint').textContent = start ? tr("Starting nodes and checking TCP connections.", "노드를 시작하고 TCP 연결을 확인합니다.")
    : past ? (busy ? tr("The network keeps running during replay.", "다시 보는 동안에도 망은 계속 실행됩니다.") : tr("Replay", "다시 보기"))
    : batchId ? tr("Only status is available during comparison.", "비교 실행 중에는 상태만 볼 수 있습니다.")
    : frozen ? (selected ? '' : tr("Select a node or link to inspect it.", "노드나 링크를 눌러 상태를 확인하세요."))
    : tool === 'add' || !s.nodes.length ? tr("Select an empty spot to add a node.", "빈 곳을 눌러 노드를 놓으세요.")
    : tool === 'connect' ? (first ? tr("Choose a node to connect to {0}.", "{0}에 연결할 노드를 선택하세요.", first) : tr("Select the two nodes to link.", "연결할 두 노드를 차례로 선택하세요."))
    : selected ? ''
    : tr("Drag nodes to move them, or select a node or link to edit it.", "노드를 끌어 옮기거나, 노드와 링크를 눌러 편집하세요.");
  $('edit').hidden = frozen || selected === partition;
  $('inspect').hidden = !running;
  $('when').hidden = !frozen;
  $('plan').hidden = frozen;
  if (!frozen) plans();
  let invalid = frozen ? '' : validation();
  if (selected && !running && frozen) $('apply').disabled = true;
  if (selected && (running || !frozen)) {
    if (!running) $('when').value = 'plan';
    const faultError = inspect(running, faults);
    invalid ||= faultError;
  }
  $('validation').textContent = invalid;
  const f = current(), src = running?.nodes.get(f.source);
  const groups = view?.byFlow || {};
  const rate = Object.values(groups).reduce((sum, x) => sum + x.rate, 0);
  update('route', error ? (error.startup ? tr("Failed to start", "기동 실패") : tr("Run error", "실행 오류"))
    : live() || past ? flows().filter(x => !scope || x.id === scope).map(x => {
      const n = view.nodes.get(x.source);
      const group = view.byFlow[x.id];
      const waiting = [...n.pending.values()].filter(e => e.flow === x.id).length;
      const rule = catalog.reliability[x.reliability || s.reliability || 'hop'];
      return tr("{0} · {1}　{2} · Source ACKs pending {3} · Recent {4}/s", "{0} · {1}　{2} · 출발지 ACK 대기 {3} · 최근 {4} 건/초", x.id, n.status === 'running' ? pathText(n.tables[x.id]?.path || []) : states[n.status], rule, waiting, group.rate);
    }).join('\n') : frozen ? tr("Checking", "확인 중") : tr("Available during a run", "실행 후 표시"));
  update('pair', `<b>${f.id}</b> · <span>${f.source || '—'}</span> → <span>${f.destination || '—'}</span>`);


  update('shares', view && flows().length > 1 ? tr("Arrivals in the last 2 s ", "최근 2 초 도착 ") + Object.entries(groups).map(([id,x]) =>
    `<button data-scope="${id}" aria-pressed="${id === scope}">${tr("{0}{1} · {2}/s · {3}", "{0}{1} · {2} 건/초 · {3}", gauge(x.rate,rate), id, x.rate, rate ? Math.round(100*x.rate/rate)+' %' : '—')}</button>`).join('') : '');
  $('batch').hidden = $('delivery').value !== 'batch';
  $('repeat').hidden = $('delivery').value !== 'repeat';
  const repeat = !past && r?.repeats?.[f.id];
  if (repeat) {
    $('delivery').value = 'repeat';
    $('interval').value = repeat;
    $('batch').hidden = true;
    $('repeat').hidden = false;
  }
  $('delivery').disabled = $('interval').disabled = $('amount').disabled = repeat || !!past || !!batchId;
  $('send').hidden = !frozen || !!past || !!batchId;
  $('send').textContent = repeat ? tr("Stop repeating", "반복 중단") : tr("Send", "보내기");
  const badAmount = (!$('batch').hidden && !$('amount').validity.valid) || (!$('repeat').hidden && !$('interval').validity.valid);
  $('send').disabled = !live() || !!pending || (!repeat && (src?.status !== 'running' || badAmount));
  const counts = view?.counts;
  update('totals', counts ? tr("{0} · Sent {1}　Arrived {2}　Retries {3}", "{0} · 보냄 {1}　도착 {2}　재전송 {3}", view.flow || tr("All", "전체"), counts.send, counts.deliver, counts.retry) : '');
  const latest = view?.latest;
  update('packet', !past && badAmount ? ($('batch').hidden ? tr("Interval: 100–10,000 ms", "간격: 100~10,000 ms") : tr("Batch: 2–20 packets", "묶음: 2~20 건")) : latest
    ? `${tr("{0} s　{1} ", "{0} 초　{1} ", seconds(latest.t), latest.kind === 'deliver' ? `<span class="arrival">${tr("Arrived · {0} ms", "도착 · {0} ms", latest.ms)}</span>` : latest.kind === 'send' ? tr("Transmission", "전송") : tr("Retry limit reached", "재전송 한도 도달"))}<button data-packet="${latest.id}" data-flow="${latest.flow || ''}">${tr("Trace {0} #{1} ›", "{0} #{1} 추적 ›", latest.flow || '', latest.id)}</button>`
    : running ? tr("No packets sent yet.", "아직 보낸 패킷이 없습니다.") : '');
  if (batchId) for (const button of main.querySelectorAll('[data-packet]')) button.disabled = true;
}

async function api(path, body, lang = language) {
  const suffix = lang === 'ko' ? (path.includes('?') ? '&lang=ko' : '?lang=ko') : '';
  const response = await fetch('/api/' + path + suffix, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}

function lastPlan() {
  let end = 0;
  for (const f of s.faults) end = Math.max(end, f.at + f.duration);
  for (const {pattern:p} of s.flows || []) if (p.at != null) end = Math.max(end, p.until || p.at + 1);
  for (const item of s.repeats || []) end = Math.max(end, item.until);
  for (const item of s.sends || []) end = Math.max(end, item.at + 1);
  return end;
}
function plans() {
  const items = s.faults.map((f, i) => `<div>${tr("{0}–{1} s\n    ", "{0}–{1} 초\n    ", seconds(f.at), seconds(f.at + f.duration))}<b>${targetText(f.target)} · ${faultText(f)}</b><button data-remove="${i}">${tr("Delete", "삭제")}</button></div>`);
  if (s.sends?.length) items.push(`<div>${tr("Send {0} packets\n    ", "전송 {0} 건\n    ", s.sends.reduce((n, x) => n + x.count, 0))}<details><summary>${tr("Scheduled sends", "시각별 전송")}</summary>${s.sends.map((x, i) => `<div>${tr("{0} · {1} s · {2} packets\n    ", "{0} · {1} 초 · {2} 건\n    ", x.flow || flows()[0].id, seconds(x.at), x.count)}<button data-unsend="${i}">${tr("Delete", "삭제")}</button></div>`).join('')}</details><button data-unsend="all">${tr("Clear scheduled sends", "전송 일정 비우기")}</button></div>`);
  for (const f of flows()) {
    const p = f.pattern;
    if (p.type === 'repeat') items.push(`<div>${tr("{0} · {1}–{2} · Every {3} ms", "{0} · {1}–{2} · {3} ms마다", f.id, seconds(p.at), p.until ? seconds(p.until)+tr(" s", " 초") : tr("End", "종료"), p.interval)}</div>`);
    if (['batch','single'].includes(p.type)) items.push(`<div>${tr("{0} · {1} s · {2} packets", "{0} · {1} 초 · {2} 건", f.id, seconds(p.at), p.count || 1)}</div>`);
  }
  s.repeats?.forEach((p,i) => items.push(`<div>${tr("{0} · {1}–{2} s · Every {3} ms ", "{0} · {1}–{2} 초 · {3} ms마다 ", p.flow, seconds(p.at), seconds(p.until), p.interval)}<button data-period="${i}">${tr("Delete", "삭제")}</button></div>`));
  update('plans', items.join('') || tr("Nothing scheduled.", "예약된 일정이 없습니다."));
  $('scheduleFault').disabled = !s.nodes.length;
  $('sendAt').disabled = $('delivery').value === 'repeat';
  $('scheduleSend').disabled = !$('sendAt').validity.valid || !!validation() || $('delivery').value === 'repeat'
    || ($('delivery').value === 'batch' && !$('amount').validity.valid) || (s.duration && millis('sendAt') >= s.duration);
}
$('plans').onclick = (event) => {
  const { remove, unsend, period } = event.target.dataset;
  if (remove == null && unsend == null && period == null) return;
  remember();
  if (period != null) s.repeats.splice(+period, 1);
  else if (remove != null) s.faults.splice(+remove, 1);
  else if (unsend === 'all') delete s.sends;
  else s.sends.splice(+unsend, 1);
  syncFlows();
  render();
};
$('sendAt').oninput = render;
$('scheduleSend').onclick = () => {
  remember();
  s.sends ??= [];
  s.sends.push({ flow:editing, at: millis('sendAt'), count: $('delivery').value === 'batch' ? +$('amount').value : 1 });
  syncFlows();
  s.sends.sort((a, b) => a.at - b.at);
  render();
};
$('scheduleFault').onclick = () => {
  if (!selected) select(s.links.length ? linkId(s.links[0]) : s.source);
  applying = true;
  render();
  $('type').focus();
};
$('axis').onchange = () => {
  $('trialOrder').innerHTML = $('axis').value === 'reliability'
    ? tr("{0}{1} · Apply to all flows in this order: {2}.", "{0}{1} · 모든 흐름에 {2} 순으로 적용합니다.", symbol(mode), modes[mode], Object.entries(catalog.reliability).map(([k,v]) => symbol(k)+v).join(' → '))
    : Object.entries(modes).map(([k,v]) => symbol(k)+v).join(' → ') + tr(" using the same settings.", " 순으로 같은 조건에서 실행합니다.");
};
$('modes').onclick = () => {
  $('axis').onchange();
  $('trialEnd').value = (s.duration || Math.max(6000, lastPlan() + 1000)) / 1000;
  $('trialInterval').value = $('interval').value || s.interval;
  $('autoSend').hidden = !!s.sends?.length || !!s.flows;
  trialPlan();
  records.setup();
};
function trialPlan() {
  const duration = millis('trialEnd');
  if (!$('trialEnd').validity.valid || !$('trialInterval').validity.valid || duration < lastPlan()) {
    $('trialInfo').textContent = tr("Check the run time and send interval.", "실행 시간과 전송 간격을 확인하세요.");
    return;
  }
  let count = (s.sends || []).reduce((n,x) => n + x.count, 0);
  if (!$('autoSend').hidden) count = Math.ceil(duration / +$('trialInterval').value);
  for (const p of [...(s.flows || []).map(f => f.pattern), ...(s.repeats || [])]) {
    if (p.type === 'repeat') count += Math.ceil(((p.until || duration) - p.at) / p.interval);
    else if (p.type !== 'manual') count += p.count || 1;
  }
  $('trialInfo').textContent = tr("{0} faults per run · {1} packets planned", "한 번에 장애 {0} 건 · 전송 예정 {1} 건", s.faults.length, count) + (count ? '' : tr(" · Compare routes without sending packets.", " · 패킷 없이 경로만 비교합니다."));
}
$('trialEnd').oninput = $('trialInterval').oninput = trialPlan;
$('fromRecords').onclick = () => records.list();
$('cancelTrials').onclick = () => records.back();
$('startTrials').onclick = () => {
  const invalid = ['trialEnd', 'trialsCount', 'trialInterval'].find(id => !$(id).validity.valid);
  if (invalid) {
    $(invalid).setCustomValidity(invalid === 'trialsCount' ? tr('Runs per method: 1–10', '방식별 반복: 1~10회') :
      tr('Check the run time and send interval.', '실행 시간과 전송 간격을 확인하세요.'));
    $(invalid).reportValidity();
    $(invalid).setCustomValidity('');
    return;
  }
  const scenario = { ...s, duration: millis('trialEnd'), interval: +$('trialInterval').value };
  if (!scenario.sends?.length) delete scenario.sends;
  if (lastPlan() > scenario.duration) {
    $('trialInfo').textContent = tr("End the run after the last scheduled action.", "마지막 일정보다 늦게 종료하세요.");
    return;
  }
  records.back();
  workspace = { scenario: s, mode };
  command('start', { mode: $('axis').value, scenario: {...scenario, routing:mode}, repetitions: +$('trialsCount').value });
};
let savedDraft, draftChanged;
$('draft').onclick = () => {
  clearTimeout(timer);
  request++;
  if (draft) {
    savedDraft = draftChanged ? { scenario: s, mode } : null;
    draft = false;
    poll(true);
  } else {
    const next = savedDraft || { scenario: s, mode };
    draftChanged = !!savedDraft;
    draft = true;
    packetId = frame = null;
    undo.length = 0;
    load(next.scenario, next.mode);
  }
};
function openRecord(key, at, packet, selectedFlow) {
  if (!archive) workspace = { scenario: s, mode, scope, exampleName };
  exampleName = '';
  if (selectedFlow != null) scope = selectedFlow;
  archive = key;
  cursor = at;
  frame = past = null;
  packetId = packet;
  trace = null;
  selected = null;
  notice(tr("Loading records…", "기록을 불러오는 중…"));
  eventLimit = 80;
  poll();
}
async function copy(key, range) {
  try {
    const query = range ? `&from=${range[0]}&to=${range[1]}` : '';
    const scenario = await api(`conditions?key=${key}${query}`);
    if (busy) return;
    const previous = archive ? workspace : null;
    packetId = trace = null;
    archive = past = cursor = null;
    if (previous) load(previous.scenario, previous.mode);
    remember();
    load(scenario);
    if (range) notice(tr("Copied {0}–{1} s starting at 0 s. Faults are trimmed to the selected range.", "{0}–{1} 초를 0 초부터 복사했습니다. 경계에 걸친 장애는 구간 안의 시간만 남겼습니다.", seconds(range[0]), seconds(range[1])));
  } catch (e) { notice(e.message); }
}
const records = review(api, openRecord, copy, () => scope);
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
    if (body.fault?.type === 'partition' && !body.fault.duration) select();
  } catch (e) {
    notice(e.message);
    pending = null;
    render();
    if (busy && !draft) poll();
    return;
  }
  await poll();
}

async function loadCatalog(lang) {
  return catalogs[lang] ??= await api('catalog', undefined, lang);
}

function localizeOptions() {
  for (const [id, names] of Object.entries({
    mode: modes, reliability: catalog.reliability, flowReliability: catalog.reliability, type: kinds,
  })) {
    for (const option of $(id).options) option.text = names[option.value] ?? tr('Default', '기본값');
  }
  for (const button of $('examples').children) {
    const { name, description } = catalog.examples[button.dataset.example];
    button.querySelector('b').textContent = tr('Open {0}', '{0} 열기', name);
    button.lastChild.textContent = description;
  }
  if ($('flow').options.length) $('flow').options[0].text = tr('All flows', '모든 흐름');
  if ($('find').options.length) $('find').options[0].text = tr('Find on map', '지도에서 찾기');
  const rule = catalog.faults[$('type').value];
  if (rule) $('parameter').textContent = rule.parameter;
  if (selected) $('remove').textContent = node(selected) ? tr('Delete node', '노드 삭제') : tr('Delete link', '링크 삭제');
  $('near').dataset.short = tr('Nearby', '주변만');
  $('logs').textContent = $('logPanel').hidden ? tr('Timeline · All events ›', '시간축 · 전체 사건 ›') : tr('Collapse ▴', '접기 ▴');
  placeExamples();
}

$('language').onchange = async ({ target }) => {
  const next = target.value;
  target.disabled = true;
  try {
    const data = await loadCatalog(next);
    setLanguage(next);
    localStorage?.setItem(languageKey, language);
    configure(data);
    localizeOptions();
    notice();
    render();
    if (!$('trials').hidden) {
      $('axis').onchange();
      trialPlan();
    }
    await records.localize();
  } catch (e) {
    target.value = language;
    notice(e.message);
  } finally {
    target.disabled = false;
  }
};

async function poll(initial = false) {
  clearTimeout(timer);
  const ticket = ++request;
  try {
    if (!catalog.modes) {
      configure(await loadCatalog(language));
      $('mode').replaceChildren(...Object.entries(modes).map(([k, name]) => new Option(name, k)));
      for (const id of ['reliability','flowReliability']) {
        $(id).replaceChildren(...Object.entries(catalog.reliability).map(([k, name]) => new Option(name, k)));
      }
      $('flowReliability').prepend(new Option(tr("Default", "기본값"), ''));
      $('retries').max = catalog.maxRetries;
      $('examples').replaceChildren(...Object.entries(catalog.examples).map(([key, { description }]) => {
        const button = document.createElement('button'), label = document.createElement('b');
        button.dataset.example = key;
        button.append(label, document.createTextNode(description));
        return button;
      }));
      localizeOptions();
    }
    presets ??= await api('presets');
    if (!examples) {
      examples = await api('examples');
      for (const button of $('examples').children) {
        const { nodes, links } = examples[button.dataset.example];
        const points = new Map(nodes.map(n => [n.id,n]));
        const lines = links.map(({a,b}) => `<path d="M${points.get(a).x} ${points.get(a).y}L${points.get(b).x} ${points.get(b).y}"/>`);
        const dots = nodes.map(n => `<circle cx="${n.x}" cy="${n.y}" r="52"/>`);
        button.insertAdjacentHTML('afterbegin',`<svg aria-hidden="true" viewBox="-30 -20 1020 420">${lines.join('')}${dots.join('')}</svg>`);
      }
    }
    const query = new URLSearchParams({ limit: eventLimit });
    if (archive) query.set('key', archive);
    windowQuery(query, archive || frame?.summary.key);
    if (packetId) query.set('packet', packetId);
    if (scope && s?.flows && frame && !initial) query.set('flow', scope);
    // Keep the entire packet log even when the map moves to an earlier receipt.
    let snapshot;
    if (packetId && frame && (!trace || busy)) {
      snapshot = await api('view?' + query);
      if (ticket !== request) return;
      const next = observe(snapshot.view);
      if (!trace) {
        hop = 0;
        map.fit();
        if (!$('logPanel').hidden) $('logs').click();
        cursor = next.log.find(e => e.kind === 'send')?.t ?? next.log[0]?.t ?? next.at;
      }
      frame = next;
      trace = packetTrace(next,packetId);
      busy = !archive && snapshot.busy;
    }
    if (cursor != null && frame && !busy) {
      query.set('key', frame.summary.key);
      query.set('at', cursor);
      const result = await api('view?' + query);
      if (ticket !== request) return;
      past = observe(result.view);
      past.summary = { ...past.summary, elapsed: past.at, status: 'replay', repeat: null };
      past.horizon = frame.summary.elapsed;
      if ($('notice').textContent === tr("Loading records…", "기록을 불러오는 중…")) notice();
      render();
      return;
    }
    const state = snapshot || await api('view?' + query);
    if (ticket !== request) return;
    const wasBatch = batchId;
    const changed = frame?.summary.key !== state.view?.summary.key;
    busy = !archive && state.busy;
    group = state.group;
    batchId = busy && state.batch;
    pending = null;
    if ([tr("Disconnected from the server.", "서버와 연결이 끊어졌습니다."),tr("Loading records…", "기록을 불러오는 중…")].includes($('notice').textContent)) notice();
    if (initial && !busy && !savedDraft) exampleName = '';
    if (initial && !busy) {
      load(savedDraft?.scenario || presets.triangle, savedDraft?.mode);
      savedDraft = null;
    }
    else if (wasBatch && !busy) {
      frame = past = packetId = cursor = null;
      load(workspace?.scenario || s, workspace?.mode || mode);
      if (state.progress.every((status) => status === 'finished')) records.modes(wasBatch);
      else records.list();
    } else if (state.view) {
      if (!snapshot) frame = observe(state.view);
      if (batchId) progress = `${state.progress.indexOf(frame.summary.status) + 1}/${state.progress.length}`;
      if (changed) {
        past = null;
        if (!archive) packetId = null;
        if (archive || initial || batchId || !s) load(frame.scenario, frame.summary.mode);
        if (batchId) cursor = null;
        if (archive) cursor ??= Math.max(0, frame.summary.elapsed - 1);
        if (archive && packetId) {
          beforeTrace = cursor;
          return poll();
        }
        if (scope && s.flows && !query.has('flow')) return poll();
      }
      if (cursor != null) {
        query.set('key', frame.summary.key);
        query.set('at', cursor);
        const result = await api('view?' + query);
        if (ticket !== request) return;
        const horizon = packetId ? frame.summary.elapsed : past?.horizon ?? frame.summary.elapsed;
        past = observe(result.view);
        past.summary = { ...past.summary, elapsed: past.at, status: 'replay', repeat: null };
        past.horizon = horizon;
      }
      if (!busy && !past && !packetId && savedDraft) {
        const next = savedDraft;
        savedDraft = frame = null;
        load(next.scenario,next.mode);
        notice(tr("The run ended. Your draft is open again; see Run records for the results.", "실행이 끝나 편집하던 초안으로 돌아왔습니다. 결과는 실행 기록에서 볼 수 있습니다."));
        return;
      }
      if (frame.summary.recordingError != null) notice(tr("Recording stopped at {0} s. Check storage space.", "{0} 초에 기록 중단 · 저장 공간을 확인하세요.", seconds(frame.summary.recordingError)));
      if (!busy && !past && selected === partition) select();
      else render();
    }
    document.querySelector('main').hidden = $('workbench').getAttribute('aria-pressed') === 'false';
    if (initial) $('language').disabled = false;
    if (busy) timer = setTimeout(poll, 120);
  } catch (e) {
    if (ticket !== request) return;
    pending = null;
    notice(e instanceof TypeError ? tr("Disconnected from the server.", "서버와 연결이 끊어졌습니다.") : e.message);
    if (initial && !s) $('status').textContent = tr("Reconnecting…", "다시 연결하는 중…");
    if (archive && !frame) {
      $('return').hidden = false;
      $('return').textContent = tr("Back to bench", "작업대로");
    }
    if (!archive) timer = setTimeout(() => poll(initial), 1000);
  }
}
poll(true);
