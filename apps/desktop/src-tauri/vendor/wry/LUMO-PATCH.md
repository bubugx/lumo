# Local Wry 0.57.1 patch

Upstream: Tauri Wry 0.57.1, under the included MIT / Apache-2.0 licenses.

`src/wkwebview/download.rs` handles absent WebKit original requests and URLs in the download destination, completion and failure callbacks. The destination callback declines safely and completes exactly once instead of unwrapping across the Objective-C boundary. This follows a Lumo macOS SIGABRT report on the WebKit download-destination path.

`build.rs` declares the upstream `macos_12_unavailable` cfg for Cargo's cfg checking.

The `main`, `pet`, and `voice` webviews use Lumo's context menus. External browser and plugin views retain the platform menus.

Remove the local Cargo patch when an upstream release includes equivalent handling and has passed Lumo's HTTP/Blob download, view-close, and context-menu regression checks.
