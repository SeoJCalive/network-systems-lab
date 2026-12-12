export const edge = (a, b) => [a, b].sort().join(':');

function worker(status = 'starting') {
  return {
    status, path: [], sockets: new Map(), queues: new Map(), overflow: new Map(),
    pending: new Map(), seen: [], last: null,
  };
}

function initial(scenario, summary) {
  return {
    scenario, summary, index: 0, events: [], log: [], arrivals: [], faults: new Map(),
    nodes: new Map(scenario.nodes.map(({ id }) => [id, worker()])),
    links: new Map(scenario.links.map(({ a, b }) => [edge(a, b), {
      [a]: { DATA: 0, ACK: 0, drop: 0 }, [b]: { DATA: 0, ACK: 0, drop: 0 },
    }])),
    connections: new Set(), counts: { send: 0, deliver: 0, retry: 0 },
  };
}

const hidden = new Set(['table', 'queue', 'pending', 'settled', 'control', 'flight', 'tx', 'reachable']);

// Fold in controller order, including events with identical millisecond timestamps.
// Neither the inspector nor counters read the supervisor's whole-run totals.
function apply(frame, e) {
  const { kind, node: name, peer, id, t } = e;
  const node = frame.nodes.get(name);
  if (node && !['pause', 'resume', 'exit', 'error'].includes(kind)) node.last = t;
  if (Object.hasOwn(frame.counts, kind)) frame.counts[kind]++;
  if (!hidden.has(kind)) frame.log.push(e);
  if (e.fault) {
    const f = e.fault;
    if (!frame.faults.has(f.fid)) frame.faults.set(f.fid, { ...f });
    const entry = frame.faults.get(f.fid);
    if (kind === 'fault') entry.requested = t;
    if (kind === 'applied') entry.start = t;
    if (kind === 'restore' || kind === 'missed') entry.end = t;
    if (kind === 'missed') entry.missed = true;
  }
  switch (kind) {
    case 'ready': Object.assign(node, { status: 'running', pid: e.pid, port: e.port }); break;
    case 'exit':
      frame.nodes.set(name, worker('exit'));
      for (const n of node.sockets.keys()) frame.connections.delete(edge(name, n));
      break;
    case 'pause': node.status = 'paused'; break;
    case 'resume': node.status = 'running'; break;
    case 'table': node.table = e; node.path = e.path; break;
    case 'route': node.path = e.path; break;
    case 'open':
      node.sockets.set(peer, e);
      frame.connections.add(edge(name, peer));
      break;
    case 'close':
      node.sockets.delete(peer);
      node.queues.delete(peer);
      frame.connections.delete(edge(name, peer));
      break;
    case 'queue': node.queues.set(peer, e.slots); break;
    case 'pending': node.pending.set(id, e); break;
    case 'settled': node.pending.delete(id); break;
    case 'tx': frame.links.get(edge(name, peer))[name][e.frame]++; break;
    case 'drop':
      if (peer) frame.links.get(edge(name, peer))[name].drop++;
      if (e.reason === 'overflow') node.overflow.set(peer, (node.overflow.get(peer) || 0) + 1);
      break;
    case 'error': frame.error = e; break;
    case 'send': node.seen.push(id); frame.packet = `#${id} 전송`; break;
    case 'receive': node.seen.push(id); break;
    case 'deliver':
      frame.arrivals.push(e);
      frame.packet = `#${id} 도착 · ${e.path.join(' → ')} · ${e.ms} ms`;
      break;
    case 'exhausted': frame.packet = `#${id} ${name}에서 재전송 소진`; break;
  }
  frame.index++;
}

export function observe(frame, batch) {
  if (frame?.summary.key !== batch.summary.key) frame = initial(batch.scenario, batch.summary);
  frame.summary = batch.summary;
  for (const e of batch.events) {
    frame.events.push(e);
    apply(frame, e);
  }
  return frame;
}

export function atTime(live, elapsed) {
  const { key, mode } = live.summary;
  const view = initial(live.scenario, { key, mode, elapsed });
  for (const e of live.events) {
    if (e.t > elapsed) break;
    apply(view, e);
  }
  return view;
}

export function packetTrace(frame, id) {
  const hops = frame.log.filter((e) => e.id === id);
  const links = new Set();
  for (const e of hops) {
    // A selected route, a queued transmission and even a TCP write are not receipts.
    if (e.kind === 'receive' || e.kind === 'duplicate') links.add(edge(e.peer, e.node));
  }
  return { id, hops, links };
}

export function activeFaults(frame) {
  return [...frame.faults.values()].filter((f) => f.requested != null && f.end == null);
}

export function affects(f, id) {
  if (f.type !== 'partition') return f.target === id;
  const [a, b] = id.split(':');
  return b && f.target.includes(a) !== f.target.includes(b);
}
