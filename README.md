<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/masthead-mobile.png">
  <img width="100%" src="docs/assets/masthead.png" alt="Network Systems Lab — Local network sandbox for drawing and running networks in the browser. Independent Python process per node · 127.0.0.1 TCP">
</picture>

<div align="center">

**[Quick Start](#quick-start)** · [How It Runs](#how-it-runs) · [Examples](#examples) · [CLI](#cli)

<sub>English · [한국어](README.ko.md)</sub>

</div>

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/loop-mobile.gif">
  <img width="100%" src="docs/assets/loop.gif" alt="Pausing R1 in the Dual paths example, inspecting why Agent rerouted via R1B, and tracing packet #1 hop by hop">
</picture>

<div align="center">

Pause `R1` → reroute via `R1B` → trace packet `#1`

</div>

## Quick Start

**Windows 10/11 x64 · Desktop** — No Python installation needed.

1. Download `NetworkSystemsLab-0.1.0-windows-x64.zip` from the [v0.1.0 release](https://github.com/SeoJCalive/network-systems-lab/releases/tag/v0.1.0) (or the [latest release](https://github.com/SeoJCalive/network-systems-lab/releases/latest)) and extract the entire folder.
2. Keep `_internal` next to `NetworkSystemsLab.exe` and double-click the EXE. The window needs the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) and .NET Framework 4.6.2 or later.
3. Choose **Examples**, then **Run**. Open **Settings** at the top right to switch the language or adjust the UI scale. Closing the window stops the local server and its nodes.

The EXE is unsigned. Microsoft Defender SmartScreen or antivirus software may warn or block it. Verify the source before running; don't disable protection.

**Linux or Windows · Browser** — Python 3.10+ standard library only. Use `python` or `py -3` if your Windows installation has no `python3` command.

```bash
python3 -m web_ui.server --web-port 8080
```

Open `http://127.0.0.1:8080` in your browser. Edit the links between the three starter nodes (`S`, `A`, `T`) and click **Run**, or load a built-in topology from **Examples** at the top.

Both launch modes run the same local web server, lab engine, and workspace UI: the desktop app simply starts `web_ui.server` on a free `127.0.0.1` port inside a dedicated window and shuts it down on close. **Save** writes the topology, flows, and fault schedule to an editable `.network.json` experiment, and **Open** loads it in either mode. Export a trace from **Records** instead to replay what actually happened.

<details>
<summary>Build the Windows ZIP from source</summary>

Run in the repository root with 64-bit Python 3.14 on Windows:

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-windows.txt
.\.venv\Scripts\python.exe build_windows.py
```

The archive is `dist/NetworkSystemsLab-0.1.0-windows-x64.zip`. The browser and CLI do not need these packages.

</details>

## How It Runs

Clicking **Run** spawns a separate Python process with its own TCP port for each node and opens loopback TCP connections between neighbors. No worker processes or timers run until you start it.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/architecture-mobile.png">
  <img width="100%" src="docs/assets/architecture.png" alt="The web UI and CLI share the same controller, which manages per-node worker processes and stores run history in SQLite. Nodes S, A, and T communicate over 127.0.0.1 TCP sockets.">
</picture>

Pause suspends the entire node process (`NtSuspendProcess`/`NtResumeProcess` on Windows, `SIGSTOP`/`SIGCONT` on Linux). You can also kill and restart nodes, cut links, partition the network, or introduce latency, packet loss, and congestion, immediately or on a schedule.

Run history is shared across launch modes in `network-systems-lab/history.sqlite3` under `%LOCALAPPDATA%` on Windows or `$XDG_DATA_HOME` (default `~/.local/share`) on Linux. Language and UI scale preferences are stored in that same database in the desktop app, and in `localStorage` per browser profile in browser mode.

## Inside the Sandbox

### Two flows sharing a bottleneck

Place nodes on the canvas and wire them into any topology. Configure per-link propagation delay, capacity (packets/s), and per-direction queue size, then send traffic across multiple source–destination flows as single packets, bursts, or repeated sends.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/bottleneck-mobile.png">
  <img width="100%" src="docs/assets/bottleneck.png" alt="Running view of a 12 packets/s A–B link with the A → B queue at 4/4 and the reverse direction at 1/4">
</picture>

**`A → B` queue 4/4** — Two flows share a 12 packets/s link, filling the queue and dropping packets.

<details>
<summary>Choose which messages hit link limits and faults</summary>

For each link, you can scope capacity limits and faults to data and ACK packets only, or apply them to neighbor control traffic—such as heartbeats and route advertisements—as well.

</details>

### Tracing a rerouted packet

Select any running node or link to inspect its PID, TCP port, neighbor costs, routing rationale, and pending ACKs. Click a packet to highlight the exact path it traveled on the map.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/trace-mobile.png">
  <img width="100%" src="docs/assets/trace.png" alt="Packet #1 routed from Host through Agent, R1B, and R2B to Monitor, with per-hop receive timestamps">
</picture>

**Packet `#1`** — Follow per-hop receive timestamps and segment delays as the packet bypasses the paused `R1` over `R1B → R2B`.

### Comparing three routing modes under the same fault

Run fixed routing, distance-vector (DV), and link-state (LS) back to back with the same topology, flows, fault schedule, and seed. Runs align at `0 s` on the moment the fault takes effect, letting you compare route-switch timing and first post-fault delivery side by side.

<picture>
  <source media="(max-width: 700px)" srcset="docs/assets/three-mode-mobile.png">
  <img width="100%" src="docs/assets/three-mode.png" alt="Fixed routing, distance-vector, and link-state compared at 0.555 s after pausing R1; only link-state has switched to the lower path">
</picture>

**+0.555 s after pausing `R1`** — In this run, link-state finished rerouting in **550 ms**, while fixed routing and distance-vector had not switched yet.

<details>
<summary>Rewind past runs or replay under the same conditions</summary>

Every run is stored automatically in Python's built-in `sqlite3`. Scrub to any earlier timestamp to inspect the topology and routes at that moment without spawning workers, or copy a run—including manual sends and faults converted into a relative schedule—as the starting point for your next experiment.

You can also place any two runs side by side to compare per-flow send volume and unique delivery rate.

</details>

### Window-fitting layout and settings

The workspace fits the window without outer page scrolling: the header, toolbar, and bottom area keep fixed heights while the map fills the remaining space. Depending on the current view, the bottom area groups **Flow**, **Schedule**, **Hop history**, **Recent events**, and **Timeline · All events** into tabs. When the top bar narrows, lower-priority buttons shrink to icons and fold into the **More** (`⋯`) menu instead of wrapping to a second row.

Open **Settings** at the top right to change **Language** (`English`, `한국어`) immediately without reloading or set **UI scale** (`Auto`, `80%`, `90%`, `100%`, `110%`, `125%`). Above `1280×720`, the layout stretches to fill the window; below `1280×720`, the entire workspace scales down proportionally so everything stays on screen. Even when a larger manual scale is selected, zoom is capped to fit the window without page scroll.

![Settings — Network Systems Lab v0.1.0](docs/assets/settings.png)

<details>
<summary>Add a language</summary>

All UI, HTML, engine, event, and format strings for a language live in one JSON file under `web_ui/static/`:

1. Copy [`web_ui/static/en.json`](web_ui/static/en.json) to `web_ui/static/<code>.json` and translate the values under `ui`, `engine`, `events`, and `formats`, keeping placeholders such as `{0}` and `%(...)s` unchanged.
2. Add the language code with its display `name` and `locale` to [`web_ui/static/languages.json`](web_ui/static/languages.json).

Missing entries fall back to English, and the CLI accepts any registered code via `NSL_LANG=<code>`. Right-to-left (RTL) layouts are out of scope. Run `python3 -m unittest` to verify key completeness and placeholders, and `python3 tests/workspace_ui.py` (with Playwright Chromium) to check for clipping or overflow.

</details>

## Examples

Load any example from the Examples menu in the web UI or with `--example` in the CLI. Each opens as an editable copy.

| Example | What to observe |
| --- | --- |
| **Direct and alternate paths**<br>`triangle` | Rerouting and queue changes when congestion hits `A–T` on the faster two-hop `S–A–T` path versus direct `S–T` |
| **Shared bottleneck**<br>`bottleneck` | Two flows sending 10 packets/s each to `T1` and `T2` sharing a 12 packets/s `A–B` link |
| **Line topology**<br>`line` | Why delivered packets still trigger retries and duplicate suppression when only the final hop's ACKs are dropped |
| **Dual paths**<br>`dual` | How failure detection differs between pausing `R1` and cutting a link across two paths from `Host` to `Monitor` |

## CLI

[`main.py`](main.py) runs the same lab engine from the terminal. To run the [comparison scenario](scenarios/compare.json) across all three routing modes and save the trace to JSON:

```bash
python3 main.py scenarios/compare.json \
  --compare --output trace.json
```

<details>
<summary>Reopen saved traces · view all options</summary>

```bash
# Reopen a saved trace without spawning workers
python3 main.py --reopen trace.json

# List all CLI options (set NSL_LANG=ko for Korean output)
python3 main.py --help
```

</details>

<details>
<summary>Run tests</summary>

```bash
python3 -m unittest
node --test tests/test_trace.mjs
# UI and overflow checks across registered languages and test pseudo-locales (requires Playwright Chromium)
python3 tests/workspace_ui.py
```

`tests/workspace_ui.py` checks `1280×720`, `1024×600`, and `1920×1080` across every registered language plus two test-only pseudo-locales (expanded-length and short CJK).

</details>

<details>
<summary>Environment and scope</summary>

This is a local lab tool running on `127.0.0.1` on a single computer. Because it uses real OS scheduling and loopback TCP timing, measured latencies and switchover times can vary between identical runs.

Link latency, packet loss, congestion, and capacity limits are applied at the application message layer rather than via kernel packet manipulation. Multi-host setups, production IP routers, full RIP/OSPF implementations, and exactly-once delivery guarantees are out of scope.

</details>
