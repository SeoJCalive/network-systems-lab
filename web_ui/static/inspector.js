import { tr } from './language.js';
import { catalog, states, kinds, packetButton, seconds, pathText, gauge } from './copy.js';

const costText = value => String(value).replace(/\d+\.\d{3,}/g, n => +Number(n).toFixed(2));

function table(headers, rows) {
  return `<table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${costText(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function routing(mode, target, route, rows) {
  if (!route) return '';
  const { path, cost } = route;
  const { label, reason, columns } = catalog.modes[mode];
  const terms = catalog.evidence;
  const evidence = rows.map(row => row.map((value, i) => {
    if (typeof value !== 'string' || (mode === 'dv' ? i < 2 : mode === 'ls' && i === 0)) return value;
    if (Object.hasOwn(terms, value)) return terms[value];
    for (const suffix of Object.keys(terms)) {
      if (suffix.startsWith(' ') && value.endsWith(suffix)) return value.slice(0, -suffix.length) + terms[suffix];
    }
    return value;
  }));
  return `<h3>${tr('to', target)}<span>${pathText(path)}${cost != null ? ` · ${costText(cost)} ms` : ''}</span></h3>
    <div>${label} · ${reason}</div>${table(columns, evidence)}`;
}

function queue(node, peer, capacity) {
  const slots = node.queues.get(peer) || [];
  return `${tr('slots', slots.length, capacity)}<div class="slots">${Array.from({ length: capacity }, (_, i) => {
    const item = slots[i];
    return `<span class="${item ? 'filled' : ''}">${!item ? '–' : !item.id ? item.frame : (item.frame === 'ACK' ? 'ACK ' : '') + packetButton(item.id, item.flow || 'F1')}</span>`;
  }).join('')}</div>`;
}

export function nodeBrief(view, id, flow) {
  const n = view.nodes.get(id), table = n.tables[flow.id];
  const next = table?.path[1];
  const primary = table?.paths?.[0];
  const former = primary?.includes(id) && primary[primary.indexOf(id)+1];
  const changed = former && next && former !== next;
  const route = n.status !== 'running' ? states[n.status] : id === flow.destination ? tr('destination')
    : next ? (changed ? `<s>${former}</s>${tr('value')}<em>${next}</em>` : tr('next_hop', next)) : table ? tr('no_route') : tr('checking_route');
  const reason = changed ? tr('primary_route_unavailable_using_the_backup_route')
    : table ? `${catalog.modes[view.summary.mode].reason} · ${pathText(table.path)}` : '';
  let queued = 0, waiting = 0, capacity = 0;
  for (const link of view.scenario.links) {
    if (link.a === id || link.b === id) capacity += link.slots || 4;
  }
  for (const q of n.queues.values()) queued += q.length;
  for (const e of n.pending.values()) if (!view.flow || view.flow === e.flow) waiting++;
  return `<div class="row spread">${tr('to_2', flow.id, flow.destination)}<strong>${route}</strong></div>${reason}
    <div class="stats"><span>${tr('queue', queued, capacity, gauge(queued,capacity,capacity))}</span>
      <span>${tr('pending_acks', waiting, gauge(waiting,6,6))}</span>
      <span>${tr('processed')}<b>${n.processed}</b>${tr('packets')}</span></div>`;
}

export function linkBrief(view, link) {
  const {a,b,slots = 4} = link;
  return [a,b].map(id => {
    const n = view.nodes.get(id), peer = id === a ? b : a;
    let waiting = 0;
    for (const e of n.pending.values()) if (e.peer === peer) waiting++;
    const count = n.queues.get(peer)?.length || 0;
    return `<div class="row stats"><b>${id} → ${peer}</b><span>${tr('queue', count, slots, gauge(count,slots,slots))}</span>
      <span>${tr('pending_acks', waiting, gauge(waiting,6,6))}</span></div>`;
  }).join('');
}
// Node identifiers are restricted by scenario.validate; other values here are worker numbers.
export function nodeDetails(frame, id, state) {
  const n = frame.nodes.get(id);
  const info = `${state}${n.pid ? ` · PID ${n.pid} · 127.0.0.1:${n.port}` : ''}`;
  if (!n.pid) return info;
  if (frame.summary.legacy && !n.table) return `${info}<p>${tr('ports_route_details_and_queues_were_not')}</p>`;
  const peers = [];
  for (const { a, b } of frame.scenario.links) {
    if (a === id || b === id) peers.push(a === id ? b : a);
  }
  const paused = n.status === 'paused';
  const last = paused ? `<b>${tr('paused_at', n.pausedAt == null ? tr('not_recorded') : seconds(n.pausedAt) + tr('s_4'))}</b>` : '';
  const columns = [tr('neighbor'), tr('tcp_local_remote_port'), tr('cost_ms')];
  if (paused) columns.push(tr('last_signal'));
  const sockets = table(columns, peers.map((p) => {
    const sock = n.sockets.get(p);
    const row = [p, sock ? tr('connected', sock.local, sock.remote) : tr('not_connected'), n.table?.costs[p] ?? tr('unreachable')];
    if (paused) row.push(n.signals?.[p] == null ? tr('not_recorded') : tr('s_5', seconds(n.signals[p])));
    return row;
  }));
  const queues = table([tr('neighbor'), tr('send_queue'), tr('overflow')], peers.map(p => {
    const l = frame.scenario.links.find(({a,b}) => a === p && b === id || b === p && a === id);
    return [p, queue(n, p, l.slots || 4), n.overflow.get(p) || 0];
  }));
  const waiting = [...n.pending.values()].filter(e => !frame.flow || frame.flow === e.flow).map(e =>
    `<span>${packetButton(e.id, e.flow)} ${e.peers.join(' / ') || tr('no_route')}${e.attempt ? tr('retry', e.attempt) : ''}</span>`);
  const routes = Object.entries(n.tables).filter(([fid]) => !frame.flow || frame.flow === fid).map(([fid,t]) =>
    routing(frame.summary.mode, `${fid} · ${frame.byFlow[fid].destination}`, t, t.rows || n.rows));
  const s = frame.scenario;
  const schemes = (s.flows || [{id:'F1'}]).filter(f => !frame.flow || frame.flow === f.id).map(f => {
    const k = f.reliability || s.reliability || 'hop';
    return `${f.id} · ${catalog.reliability[k]}${k === 'none' ? '' : tr('up_to_retries_ms', s.retries ?? 3, s.timeout)}`;
  });
  return `<div>${info}</div><div>${schemes.join('<br>')}</div>${last}${peers.length ? sockets : tr('no_neighbors')}
    ${routes.join('')}${peers.length ? queues : ''}
    <div class="ids"><b>${tr('pending_acks_2', waiting.length)}</b>${waiting.join('')}</div>
    <div class="ids"><b>${tr('packets_processed', n.processed)}</b>${n.seen.slice().reverse().map(i => packetButton(i, n.seenFlows[i])).join('')}
    ${n.processed > 40 ? tr('last_40_packets') : ''}</div>`;
}

export function linkDetails(frame, id, link, faults) {
  const { a, b, ms } = link;
  const stats = frame.links.get(id);
  const extra = faults.filter((f) => f.type === 'latency' && f.start != null).reduce((sum, f) => sum + f.value, 0);
  const rows = [a, b].map((n) => {
    const p = n === a ? b : a;
    const sock = frame.nodes.get(n).sockets.get(p);
    return [n, !sock ? tr('not_connected') : sock.local ? `${sock.local} → ${sock.remote}` : tr('ports_not_recorded')];
  });
  const directions = [a,b].map(name => {
    const peer = name === a ? b : a, node = frame.nodes.get(name);
    const slots = node.queues.get(peer) || [];
    const waiting = [...node.pending.values()].filter(e => e.peer === peer);
    return `<div><b>${name} → ${peer}</b>　${queue(node, peer, link.slots || 4)}
      ${table([tr('flow'), tr('slots_used'), tr('pending_acks_3'), tr('queue_overflow')], Object.keys(frame.byFlow).map(fid => {
        const pending = waiting.filter(e => e.flow === fid);
        return [fid, slots.filter(x => x.flow === fid || !x.flow && x.id && fid === 'F1').length,
          `<div class="ids">${pending.length} ${pending.slice(0,3).map(e => packetButton(e.id,fid)).join(' ')}</div>`,
          stats[name].overflow?.[fid] || 0];
      }))}</div>`;
  });
  return `<h3>TCP ${frame.connections.has(id) ? tr('connected_2') : tr('not_connected')}<span>${tr('delay_ms', ms + extra)}</span></h3>
    ${extra ? `<div>${tr('base_ms_ms', ms, kinds.latency, extra)}</div>` : ''}
    ${table([tr('node'), tr('local_remote_port')], rows)}
    <h3>${tr('shared_queue_all_flows')}<span>${link.capacity ? tr('frames_s', link.capacity) : tr('unlimited')}</span></h3>
    ${directions.join('')}
    <h3>${tr('transmission_history')}<span>${tr('all_flows')}</span></h3>
    <div>${tr('fault_affects', link.control ? tr('include_neighbor_control_messages') : tr('data_and_acks_only'))}</div>
    ${table([tr('direction'), tr('data'), 'ACK', tr('control_messages'), tr('dropped')], [a, b].map((n) => [
      `${n} → ${n === a ? b : a}`, stats[n].DATA, stats[n].ACK, stats[n].control, stats[n].drop,
    ]))}`;
}
