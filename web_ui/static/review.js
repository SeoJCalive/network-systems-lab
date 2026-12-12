import { states, seconds, pathText, targetText, faultText } from './copy.js';

const $ = (id) => document.getElementById(id);
const modes = { fixed: '고정 경로', dv: '거리 벡터', ls: '링크 상태' };
const ms = (value, fallback = '없음') => value == null ? fallback : `${+value.toFixed(2)} ms`;
const when = (r) => new Date(r.created * 1000).toLocaleString('ko-KR', { hour12: false });
const fault = (f) => `${targetText(f.target)} · ${faultText(f)}`;
const recovery = (r) => ms(r.recovery, !r.opportunities ? '측정 불가 · 전송 없음' : '도착 없음');
const metrics = { deliver: '고유 도착', send: '전송', latency: '평균 지연 (ms)', retry: '재전송', drop: '버림',
  overflow: '큐 초과', routeChanges: '출발지 경로 변경', recovery: '첫 도착까지 (ms)' };

export function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function record(r) {
  return `<div class="record"><input type="checkbox" aria-label="${when(r)} 비교 선택" value="${r.key}">
    <div><b>${r.source} → ${r.sink} · ${modes[r.mode]}</b><small>${when(r)}</small>${r.recordingError != null ? `기록 중단 ${seconds(r.recordingError)}초` : ''}</div>
    <div>노드 ${r.nodes} · 링크 ${r.links}<small>${states[r.status]} · ${seconds(r.elapsed)}초</small></div>
    <div>도착 ${r.deliver ?? '—'} / ${r.send ?? '—'}<small>평균 지연 ${ms(r.latency, '—')}</small></div>
    <div>재전송 ${r.retry ?? '—'}<small>버림 ${r.drop ?? '—'}</small></div>
    <div class="row"><button data-open="${r.key}">기록 열기</button><button data-copy="${r.key}">조건 복사</button>
      <button data-export="${r.key}">내보내기</button></div></div>`;
}

function table(rows) {
  return `<table>${rows.map(([label, ...values]) => `<tr><th>${label}</th>${values.map((v) =>
    `<td>${v}</td>`).join('')}</tr>`).join('')}</table>`;
}

function differences(runs) {
  const conditions = runs.map(({ scenario: s, manual }) => ({
    '전송 구간': `${s.source} → ${s.sink}`,
    '노드': s.nodes.map((n) => n.id).sort().join(', '),
    '링크': s.links.map((l) => `${l.a}–${l.b} ${l.ms} ms${l.control ? ' (제어 포함)' : ''}`).sort().join(', '),
    '시드': s.seed, 'ACK 대기': ms(s.timeout), '재시작': s.remember === false ? '기억 초기화' : '처리 ID 유지',
    '종료': s.duration ? `${seconds(s.duration)}초` : '수동 중지',
    '전송': s.sends ? s.sends.map((x) => `${seconds(x.at)}초 × ${x.count}`).join(', ') || '없음'
      : s.duration ? `${s.interval} ms마다` : '수동',
    '장애 예약': s.faults.map((f) => `${fault(f)} · ${seconds(f.at)}초부터 ${seconds(f.duration)}초`).join(', ') || '없음',
    '즉시 적용': manual.map((f) => `${fault(f)} · ${seconds(f.at)}초`).join(', ') || '없음',
  }));
  return Object.keys(conditions[0]).filter((k) => conditions[0][k] !== conditions[1][k]).map((k) =>
    [k, ...conditions.map((c) => String(c[k]).length > 100 ? `<details><summary>${c[k].slice(0, 66)}…</summary>${c[k]}</details>` : c[k])]);
}

function pair(runs, aligned) {
  const low = Math.min(...runs.map((r) => -r.zero));
  const high = Math.max(1, ...runs.map((r) => r.elapsed - r.zero));
  let top = 100;
  for (const r of runs) for (const p of r.series) top = Math.max(top, p.ms);
  const x = (t) => (t - low) * 100 / (high - low);
  function plot(r) {
    const points = r.series.map((e) => `${x(e.t)},${100 - e.ms * 100 / top}`);
    const ticks = [low, 0, high].filter((t, i) => i !== 1 || (x(t) > 12 && x(t) < 88));
    return `<div class="chart"><span>${top} ms</span><svg viewBox="0 0 100 100" preserveAspectRatio="none">
      <polyline points="${points.join(' ')}"/><path d="${points.map((p) => `M${p}h0`).join('')}"/></svg>
      <i style="left:${x(0)}%"></i>${ticks.map((t) => `<small style="left:${x(t)}%">${+(t / 1000).toFixed(2)}초</small>`).join('')}</div>`;
  }
  const row = (name, fn) => [name, ...runs.map(fn)];
  const changes = differences(runs);
  return `<h3>달라진 조건</h3>${table([row('기록', (r) => `<button data-open="${r.key}">${r.scenario.source} → ${r.scenario.sink} · ${modes[r.mode]} 열기</button>`),
    ...changes])}${changes.length ? '' : runs[0].mode === runs[1].mode ? '시작 조건이 같습니다.' : '라우팅만 다릅니다.'}
    <h3>도착 지연 · ${aligned ? '장애 적용 확인이 0초' : '공통 장애 없음 · 실행 시작이 0초'}</h3>
    ${table([row('지연 (ms)', plot), ...(aligned ? [row('적용 시각', (r) => `${seconds(r.zero)}초`),
      row('이웃 단절 감지', (r) => ms(r.detection)), row('출발지 경로 변경', (r) => ms(r.route)),
      row('장애 후 전송 → 첫 도착', (r) => recovery(r) + (r.arrival ? ` · #${r.arrival}` : ''))] : []),
      row('출발지 경로', (r) => `<div class="changes">${r.changes.map((e) => `<button data-open="${r.key}" data-at="${r.zero + e.t}">${seconds(e.t)}초　${pathText(e.path)}</button>`).join('') || '경로 없음'}</div>`),
    ])}
    <h3>전체 결과</h3>${table([row('고유 도착 / 전송', (r) => `<b>${r.deliver} / ${r.send}</b>`),
      row('평균 지연', (r) => ms(r.latency, '측정 불가')), row('재전송 · 재전달', (r) => `${r.retry} · ${r.redelivery}`),
      row('버림 · 큐 초과', (r) => `${r.drop} · ${r.overflow}`), row('경로 변경 · 미완료', (r) => `${r.routeChanges} · ${r.legacy ? '기록 없음' : r.unfinished}`)])}`;
}

function trials({ runs, spread, faults }) {
  const first = runs[0].scenario;
  const names = Object.keys(spread);
  const rows = Object.entries(metrics).map(([key, label]) => [label, ...names.map((mode) => {
    const m = spread[mode][key];
    return !m ? '측정 불가' : `<b>${+m.median.toFixed(2)}</b>　${m.low}–${m.high}${m.n < runs.length / names.length ? ` (${m.n}회)` : ''}`;
  })]);
  return `<p>${first.source} → ${first.sink} · 노드 ${first.nodes.length} · 링크 ${first.links.length} · 시드 ${first.seed} · ${seconds(first.duration)}초씩 · ${first.sends ? '예약 전송' : `${first.interval} ms마다 전송`}</p>
    <h3>전체 결과 · 중앙값과 범위</h3>${table([['방식', ...names.map((n) => modes[n])], ...rows])}
    <h3>회차별 기록</h3><div class="trials">${runs.map((r, i) => `<div><button data-open="${r.key}">${Math.floor(i / 3) + 1}회 · ${modes[r.mode]}</button>
      <span>도착 ${r.deliver} / ${r.send}　${ms(r.latency, '—')}</span><span>재전송 ${r.retry} · 버림 ${r.drop}</span>
      <span>첫 도착 ${faults.length ? recovery(r) : '측정 불가'}</span></div>`).join('')}</div>`;
}

export function review(api, open, copy) {
  const dialog = $('review'), content = $('content');
  const chosen = new Set();
  let query, offset;
  const error = (e) => { $('reviewError').textContent = e.message; };
  function show(title) {
    $('reviewTitle').textContent = title;
    $('reviewError').textContent = '';
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  async function list(page = 0) {
    show('실행 기록');
    try {
      offset = page;
      const { records } = await api(`history?offset=${page}`);
      content.innerHTML = `<div class="row actions"><button id="import">기록 가져오기</button>
        <span id="choice"></span><button id="compare">선택 비교</button></div>
        <div id="recordsList">${records.map((r, i) => (r.batch && records[i - 1]?.batch !== r.batch
          ? `<div class="group"><button data-batch="${r.batch}">세 방식 결과 보기</button></div>` : '') + record(r)).join('') || '아직 실행 기록이 없습니다.'}</div>
        <div class="row pages">${page ? '<button id="prev">이전</button>' : ''}${records.length === 50 ? '<button id="next">다음</button>' : ''}</div>`;
      select();
    } catch (e) { error(e); }
  }
  function select() {
    for (const box of content.querySelectorAll('input')) {
      box.checked = chosen.has(box.value);
      box.disabled = !box.checked && chosen.size === 2;
    }
    $('choice').textContent = chosen.size === 2 ? '선택을 바꾸려면 체크를 해제하세요.' : '기록 두 개를 선택하세요.';
    $('compare').disabled = chosen.size !== 2;
    $('compare').textContent = `선택 비교 (${chosen.size}/2)`;
  }
  async function compare(params, index = 0) {
    query = params;
    try {
      const data = await api(`compare?${params}&anchor=${index}`);
      const batch = params.startsWith('batch=');
      show(batch ? '세 방식 비교' : '실행 비교');
      content.innerHTML = `<div class="row actions"><button id="list">실행 기록</button>${data.faults.length ?
        `<label>기준 장애　<select id="anchor">${data.faults.map((f, i) => `<option value="${i}" ${i === index ? 'selected' : ''}>${i + 1}. ${fault(f)}</option>`).join('')}</select></label>` : '공통 장애 없음'}</div>
        ${batch ? trials(data) : pair(data.runs, data.faults.length)}
        <p class="note">첫 도착은 장애 적용 확인 뒤 보낸 패킷이 처음 도착하기까지의 시간입니다. 같은 조건에서도 OS와 TCP 타이밍에 따라 결과가 달라집니다.</p>`;
    } catch (e) { show('실행 기록'); error(e); }
  }
  $('closeReview').onclick = () => dialog.close();
  $('traceFile').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      await api('import', { trace: JSON.parse(await file.text()) });
      await list();
    } catch (err) { error(err); }
  };
  content.onchange = ({ target }) => {
    if (target.id === 'anchor') return compare(query, +target.value);
    if (target.checked) chosen.add(target.value);
    else chosen.delete(target.value);
    select();
  };
  content.onclick = async ({ target }) => {
    const d = target.dataset;
    if (d.open || d.copy) {
      dialog.close();
      if (d.copy) copy(d.copy);
      else open(d.open, d.at == null ? null : +d.at);
    } else if (d.export) {
      try { download(`${d.export}.trace.json`, await api(`export?key=${d.export}`)); } catch (e) { error(e); }
    } else if (d.batch) compare(`batch=${d.batch}`);
    else if (target.id === 'compare') compare('key=' + [...chosen].join('&key='));
    else if (target.id === 'import') $('traceFile').click();
    else if (target.id === 'list') list();
    else if (target.id === 'next') list(offset + 50);
    else if (target.id === 'prev') list(offset - 50);
  };
  return { list, modes: (id) => compare(`batch=${id}`) };
}
