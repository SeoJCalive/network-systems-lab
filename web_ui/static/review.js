import { language, locale, tr } from './language.js';
import { states, seconds, pathText, targetText, faultText } from './copy.js';

const $ = (id) => document.getElementById(id);
import { modes, catalog, symbol } from './copy.js';
import { topology } from './map.js';
import { observe, activeFaults } from './trace.js';
const ms = (value, fallback = tr('none')) => value == null ? fallback : `${+value.toFixed(2)} ms`;
const when = (r) => new Date(r.created * 1000).toLocaleString(locale(), { hour12: false });
const fault = (f) => `${targetText(f.target)} · ${faultText(f)}`;
const recovery = (r) => !r.affected?.length ? tr('not_measurable') : !r.opportunities ? tr('not_measurable_no_sends') : r.overlap ? tr('cause_unclear') : ms(r.recovery, tr('no_arrivals'));
function change(r, key) {
  if (r.overlap) return tr('faults_overlap');
  if (r[key] < 0) return tr('before_reference_time', ms(-r[key]));
  return ms(r[key], key === 'detection' ? tr('not_detected') : tr('no_change'));
}
const rate = (r) => r.send ? `${(r.deliver * 100 / r.send).toFixed(1)} %` : tr('not_measurable');
function load(r) {
  return ['planned','dispatch','send','deliver'].map((k) =>
    `<span>${k === 'deliver' ? tr('arrived_during_send') : catalog.metrics[k].label}<b>${(k === 'deliver' ? r.loadDelivered : r[k]) ?? tr('not_recorded')}</b><small>${r.rates[k] == null ? '—' : r.rates[k] + tr('packets_s')}</small></span>`).join('') +
    `<span>${tr('final_arrivals')}<b>${r.deliver}</b><small>${tr('unique')}</small></span>`;
}
function affected(r, field) {
  if (!r.affected.length) return tr('did_not_use_this_segment_before_the');
  function value(p) {
    if (field === 'restored') return p.restored ? change(p.restored, 'route') : tr('not_measurable');
    if (field === 'route') return change(p, 'route');
    return recovery(p) + (p.arrival ? ` · <button data-open="${r.key}" data-trace="${p.arrival}">#${p.arrival}</button>` : '');
  }
  if (!Object.keys(r.byFlow).length) return value(r);
  if (r.affected.length === 1) return `${r.affected[0]} · ${value(r)}`;
  return r.affected.map(id => `${id} ${value(r.byFlow[id])}`).join('<br>') + `<br><b>${tr('slowest', value(r))}</b>`;
}
function interval(r) {
  const plan = r.intervals.map(x => `${x.flow} ${x.interval ? x.interval+' ms' : tr('stopped_2')}`).join(' · ') || (r.scenario.sends ? tr('scheduled') : tr('manual'));
  return `${plan}<br>${tr('actual_interval_median_max', ms(r.medianGap,tr('not_measurable')), ms(r.maxGap,tr('not_measurable')))}`;
}
function missing(r) {
  if (r.planned == null) return tr('not_recorded');
  if (r.planned === r.send) return tr('none_missed');
  return tr('missed_late_source_stopped_requested_but_not', r.planned-r.send, r.misses.late || 0, r.misses.source || 0, r.dispatch-r.send);
}


export function download(name, data) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const size = (bytes) => bytes == null ? tr('not_recorded') : bytes < 1048576 ? `${Math.ceil(bytes / 1024)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`;

function record(r) {
  return `<div class="record"><label><input type="checkbox" aria-label="${tr('select_for_comparison', when(r))}" value="${r.key}"><b></b></label>
    <div><b>${r.flowCount > 1 ? tr('flow_2')+r.flowCount : r.source+' → '+r.sink} · <span>${symbol(r.mode)}${modes[r.mode]}</span> · <span>${symbol(r.reliability)}${catalog.reliability[r.reliability]}</span></b><small>${when(r)}</small>${r.recordingError != null ? tr('recording_stopped_at_s', seconds(r.recordingError)) : ''}</div>
    <div>${tr('nodes_links', r.nodes, r.links)}<small>${tr('s_7', states[r.status], seconds(r.elapsed))}</small></div>
    <div>${tr('arrived', r.deliver ?? '—', r.send ?? '—')}<small>${tr('mean_latency', ms(r.latency, '—'))}</small></div>
    <div class="row"><button data-open="${r.key}">${tr('open_map')}</button><details><summary>${tr('more')}</summary>
      <div class="row"><button data-copy="${r.key}">${tr('copy_settings')}</button><button data-export="${r.key}">${tr('export')}</button>
      <button data-delete="${r.key}" ${['starting','running','draining'].includes(r.status) ? 'disabled' : ''}>${tr('delete')}</button>
      <small>${tr('about_retries_drops', size(r.size), r.elapsed ? tr('min', size(r.size * 60000 / r.elapsed)) : '', r.retry ?? '—', r.drop ?? '—')}</small></div></details></div></div>`;
}

function table(rows) {
  return `<table>${rows.map(([label, ...values]) => `<tr><th>${label}</th>${values.map((v) =>
    `<td>${v}</td>`).join('')}</tr>`).join('')}</table>`;
}

function differences(runs) {
  const conditions = runs.map(({ scenario: s, mode, policy, manual, manualSends, intervals, timing }) => ({
    [tr('routing')]: modes[mode],
    [tr('retransmission')]: [catalog.reliability[policy.reliability], ...Object.entries(policy.overrides).map(([id,k]) => `${id} ${catalog.reliability[k]}`)].join(', '),
    [tr('max_retries')]: tr('times', policy.retries),
    [tr('flow_schedule')]: s.flows?.map(({id,source,destination,pattern:p}) => `${id} ${source} → ${destination} · ${p.type === 'manual' ? tr('manual') : tr('s_8', seconds(p.at), p.interval ? p.interval+tr('ms_intervals') : (p.count || 1)+tr('packets_2'), p.until ? ' · '+seconds(p.until)+tr('s_to_stop') : '')}`).join(', ') || `${s.source} → ${s.sink}`,
    [tr('node')]: s.nodes.map((n) => n.id).sort().join(', '),
    [tr('link')]: s.links.map((l) => tr('ms_slots', l.a, l.b, l.ms, l.capacity ? l.capacity+tr('frames_s_2') : tr('unlimited'), l.slots || 4, l.control ? tr('includes_control') : '')).sort().join(', '),
    [tr('random_seed')]: s.seed, [tr('pending_acks_3')]: ms(s.timeout), [tr('restart')]: s.remember === false ? tr('clear_processed_ids') : tr('keep_processed_ids'),
    [tr('end')]: s.duration ? tr('s_5', seconds(s.duration)) : tr('stop_manually'),
    [tr('sends')]: s.sends ? s.sends.map((x) => tr('s_9', x.flow || 'F1', seconds(x.at), x.count)).join(', ') || tr('none')
      : s.flows ? tr('flow_schedule') : s.duration ? tr('every_ms_2', s.interval) : tr('manual'),
    [tr('schedule_fault_2')]: s.faults.map((f) => tr('s_for_s', fault(f), seconds(f.at), seconds(f.duration))).join(', ') || tr('none'),
    [tr('manual_sends')]: !timing ? tr('not_recorded') : manualSends.map((x) => tr('s_packets_3', x.flow, seconds(x.at), x.count)).join(', ') || tr('none'),
    [tr('repeat_actions')]: intervals.map((x) => tr('s_10', x.flow, seconds(x.at), x.interval ? x.interval+tr('ms_intervals') : tr('stopped_2'))).join(', ') || tr('none'),
    [tr('manual_faults')]: manual.map((f) => tr('s_11', fault(f), seconds(f.at), f.end == null ? '' : '–'+seconds(f.end)+tr('s_4'))).join(', ') || tr('none'),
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
    if (!r.series.length) return tr('no_arrival_recorded');
    if (r.series.length === 1) {
      const [p] = r.series;
      return `<button class="sample" data-open="${r.key}" data-trace="${p.id}" title="${tr('packets_highest_latency', p.n, p.id)}">${p.low === p.ms ? '' : p.low+'–'}${p.ms} ms</button><small>${tr('s_12', seconds(p.t), p.id)}</small>`;
    }
    const points = r.series.map((e) => `${x(e.t)},${100 - e.ms * 100 / top}`);
    const ticks = [low, 0, high].filter((t, i) => i !== 1 || (x(t) > 12 && x(t) < 88));
    return `<div class="chart"><span>${top} ms</span><svg viewBox="0 0 100 100" preserveAspectRatio="none">
      <polyline points="${points.join(' ')}"/><path d="${points.map((p,i) => `M${p}v${(r.series[i].ms-r.series[i].low)*100/top}`).join('')}"/></svg>
      ${r.series.map(p => `<button data-open="${r.key}" data-trace="${p.id}" style="left:${x(p.t)}%;top:${100-p.ms*100/top}%" title="${tr('s_packets_ms_highest_latency', seconds(p.t), p.n, p.low, p.ms, p.id)}" aria-label="${tr('open_slowest_packet', p.id)}"></button>`).join('')}
      <i style="left:${x(0)}%"></i>${ticks.map((t) => `<small style="left:${x(t)}%">${tr('s_5', +(t / 1000).toFixed(2))}</small>`).join('')}</div>`;
  }
  const row = (name, fn) => [name, ...runs.map(fn)];
  const metric = (name,key,format = String) => row(name,r => format(r[key]));
  const changes = differences(runs);
  const different = runs[0].send !== runs[1].send || runs[0].rates.send !== runs[1].rates.send;
  const headers = [tr('run_records'), ...runs.map((r,i) => `<button data-open="${r.key}">${tr('open_2', i+1, modes[r.mode])}</button><small>${when(r)}</small>`)];
  const baseline = aligned ? tr('reference_time') : tr('run_start');
  return `<h3>${tr('different_settings')}</h3>${table([headers, ...changes])}${changes.length ? '' : tr('starting_settings_match')}
    ${aligned ? `<h3>${tr('time_after_fault')}</h3>${table([
      row(tr('reference_time'), r => tr('s_13', r.installed ? tr('first_application') : tr('application_confirmed'), seconds(r.zero))),
      row(tr('neighbor_disconnect_detected'), r => change(r,'detection')),
      row(tr('source_route_change'), r => affected(r,'route')),
      row(tr('first_new_packet_to_arrive'), r => affected(r,'recovery')),
      row(tr('route_change_after_clearing'), r => affected(r,'restored'))])}` : ''}
    <h3>${tr('sends_and_arrivals')}</h3>${table([row(tr('packet_counts'), r => `<div class="load">${load(r)}</div>`),
    row(tr('send_interval'), interval), row(tr('missed_sends'), missing),
    row(tr('final_delivery_rate'), r => `<b>${rate(r)}</b>${different ? tr('send_totals_differ') : ''}`)])}
    <h3>${tr('arrival_latency_at_0_s', baseline)}</h3>
    ${table([row(tr('latency_ms'), plot),
      row(tr('source_route'), (r) => `<div class="changes">${r.changes.map((e) => `<button data-open="${r.key}" data-at="${e.received}">${tr('s_14', e.t>0?'+':'', seconds(e.t), e.flow, pathText(e.path))}</button>`).join('') || tr('no_route')}</div>`),
    ])}
    <h3>${tr('run_results')}</h3>${table([row(tr('final_arrivals_sends'), (r) => `<b>${r.deliver} / ${r.send}</b>`),
      ...Object.entries(catalog.metrics).filter(([key]) => !['planned','dispatch','skipped','send','deliver','latency','retry','redelivery','drop','overflow','routeChanges','unfinished','recovery'].includes(key))
        .map(([key, meta]) => row(meta.label, r => r[key] == null ? tr('not_recorded') : `${r[key]} ${meta.unit}`)),
      metric(tr('mean_latency_2'), 'latency', value => ms(value, tr('not_measurable'))), metric(tr('retries'),'retry'), row(tr('packet_redelivered'), r => r.redelivery),
      metric(tr('dropped'),'drop'), metric(tr('queue_overflow'),'overflow'), metric(tr('route_changes'),'routeChanges'), row(tr('unfinished'), r => r.legacy ? tr('not_recorded') : r.unfinished)])}`;
}

function trials({ runs, spread, faults, flowSpread, flow, axis }) {
  const labels = axis === 'reliability' ? catalog.reliability : modes;
  const first = runs[0].scenario;
  const names = Object.keys(spread);
  const rows = Object.entries(catalog.metrics).map(([key, { label, unit }]) => [`${label} (${unit})`, ...names.map((mode) => {
    const m = spread[mode][key];
    return !m ? tr('not_measurable') : `<b>${+m.median.toFixed(2)}</b>${m.n > 1 ? ` (${m.low}–${m.high})` : ''}${m.n < runs.length / names.length ? tr('runs', m.n) : ''}`;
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
  const range = runs.length > names.length ? tr('median_min_max') : '';
  const summary = flowRows.length ? `<h3>${tr('results_by_flow', range)}</h3><div class="flowTable">${table([[tr('flow'),tr('method'),tr('transmission'),tr('final_arrivals'),tr('delivery_rate'),tr('arrivals_s_while_sending'),tr('latency_ms_2'),tr('retries'),tr('queue_overflow'),tr('route_changes'),faults.length?tr('first_arrival_after_fault_ms'):tr('first_arrival_ms')],...flowRows])}</div>` : '';
  const impact = faults.length ? `<h3>${tr('time_after_fault')}</h3>${table([[tr('method'), tr('source_route_change'), tr('first_new_packet_to_arrive')],
    ...runs.map(r => [labels[r.variant], affected(r, 'route'), affected(r, 'recovery')])])}` : '';
  return `${impact}${summary}<div class="trialLoads">${runs.map((r,i) => `<div><b>${tr('run_2', Math.floor(i/names.length)+1, labels[r.variant])}</b>
    <div class="load">${load(r)}</div><span>${tr('delivery_rate_2', rate(r), different ? tr('send_totals_differ') : '')}<br>${interval(r)}<br>${missing(r)}</span></div>`).join('')}</div>
    <p>${tr('up_to_retries_nodes_links_seed_s', axis === 'reliability' ? modes[runs[0].mode] : catalog.reliability[first.reliability || 'hop'], first.retries ?? 3, first.nodes.length, first.links.length, first.seed, seconds(first.duration), first.flows ? tr('per_flow_schedule') : first.sends ? tr('scheduled_sends_2') : tr('send_every_ms', first.interval))}</p>
    <h3>${tr('results', flow || tr('all'), range)}</h3>${table([[tr('method'), ...names.map((n) => labels[n])], ...rows])}
    <h3>${tr('individual_runs')}</h3><div class="trials">${runs.map((r, i) => `<div><button data-open="${r.key}">${tr('run_2', Math.floor(i / 3) + 1, labels[r.variant])}</button>
      <span>${tr('arrived_2', r.deliver, r.send, ms(r.latency, '—'))}</span><span>${tr('retries_drops', r.retry, r.drop)}</span>
      <span>${tr('first_arrival', faults.length ? recovery(r) : tr('not_measurable'))}</span></div>`).join('')}</div>`;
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
      return diff ? tr('was_earlier', runs[0][field]<runs[1][field]?tr('baseline'):tr('other'), ms(diff)) : tr('no_difference');
    };
    const metric = aligned ? 'recovery' : 'firstArrival';
    const delta = batch ? tr('measurements_by_run') : [aligned && gaps('route') && tr('route_change', gaps('route')),gaps(metric) && tr('first_arrival_2', gaps(metric))].filter(Boolean).join('　　 ') || tr('no_comparable_measurements');
    const amount = new Set(runs.map(r => r.send)).size > 1;
    root.innerHTML = `<div class="conditions">${changes.length ? tr('different_settings_2')+changes.map(name => `<span>${name}</span>`).join(', ') : batch ? tr('only_the_method_differs') : tr('same_starting_settings')}${amount ? tr('send_totals_differ_2') : ''}</div>
      <div class="row together"><b>${tr('view_together')}<output id="relative"></output></b>
      <label><span>${tr('s_5', +seconds(low))}</span><input type="range" id="aligned" min="${low}" max="${high}" step="1" aria-label="${tr('shared_time')}"><span>${tr('s_5', +seconds(high))}</span></label><button id="change">${tr('next_change')}</button></div>
      <div class="maps" style="--columns:${runs.length}">${runs.map((r,i) => `<section>
        <div class="row spread"><h2>${batch ? '' : i?tr('other_2'):tr('baseline_2')}${symbol(r.variant)}${labels[r.variant]}</h2><button data-open="${r.key}">${tr('open_record')}</button></div>
        <div class="mini"><div class="graph" inert></div></div><div class="paths"></div>
        <div class="row spread">${aligned ? tr('first_arrival_sent_after_the_fault') : tr('first_arrival_3')}<b>${r.arrival?'#'+r.arrival+'　':''}${aligned ? recovery(r) : ms(r.firstArrival)}</b></div>
        </section>`).join('')}</div><div class="row spread delta"><strong>${delta}</strong><button data-copy="${runs[0].key}">${tr('copy_first_run_settings')}</button></div>`;
    const sections = [...root.querySelectorAll('section')];
    maps = sections.map((section,i) => topology(section.querySelector('.graph'),runs[i].scenario));
    const slider = $('aligned');
    function move(time) {
      const id = ++token;
      slider.value = time;
      $('relative').textContent = tr('s_15', time>0?'+':'', seconds(time));
      $('change').disabled = !times.length;
      $('change').textContent = times.some(t => t>time) ? tr('next_change') : tr('first_change');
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
            const route = !r.affected?.length ? tr('unaffected') : !changed && r.route != null && !r.overlap ? tr('not_changed_yet') : change(r,'route');
            section.querySelector('.paths').classList.toggle('changed',changed);
            section.querySelector('.paths').innerHTML = `<b>${paths.join('<br>')}</b>${aligned ? `<span>${tr('route_change_2', route)}</span>` : ''}`;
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
    const ticket = show('records', tr('run_records'));
    listing.textContent = tr('loading_records');
    try {
      offset = page;
      const { records, storage, busy } = await api(`history?offset=${page}`);
      if (ticket !== version) return;
      listing.innerHTML = `<div class="row actions"><b id="choice"></b><button id="resetChoices">${tr('clear_selection')}</button><button id="compare">${tr('compare_maps')}</button></div>
        <details id="manage"><summary>${tr('manage_records', size(storage.bytes))}</summary>
        <div class="row"><button id="import">${tr('import_records')}</button><button id="removeRecords">${tr('delete_selected')}</button></div>
        <div class="row retention"><label><input type="checkbox" id="retain" ${storage.days || storage.mib ? 'checked' : ''}>${tr('auto_cleanup')}</label>
          <label>${tr('keep_for')}<input type="number" id="days" min="1" placeholder="${tr('no_limit')}" value="${storage.days ?? ''}"><span>${tr('days')}</span></label>
          <label>${tr('storage_limit')}<input type="number" id="mib" min="1" placeholder="${tr('no_limit')}" value="${storage.mib ?? ''}"><span>MiB</span></label>
          <button id="saveRetention">${tr('save')}</button><small>${tr('deletes_the_oldest_finished_runs_when_the')}</small></div></details>
        ${busy ? `<p>${tr('only_finished_runs_can_be_deleted_while')}</p>` : ''}
        <div id="recordsList">${records.map((r, i) => (r.batch && records[i - 1]?.batch !== r.batch
          ? `<div class="group"><button data-batch="${r.batch}">${tr('view_three_method_results')}</button></div>` : '') + record(r)).join('') || tr('no_run_records_yet')}</div>
        <div class="row pages">${page ? `<button id="prev">${tr('previous')}</button>` : ''}${records.length === 50 ? `<button id="next">${tr('next')}</button>` : ''}</div>`;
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
      box.nextElementSibling.textContent = box.checked ? [tr('baseline'),tr('other')][[...chosen].indexOf(box.value)] || tr('selected') : '';

    }
    $('choice').textContent = [tr('choose_a_baseline_record'),tr('choose_the_other_record'),tr('both_records_selected')][chosen.size] || tr('selected_compare_two_runs_at_a_time', chosen.size);
    $('resetChoices').disabled = !chosen.size;
    $('removeRecords').disabled = !chosen.size;
    $('compare').disabled = $('import').disabled || chosen.size !== 2;

  }
  async function compare(params, index = 0, selected, full = false) {
    const ticket = show('results', tr('compare_runs'));
    resultTitle = null;
    releaseMaps?.();
    comparison.textContent = tr('comparing_records');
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
      resultTitle = batch ? data.axis === 'reliability' ? tr('compare_retransmission_methods') : tr('compare_routing_methods') : tr('compare_runs');
      $('reviewTitle').textContent = resultTitle;
      const filter = ids.length ? `<label>${tr('flow_to_compare')}<select id="compareFlow"><option value="">${tr('all_flows')}</option>${ids.map(id => {
        const f = data.runs[0].scenario.flows?.find(x => x.id === id);
        return `<option value="${id}" ${selected===id?'selected':''}>${id} · ${f?.source || data.runs[0].scenario.source} → ${f?.destination || data.runs[0].scenario.sink}</option>`;
      }).join('')}</select></label>` : '';
      comparison.innerHTML = `<div class="row actions"><button id="list">${tr('choose_other_records')}</button>${filter}
        ${!batch && data.faults.length ? `<label><input type="checkbox" id="full" ${full?'checked':''}>${tr('full_run')}</label>` : ''}${data.faults.length ?
        `<label>${tr('reference_fault')}<select id="anchor">${data.faults.map((f, i) => `<option value="${i}" ${i === index ? 'selected' : ''}>${i + 1}. ${fault(f)}</option>`).join('')}</select></label>${tr('0_s', data.runs.every(r=>r.installed)?tr('first_application'):tr('fault_applied'))}` : tr('no_shared_fault_run_start_0_s')}
        ${batch && data.runs.length>3 ? `<select id="round" aria-label="${tr('run_number')}">${data.runs.map((r,i) => i%3?'':`<option value="${i}">${tr('run_3', i/3+1)}</option>`).join('')}</select>`:''}</div>
        <div id="matched"></div><details class="allMetrics"><summary>${tr('all_metrics_and_settings')}</summary>
        ${batch ? trials(data) : pair(data.runs, data.faults.length)}
        </details>
        <p class="note">${tr('arrival_rates_count_only_time_spent_sending')}</p>`;
      releaseMaps = comparisonMaps(api,data,batch);
      comparisonLanguage = language;
    } catch (e) {
      if (ticket === version) { comparison.innerHTML = `<button id="list">${tr('choose_records_again')}</button>`; error(e); }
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
      if (!keys.length) throw Error(tr('select_the_next_chunk'));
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
      if (saving && on && !days && !mib) return error(Error(tr('enter_a_duration_or_size_limit')));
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
      $('confirmation').firstChild.textContent = saving ? tr('start_deleting_records_that_exceed_the_limits') : tr('delete_records_this_cannot_be_undone', keys.length);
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
          target.textContent = tr('next_chunk', Math.floor(doc.next * 100 / doc.total));
        } else {
          delete target.dataset.part;
          target.textContent = tr('export');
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
