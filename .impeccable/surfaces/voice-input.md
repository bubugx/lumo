# Voice input extension
Mode: Operate. The existing conversation draft is the single text model. A composer microphone sits beside the existing send action. Recognition updates that draft directly. A global shortcut opens keyboard-first quick input; recording begins only when the microphone is clicked.

## Direction contract
THESIS: Spoken and typed input share one draft and the existing submit path, with no extra transcript/insert step.
OWN-WORLD: Existing Lumo neutral controls and typography. A restrained dark system window stays legible over arbitrary desktop content. A thin violet/cyan edge responds only to real audio level.
STORY: Dictate directly into the current composer, or summon a compact input from the desktop. Edit, click Send, or pause and say the standalone command “确认发送” (also “Lumo，发送”). Final recognition precedes submission; ordinary silence does not send.
FIRST VIEWPORT: Main composer retains just the microphone beside send. macOS opens below its actual screen safe area, visually joined to the notch with a brief top-center reveal. The compact floating surface has one textarea and exactly two buttons, microphone and send. Windows places the same controls at bottom center.
FORM: seed: none (pinned), user specified “语音输入的内容文字直接进去回话框…不用新增…预期也是一个输入框和一个语音识别和发送的按钮”.
FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"

Partial results replace only the owned dictation span. Manual edits inside that span stop dictation and preserve the edit. Send commands require an exact separate utterance and remain pending until final ASR text; final revisions can withdraw the command. Cancellation invalidates the generation while preserving text already written. Submission reuses the target composer's attachment/reference and acceptance handling.

## Compact background refinement

User pins this surface as lightweight, small and neon rather than a full client composer. Native frame is 420×220 logical pixels; visible body is 396 pixels wide, about 83 pixels high without a notch and 111 with the illustrated 32-pixel safe area. Input starts at one line and grows to at most three, then scrolls.

Motion thesis: one cyan/violet rim traces the listening state. A single bounded 520×520 conic-gradient layer rotates by transform over 3.6 seconds, with rim opacity following microphone level. Idle remains static; hidden and reduced-motion surfaces stop the loop. The existing short notch reveal continues using shared timing. Text and controls never wait for motion.

## Notch continuity and clean failure feedback

The user requests a more expressive, smoother popup and an exact black match to the hardware area. Surface material is opaque #000, with no tinted backdrop blur. The connection area above the controls has no colored rim. The authored shape opens from the hardware footprint over 520ms; content follows over 380ms with a 70ms lead-in. Exit retracts over 220ms. WAAPI snapshots the visible clip and content before reversal, so interrupted opening/closing continues from the visible shape. Native hide is delayed 280ms only for presentation and invalidated by a new state. Reduced motion immediately presents or dismisses the surface.

No error paragraph appears below the quick input. Failures preserve text and retain the existing neutral recovery caption; detailed reasons use the app's existing notification route. This applies before submission and after a failed send.
