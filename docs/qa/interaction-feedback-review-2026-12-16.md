What this change does:

The task sidebar gets a fixed footer action, and archive search uses the shared single-frame input. Dialogs stay centered while asynchronous content grows, macOS browser tools reflow during resizing, and mobile composer shortcuts move above the text input.

Looks good. Ship.

Checked the five production paths and their callers. The assumed load is one desktop host with several native WebViews and an encrypted mobile client. Existing button actions, source routing, search state, input callbacks and send behavior remain in use. No new dependency or component framework was added.

The sidebar footer remains outside the scrolling content. The search fix reuses SearchInput instead of adding another style override. Fixed inset and automatic margins center dialogs without a percentage translation, and dragged dialogs clear the opposite edges and margins. The global search and floating-dialog regression scripts pass.

The browser layout request adds an optional passthrough flag. Existing callers omit it and keep the default behavior. macOS uses the existing native input-region container, applies actual viewport bounds during drag, and removes the container when the browser closes. Mirror cards keep their existing behavior. Modal overlays continue to hide the live surface when required. Native checks confirm responsive reflow and constant font and element sizes while the resize shield is present.

Mobile uses compact 32px-wide, 44px-high shortcuts with a fixed 3px gap after the mode picker. Settings stay on the right. The original attachment, mention and command callbacks remain in use, and the mode label remains readable at 320px. Project or role selection has its own row when needed. Production mobile checks were rerun after the spacing change and cover layout, reference/command execution, queue admission, reconnect and restart, with no page errors.

Validation: 105 desktop test files and 700 tests pass; relevant type, lint, format, contract and architecture checks pass. Native dialog sampling records 64 frames across three opens, including the loading-to-content height change. Both desktop browser scripts and the production mobile flow pass.

Not checked: native live resize on Windows/Linux, physical phone installation, or a released signed client. Windows/Linux keep the previous resize fallback. No production release was performed.
