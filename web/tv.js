"use strict";
/* The page every TV shows (inside the Tizen shell, tv-app/).
 *
 * The controller pushes data only - scene, sensor value, slide index,
 * dashboard numbers - over one Server-Sent-Events stream. This page draws
 * everything itself, so the network carries a few hundred bytes per change
 * instead of a video stream.
 *
 * Query: tv=<name>  sync=push|poll  poll=<ms>  fit=screen|fixed  back=double|single
 *   sync=poll  is the first version (each screen asked every second: slow sync)
 *   fit=fixed  is the first version (one 1920x1080 stage stretched: broken on portrait TVs)
 *   back=single is the first version (Back left the app at once)
 */
const Q = new URLSearchParams(location.search);
const TV = Q.get("tv") || "TV";
const SYNC = Q.get("sync") === "poll" ? "poll" : "push";
const POLL_MS = Number(Q.get("poll") || 1000);
const FIT = Q.get("fit") === "fixed" ? "fixed" : "screen";
const BACK = Q.get("back") === "single" ? "single" : "double";
const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Fit: read the screen's real size and aspect ratio, pick the canvas from it
// ---------------------------------------------------------------------------
let STAGE = { w: 1920, h: 1080 };
function fit() {
  const w = window.innerWidth, h = window.innerHeight;
  const stage = $("stage");
  if (FIT === "fixed") {                      // v1: assumed every TV is 1920x1080
    STAGE = { w: 1920, h: 1080 };
    document.documentElement.dataset.orient = "landscape";
    stage.style.width = "1920px"; stage.style.height = "1080px";
    stage.style.transform = `scale(${w / 1920}, ${h / 1080})`;   // stretched on a portrait TV
  } else {                                    // fix: portrait TVs get a portrait canvas
    const portrait = h > w;
    STAGE = portrait ? { w: 1080, h: 1920 } : { w: 1920, h: 1080 };
    document.documentElement.dataset.orient = portrait ? "portrait" : "landscape";
    const k = Math.min(w / STAGE.w, h / STAGE.h);
    stage.style.width = STAGE.w + "px"; stage.style.height = STAGE.h + "px";
    stage.style.transform = `translate(${(w - STAGE.w * k) / 2}px, ${(h - STAGE.h * k) / 2}px) scale(${k})`;
  }
  drawChart();
}
window.addEventListener("resize", fit);

// ---------------------------------------------------------------------------
// State coming from the controller
// ---------------------------------------------------------------------------
const S = { scene: "", sensor: { cm: 12, pct: 10, seq: 0 }, slide: { index: 0, paused: false, autoplay: 6 }, hist: [], tvs: [] };

function report(kind, t) {                     // measured push latency -> the wall page
  if (!t) return;
  const ms = Date.now() - t;
  try { window.top.postMessage({ type: "lat", tv: TV, kind, ms, sync: SYNC }, "*"); } catch (e) {}
}

function setScene(name) {
  if (name === S.scene) return;
  S.scene = name;
  for (const s of document.querySelectorAll(".scene")) s.classList.toggle("on", s.id === name);
  if (name === "slideshow") slideStarted = performance.now();
  if (name === "dashboard") drawChart();
}

function onSensor(s, quiet) {
  if (s.seq && s.seq === S.sensor.seq) return;
  S.sensor = s;
  $("acc-cm").textContent = s.cm.toFixed(1);
  $("acc-pct").textContent = Math.round(s.pct);
  $("acc-bar").style.width = s.pct + "%";
  if (!quiet) report("sensor", s.t);
}

function onSlide(sl, quiet) {
  const changed = sl.index !== S.slide.index || sl.paused !== S.slide.paused;
  S.slide = sl;
  renderSlide();
  if (changed) { slideStarted = performance.now(); if (!quiet) report("slide", sl.t); }
}

function onDash(d) {
  S.hist.push(d);
  if (S.hist.length > 120) S.hist.shift();
  renderDash(d);
}

let firstSnapshot = true;
function applySnapshot(s) {
  // the first state a screen sees is old news: measure only changes that happen after it
  const quiet = firstSnapshot; firstSnapshot = false;
  if (s.hist) S.hist = s.hist.slice(-120);
  setScene(s.scene);
  onSensor(s.sensor, quiet);
  onSlide(s.slide, quiet);
  if (s.dash) { if (!s.hist) onDash(s.dash); else renderDash(s.dash); }
  S.tvs = s.tvs || S.tvs;
  status();
}

function status(extra) {
  $("status").textContent = [TV, `${S.tvs.length} screens`, SYNC === "push" ? "live push" : `polling every ${POLL_MS} ms`, extra].filter(Boolean).join("  ·  ");
}

// ---------------------------------------------------------------------------
// Sync. v1 waited for its next poll; the fix keeps one stream open.
// ---------------------------------------------------------------------------
function connectPush() {
  // only a named screen counts as a TV; an unnamed preview joins as an observer
  const es = new EventSource(Q.get("tv") ? `/events?tv=${encodeURIComponent(TV)}` : "/events");
  es.addEventListener("hello", (e) => applySnapshot(JSON.parse(e.data)));
  es.addEventListener("scene", (e) => setScene(JSON.parse(e.data).name));
  es.addEventListener("sensor", (e) => onSensor(JSON.parse(e.data)));
  es.addEventListener("slide", (e) => onSlide(JSON.parse(e.data)));
  es.addEventListener("dash", (e) => onDash(JSON.parse(e.data)));
  es.addEventListener("tvs", (e) => { S.tvs = JSON.parse(e.data).tvs; status(); });
  es.onerror = () => status("link lost, reconnecting");
  if (Q.get("relay") === "1")                   // wall ?log=1: show what this screen receives
    for (const t of ["scene", "sensor", "slide", "dash", "tvs"])
      es.addEventListener(t, (e) => window.top.postMessage({ type: "msg", tv: TV, event: t, data: e.data }, "*"));
}

function connectPoll() {                       // the slow first version
  const tick = async () => {
    try {
      const s = await (await fetch("/api/state", { cache: "no-store" })).json();
      s.tvs = Array.from({ length: Number(Q.get("screens") || 5) }, (_, i) => `TV ${i + 1}`);
      applySnapshot(s);
    } catch (e) { status("controller unreachable"); }
    setTimeout(tick, POLL_MS);
  };
  tick();
}

// ---------------------------------------------------------------------------
// Scene 1: accordion - exploded layers driven by the distance sensor
// ---------------------------------------------------------------------------
const LAYERS = [
  { name: "Base", c: ["#2b3a55", "#1d2840", "#16203a"] },
  { name: "Sensor", c: ["#ffb347", "#d98a24", "#b8711a"] },
  { name: "Board", c: ["#3fb98a", "#2c8f69", "#22745a"] },
  { name: "Screen", c: ["#4cc2ff", "#2e95d0", "#2478aa"] },
  { name: "Cover", c: ["#e8eef6", "#b9c3cf", "#9aa5b3"] },
];
const NS = "http://www.w3.org/2000/svg";
let accShown = 10;
function iso(x, y, z, base) { return [500 + (x - z) * 0.866, base + (x + z) * 0.5 - y]; }
function poly(pts, fill, parent, extra = {}) {
  const p = document.createElementNS(NS, "polygon");
  p.setAttribute("points", pts.map((q) => q.map((v) => v.toFixed(1)).join(",")).join(" "));
  p.setAttribute("fill", fill);
  for (const k in extra) p.setAttribute(k, extra[k]);
  parent.appendChild(p);
  return p;
}
function drawAccordion(pct) {
  const svg = $("acc-svg");
  svg.textContent = "";
  const W = 360, D = 240, T = 26, base = 640, gap = 6 + (pct / 100) * 80;
  const hw = W / 2, hd = D / 2;
  // floor shadow
  poly([iso(-hw, 0, -hd, base + 8), iso(hw, 0, -hd, base + 8), iso(hw, 0, hd, base + 8), iso(-hw, 0, hd, base + 8)], "rgba(0,0,0,.45)", svg, { filter: "blur(2px)" });
  LAYERS.forEach((L, i) => {
    const y0 = i * (T + gap), y1 = y0 + T;
    const g = document.createElementNS(NS, "g");
    svg.appendChild(g);
    poly([iso(-hw, y0, hd, base), iso(hw, y0, hd, base), iso(hw, y1, hd, base), iso(-hw, y1, hd, base)], L.c[1], g);   // front-left
    poly([iso(hw, y0, -hd, base), iso(hw, y0, hd, base), iso(hw, y1, hd, base), iso(hw, y1, -hd, base)], L.c[2], g);   // front-right
    poly([iso(-hw, y1, -hd, base), iso(hw, y1, -hd, base), iso(hw, y1, hd, base), iso(-hw, y1, hd, base)], L.c[0], g, { stroke: "rgba(255,255,255,.25)", "stroke-width": 1.5 }); // top
    if (L.name === "Screen") {
      const m = 26;
      poly([iso(-hw + m, y1 + 0.5, -hd + m, base), iso(hw - m, y1 + 0.5, -hd + m, base), iso(hw - m, y1 + 0.5, hd - m, base), iso(-hw + m, y1 + 0.5, hd - m, base)], "#0b1622", g);
    }
    if (L.name === "Board") {
      for (let k = 0; k < 3; k++) {
        const x = -110 + k * 90, z = -40 + (k % 2) * 60;
        poly([iso(x, y1 + 1, z, base), iso(x + 60, y1 + 1, z, base), iso(x + 60, y1 + 1, z + 40, base), iso(x, y1 + 1, z + 40, base)], "#1b5c45", g);
      }
    }
    // label with leader line, fades in as the stack opens
    const a = iso(hw, (y0 + y1) / 2, -hd, base);
    const lab = document.createElementNS(NS, "g");
    lab.setAttribute("opacity", Math.max(0, Math.min(1, (pct - 15) / 25)).toFixed(2));
    const ln = document.createElementNS(NS, "line");
    Object.entries({ x1: a[0] + 6, y1: a[1], x2: 860, y2: a[1], stroke: "rgba(255,255,255,.35)", "stroke-width": 2 }).forEach(([k, v]) => ln.setAttribute(k, v));
    const tx = document.createElementNS(NS, "text");
    Object.entries({ x: 870, y: a[1] + 9, fill: "#dfe7f1", "font-size": 28, "font-weight": 600 }).forEach(([k, v]) => tx.setAttribute(k, v));
    tx.textContent = L.name;
    lab.appendChild(ln); lab.appendChild(tx); svg.appendChild(lab);
  });
}
function accLoop() {
  const target = S.sensor.pct;
  accShown += (target - accShown) * 0.45;           // light smoothing (a few frames)
  if (Math.abs(target - accShown) < 0.05) accShown = target;
  if (S.scene === "accordion") drawAccordion(accShown);
  requestAnimationFrame(accLoop);
}

// ---------------------------------------------------------------------------
// Scene 2: live dashboard (simulated numbers from the controller)
// ---------------------------------------------------------------------------
const prevVals = {};
function spark(id, key) {
  const svg = $(id), pts = S.hist.slice(-40).map((d) => d[key]);
  if (pts.length < 2) return;
  const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1;
  const w = 400, h = 80;
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`); svg.setAttribute("preserveAspectRatio", "none");
  const line = pts.map((v, i) => `${(i / (pts.length - 1) * w).toFixed(1)},${(h - 8 - (v - lo) / span * (h - 20)).toFixed(1)}`).join(" ");
  svg.innerHTML = `<polygon points="0,${h} ${line} ${w},${h}" fill="rgba(76,194,255,.12)"/><polyline points="${line}" fill="none" stroke="#4cc2ff" stroke-width="3"/>`;
}
function renderDash(d) {
  for (const [k, digits] of [["temp", 1], ["hum", 0], ["power", 2], ["co2", 0]]) {
    const el = $("d-" + k), v = d[k].toFixed(digits);
    if (prevVals[k] !== v) { el.textContent = v; el.parentElement.classList.add("flash"); setTimeout(() => el.parentElement.classList.remove("flash"), 350); }
    prevVals[k] = v;
  }
  $("dash-clock").textContent = new Date(d.ts * 1000).toLocaleTimeString();
  spark("s-temp", "temp"); spark("s-hum", "hum"); spark("s-power", "power"); spark("s-co2", "co2");
  drawChart();
}
function drawChart() {
  const c = $("chart");
  if (!c || !c.clientWidth) return;
  const W = c.width = c.clientWidth, H = c.height = c.clientHeight, ctx = c.getContext("2d");
  const pts = S.hist.map((d) => d.temp);
  ctx.clearRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(255,255,255,.08)"; ctx.lineWidth = 1;
  for (let i = 1; i < 5; i++) { ctx.beginPath(); ctx.moveTo(0, H * i / 5); ctx.lineTo(W, H * i / 5); ctx.stroke(); }
  if (pts.length < 2) return;
  const lo = Math.min(...pts) - 0.3, hi = Math.max(...pts) + 0.3;
  const X = (i) => i / 119 * W, Y = (v) => H - (v - lo) / (hi - lo) * H;
  const off = 120 - pts.length;
  const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, "rgba(255,179,71,.35)"); g.addColorStop(1, "rgba(255,179,71,0)");
  ctx.beginPath(); ctx.moveTo(X(off), H);
  pts.forEach((v, i) => ctx.lineTo(X(i + off), Y(v)));
  ctx.lineTo(X(off + pts.length - 1), H); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
  ctx.beginPath(); pts.forEach((v, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, X(i + off), Y(v)));
  ctx.strokeStyle = "#ffb347"; ctx.lineWidth = 5; ctx.stroke();
  const lx = X(off + pts.length - 1), ly = Y(pts[pts.length - 1]);
  ctx.beginPath(); ctx.arc(lx - 8, ly, 10, 0, 7); ctx.fillStyle = "#fff"; ctx.fill();
}

// ---------------------------------------------------------------------------
// Scene 3: slideshow - five neutral placeholder slides, remote control
// ---------------------------------------------------------------------------
const SLIDES = [
  { t: "Good morning", p: "Slide 1 · placeholder", bg: "linear-gradient(160deg,#ff9a5a,#ff5e7e 55%,#5b3cc4)", art: `<svg class="art" viewBox="0 0 100 60" preserveAspectRatio="xMidYMid slice"><circle cx="70" cy="22" r="11" fill="#ffe08a" opacity=".9"/><path d="M0 46 Q25 36 50 44 T100 40 V60 H0Z" fill="#3a2a7a" opacity=".7"/></svg>` },
  { t: "Shapes", p: "Slide 2 · placeholder", bg: "#1c2541", art: `<svg class="art" viewBox="0 0 100 60" preserveAspectRatio="xMidYMid slice"><rect x="58" y="8" width="22" height="22" fill="#5bc0be" transform="rotate(12 69 19)"/><circle cx="84" cy="40" r="10" fill="#f5cb5c"/><polygon points="40,10 54,34 26,34" fill="#ef6461"/></svg>` },
  { t: "Waves", p: "Slide 3 · placeholder", bg: "linear-gradient(180deg,#0f3057,#00587a)", art: `<svg class="art" viewBox="0 0 100 60" preserveAspectRatio="xMidYMid slice">${[0, 1, 2, 3, 4, 5].map((i) => `<path d="M0 ${14 + i * 6} Q12.5 ${8 + i * 6} 25 ${14 + i * 6} T50 ${14 + i * 6} T75 ${14 + i * 6} T100 ${14 + i * 6}" fill="none" stroke="#7fdbda" stroke-width=".8" opacity="${0.9 - i * 0.12}"/>`).join("")}</svg>` },
  { t: "Grid", p: "Slide 4 · placeholder", bg: "#111", art: `<svg class="art" viewBox="0 0 100 60" preserveAspectRatio="xMidYMid slice">${Array.from({ length: 60 }, (_, i) => `<rect x="${(i % 10) * 10 + 1}" y="${Math.floor(i / 10) * 10 + 1}" width="8" height="8" rx="1.5" fill="hsl(${(i * 37) % 360} 70% 55%)" opacity="${0.25 + ((i * 13) % 7) / 10}"/>`).join("")}</svg>` },
  { t: "Good night", p: "Slide 5 · placeholder", bg: "linear-gradient(180deg,#050816,#1b1f4b)", art: `<svg class="art" viewBox="0 0 100 60" preserveAspectRatio="xMidYMid slice">${Array.from({ length: 50 }, (_, i) => `<circle cx="${(i * 47) % 100}" cy="${(i * 29) % 45}" r="${0.2 + (i % 3) * 0.15}" fill="#fff"/>`).join("")}<circle cx="78" cy="16" r="6" fill="#f4f1de"/></svg>` },
];
let slideStarted = performance.now();
function buildSlides() {
  $("slides").innerHTML = SLIDES.map((s) => `<div class="slide" style="background:${s.bg}">${s.art}<h1>${s.t}</h1><p>${s.p}</p></div>`).join("");
  $("dots").innerHTML = SLIDES.map(() => "<i></i>").join("");
}
function renderSlide() {
  const i = S.slide.index;
  document.querySelectorAll(".slide").forEach((el, k) => el.classList.toggle("on", k === i));
  document.querySelectorAll(".dots i").forEach((el, k) => el.classList.toggle("on", k === i));
  $("paused").classList.toggle("on", !!S.slide.paused);
}
function progressLoop() {
  const dur = (S.slide.autoplay || 6) * 1000;
  const p = S.slide.paused ? null : Math.min(1, (performance.now() - slideStarted) / dur);
  if (p !== null) $("progress-bar").style.width = (p * 100).toFixed(2) + "%";
  requestAnimationFrame(progressLoop);
}

// ---------------------------------------------------------------------------
// Remote keys. Samsung delivers ChannelUp/Down only after registerKey; some
// keys (the app buttons, e.g. the video-app key) cannot be registered at all.
// ---------------------------------------------------------------------------
try { tizen.tvinputdevice.registerKey("ChannelUp"); tizen.tvinputdevice.registerKey("ChannelDown"); } catch (e) {}
const KEYS = {
  427: "next", 33: "next",          // ChannelUp   (PageUp in a PC browser)
  428: "prev", 34: "prev",          // ChannelDown (PageDown)
  40: "toggle",                     // Down = pause / resume
  10009: "back", 8: "back", 27: "back",   // Return (Backspace / Esc in a PC browser)
};
let lastBack = 0, toastTimer = 0;
function toast(text, ms = 2000) {
  $("toast").textContent = text; $("toast").classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").classList.remove("on"), ms);
}
function onBack() {
  if (BACK === "single") return exitApp();           // v1: one press and the app was gone
  const now = Date.now();
  if (now - lastBack < 2000) return exitApp();       // second Back within 2 s: leave
  lastBack = now;
  toast("Press Back again to exit");
}
function exitApp() { window.parent.postMessage({ type: "wall-tv", action: "exit" }, "*"); }
function handleKey(code) {
  const a = KEYS[code];
  if (!a) return false;
  if (a === "back") { onBack(); return true; }
  if (S.scene !== "slideshow") return true;
  fetch("/api/slide", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: a, t: Date.now() }) })
    .catch(() => status("controller unreachable"));
  return true;
}
window.addEventListener("keydown", (e) => { if (handleKey(e.keyCode)) e.preventDefault(); });
window.addEventListener("message", (e) => {        // simulation: a remote key aimed at this TV
  const d = e.data || {};
  if (d.type === "wall-tv" && d.action === "remote") handleKey(d.keyCode);
});

// ---------------------------------------------------------------------------
buildSlides();
fit();
status();
requestAnimationFrame(accLoop);
requestAnimationFrame(progressLoop);
if (SYNC === "push") connectPush(); else connectPoll();
