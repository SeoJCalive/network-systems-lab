import { labels as localized, tr } from './language.js';
import { seconds, pathText, faultText, targetText, packetButton, kinds } from './copy.js';

const $ = (id) => document.getElementById(id);
const labels = localized({
  drain: ['New sends stopped', '신규 전송 중단'], drained: ['Send queue drained', '전송 대기 종료'], skipped: ['Source stopped · Send skipped', '출발 노드 중지 · 전송 건너뜀'],
  release: ['Clear requested', '해제 요청'], repeat: ['Repeat started', '반복 시작'], repeatStop: ['Repeat stopped', '반복 중단'],
  ready: ['Started', '기동'], exit: ['Exited', '종료'], pause: ['Paused', '일시 정지'], resume: ['Resumed', '재개'], open: ['TCP connected', 'TCP 연결'], close: ['TCP disconnected', 'TCP 끊김'],
  unreachable: ['Unreachable', '도달 불가'], send: ['Sent', '전송'], receive: ['Received', '수신'], duplicate: ['Duplicate ignored', '중복 무시'], ack: ['ACK received', 'ACK 수신'], relayAck: ['ACK relayed', 'ACK 중계'],
  timeout: ['ACK timeout', 'ACK 대기 시간 초과'], exhausted: ['Retry limit reached', '재전송 한도 도달'], redelivery: ['Packet redelivered', '같은 패킷 다시 전달'], error: ['Run error', '실행 오류'],
  plan: ['Scheduled', '예약'], fault: ['Applying', '적용 중'], applied: ['Applied', '적용됨'], restore: ['Cleared', '해제'], missed: ['Missed', '놓침'],
});
const reasons = localized({ loss: ['Loss', '손실'], overflow: ['Queue overflow', '대기열 초과'], closed: ['Disconnected', '연결 끊김'], 'no route': ['No route', '경로 없음'] });

function row(e, trace) {
  let text = e.reason === 'late' ? tr("Skipped send · Time passed", "시각 지남 · 전송 건너뜀") : labels[e.kind];
  let where = e.node;
  if (e.fault) {
    where = targetText(e.fault.target);
    text = `${faultText(e.fault)} · ${text}`;
  } else if (e.peer) {
    const inbound = ['receive', 'duplicate', 'ack', 'relayAck'].includes(e.kind);
    where = inbound ? `${e.peer} → ${e.node}` : `${e.node} → ${e.peer}`;
  }
  if (e.kind === 'drained' && e.remaining.length) text = tr("Drain timed out · {0} unfinished", "대기 시간 초과 · 미완료 {0} 건", e.remaining.length);
  if (e.kind === 'deliver') text = tr("Arrived · {0} ms", "도착 · {0} ms", e.ms);
  if (e.kind === 'retry') text = tr("Retry {0}", "재시도 {0}", e.attempt);
  if (e.kind === 'flight') text = e.service || e.wait ? tr("{0} queued {1} ms · served {2} ms", "{0} 대기 {1} ms · 처리 {2} ms", e.frame, e.wait, +e.service.toFixed(2)) : `${e.frame} · ${e.ms} ms`;
  if (e.kind === 'served') text = tr("{0} · Service complete", "{0} · 처리 완료", e.frame);
  if (e.kind === 'route') text = tr("Route · {0}", "경로 · {0}", pathText(e.path));
  if (e.kind === 'drop') text = `${e.frame || ''} ${reasons[e.reason] || kinds[e.reason] || tr("Dropped", "버림")}`;
  if (e.kind === 'effect') text = `${e.frame} · ${kinds[e.effect]}${e.extra != null ? ` +${e.extra} ms` : e.taken ? tr(" Applied", " 적용") : tr(" Not applied", " 미적용")}`;
  text = text.replace(/^DATA\b/, tr("Data", "데이터"));
  return `<div class="event"><button data-time="${e.t}" title="${tr("Jump to receipt at {0} s", "수신 {0} 초로 이동", seconds(e.t))}">${tr("{0} s", "{0} 초", seconds(e.occurred ?? e.t))}</button>
    ${trace ? '' : `<span>${e.id ? packetButton(e.id, e.flow) : e.flow || e.flows?.join(' ') || ''}</span>`}<span>${where}</span><span>${text}</span></div>`;
}

export function eventList(view, trace, limit) {
  const events = trace ? trace.hops : view.log;
  const list = $('eventList');
  const title = trace ? tr("Trace {0} #{1}", "{0} #{1} 추적", trace.flow || '', trace.id) : tr("{0} events", "{0} 사건", view.flow || tr("All", "전체"));
  const changed = $('eventTitle').textContent !== title;
  if (!changed && !trace && list.scrollTop && list.dataset.limit === String(limit) &&
      view.summary.status === 'running' && list.dataset.key === view.summary.key) return;
  list.dataset.key = view.summary.key;
  list.dataset.limit = limit;
  $('eventTitle').textContent = title;
  list.classList.toggle('tracing', !!trace);
  let html;
  if (trace) {
    html = events.map((e) => row(e, true)).join('') || tr("No events at this time", "이 시각까지 기록 없음");
  } else {
    html = events.slice(-limit).reverse().map((e) => row(e, false)).join('');
    if (events.length > limit) html += `<button id="older">${tr("Older events", "이전 이벤트")}</button>`;
  }
  html ||= tr("No events recorded yet.", "아직 기록된 사건이 없습니다.");
  if (list.innerHTML !== html) list.innerHTML = html;
  if (changed) list.scrollTop = 0;
}

export function overview(view, horizon, time, trace) {
  const slider = $('moment');
  slider.max = Math.max(1,horizon);
  slider.value = time;
  $('instant').textContent = tr("{0} s", "{0} 초", seconds(time));
  $('seek').firstChild.textContent = trace ? tr("Selected time", "선택 시점") : tr("Run time", "실행 시간");
  $('scale').innerHTML = [0,.25,.5,.75,1].map(p => `<span>${tr("{0} s", "{0} 초", +(p*horizon/1000).toFixed(2))}</span>`).join('');
  const events = (trace ? trace.steps : view.log).filter(e => trace || ['deliver','route','applied','restore','pause','exit','send','drop'].includes(e.kind));
  $('marks').innerHTML = events.slice(-40).map(e => `<i data-kind="${e.kind}" style="left:${e.t*100/slider.max}%"></i>`).join('');
  const recent = events.slice(-3).map(e => `<button data-kind="${e.kind}" data-time="${e.t}">${tr("{0} s　{1} {2}", "{0} 초　{1} {2}", seconds(e.t), e.id ? '#'+e.id : e.fault ? targetText(e.fault.target) : e.node, e.kind === 'route' ? tr("Route change", "경로 변경") : e.kind === 'deliver' ? tr("Arrived", "도착") : e.kind === 'drop' ? tr("Dropped", "버림") : labels[e.kind])}</button>`).join('');
  const strip = $('recent');
  const html = recent || tr("No sends or route changes yet.", "아직 전송이나 경로 변경이 없습니다.");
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
  $('traceTitle').querySelector('h2').textContent = tr("Packet #{0}", "패킷 #{0}", trace.id);
  $('traceTitle').querySelector('span').innerHTML = `${trace.flow || ''}　${delivery ? `<span class="arrival">${tr("Arrived · {0} ms", "도착 · {0} ms", delivery.ms)}</span>` : tr("No arrival recorded", "도착 기록 없음")}`;
  $('previousHop').disabled = index <= 0;
  $('nextHop').disabled = index >= steps.length-1;
  $('retriesNote').textContent = tr("Retries {0}", "재전송 {0} 회", hops.filter(e => e.kind === 'retry').length);
  const at = e => e.kind === 'send' ? tr("Source", "출발") : e.kind === 'duplicate' ? tr("Duplicate", "중복") : e.node === delivery?.node ? tr("Arrived", "도착") : tr("Received", "수신");
  const html = steps.map((e,i) => `<button data-hop="${i}" aria-current="${index===i}"><i>${i}</i><b>${e.node}</b><span>${at(e,i)}</span>${tr("{0} s{1}", "{0} 초{1}", seconds(stamp(e)), i && steps[i-1].node === e.peer && stamp(e)>=stamp(steps[i-1]) ? `<small>${stamp(e)-stamp(steps[i-1])} ms</small>` : '')}</button>`).join('');
  const list = $('steps');
  if (list.innerHTML !== html) {
    list.innerHTML = html || tr("No hops received. Check all events for send status.", "수신한 홉이 없습니다. 전체 사건에서 전송 상태를 확인하세요.");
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
  note.innerHTML = `<b>${tr("Hop {0}　{1} {2}", "{0} 홉　{1} {2}", index, current.node, at(current,index))}</b>${tr("{0} s{1}", "{0} 초{1}", seconds(stamp(current)), steps[index+1] ? tr("　Next event: {0}", "　다음 기록 {0}", steps[index+1].node) : '')}`;
}

function schedule(entry, clipped) {
  const { at, duration, start, end, missed, requested } = entry;
  const plan = duration ? tr("Scheduled {0}–{1} s", "예약 {0}–{1} 초", seconds(at), seconds(at + duration)) : tr("Now", "즉시");
  const actual = missed ? (entry.unconfirmed ? tr("Ended before fault was confirmed", "적용 확인 전 종료") : tr("Missed", "놓침")) : start != null ? tr("Applied {0}{1} s", "적용 {0}{1} 초", seconds(start), end != null ? '–' + seconds(end) : '')
    : requested != null ? tr("Applying", "적용 중") : tr("Pending", "대기");
  const error = duration && start != null ? tr(" · Start offset {0}{1} ms", " · 시작 {0}{1} ms", start - at >= 0 ? '+' : '', start - at) : '';
  return `<div class="${entry.observed ? 'measured' : ''}"><button data-fault="${entry.fid}">${entry.fid}. ${targetText(entry.target)} · ${faultText(entry)}</button>
    <span>${plan}</span><span>${actual}${error}${clipped ? tr(" · Partially copied", " · 일부만 복사") : ''}</span></div>`;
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
  $('clock').textContent = tr("{0}{1}{2} s", "{0}{1}{2} 초", frame.flow ? frame.flow+' · ' : '', cursor == null ? '' : tr("Replay · ", "다시 보기 · "), seconds(time));
  faults = [...frame.faults.values()].sort((a,b) => at(a)-at(b));
  all = faults.reduce((max, f) => f.duration ? Math.max(max, f.at+f.duration) : max, Math.max(1, elapsed));
  const [left,right] = range || [0, all], span = right-left;
  const pct = (t) => `${clamp((t-left)/span,0,1)*100}%`;
  const slider = $('scrub');
  slider.min = left;
  slider.max = right;
  slider.value = time;
  slider.setAttribute('aria-valuetext', tr("{0} s", "{0} 초", seconds(time)));
  $('cursor').hidden = time < left || time > right;
  $('cursor').style.left = pct(time);
  $('fit').disabled = !range;
  $('earlier').disabled = $('later').disabled = !faults.length;
  $('clip').disabled = !elapsed || right > elapsed || ['running','starting','draining'].includes(frame.summary.status);
  $('clip').textContent = range ? tr("Copy {0} s range", "{0} 초 구간 복사", +(span/1000).toFixed(3)) : tr("Copy all", "전체 복사");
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
    names[lane] = names[lane] ? tr("Fault", "장애") : tr("Fault {0}", "장애 {0}", f.fid);
    rows.push(schedule(f,a < left || end > right));
  }
  $('bands').style.height = Math.max(26,lanes.length*24+2)+'px';
  const labels = names.map((name,i) => `<span class="lane" style="top:${i*24+2}px">${name}</span>`);
  $('bands').innerHTML = (range && lanes.length ? labels.join('') : `<b>${tr("Fault", "장애")}</b>`) + bands.join('');
  const list = rows.join('') || tr("No faults in this range", "구간에 장애 없음");
  if ($('scheduleList').innerHTML !== list) $('scheduleList').innerHTML = list;
  const top = Math.max(100, Math.ceil(arrivals.reduce((max, e) => Math.max(max, e.ms), 0) / 100)*100);
  const points = arrivals.map((e) => `${e.t},${100-e.ms*100/top}`);
  const single = arrivals.length === 1 ? arrivals[0] : null;
  const sample = single ? `<strong class="sample" style="left:${pct(single.t)};top:${100-single.ms*100/top}%;--side:${single.t > left+span/2 ? '-100%' : '0%'}">${single.ms} ms</strong>` : '';
  $('latency').innerHTML = `<b>${tr("Latency (ms)", "지연 (ms)")}</b><span>${top}</span><span>${top/2}</span><span>0</span>
    <svg viewBox="${left} 0 ${span} 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${points.join(' ')}"/>
    <path d="${points.map((p,i) => `M${p}v${(arrivals[i].ms-arrivals[i].low)*100/top}`).join('')}"/></svg>${sample}`;
  $('ticks').innerHTML = [0,.25,.5,.75,1].map((p) => `<span>${tr("{0} s", "{0} 초", +seconds(left+span*p))}</span>`).join('');
}
