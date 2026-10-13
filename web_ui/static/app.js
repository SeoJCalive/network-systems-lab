import L from './copy.js';
import { edge, snapshot, clock } from './trace.js';
import { topology } from './map.js';

const $ = (id) => document.getElementById(id);
const icons = {
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  upload: 'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5',
  play: 'M6 3l14 9-14 9Z',
  freeze: 'M8 5v14m8-14v14',
  stop: 'M5 5h14v14H5Z',
  compare: 'M3 7h17l-4-4M21 17H4l4 4',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7Z',
  list: 'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  x: 'M6 6l12 12M18 6 6 18',
  cpu: 'M5 5h14v14H5ZM9 9h6v6H9ZM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 11v6M12 7v.3',
};
function button(id, icon, text, short = false) {
  const el = $(id);
  if (el.title === text) return;
  el.title = text;
  el.setAttribute('aria-label', text);
  el.innerHTML = `<svg viewBox="0 0 24 24"><path d="${icons[icon]}"/></svg>${short ? '' : text}`;
}
for (const el of document.querySelectorAll('[data-text]')) el.textContent = L[el.dataset.text];
for (const el of document.querySelectorAll('[data-icon]')) {
  button(el.id, el.dataset.icon, L[el.id] || L.tipFlow, el.classList.contains('quiet'));
}
const options = (keys) => keys.map((k) => `<option value="${k}">${L[k]}</option>`).join('');
$('preset').innerHTML = options(['dual', 'line', 'ring', 'mesh']);
$('mode').innerHTML = options(['fixed', 'dv', 'ls']);
$('filter').innerHTML = options([
  'all',
  'packet',
  'ack',
  'retry',
  'duplicate',
  'drop',
  'route',
  'control',
  'deliver',
  'fault',
]);
for (const k of ['preset', 'mode', 'filter', 'seek'])
  $(k).setAttribute('aria-label', L[k] || L.events);
$('chart').title = L.tipMean;
$('seek').title = L.tipReplay;
$('close').onclick = () => $('dialog').close();
$('info').onclick = () =>
  modal('TCP', `<p>${L.tipFlow}</p><p>${L.tipReplay}</p><p>${L.tipFault}</p><p>${L.tipMean}</p>`);

let presets,
  runs = [],
  run,
  busy = false,
  cursor = null,
  playing = false,
  drawMap;
let followRun = true,
  tab = 'events',
  lastRow,
  lastPoll,
  lastTick = 0,
  waiting = false;
let loadedScenario, displayedPreset, displayedMode;
const live = () => run?.summary.status === 'running' && cursor === null;
const current = () =>
  runs.find((r) => r.summary.status === 'running') ||
  runs.find((r) => r.summary.status === 'starting') ||
  runs.at(-1);
const target = (f) => [f.target].flat().join(', ').replace(':', ' – ');
const faultLabel = (f) =>
  `${L[f.type]} ${f.value ? f.value + (f.type === 'loss' ? '%' : ' ms') : ''}${f.ackOnly ? ' ACK' : ''}`;
const stamp = (t) => clock(t) + '.' + String(t % 1000).padStart(3, '0');
const ended = (r) => !['running', 'starting'].includes(r.summary.status);
function modal(title, html) {
  $('title').textContent = title;
  $('body').innerHTML = html;
  $('dialog').showModal();
}
function error(message = '') {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}
$('notice').onclick = () => error();
async function api(path, body) {
  const response = await fetch(
    '/api/' + path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {},
  );
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}
async function command(path, body, replace = false) {
  if (waiting) return;
  waiting = true;
  try {
    error();
    if (replace && busy) await api('stop', {});
    await api(path, body);
    $('dialog').close();
    if (path === 'start') followRun = true;
  } catch (e) {
    $('dialog').close();
    error(e.message);
  } finally {
    waiting = false;
  }
}
function select(r) {
  run = r;
  cursor = null;
  playing = false;
  lastRow = null;
  const s = run.scenario;
  const preset = Object.keys(presets).find((k) => JSON.stringify(presets[k]) === JSON.stringify(s));
  if (!preset && !$('preset').querySelector('[value=json]'))
    $('preset').add(new Option('JSON', 'json'));
  if (!preset) loadedScenario = s;
  $('preset').value = displayedPreset = preset || 'json';
  $('mode').value = displayedMode = run.summary.mode;
  $('seek').max = s.duration;
  $('duration').textContent = clock(s.duration);
  $('controller').textContent = ` · Controller PID ${r.summary.controller}`;
  drawMap = topology($('graph'), s, inspect);
  renderSchedule();
}
function renderSchedule() {
  const s = run.scenario;
  $('markers').innerHTML = s.faults
    .map(
      (f) =>
        `<i style="left:${(100 * f.at) / s.duration}%;width:${(100 * f.duration) / s.duration}%"></i>`,
    )
    .join('');
  $('schedule').innerHTML =
    s.faults
      .map(
        (f, i) =>
          `<button data-i="${i}"><time>${stamp(f.at).slice(0, -2)}</time><b>${target(f)}</b><span>${faultLabel(f)}</span></button>`,
      )
      .join('') || L.empty;
  for (const el of $('schedule').children) el.onclick = () => faultDetail(s.faults[el.dataset.i]);
}
function faultDetail(f) {
  modal(
    target(f),
    `<p>${faultLabel(f)}</p><p>${stamp(f.at)} → ${stamp(f.at + f.duration)}</p>` +
      (f.at <= run.summary.elapsed ? `<button id="jump">${L.seek}</button>` : ''),
  );
  if ($('jump'))
    $('jump').onclick = () => {
      seek(f.at);
      $('dialog').close();
    };
}
async function poll() {
  let delay = 95;
  try {
    presets ??= await api('presets');
    const offsets = new URLSearchParams(runs.map((r) => [r.summary.key, r.events.length]));
    const state = await api('state?' + offsets);
    if ($('notice').textContent === L.offline) error();
    busy = state.busy;
    if (!state.runs.length) {
      await command('start', { scenario: presets.dual, mode: 'fixed' });
      return;
    }
    runs = state.runs.map((batch) => {
      const r = runs.find((x) => x.summary.key === batch.summary.key);
      if (!r) return batch;
      r.summary = batch.summary;
      r.count = batch.count;
      r.events.push(...batch.events);
      if (r.scenario.faults.length !== batch.scenario.faults.length) {
        r.scenario = batch.scenario;
        if (r === run) renderSchedule();
      }
      return r;
    });
    if (!runs.includes(run)) followRun = true;
    if (followRun && run !== current()) select(current());
    lastPoll = performance.now();
    renderControls();
    const catchingUp = runs.some((r) => r.events.length < r.count);
    $('logDownload').disabled = catchingUp;
    delay = catchingUp ? 0 : busy ? 90 : 600;
  } catch (e) {
    error(L.offline);
    console.error(e);
    delay = 1000;
  } finally {
    setTimeout(poll, delay);
  }
}
function renderControls() {
  const comparison = runs.length > 1;
  const state = current().summary.status;
  $('status').textContent = L[state];
  $('status').className = state;
  button('run', busy ? 'stop' : 'play', busy ? (comparison ? L.compareStop : L.stop) : L.restart);
  $('compare').disabled = busy && comparison;
  $('preset').disabled = $('mode').disabled = busy && comparison;
  $('import').disabled = busy;
  $('inject').disabled = comparison || !live();
  $('inject').title = $('inject').disabled ? L.tipFault : L.inject;
  $('comparison').hidden = !comparison;
  if (comparison) {
    if (!$('comparison').children.length) {
      $('comparison').innerHTML = runs.map(() => '<button></button>').join('');
      [...$('comparison').children].forEach(
        (el, i) =>
          (el.onclick = () => {
            followRun = false;
            select(runs[i]);
            renderControls();
          }),
      );
    }
    runs.forEach(({ summary: r }, i) => {
      const el = $('comparison').children[i];
      el.classList.toggle('selected', runs[i] === run);
      el.innerHTML = `<b>${L[r.mode]} · ${r.status === 'starting' ? L.idle : L[r.status]}</b><span>${L.deliver} ${r.deliver}/${r.send} · ${r.latency ?? '—'} ms · ${L.retry} ${r.retry}</span>`;
    });
  }
}
function seek(t) {
  cursor = Math.max(0, Math.min(t, run.summary.elapsed));
  playing = false;
  followRun = false;
  renderControls();
}
$('seek').oninput = () => seek(+$('seek').value);
$('play').onclick = () => {
  if (cursor === null && !ended(run)) seek(run.summary.elapsed);
  else if (playing) playing = false;
  else {
    if (cursor === null || cursor >= run.summary.elapsed) seek(0);
    playing = true;
  }
};
$('follow').onclick = () => {
  followRun = true;
  select(current());
  renderControls();
};
function scenario() {
  if ($('preset').value === displayedPreset) return run.scenario;
  return presets[$('preset').value] || loadedScenario;
}
for (const id of ['mode', 'preset'])
  $(id).onchange = () => {
    const mode = $('mode').value,
      selected = scenario();
    $('mode').value = displayedMode;
    $('preset').value = displayedPreset;
    modal(
      L.restart,
      `<p>${L.confirmRestart}</p><button id="begin" class="primary">${L.restart} · ${L[mode]}</button>`,
    );
    $('begin').onclick = () => command('start', { mode, scenario: selected }, true);
  };
$('run').onclick = () => {
  if (busy) command('stop', {});
  else if (confirm(L.confirmRestart))
    command('start', { mode: $('mode').value, scenario: scenario() });
};
$('compare').onclick = () => {
  modal(
    L.compare,
    `<p>${L.compareNote}</p><p>${L.confirmRestart}</p><button id="begin" class="primary">${L.compareStart}</button>`,
  );
  $('begin').onclick = () => command('start', { mode: 'compare', scenario: scenario() }, true);
};
function download(name, obj) {
  const a = document.createElement('a');
  a.download = name + '.json';
  a.href = URL.createObjectURL(
    new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }),
  );
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('logDownload').onclick = () =>
  download(
    'trace',
    runs.map(({ summary, scenario, events }) => ({ summary, scenario, events })),
  );
$('export').onclick = () => download('scenario', run.scenario);
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0];
  $('file').value = '';
  if (!f) return;
  if (f.size > 262144) return error(L.errorSize);
  try {
    const s = JSON.parse(await f.text());
    if (confirm(L.confirmRestart)) await command('start', { scenario: s, mode: $('mode').value });
  } catch {
    error(L.badFile);
  }
};

function inspect(id) {
  const f = run.frame;
  const n = f.nodes.get(id);
  const link = run.scenario.links.find((l) => edge(l.a, l.b) === id);
  const facts = n
    ? [
        [L.status, L[n.status]],
        ['PID', n.pid || '—'],
        ['TCP', `127.0.0.1:${n.port || '—'}`],
        [L.route, n.path.join(' → ') || L.noRoute],
      ]
    : [
        [L.status, f.connections.has(id) ? L.connected : L.disconnected],
        [L.linkDelay, `${link.ms} ms`],
      ];
  modal(
    id + ' · ' + stamp(f.t),
    `<dl>${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>` +
      ($('inject').disabled ? `<p>${L.tipFault}</p>` : `<button id="change">${L.inject}</button>`),
  );
  if ($('change')) $('change').onclick = () => inject(id);
}
$('inject').onclick = () => inject();
function inject(id = '') {
  const s = run.scenario;
  const nodes = s.nodes.map((n) => n.id),
    links = s.links.map((l) => edge(l.a, l.b));
  modal(
    L.inject,
    `<form id="faultForm"><label>${L.fault}<select id="type">${options(['pause', 'down', 'cut', 'latency', 'loss', 'congestion', 'partition'])}</select></label>
    <div id="targets"></div><label>${L.duration} (${L.seconds})<input type="number" id="seconds" min="0.1" step="0.1" max="120" value="5" required></label>
    <button class="primary">${L.inject}</button></form>`,
  );
  $('type').value = id.includes(':') ? 'cut' : 'pause';
  function targets() {
    const type = $('type').value;
    const items = ['pause', 'down'].includes(type) ? nodes : links;
    $('targets').innerHTML =
      type === 'partition'
        ? `<p>${L.chooseNode}</p>` +
          nodes
            .map((n) => `<label><input type="checkbox" name="members" value="${n}">${n}</label>`)
            .join('')
        : `<label>${L.target}<select id="target">${items.map((n) => `<option ${n === id ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
    if (['latency', 'loss', 'congestion'].includes(type)) {
      const loss = type === 'loss';
      $('targets').insertAdjacentHTML(
        'beforeend',
        `<label>${L.value} (${loss ? '%' : 'ms'})<input id="value" required type="number" value="${loss ? 50 : 400}" min="1" max="${loss ? 100 : 2000}"></label>` +
          (loss ? `<label><input id="ackOnly" type="checkbox">${L.ackOnly}</label>` : ''),
      );
    }
  }
  targets();
  $('type').onchange = targets;
  $('faultForm').onsubmit = (e) => {
    e.preventDefault();
    const fault = {
      type: $('type').value,
      duration: Math.round(1000 * $('seconds').value),
      target: $('target')?.value ?? new FormData(e.target).getAll('members'),
    };
    if ($('value')) fault.value = +$('value').value;
    if ($('ackOnly')) fault.ackOnly = $('ackOnly').checked;
    command('fault', { key: run.summary.key, fault });
  };
}

function metrics(f) {
  const rate = f.send ? ((100 * f.deliver) / f.send).toFixed(1) + '%' : '—';
  $('totals').innerHTML = ['send', 'deliver', 'retry', 'duplicate']
    .map((k) => `<div><span>${L[k]}</span><b>${f[k]}</b></div>`)
    .join('');
  const samples = f.delays.slice(-40);
  const max = Math.max(1, ...samples.map((e) => e.ms)) * 1.15;
  const points = samples
    .map((e, i) => `${(i * 280) / Math.max(1, samples.length - 1)},${52 - (e.ms * 50) / max}`)
    .join(' ');
  $('chart').innerHTML =
    `<div><span>${L.meanDelay}</span><b>${f.latency ?? '—'} ms</b><span>${L.rate}</span><b>${rate}</b></div>
    <svg viewBox="0 0 280 54" preserveAspectRatio="none"><path d="M0 10H280M0 31H280M0 52H280"/><polyline points="${points}"/></svg>`;
}
function eventDetails(e) {
  if (e.path) return (e.path.join(' → ') || L.noRoute) + (e.ms != null ? ' · ' + e.ms + ' ms' : '');
  if (e.fault) return target(e.fault) + ' · ' + faultLabel(e.fault);
  if (e.pid) return 'PID ' + e.pid + (e.port ? ' · TCP ' + e.port : '');
  if (e.message)
    return (
      e.message.kind +
      ' · ' +
      (e.message.origin ?? e.message.path?.join(' → ') ?? e.message.ready.join(', '))
    );
  if (e.attempt) return e.attempt + ' / 3';
  return [e.reason, e.error, e.event].filter(Boolean).join(' · ') || '—';
}
function table(f) {
  if (lastRow === f.index) return;
  lastRow = f.index;
  let heads,
    rows = [];
  if (tab === 'processes') {
    heads = ['node', 'status', 'pid', 'port', 'route'];
    for (const [name, n] of f.nodes)
      rows.push([name, L[n.status], n.pid || '—', n.port || '—', n.path.join(' → ') || L.noRoute]);
  } else if (tab === 'faults') {
    heads = ['time', 'target', 'fault', 'duration'];
    rows = run.scenario.faults.map((a) => [
      stamp(a.at),
      target(a),
      faultLabel(a),
      a.duration / 1000 + ' s',
    ]);
  } else {
    heads = ['time', 'event', 'packet', 'node', 'peer', 'detail'];
    const filter = $('filter').value;
    for (let i = f.index - 1; i >= 0 && rows.length < 150; i--) {
      const e = run.events[i];
      if (['flight', 'reachable', 'classify'].includes(e.kind)) continue;
      if (filter === 'all' && e.kind === 'tx' && e.frame === 'ACK') continue;
      if (
        filter !== 'all' &&
        !(filter === 'packet' ? e.id : filter === 'fault' ? e.fault : e.kind === filter)
      )
        continue;
      const kind = e.kind === 'tx' ? e.frame : L[e.kind] || e.kind;
      rows.push([
        stamp(e.t),
        `<span class="tag ${e.kind}">${kind}</span>`,
        e.id ? '#' + e.id : '—',
        e.node || '—',
        e.peer || '—',
        eventDetails(e),
      ]);
    }
  }
  $('columns').innerHTML = '<tr>' + heads.map((h) => `<th>${L[h]}</th>`).join('') + '</tr>';
  $('rows').innerHTML =
    rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('') ||
    `<tr><td colspan="6">${L.empty}</td></tr>`;
  for (const tr of $('rows').rows) {
    const cell = tr.lastElementChild;
    if (cell) cell.title = cell.textContent;
  }
}
for (const id of ['events', 'processes', 'faults'])
  $(id).onclick = () => {
    tab = id;
    lastRow = null;
    for (const el of document.querySelectorAll('nav button'))
      el.setAttribute('aria-pressed', el.id === tab);
    $('filter').hidden = id !== 'events';
  };
$('events').click();
$('filter').onchange = () => {
  lastRow = null;
};
function tick(now) {
  requestAnimationFrame(tick);
  if (!run || !drawMap || now - lastTick < 30) return;
  const r = run.summary;
  if (playing) {
    cursor = Math.min(cursor + now - lastTick, r.elapsed);
    if (cursor >= r.elapsed) playing = false;
  }
  lastTick = now;
  const lag = ended(run) ? 0 : Math.max(0, 120 - (now - lastPoll));
  const t = Math.floor(cursor ?? Math.max(0, r.elapsed - lag));
  if (
    run.frame?.t === t &&
    lastRow !== null &&
    !playing &&
    $('play').title === L.play &&
    (run.events[run.frame.index]?.t ?? Infinity) > t &&
    $('follow').disabled === (cursor === null && run === current())
  )
    return;
  const f = snapshot(run, t);
  drawMap(f);
  $('elapsed').textContent = stamp(t).slice(0, -2);
  $('seek').value = t;
  $('seek').style.setProperty('--at', `${(100 * t) / run.scenario.duration}%`);
  button(
    'play',
    live() || playing ? 'freeze' : 'play',
    live() || playing ? L.freeze : L.play,
    true,
  );
  $('follow').textContent = live()
    ? L.live
    : busy
      ? L.jumpLive
      : cursor !== null || run !== current()
        ? L.back
        : L[r.status];
  $('follow').disabled = cursor === null && run === current();
  $('follow').className = live() ? 'live' : '';
  $('counts').textContent =
    `${L.processes} ${[...f.nodes.values()].filter((n) => n.pid && n.status !== 'exit').length}  ·  TCP ${f.connections.size}`;
  for (const el of $('schedule').children) {
    const a = run.scenario.faults[el.dataset.i];
    el.className = t < a.at ? '' : t < a.at + a.duration ? 'now' : 'past';
  }
  if (lastRow !== f.index) {
    metrics(f);
    table(f);
  }
}
poll();
requestAnimationFrame(tick);
