"""Local preview server with byte ranges for seeking in the exported MP4."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2] / "exports/lumo-promo-v2"


class VideoHandler(SimpleHTTPRequestHandler):
    def send_head(self):
        file_path = Path(self.translate_path(self.path))
        if not file_path.is_file():
            return super().send_head()
        f = file_path.open("rb")
        size = file_path.stat().st_size
        request_range = self.headers.get("Range")
        start, end = 0, size - 1
        if request_range:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", request_range)
            if not match or (not match[1] and not match[2]):
                f.close()
                self.send_error(416)
                return None
            if not match[1]:
                start = max(0, size - int(match[2]))
            else:
                start = int(match[1])
                end = min(end, int(match[2])) if match[2] else end
            if start >= size or start > end:
                f.close()
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return None
        self.send_response(206 if request_range else 200)
        self.send_header("Content-Type", self.guess_type(str(file_path)))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end-start+1))
        self.send_header("Cache-Control", "no-cache")
        if request_range:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        f.seek(start)
        self.remaining_bytes = end-start+1
        return f

    def copyfile(self, source, outputfile):
        remaining = getattr(self, "remaining_bytes", None)
        try:
            if remaining is None:
                return super().copyfile(source, outputfile)
            while remaining:
                block = source.read(min(1024*256, remaining))
                if not block:
                    break
                outputfile.write(block)
                remaining -= len(block)
        except (BrokenPipeError, ConnectionResetError):
            pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 16397
    print(f"Lumo video preview: http://127.0.0.1:{port}/", flush=True)
    ThreadingHTTPServer(("127.0.0.1", port), partial(VideoHandler, directory=str(ROOT))).serve_forever()
