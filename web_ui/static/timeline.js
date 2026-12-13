import { labels as localized, tr } from './language.js';
import { seconds, pathText, faultText, targetText, packetButton, kinds } from './copy.js';

const $ = (id) => document.getElementById(id);
const labels = localized({
  drain: 'new_sends_stopped', drained: 'send_queue_drained', skipped: 'source_stopped_send_skipped',
  release: 'clear_requested', repeat: 'repeat_started', repeatStop: 'repeat_stopped',
  ready: 'started', exit: 'exited', pause: 'paused', resume: 'resumed', open: 'tcp_connected_2', close: 'tcp_disconnected_2',
  unreachable: 'unreachable', send: 'sent', receive: 'received', duplicate: 'duplicate_ignored', ack: 'ack_received', relayAck: 'ack_relayed',
  timeout: 'ack_timeout', exhausted: 'retry_limit_reached', redelivery: 'packet_redelivered', error: 'run_error',
  plan: 'scheduled', fault: 'applying', applied: 'applied', restore: 'cleared', missed: 'missed',
});
const reasons = localized({ loss: 'loss', overflow: 'queue_overflow', closed: 'disconnected', 'no route': 'no_route' });

function row(e, trace) {
  let text = e.reason === 'late' ? tr('skipped_send_time_passed') : labels[e.kind];
  let where = e.node;
  if (e.fault) {
    where = targetText(e.fault.target);
    text = `${faultText(e.fault)} · ${text}`;
  } else if (e.peer) {
    const inbound = ['receive', 'duplicate', 'ack', 'relayAck'].includes(e.kind);
    where = inbound ? `${e.peer} → ${e.node}` : `${e.node} → ${e.peer}`;
  }
  if (e.kind === 'drained' && e.remaining.length) text = tr('drain_timed_out_unfinished', e.remaining.length);
  if (e.kind === 'deliver') text = tr('arrived_ms', e.ms);
  if (e.kind === 'retry') text = tr('retry_2', e.attempt);
  if (e.kind === 'flight') text = e.service || e.wait ? tr('queued_ms_served_ms', e.frame, e.wait, +e.service.toFixed(2)) : `${e.frame} · ${e.ms} ms`;
  if (e.kind === 'served') text = tr('service_complete', e.frame);
  if (e.kind === 'route') text = tr('route', pathText(e.path));
  if (e.kind === 'drop') text = `${e.frame || ''} ${reasons[e.reason] || kinds[e.reason] || tr('dropped')}`;
  if (e.kind === 'effect') text = `${e.frame} · ${kinds[e.effect]}${e.extra != null ? ` +${e.extra} ms` : e.taken ? tr('applied_2') : tr('not_applied')}`;
  text = text.replace(/^DATA\b/, tr('data'));
  return `<div class="event"><button data-time="${e.t}" title="${tr('jump_to_receipt_at_s', seconds(e.t))}">${tr('s_5', seconds(e.occurred ?? e.t))}</button>
    ${trace ? '' : `<span>${e.id ? packetButton(e.id, e.flow) : e.flow || e.flows?.join(' ') || ''}</span>`}<span>${where}</span><span>${text}</span></div>`;
}

export function eventList(view, trace, limit) {
  const events = trace ? trace.hops : view.log;
  const list = $('eventList');
  const title = trace ? tr('trace_2', trace.flow || '', trace.id) : tr('events', view.flow || tr('all'));
  const changed = $('eventTitle').textContent !== title;
  if (!changed && !trace && list.scrollTop && list.dataset.limit === String(limit) &&
      view.summary.status === 'running' && list.dataset.key === view.summary.key) return;
  list.dataset.key = view.summary.key;
  list.dataset.limit = limit;
  $('eventTitle').textContent = title;
  list.classList.toggle('tracing', !!trace);
  let html;
  if (trace) {
    html = events.map((e) => row(e, true)).join('') || tr('no_events_at_this_time');
  } else {
    html = events.slice(-limit).reverse().map((e) => row(e, false)).join('');
    if (events.length > limit) html += `<button id="older">${tr('older_events')}</button>`;
  }
  html ||= tr('no_events_recorded_yet');
  if (list.innerHTML !== html) list.innerHTML = html;
  if (changed) list.scrollTop = 0;
}

export function overview(view, horizon, time, trace) {
  const slider = $('moment');
  slider.max = Math.max(1,horizon);
  slider.value = time;
  $('instant').textContent = tr('s_5', seconds(time));
  $('seek').firstChild.textContent = trace ? tr('selected_time') : tr('run_time');
  $('scale').innerHTML = [0,.25,.5,.75,1].map(p => `<span>${tr('s_5', +(p*horizon/1000).toFixed(2))}</span>`).join('');
  const events = (trace ? trace.steps : view.log).filter(e => trace || ['deliver','route','applied','restore','pause','exit','send','drop'].includes(e.kind));
  $('marks').innerHTML = events.slice(-40).map(e => `<i data-kind="${e.kind}" style="left:${e.t*100/slider.max}%"></i>`).join('');
  const recent = events.slice(-3).map(e => `<button data-kind="${e.kind}" data-time="${e.t}">${tr('s_16', seconds(e.t), e.id ? '#'+e.id : e.fault ? targetText(e.fault.target) : e.node, e.kind === 'route' ? tr('route_change_3') : e.kind === 'deliver' ? tr('arrived_3') : e.kind === 'drop' ? tr('dropped') : labels[e.kind])}</button>`).join('');
  const strip = $('recent');
  const html = recent || tr('no_sends_or_route_changes_yet');
  if (strip.innerHTML !== html) {
    strip.innerHTML = html;
    if (!trace && view.summary.status === 'running' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      strip.lastElementChild?.animate({ transform:['translateX(7px)','none'], opacity:[.55,1] },180);
    }
  }
}

export function journey(trace, index) {
  const {steps,delivery,hops} = trace;
  const stamp = e => e.occurred ?? e.t;
  const current = steps[index];
  $('traceTitle').querySelector('h2').textContent = tr('packet', trace.id);
  $('traceTitle').querySelector('span').innerHTML = `${trace.flow || ''}　${delivery ? `<span class="arrival">${tr('arrived_ms', delivery.ms)}</span>` : tr('no_arrival_recorded')}`;
  $('previousHop').disabled = index <= 0;
  $('nextHop').disabled = index >= steps.length-1;
  $('retriesNote').textContent = tr('retries_2', hops.filter(e => e.kind === 'retry').length);
  const at = e => e.kind === 'send' ? tr('source') : e.kind === 'duplicate' ? tr('duplicate') : e.node === delivery?.node ? tr('arrived_3') : tr('received');
  const html = steps.map((e,i) => `<button data-hop="${i}" aria-current="${index===i}"><i>${i}</i><b>${e.node}</b><span>${at(e,i)}</span>${tr('s_17', seconds(stamp(e)), i && steps[i-1].node === e.peer && stamp(e)>=stamp(steps[i-1]) ? `<small>${stamp(e)-stamp(steps[i-1])} ms</small>` : '')}</button>`).join('');
  const list = $('steps');
  if (list.innerHTML !== html) {
    list.innerHTML = html || tr('no_hops_received_check_all_events_for');
    const selected = list.querySelector('[aria-current=true]');
    if (selected) {
      list.scrollLeft = selected.offsetLeft + (selected.offsetWidth-list.clientWidth)/2;
      list.scrollTop = selected.offsetTop + (selected.offsetHeight-list.clientHeight)/2;
    }
  }
  $('hopNote').hidden = !current;
  if (!current) return;
  const pick = document.querySelector('#graph .node .pick[aria-pressed=true]')?.parentElement;
  if (!pick) return;
  const note = $('hopNote');
  note.style.left = `clamp(130px,${pick.offsetLeft + $('graph').offsetLeft}px,100% - 130px)`;
  note.style.top = `${pick.offsetTop+$('graph').offsetTop + (pick.offsetTop<115 ? 67 : -130)}px`;
  note.innerHTML = `<b>${tr('hop', index, current.node, at(current,index))}</b>${tr('s_17', seconds(stamp(current)), steps[index+1] ? tr('next_event', steps[index+1].node) : '')}`;
}

function schedule(entry, clipped) {
  const { at, duration, start, end, missed, requested } = entry;
  const plan = duration ? tr('scheduled_s', seconds(at), seconds(at + duration)) : tr('now');
  const actual = missed ? (entry.unconfirmed ? tr('ended_before_fault_was_confirmed') : tr('missed')) : start != null ? tr('applied_s', seconds(start), end != null ? '–' + seconds(end) : '')
    : requested != null ? tr('applying') : tr('pending');
  const error = duration && start != null ? tr('start_offset_ms', start - at >= 0 ? '+' : '', start - at) : '';
  return `<div class="${entry.observed ? 'measured' : ''}"><button data-fault="${entry.fid}">${entry.fid}. ${targetText(entry.target)} · ${faultText(entry)}</button>
    <span>${plan}</span><span>${actual}${error}${clipped ? tr('partially_copied') : ''}</span></div>`;
}

let range, run, all, faults, focus, gesture;
const at = (f) => f.start ?? f.requested ?? f.at;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export function windowQuery(params, key) {
  if (range && key === run) {
    params.set('from', range[0]);
    params.set('to', range[1]);
  }
}

export function controls(scrub, reload, copy) {
  const plot = $('plot'), slider = $('scrub');
  function zoom(a, b, time) {
    const span = Math.min(all, Math.max(1, Math.round(b-a)));
    const start = clamp(Math.round(a), 0, all-span);
    range = span === all ? null : [start, start+span];
    if (time != null) scrub(time);
    else reload();
  }
  function jump(f) {
    focus = f.fid;
    const start = at(f), duration = Math.max(1000, (f.end ?? start + (f.duration || 2000))-start);
    zoom(start-duration, start+2*duration, start);
  }
  $('scheduleList').onclick = ({ target }) => {
    const f = faults.find((x) => x.fid === +target.dataset.fault);
    if (f) jump(f);
  };
  $('earlier').onclick = () => jump(faults[(Math.max(0, faults.findIndex(f => f.fid === focus)) - 1 + faults.length) % faults.length]);
  $('later').onclick = () => jump(faults[(faults.findIndex(f => f.fid === focus) + 1) % faults.length]);
  $('fit').onclick = () => { range = focus = null; reload(); };
  $('clip').onclick = () => copy(run, range || [0, all]);
  for (const id of ['pan', 'zoom']) $(id).onclick = () => {
    plot.classList.toggle('pan', id === 'pan');
    for (const key of ['pan','zoom']) $(key).setAttribute('aria-pressed', key === id);
  };
  slider.oninput = () => { if (!gesture) scrub(+slider.value); };
  slider.onpointerdown = (e) => {
    if (e.button || !e.isPrimary) return;
    e.preventDefault();
    slider.setPointerCapture(e.pointerId);
    const { left, width } = plot.getBoundingClientRect();
    const [a,b] = range || [0, all];
    gesture = { left, width, a, b, x: e.clientX };
  };
  slider.onpointermove = (e) => {
    if (!gesture) return;
    const { x, left, width } = gesture;
    const selection = $('selection');
    selection.hidden = false;
    selection.style.left = clamp(Math.min(x,e.clientX)-left,0,width) + 'px';
    selection.style.width = Math.abs(clamp(e.clientX-left,0,width)-clamp(x-left,0,width)) + 'px';
  };
  slider.onpointercancel = () => { gesture = null; $('selection').hidden = true; };
  slider.onpointerup = (e) => {
    if (!gesture) return;
    const { x, left, width, a, b } = gesture;
    slider.onpointercancel();
    const t = (pos) => Math.round(a + clamp((pos-left)/width,0,1)*(b-a));
    if (Math.abs(x-e.clientX) < 5) return scrub(t(x));
    if (plot.classList.contains('pan') || e.shiftKey) {
      const shift = t(x)-t(e.clientX);
      zoom(a+shift,b+shift);
    } else zoom(t(Math.min(x,e.clientX)), t(Math.max(x,e.clientX)));
  };
}

export function timeline(frame, cursor, elapsed = frame.summary.elapsed, arrivals = frame.arrivals) {
  if (run !== frame.summary.key) {
    run = frame.summary.key;
    range = focus = null;
  }
  const time = cursor ?? elapsed;
  $('clock').textContent = tr('s_18', frame.flow ? frame.flow+' · ' : '', cursor == null ? '' : tr('replay_3'), seconds(time));
  faults = [...frame.faults.values()].sort((a,b) => at(a)-at(b));
  all = faults.reduce((max, f) => f.duration ? Math.max(max, f.at+f.duration) : max, Math.max(1, elapsed));
  const [left,right] = range || [0, all], span = right-left;
  const pct = (t) => `${clamp((t-left)/span,0,1)*100}%`;
  const slider = $('scrub');
  slider.min = left;
  slider.max = right;
  slider.value = time;
  slider.setAttribute('aria-valuetext', tr('s_5', seconds(time)));
  $('cursor').hidden = time < left || time > right;
  $('cursor').style.left = pct(time);
  $('fit').disabled = !range;
  $('earlier').disabled = $('later').disabled = !faults.length;
  $('clip').disabled = !elapsed || right > elapsed || ['running','starting','draining'].includes(frame.summary.status);
  $('clip').textContent = range ? tr('copy_s_range', +(span/1000).toFixed(3)) : tr('copy_all');
  const lanes = [], bands = [], rows = [], names = [];
  for (const f of faults) {
    const a = f.at ?? f.requested, end = f.duration ? a+f.duration : f.end ?? elapsed;
    const b = Math.max(end, f.end ?? end);
    if (a >= right || b <= left) continue;
    let lane = lanes.findIndex((last) => last <= a);
    if (lane === -1) lane = lanes.length;
    lanes[lane] = b;
    const bar = (x,y,kind) => `<i class="${kind}" style="top:${lane*24+(kind === 'plan' ? 4 : 12)}px;left:${pct(x)};width:${Math.max(0,Math.min(y,right)-Math.max(x,left))*100/span}%"></i>`;
    if (f.duration) bands.push(bar(a,end,'plan'));
    if (f.start != null) bands.push(bar(f.start,f.end ?? elapsed,'actual'));
    names[lane] = names[lane] ? tr('fault') : tr('fault_2', f.fid);
    rows.push(schedule(f,a < left || end > right));
  }
  $('bands').style.height = Math.max(26,lanes.length*24+2)+'px';
  const labels = names.map((name,i) => `<span class="lane" style="top:${i*24+2}px">${name}</span>`);
  $('bands').innerHTML = (range && lanes.length ? labels.join('') : `<b>${tr('fault')}</b>`) + bands.join('');
  const list = rows.join('') || tr('no_faults_in_this_range');
  if ($('scheduleList').innerHTML !== list) $('scheduleList').innerHTML = list;
  const top = Math.max(100, Math.ceil(arrivals.reduce((max, e) => Math.max(max, e.ms), 0) / 100)*100);
  const points = arrivals.map((e) => `${e.t},${100-e.ms*100/top}`);
  const single = arrivals.length === 1 ? arrivals[0] : null;
  const sample = single ? `<strong class="sample" style="left:${pct(single.t)};top:${100-single.ms*100/top}%;--side:${single.t > left+span/2 ? '-100%' : '0%'}">${single.ms} ms</strong>` : '';
  $('latency').innerHTML = `<b>${tr('latency_ms')}</b><span>${top}</span><span>${top/2}</span><span>0</span>
    <svg viewBox="${left} 0 ${span} 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${points.join(' ')}"/>
    <path d="${points.map((p,i) => `M${p}v${(arrivals[i].ms-arrivals[i].low)*100/top}`).join('')}"/></svg>${sample}`;
  $('ticks').innerHTML = [0,.25,.5,.75,1].map((p) => `<span>${tr('s_5', +seconds(left+span*p))}</span>`).join('');
}
