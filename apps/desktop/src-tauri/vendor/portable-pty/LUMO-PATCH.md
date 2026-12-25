# Local portable-pty 0.9.0 correction

Source: crates.io portable-pty 0.9.0 (WezTerm, MIT; original license retained).

`src/win/mod.rs` corrects the inverted `TerminateProcess` BOOL handling in
`WinChild` and `WinChildKiller`, propagates real termination errors, and accepts
an already exited process after checking its actual process handle. Previously
closing a live Windows terminal reported "The operation completed successfully"
as an error, while a real failure could be reported as success.

Application Windows tests exercise real ConPTY child termination and repeated
close; the actual WebView2 installation acceptance also opens, writes to and
closes the production terminal component. No Unix implementation is changed.

`src/win/psuedocon.rs` omits `PSEUDOCONSOLE_INHERIT_CURSOR`. Lumo starts a
new screen buffer for each ConPTY. Background commands and login shims can
start before an xterm viewer is attached, so there may be no terminal to
answer the initial cursor-position query. Resize and input flags are unchanged.
