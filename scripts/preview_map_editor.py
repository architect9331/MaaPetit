"""Local-only preview of the built minimap. Run with uv run --frozen python scripts/preview_map_editor.py."""
from __future__ import annotations

import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import webbrowser

from maapetit.map_editor.workspace import request

DIST = Path(__file__).resolve().parents[1]/"client"/"dist"


def make_server():
    token = secrets.token_urlsafe(32)

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(DIST), **kwargs)

        def do_POST(self):
            if (self.path != "/editor-api" or self.headers.get("Host") != host
                    or self.headers.get("Origin") != "http://"+host
                    or self.headers.get("X-Map-Editor") != token):
                self.send_error(403)
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 16*1024*1024:
                    raise ValueError("too_large")
                data = json.loads(self.rfile.read(length))
                payload = {"value": request(data["action"], data["args"])}
            except (ValueError, KeyError, IndexError, OSError, TypeError) as exc:
                payload = {"error": str(exc) if isinstance(exc, ValueError) and str(exc).isidentifier() else "invalid_file"}
            body = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    host = f"127.0.0.1:{server.server_port}"
    return server, f"http://{host}/?window=minimap#{token}"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-open", action="store_true")
    options = parser.parse_args()
    if not (DIST/"index.html").is_file():
        parser.error("Build first with pnpm --dir client run build")
    httpd, url = make_server()
    with httpd:
        print(url, flush=True)
        if not options.no_open:
            webbrowser.open(url)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
