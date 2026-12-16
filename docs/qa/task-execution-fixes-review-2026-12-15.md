What this change does:

Tasks can select an actual agent model, keep their full instructions when started by dragging, and archive their execution conversation when deleted. Task details keep a stable width and a mounted conversation, and show Markdown and diagrams that follow the app theme. The change also reduces SQLite writer contention, adds bounded agent usage counters, and gives mobile clients cached reference and command suggestions with immediate queue placement.

Looks good. Ship.

Checked the connected task form, protocol, Rust persistence and dispatch, queue preparation, deletion and archival transaction, replay and recovery, message rendering, shared resize styles, mobile transport and rendering, telemetry validation and consumers. The assumed load is one local host with several WebViews, running agents and an encrypted mobile client reading and writing at the same time. No new scheduler or duplicate model picker was added.

The mobile review traced project scanning, catalog metadata, device and project cache keys, request coalescing, stale reads, explicit refresh, input selection, trusted command expansion, reference validation, and optimistic queue replacement. Suggestions carry no resource bodies, MCP credentials, or command prompts. Those stay on the host. Scanning uses the mobile project even when another project is open on the desktop. Cache size and reference count are bounded. A failed refresh keeps usable old suggestions, and a manual refresh also bypasses the host command cache.

The review found and resolved three concrete issues before this verdict: rendering a malformed historical loop command could throw; SVG styles were blocked by the native CSP; and the resize hit area drew a second border. The final checks cover safe display of old commands, readable SVG node styles, and a single visible panel boundary. Deletion rollback, command replay, model propagation and full task text have focused regression checks.

The mobile pass also fixed a refresh flag that stayed active after one click, blocked combinations that would drop resource references during computer coordination or background dispatch, and kept legacy hosts from hiding optimistic sends in an unsupported queue. The queue check delays actual host admission so the initial UI frame is observable. Diagram tests verify rounded nodes, readable labels, and live desktop theme changes without rebuilding SVG.

The production web run caught a platform difference in the text input ref. Web uses its DOM selection method; native uses the React Native method. The same helper now restores focus and cursor position for reference selection and both shortcut buttons. The final production run checks page errors as well as visible results. The theme check also covers text color so dark nodes cannot retain dark labels.

Validation includes the desktop TypeScript suite, the Rust library suite, the service tests, production type and architecture checks, a real Tauri window with controlled Codex/ACP child processes, and the production mobile web client connected through the encrypted relay. Native mobile resources were exported for iOS with the local renderer included.

Final results: 104 desktop test files and 683 tests pass; 903 Rust tests pass and 42 are ignored; 38 service tests pass and one is skipped. The desktop native run passes all 13 groups and the mobile run passes all 14 checks, both with no script errors. The native window was opened again for a visual check of the diagram and panel boundary. Physical mobile devices and paid CLI accounts remain outside this run.

Not checked: paid CLI accounts and installed signed builds on physical iOS or Android devices. Agent metrics need a matching server release. Production deployment is outside this change.
