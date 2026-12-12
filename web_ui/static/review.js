import { states, seconds, pathText, targetText, faultText } from './copy.js';

const $ = (id) => document.getElementById(id);
import { modes, catalog } from './copy.js';
const ms = (value, fallback = '없음') => value == null ? fallback : `${+value.toFixed(2)} ms`;
const when = (r) => new Date(r.created * 1000).toLocaleString('ko-KR', { hour12: false });
const fault = (f) => `${targetText(f.target)} · ${faultText(f)}`;
const recovery = (r) => !r.affected?.length ? '측정 불가' : !r.opportunities ? '측정 불가 · 전송 없음' : r.overlap ? '원인 구분 불가' : ms(r.recovery, '도착 없음');
function change(r, key) {
  if (r.overlap) return '장애가 겹쳐 구분 불가';
  if (r[key] < 0) return `기준 시각보다 ${ms(-r[key])} 전`;
  return ms(r[key], key === 'detection' ? '감지되지 않음' : '변경 없음');
}
const rate = (r) => r.send ? `${(r.deliver * 100 / r.send).toFixed(1)}%` : '측정 불가';
function load(r) {
  return ['planned','dispatch','send','deliver'].map((k) =>
    `<span>${k === 'deliver' ? '전송 중 도착' : catalog.metrics[k].label}<b>${(k === 'deliver' ? r.loadDelivered : r[k]) ?? '기록 없음'}</b><small>${r.rates[k] == null ? '—' : r.rates[k] + '건/초'}</small></span>`).join('') +
    `<span>최종 도착<b>${r.deliver}</b><small>중복 제외</small></span>`;
}
function affected(r, field) {
  if (!r.affected.length) return '장애 직전 이 구간을 지나지 않음';
  function value(p) {
    if (field === 'restored') return p.restored ? change(p.restored, 'route') : '측정 불가';
    if (field === 'route') return change(p, 'route');
    return recovery(p) + (p.arrival ? ` · <button data-open="${r.key}" data-trace="${p.arrival}">#${p.arrival}</button>` : '');
  }
  if (!Object.keys(r.byFlow).length) return value(r);
  if (r.affected.length === 1) return `${r.affected[0]} · ${value(r)}`;
  return r.affected.map(id => `${id} ${value(r.byFlow[id])}`).join('<br>') + `<br><b>가장 늦은 값 · ${value(r)}</b>`;
}
function interval(r) {
  const plan = r.intervals.map(x => `${x.flow} ${x.interval ? x.interval+' ms' : '중단'}`).join(' · ') || (r.scenario.sends ? '예약' : '수동');
  return `${plan}<br>실제 간격 · 중앙값 ${ms(r.medianGap,'측정 불가')} · 최대 ${ms(r.maxGap,'측정 불가')}`;
}
function missing(r) {
  if (r.planned == null) return '기록 없음';
  if (r.planned === r.send) return '누락 없음';
  return `${r.planned-r.send}건 누락 · 시간 초과 ${r.misses.late || 0} · 출발 노드 중지 ${r.misses.source || 0} · 요청 후 전송 안 됨 ${r.dispatch-r.send}`;
}


export function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const size = (bytes) => bytes == null ? '기록 없음' : bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;

function record(r) {
  return `<div class="record"><input type="checkbox" aria-label="${when(r)} 비교 선택" value="${r.key}">
    <div><b>${r.flowCount > 1 ? '흐름 '+r.flowCount : r.source+' → '+r.sink} · ${modes[r.mode]} · ${catalog.reliability[r.reliability]}</b><small>${when(r)}</small>${r.recordingError != null ? `기록 중단 ${seconds(r.recordingError)}초` : ''}</div>
    <div>노드 ${r.nodes} · 링크 ${r.links}<small>${states[r.status]} · ${seconds(r.elapsed)}초</small></div>
    <div>도착 ${r.deliver ?? '—'} / ${r.send ?? '—'}<small>평균 지연 ${ms(r.latency, '—')}</small></div>
    <div>약 ${size(r.size)}<small>${r.elapsed ? `${size(r.size * 60000 / r.elapsed)}/분 · ` : ''}재전송 ${r.retry ?? '—'} · 버림 ${r.drop ?? '—'}</small></div>
    <div class="row"><button data-open="${r.key}">기록 열기</button><button data-copy="${r.key}">조건 복사</button>
      <button data-export="${r.key}">내보내기</button><button data-delete="${r.key}" ${['starting','running','draining'].includes(r.status) ? 'disabled' : ''}>삭제</button></div></div>`;
}

function table(rows) {
  return `<table>${rows.map(([label, ...values]) => `<tr><th>${label}</th>${values.map((v) =>
    `<td>${v}</td>`).join('')}</tr>`).join('')}</table>`;
}

function differences(runs) {
  const conditions = runs.map(({ scenario: s, mode, policy, manual, manualSends, intervals, timing }) => ({
    '경로 선택': modes[mode],
    '재전송 방식': [catalog.reliability[policy.reliability], ...Object.entries(policy.overrides).map(([id,k]) => `${id} ${catalog.reliability[k]}`)].join(', '),
    '최대 재전송': `${policy.retries}회`,
    '흐름 일정': s.flows?.map(({id,source,destination,pattern:p}) => `${id} ${source} → ${destination} · ${p.type === 'manual' ? '수동' : `${seconds(p.at)}초 ${p.interval ? p.interval+' ms마다' : (p.count || 1)+'건'}${p.until ? ' · '+seconds(p.until)+'초 중단' : ''}`}`).join(', ') || `${s.source} → ${s.sink}`,
    '노드': s.nodes.map((n) => n.id).sort().join(', '),
    '링크': s.links.map((l) => `${l.a}–${l.b} ${l.ms} ms · ${l.capacity ? l.capacity+'프레임/초' : '무제한'} · ${l.slots || 4}칸${l.control ? ' (제어 포함)' : ''}`).sort().join(', '),
    '난수 시작값': s.seed, 'ACK 대기': ms(s.timeout), '재시작': s.remember === false ? '처리한 번호 삭제' : '처리한 번호 유지',
    '종료': s.duration ? `${seconds(s.duration)}초` : '수동 중지',
    '전송': s.sends ? s.sends.map((x) => `${x.flow || 'F1'} ${seconds(x.at)}초 × ${x.count}`).join(', ') || '없음'
      : s.flows ? '흐름 일정' : s.duration ? `${s.interval} ms마다` : '수동',
    '장애 예약': s.faults.map((f) => `${fault(f)} · ${seconds(f.at)}초부터 ${seconds(f.duration)}초`).join(', ') || '없음',
    '수동 발송': !timing ? '기록 없음' : manualSends.map((x) => `${x.flow} ${seconds(x.at)}초 × ${x.count}건`).join(', ') || '없음',
    '반복 조작': intervals.map((x) => `${x.flow} ${seconds(x.at)}초 ${x.interval ? x.interval+' ms마다' : '중단'}`).join(', ') || '없음',
    '즉시 적용': manual.map((f) => `${fault(f)} · ${seconds(f.at)}초${f.end == null ? '' : '–'+seconds(f.end)+'초'}`).join(', ') || '없음',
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
    const points = r.series.map((e) => `${x(e.t)},${100 - e.ms * 100 / top}`);
    const ticks = [low, 0, high].filter((t, i) => i !== 1 || (x(t) > 12 && x(t) < 88));
    return `<div class="chart"><span>${top} ms</span><svg viewBox="0 0 100 100" preserveAspectRatio="none">
      <polyline points="${points.join(' ')}"/><path d="${points.map((p,i) => `M${p}v${(r.series[i].ms-r.series[i].low)*100/top}`).join('')}"/></svg>
      ${r.series.map(p => `<button data-open="${r.key}" data-trace="${p.id}" style="left:${x(p.t)}%;top:${100-p.ms*100/top}%" title="${seconds(p.t)}초 · ${p.n}건 · ${p.low}–${p.ms} ms · 최대 지연 #${p.id}" aria-label="최대 지연 #${p.id} 열기"></button>`).join('')}
      <i style="left:${x(0)}%"></i>${ticks.map((t) => `<small style="left:${x(t)}%">${+(t / 1000).toFixed(2)}초</small>`).join('')}</div>`;
  }
  const row = (name, fn) => [name, ...runs.map(fn)];
  const changes = differences(runs);
  const different = runs[0].send !== runs[1].send || runs[0].rates.send !== runs[1].rates.send;
  const headers = ['실행 기록', ...runs.map((r,i) => `<button data-open="${r.key}">${i+1}. ${modes[r.mode]} 열기</button><small>${when(r)}</small>`)];
  const baseline = aligned ? '기준 시각' : '실행 시작';
  return `<h3>달라진 조건</h3>${table([headers, ...changes])}${changes.length ? '' : '시작 조건이 같습니다.'}
    ${aligned ? `<h3>장애 후 걸린 시간</h3>${table([
      row('기준 시각', r => `${r.installed ? '최초 적용' : '적용 확인'} ${seconds(r.zero)}초`),
      row('이웃 연결 끊김 감지', r => change(r,'detection')),
      row('출발지 경로 변경', r => affected(r,'route')),
      row('새 패킷 첫 도착', r => affected(r,'recovery')),
      row('해제 후 경로 변경', r => affected(r,'restored'))])}` : ''}
    <h3>전송과 도착</h3>${table([row('패킷 수 (건)', r => `<div class="load">${load(r)}</div>`),
    row('전송 간격', interval), row('전송 누락', missing),
    row('최종 도착률', r => `<b>${rate(r)}</b>${different ? ' · 전송량 다름' : ''}`)])}
    <h3>도착 지연 · ${baseline}이 0초</h3>
    ${table([row('지연 (ms)', plot),
      row('출발지 경로', (r) => `<div class="changes">${r.changes.map((e) => `<button data-open="${r.key}" data-at="${e.received}">${e.t>0?'+':''}${seconds(e.t)}초　${e.flow} · ${pathText(e.path)}</button>`).join('') || '경로 없음'}</div>`),
    ])}
    <h3>실행 결과</h3>${table([row('최종 도착 / 전송', (r) => `<b>${r.deliver} / ${r.send}</b>`),
      ...Object.entries(catalog.metrics).filter(([key]) => !['planned','dispatch','skipped','send','deliver','latency','retry','redelivery','drop','overflow','routeChanges','unfinished','recovery'].includes(key))
        .map(([key, meta]) => row(meta.label, r => r[key] == null ? '기록 없음' : `${r[key]}${meta.unit}`)),
      row('평균 지연', (r) => ms(r.latency, '측정 불가')), row('재전송', r => r.retry), row('같은 패킷 다시 전달', r => r.redelivery),
      row('버림', r => r.drop), row('대기열 초과', r => r.overflow), row('경로 변경 횟수', r => r.routeChanges), row('미완료', r => r.legacy ? '기록 없음' : r.unfinished)])}`;
}

function trials({ runs, spread, faults, flowSpread, flow, axis }) {
  const labels = axis === 'reliability' ? catalog.reliability : modes;
  const first = runs[0].scenario;
  const names = Object.keys(spread);
  const rows = Object.entries(catalog.metrics).map(([key, { label, unit }]) => [`${label} (${unit})`, ...names.map((mode) => {
    const m = spread[mode][key];
    return !m ? '측정 불가' : `<b>${+m.median.toFixed(2)}</b>${m.n > 1 ? ` (${m.low}–${m.high})` : ''}${m.n < runs.length / names.length ? ` (${m.n}회)` : ''}`;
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
  const range = runs.length > names.length ? ' · 중앙값 (최소–최대)' : '';
  const summary = flowRows.length ? `<h3>흐름별 결과${range}</h3><div class="flowTable">${table([['흐름','방식','전송','최종 도착','도착률 %','전송 중 도착 건/초','지연 ms','재전송','대기열 초과','경로 변경 횟수',faults.length?'장애 후 첫 도착 ms':'첫 도착 ms'],...flowRows])}</div>` : '';
  const impact = faults.length ? `<h3>장애 후 걸린 시간</h3>${table([['방식', '출발지 경로 변경', '새 패킷 첫 도착'],
    ...runs.map(r => [labels[r.variant], affected(r, 'route'), affected(r, 'recovery')])])}` : '';
  return `${impact}${summary}<div class="trialLoads">${runs.map((r,i) => `<div><b>${Math.floor(i/names.length)+1}회 · ${labels[r.variant]}</b>
    <div class="load">${load(r)}</div><span>도착률 ${rate(r)}${different ? ' · 전송량 다름' : ''}<br>${interval(r)}<br>${missing(r)}</span></div>`).join('')}</div>
    <p>${axis === 'reliability' ? modes[runs[0].mode] : catalog.reliability[first.reliability || 'hop']} · 재전송 최대 ${first.retries ?? 3}회 · 노드 ${first.nodes.length} · 링크 ${first.links.length} · 난수 시작값 ${first.seed} · ${seconds(first.duration)}초씩 · ${first.flows ? '흐름별 일정' : first.sends ? '예약 전송' : `${first.interval} ms마다 전송`}</p>
    <h3>${flow || '전체'} 결과${range}</h3>${table([['방식', ...names.map((n) => labels[n])], ...rows])}
    <h3>회차별 기록</h3><div class="trials">${runs.map((r, i) => `<div><button data-open="${r.key}">${Math.floor(i / 3) + 1}회 · ${labels[r.variant]}</button>
      <span>도착 ${r.deliver} / ${r.send}　${ms(r.latency, '—')}</span><span>재전송 ${r.retry} · 버림 ${r.drop}</span>
      <span>첫 도착 ${faults.length ? recovery(r) : '측정 불가'}</span></div>`).join('')}</div>`;
}

export function review(api, open, copy, scope) {
  const content = $('content'), listing = $('listing'), comparison = $('comparison');
  const chosen = new Set();
  let query, offset, version = 0, resultTitle, scroll = 0;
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
    for (const button of document.querySelectorAll('nav button')) button.setAttribute('aria-pressed', button.id === page);
    window.scrollTo(0, main.hidden ? 0 : scroll);
    return ++version;
  }
  const back = () => show('workbench');
  $('workbench').onclick = $('closeReview').onclick = back;
  $('results').onclick = () => {
    if (resultTitle) show('results', resultTitle);
    else if (!$('modes').hidden && !$('modes').disabled) $('modes').click();
    else list();
  };
  async function list(page = 0) {
    const ticket = show('records', '실행 기록');
    listing.textContent = '기록을 불러오는 중…';
    try {
      offset = page;
      const { records, storage, busy } = await api(`history?offset=${page}`);
      if (ticket !== version) return;
      listing.innerHTML = `<div class="row actions"><b>기록 저장 공간 ${size(storage.bytes)}</b>
        <button id="import">기록 가져오기</button><span id="choice"></span>
        <button id="compare">선택 비교</button><button id="removeRecords">선택 삭제</button></div>
        <div class="row retention"><label><input type="checkbox" id="retain" ${storage.days || storage.mib ? 'checked' : ''}> 자동 정리</label>
          <label>보존 기간 <input type="number" id="days" min="1" placeholder="제한 없음" value="${storage.days ?? ''}"> 일</label>
          <label>기록 용량 <input type="number" id="mib" min="1" placeholder="제한 없음" value="${storage.mib ?? ''}"> MiB</label>
          <button id="saveRetention">저장</button><small>기간이나 추정 용량을 넘으면 오래된 종료 기록부터 삭제합니다.</small></div>
        ${busy ? '<p>실행 중에는 끝난 기록만 삭제할 수 있습니다. 파일 공간은 실행이 끝나면 회수합니다.</p>' : ''}
        <div id="recordsList">${records.map((r, i) => (r.batch && records[i - 1]?.batch !== r.batch
          ? `<div class="group"><button data-batch="${r.batch}">세 방식 결과 보기</button></div>` : '') + record(r)).join('') || '아직 실행 기록이 없습니다.'}</div>
        <div class="row pages">${page ? '<button id="prev">이전</button>' : ''}${records.length === 50 ? '<button id="next">다음</button>' : ''}</div>`;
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

    }
    $('choice').textContent = chosen.size ? `${chosen.size}개 선택` : '두 기록을 선택하면 비교할 수 있습니다.';
    $('removeRecords').disabled = !chosen.size;
    $('compare').disabled = $('import').disabled || chosen.size !== 2;

  }
  async function compare(params, index = 0, selected, full = false) {
    const ticket = show('results', '실행 비교');
    resultTitle = null;
    comparison.textContent = '기록을 비교하는 중…';
    query = params;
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
      resultTitle = batch ? data.axis === 'reliability' ? '재전송 방식 비교' : '경로 선택 방식 비교' : '실행 비교';
      $('reviewTitle').textContent = resultTitle;
      const filter = ids.length ? `<label>비교할 흐름 <select id="compareFlow"><option value="">모든 흐름</option>${ids.map(id => {
        const f = data.runs[0].scenario.flows?.find(x => x.id === id);
        return `<option value="${id}" ${selected===id?'selected':''}>${id} · ${f?.source || data.runs[0].scenario.source} → ${f?.destination || data.runs[0].scenario.sink}</option>`;
      }).join('')}</select></label>` : '';
      comparison.innerHTML = `<div class="row actions"><button id="list">다른 기록 선택</button>${filter}
        ${!batch && data.faults.length ? `<label><input type="checkbox" id="full" ${full?'checked':''}>실행 전체 시간</label>` : ''}${data.faults.length ?
        `<label>기준 장애 <select id="anchor">${data.faults.map((f, i) => `<option value="${i}" ${i === index ? 'selected' : ''}>${i + 1}. ${fault(f)}</option>`).join('')}</select></label>` : '공통 장애 없음'}</div>
        ${batch ? trials(data) : pair(data.runs, data.faults.length)}
        <p class="note">초당 도착 수는 전송 중인 시간만 계산합니다. 최종 도착 수에는 전송 중단 후 도착한 패킷도 포함합니다. 같은 조건에서도 실행마다 결과가 달라질 수 있습니다.</p>`;
    } catch (e) {
      if (ticket === version) { comparison.innerHTML = '<button id="list">기록 다시 선택</button>'; error(e); }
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
      if (!keys.length) throw Error('다음 조각을 선택하세요.');
      await list();
    } catch (err) { error(err); }
  };
  content.onchange = ({ target }) => {
    $('confirmation').hidden = true;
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
    if (target.id === 'cancelDelete') { $('confirmation').hidden = true; return; }
    if (d.delete || target.id === 'removeRecords' || target.id === 'saveRetention') {
      const saving = target.id === 'saveRetention';
      const on = $('retain').checked;
      const days = on && +$('days').value || null, mib = on && +$('mib').value || null;
      const keys = d.delete ? [d.delete] : [...chosen];
      if (saving && on && !days && !mib) return error(Error('기간이나 용량을 입력하세요.'));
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
      $('confirmation').firstChild.textContent = saving ? '기준을 넘긴 기록을 지금부터 삭제할까요?' : `기록 ${keys.length}개를 삭제할까요? 되돌릴 수 없습니다.`;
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
          target.textContent = `다음 조각 (${Math.floor(doc.next * 100 / doc.total)}%)`;
        } else {
          delete target.dataset.part;
          target.textContent = '내보내기';
        }
      } catch (e) { error(e); }
    } else if (d.batch) compare(`batch=${d.batch}`);
    else if (target.id === 'compare') compare('key=' + [...chosen].join('&key='));
    else if (target.id === 'import') $('traceFile').click();
    else if (target.id === 'list') list();
    else if (target.id === 'next') list(offset + 50);
    else if (target.id === 'prev') list(offset - 50);
  };
  return { list, back, setup: () => show('results'), modes: (id) => compare(`batch=${id}`) };
}
