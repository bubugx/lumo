# Freefall attribution

Reference: https://github.com/walidboulanouar/freefall

Original reference: `736c8378bb37fabd003f4554ce3ec6a4c71f6af8` (2026-12-16).

Additional adaptation: `bubugx/freefall:perf/ax-tree-reads` at `ed5d62e4191ac7405cc190a564e214dd9a5dcfba`, based on upstream `e369e3ecf6733df6e6de389d2050f487c8f361cf` ([upstream PR #940](https://github.com/walidboulanouar/freefall/pull/940)). This ports typed geometry, position-preserving batch error handling and fresh execution checks into Lumo's existing batched Rust reader. The Swift planner and element-path protocol are not imported.

Previous upstream audit: `30085234f8fe4fee8a42e2bc31a25843f294ed7a` (2026-12-16), including `src/freefall/safety/acting.py` and `src/freefall/act/focus.py`. Lumo adapts the per-user, run-scoped input lease, confirms foreground activation before legacy input, and uses native LaunchServices after an explicit activation is accepted but does not become foreground. Read-only inspection remains available while another run owns input, and an inspection error does not terminate the Agent turn. Freefall-specific CLI, planner, Windows MSI and drawing changes are not imported into Lumo's distinct runtime.

Initial audit in this round: `df37774d3d7c7da9dc87eb2af8f74bdb2ba6e594` (2026-12-16). Changes since `3008523` include `3072660`, `6066e57`, `4367cb8` and `df37774`. Lumo adapts `app/Sources/FreefallClient/SecureFieldMask.swift`: fresh focused-field classification, bounded front-application password geometry scanning and opaque masks before PNG encoding. Unknown focused roles, missing Accessibility trust, an unlocated known password field or a timed-out probe withhold the image. The Lumo adaptation does not import the upstream permission/geometry TTL caches or mutate a target application's AXManualAccessibility setting. Its bounded scan covers controls reported through Accessibility in the front application, not every password in every visible application.

Frame-provider allowlists, mutual brain ownership proof, Private Drive and Python gate/planner changes are specific to Freefall's network/runtime and are not copied into Lumo. Lumo retains its own live bearer/run binding checks and process-targeted keyboard events. No new AX tree performance changes appear in this upstream range; the reduced snapshot copies and raw JSON gateway transport are Lumo-specific changes.

Final pinned upstream audit: `2c67a77efcbe2b9241bc88e3819b78595f016530` (2026-12-16), verified through the GitHub commit/compare API. Lumo additionally refuses macOS session/system chords before posting process-targeted keyboard events, validates an entire batch before its first mutation, and adapts the browser password focus repair: timed focus queries through the focused application, nested web-area focus, caret text-marker resolution, secure-parent recognition and withholding frames for unknown/empty web pages. An unresolved page is checked afresh under a 1500-node/300ms budget; failures, passwords and scan limits withhold the one-shot screenshot. Lumo has no stream page cache or held-key/type command state. Its AX text fill does not type characters while software-held command/control keys remain down. Freefall Live-mode, Python command gate and Windows packaging changes remain specific to the upstream runtime.

Latest audited upstream: `4ddb9ab5ba59b7576f63ae4d8a7423344bd25bee` (2026-12-17), including `4fbea32` and `9f629e4`, verified against the GitHub compare API. Lumo adapts the `SecureFieldMask.swift` fixes for self-capture (public #1280) and safe foreground fallback (public #1217). Reads of Lumo's own AX tree run on the main thread; other applications retain a bounded single worker. Whole-screen capture confirms the system-reported focus owner before and after capture. An explicit AX cannot-complete error retains Lumo's existing fresh direct-PID scan. The upstream window-order fallback was evaluated and not retained: macOS 14 on the test machine permanently reports full-screen Notification Center placeholder windows above ordinary apps, so the fallback blocked valid captures even with the UI closed. No process-name or placeholder-memory heuristic was added to bypass that check. Secure Input with no confirmed focused password field withholds the image. The existing missing-focus, opaque-page, bounded-scan and pre-encoding mask checks remain.

Lumo takes one-shot screenshots and has no Freefall frame stream/ring, so the quiet-stream watchdog and frame-hold generations do not have a corresponding runtime here; a screenshot failure does not queue or replay an action. Lumo has no Freefall Return-to-confirm pill, held-key executor, speech/STT planner, Windows Drive typing path or AXManualAccessibility mutation ledger. Those upstream changes are recorded as architecture-specific, rather than copied as unused code. Lumo retains its existing run-bound tool authorization, current target/PID checks, batch-stop receipts and input lease. No new permission, geometry or AX-result TTL is introduced.

Local regression fix from the integration tests: a screenshot scan can leave an explicit 80 ms timeout on a child AX element; setting the application's 250 ms timeout does not replace that element's setting. The input path now restores the existing 250 ms budget on the verified mutation target before one click or fill. It does not lengthen the scan budget or retry input. Screenshot-then-click checks cover both backends with independent application callback counts.

Lumo adapts the design of `app/Sources/FreefallClient/Elements.swift`, `AX.swift` and `FreefallCore/ElementTable.swift`: bounded element walks, secure subtree pruning, target identity checks, background process operations and ordered commands. The implementation is Rust in the Lumo host, not the proprietary OpenAI Skydive binary. Original license follows.

Upstream audited through `67d375713405aab12cea4bc5eadab121d822af71`. Lumo adds an explicit background application-open receipt with the resolved PID and an observation hint, adapting Freefall's background-open feedback. Application-window capture uses the upstream ScreenCaptureKit scope design with Lumo's own one-shot window ownership and AX masking checks.

MIT License

Copyright (c) 2026 Freefall contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
