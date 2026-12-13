// node --test tests/test_trace.mjs (no packages required)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeFaults, observe as decode, packetTrace } from '../web_ui/static/trace.js';
import { execFileSync } from 'node:child_process';
import { setLanguage } from '../web_ui/static/language.js';
import { eventList } from '../web_ui/static/timeline.js';

const scenario = {
  source: 'S', sink: 'T',
  nodes: ['S', 'A', 'T'].map((id) => ({ id })),
  links: [{ a: 'S', b: 'T' }, { a: 'S', b: 'A' }, { a: 'A', b: 'T' }],
};
const summary = { key: 'run', elapsed: 1000, send: 999, retry: 999, deliver: 999 };
const event = (t, node, kind, data = {}) => ({ t, node, kind, ...data });
const fault = { fid: 1, type: 'loss', target: 'A:T', at: 24, duration: 400 };
const events = [
  event(0, 'S', 'ready', { pid: 81, port: 8123 }),
  event(0, 'S', 'open', { peer: 'A' }),
  event(1, 'S', 'table', { costs: { A: 20 }, path: ['S', 'A', 'T'] }),
  event(3, '', 'plan', { fault }),
  event(5, 'S', 'send', { id: 1 }),
  event(6, 'S', 'pending', { id: 1, peer: 'A' }),
  event(6, 'S', 'queue', { peer: 'A', slots: [{ id: 1, frame: 'DATA' }] }),
  event(7, 'S', 'queue', { peer: 'A', slots: [] }),
  event(10, 'S', 'tx', { id: 1, frame: 'DATA', peer: 'A' }),
  event(11, 'A', 'receive', { id: 1, peer: 'S' }),
  event(16, 'S', 'settled', { id: 1 }),
  event(25, '', 'fault', { fault }),
  event(30, '', 'applied', { fault }),
  event(35, 'T', 'receive', { id: 1, peer: 'A' }),
  event(35, 'T', 'deliver', { id: 1, path: ['S', 'A', 'T'], ms: 30 }),
  event(40, 'T', 'drop', { id: 1, frame: 'ACK', reason: 'loss', peer: 'A' }),
  event(41, 'S', 'send', { id: 2 }),
  event(50, 'S', 'pause'),
  event(310, 'A', 'retry', { id: 1, attempt: 1 }),
  event(330, 'T', 'duplicate', { id: 1, peer: 'A' }),
  event(430, '', 'restore', { fault }),
  event(450, 'S', 'resume'),
  event(460, 'S', 'route', { path: ['S', 'T'] }),
  event(470, 'S', 'drop', { id: 2, peer: 'T', reason: 'overflow' }),
];
const batch = (events) => ({ scenario, summary, events });

// Production replay now lives in SQLite. Feed the same incremental fixtures through it.
const snapshots = new WeakMap();
function atTime(frame, at) {
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const view = decode(JSON.parse(execFileSync(python, ['-c', `
import sys, json
from nw_sim.history import History
s = json.load(sys.stdin)
h = History(':memory:')
log = h.create(s['scenario'], dict(s['summary'], mode='dv'))
for e in s['events']:
    if e['kind'] == 'table': e['offers'] = {}
    log.append(e)
v = h.view('run', s['at'])
v['arrivals'] = h.points('run', 0, s['at'])
print(json.dumps(v))
`], {input: JSON.stringify({...snapshots.get(frame), at})})));
  return view;
}
function observe(frame, batch) {
  frame ??= {};
  snapshots.set(frame, {...batch, events:[...(snapshots.get(frame)?.events || []), ...batch.events]});
  return Object.assign(frame, atTime(frame, batch.summary.elapsed));
}

test('trace follows received DATA, not a route, TCP write, loss or another ID', () => {
  const live = observe(null, batch(events));
  assert.deepEqual([...packetTrace(atTime(live, 10), 1).links], []);
  assert.deepEqual([...packetTrace(atTime(live, 34), 1).links], ['A:S']);
  const trace = packetTrace(live, 1);
  assert.deepEqual([...trace.links], ['A:S', 'A:T']);
  assert.deepEqual(trace.hops.map((e) => e.kind), ['send', 'receive', 'receive', 'deliver', 'drop', 'retry', 'duplicate']);
  assert.deepEqual([...packetTrace(live, 2).links], []);
  assert.equal(live.nodes.get('S').overflow.get('T'), 1);
  assert.deepEqual(live.nodes.get('T').seen, [1]);
});

test('one inclusive cursor for route, traffic, queues, ACKs, faults, pause and counts while live advances', () => {
  const live = observe(null, batch(events.slice(0, 18)));
  const early = atTime(live, 6);
  const paused = atTime(live, 50);
  observe(live, batch(events.slice(18)));
  assert.deepEqual([early.counts.send, early.counts.deliver, early.counts.retry], [1, 0, 0]);
  assert.equal(early.nodes.get('S').queues.get('A')[0].id, 1);
  assert.equal(early.nodes.get('S').pending.get('1').peer, 'A');
  assert.equal(early.links.get('A:S').S.DATA, 0);
  assert.equal(early.arrivals.length, 0);
  assert.equal(activeFaults(early).length, 0);
  assert.equal(activeFaults(atTime(live, 26))[0].start, undefined);
  assert.equal(activeFaults(paused)[0].start, 30);
  assert.equal(activeFaults(live).length, 0);
  assert.equal(atTime(live, 35).counts.deliver, 1);
  assert.deepEqual([paused.counts.send, paused.counts.deliver, paused.counts.retry], [2, 1, 0]);
  assert.deepEqual(paused.nodes.get('S').path, ['S', 'A', 'T']);
  assert.equal(paused.nodes.get('S').last, 41);
  assert.equal(paused.nodes.get('S').status, 'paused');
  assert.equal(paused.connections.has('A:S'), true);
  assert.equal(paused.links.get('A:S').S.DATA, 1);
  assert.equal(paused.nodes.get('S').pending.size, 0);
  assert.deepEqual(live.nodes.get('S').path, ['S', 'T']);
  assert.equal(live.counts.retry, 1);
  assert.deepEqual(atTime(live, 6), early);
  assert.deepEqual(atTime(live, 50), paused);
  observe(live, batch([event(480, 'S', 'exit'), event(530, 'S', 'ready', { pid: 101, port: 8123 })]));
  assert.deepEqual(live.nodes.get('S').seen, []);
  assert.deepEqual(live.nodes.get('S').path, []);
  assert.equal(live.nodes.get('S').table, undefined);
  assert.equal(live.connections.size, 0);
  assert.equal(atTime(live, 450).nodes.get('S').pid, 81);
});

test('a stored packet event renders in English by default and switches without changing replay data', () => {
  const view = observe(null, batch(events));
  const trace = packetTrace(view, 1);
  const eventTitle = {textContent: ''};
  const eventListNode = {dataset: {}, classList: {toggle() {}}, innerHTML: ''};
  globalThis.document = {documentElement: {}, getElementById: id => id === 'eventTitle' ? eventTitle : eventListNode};
  try {
    eventList(view, trace, 80);
    assert.match(eventTitle.textContent, /Trace.*#1/);
    assert.match(eventListNode.innerHTML, /Arrived · 30 ms/);
    setLanguage('ko');
    eventList(view, trace, 80);
    assert.match(eventTitle.textContent, /#1 추적/);
    assert.match(eventListNode.innerHTML, /도착 · 30 ms/);
    assert.equal(trace.delivery.kind, 'deliver');
    assert.equal(trace.delivery.ms, 30);
  } finally {
    delete globalThis.document;
    setLanguage('en');
  }
});
