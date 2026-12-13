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
  return `<h3>도착 ${target}<span>${pathText(path)}${cost != null ? ` · ${costText(cost)} ms` : ''}</span></h3>
    <div>${label} · ${reason}</div>${table(columns, rows)}`;
}

function queue(node, peer, capacity) {
  const slots = node.queues.get(peer) || [];
  return `${slots.length} / ${capacity} 칸<div class="slots">${Array.from({ length: capacity }, (_, i) => {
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
  const route = n.status !== 'running' ? states[n.status] : id === flow.destination ? '도착지'
    : next ? (changed ? `<s>${former}</s> 대신 <em>${next}</em>` : `다음 홉 ${next}`) : table ? '경로 없음' : '경로 확인 중';
  const reason = changed ? '주 경로를 쓸 수 없어 예비 경로를 선택했습니다.'
    : table ? `${catalog.modes[view.summary.mode].reason} · ${pathText(table.path)}` : '';
  let queued = 0, waiting = 0, capacity = 0;
  for (const link of view.scenario.links) {
    if (link.a === id || link.b === id) capacity += link.slots || 4;
  }
  for (const q of n.queues.values()) queued += q.length;
  for (const e of n.pending.values()) if (!view.flow || view.flow === e.flow) waiting++;
  return `<div class="row spread">${flow.id} · ${flow.destination} 방면<strong>${route}</strong></div>${reason}
    <div class="stats"><span>대기열 ${queued}/${capacity}${gauge(queued,capacity,capacity)}</span>
      <span>ACK 대기 ${waiting}${gauge(waiting,6,6)}</span>
      <span>처리 <b>${n.processed}</b>건</span></div>`;
}

export function linkBrief(view, link) {
  const {a,b,slots = 4} = link;
  return [a,b].map(id => {
    const n = view.nodes.get(id), peer = id === a ? b : a;
    let waiting = 0;
    for (const e of n.pending.values()) if (e.peer === peer) waiting++;
    const count = n.queues.get(peer)?.length || 0;
    return `<div class="row stats"><b>${id} → ${peer}</b><span>대기열 ${count}/${slots}${gauge(count,slots,slots)}</span>
      <span>ACK 대기 ${waiting}${gauge(waiting,6,6)}</span></div>`;
  }).join('');
}
// Node identifiers are restricted by scenario.validate; other values here are worker numbers.
export function nodeDetails(frame, id, state) {
  const n = frame.nodes.get(id);
  const info = `${state}${n.pid ? ` · PID ${n.pid} · 127.0.0.1:${n.port}` : ''}`;
  if (!n.pid) return info;
  if (frame.summary.legacy && !n.table) return `${info}<p>포트 쌍·경로 근거·대기열 기록 없음</p>`;
  const peers = [];
  for (const { a, b } of frame.scenario.links) {
    if (a === id || b === id) peers.push(a === id ? b : a);
  }
  const paused = n.status === 'paused';
  const last = paused ? `<b>정지 ${n.pausedAt == null ? '기록 없음' : seconds(n.pausedAt) + ' 초'}</b>` : '';
  const columns = ['이웃', 'TCP · 내 포트 → 상대 포트', '비용 (ms)'];
  if (paused) columns.push('마지막 신호');
  const sockets = table(columns, peers.map((p) => {
    const sock = n.sockets.get(p);
    const row = [p, sock ? `연결 ${sock.local} → ${sock.remote}` : '미연결', n.table?.costs[p] ?? '도달 불가'];
    if (paused) row.push(n.signals?.[p] == null ? '기록 없음' : `${seconds(n.signals[p])} 초`);
    return row;
  }));
  const queues = table(['이웃', '전송 대기열', '초과'], peers.map(p => {
    const l = frame.scenario.links.find(({a,b}) => a === p && b === id || b === p && a === id);
    return [p, queue(n, p, l.slots || 4), n.overflow.get(p) || 0];
  }));
  const waiting = [...n.pending.values()].filter(e => !frame.flow || frame.flow === e.flow).map(e =>
    `<span>${packetButton(e.id, e.flow)} ${e.peers.join(' / ') || '경로 없음'}${e.attempt ? ` · 재시도 ${e.attempt}` : ''}</span>`);
  const routes = Object.entries(n.tables).filter(([fid]) => !frame.flow || frame.flow === fid).map(([fid,t]) =>
    routing(frame.summary.mode, `${fid} · ${frame.byFlow[fid].destination}`, t, t.rows || n.rows));
  const s = frame.scenario;
  const schemes = (s.flows || [{id:'F1'}]).filter(f => !frame.flow || frame.flow === f.id).map(f => {
    const k = f.reliability || s.reliability || 'hop';
    return `${f.id} · ${catalog.reliability[k]}${k === 'none' ? '' : ` · 최대 ${s.retries ?? 3} 회 · ${s.timeout} ms`}`;
  });
  return `<div>${info}</div><div>${schemes.join('<br>')}</div>${last}${peers.length ? sockets : '이웃 없음'}
    ${routes.join('')}${peers.length ? queues : ''}
    <div class="ids"><b>ACK 대기 ${waiting.length}</b>${waiting.join('')}</div>
    <div class="ids"><b>처리한 패킷 ${n.processed} 건</b>${n.seen.slice().reverse().map(i => packetButton(i, n.seenFlows[i])).join('')}
    ${n.processed > 40 ? '최근 40 건' : ''}</div>`;
}

export function linkDetails(frame, id, link, faults) {
  const { a, b, ms } = link;
  const stats = frame.links.get(id);
  const extra = faults.filter((f) => f.type === 'latency' && f.start != null).reduce((sum, f) => sum + f.value, 0);
  const rows = [a, b].map((n) => {
    const p = n === a ? b : a;
    const sock = frame.nodes.get(n).sockets.get(p);
    return [n, !sock ? '미연결' : sock.local ? `${sock.local} → ${sock.remote}` : '포트 기록 없음'];
  });
  const directions = [a,b].map(name => {
    const peer = name === a ? b : a, node = frame.nodes.get(name);
    const slots = node.queues.get(peer) || [];
    const waiting = [...node.pending.values()].filter(e => e.peer === peer);
    return `<div><b>${name} → ${peer}</b>　${queue(node, peer, link.slots || 4)}
      ${table(['흐름', '사용 칸', 'ACK 대기', '대기열 초과'], Object.keys(frame.byFlow).map(fid => {
        const pending = waiting.filter(e => e.flow === fid);
        return [fid, slots.filter(x => x.flow === fid || !x.flow && x.id && fid === 'F1').length,
          `<div class="ids">${pending.length} ${pending.slice(0,3).map(e => packetButton(e.id,fid)).join(' ')}</div>`,
          stats[name].overflow?.[fid] || 0];
      }))}</div>`;
  });
  return `<h3>TCP ${frame.connections.has(id) ? '연결됨' : '미연결'}<span>지연 ${ms + extra} ms</span></h3>
    ${extra ? `<div>기본 ${ms} ms · ${kinds.latency} ${extra} ms</div>` : ''}
    ${table(['노드', '내 포트 → 상대 포트'], rows)}
    <h3>공유 대기열 · 모든 흐름<span>${link.capacity ? `${link.capacity} 프레임/초` : '무제한'}</span></h3>
    ${directions.join('')}
    <h3>전송 내역<span>모든 흐름</span></h3>
    <div>장애 적용 · ${link.control ? '이웃 제어 메시지도 포함' : '데이터·ACK만'}</div>
    ${table(['방향', '데이터', 'ACK', '제어 메시지', '버림'], [a, b].map((n) => [
      `${n} → ${n === a ? b : a}`, stats[n].DATA, stats[n].ACK, stats[n].control, stats[n].drop,
    ]))}`;
}
