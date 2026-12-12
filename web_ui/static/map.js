import { edge, affects } from './trace.js';
import { states, faultText } from './copy.js';

export function topology(root, s, clear) {
  const points = new Map(s.nodes.map((n) => [n.id, n]));
  const items = [];
  root.innerHTML = '<svg viewBox="0 0 960 375" preserveAspectRatio="none" aria-hidden="true"></svg>';
  const svg = root.firstChild;
  root.parentNode.classList.toggle('large', s.nodes.length > 4);

  function item(id, kind) {
    const box = document.createElement('div');
    box.className = `item ${kind}`;
    box.innerHTML = `<button class="pick"><strong></strong><small></small></button>
      <div class="fault" hidden><span></span><button>해제</button></div>`;
    const pick = box.querySelector('.pick');
    pick.dataset.id = id;
    const fault = box.querySelector('.fault');
    root.append(box);
    const entry = { id, box, pick, fault, text: pick.firstChild, info: pick.lastChild };
    items.push(entry);
    return entry;
  }
  for (const l of s.links) {
    const id = edge(l.a, l.b);
    const line = document.createElementNS(svg.namespaceURI, 'line');
    line.dataset.id = id;
    svg.append(line);
    const hit = line.cloneNode();
    hit.classList.add('hit');
    svg.append(hit);
    Object.assign(item(id, 'link'), { line, hit, link: l });
  }
  for (const n of s.nodes) item(n.id, 'node').point = n;

  function position() {
    for (const entry of items) {
      const { point, link, box } = entry;
      let x, y;
      if (point) ({ x, y } = point);
      else {
        const a = points.get(link.a), b = points.get(link.b);
        x = (a.x + b.x) / 2;
        y = (a.y + b.y) / 2;
        for (const line of [entry.line, entry.hit]) {
          line.setAttribute('x1', a.x);
          line.setAttribute('y1', a.y);
          line.setAttribute('x2', b.x);
          line.setAttribute('y2', b.y);
        }
      }
      box.style.left = x / 9.6 + '%';
      box.style.top = y / 3.75 + '%';
      box.classList.toggle('above', y > 295);
      box.classList.toggle('side', y < 230 && x > 270 && x < 690);
      box.classList.toggle('west', x < 480);
    }
  }
  position();

  function draw(frame, selection, faults, error, trace, canClear) {
    const source = frame?.nodes.get(s.source);
    const path = source?.status === 'running' ? source.path : [];
    const route = trace ? trace.links : new Set(path.slice(1).map((n, i) => edge(path[i], n)));
    for (const { id, pick, text, info, line, link, fault } of items) {
      const f = faults.find((a) => affects(a, id));
      pick.setAttribute('aria-pressed', id === selection);
      if (link) {
        const open = frame?.connections.has(id);
        line.classList.toggle('offline', !!frame && !open);
        line.classList.toggle('emphasis', route.has(id));
        line.classList.toggle('traced', !!trace && route.has(id));
        text.textContent = `${link.ms} ms`;
        info.textContent = frame ? (open ? 'TCP 연결됨' : 'TCP 미연결') : '';
        pick.setAttribute('aria-label', `${link.a} – ${link.b} · ${text.textContent} ${info.textContent}`);
      } else {
        const node = frame?.nodes.get(id);
        const role = id === s.source ? '출발' : id === s.sink ? '도착' : '중계';
        text.textContent = id;
        info.textContent = error?.startup && error.node === id ? '기동 실패'
          : node ? states[node.status] + (node.pid ? `\nPID ${node.pid}` : '') : role;
        pick.setAttribute('aria-label', `${id} · ${info.textContent}`);
      }
      fault.hidden = !f;
      if (f) {
        fault.firstChild.textContent = `${faultText(f)} · ${f.start != null ? '적용됨' : '적용 중'}`;
        fault.lastChild.hidden = f.duration != null || f.type === 'partition';
        fault.lastChild.disabled = !canClear;
        fault.lastChild.onclick = () => clear(f.target);
        fault.lastChild.setAttribute('aria-label', `${id} 장애 해제`);
      }
    }
  }
  return { draw, position };
}
