import { edge, affects } from './trace.js';
import { states, faultText } from './copy.js';

// BFS layers per connected component. Reserve manual positions first.
export function arrange(s) {
  const points = new Map(s.nodes.map(n => [n.id,n]));
  const neighbors = new Map(s.nodes.map(n => [n.id,[]]));
  for (const {a,b} of s.links) {
    neighbors.get(a).push(b);
    neighbors.get(b).push(a);
  }
  const used = s.nodes.filter(n => n.pinned);
  const seen = new Set();
  const roots = [...(s.flows || [{source:s.source}]).map(f => f.source), ...points.keys()];
  let top = 0;
  for (const start of roots) {
    if (seen.has(start) || !points.has(start)) continue;
    const layers = [[start]];
    seen.add(start);
    for (const layer of layers) {
      const next = [];
      for (const id of layer) for (const peer of neighbors.get(id)) {
        if (!seen.has(peer)) { seen.add(peer); next.push(peer); }
      }
      if (next.length) layers.push(next);
    }
    const height = Math.max(...layers.map(l => l.length));
    layers.forEach((layer, hop) => layer.forEach((id,i) => {
      const n = points.get(id);
      if (n.pinned) return;
      n.x = hop * 290;
      n.y = top + (2*i + height-layer.length)*100;
      while (used.some(p => Math.abs(p.x-n.x)<200 && Math.abs(p.y-n.y)<160)) n.y += 200;
      used.push(n);
    }));
    top += height * 200 + 100;
  }
}

export function topology(root, s, clear) {
  const points = new Map(s.nodes.map((n) => [n.id, n]));
  const items = [];
  root.innerHTML = '<svg aria-hidden="true"></svg>';
  const svg = root.firstChild;
  let cx, cy, width, height, scale;
  function fit() {
    const xs = s.nodes.map(n => n.x), ys = s.nodes.map(n => n.y);
    const bounds = (values, size, padding) => {
      if (!values.length || (s.nodes.length < 10 && values.every(v => v >= 0 && v <= size))) return [size/2, size];
      const lo = Math.min(...values), hi = Math.max(...values);
      return [(lo+hi)/2, Math.max(size, hi-lo+padding)];
    };
    [cx,width] = bounds(xs, 960, 260);
    [cy,height] = bounds(ys, 375, 220);
    scale = 1;
    position();
  }
  function world(e) {
    const r = root.getBoundingClientRect();
    return {x:Math.round(cx+((e.clientX-r.left)/r.width-.5)*width/scale),
            y:Math.round(cy+((e.clientY-r.top)/r.height-.5)*height/scale)};
  }
  function zoom(factor, selected, event) {
    const next = Math.max(.25, Math.min(64,scale*factor));
    const target = points.get(selected) || items.find(x => x.id===selected)?.center;
    if (target) { cx = target.x; cy = target.y; }
    if (event) {
      const at = world(event);
      cx += (at.x-cx)*(1-scale/next);
      cy += (at.y-cy)*(1-scale/next);
    }
    scale = next;
    position();
  }
  function pan(x,y) {
    cx -= x*width/scale/root.clientWidth;
    cy -= y*height/scale/root.clientHeight;
    position();
  }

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
    const sx = root.clientWidth * scale / width, sy = root.clientHeight * scale / height;
    const labels = [];
    const dense = s.nodes.length >= 20 && scale < 2 || s.nodes.length >= 6 && Math.min(sx,sy) < .65;
    root.classList.toggle('dense', dense);
    for (const entry of items) {
      const { point, link, box } = entry;
      let x, y;
      if (point) ({ x, y } = point);
      else {
        const a = points.get(link.a), b = points.get(link.b);
        x = (a.x + b.x) / 2;
        y = (a.y + b.y) / 2;
        entry.center = {x,y};
        for (const line of [entry.line, entry.hit]) {
          line.setAttribute('x1', (a.x-cx)*sx + root.clientWidth/2);
          line.setAttribute('y1', (a.y-cy)*sy + root.clientHeight/2);
          line.setAttribute('x2', (b.x-cx)*sx + root.clientWidth/2);
          line.setAttribute('y2', (b.y-cy)*sy + root.clientHeight/2);
        }
      }
      const px = (x-cx)*sx, py = (y-cy)*sy;
      box.style.left = `calc(50% + ${px}px)`;
      box.style.top = `calc(50% + ${py}px)`;
      box.classList.toggle('above', py > root.clientHeight*.28);
      box.classList.toggle('side', py < root.clientHeight*.10 && Math.abs(px) < root.clientWidth*.23);
      box.classList.toggle('west', px < 0);
      if (point && dense) {
        const crowded = labels.some(([x,y]) => Math.abs(px-x)<44 && Math.abs(py-y)<22);
        box.classList.toggle('crowded', crowded);
        if (!crowded) labels.push([px,py]);
      }
    }
  }
  fit();
  const observer = new ResizeObserver(position);
  observer.observe(root);

  function draw(frame, selection, faults, error, trace, canClear) {
    const flows = (s.flows || [{id:'F1',source:s.source,destination:s.sink}]).filter(f => !frame?.flow || f.id === frame.flow);
    const route = trace ? trace.links : new Set();
    if (!trace && frame) for (const f of flows) {
      const source = frame.nodes.get(f.source);
      const path = source?.status === 'running' ? source.tables[f.id]?.path || [] : [];
      path.slice(1).forEach((n,i) => route.add(edge(path[i],n)));
    }
    for (const { id, pick, text, info, line, link, fault } of items) {
      const f = faults.find((a) => affects(a, id));
      pick.setAttribute('aria-pressed', id === selection);
      if (link) {
        const open = frame?.connections.has(id);
        line.classList.toggle('offline', !!frame && !open);
        line.classList.toggle('emphasis', route.has(id));
        line.classList.toggle('traced', !!trace && route.has(id));
        text.textContent = `${link.ms} ms${link.capacity ? ' · '+link.capacity+'/초' : ''}`;
        info.textContent = frame ? (open ? 'TCP 연결됨' : 'TCP 미연결') : '';
        pick.setAttribute('aria-label', `${link.a} – ${link.b} · ${text.textContent} ${info.textContent}`);
      } else {
        const node = frame?.nodes.get(id);
        const role = flows.some(f => f.source === id) ? '출발' : flows.some(f => f.destination === id) ? '도착' : '중계';
        text.textContent = id;
        text.dataset.short = id.length > 4 ? id.slice(0,3)+'…' : id;
        info.textContent = error?.startup && error.node === id ? '기동 실패'
          : node ? states[node.status] + (node.pid ? `\nPID ${node.pid}\n:${node.port}` : '') : role;
        pick.setAttribute('aria-label', `${id} · ${info.textContent}`);
      }
      fault.hidden = !f;
      if (f) {
        fault.classList.toggle('measured', !!f.observed);
        fault.firstChild.textContent = f.observed ? `! ${f.fid}` : `${faultText(f)} · ${f.start != null ? '적용됨' : '적용 중'}`;
        fault.title = faultText(f);
        fault.lastChild.hidden = f.duration != null || f.type === 'partition';
        fault.lastChild.disabled = !canClear;
        fault.lastChild.onclick = () => clear(f.target);
        fault.lastChild.setAttribute('aria-label', `${id} 장애 해제`);
      }
    }
  }
  return { draw, position, fit, zoom, pan, world, disconnect:() => observer.disconnect() };
}
