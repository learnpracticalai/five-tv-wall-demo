# Five TVs, one live display: local demo

[![test](https://github.com/learnpracticalai/five-tv-wall-demo/actions/workflows/test.yml/badge.svg)](https://github.com/learnpracticalai/five-tv-wall-demo/actions/workflows/test.yml)

Companion code for the LearnPracticalAI video **"I Turned 5 Samsung TVs Into One Live Display With Claude"**.

This is a simulation you can run on any computer, no TVs needed. A browser window shows five TV screens
(three landscape, two portrait) that all follow one controller in sync. It uses the same architecture as the
build in the video:

- a small Samsung Tizen web app on every TV (just a shell that loads a web page),
- one controller process,
- the controller pushes **data only** (scene, sensor value, slide index, dashboard numbers) over
  Server-Sent Events, and each screen draws the picture itself. No video, no screen sharing.

Nothing here contacts a real TV or scans your network. The controller listens on `127.0.0.1` only.
Every IP address you see on screen (`192.168.50.x`, `192.168.60.x`) is an example.

## Run it

You need Python 3.10 or newer. There is nothing to install: it uses the standard library only.

```bash
git clone https://github.com/learnpracticalai/five-tv-wall-demo.git
cd five-tv-wall-demo
python controller.py
```

Then open **http://localhost:8080/** in a browser. Press F11 for full screen. Stop the controller with Ctrl+C.

On macOS or Linux you may need `python3` instead of `python`. To use another port: `python controller.py 9000`.

In the browser console you will see a 404 for `$WEBAPIS/webapis/webapis.js`. That file only exists on a
real Samsung TV, and the app works without it in a browser.

## What you can do on the wall

| Control | Effect |
| --- | --- |
| Buttons **1 / 2 / 3**, or keys `1` `2` `3` | Switch scene: accordion, live dashboard, slideshow |
| Distance slider (10 to 30 cm), or `←` `→` | Simulated distance sensor. The accordion opens and closes on every screen |
| **Auto sweep** | Moves the sensor back and forth on its own |
| `PageUp` / `PageDown` | Remote **CH ∧ / CH ∨**: next / previous slide |
| `↓` | Remote **Down**: pause / resume the slideshow |
| `Backspace` (or `Esc`) | Remote **Back**: the first press shows "Press Back again to exit", a second press within 2 s exits the app on TV 1 |

Remote keys go to TV 1, as if the remote pointed at it. TV 1 tells the controller, and the controller tells every screen.

Bottom right you see the latency from a change to each screen applying it. It is measured live in this
simulation on your machine, so it is not the figure from the real TVs.

### See the three fixes from the video

Add these to the wall URL to switch back to the "before" version of each fix:

| URL | What it shows |
| --- | --- |
| `/wall.html?sync=poll&poll=1000` | **Before fix 1**: each screen polls once a second instead of being pushed to |
| `/wall.html?fit=fixed` | **Before fix 2**: one 1920x1080 canvas stretched onto the portrait TVs |
| `/wall.html?back=single` | **Before fix 3**: one Back press leaves the app |

More options: `?chrome=0` hides the control bar, `?remote=1` shows an on-screen remote, `?log=1` shows every
pushed message with its size in bytes. `compare.html` shows one TV before and after side by side.

The other pages in `web/` (`cards.html`, `terminal.html`, `code.html`) are the diagrams, recreated terminal
sessions and code views used in the video.

## How it fits together

```
controller.py        the controller: state, SSE hub, simulated dashboard data, slideshow autoplay
tv-app/              the Tizen app shell (config.xml, index.html, js/main.js): finds the controller, loads its page
web/tv.html|js|css   the page every TV shows: the three scenes, remote keys, portrait fit, sync
web/wall.html        the five-TV wall
tests/               smoke tests for the controller
```

Run the tests with `python -m unittest discover -s tests`.

Controller endpoints:

```
GET  /events?tv=<name>          SSE stream: hello, scene, sensor, slide, dash, tvs, ping
GET  /api/state                 the whole state as JSON (used by the polling mode)
POST /api/sensor   {cm, t}      distance sensor value (10..30 cm)
POST /api/scene    {name}       accordion | dashboard | slideshow
POST /api/slide    {action, t}  next | prev | pause | play | toggle
GET  /api/stats                 connected TVs, messages sent, bytes sent
```

## Trying it on real Samsung TVs

`tv-app/` is a working Tizen web-app shell, but this repo is set up for the local simulation. To go further:

1. Put the TVs in Developer mode and install the Tizen CLI (Samsung's Tizen Studio).
2. Set `CONTROLLER_URL` in `tv-app/js/config.js` and the address in `tv-app/config.xml` to your controller's LAN address.
3. Add an `icon.png` to `tv-app/`, then build, sign with your own certificate, and install with the Tizen CLI.
4. `controller.py` only listens on `127.0.0.1` by default. Start it with `python controller.py --host 0.0.0.0`
   so the TVs can reach it on your LAN, and only do that on a network you trust: the controller has no authentication.

## License

MIT, see [LICENSE](LICENSE).
