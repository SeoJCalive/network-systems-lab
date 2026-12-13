<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/ko/masthead-mobile.png">
  <img width="100%" src="docs/assets/ko/masthead.png" alt="Network Systems Lab — 브라우저에서 네트워크를 직접 그려 실행하는 로컬 네트워크 샌드박스. 노드마다 독립 Python 프로세스 · 127.0.0.1 TCP">
</picture>

<div align="center">

**[바로 실행하기](#바로-실행하기)**　·　[실행 구조](#실행-구조)　·　[예제](#준비된-예제)　·　[CLI](#터미널에서-실행하기)

<sub>[English](README.md) · 한국어</sub>

</div>

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/ko/loop-mobile.gif">
  <img width="100%" src="docs/assets/ko/loop.gif" alt="이중 경로 예제에서 R1을 일시 정지하고 Agent가 R1B로 우회한 이유와 패킷 #1의 홉별 기록을 확인하는 화면">
</picture>

<div align="center">

`R1` 일시 정지 → `R1B` 우회 → 패킷 `#1` 추적

</div>

## 바로 실행하기

**Windows 10/11 x64 · 데스크톱**　Python을 따로 설치할 필요가 없습니다.

1. [릴리스](https://github.com/SeoJCalive/network-systems-lab/releases)에 Windows 배포물이 올라오면 `NetworkSystemsLab-windows-x64.zip`을 받아 압축을 모두 풉니다.
2. `_internal` 폴더와 나란히 있는 `NetworkSystemsLab.exe`를 더블클릭합니다. 창을 열려면 [Microsoft Edge WebView2 런타임](https://developer.microsoft.com/microsoft-edge/webview2/)과 .NET Framework 4.6.2 이상이 필요합니다.
3. 상단에서 **한국어**를 선택하고 **예제 열기**로 망을 고른 뒤 **실행**을 누릅니다. 창을 닫으면 서버와 노드가 함께 종료됩니다.

서명되지 않은 실행 파일이라 Microsoft Defender SmartScreen이나 백신이 경고하거나 실행을 차단할 수 있습니다. 보호 기능을 끄지 말고 배포 출처를 먼저 확인하세요.

**Linux·Windows · 브라우저**　Python 3.10 이상이면 표준 라이브러리만으로 실행됩니다. Windows에 `python3` 명령이 없다면 `python`이나 `py -3`을 쓰세요.

```bash
python3 -m web_ui.server --web-port 8080
```

브라우저에서 `http://127.0.0.1:8080`을 엽니다. 첫 화면의 세 노드(`S`, `A`, `T`)를 잇는 선을 고쳐 바로 **실행**하거나, 상단 **예제 열기**에서 준비된 망을 불러올 수 있습니다.

두 방식 모두 같은 화면을 씁니다. **실험 저장**을 누르면 망·흐름·장애 일정이 `.network.json` 파일에 담깁니다. **실험 열기**로 불러와 조건을 바꿀 수 있습니다. 실제로 오간 패킷까지 다시 보려면 **실행 기록**에서 내보내세요.

<details>
<summary>소스에서 Windows 배포물 만들기</summary>

Windows에 64비트 Python 3.14를 설치하고 저장소 최상위 폴더에서 실행합니다.

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-windows.txt
.\.venv\Scripts\python.exe build_windows.py
```

결과 파일은 `dist/NetworkSystemsLab-windows-x64.zip`입니다. 브라우저와 CLI로 실행할 때는 이 패키지들이 필요 없습니다.

</details>

## 실행 구조

**실행**을 누르면 노드마다 독립 Python 프로세스와 TCP 포트가 할당되고 이웃 간 루프백 TCP 연결이 열립니다. 실행 전에는 프로세스도 타이머도 돌지 않습니다.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/ko/architecture-mobile.png">
  <img width="100%" src="docs/assets/ko/architecture.png" alt="웹 UI와 CLI가 같은 컨트롤러를 사용합니다. 컨트롤러는 노드별 워커 프로세스를 관리하고 실행 기록을 SQLite에 보관합니다. S, A, T는 127.0.0.1 TCP 소켓으로 통신합니다.">
</picture>

일시 정지는 노드 프로세스 전체를 멈춥니다. 정지·재개에 Windows는 `NtSuspendProcess`/`NtResumeProcess`, Linux는 `SIGSTOP`/`SIGCONT`를 씁니다. 강제 종료 후 재시작, 링크 단절, 망 분할, 지연·손실·혼잡도 즉시 걸거나 시간표로 예약할 수 있습니다.

실행 기록은 실행 방식에 관계없이 Windows의 `%LOCALAPPDATA%`, Linux의 `$XDG_DATA_HOME`(기본 `~/.local/share`) 아래 `network-systems-lab/history.sqlite3`에 함께 보관합니다.

## 샌드박스에서 해 볼 수 있는 일

### 두 흐름이 병목을 나눠 쓸 때

캔버스에 노드를 놓고 선을 이어 원하는 토폴로지를 만듭니다. 링크마다 전파 지연과 초당 처리 용량, 방향별 대기열 크기를 정하고, 서로 다른 출발·도착 흐름을 한 건·묶음·반복 전송으로 돌릴 수 있습니다.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/ko/bottleneck-mobile.png">
  <img width="100%" src="docs/assets/ko/bottleneck.png" alt="초당 12건짜리 A–B 링크에서 A → B 대기열은 4/4, 반대 방향은 1/4인 실행 화면">
</picture>

**`A → B` 대기열 4/4**　두 흐름이 초당 12건짜리 링크를 나눠 쓰며 대기열이 차고 패킷이 버려집니다.

<details>
<summary>링크 용량과 장애를 적용할 메시지 선택하기</summary>

링크의 용량과 장애를 데이터·ACK에만 적용할지, 하트비트와 경로 광고 같은 이웃 제어 메시지까지 함께 겪게 할지도 고를 수 있습니다.

</details>

### 패킷이 우회한 경로 따라가기

실행 중인 노드나 링크를 선택하면 PID와 TCP 포트, 이웃별 비용, 경로 선택 근거와 ACK 대기가 열립니다. 특정 패킷을 누르면 실제로 통과한 경로가 지도에 강조됩니다.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/ko/trace-mobile.png">
  <img width="100%" src="docs/assets/ko/trace.png" alt="패킷 #1이 Host에서 Agent, R1B, R2B를 거쳐 Monitor에 도착한 경로와 홉별 수신 시각">
</picture>

**패킷 `#1`**　`R1` 정지를 피해 `R1B → R2B`로 우회한 패킷의 홉별 수신 시각과 구간 지연을 따라갑니다.

### 같은 장애 조건에서 세 방식 비교하기

같은 망·흐름·장애 일정·시드에서 고정 경로, 거리 벡터(DV), 링크 상태(LS)를 차례로 실행합니다. 장애가 실제로 적용된 순간을 0초로 맞춰 경로 변경 시점과 장애 뒤 첫 도착을 나란히 비교합니다.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/ko/three-mode-mobile.png">
  <img width="100%" src="docs/assets/ko/three-mode.png" alt="R1 일시 정지 후 0.555초 시점의 고정 경로, 거리 벡터, 링크 상태 비교. 링크 상태만 아래쪽 경로로 전환한 모습">
</picture>

**`R1` 일시 정지 후 +0.555초**　이 실행에서 링크 상태는 **553 ms** 만에 우회를 마친 반면 고정 경로와 거리 벡터는 아직 바뀌지 않았습니다.

<details>
<summary>기록을 되감거나 같은 조건으로 다시 실행하기</summary>

실행 기록은 내장 `sqlite3`에 자동 보관됩니다. 워커를 다시 띄우지 않고도 과거 시점을 짚어 당시 망 상태와 경로를 되감아 보거나, 수동으로 넣은 전송과 장애까지 상대 시각 일정으로 복사해 다음 실험을 이어 갈 수 있습니다.

두 실행 기록을 좌우에 놓고 흐름별 발송량과 고유 도착률 차이를 함께 볼 수 있습니다.

</details>

## 준비된 예제

웹 UI의 **예제 열기**나 CLI의 `--example`로 불러옵니다. 모두 복사해서 구조를 바꿔 볼 수 있습니다.

| 예제 | 무엇을 보기 좋은가 |
| --- | --- |
| **직통과 경유**<br>`triangle` | `S–T`와 빠른 두 홉 `S–A–T` 중 `A–T`에 혼잡을 걸었을 때의 우회와 대기열 변화 |
| **병목<br>나눠 쓰기**<br>`bottleneck` | `T1`, `T2`로 초당 10건씩 보내는 두 흐름이 초당 12건짜리 `A–B`를 나눠 쓰는 과정 |
| **직선 중계**<br>`line` | 마지막 홉의 ACK만 사라질 때 도착했는데도 재전송과 중복 억제가 일어나는 이유 |
| **원본<br>이중 경로**<br>`dual` | `Host`에서 `Monitor`까지 두 경로가 있을 때 `R1` 정지와 링크 단절의 감지 차이 |

## 터미널에서 실행하기

웹 UI와 같은 실험 엔진을 [`main.py`](main.py)로 돌릴 수 있습니다. [비교 시나리오](scenarios/compare.json)를 세 방식으로 실행하고 JSON으로 남깁니다.

```bash
python3 main.py scenarios/compare.json \
  --compare --output trace.json
```

<details>
<summary>저장한 실행 기록 다시 열기 · 전체 옵션 보기</summary>

```bash
# 저장한 실행 기록을 워커 없이 다시 열기
python3 main.py --reopen trace.json

# 전체 옵션 보기
python3 main.py --help
```

</details>

<details>
<summary>테스트 실행</summary>

```bash
python3 -m unittest
node --test tests/test_trace.mjs
```

</details>

<details>
<summary>동작 환경과 전제</summary>

컴퓨터 한 대의 `127.0.0.1`에서 동작하는 로컬 실험 도구입니다. 실제 OS 스케줄링과 TCP 타이밍을 그대로 쓰기 때문에 같은 조건으로 다시 돌려도 지연이나 전환 시각은 달라질 수 있습니다.

링크의 지연·손실·혼잡·용량은 커널 패킷 조작이 아니라 애플리케이션 메시지 계층에서 적용합니다. 다중 호스트 운영이나 상용 IP 라우터·RIP/OSPF 전체 규격 구현, 정확히 한 번 전달 보장은 다루지 않습니다.

</details>
