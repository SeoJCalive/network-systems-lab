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
    return value.replace(/ (?:selected|선택)$/, suffix => terms[suffix] ?? suffix);
  }));
  return `<h3>${tr('To {0}', '도착 {0}', target)}<span>${pathText(path)}${cost != null ? ` · ${costText(cost)} ms` : ''}</span></h3>
    <div>${label} · ${reason}</div>${table(columns, evidence)}`;
}

function queue(node, peer, capacity) {
  const slots = node.queues.get(peer) || [];
  return `${tr("{0} / {1} slots", "{0} / {1} 칸", slots.length, capacity)}<div class="slots">${Array.from({ length: capacity }, (_, i) => {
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
  const route = n.status !== 'running' ? states[n.status] : id === flow.destination ? tr("Destination", "도착지")
    : next ? (changed ? `<s>${former}</s>${tr(" → ", " 대신 ")}<em>${next}</em>` : tr("Next hop {0}", "다음 홉 {0}", next)) : table ? tr("No route", "경로 없음") : tr("Checking route", "경로 확인 중");
  const reason = changed ? tr("Primary route unavailable. Using the backup route.", "주 경로를 쓸 수 없어 예비 경로를 선택했습니다.")
    : table ? `${catalog.modes[view.summary.mode].reason} · ${pathText(table.path)}` : '';
  let queued = 0, waiting = 0, capacity = 0;
  for (const link of view.scenario.links) {
    if (link.a === id || link.b === id) capacity += link.slots || 4;
  }
  for (const q of n.queues.values()) queued += q.length;
  for (const e of n.pending.values()) if (!view.flow || view.flow === e.flow) waiting++;
  return `<div class="row spread">${tr("{0} · To {1}", "{0} · {1} 방면", flow.id, flow.destination)}<strong>${route}</strong></div>${reason}
    <div class="stats"><span>${tr("Queue {0}/{1}{2}", "대기열 {0}/{1}{2}", queued, capacity, gauge(queued,capacity,capacity))}</span>
      <span>${tr("Pending ACKs {0}{1}", "ACK 대기 {0}{1}", waiting, gauge(waiting,6,6))}</span>
      <span>${tr("Processed ", "처리 ")}<b>${n.processed}</b>${tr(" packets", "건")}</span></div>`;
}

export function linkBrief(view, link) {
  const {a,b,slots = 4} = link;
  return [a,b].map(id => {
    const n = view.nodes.get(id), peer = id === a ? b : a;
    let waiting = 0;
    for (const e of n.pending.values()) if (e.peer === peer) waiting++;
    const count = n.queues.get(peer)?.length || 0;
    return `<div class="row stats"><b>${id} → ${peer}</b><span>${tr("Queue {0}/{1}{2}", "대기열 {0}/{1}{2}", count, slots, gauge(count,slots,slots))}</span>
      <span>${tr("Pending ACKs {0}{1}", "ACK 대기 {0}{1}", waiting, gauge(waiting,6,6))}</span></div>`;
  }).join('');
}
// Node identifiers are restricted by scenario.validate; other values here are worker numbers.
export function nodeDetails(frame, id, state) {
  const n = frame.nodes.get(id);
  const info = `${state}${n.pid ? ` · PID ${n.pid} · 127.0.0.1:${n.port}` : ''}`;
  if (!n.pid) return info;
  if (frame.summary.legacy && !n.table) return `${info}<p>${tr("Ports, route details and queues were not recorded", "포트 쌍·경로 근거·대기열 기록 없음")}</p>`;
  const peers = [];
  for (const { a, b } of frame.scenario.links) {
    if (a === id || b === id) peers.push(a === id ? b : a);
  }
  const paused = n.status === 'paused';
  const last = paused ? `<b>${tr("Paused at {0}", "정지 {0}", n.pausedAt == null ? tr("Not recorded", "기록 없음") : seconds(n.pausedAt) + tr(" s", " 초"))}</b>` : '';
  const columns = [tr("Neighbor", "이웃"), tr("TCP · Local → remote port", "TCP · 내 포트 → 상대 포트"), tr("Cost (ms)", "비용 (ms)")];
  if (paused) columns.push(tr("Last signal", "마지막 신호"));
  const sockets = table(columns, peers.map((p) => {
    const sock = n.sockets.get(p);
    const row = [p, sock ? tr("Connected {0} → {1}", "연결 {0} → {1}", sock.local, sock.remote) : tr("Not connected", "미연결"), n.table?.costs[p] ?? tr("Unreachable", "도달 불가")];
    if (paused) row.push(n.signals?.[p] == null ? tr("Not recorded", "기록 없음") : tr("{0} s", "{0} 초", seconds(n.signals[p])));
    return row;
  }));
  const queues = table([tr("Neighbor", "이웃"), tr("Send queue", "전송 대기열"), tr("Overflow", "초과")], peers.map(p => {
    const l = frame.scenario.links.find(({a,b}) => a === p && b === id || b === p && a === id);
    return [p, queue(n, p, l.slots || 4), n.overflow.get(p) || 0];
  }));
  const waiting = [...n.pending.values()].filter(e => !frame.flow || frame.flow === e.flow).map(e =>
    `<span>${packetButton(e.id, e.flow)} ${e.peers.join(' / ') || tr("No route", "경로 없음")}${e.attempt ? tr(" · Retry {0}", " · 재시도 {0}", e.attempt) : ''}</span>`);
  const routes = Object.entries(n.tables).filter(([fid]) => !frame.flow || frame.flow === fid).map(([fid,t]) =>
    routing(frame.summary.mode, `${fid} · ${frame.byFlow[fid].destination}`, t, t.rows || n.rows));
  const s = frame.scenario;
  const schemes = (s.flows || [{id:'F1'}]).filter(f => !frame.flow || frame.flow === f.id).map(f => {
    const k = f.reliability || s.reliability || 'hop';
    return `${f.id} · ${catalog.reliability[k]}${k === 'none' ? '' : tr(" · Up to {0} retries · {1} ms", " · 최대 {0} 회 · {1} ms", s.retries ?? 3, s.timeout)}`;
  });
  return `<div>${info}</div><div>${schemes.join('<br>')}</div>${last}${peers.length ? sockets : tr("No neighbors", "이웃 없음")}
    ${routes.join('')}${peers.length ? queues : ''}
    <div class="ids"><b>${tr("Pending ACKs {0}", "ACK 대기 {0}", waiting.length)}</b>${waiting.join('')}</div>
    <div class="ids"><b>${tr("Packets processed: {0}", "처리한 패킷 {0} 건", n.processed)}</b>${n.seen.slice().reverse().map(i => packetButton(i, n.seenFlows[i])).join('')}
    ${n.processed > 40 ? tr("Last 40 packets", "최근 40 건") : ''}</div>`;
}

export function linkDetails(frame, id, link, faults) {
  const { a, b, ms } = link;
  const stats = frame.links.get(id);
  const extra = faults.filter((f) => f.type === 'latency' && f.start != null).reduce((sum, f) => sum + f.value, 0);
  const rows = [a, b].map((n) => {
    const p = n === a ? b : a;
    const sock = frame.nodes.get(n).sockets.get(p);
    return [n, !sock ? tr("Not connected", "미연결") : sock.local ? `${sock.local} → ${sock.remote}` : tr("Ports not recorded", "포트 기록 없음")];
  });
  const directions = [a,b].map(name => {
    const peer = name === a ? b : a, node = frame.nodes.get(name);
    const slots = node.queues.get(peer) || [];
    const waiting = [...node.pending.values()].filter(e => e.peer === peer);
    return `<div><b>${name} → ${peer}</b>　${queue(node, peer, link.slots || 4)}
      ${table([tr("Flow", "흐름"), tr("Slots used", "사용 칸"), tr("Pending ACKs", "ACK 대기"), tr("Queue overflow", "대기열 초과")], Object.keys(frame.byFlow).map(fid => {
        const pending = waiting.filter(e => e.flow === fid);
        return [fid, slots.filter(x => x.flow === fid || !x.flow && x.id && fid === 'F1').length,
          `<div class="ids">${pending.length} ${pending.slice(0,3).map(e => packetButton(e.id,fid)).join(' ')}</div>`,
          stats[name].overflow?.[fid] || 0];
      }))}</div>`;
  });
  return `<h3>TCP ${frame.connections.has(id) ? tr("Connected", "연결됨") : tr("Not connected", "미연결")}<span>${tr("Delay {0} ms", "지연 {0} ms", ms + extra)}</span></h3>
    ${extra ? `<div>${tr("Base {0} ms · {1} {2} ms", "기본 {0} ms · {1} {2} ms", ms, kinds.latency, extra)}</div>` : ''}
    ${table([tr("Node", "노드"), tr("Local → remote port", "내 포트 → 상대 포트")], rows)}
    <h3>${tr("Shared queue · All flows", "공유 대기열 · 모든 흐름")}<span>${link.capacity ? tr("{0} frames/s", "{0} 프레임/초", link.capacity) : tr("Unlimited", "무제한")}</span></h3>
    ${directions.join('')}
    <h3>${tr("Transmission history", "전송 내역")}<span>${tr("All flows", "모든 흐름")}</span></h3>
    <div>${tr("Fault affects · {0}", "장애 적용 · {0}", link.control ? tr("Include neighbor control messages", "이웃 제어 메시지도 포함") : tr("Data and ACKs only", "데이터·ACK만"))}</div>
    ${table([tr("Direction", "방향"), tr("Data", "데이터"), 'ACK', tr("Control messages", "제어 메시지"), tr("Dropped", "버림")], [a, b].map((n) => [
      `${n} → ${n === a ? b : a}`, stats[n].DATA, stats[n].ACK, stats[n].control, stats[n].drop,
    ]))}`;
}
