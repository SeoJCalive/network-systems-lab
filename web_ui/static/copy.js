import { labels, tr } from './language.js';
export const states = labels({
  draining: 'draining', imported: 'imported', skipped: 'skipped',
  starting: 'starting', running: 'running', paused: 'paused', exit: 'exited',
  error: 'run_failed', stopped: 'stopped', finished: 'finished', limit: 'record_limit_reached',
});

export const kinds = {}, modes = {}, catalog = {};
export function configure(data) {
  Object.assign(catalog, data);
  for (const [key, def] of Object.entries(data.modes)) modes[key] = def.label;
  for (const [key, def] of Object.entries(data.faults)) kinds[key] = def.label;
}

export const seconds = (t) => (t / 1000).toFixed(3);
// Decorative only: the adjacent text always carries the exact value and units.
export function gauge(value, total, divisions = 0) {
  if (value == null || !total) return '';
  const fill = Math.min(1, Math.max(0, value / total));
  const steps = divisions && divisions <= 12 ? `;--step:${100/divisions}%` : '';
  return `<i class="gauge" aria-hidden="true" style="--fill:${fill*100}%${steps}"></i>`;
}
export const pathText = (path) => path.join(' → ') || tr('no_route');
// Reuse the same routing and acknowledgement symbols on the bench and in review.
export function symbol(key) {
  const paths = {
    fixed:'M2 12H7V5H16M13 2L16 5L13 8',
    dv:'M2 9H8L15 3M8 9L15 15M11 3H15V7M11 15H15V11',
    ls:'M3 4H15V14H3ZM3 4L15 14M3 14L15 4',
    none:'M2 9H16M12 5L16 9L12 13',
    hop:'M1 8L4 11L9 5M9 10L12 13L17 7',
    end:'M2 8L7 13L16 4',
  };
  return `<svg class="symbol" aria-hidden="true" viewBox="0 0 18 18"><path d="${paths[key]}"/></svg>`;
}
export const packetButton = (id, flow = '') => `<button class="packet-id" data-flow="${flow}" data-packet="${id}">${flow ? flow+' ' : ''}#${id}</button>`;
export const targetText = (target) => Array.isArray(target) ? target.join(', ') : target.replace(':', ' – ');

export function faultText(f) {
  const value = f.value ? ` ${f.value} ${catalog.faults[f.type].unit}` : '';
  const direction = f.sender ? ` ${f.sender} → ${f.target.split(':').find(n => n !== f.sender)}` : '';
  const o = f.observed;
  const observed = !o ? '' : o.low != null ? tr('observed_ms', o.low, o.high)
    : ` · ${o.taken}/${o.trials} ${direction ? tr('blocked') : `(${(o.taken*100/o.trials).toFixed(1)} %)`}`;
  return (f.ackOnly ? 'ACK ' : '') + kinds[f.type] + direction + value + observed;
}
