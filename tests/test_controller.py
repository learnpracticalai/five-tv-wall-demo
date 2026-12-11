"""Smoke tests for controller.py: python -m unittest discover -s tests"""
from __future__ import annotations

import http.client
import json
import os
import sys
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import controller  # noqa: E402


class ControllerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = controller.Server(("127.0.0.1", 0), controller.Handler)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def request(self, method, path, body=None, raw=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        conn.request(method, path, body=data, headers={"Content-Type": "application/json"})
        r = conn.getresponse()
        out = r.status, r.getheader("Content-Type") or "", r.read()
        conn.close()
        return out

    # -- static files ----------------------------------------------------------
    def test_pages_are_served(self):
        for path, ctype in [("/", "text/html"), ("/wall.html", "text/html"), ("/tv.js", "text/javascript"),
                            ("/tv-app/index.html", "text/html"), ("/tv-app/js/main.js", "text/javascript"),
                            ("/src/web/tv.js", "text/javascript")]:
            with self.subTest(path=path):
                status, got, _ = self.request("GET", path)
                self.assertEqual(status, 200)
                self.assertTrue(got.startswith(ctype), got)

    def test_nothing_outside_the_folders_or_hidden(self):
        for path in ["/src/.git/config", "/src/../README.md", "/tv-app/../../README.md",
                     "/%2e%2e/controller.py", "/src/tests/../../x", "/src/", "/tv-app/"]:
            with self.subTest(path=path):
                self.assertEqual(self.request("GET", path)[0], 404)

    # -- API --------------------------------------------------------------------
    def test_scene_and_state(self):
        self.assertEqual(self.request("POST", "/api/scene", {"name": "dashboard"})[0], 200)
        _, _, body = self.request("GET", "/api/state")
        self.assertEqual(json.loads(body)["scene"], "dashboard")
        self.assertEqual(self.request("POST", "/api/scene", {"name": "nope"})[0], 400)

    def test_sensor_is_clamped(self):
        _, _, body = self.request("POST", "/api/sensor", {"cm": 99, "t": 1})
        self.assertEqual(json.loads(body)["cm"], 30.0)
        _, _, body = self.request("POST", "/api/sensor", {"cm": "12.5"})
        self.assertEqual(json.loads(body)["pct"], 12.5)

    def test_slide_next_wraps(self):
        start = json.loads(self.request("GET", "/api/state")[2])["slide"]["index"]
        for _ in range(controller.SLIDES):
            self.request("POST", "/api/slide", {"action": "next"})
        self.assertEqual(json.loads(self.request("GET", "/api/state")[2])["slide"]["index"], start)

    def test_bad_input_is_a_400_not_a_crash(self):
        cases = [("/api/sensor", b'{"cm": [1]}'), ("/api/sensor", b'{"cm": "NaN"}'),
                 ("/api/sensor", b'{"cm": true}'), ("/api/scene", b"[1]"), ("/api/slide", b'{"action": "x"}'),
                 ("/api/sensor", b"not json")]
        for path, raw in cases:
            with self.subTest(path=path, body=raw):
                self.assertEqual(self.request("POST", path, raw=raw)[0], 400)
        self.assertEqual(self.request("POST", "/api/nothing", {})[0], 404)

    def test_events_stream_starts_with_a_snapshot(self):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        conn.request("GET", "/events?tv=Test%20TV")
        r = conn.getresponse()
        self.assertEqual(r.status, 200)
        self.assertTrue(r.getheader("Content-Type").startswith("text/event-stream"))
        self.assertEqual(r.fp.readline(), b"event: hello\n")
        hello = json.loads(r.fp.readline()[len(b"data: "):])
        self.assertIn("scene", hello)
        self.assertIn("Test TV", controller.HUB.tv_names())
        conn.close()


if __name__ == "__main__":
    unittest.main()
