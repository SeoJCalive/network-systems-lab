// Reduce actual events up to a cursor. Moving backwards does not contact workers.
export const edge = (a, b) => [a, b].sort().join(':');
export const clock = (t) =>
  [Math.floor(t / 60000), Math.floor(t / 1000) % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');

function initial(s) {
  return {
    index: 0,
    nodes: new Map(s.nodes.map((n) => [n.id, { status: 'idle', path: [] }])),
    connections: new Set(),
    active: [],
    flights: [],
    delays: [],
    send: 0,
    deliver: 0,
    retry: 0,
    duplicate: 0,
    sum: 0,
    ack: 0,
  };
}

export function snapshot(run, t) {
  const { events, scenario } = run;
  if (!run.frame || t < run.frame.t) run.frame = initial(scenario);
  const f = run.frame;
  f.t = t;
  while (f.index < events.length && events[f.index].t <= t) {
    const e = events[f.index++];
    const n = f.nodes.get(e.node);
    switch (e.kind) {
      case 'ready':
        Object.assign(n, { status: 'running', pid: e.pid, port: e.port });
        break;
      case 'exit':
        n.status = 'exit';
        n.path = [];
        for (const link of f.connections)
          if (link.split(':').includes(e.node)) f.connections.delete(link);
        break;
      case 'pause':
        n.status = 'paused';
        break;
      case 'resume':
        n.status = 'running';
        break;
      case 'route':
        n.path = e.path;
        break;
      case 'open':
        f.connections.add(edge(e.node, e.peer));
        break;
      case 'close':
        f.connections.delete(edge(e.node, e.peer));
        break;
      case 'fault':
        f.active.push(e.fault);
        break;
      case 'restore':
        f.active = f.active.filter((a) => JSON.stringify(a) !== JSON.stringify(e.fault));
        break;
      case 'flight':
        f.flights.push(e);
        break;
      case 'deliver':
        f.sum += e.ms;
        f.delays.push(e);
        f.deliver++;
        break;
      case 'retry':
      case 'duplicate':
      case 'ack':
      case 'send':
        f[e.kind]++;
        break;
    }
  }
  f.flights = f.flights.filter((e) => e.t + e.ms >= t);
  f.latency = f.deliver ? Math.round(f.sum / f.deliver) : null;
  return f;
}
