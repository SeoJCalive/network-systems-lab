export const edge = (a, b) => [a, b].sort().join(':');

// Consume each batch once. A stopped process can still have an open TCP stream.
export function observe(frame, batch) {
  if (frame?.summary.key !== batch.summary.key) {
    frame = {
      nodes: new Map(batch.scenario.nodes.map(({ id }) => [id, { status: 'starting', path: [] }])),
      connections: new Set(), index: 0,
    };
  }
  frame.summary = batch.summary;
  for (const e of batch.events) {
    const node = frame.nodes.get(e.node);
    switch (e.kind) {
      case 'ready':
        Object.assign(node, { status: 'running', pid: e.pid, port: e.port });
        break;
      case 'exit':
        Object.assign(node, { status: 'exit', pid: null, port: null, path: [] });
        for (const id of frame.connections)
          if (id.split(':').includes(e.node)) frame.connections.delete(id);
        break;
      case 'pause': node.status = 'paused'; break;
      case 'resume': node.status = 'running'; break;
      case 'route': node.path = e.path; break;
      case 'open': frame.connections.add(edge(e.node, e.peer)); break;
      case 'close': frame.connections.delete(edge(e.node, e.peer)); break;
      case 'error': frame.error = e; break;
      case 'send': frame.packet = `#${e.id} 전송`; break;
      case 'deliver':
        frame.packet = `#${e.id} 도착 · ${e.path.join(' → ')} · ${e.ms} ms`;
        break;
      case 'exhausted': frame.packet = `#${e.id} ${e.node}에서 재전송 소진`; break;
    }
  }
  frame.index += batch.events.length;
  return frame;
}
