export const states = {
  draining: '남은 전송 처리 중', imported: '가져옴', skipped: '건너뜀',
  starting: '기동 중', running: '실행 중', paused: '일시 정지', exit: '종료',
  error: '실행 실패', stopped: '중지됨', finished: '완료', limit: '로그 한도 도달',
};

export const kinds = {
  pause: '일시 정지', down: '강제 종료', cut: '단절', latency: '지연 추가',
  loss: '손실', congestion: '혼잡', partition: '망 분할',
};

export const seconds = (t) => (t / 1000).toFixed(3);
export const pathText = (path) => path.join(' → ') || '경로 없음';
export const packetButton = (id) => `<button class="packet-id" data-packet="${id}">#${id}</button>`;
export const targetText = (target) => Array.isArray(target) ? target.join(', ') : target.replace(':', ' – ');

export function faultText(f) {
  const value = f.value ? ` ${f.value}${f.type === 'loss' ? '%' : ' ms'}` : '';
  return (f.ackOnly ? 'ACK ' : '') + kinds[f.type] + value;
}
