import { seconds, pathText, faultText, targetText, packetButton } from './copy.js';

const $ = (id) => document.getElementById(id);
const labels = {
  drain: '신규 전송 중단', drained: '전송 대기 종료', skipped: '출발 노드 중지 · 전송 건너뜀',
  release: '해제 요청', repeat: '반복 시작', repeatStop: '반복 중단',
  ready: '기동', exit: '종료', pause: '일시 정지', resume: '재개', open: 'TCP 연결', close: 'TCP 끊김',
  unreachable: '도달 불가', send: '전송', receive: '수신', duplicate: '중복 억제', ack: 'ACK 수신',
  timeout: 'ACK 시간 초과', exhausted: '재전송 소진', redelivery: '다시 도착', error: '실행 오류',
  plan: '예약', fault: '적용 중', applied: '적용됨', restore: '해제', missed: '놓침',
};
const reasons = { loss: '손실', overflow: '큐 초과', closed: '연결 끊김', 'no route': '경로 없음' };

function row(e, trace) {
  let text = labels[e.kind];
  let where = e.node;
  if (e.fault) {
    where = targetText(e.fault.target);
    text = `${faultText(e.fault)} · ${text}`;
  } else if (e.peer) {
    const inbound = ['receive', 'duplicate', 'ack'].includes(e.kind);
    where = inbound ? `${e.peer} → ${e.node}` : `${e.node} → ${e.peer}`;
  }
  if (e.kind === 'drained' && e.remaining.length) text = `대기 시간 초과 · 미완료 ${e.remaining.length}건`;
  if (e.kind === 'deliver') text = `도착 · ${e.ms} ms`;
  if (e.kind === 'retry') text = `재시도 ${e.attempt}`;
  if (e.kind === 'route') text = `경로 · ${pathText(e.path)}`;
  if (e.kind === 'drop') text = `${e.frame || ''} ${reasons[e.reason]}`;
  return `<div class="event"><button data-time="${e.t}" title="이 시각 보기">${seconds(e.t)}초</button>
    ${trace ? '' : `<span>${e.id ? packetButton(e.id) : ''}</span>`}<span>${where}</span><span>${text}</span></div>`;
}

export function eventList(view, trace, limit) {
  const events = trace ? trace.hops : view.log;
  const list = $('eventList');
  const title = trace ? `#${trace.id} 추적` : '이벤트';
  const changed = $('eventTitle').textContent !== title;
  if (!changed && !trace && list.scrollTop && list.dataset.limit === String(limit) &&
      view.summary.status === 'running' && list.dataset.key === view.summary.key) return;
  list.dataset.key = view.summary.key;
  list.dataset.limit = limit;
  $('eventTitle').textContent = title;
  $('untrace').hidden = !trace;
  list.classList.toggle('tracing', !!trace);
  let html;
  if (trace) {
    html = events.map((e) => row(e, true)).join('') || '이 시각까지 기록 없음';
  } else {
    html = events.slice(-limit).reverse().map((e) => row(e, false)).join('');
    if (events.length > limit) html += '<button id="older">이전 이벤트</button>';
  }
  if (list.innerHTML !== html) list.innerHTML = html;
  if (changed) list.scrollTop = 0;
}

function schedule(entry) {
  const { at, duration, start, end, missed, requested } = entry;
  const plan = duration ? `예약 ${seconds(at)}–${seconds(at + duration)}초` : '즉시';
  const actual = missed ? (entry.unconfirmed ? '적용 확인 전 종료' : '놓침') : start != null ? `적용 ${seconds(start)}${end != null ? '–' + seconds(end) : ''}초`
    : requested != null ? '적용 중' : '대기';
  const error = duration && start != null ? ` · 시작 ${start - at >= 0 ? '+' : ''}${start - at} ms` : '';
  return `<div><b>${targetText(entry.target)} · ${faultText(entry)}</b><span>${plan}</span><span>${actual}${error}</span></div>`;
}

export function timeline(frame, cursor, elapsed = frame.summary.elapsed) {
  const time = cursor ?? elapsed;
  $('clock').textContent = `${cursor == null ? '' : '다시 보기 · '}${seconds(time)}초`;
  const scrub = $('scrub');
  scrub.setAttribute('aria-valuetext', `${seconds(time)}초`);
  // Keep the reference chart fixed while live observations continue in the background.
  if (cursor != null) {
    scrub.value = time;
    $('cursor').style.left = `${time * 100 / scrub.max}%`;
    return;
  }
  const faults = [...frame.faults.values()];
  const span = faults.reduce((max, f) => f.duration ? Math.max(max, f.at + f.duration) : max, Math.max(1, elapsed));
  const pct = (t) => `${t * 100 / span}%`;
  const bar = (a, b, kind) => `<i class="${kind}" style="left:${pct(a)};width:${pct(b - a)}"></i>`;
  scrub.max = span;
  scrub.value = time;
  $('cursor').style.left = pct(time);
  $('bands').innerHTML = '<b>장애</b>' + faults.map((f) =>
    `${f.duration ? bar(f.at, f.at + f.duration, 'plan') : ''}${f.start != null ? bar(f.start, f.end ?? elapsed, 'actual') : ''}`
  ).join('');
  const scheduleHtml = faults.reverse().map(schedule).join('') || '장애 없음';
  if ($('scheduleList').innerHTML !== scheduleHtml) $('scheduleList').innerHTML = scheduleHtml;
  const arrivals = frame.arrivals;
  const chart = $('latency');
  const key = `${frame.summary.key}:${frame.summary.deliver}`;
  if (chart.dataset.series !== key) {
    const top = Math.max(100, Math.ceil(arrivals.reduce((max, e) => Math.max(max, e.ms), 0) / 100) * 100);
    const points = arrivals.map((e) => `${e.t},${100 - e.ms * 100 / top}`);
    chart.innerHTML = `<b>지연 (ms)</b><span>${top}</span><span>${top / 2}</span><span>0</span>
      <svg preserveAspectRatio="none" aria-hidden="true"><polyline points="${points.join(' ')}"/>
        <path d="${points.map((p) => `M${p}h0`).join('')}"/></svg>`;
    chart.dataset.series = key;
  }
  chart.querySelector('svg').setAttribute('viewBox', `0 0 ${span} 100`);
  $('ticks').innerHTML = [0, .25, .5, .75, 1].map((f) => `<span>${+(span * f / 1000).toFixed(2)}초</span>`).join('');
}
