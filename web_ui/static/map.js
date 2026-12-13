import { tr } from './language.js';
import { edge, affects } from './trace.js';
import { states, kinds, seconds, gauge } from './copy.js';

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
  let cx, cy, width, height, scale, neighborhood;
  let lastLive;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  function fit() {
    neighborhood = null;
    for (const item of items) {
      item.box.hidden = false;
      if (item.line) item.line.parentNode.style.display = '';
    }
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
  function nearby(id) {
    const names = new Set(id.split(':'));
    for (const {a,b} of s.links) {
      if (a === id) names.add(b);
      if (b === id) names.add(a);
    }
    const local = [...names].map(n => points.get(n));
    const xs = local.map(n => n.x), ys = local.map(n => n.y);
    cx = (Math.min(...xs)+Math.max(...xs))/2;
    cy = (Math.min(...ys)+Math.max(...ys))/2;
    width = Math.max(350,(Math.max(...xs)-Math.min(...xs))*1.4);
    height = Math.max(280,(Math.max(...ys)-Math.min(...ys))*1.9);
    scale = 1;
    neighborhood = id;
    for (const item of items) {
      item.box.hidden = !item.id.split(':').every(n => names.has(n));
      if (item.line) item.line.parentNode.style.display = item.box.hidden ? 'none' : '';
    }
    position();
  }
  // Leave room for labels above and below the pins in shallow comparison and timeline maps.
  function viewHeight() {
    return height * Math.max(1, Math.min(1.45, 290 / root.clientHeight));
  }
  function world(e) {
    const r = root.getBoundingClientRect();
    return {x:Math.round(cx+((e.clientX-r.left)/r.width-.5)*width/scale),
            y:Math.round(cy+((e.clientY-r.top)/r.height-.5)*viewHeight()/scale)};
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
    const rect = root.getBoundingClientRect();
    cx -= x*width/scale/rect.width;
    cy -= y*viewHeight()/scale/rect.height;
    position();
  }

  function item(id, kind) {
    const box = document.createElement('div');
    box.className = `item ${kind}`;
    box.innerHTML = `<button class="pick"><strong></strong><small></small></button>
      <div class="fault" hidden><span></span><button></button></div>`;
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
    const pulse = document.createElementNS(svg.namespaceURI, 'line');
    pulse.classList.add('pulse');
    pulse.setAttribute('pathLength', '100');
    const wire = document.createElementNS(svg.namespaceURI, 'g');
    svg.append(wire);
    const hit = line.cloneNode();
    hit.classList.add('hit');
    const arrow = document.createElementNS(svg.namespaceURI, 'path');
    wire.append(line, pulse, hit, arrow);
    Object.assign(item(id, 'link'), { line, hit, arrow, pulse, link: l });
  }
  for (const n of s.nodes) item(n.id, 'node').point = n;

  function position() {
    const worldHeight = viewHeight();
    const sx = root.clientWidth * scale / width, sy = root.clientHeight * scale / worldHeight;
    const labels = [];
    const vertical = new Set();
    const dense = !neighborhood && s.nodes.length >= 10 && scale < 2;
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
        const dx = (b.x-a.x)*sx, dy = (b.y-a.y)*sy;
        if (Math.abs(dy) > Math.abs(dx)*2) {
          for (const [p,q] of [[a,b],[b,a]]) {
            const above = (p.y-cy)*sy < -root.clientHeight*.18;
            if (above === (q.y < p.y)) vertical.add(p.id);
          }
        }
        box.classList.toggle('steep', Math.abs(dy) > Math.abs(dx)*2);
        box.classList.toggle('level', Math.abs(dy) < Math.abs(dx)*.25);
        box.classList.toggle('rising', dx*dy < 0 && Math.abs(dy) >= Math.abs(dx)*.25);
        entry.angle = Math.atan2((b.y-a.y)*sy, (b.x-a.x)*sx)*180/Math.PI;
        for (const line of [entry.line, entry.hit, entry.pulse]) {
          line.setAttribute('x1', (a.x-cx)*sx + root.clientWidth/2);
          line.setAttribute('y1', (a.y-cy)*sy + root.clientHeight/2);
          line.setAttribute('x2', (b.x-cx)*sx + root.clientWidth/2);
          line.setAttribute('y2', (b.y-cy)*sy + root.clientHeight/2);
        }
      }
      const px = (x-cx)*sx, py = (y-cy)*sy;
      // Percent positions follow the dock immediately, before ResizeObserver redraws the wires.
      box.style.left = (50 + (x-cx)*100*scale/width) + '%';
      box.style.top = (50 + (y-cy)*100*scale/worldHeight) + '%';
      box.classList.toggle('upper', py < -root.clientHeight*.18);
      box.classList.toggle('east', px > root.clientWidth*.24);
      if (!point) {
        entry.arrow.style.transform = `translate(${px+root.clientWidth/2}px,${py+root.clientHeight/2}px) rotate(${entry.angle}deg) scale(var(--arrow))`;
      }
      if (point) box.classList.toggle('side', vertical.has(point.id));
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
    const route = new Map(), onPath = new Set(), detour = new Set();
    function step(a,b,primary) {
      const id = edge(a,b);
      route.set(id,a);
      if (primary && primary[primary.indexOf(a)+1] !== b) detour.add(id);
      onPath.add(a);
      onPath.add(b);
    }
    if (trace) {
      for (const e of trace.hops) if (e.kind === 'receive' || e.kind === 'duplicate') step(e.peer,e.node);
    } else if (frame) for (const f of flows) {
      const source = frame.nodes.get(f.source);
      const path = source?.status === 'running' ? source.tables[f.id]?.path || [] : [];
      const primary = source?.tables[f.id]?.paths?.[0];
      for (let i=1; i<path.length; i++) step(path[i-1],path[i],primary);
    }
    root.classList.toggle('monitor', !!frame);
    root.classList.toggle('following', !!trace);
    const scheduled = frame ? [...frame.faults.values()].filter(f => f.requested == null && f.end == null) : s.faults || [];
    // A brief echo of confirmed receipts, never a prediction of the next hop.
    const receipts = new Map();
    const live = frame?.summary.status === 'running' && !trace && !root.inert;
    if (live && lastLive != null && !reducedMotion.matches) {
      for (let i=frame.log.length-1; i>=0 && frame.log[i].t > lastLive; i--) {
        const e = frame.log[i];
        if (e.kind === 'receive' || e.kind === 'duplicate') receipts.set(edge(e.peer,e.node),e.peer);
      }
    }
    lastLive = live ? frame.at : null;
    for (const { id, box, pick, text, info, line, arrow, pulse, link, fault } of items) {
      const f = faults.find((a) => affects(a, id));
      const planned = !f && scheduled.some(a => affects(a,id));
      box.classList.toggle('scheduled',planned);
      pick.setAttribute('aria-pressed', Array.isArray(selection) ? selection.includes(id) : id === selection);
      if (link) {
        const open = frame?.connections.has(id);
        if (link.capacity && frame) {
          const count = (a,b) => frame.nodes.get(a).queues.get(b)?.length || 0;
          const slots = link.slots || 4;
          const depth = Math.max(count(link.a,link.b), count(link.b,link.a));
          box.classList.toggle('full',depth >= slots);
          if (box.dataset.depth !== String(depth)) {
            box.dataset.depth = depth;
            box.querySelector('.gauge')?.remove();
            box.insertAdjacentHTML('beforeend',gauge(depth,slots,slots));
          }
        } else if (box.dataset.depth != null) {
          box.querySelector('.gauge')?.remove();
          delete box.dataset.depth;
        }
        const down = frame && (!open || [link.a,link.b].some(n => frame.nodes.get(n).status === 'paused'));
        line.classList.toggle('offline', !!down);
        line.classList.toggle('emphasis', route.has(id));
        line.classList.toggle('incident', !!f);
        line.classList.toggle('planned',planned);
        line.classList.toggle('selected',selection === id);
        line.classList.toggle('hop',!!trace && route.has(id) && (route.get(id) === link.a ? link.b : link.a) === selection);
        line.dataset.fault = box.dataset.fault = f?.type || '';
        arrow.setAttribute('visibility',route.has(id) ? 'visible' : 'hidden');
        const sign = route.get(id) === link.b ? -1 : 1;
        arrow.setAttribute('d', `M${-4*sign} -5L${2*sign} 0L${-4*sign} 5` +
          (detour.has(id) ? `M${3*sign} -5L${9*sign} 0L${3*sign} 5` : ''));
        if (receipts.has(id) && !box.hidden && !down) {
          const offsets = receipts.get(id) === link.a ? [0,-94] : [-94,0];
          pulse.animate({strokeDashoffset:offsets, opacity:[0,1,1,0]}, 340);
        }
        text.textContent = `${link.ms} ms${link.capacity ? ' · '+link.capacity+tr('s_6') : ''}`;
        info.textContent = frame ? (open ? tr('tcp_connected') : tr('tcp_disconnected')) : '';
        pick.setAttribute('aria-label', `${link.a} – ${link.b} · ${text.textContent} ${info.textContent}`);
      } else {
        const n = frame?.nodes.get(id);
        const source = flows.some(f => f.source === id);
        const sink = !source && flows.some(f => f.destination === id);
        const role = source ? tr('source') : sink ? tr('destination_2') : tr('relay');
        const stop = n?.status === 'paused' || n?.status === 'exit';
        box.classList.toggle('terminal', source || sink);
        box.classList.toggle('source', source);
        box.classList.toggle('running', n?.status === 'running');
        box.classList.toggle('killed', n?.status === 'exit');
        box.classList.toggle('stopped', stop);
        box.classList.toggle('via', onPath.has(id));
        const index = trace?.steps?.findIndex(e => e.node === id) ?? -1;
        text.textContent = stop ? (n.status === 'paused' ? 'Ⅱ' : '×') : index >= 0 ? index : '';
        info.textContent = id;
        pick.setAttribute('aria-label', `${id} · ${error?.node === id ? tr('run_error') : n ? states[n.status] : role}`);
      }
      fault.hidden = !f;
      if (f) {
        fault.firstChild.textContent = kinds[f.type] + (f.duration ? tr('until_s_2', seconds(f.at+f.duration)) : '');
        fault.lastChild.hidden = !canClear || f.duration != null || f.type === 'partition';
        fault.lastChild.textContent = f.type === 'pause' ? tr('resume') : f.type === 'down' ? tr('restart') : tr('clear');
        fault.lastChild.onclick = () => clear(f.target);
        fault.lastChild.setAttribute('aria-label', `${id} ${fault.lastChild.textContent}`);
      }
    }
  }
  return { draw, position, fit, nearby, zoom, pan, world, disconnect:() => observer.disconnect() };
}
