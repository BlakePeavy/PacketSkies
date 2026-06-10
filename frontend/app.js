/* =========================================================================
   Packet Skies — renders live network packets as planes in the sky.
   ========================================================================= */

const canvas = document.getElementById("sky");
const ctx = canvas.getContext("2d");

let W = 0, H = 0, DPR = Math.min(window.devicePixelRatio || 1, 2);
function resize() {
  W = window.innerWidth;
  H = window.innerHeight;
  canvas.width = W * DPR;
  canvas.height = H * DPR;
  canvas.style.width = W + "px";
  canvas.style.height = H + "px";
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  buildLanes();
}
window.addEventListener("resize", resize);

/* -------------------------------------------------------------------------
   Air-traffic-control lanes.
   Each lane is permanently dedicated to ONE direction, but the directions
   are assigned randomly across the flight levels (not an even top/bottom
   split). So the airspace might be, say, 7 outbound lanes and 4 inbound,
   interleaved at random — fixed for the session, never mixed in a lane.
   A packet is only cleared into a lane of its own direction whose entry is
   free, otherwise it is held so planes never share a path.
   ------------------------------------------------------------------------- */
const LANE_H = 46;          // vertical spacing between flight levels
const LANE_SPEED = 95;      // px/s — constant so spacing is preserved
const LANE_GAP = 120;       // min clear distance at a lane entry before take-off
const lanes = [];           // { y, dir } — dir is fixed (dedicated), random

function buildLanes() {
  lanes.length = 0;
  const top = 128;          // clear the top bar
  const bottom = H - 64;
  const count = Math.max(4, Math.floor((bottom - top) / LANE_H));
  for (let i = 0; i < count; i++) {
    lanes.push({
      y: top + LANE_H * (i + 0.5),
      dir: Math.random() < 0.5 ? 1 : -1,   // randomly dedicated direction
    });
  }
  // Guarantee at least one lane each way so neither direction is shut out.
  if (lanes.every((l) => l.dir === 1)) lanes[(Math.random() * count) | 0].dir = -1;
  if (lanes.every((l) => l.dir === -1)) lanes[(Math.random() * count) | 0].dir = 1;
}
resize();

/* -------------------------------------------------------------------------
   Protocol -> visual style mapping.
   planeType: airliner | jet | prop | biplane | heli | glider | blimp
   ------------------------------------------------------------------------- */
const PROTO = {
  HTTPS:       { color: "#5dff9b", plane: "airliner" },
  "HTTPS-Alt": { color: "#5dff9b", plane: "airliner" },
  HTTP:        { color: "#ffd166", plane: "jet" },
  "HTTP-Alt":  { color: "#ffd166", plane: "jet" },
  TLS:         { color: "#7be0ff", plane: "airliner" },
  QUIC:        { color: "#b388ff", plane: "jet" },
  DNS:         { color: "#ff9e64", plane: "prop" },
  mDNS:        { color: "#ffb38a", plane: "prop" },
  SSH:         { color: "#9af7c5", plane: "jet" },
  RDP:         { color: "#ff6b9d", plane: "jet" },
  VNC:         { color: "#ff6b9d", plane: "jet" },
  SMB:         { color: "#c0caff", plane: "blimp" },
  NetBIOS:     { color: "#c0caff", plane: "blimp" },
  FTP:         { color: "#f4a259", plane: "prop" },
  SMTP:        { color: "#e0b0ff", plane: "prop" },
  IMAP:        { color: "#e0b0ff", plane: "prop" },
  POP3:        { color: "#e0b0ff", plane: "prop" },
  NTP:         { color: "#86d3ff", plane: "glider" },
  ICMP:        { color: "#ff5c5c", plane: "heli" },
  ARP:         { color: "#9aa6b2", plane: "biplane" },
  DHCP:        { color: "#ffe066", plane: "prop" },
  SSDP:        { color: "#a0e7e5", plane: "glider" },
  MQTT:        { color: "#b5ead7", plane: "glider" },
  Redis:       { color: "#ff7b7b", plane: "jet" },
  MySQL:       { color: "#7fd4ff", plane: "jet" },
  PostgreSQL:  { color: "#7fa0ff", plane: "jet" },
  MongoDB:     { color: "#8fe388", plane: "jet" },
  TCP:         { color: "#9fd3ff", plane: "jet" },
  UDP:         { color: "#c9a0ff", plane: "prop" },
  OTHER:       { color: "#cfd8e3", plane: "glider" },
};
function styleFor(app, transport) {
  return PROTO[app] || PROTO[transport] || PROTO.OTHER;
}

/* -------------------------------------------------------------------------
   State
   ------------------------------------------------------------------------- */
const planes = [];
const clouds = [];
const filters = {};      // app -> bool (false = hidden)
let paused = false;
let speedMul = 1;
let selected = null;
let hovered = null;

let totalPackets = 0;
let totalBytes = 0;
let totalCleared = 0;   // packets given a flight path
let totalHeld = 0;      // packets denied (no free lane)
let ppsWindow = [];

/* -------------------------------------------------------------------------
   Day / night cycle
   ------------------------------------------------------------------------- */
const sky = {
  // start at the real local time so it feels grounded, then advance.
  hour: new Date().getHours() + new Date().getMinutes() / 60,
  speed: 24 / 300, // hours per second -> a full day every 5 minutes
};
let daylight = 1;     // 0 = night, 1 = full day (ambient brightness)
let nightFactor = 0;  // 0 = day, 1 = deep night (stars, lights)
let navOn = false;    // shared strobe state for nav lights

// Sky color keyframes by hour. Each channel lerped between neighbours.
const SKY_KEYS = [
  { h: 0,    top: "#04060f", mid: "#0a1430", low: "#142046" },
  { h: 5,    top: "#0a1430", mid: "#243a6b", low: "#7a4f72" },
  { h: 6.5,  top: "#274a8c", mid: "#c87a52", low: "#f3c17a" },
  { h: 9,    top: "#0d3a7a", mid: "#2f74c0", low: "#a7d2ef" },
  { h: 13,   top: "#0b2f6e", mid: "#2470c4", low: "#9fcdf0" },
  { h: 17,   top: "#1a3c74", mid: "#b3603a", low: "#f0a85e" },
  { h: 18.7, top: "#152045", mid: "#5a3360", low: "#c0563a" },
  { h: 20,   top: "#070d22", mid: "#0e1a3c", low: "#1d2e58" },
  { h: 24,   top: "#04060f", mid: "#0a1430", low: "#142046" },
];

function hexToRgb(hex) {
  const c = hex.replace("#", "");
  const n = parseInt(c.length === 3 ? c.split("").map((x) => x + x).join("") : c, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function lerpColor(a, b, t) {
  const ca = hexToRgb(a), cb = hexToRgb(b);
  const r = Math.round(ca[0] + (cb[0] - ca[0]) * t);
  const g = Math.round(ca[1] + (cb[1] - ca[1]) * t);
  const bl = Math.round(ca[2] + (cb[2] - ca[2]) * t);
  return `rgb(${r},${g},${bl})`;
}
function currentSkyColors() {
  const h = sky.hour;
  let a = SKY_KEYS[0], b = SKY_KEYS[SKY_KEYS.length - 1];
  for (let i = 0; i < SKY_KEYS.length - 1; i++) {
    if (h >= SKY_KEYS[i].h && h <= SKY_KEYS[i + 1].h) {
      a = SKY_KEYS[i]; b = SKY_KEYS[i + 1]; break;
    }
  }
  const t = (h - a.h) / (b.h - a.h || 1);
  return {
    top: lerpColor(a.top, b.top, t),
    mid: lerpColor(a.mid, b.mid, t),
    low: lerpColor(a.low, b.low, t),
  };
}
// Sun/moon arc. offset 0 = sun, 12 = moon.
function celestialPos(offset) {
  const h = (((sky.hour - offset) % 24) + 24) % 24;
  const t = (h - 6) / 12;             // 0 at 06:00, 1 at 18:00
  const alt = Math.sin(t * Math.PI);  // >0 above horizon
  const x = W * (0.08 + 0.84 * t);
  const y = H * 0.94 - alt * (H * 0.82);
  return { x, y, alt, t };
}

/* -------------------------------------------------------------------------
   Clouds + stars (parallax background)
   ------------------------------------------------------------------------- */
const stars = [];
function initStars() {
  stars.length = 0;
  const n = Math.round((W * H) / 9000);
  for (let i = 0; i < n; i++) {
    stars.push({
      x: Math.random() * W,
      y: Math.random() * H * 0.75,
      r: Math.random() * 1.3 + 0.3,
      tw: Math.random() * Math.PI * 2, // twinkle phase
    });
  }
}
function initClouds() {
  clouds.length = 0;
  const n = Math.round(W / 220) + 4;
  for (let i = 0; i < n; i++) {
    clouds.push({
      x: Math.random() * W,
      y: Math.random() * H * 0.7,
      s: 0.5 + Math.random() * 1.3,
      v: 4 + Math.random() * 10,
    });
  }
}
initClouds();
initStars();

/* -------------------------------------------------------------------------
   Plane factory — ATC style.
   Returns true if the packet was cleared into a lane, false if it was
   denied (no free flight path) and should be dropped.
   ------------------------------------------------------------------------- */
function spawnPlane(pkt) {
  const st = styleFor(pkt.app, pkt.transport);
  // size from packet length (42..1514 typical) -> scale 0.7..1.5 (lane-safe)
  const norm = Math.max(0, Math.min(1, (pkt.len - 42) / (1514 - 42)));
  const scale = 0.7 + norm * 0.8;

  const outbound = pkt.dir === "out";
  const dirSign = outbound ? 1 : -1;       // out: left->right, in: right->left
  const startX = outbound ? -90 : W + 90;

  // Required headway: this plane's nose plus the gap.
  const need = LANE_GAP + 40 * scale;

  // Only lanes in this plane's dedicated zone are eligible. Pick the one with
  // the most entry clearance (longest gap), like assigning the freest runway.
  let best = null, bestClear = -Infinity;
  for (let i = 0; i < lanes.length; i++) {
    if (lanes[i].dir !== dirSign) continue;   // wrong zone (inbound vs outbound)
    let clear = Infinity;
    for (const p of planes) {
      if (p.lane !== i) continue;
      const travelled = dirSign > 0 ? (p.x - startX) : (startX - p.x);
      if (travelled < clear) clear = travelled;
    }
    if (clear > bestClear) { bestClear = clear; best = i; }
  }

  // No eligible lane, or the clearest one is still occupied near the entry: deny.
  if (best === null || bestClear < need) return false;

  planes.push({
    pkt,
    style: st,
    type: st.plane,
    scale,
    lane: best,
    x: startX,
    y: lanes[best].y,
    vx: dirSign * LANE_SPEED,
    dir: dirSign,
    bob: Math.random() * Math.PI * 2,
    born: performance.now(),
    trail: [],
    propPhase: Math.random() * Math.PI * 2,
    hitR: 26 * scale,
  });
  return true;
}

/* -------------------------------------------------------------------------
   Plane drawings — realistic side profiles, nose pointing +X (right).
   Caller handles flip for left-bound planes.
   ------------------------------------------------------------------------- */
const METAL = "#e9eef5";   // base airframe colour

// Lighten/darken a hex or rgb colour by factor f.
function shade(col, f) {
  let r, g, b;
  if (col[0] === "#") { [r, g, b] = hexToRgb(col); }
  else { const m = col.match(/\d+/g); [r, g, b] = [+m[0], +m[1], +m[2]]; }
  r = Math.min(255, Math.round(r * f));
  g = Math.min(255, Math.round(g * f));
  b = Math.min(255, Math.round(b * f));
  return `rgb(${r},${g},${b})`;
}
// Vertical body gradient: lit top, shadowed belly.
function bodyGrad(g, topY, botY, base) {
  const grad = g.createLinearGradient(0, topY, 0, botY);
  grad.addColorStop(0, shade(base, 1.18));
  grad.addColorStop(0.45, base);
  grad.addColorStop(1, shade(base, 0.62));
  return grad;
}
// Glowing dot for nav lights / strobes; brighter at night.
function navLight(g, x, y, color, baseR) {
  const boost = 1 + nightFactor * 1.4;
  g.save();
  g.shadowColor = color;
  g.shadowBlur = 6 * boost;
  g.fillStyle = color;
  g.beginPath();
  g.arc(x, y, baseR * (0.8 + 0.4 * boost), 0, Math.PI * 2);
  g.fill();
  g.restore();
}

function drawAirliner(g, c) {
  // wing (far) behind fuselage
  g.fillStyle = shade(METAL, 0.72);
  g.beginPath();
  g.moveTo(6, 2); g.lineTo(-20, 2); g.lineTo(-40, 20); g.lineTo(-12, 20); g.closePath();
  g.fill();
  // engine nacelle under wing
  g.fillStyle = shade(METAL, 0.6);
  g.beginPath(); g.ellipse(-20, 16, 7, 4, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#2b3a4a";
  g.beginPath(); g.ellipse(-26, 16, 2.2, 3.2, 0, 0, Math.PI * 2); g.fill();

  // horizontal stabiliser
  g.fillStyle = shade(METAL, 0.85);
  g.beginPath();
  g.moveTo(-40, -1); g.lineTo(-54, -7); g.lineTo(-46, -1); g.closePath(); g.fill();

  // fuselage — smooth tube with raised tail cone
  g.fillStyle = bodyGrad(g, -8, 9, METAL);
  g.strokeStyle = "rgba(20,30,45,0.35)";
  g.lineWidth = 0.8;
  g.beginPath();
  g.moveTo(50, 0);                       // nose tip
  g.quadraticCurveTo(44, -7, 24, -8);    // nose top
  g.lineTo(-30, -7);                     // body top
  g.quadraticCurveTo(-44, -7, -52, -12); // up to tail cone
  g.quadraticCurveTo(-46, -2, -44, 0);
  g.lineTo(-44, 1);
  g.quadraticCurveTo(-40, 8, -24, 8);    // belly
  g.lineTo(20, 8);
  g.quadraticCurveTo(42, 7, 50, 0);      // nose belly
  g.closePath();
  g.fill(); g.stroke();

  // vertical tail fin (livery colour)
  g.fillStyle = c;
  g.beginPath();
  g.moveTo(-36, -6); g.lineTo(-52, -26); g.lineTo(-44, -26); g.lineTo(-30, -6);
  g.closePath(); g.fill();

  // livery cheat-line
  g.fillStyle = shade(c, 1.05);
  g.fillRect(-30, -1, 74, 2.4);

  // window row
  g.fillStyle = "rgba(30,42,60,0.9)";
  for (let wx = -26; wx <= 28; wx += 6) {
    g.beginPath(); g.arc(wx, -3.2, 1.1, 0, Math.PI * 2); g.fill();
  }
  // cockpit
  g.fillStyle = "#1f2c3c";
  g.beginPath();
  g.moveTo(44, -2.5); g.lineTo(38, -5.5); g.lineTo(34, -3); g.closePath(); g.fill();

  // nav lights: red on fin, green near nose, white tail strobe
  navLight(g, 30, -7.5, "#ff3b3b", 1.2);
  if (navOn) navLight(g, -50, -13, "#ffffff", 1.6);
}

function drawJet(g, c) {
  // afterburner glow
  const flame = navOn ? 1.2 : 0.8;
  const fg = g.createLinearGradient(-46, 0, -64, 0);
  fg.addColorStop(0, `rgba(255,180,60,${0.9 * flame})`);
  fg.addColorStop(1, "rgba(255,80,30,0)");
  g.fillStyle = fg;
  g.beginPath();
  g.moveTo(-44, -3); g.lineTo(-64, 0); g.lineTo(-44, 3); g.closePath(); g.fill();

  // far wing / canard hint
  g.fillStyle = shade(c, 0.7);
  g.beginPath();
  g.moveTo(2, 3); g.lineTo(-22, 22); g.lineTo(-30, 22); g.lineTo(-8, 3); g.closePath(); g.fill();

  // sleek fuselage
  g.fillStyle = bodyGrad(g, -6, 6, "#cdd6e0");
  g.strokeStyle = "rgba(20,30,45,0.35)";
  g.lineWidth = 0.8;
  g.beginPath();
  g.moveTo(46, 0);
  g.quadraticCurveTo(30, -5, 6, -5);
  g.lineTo(-34, -4);
  g.lineTo(-44, -2);
  g.lineTo(-44, 2);
  g.lineTo(-34, 4);
  g.lineTo(8, 5);
  g.quadraticCurveTo(30, 5, 46, 0);
  g.closePath();
  g.fill(); g.stroke();

  // swept main wing (near)
  g.fillStyle = c;
  g.beginPath();
  g.moveTo(2, 1); g.lineTo(-30, -3); g.lineTo(-16, -3); g.lineTo(8, 1); g.closePath(); g.fill();
  // twin tail fins
  g.fillStyle = shade(c, 0.9);
  g.beginPath(); g.moveTo(-30, -3); g.lineTo(-44, -18); g.lineTo(-36, -3); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(-26, -3); g.lineTo(-40, -16); g.lineTo(-32, -3); g.closePath(); g.fill();

  // bubble canopy
  const cg = g.createLinearGradient(8, -6, 18, 0);
  cg.addColorStop(0, "#bfe2ff"); cg.addColorStop(1, "#2b6cff");
  g.fillStyle = cg;
  g.beginPath(); g.ellipse(16, -3, 8, 3.6, 0, 0, Math.PI * 2); g.fill();
  // nose pitot
  g.strokeStyle = "#33414f"; g.lineWidth = 1;
  g.beginPath(); g.moveTo(46, 0); g.lineTo(52, 0); g.stroke();

  navLight(g, 2, 2.5, "#3bff6b", 1.0);
}

function drawProp(g, c, propPhase) {
  // high wing (drawn first, slightly behind)
  g.fillStyle = shade(METAL, 0.78);
  g.fillRect(-16, -20, 40, 4);
  // wing strut
  g.strokeStyle = "rgba(30,42,60,0.5)"; g.lineWidth = 1;
  g.beginPath(); g.moveTo(-8, -16); g.lineTo(-4, -3); g.moveTo(14, -16); g.lineTo(10, -3); g.stroke();

  // fuselage
  g.fillStyle = bodyGrad(g, -6, 7, c);
  g.strokeStyle = "rgba(20,30,45,0.35)"; g.lineWidth = 0.8;
  g.beginPath();
  g.moveTo(30, 0);
  g.quadraticCurveTo(26, -6, 12, -6);
  g.lineTo(-20, -5);
  g.quadraticCurveTo(-30, -5, -34, -9);
  g.quadraticCurveTo(-28, -2, -26, 0);
  g.quadraticCurveTo(-26, 7, -10, 7);
  g.lineTo(14, 6);
  g.quadraticCurveTo(26, 6, 30, 0);
  g.closePath();
  g.fill(); g.stroke();

  // tailplane
  g.fillStyle = shade(c, 0.85);
  g.beginPath(); g.moveTo(-26, -2); g.lineTo(-36, -12); g.lineTo(-28, -2); g.closePath(); g.fill();
  g.fillRect(-32, -1, 8, 3);

  // cabin window
  g.fillStyle = "#22303f";
  g.beginPath(); g.ellipse(6, -2, 5, 3, 0, 0, Math.PI * 2); g.fill();
  // fixed landing gear
  g.strokeStyle = "#33414f"; g.lineWidth = 1.4;
  g.beginPath(); g.moveTo(0, 7); g.lineTo(-2, 14); g.moveTo(0, 7); g.lineTo(4, 14); g.stroke();
  g.fillStyle = "#222"; g.beginPath(); g.arc(1, 15, 2, 0, Math.PI * 2); g.fill();

  // spinner + motion-blurred prop disc
  g.fillStyle = "#33414f";
  g.beginPath(); g.arc(30, 0, 2.5, 0, Math.PI * 2); g.fill();
  g.save(); g.translate(31, 0);
  g.strokeStyle = "rgba(220,232,248,0.35)"; g.lineWidth = 2;
  g.beginPath(); g.ellipse(0, 0, 2.5, 12, 0, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = "rgba(235,244,255,0.85)"; g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, -11 * Math.sin(propPhase)); g.lineTo(0, 11 * Math.sin(propPhase)); g.stroke();
  g.restore();

  navLight(g, -36, -11, "#ff3b3b", 1.0);
}

function drawBiplane(g, c, propPhase) {
  // lower wing
  g.fillStyle = shade("#d9b34a", 0.92);
  g.fillRect(-12, 9, 34, 4);
  // upper wing
  g.fillStyle = "#e9c46a";
  g.fillRect(-14, -17, 38, 4.5);
  // interplane struts + rigging
  g.strokeStyle = "rgba(60,40,20,0.6)"; g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(-8, -13); g.lineTo(-6, 9);
  g.moveTo(14, -13); g.lineTo(12, 9);
  g.stroke();

  // rounded vintage fuselage
  g.fillStyle = bodyGrad(g, -6, 7, c);
  g.strokeStyle = "rgba(40,28,12,0.4)"; g.lineWidth = 0.8;
  g.beginPath();
  g.moveTo(26, 0);
  g.quadraticCurveTo(22, -6, 8, -6);
  g.lineTo(-22, -5);
  g.quadraticCurveTo(-30, -4, -32, -8);
  g.quadraticCurveTo(-26, -1, -24, 0);
  g.quadraticCurveTo(-26, 6, -10, 6);
  g.lineTo(10, 6);
  g.quadraticCurveTo(22, 6, 26, 0);
  g.closePath();
  g.fill(); g.stroke();

  // engine cowl
  g.fillStyle = shade(c, 0.65);
  g.beginPath(); g.arc(24, 0, 6, -1.2, 1.2); g.fill();
  // open cockpit
  g.fillStyle = "#2a1c0e";
  g.beginPath(); g.arc(2, -4, 3.2, 0, Math.PI * 2); g.fill();
  // tail skid + fin
  g.fillStyle = shade(c, 0.85);
  g.beginPath(); g.moveTo(-24, -1); g.lineTo(-32, -11); g.lineTo(-24, -1); g.closePath(); g.fill();
  g.fillRect(-30, -1, 8, 3);

  // prop
  g.save(); g.translate(27, 0);
  g.strokeStyle = "rgba(235,244,255,0.85)"; g.lineWidth = 2.2;
  g.beginPath(); g.moveTo(0, -10 * Math.sin(propPhase)); g.lineTo(0, 10 * Math.sin(propPhase)); g.stroke();
  g.restore();
}

function drawHeli(g, c, propPhase) {
  // tail boom
  g.fillStyle = bodyGrad(g, -3, 3, shade(c, 0.95));
  g.beginPath();
  g.moveTo(-12, -3); g.lineTo(-44, -1); g.lineTo(-44, 2); g.lineTo(-12, 4); g.closePath(); g.fill();
  // tail fin + rotor
  g.fillStyle = shade(c, 0.8);
  g.beginPath(); g.moveTo(-44, 1); g.lineTo(-52, -10); g.lineTo(-42, -2); g.closePath(); g.fill();
  g.save(); g.translate(-48, -4);
  g.strokeStyle = "rgba(220,232,248,0.7)"; g.lineWidth = 1.6;
  g.beginPath(); g.moveTo(0, -7 * Math.cos(propPhase * 1.6)); g.lineTo(0, 7 * Math.cos(propPhase * 1.6)); g.stroke();
  g.restore();

  // rounded cabin
  g.fillStyle = bodyGrad(g, -12, 12, c);
  g.strokeStyle = "rgba(20,30,45,0.3)"; g.lineWidth = 0.8;
  g.beginPath(); g.ellipse(0, 0, 20, 12, 0, 0, Math.PI * 2); g.fill(); g.stroke();
  // big windshield
  const cg = g.createLinearGradient(6, -8, 18, 6);
  cg.addColorStop(0, "#bfe2ff"); cg.addColorStop(1, "#1f4fa0");
  g.fillStyle = cg;
  g.beginPath(); g.ellipse(9, -1, 9, 8, 0, -1.0, 1.6); g.lineTo(9, -1); g.closePath(); g.fill();

  // rotor mast + hub
  g.strokeStyle = "#33414f"; g.lineWidth = 2;
  g.beginPath(); g.moveTo(0, -12); g.lineTo(0, -18); g.stroke();
  // skids
  g.lineWidth = 1.8;
  g.beginPath();
  g.moveTo(-16, 14); g.lineTo(16, 14);
  g.moveTo(-8, 11); g.lineTo(-10, 14);
  g.moveTo(8, 11); g.lineTo(10, 14);
  g.stroke();

  // spinning main rotor disc
  g.save(); g.translate(0, -18);
  const r = 36;
  g.strokeStyle = "rgba(220,232,248,0.25)"; g.lineWidth = 2;
  g.beginPath(); g.ellipse(0, 0, r, 3, 0, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = "rgba(235,244,255,0.9)"; g.lineWidth = 2.4;
  g.beginPath();
  g.moveTo(-r * Math.cos(propPhase), -2 * Math.sin(propPhase));
  g.lineTo(r * Math.cos(propPhase), 2 * Math.sin(propPhase));
  g.stroke();
  g.restore();

  navLight(g, 18, 2, "#3bff6b", 1.0);
  if (navOn) navLight(g, 0, -19, "#ff3b3b", 1.2);
}

function drawGlider(g, c) {
  // very long slender wings
  g.fillStyle = shade(METAL, 0.8);
  g.beginPath();
  g.moveTo(4, -1); g.lineTo(-46, -5); g.lineTo(-46, -2); g.lineTo(4, 2); g.closePath(); g.fill();
  g.fillStyle = c;
  g.beginPath();
  g.moveTo(8, 0); g.lineTo(52, 1); g.lineTo(52, 3); g.lineTo(8, 3); g.closePath(); g.fill();

  // slim pod fuselage
  g.fillStyle = bodyGrad(g, -4, 4, METAL);
  g.strokeStyle = "rgba(20,30,45,0.3)"; g.lineWidth = 0.8;
  g.beginPath();
  g.moveTo(34, 0);
  g.quadraticCurveTo(30, -4, 16, -4);
  g.lineTo(-30, -2.5);
  g.quadraticCurveTo(-40, -2.5, -44, -8);
  g.quadraticCurveTo(-38, -1, -36, 0);
  g.quadraticCurveTo(-38, 4, -28, 4);
  g.lineTo(16, 4);
  g.quadraticCurveTo(30, 4, 34, 0);
  g.closePath();
  g.fill(); g.stroke();

  // T-tail
  g.fillStyle = shade(c, 0.9);
  g.fillRect(-44, -9, 9, 2.4);
  // canopy
  g.fillStyle = "#1f3a5c";
  g.beginPath(); g.ellipse(20, -2, 7, 3, 0, 0, Math.PI * 2); g.fill();
}

function drawBlimp(g, c) {
  // envelope with sheen
  const eg = g.createLinearGradient(0, -16, 0, 16);
  eg.addColorStop(0, shade(c, 1.2));
  eg.addColorStop(0.5, c);
  eg.addColorStop(1, shade(c, 0.6));
  g.fillStyle = eg;
  g.beginPath(); g.ellipse(0, 0, 42, 17, 0, 0, Math.PI * 2); g.fill();
  // highlight
  g.fillStyle = "rgba(255,255,255,0.22)";
  g.beginPath(); g.ellipse(-8, -6, 26, 5, 0, 0, Math.PI * 2); g.fill();
  // nose cap
  g.strokeStyle = shade(c, 0.55); g.lineWidth = 1.4;
  g.beginPath(); g.arc(42, 0, 6, -1.4, 1.4); g.stroke();

  // tail fins
  g.fillStyle = shade(c, 0.7);
  g.beginPath(); g.moveTo(-40, 0); g.lineTo(-54, -13); g.lineTo(-38, -5); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(-40, 0); g.lineTo(-54, 13); g.lineTo(-38, 5); g.closePath(); g.fill();
  g.beginPath(); g.moveTo(-40, 0); g.lineTo(-52, 0); g.lineTo(-38, -3); g.closePath(); g.fill();

  // gondola with lit windows
  g.fillStyle = "#2b3a4a";
  g.beginPath();
  g.moveTo(-12, 14); g.lineTo(12, 14);
  g.quadraticCurveTo(16, 14, 14, 20);
  g.lineTo(-14, 20);
  g.quadraticCurveTo(-16, 14, -12, 14);
  g.closePath(); g.fill();
  g.fillStyle = nightFactor > 0.3 ? "#ffe39a" : "#9fb6cf";
  for (let wx = -9; wx <= 9; wx += 4) { g.fillRect(wx, 16, 2, 2); }

  navLight(g, 42, 0, "#ff3b3b", 1.1);
  if (navOn) navLight(g, -54, 0, "#ffffff", 1.3);
}

function drawPlane(p) {
  const g = ctx;
  g.save();
  g.translate(p.x, p.y);
  // bob & gentle rocking for a lifelike feel
  const bobY = Math.sin(p.bob) * 3;
  g.translate(0, bobY);
  g.rotate(Math.sin(p.bob * 0.7) * 0.035 * p.dir);
  // flip for left-bound so nose faces travel direction
  if (p.dir < 0) g.scale(-1, 1);
  g.scale(p.scale, p.scale);

  // selection / hover glow
  if (p === selected || p === hovered) {
    g.shadowColor = p.style.color;
    g.shadowBlur = 22;
  }

  switch (p.type) {
    case "airliner": drawAirliner(g, p.style.color); break;
    case "jet":      drawJet(g, p.style.color); break;
    case "prop":     drawProp(g, p.style.color, p.propPhase); break;
    case "biplane":  drawBiplane(g, p.style.color, p.propPhase); break;
    case "heli":     drawHeli(g, p.style.color, p.propPhase); break;
    case "glider":   drawGlider(g, p.style.color); break;
    case "blimp":    drawBlimp(g, p.style.color); break;
    default:         drawJet(g, p.style.color);
  }

  g.restore();

  // selection ring (screen space, not flipped)
  if (p === selected) {
    g.save();
    g.strokeStyle = p.style.color;
    g.lineWidth = 2;
    g.setLineDash([5, 5]);
    g.beginPath();
    g.arc(p.x, p.y + Math.sin(p.bob) * 3, p.hitR + 8, 0, Math.PI * 2);
    g.stroke();
    g.restore();
  }
}

/* -------------------------------------------------------------------------
   Background sky + clouds + contrails
   ------------------------------------------------------------------------- */
function drawSky() {
  const col = currentSkyColors();
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, col.top);
  grad.addColorStop(0.5, col.mid);
  grad.addColorStop(1, col.low);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // stars (night only)
  if (nightFactor > 0.02) {
    const tnow = performance.now() / 1000;
    for (const s of stars) {
      const tw = 0.55 + 0.45 * Math.sin(tnow * 2 + s.tw);
      ctx.globalAlpha = nightFactor * tw;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  drawCelestial();
}

function drawCelestial() {
  // --- Sun ---
  const sun = celestialPos(0);
  if (sun.alt > -0.12) {
    const warm = 1 - Math.max(0, sun.alt); // warmer near horizon
    const core = lerpColor("#fff6d6", "#ff9b4d", warm);
    const glow = ctx.createRadialGradient(sun.x, sun.y, 0, sun.x, sun.y, 240);
    glow.addColorStop(0, "rgba(255,247,214,0.55)");
    glow.addColorStop(0.25, `rgba(255,210,140,${0.30 * (0.4 + sun.alt)})`);
    glow.addColorStop(1, "rgba(255,210,140,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(sun.x, sun.y, 34, 0, Math.PI * 2);
    ctx.fill();
  }

  // --- Moon ---
  const moon = celestialPos(12);
  if (moon.alt > -0.12 && nightFactor > 0.05) {
    const a = Math.min(1, nightFactor + 0.2);
    const glow = ctx.createRadialGradient(moon.x, moon.y, 0, moon.x, moon.y, 120);
    glow.addColorStop(0, `rgba(220,230,255,${0.35 * a})`);
    glow.addColorStop(1, "rgba(220,230,255,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);
    // disc
    ctx.globalAlpha = a;
    ctx.fillStyle = "#e8edf7";
    ctx.beginPath();
    ctx.arc(moon.x, moon.y, 22, 0, Math.PI * 2);
    ctx.fill();
    // craters
    ctx.fillStyle = "rgba(170,180,205,0.6)";
    ctx.beginPath(); ctx.arc(moon.x - 7, moon.y - 4, 4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(moon.x + 6, moon.y + 5, 3, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(moon.x + 2, moon.y - 8, 2.2, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function drawCloud(cl) {
  // clouds darken and turn cool/grey at night
  const lit = 0.35 + 0.65 * daylight;
  const r = Math.round(255 * lit);
  const g = Math.round(255 * lit);
  const b = Math.round((235 + 20 * daylight) * lit);
  const alpha = 0.4 + 0.2 * daylight;
  ctx.fillStyle = `rgba(${r},${g},${b},${alpha})`;
  const s = cl.s;
  ctx.beginPath();
  ctx.ellipse(cl.x, cl.y, 40 * s, 20 * s, 0, 0, Math.PI * 2);
  ctx.ellipse(cl.x + 34 * s, cl.y + 6 * s, 30 * s, 16 * s, 0, 0, Math.PI * 2);
  ctx.ellipse(cl.x - 32 * s, cl.y + 6 * s, 28 * s, 15 * s, 0, 0, Math.PI * 2);
  ctx.ellipse(cl.x, cl.y + 12 * s, 46 * s, 16 * s, 0, 0, Math.PI * 2);
  ctx.fill();
}

function drawTrail(p) {
  if (p.trail.length < 2) return;
  ctx.lineCap = "round";
  for (let i = 1; i < p.trail.length; i++) {
    const a = p.trail[i - 1], b = p.trail[i];
    const t = i / p.trail.length;
    ctx.strokeStyle = `rgba(255,255,255,${0.04 + t * 0.16})`;
    ctx.lineWidth = (1 + t * 3) * p.scale;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
}

/* -------------------------------------------------------------------------
   Flight-lane guides — faint "planned routes" the ATC assigns planes to.
   Each lane is tinted by its dedicated direction so the random outbound /
   inbound layout is readable at a glance.
   ------------------------------------------------------------------------- */
let lanesVisible = true;
const OUT_TINT = "93,255,155";   // green-ish = outbound
const IN_TINT = "125,224,255";   // blue-ish  = inbound
function drawLanes() {
  if (!lanesVisible) return;
  ctx.save();
  ctx.lineWidth = 1;
  for (const lane of lanes) {
    const sel = selected && lanes[selected.lane] === lane;
    const tint = lane.dir > 0 ? OUT_TINT : IN_TINT;
    ctx.strokeStyle = sel
      ? `rgba(${tint},0.65)`
      : `rgba(${tint},${0.10 + daylight * 0.06})`;
    ctx.setLineDash(sel ? [10, 8] : [4, 16]);
    ctx.beginPath();
    ctx.moveTo(0, lane.y);
    ctx.lineTo(W, lane.y);
    ctx.stroke();
    // direction chevron toward the edge this lane flows to
    ctx.setLineDash([]);
    ctx.fillStyle = sel ? `rgba(${tint},0.9)` : `rgba(${tint},${0.3 + daylight * 0.15})`;
    const d = lane.dir;
    const ax = d > 0 ? W - 16 : 16;
    const r = sel ? 6 : 4;
    ctx.beginPath();
    ctx.moveTo(ax, lane.y - r);
    ctx.lineTo(ax + (r + 2) * d, lane.y);
    ctx.lineTo(ax, lane.y + r);
    ctx.closePath();
    ctx.fill();
  }
  ctx.setLineDash([]);
  ctx.restore();
}

/* -------------------------------------------------------------------------
   Main loop
   ------------------------------------------------------------------------- */
let last = performance.now();
function loop(now) {
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;

  // advance the day/night clock and derive lighting
  sky.hour = (sky.hour + dt * sky.speed) % 24;
  const sunAlt = celestialPos(0).alt;
  daylight = Math.max(0, Math.min(1, (sunAlt + 0.1) / 0.5));
  nightFactor = Math.max(0, Math.min(1, (-sunAlt + 0.05) / 0.45));
  navOn = (now % 1100) < 110; // ~1Hz strobe

  drawSky();

  // clouds
  for (const cl of clouds) {
    cl.x -= cl.v * dt * speedMul;
    if (cl.x < -120 * cl.s) { cl.x = W + 120 * cl.s; cl.y = Math.random() * H * 0.7; }
    drawCloud(cl);
  }

  drawLanes();

  // planes — integrate motion along assigned lanes
  if (!paused) {
    for (const p of planes) {
      p.x += p.vx * dt * speedMul;
      p.bob += dt * 2;
      p.propPhase += dt * 26;
      // record trail behind the nose
      if (now - (p._lastTrail || 0) > 40) {
        const tx = p.x - p.dir * 36 * p.scale;
        p.trail.push({ x: tx, y: p.y });
        if (p.trail.length > 26) p.trail.shift();
        p._lastTrail = now;
      }
    }
  }

  // draw + cull
  let air = 0;
  for (let i = planes.length - 1; i >= 0; i--) {
    const p = planes[i];
    // cull off-screen
    if (p.x < -160 || p.x > W + 160) {
      if (p === selected) { selected = null; hideDetail(); }
      planes.splice(i, 1);
      continue;
    }
    air++;
    drawTrail(p);
    drawPlane(p);
  }

  updateStats(air);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

/* -------------------------------------------------------------------------
   Stats
   ------------------------------------------------------------------------- */
const el = (id) => document.getElementById(id);
function fmtBytes(n) {
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  if (n < 1073741824) return (n / 1048576).toFixed(1) + " MB";
  return (n / 1073741824).toFixed(2) + " GB";
}
function updateStats(air) {
  const now = performance.now();
  ppsWindow = ppsWindow.filter((t) => now - t < 1000);
  el("stat-pps").textContent = ppsWindow.length;
  el("stat-total").textContent = totalPackets.toLocaleString();
  el("stat-air").textContent = air;
  el("stat-bytes").textContent = fmtBytes(totalBytes);
  const held = el("stat-held");
  if (held) held.textContent = totalHeld.toLocaleString();

  // sky clock
  const hh = Math.floor(sky.hour);
  const mm = Math.floor((sky.hour - hh) * 60);
  const phase = daylight > 0.5 ? "☀" : nightFactor > 0.5 ? "☾" : "◑";
  const clk = el("stat-clock");
  if (clk) clk.textContent = `${phase} ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/* -------------------------------------------------------------------------
   Interaction: hit testing, hover, click
   ------------------------------------------------------------------------- */
function planeAt(mx, my) {
  // topmost (last drawn) first
  for (let i = planes.length - 1; i >= 0; i--) {
    const p = planes[i];
    const py = p.y + Math.sin(p.bob) * 3;
    const dx = mx - p.x, dy = my - py;
    if (dx * dx + dy * dy <= p.hitR * p.hitR) return p;
  }
  return null;
}

canvas.addEventListener("mousemove", (e) => {
  const p = planeAt(e.clientX, e.clientY);
  hovered = p;
  const tip = el("hovertip");
  if (p) {
    canvas.style.cursor = "pointer";
    tip.classList.remove("hidden");
    tip.innerHTML = `<b>${p.pkt.app}</b> · ${p.pkt.len} B · ${p.pkt.dir === "out" ? "↑ out" : "↓ in"}`;
    tip.style.left = e.clientX + 14 + "px";
    tip.style.top = e.clientY + 14 + "px";
  } else {
    canvas.style.cursor = "default";
    tip.classList.add("hidden");
  }
});

canvas.addEventListener("click", (e) => {
  const p = planeAt(e.clientX, e.clientY);
  if (p) {
    selected = p;
    showDetail(p);
  } else {
    selected = null;
    hideDetail();
  }
});

function showDetail(p) {
  const k = p.pkt;
  const panel = el("detail");
  const body = el("detail-body");
  const srcP = k.sport != null ? `:${k.sport}` : "";
  const dstP = k.dport != null ? `:${k.dport}` : "";
  const time = new Date(k.t * 1000).toLocaleTimeString();

  // External endpoint = the remote (non-local) side of the conversation.
  const extAddr = k.dir === "out" ? k.dst : k.src;
  const extPort = k.dir === "out" ? k.dport : k.sport;
  const extFull = extPort != null ? `${extAddr}:${extPort}` : `${extAddr}`;

  body.innerHTML = `
    <span class="dchip" style="background:${p.style.color}">${k.app}</span>
    <div class="dpath"><b>${k.src}</b>${srcP} &nbsp;➜&nbsp; <b>${k.dst}</b>${dstP}</div>
    <div class="copyrow">
      <div class="copyrow-info">
        <label>External address</label>
        <code id="ext-endpoint">${extFull}</code>
      </div>
      <button id="copy-ext" class="copy-btn" data-copy="${extFull}" title="Copy external address">⧉ Copy</button>
    </div>
    ${row("Aircraft", p.type)}
    ${row("Direction", k.dir === "out" ? "Outbound ↑" : "Inbound ↓")}
    ${row("Transport", k.transport)}
    ${row("Size", k.len + " bytes")}
    ${k.flags ? row("TCP flags", k.flags) : ""}
    ${k.ttl != null ? row("TTL / hop", k.ttl) : ""}
    ${row("Captured", time)}
  `;
  const copyBtn = el("copy-ext");
  if (copyBtn) copyBtn.addEventListener("click", () => copyText(copyBtn, copyBtn.dataset.copy));
  panel.classList.remove("hidden");
}

async function copyText(btn, text) {
  const done = () => {
    const old = btn.textContent;
    btn.textContent = "✓ Copied";
    btn.classList.add("copied");
    setTimeout(() => { btn.textContent = old; btn.classList.remove("copied"); }, 1200);
  };
  try {
    await navigator.clipboard.writeText(text);
    done();
  } catch {
    // Fallback for non-secure contexts where the Clipboard API is blocked.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy"); done(); } catch { /* ignore */ }
    document.body.removeChild(ta);
  }
}
function row(k, v) {
  return `<div class="drow"><span class="k">${k}</span><span class="v">${v}</span></div>`;
}
function hideDetail() { el("detail").classList.add("hidden"); }
el("detail-close").addEventListener("click", () => { selected = null; hideDetail(); });

/* -------------------------------------------------------------------------
   Controls
   ------------------------------------------------------------------------- */
el("btn-pause").addEventListener("click", (e) => {
  paused = !paused;
  e.target.classList.toggle("active", paused);
  e.target.textContent = paused ? "▶ Resume" : "⏸ Pause";
});
el("btn-clear").addEventListener("click", () => {
  planes.length = 0;
  selected = null;
  hideDetail();
});
el("btn-lanes").addEventListener("click", (e) => {
  lanesVisible = !lanesVisible;
  e.target.classList.toggle("active", lanesVisible);
});
el("speed").addEventListener("input", (e) => { speedMul = parseFloat(e.target.value); });

/* -------------------------------------------------------------------------
   Legend (built lazily as new protocols appear)
   ------------------------------------------------------------------------- */
const PLANE_LABEL = {
  airliner: "Airliner", jet: "Jet", prop: "Prop", biplane: "Biplane",
  heli: "Helicopter", glider: "Glider", blimp: "Blimp",
};
const legendSeen = new Set();
function ensureLegend(app) {
  if (legendSeen.has(app)) return;
  legendSeen.add(app);
  filters[app] = true;
  const st = styleFor(app, app);
  const li = document.createElement("li");
  li.dataset.app = app;
  li.innerHTML = `
    <canvas class="swatch" width="26" height="16"></canvas>
    <span class="name">${app}</span>
    <span class="plane">${PLANE_LABEL[st.plane] || st.plane}</span>`;
  li.addEventListener("click", () => {
    filters[app] = !filters[app];
    li.classList.toggle("off", !filters[app]);
  });
  el("legend-list").appendChild(li);
  // mini swatch icon
  const sc = li.querySelector(".swatch").getContext("2d");
  sc.fillStyle = st.color;
  sc.fillRect(2, 6, 22, 4);
  sc.beginPath(); sc.moveTo(13, 2); sc.lineTo(8, 10); sc.lineTo(18, 10); sc.closePath(); sc.fill();
}

/* -------------------------------------------------------------------------
   WebSocket — receive packets
   ------------------------------------------------------------------------- */
function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  const badge = el("mode-badge");

  ws.onopen = () => { badge.textContent = "connected"; };
  ws.onclose = () => {
    badge.textContent = "reconnecting…";
    badge.className = "badge";
    setTimeout(connect, 1500);
  };
  ws.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg._meta) {
      const live = msg.mode === "capture";
      badge.textContent = live ? "LIVE CAPTURE" : "SIMULATOR";
      badge.className = "badge " + (live ? "live" : "sim");
      return;
    }
    onPacket(msg);
  };
}

function onPacket(pkt) {
  ensureLegend(pkt.app);
  totalPackets++;
  totalBytes += pkt.len || 0;
  ppsWindow.push(performance.now());
  if (paused) return;
  if (filters[pkt.app] === false) return;
  // ATC: request a clear flight path. If none is available the packet is
  // held (denied) — this naturally keeps the sky from overcrowding.
  if (spawnPlane(pkt)) totalCleared++;
  else totalHeld++;
}

connect();
window.addEventListener("resize", initClouds);
