import { states, kinds, packetButton, seconds, pathText } from './copy.js';

function table(headers, rows) {
  return `<table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function routing(id, target, peers, route) {
  if (!route) return '';
  const { path, paths, ready, offers, database, cost, costs } = route;
  let reason, rows;
  if (paths) {
    reason = '고정 경로 · 주 경로 우선';
    rows = table(['후보', '경로', '사용 여부'], paths.map((p, i) => [
      i ? '예비' : '주', pathText(p), !p.length ? '불가' : !p.includes(id) ? '경유 안 함' : !ready.includes(i) ? '불가'
        : i === ready[0] ? '선택' : '대기',
    ]));
  } else if (offers) {
    reason = '거리 벡터 · 합계가 가장 낮은 경로';
    rows = table(['이웃', '비용', '이웃의 제안', '합계 (ms)'], peers.map((p) => {
      const o = offers[p];
      const total = !o?.path.length ? '—' : o.path.includes(id) ? '순환 제외' : costs[p] + o.cost;
      return [p, costs[p] ?? '—', !o ? '미수신' : !o.path.length ? '경로 없음' : `${pathText(o.path)} · ${o.cost}`,
        p === path[1] ? `<b>${total} 선택</b>` : total];
    }));
  } else {
    reason = '링크 상태 DB · 양쪽이 알린 링크의 최단 경로';
    rows = table(['알린 노드', '이웃과 비용 (ms)'], Object.entries(database).map(([n, neighbors]) => [n,
      Object.entries(neighbors).map(([p, ms]) => `${p} ${ms}`).join(' · ') || '없음',
    ]));
  }
  return `<h3>도착 ${target}<span>${pathText(path)}${cost != null ? ` · ${cost} ms` : ''}</span></h3>
    <div>${reason}</div>${rows}`;
}

function queue(node, peer) {
  const slots = node.queues.get(peer) || [];
  return `<div class="slots">${Array.from({ length: 4 }, (_, i) => {
    const item = slots[i];
    return `<span>${!item ? '–' : !item.id ? item.frame : (item.frame === 'ACK' ? 'ACK ' : '') + packetButton(item.id)}</span>`;
  }).join('')}</div>`;
}

// Node identifiers are restricted by scenario.validate; other values here are worker numbers.
export function nodeDetails(frame, id) {
  const n = frame.nodes.get(id);
  const info = `${states[n.status]}${n.pid ? ` · PID ${n.pid} · 127.0.0.1:${n.port}` : ''}`;
  if (!n.pid) return info;
  if (frame.summary.legacy && !n.table) return `${info}<p>포트 쌍·경로 근거·대기열 기록 없음</p>`;
  const peers = [];
  for (const { a, b } of frame.scenario.links) {
    if (a === id || b === id) peers.push(a === id ? b : a);
  }
  const last = n.status === 'paused' ? `<b>마지막 관측 ${seconds(n.last)}초</b>` : '';
  const sockets = table(['이웃', 'TCP · 내 포트 → 상대 포트', '비용 (ms)'], peers.map((p) => {
    const sock = n.sockets.get(p);
    return [p, sock ? `연결 ${sock.local} → ${sock.remote}` : '미연결', n.table?.costs[p] ?? '도달 불가'];
  }));
  const queues = table(['이웃', '송신 큐 · 4칸', '초과'], peers.map((p) => [p, queue(n, p), n.overflow.get(p) || 0]));
  const waiting = [...n.pending.values()].map((e) =>
    `<span>${packetButton(e.id)} ${e.peers.join(' / ') || '경로 없음'}${e.attempt ? ` · 재시도 ${e.attempt}` : ''}</span>`);
  return `<div>${info}</div>${last}${peers.length ? sockets : '이웃 없음'}
    ${routing(id, frame.scenario.sink, peers, n.table)}${peers.length ? queues : ''}
    <div class="ids"><b>ACK 대기 ${waiting.length}</b>${waiting.join('')}</div>
    <div class="ids"><b>처리한 ID ${n.processed}</b>${n.seen.slice().reverse().map(packetButton).join('')}
    ${n.processed > 40 ? '최근 40건' : ''}</div>`;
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
  return `<h3>TCP ${frame.connections.has(id) ? '연결됨' : '미연결'}<span>지연 ${ms + extra} ms</span></h3>
    ${extra ? `<div>기본 ${ms} ms · ${kinds.latency} ${extra} ms</div>` : ''}
    ${table(['노드', '내 포트 → 상대 포트'], rows)}
    <h3>트래픽<span>송신 기준</span></h3>
    <div>장애 적용 · ${link.control ? '이웃 제어 메시지도 포함' : '데이터·ACK만'}</div>
    ${table(['방향', 'DATA', 'ACK', '제어 큐 통과', '버림'], [a, b].map((n) => [
      `${n} → ${n === a ? b : a}`, stats[n].DATA, stats[n].ACK, stats[n].control, stats[n].drop,
    ]))}`;
}
