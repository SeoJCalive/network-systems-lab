import { language, locale, tr } from './language.js';
import { states, seconds, pathText, targetText, faultText } from './copy.js';

const $ = (id) => document.getElementById(id);
import { modes, catalog, symbol } from './copy.js';
import { topology } from './map.js';
import { observe, activeFaults } from './trace.js';
const ms = (value, fallback = tr("None", "없음")) => value == null ? fallback : `${+value.toFixed(2)} ms`;
const when = (r) => new Date(r.created * 1000).toLocaleString(locale(), { hour12: false });
const fault = (f) => `${targetText(f.target)} · ${faultText(f)}`;
const recovery = (r) => !r.affected?.length ? tr("Not measurable", "측정 불가") : !r.opportunities ? tr("Not measurable · No sends", "측정 불가 · 전송 없음") : r.overlap ? tr("Cause unclear", "원인 구분 불가") : ms(r.recovery, tr("No arrivals", "도착 없음"));
function change(r, key) {
  if (r.overlap) return tr("Faults overlap", "장애가 겹쳐 구분 불가");
  if (r[key] < 0) return tr("{0} before reference time", "기준 시각보다 {0} 전", ms(-r[key]));
  return ms(r[key], key === 'detection' ? tr("Not detected", "감지되지 않음") : tr("No change", "변경 없음"));
}
const rate = (r) => r.send ? `${(r.deliver * 100 / r.send).toFixed(1)} %` : tr("Not measurable", "측정 불가");
function load(r) {
  return ['planned','dispatch','send','deliver'].map((k) =>
    `<span>${k === 'deliver' ? tr("Arrived during send", "전송 중 도착") : catalog.metrics[k].label}<b>${(k === 'deliver' ? r.loadDelivered : r[k]) ?? tr("Not recorded", "기록 없음")}</b><small>${r.rates[k] == null ? '—' : r.rates[k] + tr(" packets/s", " 건/초")}</small></span>`).join('') +
    `<span>${tr("Final arrivals", "최종 도착")}<b>${r.deliver}</b><small>${tr("Unique", "중복 제외")}</small></span>`;
}
function affected(r, field) {
  if (!r.affected.length) return tr("Did not use this segment before the fault", "장애 직전 이 구간을 지나지 않음");
  function value(p) {
    if (field === 'restored') return p.restored ? change(p.restored, 'route') : tr("Not measurable", "측정 불가");
    if (field === 'route') return change(p, 'route');
    return recovery(p) + (p.arrival ? ` · <button data-open="${r.key}" data-trace="${p.arrival}">#${p.arrival}</button>` : '');
  }
  if (!Object.keys(r.byFlow).length) return value(r);
  if (r.affected.length === 1) return `${r.affected[0]} · ${value(r)}`;
  return r.affected.map(id => `${id} ${value(r.byFlow[id])}`).join('<br>') + `<br><b>${tr("Slowest · {0}", "가장 늦은 값 · {0}", value(r))}</b>`;
}
function interval(r) {
  const plan = r.intervals.map(x => `${x.flow} ${x.interval ? x.interval+' ms' : tr("Stopped", "중단")}`).join(' · ') || (r.scenario.sends ? tr("Scheduled", "예약") : tr("Manual", "수동"));
  return `${plan}<br>${tr("Actual interval · Median {0} · Max {1}", "실제 간격 · 중앙값 {0} · 최대 {1}", ms(r.medianGap,tr("Not measurable", "측정 불가")), ms(r.maxGap,tr("Not measurable", "측정 불가")))}`;
}
function missing(r) {
  if (r.planned == null) return tr("Not recorded", "기록 없음");
  if (r.planned === r.send) return tr("None missed", "누락 없음");
  return tr("{0} missed · Late {1} · Source stopped {2} · Requested but not sent {3}", "{0} 건 누락 · 시간 초과 {1} · 출발 노드 중지 {2} · 요청 후 전송 안 됨 {3}", r.planned-r.send, r.misses.late || 0, r.misses.source || 0, r.dispatch-r.send);
}


export function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const size = (bytes) => bytes == null ? tr("Not recorded", "기록 없음") : bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;

function record(r) {
  return `<div class="record"><label><input type="checkbox" aria-label="${tr("Select {0} for comparison", "{0} 비교 선택", when(r))}" value="${r.key}"><b></b></label>
    <div><b>${r.flowCount > 1 ? tr("Flow ", "흐름 ")+r.flowCount : r.source+' → '+r.sink} · <span>${symbol(r.mode)}${modes[r.mode]}</span> · <span>${symbol(r.reliability)}${catalog.reliability[r.reliability]}</span></b><small>${when(r)}</small>${r.recordingError != null ? tr("Recording stopped at {0} s", "기록 중단 {0} 초", seconds(r.recordingError)) : ''}</div>
    <div>${tr("Nodes {0} · Links {1}", "노드 {0} · 링크 {1}", r.nodes, r.links)}<small>${tr("{0} · {1} s", "{0} · {1} 초", states[r.status], seconds(r.elapsed))}</small></div>
    <div>${tr("Arrived {0} / {1}", "도착 {0} / {1}", r.deliver ?? '—', r.send ?? '—')}<small>${tr("Mean latency {0}", "평균 지연 {0}", ms(r.latency, '—'))}</small></div>
    <div class="row"><button data-open="${r.key}">${tr("Open map ›", "지도 열기 ›")}</button><details><summary>${tr("More", "더보기")}</summary>
      <div class="row"><button data-copy="${r.key}">${tr("Copy settings", "조건 복사")}</button><button data-export="${r.key}">${tr("Export", "내보내기")}</button>
      <button data-delete="${r.key}" ${['starting','running','draining'].includes(r.status) ? 'disabled' : ''}>${tr("Delete", "삭제")}</button>
      <small>${tr("About {0}{1} · Retries {2} · Drops {3}", "약 {0}{1} · 재전송 {2} · 버림 {3}", size(r.size), r.elapsed ? tr(" · {0}/min", " · {0}/분", size(r.size * 60000 / r.elapsed)) : '', r.retry ?? '—', r.drop ?? '—')}</small></div></details></div></div>`;
}

function table(rows) {
  return `<table>${rows.map(([label, ...values]) => `<tr><th>${label}</th>${values.map((v) =>
    `<td>${v}</td>`).join('')}</tr>`).join('')}</table>`;
}

function differences(runs) {
  const conditions = runs.map(({ scenario: s, mode, policy, manual, manualSends, intervals, timing }) => ({
    [tr("Routing", "경로 선택")]: modes[mode],
    [tr("Retransmission", "재전송 방식")]: [catalog.reliability[policy.reliability], ...Object.entries(policy.overrides).map(([id,k]) => `${id} ${catalog.reliability[k]}`)].join(', '),
    [tr("Max retries", "최대 재전송")]: tr("{0} times", "{0} 회", policy.retries),
    [tr("Flow schedule", "흐름 일정")]: s.flows?.map(({id,source,destination,pattern:p}) => `${id} ${source} → ${destination} · ${p.type === 'manual' ? tr("Manual", "수동") : tr("{0} s {1}{2}", "{0} 초 {1}{2}", seconds(p.at), p.interval ? p.interval+tr(" ms intervals", " ms마다") : (p.count || 1)+tr(" packets", " 건"), p.until ? ' · '+seconds(p.until)+tr(" s to stop", " 초 중단") : '')}`).join(', ') || `${s.source} → ${s.sink}`,
    [tr("Node", "노드")]: s.nodes.map((n) => n.id).sort().join(', '),
    [tr("Link", "링크")]: s.links.map((l) => tr("{0}–{1} {2} ms · {3} · {4} slots{5}", "{0}–{1} {2} ms · {3} · {4} 칸{5}", l.a, l.b, l.ms, l.capacity ? l.capacity+tr(" frames/s", " 프레임/초") : tr("Unlimited", "무제한"), l.slots || 4, l.control ? tr(" (includes control)", " (제어 포함)") : '')).sort().join(', '),
    [tr("Random seed", "난수 시작값")]: s.seed, [tr("Pending ACKs", "ACK 대기")]: ms(s.timeout), [tr("Restart", "재시작")]: s.remember === false ? tr("Clear processed IDs", "처리한 번호 삭제") : tr("Keep processed IDs", "처리한 번호 유지"),
    [tr("End", "종료")]: s.duration ? tr("{0} s", "{0} 초", seconds(s.duration)) : tr("Stop manually", "수동 중지"),
    [tr("Sends", "전송")]: s.sends ? s.sends.map((x) => tr("{0} {1} s × {2}", "{0} {1} 초 × {2}", x.flow || 'F1', seconds(x.at), x.count)).join(', ') || tr("None", "없음")
      : s.flows ? tr("Flow schedule", "흐름 일정") : s.duration ? tr("Every {0} ms", "{0} ms마다", s.interval) : tr("Manual", "수동"),
    [tr("Schedule fault", "장애 예약")]: s.faults.map((f) => tr("{0} · {1} s for {2} s", "{0} · {1} 초부터 {2} 초", fault(f), seconds(f.at), seconds(f.duration))).join(', ') || tr("None", "없음"),
    [tr("Manual sends", "수동 발송")]: !timing ? tr("Not recorded", "기록 없음") : manualSends.map((x) => tr("{0} {1} s × {2} packets", "{0} {1} 초 × {2} 건", x.flow, seconds(x.at), x.count)).join(', ') || tr("None", "없음"),
    [tr("Repeat actions", "반복 조작")]: intervals.map((x) => tr("{0} {1} s {2}", "{0} {1} 초 {2}", x.flow, seconds(x.at), x.interval ? x.interval+tr(" ms intervals", " ms마다") : tr("Stopped", "중단"))).join(', ') || tr("None", "없음"),
    [tr("Manual faults", "즉시 적용")]: manual.map((f) => tr("{0} · {1} s{2}", "{0} · {1} 초{2}", fault(f), seconds(f.at), f.end == null ? '' : '–'+seconds(f.end)+tr(" s", " 초"))).join(', ') || tr("None", "없음"),
  }));
  return Object.keys(conditions[0]).filter((k) => conditions[0][k] !== conditions[1][k]).map((k) =>
    [k, ...conditions.map((c) => String(c[k]).length > 100 ? `<details><summary>${c[k].slice(0, 66)}…</summary>${c[k]}</details>` : c[k])]);
}

function pair(runs, aligned) {
  const low = Math.min(...runs.map(r => r.domain[0]));
  const high = Math.max(1, ...runs.map(r => r.domain[1]));
  let top = 100;
  for (const r of runs) for (const p of r.series) top = Math.max(top, p.ms);
  const x = (t) => (t - low) * 100 / (high - low);
  function plot(r) {
    if (!r.series.length) return tr("No arrival recorded", "도착 기록 없음");
    if (r.series.length === 1) {
      const [p] = r.series;
      return `<button class="sample" data-open="${r.key}" data-trace="${p.id}" title="${tr("{0} packets · Highest latency #{1}", "{0} 건 · 최대 지연 #{1}", p.n, p.id)}">${p.low === p.ms ? '' : p.low+'–'}${p.ms} ms</button><small>${tr("{0} s · #{1}", "{0} 초 · #{1}", seconds(p.t), p.id)}</small>`;
    }
    const points = r.series.map((e) => `${x(e.t)},${100 - e.ms * 100 / top}`);
    const ticks = [low, 0, high].filter((t, i) => i !== 1 || (x(t) > 12 && x(t) < 88));
    return `<div class="chart"><span>${top} ms</span><svg viewBox="0 0 100 100" preserveAspectRatio="none">
      <polyline points="${points.join(' ')}"/><path d="${points.map((p,i) => `M${p}v${(r.series[i].ms-r.series[i].low)*100/top}`).join('')}"/></svg>
      ${r.series.map(p => `<button data-open="${r.key}" data-trace="${p.id}" style="left:${x(p.t)}%;top:${100-p.ms*100/top}%" title="${tr("{0} s · {1} packets · {2}–{3} ms · Highest latency #{4}", "{0} 초 · {1} 건 · {2}–{3} ms · 최대 지연 #{4}", seconds(p.t), p.n, p.low, p.ms, p.id)}" aria-label="${tr("Open slowest packet #{0}", "최대 지연 #{0} 열기", p.id)}"></button>`).join('')}
      <i style="left:${x(0)}%"></i>${ticks.map((t) => `<small style="left:${x(t)}%">${tr("{0} s", "{0} 초", +(t / 1000).toFixed(2))}</small>`).join('')}</div>`;
  }
  const row = (name, fn) => [name, ...runs.map(fn)];
  const metric = (name,key,format = String) => row(name,r => format(r[key]));
  const changes = differences(runs);
  const different = runs[0].send !== runs[1].send || runs[0].rates.send !== runs[1].rates.send;
  const headers = [tr("Run records", "실행 기록"), ...runs.map((r,i) => `<button data-open="${r.key}">${tr("{0}. Open {1}", "{0}. {1} 열기", i+1, modes[r.mode])}</button><small>${when(r)}</small>`)];
  const baseline = aligned ? tr("Reference time", "기준 시각") : tr("Run start", "실행 시작");
  return `<h3>${tr("Different settings", "달라진 조건")}</h3>${table([headers, ...changes])}${changes.length ? '' : tr("Starting settings match.", "시작 조건이 같습니다.")}
    ${aligned ? `<h3>${tr("Time after fault", "장애 후 걸린 시간")}</h3>${table([
      row(tr("Reference time", "기준 시각"), r => tr("{0} {1} s", "{0} {1} 초", r.installed ? tr("First application", "최초 적용") : tr("Application confirmed", "적용 확인"), seconds(r.zero))),
      row(tr("Neighbor disconnect detected", "이웃 연결 끊김 감지"), r => change(r,'detection')),
      row(tr("Source route change", "출발지 경로 변경"), r => affected(r,'route')),
      row(tr("First new packet to arrive", "새 패킷 첫 도착"), r => affected(r,'recovery')),
      row(tr("Route change after clearing", "해제 후 경로 변경"), r => affected(r,'restored'))])}` : ''}
    <h3>${tr("Sends and arrivals", "전송과 도착")}</h3>${table([row(tr("Packet counts", "패킷 수 (건)"), r => `<div class="load">${load(r)}</div>`),
    row(tr("Send interval", "전송 간격"), interval), row(tr("Missed sends", "전송 누락"), missing),
    row(tr("Final delivery rate", "최종 도착률"), r => `<b>${rate(r)}</b>${different ? tr(" · Send totals differ", " · 전송량 다름") : ''}`)])}
    <h3>${tr("Arrival latency · {0} at 0 s", "도착 지연 · {0}이 0 초", baseline)}</h3>
    ${table([row(tr("Latency (ms)", "지연 (ms)"), plot),
      row(tr("Source route", "출발지 경로"), (r) => `<div class="changes">${r.changes.map((e) => `<button data-open="${r.key}" data-at="${e.received}">${tr("{0}{1} s　{2} · {3}", "{0}{1} 초　{2} · {3}", e.t>0?'+':'', seconds(e.t), e.flow, pathText(e.path))}</button>`).join('') || tr("No route", "경로 없음")}</div>`),
    ])}
    <h3>${tr("Run results", "실행 결과")}</h3>${table([row(tr("Final arrivals / sends", "최종 도착 / 전송"), (r) => `<b>${r.deliver} / ${r.send}</b>`),
      ...Object.entries(catalog.metrics).filter(([key]) => !['planned','dispatch','skipped','send','deliver','latency','retry','redelivery','drop','overflow','routeChanges','unfinished','recovery'].includes(key))
        .map(([key, meta]) => row(meta.label, r => r[key] == null ? tr("Not recorded", "기록 없음") : `${r[key]} ${meta.unit}`)),
      metric(tr("Mean latency", "평균 지연"), 'latency', value => ms(value, tr("Not measurable", "측정 불가"))), metric(tr("Retries", "재전송"),'retry'), row(tr("Packet redelivered", "같은 패킷 다시 전달"), r => r.redelivery),
      metric(tr("Dropped", "버림"),'drop'), metric(tr("Queue overflow", "대기열 초과"),'overflow'), metric(tr("Route changes", "경로 변경 횟수"),'routeChanges'), row(tr("Unfinished", "미완료"), r => r.legacy ? tr("Not recorded", "기록 없음") : r.unfinished)])}`;
}

function trials({ runs, spread, faults, flowSpread, flow, axis }) {
  const labels = axis === 'reliability' ? catalog.reliability : modes;
  const first = runs[0].scenario;
  const names = Object.keys(spread);
  const rows = Object.entries(catalog.metrics).map(([key, { label, unit }]) => [`${label} (${unit})`, ...names.map((mode) => {
    const m = spread[mode][key];
    return !m ? tr("Not measurable", "측정 불가") : `<b>${+m.median.toFixed(2)}</b>${m.n > 1 ? ` (${m.low}–${m.high})` : ''}${m.n < runs.length / names.length ? tr(" ({0} runs)", " ({0} 회)", m.n) : ''}`;
  })]);
  const different = new Set(runs.map(r => r.send)).size > 1;
  const flowRows = Object.entries(flowSpread).filter(([id]) => !flow || flow === id).flatMap(([id, groups]) => {
    const f = first.flows.find(x => x.id === id);
    const value = m => m ? `${+m.median.toFixed(2)}${m.n > 1 ? ` (${m.low}–${m.high})` : ''}` : '—';
    return names.map(mode => {
      const group = groups[mode];
      return [`${id} · ${f.source} → ${f.destination}`, labels[mode], ...['send','deliver','deliveryRate','throughput','latency','retry','overflow','routeChanges',faults.length?'recovery':'firstArrival'].map(k => value(group[k]))];
    });
  });
  const range = runs.length > names.length ? tr(" · Median (min–max)", " · 중앙값 (최소–최대)") : '';
  const summary = flowRows.length ? `<h3>${tr("Results by flow{0}", "흐름별 결과{0}", range)}</h3><div class="flowTable">${table([[tr("Flow", "흐름"),tr("Method", "방식"),tr("Transmission", "전송"),tr("Final arrivals", "최종 도착"),tr("Delivery rate %", "도착률 %"),tr("Arrivals/s while sending", "전송 중 도착 건/초"),tr("Latency (ms)", "지연 ms"),tr("Retries", "재전송"),tr("Queue overflow", "대기열 초과"),tr("Route changes", "경로 변경 횟수"),faults.length?tr("First arrival after fault (ms)", "장애 후 첫 도착 ms"):tr("First arrival (ms)", "첫 도착 ms")],...flowRows])}</div>` : '';
  const impact = faults.length ? `<h3>${tr("Time after fault", "장애 후 걸린 시간")}</h3>${table([[tr("Method", "방식"), tr("Source route change", "출발지 경로 변경"), tr("First new packet to arrive", "새 패킷 첫 도착")],
    ...runs.map(r => [labels[r.variant], affected(r, 'route'), affected(r, 'recovery')])])}` : '';
  return `${impact}${summary}<div class="trialLoads">${runs.map((r,i) => `<div><b>${tr("Run {0} · {1}", "{0} 회 · {1}", Math.floor(i/names.length)+1, labels[r.variant])}</b>
    <div class="load">${load(r)}</div><span>${tr("Delivery rate {0}{1}", "도착률 {0}{1}", rate(r), different ? tr(" · Send totals differ", " · 전송량 다름") : '')}<br>${interval(r)}<br>${missing(r)}</span></div>`).join('')}</div>
    <p>${tr("{0} · Up to {1} retries · Nodes {2} · Links {3} · Seed {4} · {5} s each · {6}", "{0} · 재전송 최대 {1} 회 · 노드 {2} · 링크 {3} · 난수 시작값 {4} · {5} 초씩 · {6}", axis === 'reliability' ? modes[runs[0].mode] : catalog.reliability[first.reliability || 'hop'], first.retries ?? 3, first.nodes.length, first.links.length, first.seed, seconds(first.duration), first.flows ? tr("Per-flow schedule", "흐름별 일정") : first.sends ? tr("Scheduled sends", "예약 전송") : tr("Send every {0} ms", "{0} ms마다 전송", first.interval))}</p>
    <h3>${tr("{0} results{1}", "{0} 결과{1}", flow || tr("All", "전체"), range)}</h3>${table([[tr("Method", "방식"), ...names.map((n) => labels[n])], ...rows])}
    <h3>${tr("Individual runs", "회차별 기록")}</h3><div class="trials">${runs.map((r, i) => `<div><button data-open="${r.key}">${tr("Run {0} · {1}", "{0} 회 · {1}", Math.floor(i / 3) + 1, labels[r.variant])}</button>
      <span>${tr("Arrived {0} / {1}　{2}", "도착 {0} / {1}　{2}", r.deliver, r.send, ms(r.latency, '—'))}</span><span>${tr("Retries {0} · Drops {1}", "재전송 {0} · 버림 {1}", r.retry, r.drop)}</span>
      <span>${tr("First arrival {0}", "첫 도착 {0}", faults.length ? recovery(r) : tr("Not measurable", "측정 불가"))}</span></div>`).join('')}</div>`;
}

function comparisonMaps(api, data, batch) {
  const aligned = !!data.faults.length;
  const labels = data.axis === 'reliability' ? catalog.reliability : modes;
  const root = $('matched');
  let maps = [], token = 0, timer;
  function release() {
    token++;
    clearTimeout(timer);
    maps.forEach(m => m.disconnect());
  }
  function round(start) {
    release();
    const runs = batch ? data.runs.slice(start,start+3) : data.runs;
    const low = Math.max(...runs.map(r => r.domain[0]));
    const high = Math.min(...runs.map(r => r.domain[1]));
    const times = [...new Set(runs.flatMap(r => r.changes.map(e => e.received-r.zero)).filter(t => t>=low && t<=high))].sort((a,b) => a-b);
    const changes = batch ? [] : differences(runs).map(row => row[0]);
    const gaps = field => {
      if (runs.some(r => r[field] == null || r.overlap || (aligned && r.affected.length !== 1))) return '';
      const diff = Math.abs(runs[0][field]-runs[1][field]);
      return diff ? tr("{0} was {1} earlier", "{0}이 {1} 먼저", runs[0][field]<runs[1][field]?tr("Baseline", "기준"):tr("Other", "상대"), ms(diff)) : tr("No difference", "차이 없음");
    };
    const metric = aligned ? 'recovery' : 'firstArrival';
    const delta = batch ? tr("Measurements by run", "회차별 측정값") : [aligned && gaps('route') && tr("Route change · {0}", "경로 변경 · {0}", gaps('route')),gaps(metric) && tr("First arrival · {0}", "첫 도착 · {0}", gaps(metric))].filter(Boolean).join('　　 ') || tr("No comparable measurements.", "같은 기준으로 잴 수 있는 값이 없습니다.");
    const amount = new Set(runs.map(r => r.send)).size > 1;
    root.innerHTML = `<div class="conditions">${changes.length ? tr("Different settings · ", "다른 조건 · ")+changes.map(name => `<span>${name}</span>`).join(', ') : batch ? tr("Only the method differs", "같은 망에서 방식만 변경") : tr("Same starting settings", "시작 조건 동일")}${amount ? tr("　/　Send totals differ", "　/　실제 전송량 다름") : ''}</div>
      <div class="row together"><b>${tr("View together　", "함께 보기　")}<output id="relative"></output></b>
      <label><span>${tr("{0} s", "{0} 초", +seconds(low))}</span><input type="range" id="aligned" min="${low}" max="${high}" step="1" aria-label="${tr("Shared time", "공통 시각")}"><span>${tr("{0} s", "{0} 초", +seconds(high))}</span></label><button id="change">${tr("Next change ›", "다음 변화 ›")}</button></div>
      <div class="maps" style="--columns:${runs.length}">${runs.map((r,i) => `<section>
        <div class="row spread"><h2>${batch ? '' : i?tr("Other　", "상대　"):tr("Baseline　", "기준　")}${symbol(r.variant)}${labels[r.variant]}</h2><button data-open="${r.key}">${tr("Open record ›", "기록 열기 ›")}</button></div>
        <div class="mini"><div class="graph" inert></div></div><div class="paths"></div>
        <div class="row spread">${aligned ? tr("First arrival sent after the fault", "장애 후 보낸 패킷 중 첫 도착") : tr("First arrival", "첫 도착")}<b>${r.arrival?'#'+r.arrival+'　':''}${aligned ? recovery(r) : ms(r.firstArrival)}</b></div>
        </section>`).join('')}</div><div class="row spread delta"><strong>${delta}</strong><button data-copy="${runs[0].key}">${tr("Copy first run settings", "첫 기록 조건 복사")}</button></div>`;
    const sections = [...root.querySelectorAll('section')];
    maps = sections.map((section,i) => topology(section.querySelector('.graph'),runs[i].scenario));
    const slider = $('aligned');
    function move(time) {
      const id = ++token;
      slider.value = time;
      $('relative').textContent = tr("{0}{1} s", "{0}{1} 초", time>0?'+':'', seconds(time));
      $('change').disabled = !times.length;
      $('change').textContent = times.some(t => t>time) ? tr("Next change ›", "다음 변화 ›") : tr("First change", "처음 변화로");
      clearTimeout(timer);
      root.setAttribute('aria-busy',true);
      timer = setTimeout(async () => {
        try {
          const frames = await Promise.all(runs.map(r => api(`view?key=${r.key}&at=${time+r.zero}&limit=1&flow=${data.flow||''}`)));
          if (id !== token) return;
          sections.forEach((section,i) => {
            const r = runs[i], view = observe(frames[i].view);
            maps[i].draw(view,null,activeFaults(view),view.error);
            const paths = Object.entries(view.byFlow).filter(([fid]) => !data.flow || fid===data.flow).map(([fid,f]) => {
              const n = view.nodes.get(f.source);
              return `${fid} · ${n.status==='running' ? pathText(n.tables[fid]?.path || []) : states[n.status]}`;
            });
            const changed = r.changes.some(e => e.t >= 0 && e.received <= view.at);
            const route = !r.affected?.length ? tr("Unaffected", "영향 없음") : !changed && r.route != null && !r.overlap ? tr("Not changed yet", "아직 변경 전") : change(r,'route');
            section.querySelector('.paths').classList.toggle('changed',changed);
            section.querySelector('.paths').innerHTML = `<b>${paths.join('<br>')}</b>${aligned ? `<span>${tr("Route change　{0}", "경로 변경　{0}", route)}</span>` : ''}`;
            section.querySelector('[data-open]').dataset.at = view.at;
          });
          root.setAttribute('aria-busy',false);
        } catch(e) { if (id===token) $('reviewError').textContent = e.message; }
      },45);
    }
    slider.oninput = () => move(+slider.value);
    $('change').onclick = () => move(times.find(t => t>+slider.value) ?? times[0]);
    const first = times.find(t => t>0 && runs.some(r => r.changes.some(e => e.received-r.zero===t && e.path.length)));
    move(first ?? Math.min(high,Math.max(low,0)));
  }
  round(0);
  if ($('round')) $('round').onchange = e => round(+e.target.value);
  return release;
}

export function review(api, open, copy, scope) {
  const content = $('content'), listing = $('listing'), comparison = $('comparison');
  const chosen = new Set();
  let releaseMaps;
  let query, offset, lastComparison, comparisonLanguage, version = 0, resultTitle, scroll = 0;
  const error = (e) => { $('reviewError').textContent = e.message; };
  function show(page, title = '') {
    const main = document.querySelector('main');
    if (!main.hidden) scroll = window.scrollY;
    main.hidden = page !== 'workbench';
    $('review').hidden = !title;
    $('trials').hidden = !!title || page !== 'results';
    listing.hidden = page !== 'records';
    comparison.hidden = page !== 'results';
    $('confirmation').hidden = true;
    $('reviewTitle').textContent = title;
    $('reviewError').textContent = '';
    for (const id of ['workbench','records','results']) $(id).setAttribute('aria-pressed',id===page);
    window.scrollTo(0, main.hidden ? 0 : scroll);
    return ++version;
  }
  const back = () => show('workbench');
  $('workbench').onclick = $('closeReview').onclick = back;
  $('results').onclick = () => {
    if (resultTitle && comparisonLanguage !== language) return relocalizeComparison();
    if (resultTitle) show('results', resultTitle);
    else if (!$('modes').hidden && !$('modes').disabled) $('modes').click();
    else list();
  };
  async function list(page = 0) {
    const ticket = show('records', tr("Run records", "실행 기록"));
    listing.textContent = tr("Loading records…", "기록을 불러오는 중…");
    try {
      offset = page;
      const { records, storage, busy } = await api(`history?offset=${page}`);
      if (ticket !== version) return;
      listing.innerHTML = `<div class="row actions"><b id="choice"></b><button id="resetChoices">${tr("Clear selection", "선택 해제")}</button><button id="compare">${tr("Compare maps ›", "두 지도 비교 ›")}</button></div>
        <details id="manage"><summary>${tr("Manage records · {0}", "기록 관리 · {0}", size(storage.bytes))}</summary>
        <div class="row"><button id="import">${tr("Import records", "기록 가져오기")}</button><button id="removeRecords">${tr("Delete selected", "선택 삭제")}</button></div>
        <div class="row retention"><label><input type="checkbox" id="retain" ${storage.days || storage.mib ? 'checked' : ''}>${tr(" Auto cleanup", " 자동 정리")}</label>
          <label>${tr("Keep for ", "보존 기간 ")}<input type="number" id="days" min="1" placeholder="${tr("No limit", "제한 없음")}" value="${storage.days ?? ''}"><span>${tr("days", "일")}</span></label>
          <label>${tr("Storage limit ", "기록 용량 ")}<input type="number" id="mib" min="1" placeholder="${tr("No limit", "제한 없음")}" value="${storage.mib ?? ''}"><span>MiB</span></label>
          <button id="saveRetention">${tr("Save", "저장")}</button><small>${tr("Deletes the oldest finished runs when the age or estimated size limit is exceeded.", "기간이나 추정 용량을 넘으면 오래된 종료 기록부터 삭제합니다.")}</small></div></details>
        ${busy ? `<p>${tr("Only finished runs can be deleted while a run is active. Space is reclaimed when it ends.", "실행 중에는 끝난 기록만 삭제할 수 있습니다. 파일 공간은 실행이 끝나면 회수합니다.")}</p>` : ''}
        <div id="recordsList">${records.map((r, i) => (r.batch && records[i - 1]?.batch !== r.batch
          ? `<div class="group"><button data-batch="${r.batch}">${tr("View three-method results", "세 방식 결과 보기")}</button></div>` : '') + record(r)).join('') || tr("No run records yet.", "아직 실행 기록이 없습니다.")}</div>
        <div class="row pages">${page ? `<button id="prev">${tr("Previous", "이전")}</button>` : ''}${records.length === 50 ? `<button id="next">${tr("Next", "다음")}</button>` : ''}</div>`;
      if (busy) {
        for (const control of listing.querySelectorAll('#saveRetention,#import,[data-open],[data-copy],[data-batch],[data-export]')) control.disabled = true;
        for (const button of content.querySelectorAll('[data-delete]:disabled')) button.closest('.record').querySelector('input').disabled = true;
      }
      select();
    } catch (e) {
      if (ticket === version) { listing.textContent = ''; error(e); }
    }
  }
  function select() {
    for (const box of content.querySelectorAll('.record input')) {
      box.checked = chosen.has(box.value);
      box.nextElementSibling.textContent = box.checked ? [tr("Baseline", "기준"),tr("Other", "상대")][[...chosen].indexOf(box.value)] || tr("Selected", "선택") : '';

    }
    $('choice').textContent = [tr("Choose a baseline record.", "기준으로 삼을 기록을 고르세요."),tr("Choose the other record.", "비교할 상대를 고르세요."),tr("Both records selected.", "기준과 상대를 선택했습니다.")][chosen.size] || tr("{0} selected. Compare two runs at a time.", "{0}개 선택 · 비교는 두 개만 가능합니다.", chosen.size);
    $('resetChoices').disabled = !chosen.size;
    $('removeRecords').disabled = !chosen.size;
    $('compare').disabled = $('import').disabled || chosen.size !== 2;

  }
  async function compare(params, index = 0, selected, full = false) {
    const ticket = show('results', tr("Compare runs", "실행 비교"));
    resultTitle = null;
    releaseMaps?.();
    comparison.textContent = tr("Comparing records…", "기록을 비교하는 중…");
    query = params;
    lastComparison = [params, index, selected, full];
    try {
      const data = await api(`compare?${params}&anchor=${index}&flow=${selected || ''}&full=${+full}`);
      if (ticket !== version) return;
      const batch = params.startsWith('batch=');
      const ids = Object.keys(data.flowSpread);
      if (selected == null && ids.length) {
        const affected = new Set(data.runs.flatMap(r => r.affected || []));
        const choice = affected.size === 1 ? [...affected][0] : scope();
        if (ids.includes(choice) && (!affected.size || affected.has(choice))) return compare(params, index, choice, full);
      }
      resultTitle = batch ? data.axis === 'reliability' ? tr("Compare retransmission methods", "재전송 방식 비교") : tr("Compare routing methods", "경로 선택 방식 비교") : tr("Compare runs", "실행 비교");
      $('reviewTitle').textContent = resultTitle;
      const filter = ids.length ? `<label>${tr("Flow to compare ", "비교할 흐름 ")}<select id="compareFlow"><option value="">${tr("All flows", "모든 흐름")}</option>${ids.map(id => {
        const f = data.runs[0].scenario.flows?.find(x => x.id === id);
        return `<option value="${id}" ${selected===id?'selected':''}>${id} · ${f?.source || data.runs[0].scenario.source} → ${f?.destination || data.runs[0].scenario.sink}</option>`;
      }).join('')}</select></label>` : '';
      comparison.innerHTML = `<div class="row actions"><button id="list">${tr("Choose other records", "다른 기록 선택")}</button>${filter}
        ${!batch && data.faults.length ? `<label><input type="checkbox" id="full" ${full?'checked':''}>${tr("Full run", "실행 전체 시간")}</label>` : ''}${data.faults.length ?
        `<label>${tr("Reference fault ", "기준 장애 ")}<select id="anchor">${data.faults.map((f, i) => `<option value="${i}" ${i === index ? 'selected' : ''}>${i + 1}. ${fault(f)}</option>`).join('')}</select></label>${tr(" {0} = 0 s", " {0} = 0 초", data.runs.every(r=>r.installed)?tr("First application", "최초 적용"):tr("Fault applied", "장애 적용"))}` : tr("No shared fault · Run start = 0 s", "공통 장애 없음 · 실행 시작 = 0 초")}
        ${batch && data.runs.length>3 ? `<select id="round" aria-label="${tr("Run number", "회차")}">${data.runs.map((r,i) => i%3?'':`<option value="${i}">${tr("Run {0}", "{0} 회차", i/3+1)}</option>`).join('')}</select>`:''}</div>
        <div id="matched"></div><details class="allMetrics"><summary>${tr("All metrics and settings", "전체 지표와 조건 차이")}</summary>
        ${batch ? trials(data) : pair(data.runs, data.faults.length)}
        </details>
        <p class="note">${tr("Arrival rates count only time spent sending. Final totals include packets that arrive after sending stops. Results may vary between runs with the same settings.", "초당 도착 수는 전송 중인 시간만 계산합니다. 최종 도착 수에는 전송 중단 후 도착한 패킷도 포함합니다. 같은 조건에서도 실행마다 결과가 달라질 수 있습니다.")}</p>`;
      releaseMaps = comparisonMaps(api,data,batch);
      comparisonLanguage = language;
    } catch (e) {
      if (ticket === version) { comparison.innerHTML = `<button id="list">${tr("Choose records again", "기록 다시 선택")}</button>`; error(e); }
    }
  }
  $('traceFile').onchange = async (e) => {
    const files = [...e.target.files].sort((a,b) => a.name.localeCompare(b.name));
    e.target.value = '';
    if (!files.length) return;
    try {
      let keys;
      for (const file of files) {
        ({ keys } = await api('import', { trace: JSON.parse(await file.text()) }));
      }
      if (!keys.length) throw Error(tr("Select the next chunk.", "다음 조각을 선택하세요."));
      await list();
    } catch (err) { error(err); }
  };
  content.onchange = ({ target }) => {
    $('confirmation').hidden = true;
    if (['anchor','compareFlow','full'].includes(target.id)) {
      const flow = $('compareFlow')?.value || '';
      return compare(query, +($('anchor')?.value || 0), target.id === 'anchor' ? undefined : flow, $('full')?.checked);
    }
    if (!target.closest('.record')) return;
    if (target.checked) chosen.add(target.value);
    else chosen.delete(target.value);
    select();
  };
  content.onclick = async ({ target }) => {
    const d = target.dataset;
    if (target.id === 'resetChoices') { chosen.clear(); select(); return; }
    if (target.id === 'cancelDelete') { $('confirmation').hidden = true; return; }
    if (d.delete || target.id === 'removeRecords' || target.id === 'saveRetention') {
      const saving = target.id === 'saveRetention';
      const on = $('retain').checked;
      const days = on && +$('days').value || null, mib = on && +$('mib').value || null;
      const keys = d.delete ? [d.delete] : [...chosen];
      if (saving && on && !days && !mib) return error(Error(tr("Enter a duration or size limit.", "기간이나 용량을 입력하세요.")));
      const apply = async () => {
        $('confirmation').hidden = true;
        try {
          await api(saving ? 'retention' : 'delete', saving ? { days, mib } : { keys });
          chosen.clear();
          resultTitle = null;
          if (!listing.hidden && !$('review').hidden) await list();
        } catch (e) { error(e); }
      };
      if (saving && !on) return apply();
      $('confirmation').hidden = false;
      $('confirmation').firstChild.textContent = saving ? tr("Start deleting records that exceed the limits?", "기준을 넘긴 기록을 지금부터 삭제할까요?") : tr("Delete {0} records? This cannot be undone.", "기록 {0}개를 삭제할까요? 되돌릴 수 없습니다.", keys.length);
      $('acceptDelete').onclick = apply;
      $('cancelDelete').focus();
    } else if (d.open || d.copy) {
      back();
      if (d.copy) copy(d.copy);
      else open(d.open, d.at == null ? null : +d.at, +d.trace || null, target.closest('#comparison') ? $('compareFlow')?.value : '');
    } else if (d.export) {
      try {
        const part = +(d.part || 0);
        const doc = await api(`export?key=${d.export}&part=${part}`);
        const tag = doc.version === 2 ? '.' + String(part).padStart(10, '0') : '';
        download(`${d.export}${tag}.trace.json`, doc);
        if (doc.version === 2 && doc.next < doc.total) {
          target.dataset.part = doc.next;
          target.textContent = tr("Next chunk ({0}%)", "다음 조각 ({0} %)", Math.floor(doc.next * 100 / doc.total));
        } else {
          delete target.dataset.part;
          target.textContent = tr("Export", "내보내기");
        }
      } catch (e) { error(e); }
    } else if (d.batch) compare(`batch=${d.batch}`);
    else if (target.id === 'compare') compare('key=' + [...chosen].join('&key='));
    else if (target.id === 'import') $('traceFile').click();
    else if (target.id === 'list') list();
    else if (target.id === 'next') list(offset + 50);
    else if (target.id === 'prev') list(offset - 50);
  };
  async function relocalizeComparison() {
    if (!lastComparison) return;
    const round = $('round')?.value, time = $('aligned')?.value;
    const expanded = comparison.querySelector('.allMetrics')?.open;
    const y = window.scrollY;
    await compare(...lastComparison);
    if (round != null && $('round')) {
      $('round').value = round;
      $('round').onchange({ target: $('round') });
    }
    if (time != null && $('aligned')) {
      $('aligned').value = time;
      $('aligned').oninput();
    }
    if (expanded) comparison.querySelector('.allMetrics')?.setAttribute('open', '');
    window.scrollTo(0, y);
  }
  async function localize() {
    if ($('review').hidden) return;
    if (!comparison.hidden) return relocalizeComparison();
    const manage = $('manage')?.open;
    const y = window.scrollY;
    await list(offset);
    if (manage) $('manage')?.setAttribute('open', '');
    window.scrollTo(0, y);
  }
  return { list, back, localize, setup: () => show('results'), modes: (id) => compare(`batch=${id}`) };
}
