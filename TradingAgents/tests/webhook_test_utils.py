from __future__ import annotations

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
import time
from typing import Any


class WebhookCaptureServer:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._event = threading.Event()
        self.requests: list[dict[str, Any]] = []
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), self._build_handler())
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    @property
    def url(self) -> str:
        host, port = self._server.server_address
        return f"http://{host}:{port}/webhook"

    def __enter__(self) -> "WebhookCaptureServer":
        self._thread.start()
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=1.0)

    def wait_for_requests(self, count: int = 1, timeout: float = 2.0) -> list[dict[str, Any]]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            with self._lock:
                if len(self.requests) >= count:
                    return list(self.requests)
            self._event.wait(timeout=0.05)
            self._event.clear()
        with self._lock:
            return list(self.requests)

    def _build_handler(self):
        capture_server = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                content_length = int(self.headers.get("Content-Length", "0"))
                raw_body = self.rfile.read(content_length)
                payload = json.loads(raw_body.decode("utf-8")) if raw_body else None
                with capture_server._lock:
                    capture_server.requests.append(
                        {
                            "path": self.path,
                            "headers": {key.lower(): value for key, value in self.headers.items()},
                            "payload": payload,
                        }
                    )
                capture_server._event.set()
                self.send_response(202)
                self.end_headers()
                self.wfile.write(b"accepted")

            def log_message(self, format: str, *args) -> None:
                return None

        return Handler