export const states = {
  starting: '기동 중', running: '실행 중', paused: '일시 정지', exit: '종료',
  error: '실행 실패', stopped: '중지됨', finished: '완료', limit: '로그 한도 도달',
};

export const kinds = {
  pause: '일시 정지', down: '강제 종료', cut: '단절', latency: '지연 추가',
  loss: '손실', congestion: '혼잡',
};

export function faultText(f) {
  const value = f.value ? ` ${f.value}${f.type === 'loss' ? '%' : ' ms'}` : '';
  return (f.ackOnly ? 'ACK ' : '') + kinds[f.type] + value;
}
