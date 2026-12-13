// English is the default, independent of the browser's locale.
export let language = 'en';
export const locale = () => language === 'ko' ? 'ko-KR' : 'en-US';

export function tr(en, ko, ...values) {
  const text = language === 'ko' ? ko : en;
  return values.length ? text.replace(/\{(\d+)\}/g, (_, i) => values[i]) : text;
}

export function labels(entries) {
  const result = {};
  for (const [key, [en, ko]] of Object.entries(entries)) {
    Object.defineProperty(result, key, { enumerable: true, get: () => tr(en, ko) });
  }
  return result;
}

// Only bind source HTML nodes. Live values, IDs, and imported text are not translated here.
const korean = {
  "Language": "언어",
  "New": "새 망",
  "Open": "실험 열기",
  "Save": "실험 저장",
  "Views": "화면",
  "Back to map": "지도로 돌아가기",
  "New network": "새 망",
  "Examples ▾": "예제 열기 ▾",
  "Open experiment": "실험 열기",
  "Save experiment": "실험 저장",
  "Copy settings": "조건 복사",
  "Loading map…": "지도를 불러오는 중…",
  "Run": "실행",
  "Back to live": "실시간으로",
  "Edit draft": "초안 편집",
  "Records ›": "실행 기록 ›",
  "Compare": "비교",
  "Network editor": "망 그리기",
  "+ Node": "+ 노드",
  "Link": "연결",
  "Undo": "되돌리기",
  "Auto layout": "자동 배치",
  "Partition": "망 분할",
  "Find on map": "지도에서 찾기",
  "Show nearby nodes": "선택 주변만 보기",
  "Network topology": "네트워크 망",
  "All packets": "전체 패킷",
  "Fit map": "전체 맞춤",
  "Zoom out": "축소",
  "Zoom in": "확대",
  "Flow and network settings": "흐름과 망 설정",
  "Close": "닫기",
  "Flow settings": "흐름 설정",
  "+ Flow": "+ 흐름",
  "Delete": "삭제",
  "Source": "출발",
  "Destination": "도착",
  "Transmission": "전송",
  "Manual": "수동",
  "Single": "한 건",
  "Batch": "묶음",
  "Repeat": "반복",
  "Start": "시작",
  "s": "초",
  "Stop": "중단",
  "Manual stop": "수동 중지",
  "Interval": "간격",
  "packets": "건",
  "Routing": "경로 선택",
  "Retransmission": "재전송 방식",
  "End": "종료",
  "ACKs and retransmission": "수신 확인(ACK)과 재전송",
  "This flow only": "이 흐름만",
  "Max retries": "최대 재전송",
  "retries": "회",
  "runs": "회",
  "ACK wait": "응답 대기",
  "Restart · Seed · Record limit": "재시작 · 난수 · 기록 한도",
  "On restart": "재시작 시",
  "Keep processed IDs": "처리한 번호 유지",
  "Clear processed IDs": "처리한 번호 삭제",
  "Random seed": "난수 시작값",
  "Auto-stop limit": "자동 중지 한도",
  "Run and compare three methods": "세 방식으로 실행·비교",
  "Clear selection": "선택 닫기",
  "Name": "이름",
  "Pin position": "위치 고정",
  "Delay": "지연",
  "Capacity": "용량",
  "Unlimited": "무제한",
  "frames/s": "프레임/초",
  "Queue size": "대기열 크기",
  "slots": "칸",
  "Capacity and faults": "용량 · 장애",
  "Data and ACKs only": "데이터·ACK만",
  "Include neighbor control messages": "이웃 제어 메시지도 포함",
  "Process details ›": "프로세스 상세 ›",
  "Inject fault ▾": "장애 주입 ▾",
  "Fault": "장애",
  "When to apply": "적용 시점",
  "Now": "즉시",
  "Scheduled": "예약",
  "Apply now": "지금 적용",
  "Drop ACKs only": "ACK만 손실",
  "Block direction": "차단 방향",
  "Duration": "기간",
  "Open bottleneck example": "병목 예제 열기",
  "Packet sending": "패킷 전송",
  "Flow": "흐름",
  "Send mode": "전송 방식",
  "Batch size": "묶음 크기",
  "Repeat interval": "반복 간격",
  "ms intervals": "ms마다",
  "Send": "보내기",
  "Schedule": "일정",
  "Schedule send": "전송 예약",
  "Schedule fault": "장애 예약",
  "Hop history": "홉별 기록",
  "‹ Previous hop": "‹ 이전 홉",
  "Next hop ›": "다음 홉 ›",
  "Run time": "실행 시간",
  "Map time": "지도 시각",
  "Recent events": "최근 사건",
  "Timeline · All events ›": "시간축 · 전체 사건 ›",
  "Timeline": "시간축",
  "Dashed: scheduled": "점선 예약",
  "Solid: applied": "실선 적용",
  "Drag to zoom": "드래그 확대",
  "Pan": "이동",
  "Fit all": "전체 보기",
  "Previous fault": "이전 장애",
  "Next fault": "다음 장애",
  "Copy range": "구간 복사",
  "Observed time": "관측 시각",
  "Event log": "이벤트",
  "Events": "사건",
  "Run records": "실행 기록",
  "Cancel": "취소",
  "Compare three methods": "세 방식 비교",
  "Compare by": "비교 대상",
  "Routing method": "경로 선택 방식",
  "Send interval": "전송 간격",
  "Runs per method": "방식별 반복",
  "Start comparison": "비교 실행",
  "Compare two saved runs": "저장한 기록 두 개 비교",
};
const bindings = [];

export function bindStaticCopy(root) {
  const bind = (source, write) => {
    const key = source.trim();
    if (Object.hasOwn(korean, key)) bindings.push([source, source.replace(key, korean[key]), write]);
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    bind(node.data, text => { node.data = text; });
  }
  for (const attr of ['aria-label', 'title', 'placeholder']) {
    for (const node of root.querySelectorAll(`[${attr}]`)) {
      bind(node.getAttribute(attr), text => node.setAttribute(attr, text));
    }
  }
}

export function setLanguage(next) {
  language = next === 'ko' ? 'ko' : 'en';
  if (typeof document === 'undefined') return;
  document.documentElement.lang = language;
  for (const [en, ko, write] of bindings) write(tr(en, ko));
}
