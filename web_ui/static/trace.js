import { tr } from './language.js';
export const edge = (a, b) => [a, b].sort().join(':');

// Both live and historical cursors come from the same controller reducer.
const map = (object) => new Map(Object.entries(object));
export function observe(view) {
  view.nodes = map(view.nodes);
  for (const n of view.nodes.values()) {
    for (const key of ['sockets', 'queues', 'overflow', 'pending']) n[key] = map(n[key]);
  }
  view.links = map(view.links);
  view.connections = new Set(Object.keys(view.connections));
  view.faults = new Map(Object.values(view.faults).map((f) => [f.fid, f]));
  const e = view.latest;
  if (e) view.packet = `${e.flow ? e.flow+' ' : ''}#${e.id} ` + (e.kind === 'deliver' ? tr("Arrived · {0} · {1} ms", "도착 · {0} · {1} ms", e.path.join(' → '), e.ms)
    : e.kind === 'send' ? tr("Transmission", "전송") : tr("Retry limit reached at {0}", "{0}에서 재전송 한도 도달", e.node));
  return view;
}

export function packetTrace(frame, id) {
  const hops = frame.log.filter((e) => e.id === id);
  const links = new Set();
  for (const e of hops) {
    if (e.kind === 'receive' || e.kind === 'duplicate') links.add(edge(e.peer, e.node));
  }
  const steps = hops.filter(e => ['send','receive','duplicate'].includes(e.kind));
  const delivery = hops.find(e => e.kind === 'deliver');
  return { id, flow:hops[0]?.flow, hops, links, steps, delivery };
}

export function activeFaults(frame) {
  return [...frame.faults.values()].filter((f) => f.requested != null && f.end == null);
}

export function affects(f, id) {
  if (f.type !== 'partition') return f.target === id;
  const [a, b] = id.split(':');
  return b && f.target.includes(a) !== f.target.includes(b);
}
