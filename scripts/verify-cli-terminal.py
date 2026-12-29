import os
import select
import sys
import time


def posix_session(args, steps):
    import pty

    pid, terminal = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm"
        os.execv(args[0], args)

    transcript = b""
    pending = b""
    reaped = False
    try:
        for keys, expected in steps:
            if keys:
                os.write(terminal, keys)
            deadline = time.monotonic() + 20
            while expected not in pending:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([terminal], [], [], remaining)[0]:
                    raise AssertionError(f"Missing {expected!r}")
                chunk = os.read(terminal, 8192)
                if not chunk:
                    raise AssertionError(f"Terminal closed before {expected!r}")
                pending += chunk
                transcript += chunk
            pending = pending.split(expected, 1)[1]
        # Closing the PTY in finally also covers a stuck foreground process.
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            waited, status = os.waitpid(pid, os.WNOHANG)
            if waited:
                reaped = True
                assert os.waitstatus_to_exitcode(status) == 0, status
                return
            time.sleep(0.05)
        raise AssertionError("Terminal session did not exit")
    except (AssertionError, OSError) as error:
        raise AssertionError(transcript.decode(errors="replace")) from error
    finally:
        os.close(terminal)
        if not reaped:
            try:
                os.kill(pid, 9)
            except ProcessLookupError:
                pass
            os.waitpid(pid, 0)


def windows_session(args, steps):
    from winpty import PtyProcess

    terminal = PtyProcess.spawn(args, dimensions=(30, 120))
    terminal.fileobj.settimeout(1)
    transcript = b""
    pending = b""
    try:
        for keys, expected in steps:
            if keys:
                terminal.write(keys.decode("ascii").replace("\n", "\r"))
            deadline = time.monotonic() + 20
            while expected not in pending:
                if time.monotonic() >= deadline:
                    raise AssertionError(f"Missing {expected!r}")
                try:
                    chunk = terminal.read().encode("utf-8")
                except TimeoutError:
                    continue
                pending += chunk
                transcript += chunk
            pending = pending.split(expected, 1)[1]
        deadline = time.monotonic() + 5
        while terminal.isalive() and time.monotonic() < deadline:
            time.sleep(0.05)
        assert terminal.exitstatus == 0, terminal.exitstatus
    except (AssertionError, EOFError, OSError) as error:
        raise AssertionError(transcript.decode(errors="replace")) from error
    finally:
        terminal.close(force=True)


command = sys.argv[1]
windows = os.name == "nt"
session = windows_session if windows else posix_session
prompt = b"lumo (single) >"
session([command], [
    (b"", b"Starting Lumo Host"),
    (b"", prompt),
    (b"/help\n", b"List recent conversations"),
    (b"", prompt),
    *([] if windows else [
        (b"\x1b[A\n", b"List recent conversations"),
        (b"", prompt),
        (b"\x03", prompt),
    ]),
    (b"/exit\n", b"Disconnected. Lumo Host is still running."),
])
session([command, "connect"], [
    (b"", b"Local Host (PID "),
    (b"", prompt),
    (b"/sessions\n", b"No saved conversations"),
    (b"", prompt),
    (b"/exit\n" if windows else b"\x04", b"Disconnected. Lumo Host is still running."),
])
