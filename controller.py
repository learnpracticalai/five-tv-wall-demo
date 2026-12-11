"""Wall controller - local simulation of the 5-TV live display.

One process, Python standard library only. It is the "controller" of the
video: every TV app keeps one Server-Sent-Events stream open to it and the
controller pushes *data only* (scene name, sensor value, slide index,
dashboard numbers). Each TV draws the picture itself.

    python controller.py                 -> http://localhost:8080/
    python controller.py 9000            another port
    python controller.py --host 0.0.0.0  listen on the LAN (real TVs; no authentication!)

Endpoints
    GET  /events?tv=<name>          SSE stream: hello, scene, sensor, slide, dash, tvs, ping
    GET  /api/state                 the same state as one JSON (used by the old polling mode)
    POST /api/sensor   {cm, t}      distance sensor value (10..30 cm); t = sender clock, echoed
    POST /api/scene    {name}       accordion | dashboard | slideshow
    POST /api/slide    {action, t}  next | prev | pause | play | toggle
    GET  /api/stats                 connected TVs, messages sent, bytes sent
    GET  /api/health                {"ok": true}, the TV app waits for this
Static files: web/ at /, tv-app/ at /tv-app/, the source files at /src/ (for web/code.html).
"""
from __future__ import annotations

import argparse
import json
import math
import os
import posixpath
import queue
import random
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
# URL prefix -> folder it serves. Checked in order, "/" last.
STATIC = [("/tv-app/", os.path.join(HERE, "tv-app")), ("/src/", HERE), ("/", os.path.join(HERE, "web"))]
MAX_BODY = 16 * 1024
SCENES = ("accordion", "dashboard", "slideshow")
SLIDES = 5
AUTOPLAY_S = 6.0
SENSOR_MIN, SENSOR_MAX = 10.0, 30.0


def number(value, default: float = 0.0) -> float:
    """A finite float from untrusted JSON, or ValueError."""
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ValueError("expected a number")
    f = float(value)
    if not math.isfinite(f):
        raise ValueError("expected a finite number")
    return f


def static_file(url_path: str) -> str | None:
    """Map a URL path to a file under one of the STATIC folders, or None.

    Rejects '..', hidden files (e.g. .git) and anything that would leave the folder.
    """
    path = posixpath.normpath(unquote(url_path))
    if path == "/":
        path = "/wall.html"
    for prefix, root in STATIC:
        if not path.startswith(prefix):
            continue
        parts = [p for p in path[len(prefix):].split("/") if p]
        if any(p.startswith(".") or "\\" in p or ":" in p for p in parts):
            return None
        full = os.path.realpath(os.path.join(root, *parts))
        if os.path.commonpath([full, os.path.realpath(root)]) != os.path.realpath(root):
            return None
        return full
    return None


def sse(event: str, data: dict) -> bytes:
    return f"event: {event}\ndata: {json.dumps(data, separators=(',', ':'))}\n\n".encode()


class Hub:
    """Keeps the state and one queue per connected screen."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.clients: dict[int, dict] = {}
        self.next_id = 1
        self.sent_msgs = 0
        self.sent_bytes = 0
        self.seq = 0
        self.state = {
            "scene": "accordion",
            "sensor": {"cm": 12.0, "pct": 10.0, "seq": 0, "t": 0},
            "slide": {"index": 0, "paused": False, "autoplay": AUTOPLAY_S, "t": 0, "changed": time.time()},
            "dash": dash_sample(0),
            # last 2 minutes of simulated samples, so a screen that joins draws a full chart
            "hist": [dash_sample(-i, time.time() - i) for i in range(120, 0, -1)],
        }

    # -- clients ------------------------------------------------------------
    def connect(self, name: str, role: str) -> tuple[int, queue.Queue]:
        q: queue.Queue = queue.Queue()
        with self.lock:
            cid = self.next_id
            self.next_id += 1
            self.clients[cid] = {"name": name, "role": role, "q": q, "since": time.time()}
        q.put(sse("hello", self.snapshot()))
        self.broadcast("tvs", {"tvs": self.tv_names()})
        return cid, q

    def disconnect(self, cid: int) -> None:
        with self.lock:
            self.clients.pop(cid, None)
        self.broadcast("tvs", {"tvs": self.tv_names()})

    def tv_names(self) -> list[str]:
        with self.lock:
            return sorted({c["name"] for c in self.clients.values() if c["role"] == "tv"})

    def snapshot(self) -> dict:
        with self.lock:
            s = json.loads(json.dumps(self.state))
        s["tvs"] = self.tv_names()
        return s

    def broadcast(self, event: str, data: dict) -> int:
        msg = sse(event, data)
        with self.lock:
            targets = list(self.clients.values())
            self.sent_msgs += len(targets)
            self.sent_bytes += len(msg) * len(targets)
        for c in targets:
            c["q"].put(msg)
        return len(msg)

    # -- state changes --------------------------------------------------------
    def set_sensor(self, cm: float, t: float) -> dict:
        cm = max(SENSOR_MIN, min(SENSOR_MAX, cm))
        pct = round((cm - SENSOR_MIN) / (SENSOR_MAX - SENSOR_MIN) * 100, 1)
        with self.lock:
            self.seq += 1
            s = {"cm": round(cm, 1), "pct": pct, "seq": self.seq, "t": t}
            self.state["sensor"] = s
        self.broadcast("sensor", s)
        return s

    def set_scene(self, name: str) -> dict:
        if name not in SCENES:
            raise ValueError("unknown scene")
        with self.lock:
            self.state["scene"] = name
            if name == "slideshow":
                self.state["slide"]["changed"] = time.time()
        self.broadcast("scene", {"name": name})
        return {"name": name}

    def slide(self, action: str, t: float = 0) -> dict:
        with self.lock:
            sl = self.state["slide"]
            if action == "next":
                sl["index"] = (sl["index"] + 1) % SLIDES
            elif action == "prev":
                sl["index"] = (sl["index"] - 1) % SLIDES
            elif action == "pause":
                sl["paused"] = True
            elif action == "play":
                sl["paused"] = False
            elif action == "toggle":
                sl["paused"] = not sl["paused"]
            else:
                raise ValueError("unknown action")
            sl["t"] = t
            sl["action"] = action
            sl["changed"] = time.time()
            out = {k: v for k, v in sl.items() if k != "changed"}
        self.broadcast("slide", out)
        return out

    def stats(self) -> dict:
        with self.lock:
            return {"tvs": sorted(c["name"] for c in self.clients.values() if c["role"] == "tv"),
                    "screens": len(self.clients), "messages": self.sent_msgs, "bytes": self.sent_bytes}


def dash_sample(k: int, t: float | None = None) -> dict:
    """Simulated dashboard numbers (clearly labelled as simulated on screen)."""
    t = time.time() if t is None else t
    return {
        "k": k,
        "temp": round(21.5 + 1.2 * math.sin(t / 20) + random.uniform(-0.15, 0.15), 2),
        "hum": round(44 + 4 * math.sin(t / 33 + 1) + random.uniform(-0.4, 0.4), 1),
        "power": round(1.8 + 0.6 * math.sin(t / 9) + random.uniform(-0.12, 0.12), 2),
        "people": max(0, int(7 + 4 * math.sin(t / 45) + random.choice([-1, 0, 0, 1]))),
        "co2": int(620 + 90 * math.sin(t / 27) + random.uniform(-12, 12)),
        "ts": t,
    }


HUB = Hub()


def background() -> None:
    k = 0
    last_ping = time.time()
    while True:
        time.sleep(1.0)
        k += 1
        d = dash_sample(k)
        with HUB.lock:
            HUB.state["dash"] = d
            HUB.state["hist"] = (HUB.state["hist"] + [d])[-120:]
            sl = HUB.state["slide"]
            advance = (HUB.state["scene"] == "slideshow" and not sl["paused"]
                       and time.time() - sl["changed"] >= AUTOPLAY_S)
        HUB.broadcast("dash", d)
        if advance:
            HUB.slide("next", time.time() * 1000)
        if time.time() - last_ping > 15:
            HUB.broadcast("ping", {"ts": time.time()})
            last_ping = time.time()


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    # don't depend on the OS registry for these (some Windows setups map .js to text/plain)
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
                      ".svg": "image/svg+xml", ".xml": "application/xml", ".py": "text/plain"}

    def log_message(self, fmt, *args):  # quiet
        pass

    def translate_path(self, path: str) -> str:
        # a rejected path maps to "", which fails to open -> 404
        return static_file(urlparse(path).path) or ""

    def list_directory(self, path):  # no directory listings
        self.send_error(404, "File not found")
        return None

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/events":
            q = parse_qs(u.query)
            name = (q.get("tv") or [""])[0][:40]
            role = "tv" if name else "observer"
            cid, mq = HUB.connect(name or f"observer-{time.time():.0f}", role)
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            try:
                while True:
                    try:
                        msg = mq.get(timeout=10)
                    except queue.Empty:
                        msg = b": keep-alive\n\n"
                    self.wfile.write(msg)
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
            finally:
                HUB.disconnect(cid)
            return
        if u.path == "/api/state":
            return self._json(HUB.snapshot())
        if u.path == "/api/stats":
            return self._json(HUB.stats())
        if u.path == "/api/health":
            return self._json({"ok": True})
        return super().do_GET()

    def do_POST(self):
        u = urlparse(self.path)
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            n = -1
        if not 0 <= n <= MAX_BODY:
            self.close_connection = True
            return self._json({"error": "bad Content-Length"}, 400)
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return self._json({"error": "bad json"}, 400)
        if not isinstance(body, dict):
            return self._json({"error": "expected a JSON object"}, 400)
        try:
            if u.path == "/api/sensor":
                return self._json(HUB.set_sensor(number(body.get("cm"), SENSOR_MIN), number(body.get("t"))))
            if u.path == "/api/scene":
                return self._json(HUB.set_scene(str(body.get("name", ""))))
            if u.path == "/api/slide":
                return self._json(HUB.slide(str(body.get("action", "")), number(body.get("t"))))
        except ValueError as e:
            return self._json({"error": str(e)}, 400)
        return self._json({"error": "not found"}, 404)


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        # a browser closing a tab or a keep-alive connection is normal, not an error
        if isinstance(sys.exc_info()[1], ConnectionError):
            return
        super().handle_error(request, client_address)


def main() -> None:
    ap = argparse.ArgumentParser(description="Controller for the five-TV wall (local simulation).")
    ap.add_argument("port", nargs="?", type=int, default=int(os.environ.get("PORT", 8080)),
                    help="port to listen on (default 8080, or $PORT)")
    ap.add_argument("--host", default="127.0.0.1",
                    help="address to listen on (default 127.0.0.1; use 0.0.0.0 only on a trusted LAN)")
    args = ap.parse_args()

    threading.Thread(target=background, daemon=True).start()
    srv = Server((args.host, args.port), Handler)
    print(f"Controller running. Open http://localhost:{args.port}/ in a browser. Ctrl+C to stop.", flush=True)
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print(f"Listening on {args.host}: anyone on this network can control the screens.", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
