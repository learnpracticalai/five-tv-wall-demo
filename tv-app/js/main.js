/* Wall TV app shell.
 *
 * Runs on the TV (origin file://, has tizen.* and webapis.*). It
 *   1. reads what the TV knows about itself (model, screen size),
 *   2. waits until the controller answers api/health,
 *   3. loads http://<controller>/tv.html?tv=<name>&screen=WxH full screen,
 *   4. exits when the TV page inside the frame posts {action:"exit"}
 *      (Back pressed twice, see web/tv.js).
 * Everything the user sees afterwards is the controller's TV page - this file
 * never draws the picture.
 *
 * In a PC browser (local simulation) ?tv=<name> names the screen and the
 * page is served by the controller itself.
 */
(function () {
  "use strict";

  var CFG = window.WALL_TV || {};
  var STORE_KEY = "walltv.controller";
  var KEY = { RETURN: 10009, ENTER: 13, LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40 };
  var Q = new URLSearchParams(location.search);
  var IN_BROWSER = !window.webapis;

  var $ = function (id) { return document.getElementById(id); };
  var screenFrame = $("screen"), wait = $("wait"), setup = $("setup");
  var me = { name: "", model: "", screen: "" };
  var retryTimer = null;
  var mode = "wait";                 // wait | setup | screen | closed

  // --- who am I -------------------------------------------------------------
  function identify() {
    var w = window.webapis;
    try { me.model = w.productinfo.getRealModel(); } catch (e) {}
    // the real size of this screen: a TV hung in portrait reports it here
    me.screen = window.innerWidth + "x" + window.innerHeight;
    me.name = Q.get("tv") || me.model || "TV";
    $("me").textContent = [me.name, me.screen].filter(Boolean).join("  ·  ");
  }

  // --- controller address ------------------------------------------------------
  function controllerUrl() {
    if (Q.get("controller")) return Q.get("controller").replace(/\/+$/, "");
    if (IN_BROWSER && /^https?:/.test(location.protocol)) return location.origin;
    var v = null;
    try { v = localStorage.getItem(STORE_KEY); } catch (e) {}
    return (v || CFG.CONTROLLER_URL || "").replace(/\/+$/, "");
  }
  function saveControllerUrl(u) {
    try { localStorage.setItem(STORE_KEY, u); } catch (e) {}
  }

  function screenUrl() {
    var q = new URLSearchParams(location.search);
    q.set("tv", me.name);
    q.set("screen", me.screen);
    return controllerUrl() + "/tv.html?" + q.toString();
  }

  // --- wait for the controller, then show it ---------------------------------
  function probe() {
    var base = controllerUrl();
    $("waitSub").className = "wait-sub";
    if (!base) { $("waitSub").textContent = "no controller address set"; return; }
    $("waitSub").textContent = base;
    fetch(base + "/api/health", { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function () { showScreen(); })
      .catch(function (e) {
        $("waitSub").className = "wait-sub err";
        $("waitSub").textContent = base + "  —  " + (e.message || "unreachable");
        scheduleProbe();
      });
  }
  function scheduleProbe() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function () { if (mode === "wait") probe(); }, CFG.RETRY_MS || 5000);
  }

  function showWait(title) {
    mode = "wait";
    screenFrame.hidden = true; screenFrame.src = "about:blank";
    setup.hidden = true; wait.hidden = false; $("closed").hidden = true;
    $("waitTitle").textContent = title || "Connecting to the controller…";
    probe();
  }

  function showScreen() {
    mode = "screen";
    clearTimeout(retryTimer);
    screenFrame.onload = function () { try { screenFrame.contentWindow.focus(); } catch (e) {} };
    screenFrame.src = screenUrl();
    screenFrame.hidden = false; wait.hidden = true; setup.hidden = true;
  }

  // --- setup screen: on-screen keypad for the address -----------------------------
  var KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", ".", ":", "/", "⌫", "OK"];
  var kp = { i: 0, addr: "" };

  function renderKeys() {
    var box = $("keys");
    box.innerHTML = "";
    KEYS.forEach(function (k, i) {
      var d = document.createElement("div");
      d.className = "key" + (i === kp.i ? " focus" : "") + (k === "OK" ? " ok" : "");
      d.textContent = k;
      box.appendChild(d);
    });
    $("addr").textContent = kp.addr;
  }
  function showSetup(prefill) {
    mode = "setup";
    clearTimeout(retryTimer);
    kp.addr = prefill || CFG.CONTROLLER_URL || "http://";
    kp.i = KEYS.length - 1;
    wait.hidden = true; screenFrame.hidden = true; setup.hidden = false;
    renderKeys();
  }
  function press(k) {
    if (k === "OK") {
      var u = kp.addr.trim();
      if (!/^https?:\/\//.test(u)) u = "http://" + u;
      saveControllerUrl(u.replace(/\/+$/, ""));
      showWait();
      return;
    }
    if (k === "⌫") kp.addr = kp.addr.slice(0, -1);
    else kp.addr += k;
    renderKeys();
  }
  function setupKey(e) {
    var cols = 5, n = KEYS.length, c = e.keyCode;
    if (c === KEY.LEFT) kp.i = (kp.i + n - 1) % n;
    else if (c === KEY.RIGHT) kp.i = (kp.i + 1) % n;
    else if (c === KEY.UP) kp.i = (kp.i + n - cols) % n;
    else if (c === KEY.DOWN) kp.i = (kp.i + cols) % n;
    else if (c === KEY.ENTER) { press(KEYS[kp.i]); return; }
    else if (c >= 48 && c <= 57) { press(String(c - 48)); return; }      // remote digits
    else if (c === 190) { press("."); return; }
    else if (c === KEY.RETURN) { showWait(); return; }
    else return;
    renderKeys();
  }

  // --- exit ---------------------------------------------------------------------
  function exitApp() {
    try { tizen.application.getCurrentApplication().exit(); return; } catch (e) {}
    mode = "closed";                                   // PC browser: show what happened
    screenFrame.hidden = true; screenFrame.src = "about:blank";
    wait.hidden = true; setup.hidden = true; $("closed").hidden = false;
  }

  window.addEventListener("keydown", function (e) {
    if (mode === "setup") { setupKey(e); return; }
    if (mode === "wait" && e.keyCode === KEY.ENTER) showSetup();
  });

  // the TV page inside the frame asks to leave (double Back) or to open setup
  window.addEventListener("message", function (e) {
    var d = e.data || {};
    if (d.type !== "wall-tv") return;
    if (d.action === "exit") exitApp();
    if (d.action === "setup") showSetup();
    if (d.action === "remote" && mode === "screen") {   // simulation: remote key aimed at this TV
      try { screenFrame.contentWindow.postMessage(d, "*"); } catch (err) {}
    }
  });

  // Samsung: deliver the digit keys to the app
  try {
    var dev = tizen.tvinputdevice;
    ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"].forEach(function (k) {
      try { dev.registerKey(k); } catch (e) {}
    });
  } catch (e) {}

  identify();
  if (Q.get("setup")) showSetup(Q.get("setup")); else showWait();
})();
