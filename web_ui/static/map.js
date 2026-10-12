import L from './copy.js';
import { edge } from './trace.js';

const glyphs = {
  host: 'M4 4H28V21H4ZM16 21V27M9 27H23M9 9L12 12L9 15M16 15H21',
  sink: 'M4 4H28V14H4ZM4 18H28V28H4ZM9 9H10M9 23H10M19 9H23M19 23H23',
  relay: 'M4 11H27L21 5M28 21H5L11 27',
  agent: 'M16 3L28 9V23L16 29L4 23V9ZM4 9L16 16L28 9M16 16V29',
};

export function topology(root, s, detail) {
  const points = new Map(s.nodes.map((n) => [n.id, n]));
  const links = new Map();
  const buttons = new Map();
  const line = (a, b) => {
    const dx = (b.x - a.x) * 0.42;
    return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
  };
  root.innerHTML = `<svg class="wires" viewBox="0 0 960 375" preserveAspectRatio="none">
    ${s.links.map((l) => `<path d="${line(points.get(l.a), points.get(l.b))}"/>`).join('')}
    </svg><div class="packets"></div>`;
  const packets = root.querySelector('.packets');
  for (const [i, l] of s.links.entries()) {
    const id = edge(l.a, l.b);
    const path = root.querySelectorAll('path')[i];
    const mid = path.getPointAtLength(path.getTotalLength() / 2);
    const label = button(id, mid, 'wire-label');
    links.set(id, { path, label, l, length: path.getTotalLength() });
  }
  for (const n of s.nodes) {
    const el = button(n.id, n, 'machine');
    const type =
      n.id === s.source ? 'host' : n.id === s.sink ? 'sink' : n.id === 'Agent' ? 'agent' : 'relay';
    el.innerHTML = `<span class="device"><svg viewBox="0 0 32 32"><path d="${glyphs[type]}"/></svg><i></i></span><strong>${n.id}</strong><small></small>`;
    buttons.set(n.id, el);
  }
  function button(id, pt, cls) {
    const el = document.createElement('button');
    el.className = cls;
    el.style.left = pt.x / 9.6 + '%';
    el.style.top = pt.y / 3.75 + '%';
    el.onclick = () => detail(id);
    root.append(el);
    return el;
  }
  return (f) => {
    const path = f.nodes.get(s.source).path;
    const route = new Set(path.slice(1).map((id, i) => edge(path[i], id)));
    for (const [id, el] of buttons) {
      const n = f.nodes.get(id);
      el.dataset.state = n.status;
      el.classList.toggle('selected', path.includes(id));
      el.title = `${id} · ${L[n.status]} · PID ${n.pid || '—'} · TCP ${n.port || '—'}`;
      el.setAttribute('aria-label', el.title);
      const small = el.querySelector('small');
      const text = n.status === 'running' ? `PID ${n.pid}` : L[n.status];
      if (small.textContent !== text) small.textContent = text;
    }
    for (const [id, { path, label, l }] of links) {
      const faults = f.active.filter((a) => a.target === id);
      const ms = l.ms + faults.reduce((v, a) => v + (a.type === 'latency' ? a.value : 0), 0);
      const off =
        !f.connections.has(id) || [l.a, l.b].some((v) => f.nodes.get(v).status !== 'running');
      const idle = [l.a, l.b].every((v) => ['exit', 'idle'].includes(f.nodes.get(v).status));
      const cls = idle
        ? ''
        : off
          ? 'broken'
          : faults.length
            ? 'impaired'
            : route.has(id)
              ? 'active'
              : '';
      path.setAttribute('class', cls);
      label.className = `wire-label ${cls}`;
      const text =
        off && !idle
          ? '×'
          : faults.length
            ? faults[0].type === 'loss'
              ? `${faults[0].value}%`
              : L[faults[0].type]
            : `${ms} ms`;
      if (label.textContent !== text) label.textContent = text;
      label.title = `${id} · ${ms} ms`;
    }
    let count = 0;
    for (const e of f.flights) {
      const wire = links.get(edge(e.node, e.peer));
      if (!wire || !e.ms) continue;
      const frac = (f.t - e.t) / e.ms;
      const pt = wire.path.getPointAtLength((wire.l.a === e.node ? frac : 1 - frac) * wire.length);
      const dot = packets.children[count++] || packets.appendChild(document.createElement('i'));
      dot.className = e.frame.toLowerCase();
      dot.style.left = pt.x / 9.6 + '%';
      dot.style.top = pt.y / 3.75 + '%';
    }
    while (packets.childElementCount > count) packets.lastChild.remove();
  };
}
