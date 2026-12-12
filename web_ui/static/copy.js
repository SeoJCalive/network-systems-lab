export const states = {
  draining: '남은 전송 처리 중', imported: '가져옴', skipped: '건너뜀',
  starting: '기동 중', running: '실행 중', paused: '일시 정지', exit: '종료',
  error: '실행 실패', stopped: '중지됨', finished: '완료', limit: '로그 한도 도달',
};

export const kinds = {}, modes = {}, catalog = {};
export function configure(data) {
  Object.assign(catalog, data);
  for (const [key, def] of Object.entries(data.modes)) modes[key] = def.label;
  for (const [key, def] of Object.entries(data.faults)) kinds[key] = def.label;
}

export const seconds = (t) => (t / 1000).toFixed(3);
export const pathText = (path) => path.join(' → ') || '경로 없음';
export const packetButton = (id, flow = '') => `<button class="packet-id" data-flow="${flow}" data-packet="${id}">${flow ? flow+' ' : ''}#${id}</button>`;
export const targetText = (target) => Array.isArray(target) ? target.join(', ') : target.replace(':', ' – ');

export function faultText(f) {
  const value = f.value ? ` ${f.value} ${catalog.faults[f.type].unit}` : '';
  return (f.ackOnly ? 'ACK ' : '') + kinds[f.type] + value;
}
