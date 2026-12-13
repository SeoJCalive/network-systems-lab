import { seconds, pathText, faultText, targetText, packetButton, kinds, gauge } from './copy.js';

const $ = (id) => document.getElementById(id);
const labels = {
  drain: '신규 전송 중단', drained: '전송 대기 종료', skipped: '출발 노드 중지 · 전송 건너뜀',
  release: '해제 요청', repeat: '반복 시작', repeatStop: '반복 중단',
  ready: '기동', exit: '종료', pause: '일시 정지', resume: '재개', open: 'TCP 연결', close: 'TCP 끊김',
  unreachable: '도달 불가', send: '전송', receive: '수신', duplicate: '중복 무시', ack: 'ACK 수신', relayAck: 'ACK 중계',
  timeout: 'ACK 대기 시간 초과', exhausted: '재전송 한도 도달', redelivery: '같은 패킷 다시 전달', error: '실행 오류',
  plan: '예약', fault: '적용 중', applied: '적용됨', restore: '해제', missed: '놓침',
};
const reasons = { loss: '손실', overflow: '대기열 초과', closed: '연결 끊김', 'no route': '경로 없음' };

function row(e, trace) {
  let text = e.reason === 'late' ? '시각 지남 · 전송 건너뜀' : labels[e.kind];
  let where = e.node;
  if (e.fault) {
    where = targetText(e.fault.target);
    text = `${faultText(e.fault)} · ${text}`;
  } else if (e.peer) {
    const inbound = ['receive', 'duplicate', 'ack', 'relayAck'].includes(e.kind);
    where = inbound ? `${e.peer} → ${e.node}` : `${e.node} → ${e.peer}`;
  }
  if (e.kind === 'drained' && e.remaining.length) text = `대기 시간 초과 · 미완료 ${e.remaining.length}건`;
  if (e.kind === 'deliver') text = `도착 · ${e.ms} ms`;
  if (e.kind === 'retry') text = `재시도 ${e.attempt}`;
  if (e.kind === 'flight') text = e.service || e.wait ? `${e.frame} 대기 ${e.wait} ms · 처리 ${+e.service.toFixed(2)} ms` : `${e.frame} · ${e.ms} ms`;
  if (e.kind === 'served') text = `${e.frame} · 처리 완료`;
  if (e.kind === 'route') text = `경로 · ${pathText(e.path)}`;
  if (e.kind === 'drop') text = `${e.frame || ''} ${reasons[e.reason] || kinds[e.reason] || '버림'}`;
  if (e.kind === 'effect') text = `${e.frame} · ${kinds[e.effect]}${e.extra != null ? ` +${e.extra} ms` : e.taken ? ' 적용' : ' 미적용'}`;
  text = text.replace(/^DATA\b/, '데이터');
  return `<div class="event"><button data-time="${e.t}" title="수신 ${seconds(e.t)}초로 이동">${seconds(e.occurred ?? e.t)}초</button>
    ${trace ? '' : `<span>${e.id ? packetButton(e.id, e.flow) : e.flow || e.flows?.join(' ') || ''}</span>`}<span>${where}</span><span>${text}</span></div>`;
}

export function eventList(view, trace, limit) {
  const events = trace ? trace.hops : view.log;
  const list = $('eventList');
  const title = trace ? `${trace.flow || ''} #${trace.id} 추적` : `${view.flow || '전체'} 사건`;
  const changed = $('eventTitle').textContent !== title;
  if (!changed && !trace && list.scrollTop && list.dataset.limit === String(limit) &&
      view.summary.status === 'running' && list.dataset.key === view.summary.key) return;
  list.dataset.key = view.summary.key;
  list.dataset.limit = limit;
  $('eventTitle').textContent = title;
  list.classList.toggle('tracing', !!trace);
  let html;
  if (trace) {
    html = events.map((e) => row(e, true)).join('') || '이 시각까지 기록 없음';
  } else {
    html = events.slice(-limit).reverse().map((e) => row(e, false)).join('');
    if (events.length > limit) html += '<button id="older">이전 이벤트</button>';
  }
  html ||= '아직 기록된 사건이 없습니다.';
  if (list.innerHTML !== html) list.innerHTML = html;
  if (changed) list.scrollTop = 0;
}

export function overview(view, horizon, time, trace) {
  const slider = $('moment');
  slider.max = Math.max(1,horizon);
  slider.value = time;
  $('instant').textContent = `${seconds(time)}초`;
  $('instant').style.setProperty('--turn',`${(time % 60000)/60000}turn`);
  $('seek').firstChild.textContent = trace ? '선택 시점' : '실행 시간';
  $('scale').innerHTML = [0,.25,.5,.75,1].map(p => `<span>${+(p*horizon/1000).toFixed(2)}초</span>`).join('');
  const events = (trace ? trace.steps : view.log).filter(e => trace || ['deliver','route','applied','restore','pause','exit','send','drop'].includes(e.kind));
  $('marks').innerHTML = events.slice(-40).map(e => `<i data-kind="${e.kind}" style="left:${e.t*100/slider.max}%"></i>`).join('');
  const recent = events.slice(-3).map(e => `<button data-kind="${e.kind}" data-time="${e.t}">${seconds(e.t)}초　${e.id ? '#'+e.id : e.fault ? targetText(e.fault.target) : e.node} ${e.kind === 'route' ? '경로 변경' : e.kind === 'deliver' ? '도착' : e.kind === 'drop' ? '버림' : labels[e.kind]}</button>`).join('');
  const strip = $('recent');
  const html = recent || '아직 전송이나 경로 변경이 없습니다.';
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
  $('traceTitle').querySelector('h2').textContent = `패킷 #${trace.id}`;
  $('traceTitle').querySelector('span').innerHTML = `${trace.flow || ''}　${delivery ? `<span class="arrival">도착 · ${delivery.ms} ms${gauge(delivery.ms,Math.max(1000,delivery.ms))}</span>` : '도착 기록 없음'}`;
  $('previousHop').disabled = index <= 0;
  $('nextHop').disabled = index >= steps.length-1;
  $('retriesNote').textContent = `재전송 ${hops.filter(e => e.kind === 'retry').length}회`;
  const at = e => e.kind === 'send' ? '출발' : e.kind === 'duplicate' ? '중복' : e.node === delivery?.node ? '도착' : '수신';
  const total = steps.length && stamp(steps[steps.length-1])-stamp(steps[0]);
  const html = steps.map((e,i) => `<button data-hop="${i}" aria-current="${index===i}"><i>${i}</i><b>${e.node}</b><span>${at(e,i)}</span>${seconds(stamp(e))}초${i && steps[i-1].node === e.peer && stamp(e)>=stamp(steps[i-1]) ? `<small>${stamp(e)-stamp(steps[i-1])} ms${gauge(stamp(e)-stamp(steps[i-1]),total)}</small>` : ''}</button>`).join('');
  const list = $('steps');
  if (list.innerHTML !== html) {
    list.innerHTML = html || '수신한 홉이 없습니다. 전체 사건에서 전송 상태를 확인하세요.';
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
  note.innerHTML = `<b>${index}홉　${current.node} ${at(current,index)}</b>${seconds(stamp(current))}초${steps[index+1] ? `　다음 기록 ${steps[index+1].node}` : ''}${gauge(stamp(current)-stamp(steps[0]),total)}`;
}

function schedule(entry, clipped) {
  const { at, duration, start, end, missed, requested } = entry;
  const plan = duration ? `예약 ${seconds(at)}–${seconds(at + duration)}초` : '즉시';
  const actual = missed ? (entry.unconfirmed ? '적용 확인 전 종료' : '놓침') : start != null ? `적용 ${seconds(start)}${end != null ? '–' + seconds(end) : ''}초`
    : requested != null ? '적용 중' : '대기';
  const error = duration && start != null ? ` · 시작 ${start - at >= 0 ? '+' : ''}${start - at} ms` : '';
  return `<div class="${entry.observed ? 'measured' : ''}"><button data-fault="${entry.fid}">${entry.fid}. ${targetText(entry.target)} · ${faultText(entry)}</button>
    <span>${plan}</span><span>${actual}${error}${clipped ? ' · 일부만 복사' : ''}</span></div>`;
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
  $('clock').textContent = `${frame.flow ? frame.flow+' · ' : ''}${cursor == null ? '' : '다시 보기 · '}${seconds(time)}초`;
  faults = [...frame.faults.values()].sort((a,b) => at(a)-at(b));
  all = faults.reduce((max, f) => f.duration ? Math.max(max, f.at+f.duration) : max, Math.max(1, elapsed));
  const [left,right] = range || [0, all], span = right-left;
  const pct = (t) => `${clamp((t-left)/span,0,1)*100}%`;
  const slider = $('scrub');
  slider.min = left;
  slider.max = right;
  slider.value = time;
  slider.setAttribute('aria-valuetext', `${seconds(time)}초`);
  $('cursor').hidden = time < left || time > right;
  $('cursor').style.left = pct(time);
  $('fit').disabled = !range;
  $('earlier').disabled = $('later').disabled = !faults.length;
  $('clip').disabled = !elapsed || right > elapsed || ['running','starting','draining'].includes(frame.summary.status);
  $('clip').textContent = range ? `${+(span/1000).toFixed(3)}초 구간 복사` : '전체 복사';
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
    names[lane] = names[lane] ? '장애' : `장애 ${f.fid}`;
    rows.push(schedule(f,a < left || end > right));
  }
  $('bands').style.height = Math.max(26,lanes.length*24+2)+'px';
  const labels = names.map((name,i) => `<span class="lane" style="top:${i*24+2}px">${name}</span>`);
  $('bands').innerHTML = (range && lanes.length ? labels.join('') : '<b>장애</b>') + bands.join('');
  const list = rows.join('') || '구간에 장애 없음';
  if ($('scheduleList').innerHTML !== list) $('scheduleList').innerHTML = list;
  const top = Math.max(100, Math.ceil(arrivals.reduce((max, e) => Math.max(max, e.ms), 0) / 100)*100);
  const points = arrivals.map((e) => `${e.t},${100-e.ms*100/top}`);
  $('latency').innerHTML = `<b>지연 (ms)</b><span>${top}</span><span>${top/2}</span><span>0</span>
    <svg viewBox="${left} 0 ${span} 100" preserveAspectRatio="none" aria-hidden="true"><polyline points="${points.join(' ')}"/>
    <path d="${points.map((p,i) => `M${p}v${(arrivals[i].ms-arrivals[i].low)*100/top}`).join('')}"/></svg>`;
  $('ticks').innerHTML = [0,.25,.5,.75,1].map((p) => `<span>${+seconds(left+span*p)}초</span>`).join('');
}
