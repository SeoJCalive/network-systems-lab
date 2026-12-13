import { bindStaticCopy, languages, language, setLanguage, tr } from './language.js';
import { catalog, configure, modes, states, kinds, faultText, pathText, targetText, seconds, gauge, symbol } from './copy.js';
import { edge, observe, packetTrace, activeFaults, affects } from './trace.js';
import { review, download } from './review.js';
import { nodeDetails, linkDetails, nodeBrief, linkBrief } from './inspector.js';
import { timeline, eventList, controls, windowQuery, overview, journey } from './timeline.js';
import { topology, arrange } from './map.js';

const $ = (id) => document.getElementById(id);
const languageKey = 'nsl.language';
const catalogs = {};
bindStaticCopy(document.documentElement);
for (const [code, { name }] of Object.entries(languages)) {
  const option = new Option(name, code);
  option.lang = code;
  $('language').add(option);
}
const desktop = await api('preferences');
setLanguage(desktop ? desktop.language : localStorage.getItem(languageKey));
$('uiScale').value = (desktop ? desktop.scale : localStorage.getItem('nsl.scale')) || 'auto';
$('preferences').onclick = () => $('options').showModal();

async function savePreferences() {
  const scale = $('uiScale').value;
  if (desktop) await api('preferences', { language, scale });
  else {
    localStorage.setItem(languageKey, language);
    localStorage.setItem('nsl.scale', scale);
  }
}
$('uiScale').onchange = async () => {
  fitWindow();
  try { await savePreferences(); } catch (e) { notice(e.message); }
};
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
  $('flow').replaceChildren(new Option(tr('all_flows'), ''), ...items.map(x => new Option(`${x.id} · ${x.source} → ${x.destination}`, x.id)));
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
const header = document.querySelector('header');
const secondary = ['save', 'open', 'new', 'results', 'records', 'copy', 'draft', 'example'].map($);
function fitHeader() {
  const menu = $('overflow');
  if (menu.matches(':popover-open')) return;
  header.classList.remove('compact');
  const visible = secondary.filter(b => !b.hidden && getComputedStyle(b.parentElement).display !== 'none');
  for (const b of secondary) b.classList.remove('icon', 'folded');
  $('more').hidden = true;
  const crowded = () => header.scrollWidth > header.clientWidth;
  for (const b of visible) {
    if (!crowded()) break;
    b.title = b.textContent;
    b.classList.add('icon');
  }
  const folded = [];
  for (const b of visible) {
    if (!crowded()) break;
    if (!b.offsetWidth || b.id === 'example') continue;
    $('more').hidden = false;
    b.classList.add('folded');
    folded.push(b);
  }
  if (crowded()) header.classList.add('compact');
  menu.replaceChildren(...folded.map(b => {
    const item = document.createElement('button');
    item.dataset.command = b.id;
    item.textContent = b.textContent;
    item.disabled = b.disabled;
    item.onclick = () => { menu.hidePopover(); b.click(); };
    return item;
  }));
}

function fitWindow() {
  const scale = Math.min(Number($('uiScale').value) / 100 || 1, innerWidth / 1280, innerHeight / 720);
  document.body.style.zoom = scale;
  document.body.style.height = (innerHeight / scale) + 'px';
  if ($('overflow').matches(':popover-open')) $('overflow').hidePopover();
  fitHeader();
  placeExamples();
}
$('overflow').ontoggle = () => { if (!$('overflow').matches(':popover-open')) fitHeader(); };
window.addEventListener('resize', fitWindow);
fitWindow();
const watchHeader = new ResizeObserver(fitHeader);
for (const node of header.querySelectorAll('nav, .launch, .navigation, .files, #status, #run')) watchHeader.observe(node);

const tabs = [...$('tabs').children];
let activeTab, tabMode;
function selectTab(id) {
  activeTab = id;
  for (const button of tabs) {
    const panel = button.getAttribute('aria-controls');
    $(panel).hidden = panel !== id;
    button.setAttribute('aria-pressed', panel === id);
  }
}
for (const button of tabs) button.onclick = () => selectTab(button.getAttribute('aria-controls'));

function updateTabs(frozen) {
  const mode = trace ? 'trace' : frozen ? 'run' : 'edit';
  $('seek').hidden = !frame;
  const available = {flows: !trace, plan: !frozen, journey: !!trace, summaryLine: !!frame, logPanel: !!frame};
  for (const button of tabs) button.hidden = !available[button.getAttribute('aria-controls')];
  if (tabMode !== mode || !available[activeTab]) selectTab(trace ? 'journey' : 'flows');
  tabMode = mode;
}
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
  $('find').replaceChildren(new Option(tr('find_on_map'), ''), ...s.nodes.map(n => new Option(n.id,n.id)),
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
    $('remove').textContent = n ? tr('delete_node') : tr('delete_link');
    const choices = Object.keys(kinds).filter((k) => catalog.faults[k].target === (group ? 'group' : n ? 'node' : 'link'));
    $('type').replaceChildren(...choices.map((k) => new Option(kinds[k], k)));
    parameters();
  }
  render();
}

function validation() {
  if (!$('timeout').validity.valid) return tr('ack_wait_50_20_000_ms');
  if (!s.duration && !$('limitMiB').validity.valid) return tr('record_limit_1_16_384_mib');
  if (!$('retries').validity.valid) return tr('retries_0', catalog.maxRetries);
  if (!$('seed').validity.valid) return tr('random_seed_0_2147483647');
  if (!$('end').validity.valid) return tr('end_1_3_600_s_or_blank');
  if (s.duration && s.duration < lastPlan()) return tr('end_the_run_after_the_last_scheduled');
  if (flowInputs.some(id => !$(id).closest('label').hidden && !$(id).validity.valid)) return tr('check_the_flow_settings');
  if (flows().some(f => f.pattern.until != null && f.pattern.until <= f.pattern.at)) return tr('check_the_stop_time');
  if (link(selected) && (!$('capacity').validity.valid || !$('slots').validity.valid)) return tr('capacity_1_1_000_queue_1_64');
  if (node(selected)) {
    const name = $('name').value.trim();
    if (!validName.test(name))
      return tr('use_up_to_10_characters_start_with');
    if (name !== selected && node(name)) return tr('that_name_is_already_in_use');
  }
  if (link(selected) && !$('delay').validity.valid) return tr('delay_1_1_000_ms');
  if (s.nodes.length < 2) return tr('add_and_connect_at_least_two_nodes');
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
  const zoom = Number(document.body.style.zoom);
  menu.style.top = Math.min(rect.bottom / zoom + 6, innerHeight / zoom - menu.offsetHeight - 8) + 'px';
  menu.style.left = Math.max(8, Math.min(innerWidth / zoom - menu.offsetWidth - 8, rect.left / zoom)) + 'px';
}
$('examples').onbeforetoggle = ({ newState, target }) => {
  if (newState === 'open') {
    target.style.left = '8px';
    target.style.top = '8px';
  }
};
$('examples').ontoggle = placeExamples;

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
    if (file.size > 5 * 1024 ** 2) throw Error(tr('choose_a_file_up_to_5_mb'));
    const scenario = await api('network', JSON.parse(await file.text()));
    if (locked()) return;
    remember();
    load(scenario);
  } catch (error) { notice(tr('check_the_experiment_file') + error.message); }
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
   if ($('options').open || $('overflow').matches(':popover-open')) return;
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
      $('hint').textContent = id === first ? tr('select_another_node') : tr('these_nodes_are_already_linked');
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
  const state = n && (past && n.status === 'running' ? archive ? tr('replay') : tr('replay_2') : states[n.status]);
  $('identity').textContent = !view ? isNode ? tr('node') : group ? tr('choose_the_nodes_for_one_side') : tr('link')
    : n ? `${state}${n.pid ? ` · PID ${n.pid} · TCP :${n.port}` : ''}`
    : group ? tr('choose_the_nodes_for_one_side') : view.connections.has(selected) ? tr('tcp_connected') : tr('tcp_disconnected');
  $('expand').hidden = group || !view;
  $('expand').textContent = expanded ? tr('hide_details') : isNode ? tr('process_details') : tr('link_details');
  $('expand').setAttribute('aria-expanded', expanded);
  $('observation').hidden = !view || !expanded;
  if (view && !group) {
    update('brief', n ? nodeBrief(view, selected, current()) : linkBrief(view, link(selected)));
    if (expanded) update('observation', n ? nodeDetails(view, selected, state) : linkDetails(view, selected, link(selected), relevant));
  } else update('brief','');
  update('active', relevant.map(f => `<b>${faultText(f)} · ${f.start == null ? tr('applying') : tr('applied')}</b>`).join('<br>'));
  const schedule = $('when').value === 'plan';
  const blocked = !!past || !!batchId || !!archive || relevant.some(f => !f.duration && f.target === selected);
  $('faultPanel').hidden = group || blocked;
  $('faultPanel').textContent = applying ? tr('collapse') : view ? tr('inject_fault') : tr('schedule_fault');
  $('faultPanel').setAttribute('aria-expanded', applying);
  $('apply').hidden = blocked || !applying;
  $('apply').disabled = locked() && (!live() || !!pending);
  $('schedule').hidden = !schedule;
  $('inject').textContent = schedule ? tr('schedule_fault_2') : tr('apply_now');
  let invalid = '';
  if (!$('apply').hidden) {
    if (group && (!groupMembers().length || groupMembers().length === s.nodes.length)) invalid = tr('select_some_but_not_all_nodes');
    else if (!$('valueField').hidden && !$('value').validity.valid) invalid = tr('enter_an_integer_from_1_to', $('value').max);
    else if (schedule && (!$('at').validity.valid || millis('at') <= (view?.summary.elapsed ?? -1))) invalid = tr('check_the_start_time');
    else if (schedule && s.duration && millis('at') + millis('duration') > s.duration) invalid = tr('choose_a_time_within_the_run');
    else if (schedule && view?.summary.reserved >= 100) invalid = tr('up_to_100_pending_or_active_faults');
    else if (schedule && !view && s.faults.length >= 10000) invalid = tr('up_to_10_000_faults_can_be');
    else if (schedule && !$('duration').validity.valid) invalid = tr('duration_must_be_at_least_0_001');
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
  $('traceTitle').hidden = $('hopNote').hidden = !trace;
  panel.hidden = !selected && (!settingsOpen || frozen);
  const obstructs = selected && (faults.some(f => affects(f,selected)) || document.body.clientHeight < 830);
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
  update('incidents', faults.map(f => `<div class="row" data-kind="${f.type}"><b>${targetText(f.target)} · ${faultText(f)}</b>${f.duration ? tr('until_s', seconds(f.at+f.duration)) : live() ? `<button data-clear="${f.fid}" ${pending ? 'disabled' : ''}>${catalog.faults[f.type].clear}</button>` : ''}</div>`).join(''));
  updateTabs(frozen);
  $('partition').hidden = !!archive || !!batchId;
  $('partition').disabled = s.nodes.length < 2 || (frozen && !live()) || !!pending;
  $('return').hidden = !past && !archive;
  $('return').textContent = archive ? tr('back_to_bench') : busy ? tr('back_to_live') : tr('back_to_editing');
  document.querySelector('main').classList.toggle('observing', !!running);
  if (view) {
    overview(view, past?.horizon ?? frame.summary.elapsed, view.at, trace);
    $('moment').disabled = !!pending || !!batchId;
    timeline(frame, past?.summary.elapsed, past?.horizon, view.arrivals);
    eventList(view, trace, eventLimit);
    $('scrub').disabled = !!pending || !!batchId;
  }
  $('status').textContent = start ? states.starting : pending?.path === 'stop' ? tr('stopping')
    : error ? `${error.node} ${error.startup ? tr('failed_to_start') : tr('run_error')}` : states[r?.status] || tr('not_started');
  if (live() && !pending) $('status').textContent = tr('running_s', seconds(r.elapsed));
  $('status').dataset.state = past ? 'replay' : error ? 'error' : start ? 'starting' : pending?.path === 'stop' ? 'draining' : r?.status || '';
  $('run').textContent = busy ? tr('stop_run') : tr('run');
  if (past) $('status').textContent = tr('read_only', archive ? tr('record') : tr('replay_2'));
  if (draft) {
    $('status').textContent = tr('running_draft');
    $('run').textContent = tr('stop_and_restart');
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
  $('draft').textContent = draft ? tr('back_to_run') : savedDraft ? tr('resume_editing_draft') : tr('edit_draft');
  $('copy').hidden = busy || !frame;
  $('modes').hidden = frozen || !!draft;
  $('modes').disabled = !!validation();
  $('manualLimit').hidden = !!s.duration;
  for (const id of ['limitMiB','reliability','flowReliability','retries']) $(id).disabled = frozen;
  $('save').disabled = frozen || !!validation();
  $('auto').textContent = !s.flows && s.duration && !s.sends ? tr('auto_send_every_ms', s.interval) : '';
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
  update('counts', tr('nodes_30_links_60', s.nodes.length, s.links.length));
  $('startHere').hidden = frozen || !!view || !!selected || !!tool || s.nodes.length < 2;
  $('networkName').textContent = catalog.examples[exampleName]?.name || (archive ? tr('replay') : draft ? tr('draft') : s.nodes.length ? tr('my_network', s.nodes.length) : tr('new_network'));
  const policy = s.reliability || 'hop';
  update('context', `${symbol(mode)}${modes[mode]}　/　${symbol(policy)}${catalog.reliability[policy]}`);
  $('intro').textContent = `${current().source} → ${current().destination}`;
  $('bottleneck').hidden = !!exampleName || !examples?.bottleneck;
  const automatic = flows().some(f => f.pattern.type !== 'manual') || s.sends?.length || s.repeats?.length;
  $('nextStep').textContent = catalog.examples[exampleName]?.guide || (automatic
    ? tr('start_the_run_to_send_packets_on')
    : tr('start_the_run_then_select_send_to'));
  $('editFlow').hidden = flows().length === 1;
  $('removeFlow').hidden = $('removeFlow').disabled;
  $('editFlow').parentElement.hidden = frozen && flows().length === 1;
  $('configure').textContent = frozen ? ($('flowState').hidden ? tr('flow_details') : tr('hide_flow_details')) : tr('flow_and_network_settings');
  $('configure').setAttribute('aria-expanded', frozen ? !$('flowState').hidden : settingsOpen);
  if (!frozen) $('flowState').hidden = true;
  $('hint').textContent = start ? tr('starting_nodes_and_checking_tcp_connections')
    : past ? (busy ? tr('the_network_keeps_running_during_replay') : tr('replay_2'))
    : batchId ? tr('only_status_is_available_during_comparison')
    : frozen ? (selected ? '' : tr('select_a_node_or_link_to_inspect'))
    : tool === 'add' || !s.nodes.length ? tr('select_an_empty_spot_to_add_a')
    : tool === 'connect' ? (first ? tr('choose_a_node_to_connect_to', first) : tr('select_the_two_nodes_to_link'))
    : selected ? ''
    : tr('drag_nodes_to_move_them_or_select');
  $('edit').hidden = frozen || selected === partition;
  $('inspect').hidden = !running;
  $('when').hidden = !frozen;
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
  update('route', error ? (error.startup ? tr('failed_to_start') : tr('run_error'))
    : live() || past ? flows().filter(x => !scope || x.id === scope).map(x => {
      const n = view.nodes.get(x.source);
      const group = view.byFlow[x.id];
      const waiting = [...n.pending.values()].filter(e => e.flow === x.id).length;
      const rule = catalog.reliability[x.reliability || s.reliability || 'hop'];
      return tr('source_acks_pending_recent_s', x.id, n.status === 'running' ? pathText(n.tables[x.id]?.path || []) : states[n.status], rule, waiting, group.rate);
    }).join('\n') : frozen ? tr('checking') : tr('available_during_a_run'));
  update('pair', `<b>${f.id}</b> · <span>${f.source || '—'}</span> → <span>${f.destination || '—'}</span>`);


  update('shares', view && flows().length > 1 ? tr('arrivals_in_the_last_2_s') + Object.entries(groups).map(([id,x]) =>
    `<button data-scope="${id}" aria-pressed="${id === scope}">${tr('s', gauge(x.rate,rate), id, x.rate, rate ? Math.round(100*x.rate/rate)+' %' : '—')}</button>`).join('') : '');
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
  $('send').textContent = repeat ? tr('stop_repeating') : tr('send');
  const badAmount = (!$('batch').hidden && !$('amount').validity.valid) || (!$('repeat').hidden && !$('interval').validity.valid);
  $('send').disabled = !live() || !!pending || (!repeat && (src?.status !== 'running' || badAmount));
  const counts = view?.counts;
  update('totals', counts ? tr('sent_arrived_retries', view.flow || tr('all'), counts.send, counts.deliver, counts.retry) : '');
  const latest = view?.latest;
  update('packet', !past && badAmount ? ($('batch').hidden ? tr('interval_100_10_000_ms') : tr('batch_2_20_packets')) : latest
    ? `${tr('s_2', seconds(latest.t), latest.kind === 'deliver' ? `<span class="arrival">${tr('arrived_ms', latest.ms)}</span>` : latest.kind === 'send' ? tr('transmission') : tr('retry_limit_reached'))}<button data-packet="${latest.id}" data-flow="${latest.flow || ''}">${tr('trace', latest.flow || '', latest.id)}</button>`
    : running ? tr('no_packets_sent_yet') : '');
  if (batchId) for (const button of main.querySelectorAll('[data-packet]')) button.disabled = true;
}

async function api(path, body, lang = language) {
  const suffix = lang === 'en' ? '' : (path.includes('?') ? '&' : '?') + 'lang=' + encodeURIComponent(lang);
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
  const items = s.faults.map((f, i) => `<div>${tr('s_3', seconds(f.at), seconds(f.at + f.duration))}<b>${targetText(f.target)} · ${faultText(f)}</b><button data-remove="${i}">${tr('delete')}</button></div>`);
  if (s.sends?.length) items.push(`<div>${tr('send_packets', s.sends.reduce((n, x) => n + x.count, 0))}<details><summary>${tr('scheduled_sends')}</summary>${s.sends.map((x, i) => `<div>${tr('s_packets', x.flow || flows()[0].id, seconds(x.at), x.count)}<button data-unsend="${i}">${tr('delete')}</button></div>`).join('')}</details><button data-unsend="all">${tr('clear_scheduled_sends')}</button></div>`);
  for (const f of flows()) {
    const p = f.pattern;
    if (p.type === 'repeat') items.push(`<div>${tr('every_ms', f.id, seconds(p.at), p.until ? seconds(p.until)+tr('s_4') : tr('end'), p.interval)}</div>`);
    if (['batch','single'].includes(p.type)) items.push(`<div>${tr('s_packets_2', f.id, seconds(p.at), p.count || 1)}</div>`);
  }
  s.repeats?.forEach((p,i) => items.push(`<div>${tr('s_every_ms', p.flow, seconds(p.at), seconds(p.until), p.interval)}<button data-period="${i}">${tr('delete')}</button></div>`));
  update('plans', items.join('') || tr('nothing_scheduled'));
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
    ? tr('apply_to_all_flows_in_this_order', symbol(mode), modes[mode], Object.entries(catalog.reliability).map(([k,v]) => symbol(k)+v).join(' → '))
    : Object.entries(modes).map(([k,v]) => symbol(k)+v).join(' → ') + tr('using_the_same_settings');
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
    $('trialInfo').textContent = tr('check_the_run_time_and_send_interval');
    return;
  }
  let count = (s.sends || []).reduce((n,x) => n + x.count, 0);
  if (!$('autoSend').hidden) count = Math.ceil(duration / +$('trialInterval').value);
  for (const p of [...(s.flows || []).map(f => f.pattern), ...(s.repeats || [])]) {
    if (p.type === 'repeat') count += Math.ceil(((p.until || duration) - p.at) / p.interval);
    else if (p.type !== 'manual') count += p.count || 1;
  }
  $('trialInfo').textContent = tr('faults_per_run_packets_planned', s.faults.length, count) + (count ? '' : tr('compare_routes_without_sending_packets'));
}
$('trialEnd').oninput = $('trialInterval').oninput = trialPlan;
$('fromRecords').onclick = () => records.list();
$('cancelTrials').onclick = () => records.back();
$('startTrials').onclick = () => {
  const invalid = ['trialEnd', 'trialsCount', 'trialInterval'].find(id => !$(id).validity.valid);
  if (invalid) {
    $(invalid).setCustomValidity(invalid === 'trialsCount' ? tr('runs_per_method_1_10') :
      tr('check_the_run_time_and_send_interval'));
    $(invalid).reportValidity();
    $(invalid).setCustomValidity('');
    return;
  }
  const scenario = { ...s, duration: millis('trialEnd'), interval: +$('trialInterval').value };
  if (!scenario.sends?.length) delete scenario.sends;
  if (lastPlan() > scenario.duration) {
    $('trialInfo').textContent = tr('end_the_run_after_the_last_scheduled');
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
  notice(tr('loading_records'));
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
    if (range) notice(tr('copied_s_starting_at_0_s_faults', seconds(range[0]), seconds(range[1])));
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
    for (const option of $(id).options) option.text = names[option.value] ?? tr('default');
  }
  for (const button of $('examples').children) {
    const { name, description } = catalog.examples[button.dataset.example];
    button.querySelector('b').textContent = tr('open', name);
    button.lastChild.textContent = description;
  }
  if ($('flow').options.length) $('flow').options[0].text = tr('all_flows');
  if ($('find').options.length) $('find').options[0].text = tr('find_on_map');
  const rule = catalog.faults[$('type').value];
  if (rule) $('parameter').textContent = rule.parameter;
  if (selected) $('remove').textContent = node(selected) ? tr('delete_node') : tr('delete_link');
  $('near').dataset.short = tr('nearby');
  placeExamples();
}

$('language').onchange = async ({ target }) => {
  const next = target.value;
  target.disabled = true;
  try {
    const data = await loadCatalog(next);
    setLanguage(next);
    configure(data);
    localizeOptions();
    fitHeader();
    notice();
    render();
    if (!$('trials').hidden) {
      $('axis').onchange();
      trialPlan();
    }
    await records.localize();
    await savePreferences();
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
      $('appVersion').textContent = `Network Systems Lab v${catalog.version}`;
      $('mode').replaceChildren(...Object.entries(modes).map(([k, name]) => new Option(name, k)));
      for (const id of ['reliability','flowReliability']) {
        $(id).replaceChildren(...Object.entries(catalog.reliability).map(([k, name]) => new Option(name, k)));
      }
      $('flowReliability').prepend(new Option(tr('default'), ''));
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
        selectTab('flows');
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
      if ($('notice').textContent === tr('loading_records')) notice();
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
    if ([tr('disconnected_from_the_server'),tr('loading_records')].includes($('notice').textContent)) notice();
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
        notice(tr('the_run_ended_your_draft_is_open'));
        return;
      }
      if (frame.summary.recordingError != null) notice(tr('recording_stopped_at_s_check_storage_space', seconds(frame.summary.recordingError)));
      if (!busy && !past && selected === partition) select();
      else render();
    }
    document.querySelector('main').hidden = $('workbench').getAttribute('aria-pressed') === 'false';
    if (initial) $('language').disabled = false;
    if (busy) timer = setTimeout(poll, 120);
  } catch (e) {
    if (ticket !== request) return;
    pending = null;
    notice(e instanceof TypeError ? tr('disconnected_from_the_server') : e.message);
    if (initial && !s) $('status').textContent = tr('reconnecting');
    if (archive && !frame) {
      $('return').hidden = false;
      $('return').textContent = tr('back_to_bench');
    }
    if (!archive) timer = setTimeout(() => poll(initial), 1000);
  }
}
poll(true);
