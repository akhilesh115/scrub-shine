// Scrub & Shine -- satisfying one-finger cleaning game. All art is drawn by code; sounds in audio/ (see CREDITS.txt).
(() => {
'use strict';
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const pg = window.bridge || null;   // Playgama Bridge SDK (only in the Playgama build)
const yt = window.ytgame || null;   // YouTube Playables SDK (only on YouTube)
let pgReady = false;
const SAVE_KEY = 'scrub-shine-save-v1';
const BUILD = 'v1';
const S = 800;          // logical size of every object layer
const G = 50;           // progress grid (G x G cells over the S x S layer)
const CELL = S / G;

// ---------------------------------------------------------------- seeded random (same level = same look)
function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

// ---------------------------------------------------------------- save state
const state = { level: 1, coins: 0, up: { size: 0, power: 0, bonus: 0 }, cleaned: 0, muted: false, seenHint: 0, coll: [], day: '' };
let saveLoaded = false;
function serialize() { return JSON.stringify({ v: 1, ...state }); }
function save() {
  if (!saveLoaded) return;
  const s = serialize();
  if (yt) { try { yt.game.saveData(s); } catch (e) { /* ignore */ } }
  if (pgReady) { try { pg.storage.set([SAVE_KEY], [s]).catch(() => {}); } catch (e) { /* ignore */ } }
  else if (!yt) { try { localStorage.setItem(SAVE_KEY, s); } catch (e) { /* storage blocked */ } }
}
async function loadSave() {
  let raw = null;
  if (yt) { try { raw = await yt.game.loadData(); } catch (e) { raw = null; } }
  if (!raw && pgReady) { try { raw = (await pg.storage.get([SAVE_KEY]))[0]; } catch (e) { raw = null; } }
  if (!raw && !pgReady && !yt) { try { raw = localStorage.getItem(SAVE_KEY); } catch (e) { raw = null; } }
  if (new URLSearchParams(location.search).has('reset')) raw = null;
  if (raw) {
    try {
      const d = JSON.parse(raw);
      state.level = Math.max(1, d.level | 0 || 1);
      state.coins = Math.max(0, +d.coins || 0);
      state.cleaned = d.cleaned | 0;
      state.muted = !!d.muted;
      state.seenHint = d.seenHint | 0;
      state.coll = Array.isArray(d.coll) ? d.coll.filter((x) => Number.isInteger(x)) : [];
      state.day = typeof d.day === 'string' ? d.day : '';
      if (d.up) for (const k of Object.keys(state.up)) state.up[k] = clamp(d.up[k] | 0, 0, 8);
    } catch (e) { /* corrupt save -> fresh start */ }
  }
  saveLoaded = true;
}
function track(name, data) {
  if (!pgReady || !pg.analytics || !pg.analytics.send) return;
  try { pg.analytics.send(name, Object.assign({ build: BUILD, level: state.level }, data || {})); } catch (e) { /* never break the game */ }
}

// ---------------------------------------------------------------- audio (files)
let ac = null, platformAudio = true, musicGain = null;
const SND = {};
const loops = {};
const audioOn = () => !state.muted && platformAudio && !paused;
async function loadSound(key, file) {
  try {
    const emb = window.__AUDIO && window.__AUDIO[file];
    const buf = emb ? Uint8Array.from(atob(emb), (c) => c.charCodeAt(0)).buffer : await (await fetch('./audio/' + file)).arrayBuffer();
    SND[key] = await ac.decodeAudioData(buf);
  } catch (e) { /* game works without this sound */ }
}
function ensureAudio() {
  if (!ac) {
    try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
    for (const k of ['washer', 'spray', 'wipe', 'pop', 'sparkle', 'coin', 'win', 'unlock', 'pick']) loadSound(k, k + '.mp3');
    const ogg = new Audio().canPlayType('audio/ogg; codecs=vorbis');
    loadSound('music', ogg ? 'music.ogg' : 'music.mp3').then(() => {
      if (!SND.music) return;
      const src = ac.createBufferSource(); src.buffer = SND.music; src.loop = true;
      musicGain = ac.createGain(); musicGain.gain.value = 0;
      src.connect(musicGain).connect(ac.destination); src.start();
      applyAudio();
    });
  }
  if (ac && audioOn() && ac.state === 'suspended') ac.resume();
}
function applyAudio() {
  if (!ac) return;
  if (musicGain) musicGain.gain.setTargetAtTime(audioOn() ? 0.13 : 0, ac.currentTime, 0.1);
  for (const l of Object.values(loops)) l.g.gain.setTargetAtTime(audioOn() ? l.want : 0, ac.currentTime, 0.05);
  if (audioOn() && ac.state === 'suspended') ac.resume();
}
function sfx(name, vol = 0.6, rate = 1) {
  if (!ac || !SND[name] || !audioOn()) return;
  const s = ac.createBufferSource(); s.buffer = SND[name]; s.playbackRate.value = rate;
  const g = ac.createGain(); g.gain.value = vol;
  s.connect(g).connect(ac.destination); s.start();
}
function loopVol(name, v) { // continuous scrub/spray/wipe sound, volume follows finger speed
  if (!ac || !SND[name]) return;
  let l = loops[name];
  if (!l) {
    const s = ac.createBufferSource(); s.buffer = SND[name]; s.loop = true;
    const g = ac.createGain(); g.gain.value = 0;
    s.connect(g).connect(ac.destination); s.start();
    l = loops[name] = { s, g, want: 0 };
  }
  l.want = v;
  l.g.gain.setTargetAtTime(audioOn() ? v : 0, ac.currentTime, 0.04);
}

// ---------------------------------------------------------------- drawing helpers
function cv(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function rr(g, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
function lin(g, x0, y0, x1, y1, stops) { const gr = g.createLinearGradient(x0, y0, x1, y1); stops.forEach(([o, c]) => gr.addColorStop(o, c)); return gr; }
function rad(g, x, y, r0, r1, stops, fx, fy) { const gr = g.createRadialGradient(fx ?? x, fy ?? y, r0, x, y, r1); stops.forEach(([o, c]) => gr.addColorStop(o, c)); return gr; }
function star(g, x, y, r1, r2, n = 5) {
  g.beginPath();
  for (let i = 0; i < n * 2; i++) { const a = -Math.PI / 2 + i * Math.PI / n, r = i % 2 ? r2 : r1; g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
  g.closePath();
}
const hsl = (h, s, l, a = 1) => `hsla(${h},${s}%,${l}%,${a})`;
function shine(g, x, y, w, h) { // glossy highlight stripe
  g.save(); g.globalAlpha = 0.25; g.fillStyle = '#fff';
  g.beginPath(); g.moveTo(x, y); g.lineTo(x + w * 0.35, y); g.lineTo(x + w * 0.15, y + h); g.lineTo(x - w * 0.2, y + h); g.closePath(); g.fill(); g.restore();
}

// ---------------------------------------------------------------- the things you clean (all drawn in an 800x800 box)
const OBJECTS = [
  { name: 'Phone', surf: 'glass', draw(g, R, hue) {
    rr(g, 250, 90, 300, 620, 50); g.fillStyle = lin(g, 250, 90, 550, 710, [[0, '#2b2f3a'], [1, '#14161c']]); g.fill();
    rr(g, 268, 130, 264, 540, 30); g.fillStyle = lin(g, 268, 130, 532, 670, [[0, hsl(hue, 80, 62)], [0.55, hsl(hue + 50, 75, 55)], [1, hsl(hue + 110, 70, 45)]]); g.fill();
    for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) { rr(g, 292 + i * 60, 200 + j * 78, 44, 44, 12); g.fillStyle = hsl(hue + i * 40 + j * 25, 70, 75, 0.9); g.fill(); }
    rr(g, 360, 106, 80, 14, 7); g.fillStyle = '#0b0c10'; g.fill();
    shine(g, 300, 130, 200, 540);
  } },
  { name: 'Sneaker', surf: 'cloth', draw(g, R, hue) {
    g.fillStyle = '#f4f4f4'; g.beginPath(); g.moveTo(110, 560); g.quadraticCurveTo(120, 640, 220, 640); g.lineTo(650, 640); g.quadraticCurveTo(720, 640, 710, 575); g.closePath(); g.fill();
    g.fillStyle = '#d9d9d9'; g.fillRect(140, 610, 560, 16);
    g.fillStyle = lin(g, 120, 300, 700, 580, [[0, hsl(hue, 75, 55)], [1, hsl(hue, 70, 40)]]);
    g.beginPath(); g.moveTo(120, 565); g.quadraticCurveTo(110, 420, 230, 380); g.quadraticCurveTo(300, 300, 380, 330); g.lineTo(470, 420);
    g.quadraticCurveTo(600, 450, 690, 520); g.quadraticCurveTo(720, 560, 705, 578); g.closePath(); g.fill();
    g.fillStyle = '#fff'; star(g, 300, 480, 60, 25); g.fill();
    g.strokeStyle = '#fff'; g.lineWidth = 9; g.lineCap = 'round';
    for (let i = 0; i < 4; i++) { g.beginPath(); g.moveTo(370 + i * 28, 360 + i * 20); g.lineTo(420 + i * 28, 345 + i * 22); g.stroke(); }
    g.fillStyle = hsl(hue, 60, 30); g.beginPath(); g.moveTo(230, 380); g.quadraticCurveTo(250, 330, 330, 318); g.lineTo(350, 345); g.quadraticCurveTo(280, 350, 250, 400); g.closePath(); g.fill();
  } },
  { name: 'Frying pan', surf: 'metal', draw(g, R, hue) {
    g.save(); g.translate(540, 560); g.rotate(-0.78); rr(g, -30, 0, 60, 230, 26); g.fillStyle = lin(g, -30, 0, 30, 0, [[0, '#3a2a1e'], [0.5, '#6b4a33'], [1, '#3a2a1e']]); g.fill(); g.restore();
    g.beginPath(); g.arc(360, 380, 250, 0, Math.PI * 2); g.fillStyle = lin(g, 110, 130, 610, 630, [[0, '#9aa3ad'], [1, '#4b5260']]); g.fill();
    g.beginPath(); g.arc(360, 380, 220, 0, Math.PI * 2); g.fillStyle = rad(g, 360, 380, 10, 220, [[0, '#3b3f48'], [1, '#22252b']], 300, 320); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 3; for (let r = 40; r < 220; r += 30) { g.beginPath(); g.arc(360, 380, r, 0, Math.PI * 2); g.stroke(); }
    g.save(); g.globalAlpha = 0.18; g.fillStyle = '#fff'; g.beginPath(); g.ellipse(290, 300, 90, 40, -0.6, 0, Math.PI * 2); g.fill(); g.restore();
  } },
  { name: 'Toy car', surf: 'paint', draw(g, R, hue) {
    g.fillStyle = lin(g, 0, 300, 0, 560, [[0, hsl(hue, 85, 60)], [1, hsl(hue, 80, 38)]]);
    g.beginPath(); g.moveTo(90, 540); g.lineTo(90, 450); g.quadraticCurveTo(100, 410, 170, 400); g.lineTo(260, 390); g.quadraticCurveTo(320, 290, 420, 290);
    g.lineTo(520, 292); g.quadraticCurveTo(580, 300, 620, 390); g.lineTo(690, 405); g.quadraticCurveTo(730, 420, 720, 540); g.closePath(); g.fill();
    g.fillStyle = 'rgba(190,230,255,.95)'; g.beginPath(); g.moveTo(290, 390); g.quadraticCurveTo(330, 315, 410, 312); g.lineTo(410, 390); g.closePath(); g.fill();
    g.beginPath(); g.moveTo(435, 312); g.lineTo(510, 314); g.quadraticCurveTo(560, 320, 590, 390); g.lineTo(435, 390); g.closePath(); g.fill();
    g.fillStyle = '#ffe680'; rr(g, 690, 430, 26, 30, 8); g.fill(); g.fillStyle = '#ff5c5c'; rr(g, 92, 440, 20, 28, 6); g.fill();
    for (const x of [230, 590]) {
      g.beginPath(); g.arc(x, 545, 78, 0, Math.PI * 2); g.fillStyle = '#1d1f24'; g.fill();
      g.beginPath(); g.arc(x, 545, 40, 0, Math.PI * 2); g.fillStyle = lin(g, x - 40, 505, x + 40, 585, [[0, '#e9edf2'], [1, '#8b95a3']]); g.fill();
    }
    shine(g, 300, 400, 300, 120);
  } },
  { name: 'Gold coin', surf: 'metal', draw(g, R, hue) {
    g.beginPath(); g.arc(400, 400, 300, 0, Math.PI * 2); g.fillStyle = rad(g, 400, 400, 20, 300, [[0, '#fff3a8'], [0.6, '#f5c431'], [1, '#c98a06']], 320, 300); g.fill();
    g.beginPath(); g.arc(400, 400, 250, 0, Math.PI * 2); g.strokeStyle = '#b97c00'; g.lineWidth = 10; g.stroke();
    for (let i = 0; i < 36; i++) { const a = i / 36 * Math.PI * 2; g.beginPath(); g.arc(400 + Math.cos(a) * 275, 400 + Math.sin(a) * 275, 7, 0, Math.PI * 2); g.fillStyle = '#d99c10'; g.fill(); }
    star(g, 400, 400, 150, 62); g.fillStyle = lin(g, 250, 250, 550, 550, [[0, '#ffe36b'], [1, '#d89a0a']]); g.fill(); g.strokeStyle = '#b97c00'; g.lineWidth = 6; g.stroke();
  } },
  { name: 'Plate', surf: 'glass', draw(g, R, hue) {
    g.beginPath(); g.arc(400, 400, 310, 0, Math.PI * 2); g.fillStyle = rad(g, 400, 400, 200, 310, [[0, '#ffffff'], [1, '#dfe6ee']]); g.fill();
    g.beginPath(); g.arc(400, 400, 210, 0, Math.PI * 2); g.fillStyle = '#ffffff'; g.fill(); g.strokeStyle = '#e3e9f0'; g.lineWidth = 8; g.stroke();
    g.strokeStyle = hsl(hue, 70, 50); g.lineWidth = 7;
    for (let i = 0; i < 16; i++) { const a = i / 16 * Math.PI * 2; g.beginPath(); g.arc(400 + Math.cos(a) * 262, 400 + Math.sin(a) * 262, 26, 0, Math.PI * 2); g.stroke(); }
    g.fillStyle = hsl(hue + 20, 70, 55); star(g, 400, 400, 70, 30, 8); g.fill();
  } },
  { name: 'Guitar', surf: 'paint', draw(g, R, hue) {
    g.save(); g.translate(400, 400); g.rotate(-0.55);
    rr(g, -26, -380, 52, 360, 8); g.fillStyle = '#5a3a22'; g.fill();
    rr(g, -42, -440, 84, 80, 18); g.fillStyle = '#3b2616'; g.fill();
    g.fillStyle = lin(g, -200, 0, 200, 0, [[0, hsl(hue, 70, 45)], [0.5, hsl(hue + 20, 80, 60)], [1, hsl(hue, 70, 40)]]);
    g.beginPath(); g.ellipse(0, 40, 150, 120, 0, 0, Math.PI * 2); g.fill(); g.beginPath(); g.ellipse(0, 210, 195, 160, 0, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(0, 90, 52, 0, Math.PI * 2); g.fillStyle = '#1b120b'; g.fill();
    rr(g, -60, 250, 120, 26, 8); g.fillStyle = '#2a1a10'; g.fill();
    g.strokeStyle = '#e8e2d0'; g.lineWidth = 2; for (let i = -2; i <= 3; i++) { g.beginPath(); g.moveTo(i * 8 - 4, -420); g.lineTo(i * 8 - 4, 262); g.stroke(); }
    g.restore();
  } },
  { name: 'Robot toy', surf: 'paint', draw(g, R, hue) {
    const c1 = hsl(hue, 65, 58), c2 = hsl(hue, 60, 42);
    g.strokeStyle = '#555'; g.lineWidth = 8; g.beginPath(); g.moveTo(400, 150); g.lineTo(400, 100); g.stroke(); g.beginPath(); g.arc(400, 92, 16, 0, Math.PI * 2); g.fillStyle = '#ff5c5c'; g.fill();
    rr(g, 270, 150, 260, 200, 40); g.fillStyle = lin(g, 270, 150, 530, 350, [[0, c1], [1, c2]]); g.fill();
    for (const x of [340, 460]) { g.beginPath(); g.arc(x, 240, 34, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(x, 240, 16, 0, Math.PI * 2); g.fillStyle = '#1f2a44'; g.fill(); }
    rr(g, 350, 300, 100, 18, 9); g.fillStyle = '#1f2a44'; g.fill();
    rr(g, 240, 370, 320, 260, 46); g.fillStyle = lin(g, 240, 370, 560, 630, [[0, c1], [1, c2]]); g.fill();
    rr(g, 320, 430, 160, 110, 20); g.fillStyle = 'rgba(255,255,255,.85)'; g.fill();
    for (let i = 0; i < 3; i++) { g.beginPath(); g.arc(360 + i * 40, 485, 12, 0, Math.PI * 2); g.fillStyle = hsl(hue + 120 + i * 60, 80, 55); g.fill(); }
    for (const x of [175, 565]) { rr(g, x, 400, 60, 180, 30); g.fillStyle = c2; g.fill(); }
    for (const x of [290, 430]) { rr(g, x, 630, 80, 100, 24); g.fillStyle = c2; g.fill(); }
  } },
  { name: 'Trophy', surf: 'metal', draw(g, R, hue) {
    const gold = lin(g, 200, 0, 600, 0, [[0, '#c88a00'], [0.35, '#ffe27a'], [0.6, '#f2b81f'], [1, '#b07600']]);
    g.lineWidth = 34; g.strokeStyle = gold;
    g.beginPath(); g.arc(240, 270, 80, Math.PI * 0.5, Math.PI * 1.5); g.stroke(); g.beginPath(); g.arc(560, 270, 80, -Math.PI * 0.5, Math.PI * 0.5); g.stroke();
    g.fillStyle = gold; g.beginPath(); g.moveTo(230, 150); g.lineTo(570, 150); g.quadraticCurveTo(570, 470, 400, 480); g.quadraticCurveTo(230, 470, 230, 150); g.fill();
    rr(g, 365, 470, 70, 110, 10); g.fill(); rr(g, 270, 580, 260, 50, 12); g.fill();
    rr(g, 230, 630, 340, 80, 14); g.fillStyle = '#3b2a1c'; g.fill(); rr(g, 300, 650, 200, 40, 6); g.fillStyle = '#e9c25a'; g.fill();
    star(g, 400, 290, 80, 34); g.fillStyle = '#fff6c4'; g.fill();
  } },
  { name: 'Retro TV', surf: 'glass', draw(g, R, hue) {
    g.strokeStyle = '#444'; g.lineWidth = 8; g.beginPath(); g.moveTo(400, 230); g.lineTo(310, 110); g.moveTo(400, 230); g.lineTo(500, 100); g.stroke();
    rr(g, 140, 220, 520, 400, 50); g.fillStyle = lin(g, 140, 220, 660, 620, [[0, hsl(hue, 45, 55)], [1, hsl(hue, 40, 35)]]); g.fill();
    rr(g, 180, 260, 340, 320, 40); g.fillStyle = '#1b1e24'; g.fill();
    rr(g, 195, 275, 310, 290, 34); g.fillStyle = lin(g, 195, 275, 505, 565, [[0, hsl(hue + 160, 60, 60)], [1, hsl(hue + 200, 70, 35)]]); g.fill();
    for (let i = 0; i < 2; i++) { g.beginPath(); g.arc(590, 330 + i * 90, 30, 0, Math.PI * 2); g.fillStyle = '#e9e2cf'; g.fill(); g.fillStyle = '#555'; g.fillRect(586, 305 + i * 90, 8, 26); }
    for (let i = 0; i < 6; i++) { g.fillStyle = '#2a2a2a'; g.fillRect(560, 490 + i * 16, 60, 6); }
    rr(g, 200, 620, 60, 50, 10); g.fillStyle = '#333'; g.fill(); rr(g, 540, 620, 60, 50, 10); g.fill();
    shine(g, 230, 275, 220, 290);
  } },
  { name: 'Brass lota', surf: 'metal', draw(g, R, hue) {
    const brass = lin(g, 180, 0, 620, 0, [[0, '#8a5a12'], [0.35, '#f6cf6a'], [0.55, '#d79b2b'], [1, '#7a4c0c']]);
    g.fillStyle = brass; g.beginPath(); g.ellipse(400, 470, 230, 200, 0, 0, Math.PI * 2); g.fill();
    rr(g, 320, 210, 160, 110, 30); g.fill();
    g.beginPath(); g.ellipse(400, 210, 130, 34, 0, 0, Math.PI * 2); g.fill(); g.beginPath(); g.ellipse(400, 205, 100, 22, 0, 0, Math.PI * 2); g.fillStyle = '#5c3a08'; g.fill();
    g.strokeStyle = '#a8701b'; g.lineWidth = 6; for (const y of [420, 520]) { g.beginPath(); g.ellipse(400, y, 220, 30, 0, 0, Math.PI); g.stroke(); }
    rr(g, 300, 660, 200, 40, 14); g.fillStyle = brass; g.fill();
  } },
  { name: 'Skateboard', surf: 'paint', draw(g, R, hue) {
    g.save(); g.translate(400, 400); g.rotate(-0.4);
    for (const x of [-230, 230]) for (const y of [-80, 80]) { g.beginPath(); g.arc(x, y, 34, 0, Math.PI * 2); g.fillStyle = '#f2f2f2'; g.fill(); }
    rr(g, -340, -110, 680, 220, 110); g.fillStyle = lin(g, -340, 0, 340, 0, [[0, hsl(hue, 80, 55)], [1, hsl(hue + 60, 80, 55)]]); g.fill();
    g.fillStyle = '#fff'; star(g, 0, 0, 80, 34); g.fill(); g.fillStyle = hsl(hue + 180, 80, 50); g.beginPath(); g.arc(-180, 0, 40, 0, Math.PI * 2); g.fill(); g.beginPath(); g.arc(180, 0, 40, 0, Math.PI * 2); g.fill();
    g.restore();
  } },
  { name: 'Wrist watch', surf: 'glass', draw(g, R, hue) {
    rr(g, 330, 60, 140, 680, 40); g.fillStyle = lin(g, 330, 0, 470, 0, [[0, hsl(hue, 35, 25)], [0.5, hsl(hue, 35, 38)], [1, hsl(hue, 35, 25)]]); g.fill();
    g.beginPath(); g.arc(400, 400, 210, 0, Math.PI * 2); g.fillStyle = lin(g, 190, 190, 610, 610, [[0, '#f0f3f7'], [1, '#8f99a6']]); g.fill();
    g.beginPath(); g.arc(400, 400, 180, 0, Math.PI * 2); g.fillStyle = hsl(hue + 180, 30, 18); g.fill();
    g.strokeStyle = '#fff'; g.lineWidth = 6; for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; g.beginPath(); g.moveTo(400 + Math.cos(a) * 150, 400 + Math.sin(a) * 150); g.lineTo(400 + Math.cos(a) * 170, 400 + Math.sin(a) * 170); g.stroke(); }
    g.lineCap = 'round'; g.lineWidth = 12; g.beginPath(); g.moveTo(400, 400); g.lineTo(400, 290); g.stroke(); g.lineWidth = 8; g.beginPath(); g.moveTo(400, 400); g.lineTo(490, 440); g.stroke();
    g.beginPath(); g.arc(400, 400, 12, 0, Math.PI * 2); g.fillStyle = hsl(hue, 80, 55); g.fill();
    shine(g, 260, 230, 220, 300);
  } },
  { name: 'Treasure chest', surf: 'wood', draw(g, R, hue) {
    const wood = lin(g, 0, 250, 0, 650, [[0, '#a8662e'], [1, '#6b3d17']]);
    g.fillStyle = wood; rr(g, 150, 380, 500, 300, 20); g.fill();
    g.beginPath(); g.moveTo(150, 400); g.lineTo(150, 320); g.quadraticCurveTo(400, 170, 650, 320); g.lineTo(650, 400); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(0,0,0,.18)'; g.lineWidth = 4; for (let y = 440; y < 680; y += 50) { g.beginPath(); g.moveTo(155, y); g.lineTo(645, y); g.stroke(); }
    g.fillStyle = '#d9a53a'; for (const x of [200, 560]) { g.fillRect(x, 260, 40, 420); }
    g.fillRect(150, 390, 500, 26);
    rr(g, 360, 400, 80, 100, 14); g.fill(); g.beginPath(); g.arc(400, 445, 14, 0, Math.PI * 2); g.fillStyle = '#3a2410'; g.fill(); g.fillRect(394, 450, 12, 30);
  } },
  { name: 'Laptop', surf: 'glass', draw(g, R, hue) {
    rr(g, 150, 170, 500, 330, 24); g.fillStyle = '#2a2e38'; g.fill();
    rr(g, 172, 192, 456, 286, 12); g.fillStyle = lin(g, 172, 192, 628, 478, [[0, hsl(hue, 75, 60)], [1, hsl(hue + 70, 70, 40)]]); g.fill();
    for (let i = 0; i < 3; i++) { rr(g, 200, 220 + i * 70, 180 + i * 40, 40, 10); g.fillStyle = 'rgba(255,255,255,.55)'; g.fill(); }
    g.fillStyle = lin(g, 0, 500, 0, 600, [[0, '#c9ced8'], [1, '#8f96a3']]);
    g.beginPath(); g.moveTo(110, 520); g.lineTo(690, 520); g.lineTo(740, 600); g.lineTo(60, 600); g.closePath(); g.fill();
    for (let r = 0; r < 3; r++) for (let c = 0; c < 12; c++) { rr(g, 150 + c * 43 + r * 6, 532 + r * 20, 34, 14, 3); g.fillStyle = '#5d6370'; g.fill(); }
    rr(g, 330, 580, 140, 12, 5); g.fillStyle = '#7b828f'; g.fill(); shine(g, 200, 192, 300, 286);
  } },
  { name: 'Game controller', surf: 'paint', draw(g, R, hue) {
    g.fillStyle = lin(g, 120, 260, 680, 560, [[0, hsl(hue, 30, 30)], [1, hsl(hue, 30, 16)]]);
    g.beginPath(); g.moveTo(200, 290); g.quadraticCurveTo(400, 240, 600, 290); g.quadraticCurveTo(720, 320, 700, 520); g.quadraticCurveTo(680, 600, 600, 560);
    g.lineTo(530, 480); g.lineTo(270, 480); g.lineTo(200, 560); g.quadraticCurveTo(120, 600, 100, 520); g.quadraticCurveTo(80, 320, 200, 290); g.fill();
    g.fillStyle = '#d8dbe2'; g.fillRect(205, 345, 30, 90); g.fillRect(175, 375, 90, 30);
    [['#3ddc97', 560, 340], ['#ff5c5c', 610, 390], ['#46b9ff', 510, 390], ['#ffd23f', 560, 440]].forEach(([c, x, y]) => { g.beginPath(); g.arc(x, y, 22, 0, Math.PI * 2); g.fillStyle = c; g.fill(); });
    for (const x of [330, 470]) { g.beginPath(); g.arc(x, 450, 38, 0, Math.PI * 2); g.fillStyle = '#111'; g.fill(); g.beginPath(); g.arc(x, 450, 26, 0, Math.PI * 2); g.fillStyle = '#3b3f48'; g.fill(); }
  } },
  { name: 'Headphones', surf: 'paint', draw(g, R, hue) {
    g.lineWidth = 40; g.lineCap = 'round'; g.strokeStyle = hsl(hue, 60, 45); g.beginPath(); g.arc(400, 420, 230, Math.PI * 1.05, Math.PI * 1.95); g.stroke();
    g.lineWidth = 16; g.strokeStyle = '#2a2e38'; g.beginPath(); g.arc(400, 420, 230, Math.PI * 1.1, Math.PI * 1.9); g.stroke();
    for (const x of [180, 620]) {
      rr(g, x - 70, 380, 140, 210, 60); g.fillStyle = lin(g, x - 70, 0, x + 70, 0, [[0, hsl(hue, 60, 35)], [1, hsl(hue, 60, 55)]]); g.fill();
      rr(g, x - 50, 405, 100, 160, 45); g.fillStyle = '#20232b'; g.fill();
      g.beginPath(); g.arc(x, 485, 28, 0, Math.PI * 2); g.fillStyle = hsl(hue + 40, 70, 60); g.fill();
    }
  } },
  { name: 'Sunglasses', surf: 'glass', draw(g, R, hue) {
    g.strokeStyle = '#1f2a44'; g.lineWidth = 16;
    g.beginPath(); g.moveTo(90, 330); g.lineTo(40, 300); g.moveTo(710, 330); g.lineTo(760, 300); g.stroke();
    for (const x of [235, 565]) {
      rr(g, x - 150, 300, 300, 200, 70); g.fillStyle = '#1f2a44'; g.fill();
      rr(g, x - 132, 318, 264, 164, 58); g.fillStyle = lin(g, x - 132, 318, x + 132, 482, [[0, hsl(hue, 80, 45)], [1, hsl(hue + 60, 80, 22)]]); g.fill();
      shine(g, x - 110, 318, 200, 164);
    }
    rr(g, 370, 330, 60, 26, 12); g.fillStyle = '#1f2a44'; g.fill();
  } },
  { name: 'Football', surf: 'cloth', draw(g, R, hue) {
    g.beginPath(); g.arc(400, 400, 290, 0, Math.PI * 2); g.fillStyle = rad(g, 400, 400, 40, 290, [[0, '#ffffff'], [1, '#cfd5de']], 320, 300); g.fill();
    const pent = (x, y, r) => { g.beginPath(); for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * 2 * Math.PI / 5; g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } g.closePath(); g.fillStyle = '#1f2a44'; g.fill(); };
    pent(400, 400, 75); for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * 2 * Math.PI / 5; pent(400 + Math.cos(a) * 205, 400 + Math.sin(a) * 205, 55); }
    g.strokeStyle = '#9aa3b2'; g.lineWidth = 4; for (let i = 0; i < 5; i++) { const a = -Math.PI / 2 + i * 2 * Math.PI / 5; g.beginPath(); g.moveTo(400 + Math.cos(a) * 75, 400 + Math.sin(a) * 75); g.lineTo(400 + Math.cos(a) * 150, 400 + Math.sin(a) * 150); g.stroke(); }
  } },
  { name: 'Kettle', surf: 'metal', draw(g, R, hue) {
    const body = lin(g, 180, 0, 620, 0, [[0, hsl(hue, 50, 35)], [0.4, hsl(hue, 60, 62)], [1, hsl(hue, 50, 30)]]);
    g.lineWidth = 30; g.strokeStyle = '#2a2e38'; g.beginPath(); g.arc(400, 300, 150, Math.PI * 1.05, Math.PI * 1.95); g.stroke();
    g.fillStyle = body; g.beginPath(); g.moveTo(240, 330); g.lineTo(560, 330); g.quadraticCurveTo(650, 500, 600, 660); g.lineTo(200, 660); g.quadraticCurveTo(150, 500, 240, 330); g.fill();
    g.beginPath(); g.moveTo(600, 470); g.quadraticCurveTo(700, 430, 720, 360); g.lineTo(745, 370); g.quadraticCurveTo(720, 480, 620, 540); g.closePath(); g.fill();
    rr(g, 330, 300, 140, 40, 14); g.fillStyle = '#2a2e38'; g.fill(); rr(g, 180, 650, 440, 30, 10); g.fill();
  } },
  { name: 'Rubber duck', surf: 'paint', draw(g, R, hue) {
    g.fillStyle = rad(g, 400, 520, 40, 260, [[0, '#ffe680'], [1, '#f2b705']], 340, 440); g.beginPath(); g.ellipse(400, 520, 270, 170, 0, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.moveTo(640, 430); g.quadraticCurveTo(720, 380, 700, 470); g.quadraticCurveTo(690, 520, 640, 520); g.fill();
    g.beginPath(); g.arc(330, 300, 140, 0, Math.PI * 2); g.fillStyle = rad(g, 330, 300, 20, 140, [[0, '#ffe680'], [1, '#f2b705']], 290, 250); g.fill();
    g.fillStyle = '#ff8a1f'; g.beginPath(); g.ellipse(180, 330, 75, 34, 0.15, 0, Math.PI * 2); g.fill();
    g.beginPath(); g.arc(345, 265, 20, 0, Math.PI * 2); g.fillStyle = '#1f2a44'; g.fill(); g.beginPath(); g.arc(352, 258, 6, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
    g.strokeStyle = '#e0a100'; g.lineWidth = 8; g.beginPath(); g.arc(470, 520, 110, Math.PI * 0.8, Math.PI * 1.6); g.stroke();
  } },
  { name: 'Bike helmet', surf: 'paint', draw(g, R, hue) {
    g.fillStyle = lin(g, 120, 200, 680, 560, [[0, hsl(hue, 80, 58)], [1, hsl(hue, 80, 38)]]);
    g.beginPath(); g.moveTo(110, 520); g.quadraticCurveTo(120, 200, 420, 190); g.quadraticCurveTo(700, 200, 700, 470); g.lineTo(640, 540); g.lineTo(120, 560); g.closePath(); g.fill();
    g.fillStyle = '#1f2a44'; for (let i = 0; i < 4; i++) { g.beginPath(); g.ellipse(250 + i * 110, 300 + Math.abs(1.5 - i) * 25, 38, 70, -0.3 + i * 0.2, 0, Math.PI * 2); g.fill(); }
    rr(g, 110, 520, 560, 40, 14); g.fillStyle = '#2a2e38'; g.fill();
    g.strokeStyle = 'rgba(255,255,255,.8)'; g.lineWidth = 10; g.beginPath(); g.moveTo(160, 470); g.quadraticCurveTo(400, 420, 660, 460); g.stroke();
  } },
];
const DIRT = [ // what the object is covered in
  { name: 'mud', c: [[92, 64, 38], [120, 84, 50], [70, 50, 30]] },
  { name: 'dust', c: [[150, 140, 125], [175, 166, 150], [120, 112, 100]] },
  { name: 'slime', c: [[96, 150, 52], [128, 178, 60], [70, 118, 40]] },
  { name: 'soot', c: [[52, 52, 56], [70, 70, 76], [36, 36, 40]] },
  { name: 'rust', c: [[160, 82, 34], [190, 104, 46], [128, 62, 26]] },
  { name: 'paint', c: [[235, 64, 110], [60, 150, 235], [250, 205, 40], [70, 200, 120]] },
  { name: 'tar', c: [[30, 30, 36], [48, 46, 52], [20, 20, 24]] },
];
const STAIN = { glass: [120, 130, 140], cloth: [120, 98, 60], metal: [150, 90, 40], paint: [110, 104, 96], wood: [70, 52, 34] };

// ---------------------------------------------------------------- level generation
let L = null; // current level
function makeLevel(n) {
  const R = rng(n * 7919 + 13);
  const obj = OBJECTS[(n - 1) % OBJECTS.length];
  const hue = Math.floor(R() * 360);
  const clean = cv(S, S); const cg = clean.getContext('2d');
  obj.draw(cg, R, hue);
  grain(cg, R, obj.surf);
  // alpha mask -> which grid cells belong to the object
  const a = cg.getImageData(0, 0, S, S).data;
  const inObj = new Uint8Array(G * G);
  for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
    let cnt = 0;
    for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
      const x = Math.floor((gx + (sx + 0.5) / 4) * CELL), y = Math.floor((gy + (sy + 0.5) / 4) * CELL);
      if (a[(y * S + x) * 4 + 3] > 60) cnt++;
    }
    inObj[gy * G + gx] = cnt >= 6 ? 1 : 0;
  }
  const phases = n === 1 ? ['scrub'] : n === 2 ? ['scrub', 'foam'] : ['scrub', 'foam', 'shine'];
  const dirt = DIRT[(n + Math.floor(R() * 3)) % DIRT.length];
  const heavy = n % 5 === 0; // every 5th level: extra dirty, double coins
  const layers = {};
  layers.scrub = makeDirt(clean, R, dirt, heavy ? 1 : Math.min(0.55 + n * 0.03, 0.9));
  if (phases.includes('foam')) layers.foam = makeStain(clean, R, STAIN[obj.surf] || STAIN.paint, Math.min(0.35 + n * 0.02, 0.7));
  if (phases.includes('shine')) layers.shine = makeDull(clean);
  const grids = {};
  for (const p of phases) grids[p] = gridFrom(layers[p], inObj);
  const base = cv(S, S), bg = base.getContext('2d'); // object with a soft floating shadow
  bg.shadowColor = 'rgba(20,40,80,.35)'; bg.shadowBlur = 28; bg.shadowOffsetY = 16; bg.drawImage(clean, 0, 0);
  return { n, obj, clean, base, layers, grids, phases, pi: 0, heavy, t: 0, done: false, startTotal: {}, dirtCol: dirt.c[0] };
}
function grain(g, R, surf) { // fine material texture so objects don't look like flat vector art
  g.save(); g.globalCompositeOperation = 'source-atop';
  const n = surf === 'cloth' || surf === 'wood' ? 9000 : 5000;
  for (let i = 0; i < n; i++) {
    const dark = R() < 0.55;
    g.fillStyle = dark ? `rgba(0,0,0,${0.03 + R() * 0.06})` : `rgba(255,255,255,${0.03 + R() * 0.07})`;
    const s = surf === 'cloth' ? 3 : 2; g.fillRect(R() * S, R() * S, s, s);
  }
  if (surf === 'metal') { // brushed-metal streaks
    for (let i = 0; i < 160; i++) { g.strokeStyle = `rgba(255,255,255,${R() * 0.06})`; g.lineWidth = 1; const y = R() * S; g.beginPath(); g.moveTo(0, y); g.lineTo(S, y + (R() - 0.5) * 40); g.stroke(); }
  }
  if (surf === 'wood') {
    for (let i = 0; i < 60; i++) { g.strokeStyle = `rgba(60,30,10,${0.08 + R() * 0.1})`; g.lineWidth = 2 + R() * 3; const y = R() * S; g.beginPath(); g.moveTo(0, y); g.bezierCurveTo(S * 0.3, y + 15, S * 0.6, y - 15, S, y + 8); g.stroke(); }
  }
  // soft top light / bottom shade = rounder, more 3D look
  g.fillStyle = lin(g, 0, 0, 0, S, [[0, 'rgba(255,255,255,.10)'], [0.55, 'rgba(255,255,255,0)'], [1, 'rgba(0,0,0,.18)']]); g.fillRect(0, 0, S, S);
  g.restore();
}
function blob(g, R, x, y, r) { // irregular, smooth-edged blob
  const k = 9 + Math.floor(R() * 5), pts = [];
  for (let i = 0; i < k; i++) { const ang = i / k * Math.PI * 2, rr2 = r * (0.7 + R() * 0.4); pts.push([x + Math.cos(ang) * rr2, y + Math.sin(ang) * rr2]); }
  g.beginPath();
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let m = mid(pts[k - 1], pts[0]); g.moveTo(m[0], m[1]);
  for (let i = 0; i < k; i++) { const p = pts[i], n = mid(p, pts[(i + 1) % k]); g.quadraticCurveTo(p[0], p[1], n[0], n[1]); }
  g.closePath(); g.fill();
}
const shade = (c, k) => `rgb(${clamp(c[0] * k, 0, 255) | 0},${clamp(c[1] * k, 0, 255) | 0},${clamp(c[2] * k, 0, 255) | 0})`;
function makeDirt(clean, R, dirt, amount) {
  // thick, 3D-looking mud: every blob is lit from the top-left and drops a shadow on the ones below it
  const c = cv(S, S), g = c.getContext('2d');
  const base = dirt.c[0];
  g.fillStyle = shade(base, 0.85); g.fillRect(0, 0, S, S); // full under-coat so nothing shows through
  const count = Math.floor(90 + amount * 170);
  for (let i = 0; i < count; i++) {
    const col = dirt.c[Math.floor(R() * dirt.c.length)];
    const x = R() * S, y = R() * S, r = 22 + R() * 70 * amount + 18;
    g.save();
    g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 12; g.shadowOffsetX = 4; g.shadowOffsetY = 7;
    g.fillStyle = rad(g, x, y, r * 0.1, r * 1.1, [[0, shade(col, 1.28)], [0.55, shade(col, 1.0)], [1, shade(col, 0.72)]], x - r * 0.35, y - r * 0.4);
    blob(g, R, x, y, r);
    g.restore();
    if (R() < 0.35) { // wet glint
      g.fillStyle = 'rgba(255,255,255,.22)'; g.beginPath(); g.ellipse(x - r * 0.3, y - r * 0.35, r * 0.28, r * 0.12, -0.6, 0, Math.PI * 2); g.fill();
    }
  }
  for (let i = 0; i < 3200; i++) { // grit
    const col = dirt.c[Math.floor(R() * dirt.c.length)];
    g.fillStyle = shade(col, 0.6 + R() * 0.7);
    const r = 1 + R() * 3.5; g.fillRect(R() * S, R() * S, r, r);
  }
  g.globalCompositeOperation = 'destination-in'; g.drawImage(clean, 0, 0); g.globalCompositeOperation = 'source-over';
  return c;
}
function makeStain(clean, R, col, amount) {
  const c = cv(S, S), g = c.getContext('2d');
  const count = Math.floor(18 + amount * 40);
  for (let i = 0; i < count; i++) {
    const x = R() * S, y = R() * S, r = 25 + R() * 60;
    g.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${0.55 + R() * 0.3})`; blob(g, R, x, y, r);
    g.strokeStyle = `rgba(${col[0] - 30},${col[1] - 30},${col[2] - 30},.7)`; g.lineWidth = 4; g.stroke();
  }
  for (let i = 0; i < 30; i++) { // drips / streaks
    const x = R() * S, y = R() * S * 0.8;
    g.strokeStyle = `rgba(${col[0]},${col[1]},${col[2]},.6)`; g.lineWidth = 6 + R() * 10; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + R() * 30 - 15, y + 60, x + R() * 20 - 10, y + 90 + R() * 90); g.stroke();
  }
  g.globalCompositeOperation = 'destination-in'; g.drawImage(clean, 0, 0); g.globalCompositeOperation = 'source-over';
  return c;
}
function makeDull(clean) { // faded grey film; polishing it off makes the colours pop
  const c = cv(S, S), g = c.getContext('2d');
  g.fillStyle = 'rgba(150,150,155,.62)'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 1500; i++) { g.fillStyle = `rgba(255,255,255,${Math.random() * 0.12})`; g.fillRect(Math.random() * S, Math.random() * S, 3, 3); }
  g.globalCompositeOperation = 'destination-in'; g.drawImage(clean, 0, 0); g.globalCompositeOperation = 'source-over';
  return c;
}
function gridFrom(layer, inObj) {
  const d = layer.getContext('2d').getImageData(0, 0, S, S).data;
  const grid = new Float32Array(G * G);
  let total = 0;
  for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
    if (!inObj[gy * G + gx]) continue;
    let sum = 0;
    for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
      const x = Math.floor((gx + (sx + 0.5) / 3) * CELL), y = Math.floor((gy + (sy + 0.5) / 3) * CELL);
      sum += d[(y * S + x) * 4 + 3];
    }
    if (sum / 9 > 40) { grid[gy * G + gx] = 1; total++; }
  }
  return { grid, total: Math.max(1, total), left: total };
}

// ---------------------------------------------------------------- tools
const TOOLS = {
  scrub: { label: 'Power-wash the mud!', hint: 'Hold & move to wash', loop: 'washer' },
  foam: { label: 'Foam away the stains!', hint: 'Swipe to spray foam', loop: 'spray' },
  shine: { label: 'Polish it shiny!', hint: 'Swipe to polish', loop: 'wipe' },
};
const brushR = () => 46 + state.up.size * 9;
const power = () => 0.34 + state.up.power * 0.09;
function stamp(x, y, mult = 1) { // one brush dab at logical x,y
  const p = L.phases[L.pi], layer = L.layers[p], g = layer.getContext('2d');
  const r = brushR() * (p === 'foam' ? 1.15 : p === 'scrub' ? 0.85 : 1);
  const pw = power() * mult;
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = rad(g, x, y, 0, r, [[0, `rgba(0,0,0,${clamp(pw * 1.6, 0, 1)})`], [0.7, `rgba(0,0,0,${clamp(pw, 0, 1)})`], [1, 'rgba(0,0,0,0)']]);
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  g.globalCompositeOperation = 'source-over';
  const gr = L.grids[p];
  const r2 = (r * 0.8) ** 2;
  const x0 = Math.max(0, Math.floor((x - r) / CELL)), x1 = Math.min(G - 1, Math.floor((x + r) / CELL));
  const y0 = Math.max(0, Math.floor((y - r) / CELL)), y1 = Math.min(G - 1, Math.floor((y + r) / CELL));
  for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) {
    const i = gy * G + gx;
    if (gr.grid[i] <= 0) continue;
    const cx = (gx + 0.5) * CELL - x, cy = (gy + 0.5) * CELL - y;
    if (cx * cx + cy * cy > r2) continue;
    gr.grid[i] -= pw;
    if (gr.grid[i] <= 0.04) { gr.grid[i] = 0; gr.left--; }
  }
}
const progress = () => { const gr = L.grids[L.phases[L.pi]]; return 1 - gr.left / gr.total; };

// ---------------------------------------------------------------- particles
const parts = [];
function addPart(o) { if (parts.length < 500) parts.push(o); }
function spawnFor(p, x, y, speed) {
  const n = Math.min(4, 1 + Math.floor(speed / 400));
  for (let i = 0; i < n; i++) {
    if (p === 'scrub') spray(x, y, 1);
    if (p === 'foam') addPart({ k: 'bub', x: x + (Math.random() - 0.5) * brushR() * 1.6, y: y + (Math.random() - 0.5) * brushR() * 1.6, vx: 0, vy: -10, life: 1.6 + Math.random(), max: 2.4, r: 8 + Math.random() * 22 });
    if (p === 'shine' && Math.random() < 0.35) addPart({ k: 'spark', x: x + (Math.random() - 0.5) * 90, y: y + (Math.random() - 0.5) * 90, vx: 0, vy: -20, life: 0.6, max: 0.6, r: 10 + Math.random() * 14 });
  }
}
function spray(x, y, n) { // pressure-washer splash at the hit point
  const dc = L.dirtCol || [110, 80, 50];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.6, sp = 180 + Math.random() * 380;
    addPart({ k: 'drop', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0.45, max: 0.45, r: 2 + Math.random() * 3.5 });
  }
  if (Math.random() < 0.5) addPart({ k: 'drip', x: x + (Math.random() - 0.5) * 60, y: y + 10, vx: 0, vy: 90 + Math.random() * 90, life: 1.1, max: 1.1, r: 4 + Math.random() * 4, c: `rgba(${dc[0]},${dc[1]},${dc[2]},.85)` });
  if (Math.random() < 0.3) addPart({ k: 'mist', x, y, vx: (Math.random() - 0.5) * 40, vy: -40, life: 0.6, max: 0.6, r: 40 + Math.random() * 40 });
}
let popT = 0;
function updateParts(dt) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const q = parts[i];
    q.life -= dt; q.x += q.vx * dt; q.y += q.vy * dt;
    if (q.k === 'chip' || q.k === 'drop') q.vy += 1100 * dt;
    if (q.life <= 0) { if (q.k === 'bub' && popT <= 0) { sfx('pop', 0.25, 0.8 + Math.random() * 0.6); popT = 0.06; } parts.splice(i, 1); }
  }
  popT -= dt;
}

// ---------------------------------------------------------------- view / layout
const canvas = $('c'), ctx = canvas.getContext('2d');
let W = 0, H = 0, DPR = 1, view = { x: 0, y: 0, s: 1 };
let bgPattern = null;
function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
  const top = 110, bottom = 30;
  const size = Math.min(W * 0.94, (H - top - bottom) * 0.98);
  view = { x: (W - size) / 2, y: top + (H - top - bottom - size) / 2, s: size / S };
  const t = cv(160, 160), g = t.getContext('2d'); // tiled table top
  g.fillStyle = '#9fd5ef'; g.fillRect(0, 0, 160, 160); g.fillStyle = '#b3def3'; g.fillRect(0, 0, 80, 80); g.fillRect(80, 80, 80, 80);
  g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = 3; g.strokeRect(0, 0, 80, 80); g.strokeRect(80, 80, 80, 80); g.strokeRect(80, 0, 80, 80); g.strokeRect(0, 80, 80, 80);
  bgPattern = ctx.createPattern(t, 'repeat');
}
window.addEventListener('resize', resize);
const toLogical = (px, py) => ({ x: (px - view.x) / view.s, y: (py - view.y) / view.s });

// ---------------------------------------------------------------- input
const ptr = { down: false, x: 0, y: 0, lx: 0, ly: 0, speed: 0, moved: 0, last: 0 };
canvas.addEventListener('pointerdown', (e) => {
  ensureAudio();
  ptr.down = true; ptr.seen = true; ptr.x = ptr.lx = e.clientX; ptr.y = ptr.ly = e.clientY; ptr.last = performance.now();
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  if (L && !L.done && !paused) { const p = toLogical(e.clientX, e.clientY); stamp(p.x, p.y); }
});
canvas.addEventListener('pointermove', (e) => {
  const now = performance.now();
  ptr.x = e.clientX; ptr.y = e.clientY; ptr.seen = true;
  if (!ptr.down || !L || L.done || paused) { ptr.lx = ptr.x; ptr.ly = ptr.y; return; }
  const dx = ptr.x - ptr.lx, dy = ptr.y - ptr.ly, dist = Math.hypot(dx, dy);
  const dtm = Math.max(1, now - ptr.last) / 1000;
  ptr.speed = lerp(ptr.speed, dist / dtm, 0.5);
  const step = brushR() * view.s * 0.3;
  const n = Math.max(1, Math.ceil(dist / step));
  for (let i = 1; i <= n; i++) { const p = toLogical(ptr.lx + dx * i / n, ptr.ly + dy * i / n); stamp(p.x, p.y); }
  const lp = toLogical(ptr.x, ptr.y);
  spawnFor(L.phases[L.pi], lp.x, lp.y, ptr.speed);
  ptr.moved += dist; ptr.lx = ptr.x; ptr.ly = ptr.y; ptr.last = now;
  if (ptr.moved > 60) hideHint();
});
const up = () => { ptr.down = false; ptr.speed = 0; };
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);

// ---------------------------------------------------------------- pause (ads, platform, tab)
const pauseReasons = new Set();
let paused = false;
function setPause(reason, on) {
  if (on) pauseReasons.add(reason); else pauseReasons.delete(reason);
  paused = pauseReasons.size > 0;
  if (paused) up();
  applyAudio();
}
document.addEventListener('visibilitychange', () => { setPause('tab', document.hidden); if (document.hidden) save(); });
window.addEventListener('pagehide', save);

// ---------------------------------------------------------------- HUD
const SPEAKER_ON = '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="#1f2a44" d="M3 9v6h4l5 4V5L7 9H3z"/><path fill="none" stroke="#1f2a44" stroke-width="2" stroke-linecap="round" d="M16 8.5a5 5 0 0 1 0 7M18.8 6a8.5 8.5 0 0 1 0 12"/></svg>';
const SPEAKER_OFF = '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="#1f2a44" d="M3 9v6h4l5 4V5L7 9H3z"/><path stroke="#1f2a44" stroke-width="2" stroke-linecap="round" d="M16 9l6 6M22 9l-6 6"/></svg>';
function hud() {
  $('lvl').textContent = 'Level ' + state.level + (L && L.heavy ? '  ×2' : '');
  $('coins').textContent = fmt(state.coins);
  $('snd').innerHTML = state.muted ? SPEAKER_OFF : SPEAKER_ON;
}
const fmt = (n) => { n = Math.floor(n); return n >= 100000 ? Math.round(n / 1000) + 'k' : n >= 10000 ? (n / 1000).toFixed(1) + 'k' : String(n); };
$('snd').addEventListener('click', () => { ensureAudio(); state.muted = !state.muted; applyAudio(); hud(); save(); });
function phaseUI() {
  const p = L.phases[L.pi];
  $('phase').textContent = (L.phases.length > 1 ? `Step ${L.pi + 1}/${L.phases.length}: ` : '') + TOOLS[p].label;
  $('steps').innerHTML = L.phases.map((_, i) => `<span class="${i < L.pi ? 'done' : i === L.pi ? 'on' : ''}"></span>`).join('');
  if (state.seenHint < 6) showHint(TOOLS[p].hint);
}
let hintOn = false;
function showHint(t) { $('hint').textContent = t; $('hint').style.display = 'block'; hintOn = true; ptr.moved = 0; }
function hideHint() { if (!hintOn) return; hintOn = false; $('hint').style.display = 'none'; state.seenHint++; }
function toast(t) { const el = $('toast'); el.textContent = t; el.classList.remove('show'); void el.offsetWidth; el.classList.add('show'); }

// ---------------------------------------------------------------- level flow
let beforeSnap = null, finishT = 0;
function startLevel() {
  L = makeLevel(state.level);
  for (const k of Object.keys(L.grids)) L.startTotal[k] = L.grids[k].total;
  beforeSnap = cv(240, 240); drawObject(beforeSnap.getContext('2d'), 0, 0, 240 / S, true);
  parts.length = 0; finishT = 0;
  hud(); phaseUI();
  track('level_start', { obj: L.obj.name });
}
function phaseDone() {
  const p = L.phases[L.pi];
  L.layers[p].getContext('2d').clearRect(0, 0, S, S); // tidy up any last specks
  sfx(L.pi === L.phases.length - 1 ? 'sparkle' : 'pick', 0.7);
  if (ac) for (const l of Object.values(loops)) { l.want = 0; l.g.gain.setTargetAtTime(0, ac.currentTime, 0.05); }
  for (let i = 0; i < 14; i++) addPart({ k: 'spark', x: 120 + Math.random() * 560, y: 120 + Math.random() * 560, vx: 0, vy: -30, life: 0.9, max: 0.9, r: 12 + Math.random() * 16 });
  if (L.pi < L.phases.length - 1) { L.pi++; toast(['Nice!', 'Great!', 'Clean!'][L.pi % 3]); phaseUI(); return; }
  L.done = true; finishT = 1.1; toast(L.heavy ? 'Super clean!' : 'Sparkling!');
}
let reward = 0, tripled = false, levelsSinceAd = 0;
function showEnd() {
  const par = 14 + L.phases.length * 13;
  const st = L.t <= par ? 3 : L.t <= par * 1.6 ? 2 : 1;
  reward = Math.round((25 + state.level * 6) * [1, 1, 1.2, 1.5][st] * (1 + 0.12 * state.up.bonus) * (L.heavy ? 2 : 1));
  tripled = false;
  $('stars').innerHTML = [1, 2, 3].map((i) => `<span class="${i <= st ? '' : 'off'}">★</span>`).join('');
  $('earn').textContent = '+' + fmt(reward);
  const oi = OBJECTS.indexOf(L.obj), isNew = !state.coll.includes(oi);
  const have = state.coll.length + (isNew ? 1 : 0);
  $('coll').innerHTML = (isNew ? `<b>New for your shelf: ${L.obj.name}!</b><br>` : '') +
    `Collection ${have}/${OBJECTS.length}` + (have >= OBJECTS.length ? ' (complete! now they get dirtier)' : '');
  $('endTitle').textContent = L.heavy ? 'Super clean! ×2' : ['Sparkling clean!', 'Spotless!', 'Like new!', 'So satisfying!'][state.level % 4];
  const bctx = $('before').getContext('2d'); bctx.clearRect(0, 0, 240, 240); bctx.drawImage(beforeSnap, 0, 0);
  const actx = $('after').getContext('2d'); actx.clearRect(0, 0, 240, 240); drawObject(actx, 0, 0, 240 / S, false);
  $('triple').style.display = rewardedOk() ? '' : 'none';
  $('triple').disabled = false;
  $('end').style.display = 'grid';
  sfx('win', 0.6);
  track('level_complete', { obj: L.obj.name, sec: Math.round(L.t), stars: st });
}
function collect(mult) {
  state.coins += reward * mult;
  state.cleaned++; state.level++;
  const oi = OBJECTS.indexOf(L.obj);
  if (!state.coll.includes(oi)) state.coll.push(oi);
  sfx('coin', 0.7); save();
}
$('next').addEventListener('click', () => {
  ensureAudio();
  if (!tripled) collect(1);
  $('end').style.display = 'none';
  levelsSinceAd++;
  if (state.level >= 4 && levelsSinceAd >= 2) { levelsSinceAd = 0; maybeInterstitial(); }
  startLevel();
});
$('triple').addEventListener('click', () => { ensureAudio(); showRewarded('triple'); });
$('shopBtn').addEventListener('click', () => { if (!tripled) { collect(1); tripled = true; $('triple').style.display = 'none'; $('earn').textContent = 'collected'; } openShop(); });

// ---------------------------------------------------------------- shelf (collection goal)
const shelfThumbs = [];
function shelfThumb(i, owned) {
  const key = i + (owned ? 'o' : 'x');
  if (shelfThumbs[key]) return shelfThumbs[key];
  const c = cv(120, 120), g = c.getContext('2d'), t = cv(S, S), tg = t.getContext('2d');
  OBJECTS[i].draw(tg, rng(i + 1), (i * 47) % 360);
  if (!owned) { tg.globalCompositeOperation = 'source-atop'; tg.fillStyle = '#9aa6bd'; tg.fillRect(0, 0, S, S); }
  g.drawImage(t, 0, 0, 120, 120);
  return (shelfThumbs[key] = c.toDataURL());
}
function openShelf() {
  const have = new Set(state.coll);
  if (L && L.done) have.add(OBJECTS.indexOf(L.obj));
  $('shelfInfo').textContent = `Cleaned ${have.size} of ${OBJECTS.length}. Grey ones are still waiting for you!`;
  $('shelfGrid').innerHTML = OBJECTS.map((o, i) =>
    `<div style="background:#eef6fb;border-radius:10px;padding:4px;text-align:center;font-size:10px;font-weight:700">
       <img src="${shelfThumb(i, have.has(i))}" style="width:100%;display:block" alt="">${have.has(i) ? o.name : '?'}</div>`).join('');
  $('end').style.display = 'none'; $('shelf').style.display = 'grid';
}
$('shelfBtn').addEventListener('click', () => { ensureAudio(); openShelf(); });
$('shelfClose').addEventListener('click', () => { $('shelf').style.display = 'none'; if (L && L.done) $('end').style.display = 'grid'; });

// ---------------------------------------------------------------- upgrades
const UPS = [
  { k: 'size', name: 'Bigger sponge', desc: 'Clean a wider area', ic: '<svg viewBox="0 0 24 24" width="26" height="26"><rect x="3" y="7" width="18" height="10" rx="3" fill="#ffd23f"/><rect x="3" y="13" width="18" height="4" rx="2" fill="#3ddc97"/></svg>', base: 60, mul: 1.75 },
  { k: 'power', name: 'Stronger soap', desc: 'Each swipe removes more', ic: '<svg viewBox="0 0 24 24" width="26" height="26"><circle cx="9" cy="10" r="5" fill="#9fdcff"/><circle cx="16" cy="14" r="4" fill="#cdeeff"/><circle cx="13" cy="6" r="2.5" fill="#e6f7ff"/></svg>', base: 80, mul: 1.8 },
  { k: 'bonus', name: 'Better pay', desc: '+12% coins per job', ic: '<svg viewBox="0 0 24 24" width="26" height="26"><circle cx="12" cy="12" r="8" fill="#ffcf33"/><path d="M12 7v10M9 10h5a2 2 0 0 1 0 4H9" stroke="#b07600" stroke-width="2" fill="none"/></svg>', base: 120, mul: 1.9 },
];
const upCost = (u) => Math.round(u.base * Math.pow(u.mul, state.up[u.k]));
function openShop() { renderShop(); $('end').style.display = 'none'; $('shop').style.display = 'grid'; }
function renderShop() {
  $('ups').innerHTML = UPS.map((u) => {
    const max = state.up[u.k] >= 8, cost = upCost(u);
    return `<div class="up"><div class="ic">${u.ic}</div><div class="tx"><b>${u.name} ${'•'.repeat(state.up[u.k])}</b><small>${u.desc}</small></div>
      <button class="b" data-k="${u.k}" ${max || state.coins < cost ? 'disabled' : ''}>${max ? 'MAX' : '<span class="coin"></span>' + fmt(cost)}</button></div>`;
  }).join('');
  $('freeCoins').style.display = rewardedOk() ? '' : 'none';
  hud();
}
$('ups').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-k]'); if (!b || b.disabled) return;
  const u = UPS.find((x) => x.k === b.dataset.k), cost = upCost(u);
  if (state.coins < cost) return;
  state.coins -= cost; state.up[u.k]++; sfx('unlock', 0.6); save(); renderShop();
  track('upgrade', { k: u.k, lvl: state.up[u.k] });
});
$('shopClose').addEventListener('click', () => {
  $('shop').style.display = 'none';
  if (L.done) { levelsSinceAd++; if (state.level >= 4 && levelsSinceAd >= 2) { levelsSinceAd = 0; maybeInterstitial(); } startLevel(); }
});
$('freeCoins').addEventListener('click', () => { ensureAudio(); showRewarded('free_coins'); });

// ---------------------------------------------------------------- ads (Playgama Bridge; nothing happens without the SDK)
let pendingReward = null;
const rewardedOk = () => pgReady && pg.advertisement && pg.advertisement.isRewardedSupported;
function adState(st) { if (st === 'opened') setPause('ad', true); if (st === 'closed' || st === 'failed') setPause('ad', false); }
function showRewarded(kind) {
  if (!rewardedOk() || pendingReward) return;
  pendingReward = kind;
  try { pg.advertisement.showRewarded(kind); } catch (e) { pendingReward = null; }
}
function grantReward(kind) { // only for an ad watched to the end
  if (kind === 'triple' && !tripled) { collect(3); tripled = true; $('triple').style.display = 'none'; $('earn').textContent = '+' + fmt(reward * 3) + ' collected'; }
  if (kind === 'free_coins') { state.coins += 50 + state.level * 15; sfx('coin', 0.7); save(); renderShop(); }
  hud();
}
function maybeInterstitial() {
  if (pgReady && pg.advertisement && pg.advertisement.isInterstitialSupported) {
    try { pg.advertisement.showInterstitial('between_levels'); } catch (e) { /* ignore */ }
  }
}
async function initPlatform() {
  if (yt) {
    try {
      yt.system.onPause(() => setPause('platform', true));
      yt.system.onResume(() => setPause('platform', false));
      platformAudio = yt.system.isAudioEnabled();
      yt.system.onAudioEnabledChange((on) => { platformAudio = on; applyAudio(); });
    } catch (e) { /* ignore */ }
  }
  if (!pg) return;
  try {
    await Promise.race([pg.initialize(), new Promise((_, no) => setTimeout(() => no(new Error('sdk timeout')), 8000))]);
    pgReady = true;
    const E = pg.EVENT_NAME;
    if (pg.platform.isAudioEnabled === false) platformAudio = false;
    pg.platform.on(E.PAUSE_STATE_CHANGED, (p) => setPause('platform', p));
    pg.platform.on(E.AUDIO_STATE_CHANGED, (on) => { platformAudio = on; applyAudio(); });
    pg.advertisement.on(E.INTERSTITIAL_STATE_CHANGED, adState);
    pg.advertisement.on(E.REWARDED_STATE_CHANGED, (st) => {
      adState(st);
      if (st === 'rewarded' && pendingReward) grantReward(pendingReward);
      if (st === 'closed' || st === 'failed') pendingReward = null;
    });
  } catch (e) { pgReady = false; }
}

// ---------------------------------------------------------------- render
function drawObject(g, ox, oy, sc, withDirt) {
  g.save(); g.translate(ox, oy); g.scale(sc, sc);
  g.drawImage(L.base, 0, 0);
  if (withDirt || !L.done) for (const p of [...L.phases].reverse()) {
    const idx = L.phases.indexOf(p);
    if (withDirt || idx >= L.pi) g.drawImage(L.layers[p], 0, 0);
  }
  g.restore();
}
function drawTool(g, p, x, y) {
  g.save(); g.translate(x, y);
  const t = performance.now() / 1000;
  if (p === 'scrub') { // pressure-washer gun below-right of the finger, water jet to the finger
    const gx = 120, gy = 190, on = ptr.down || hintOn;
    if (on) {
      const jit = () => (Math.random() - 0.5) * 6;
      g.lineCap = 'round';
      g.strokeStyle = 'rgba(160,220,255,.35)'; g.lineWidth = 22; g.beginPath(); g.moveTo(gx - 40, gy - 70); g.lineTo(jit(), jit()); g.stroke();
      g.strokeStyle = 'rgba(220,245,255,.95)'; g.lineWidth = 8; g.beginPath(); g.moveTo(gx - 40, gy - 70); g.quadraticCurveTo(gx * 0.4 + jit(), gy * 0.4 + jit(), jit(), jit()); g.stroke();
      g.fillStyle = 'rgba(255,255,255,.7)'; g.beginPath(); g.arc(0, 0, 16 + Math.random() * 6, 0, Math.PI * 2); g.fill();
    } else { g.strokeStyle = 'rgba(255,255,255,.9)'; g.lineWidth = 3; g.beginPath(); g.arc(0, 0, 18, 0, Math.PI * 2); g.stroke(); }
    g.translate(gx, gy); g.rotate(-0.95);
    rr(g, -18, -10, 120, 30, 10); g.fillStyle = '#ffcc33'; g.fill(); // gun body
    rr(g, -60, -6, 50, 18, 6); g.fillStyle = '#3b3f48'; g.fill();   // lance
    rr(g, 40, 14, 26, 60, 10); g.fillStyle = '#2d6cdf'; g.fill();   // grip
    rr(g, 18, 18, 14, 26, 5); g.fillStyle = '#1f2a44'; g.fill();     // trigger
  }
  if (p === 'foam') { g.translate(46, -64); g.rotate(-0.5); rr(g, -22, -10, 44, 80, 12); g.fillStyle = '#46b9ff'; g.fill(); rr(g, -14, -36, 28, 30, 6); g.fillStyle = '#fff'; g.fill(); rr(g, -34, -40, 24, 10, 4); g.fillStyle = '#ff6fa5'; g.fill(); }
  if (p === 'shine') { g.rotate(Math.sin(t * 10) * (ptr.down ? 0.2 : 0.03)); g.fillStyle = '#ff8fc0'; rr(g, -50, -36, 100, 72, 18); g.fill(); g.strokeStyle = '#ff6fa5'; g.lineWidth = 4; g.beginPath(); g.moveTo(-40, 0); g.quadraticCurveTo(0, 18, 40, 0); g.stroke(); }
  g.restore();
}
function drawParts(g) {
  for (const q of parts) {
    const a = clamp(q.life / q.max, 0, 1);
    if (q.k === 'chip') { g.globalAlpha = a; g.fillStyle = q.c; g.fillRect(q.x - q.r / 2, q.y - q.r / 2, q.r, q.r); }
    if (q.k === 'drop') { g.globalAlpha = a; g.fillStyle = 'rgba(210,240,255,.95)'; g.beginPath(); g.arc(q.x, q.y, q.r, 0, Math.PI * 2); g.fill(); }
    if (q.k === 'drip') { g.globalAlpha = a; g.fillStyle = q.c; g.beginPath(); g.ellipse(q.x, q.y, q.r * 0.7, q.r * 1.6, 0, 0, Math.PI * 2); g.fill(); }
    if (q.k === 'mist') { g.globalAlpha = a * 0.35; g.fillStyle = rad(g, q.x, q.y, 0, q.r, [[0, '#ffffff'], [1, 'rgba(255,255,255,0)']]); g.beginPath(); g.arc(q.x, q.y, q.r, 0, Math.PI * 2); g.fill(); }
    if (q.k === 'bub') {
      g.globalAlpha = Math.min(1, a * 1.5);
      g.beginPath(); g.arc(q.x, q.y, q.r, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,.75)'; g.fill(); g.strokeStyle = 'rgba(160,210,255,.9)'; g.lineWidth = 2; g.stroke();
      g.beginPath(); g.arc(q.x - q.r * 0.35, q.y - q.r * 0.35, q.r * 0.25, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
    }
    if (q.k === 'spark') { g.globalAlpha = a; g.fillStyle = '#fffbe0'; star(g, q.x, q.y, q.r * (0.6 + a * 0.4), q.r * 0.22, 4); g.fill(); }
  }
  g.globalAlpha = 1;
}
function render() {
  const g = ctx;
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
  g.fillStyle = bgPattern || '#9fd5ef'; g.fillRect(0, 0, W, H);
  if (!L) return;
  // soft shadow + round mat under the object
  const cx = view.x + S * view.s / 2, cy = view.y + S * view.s / 2;
  g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath(); g.arc(cx, cy, S * view.s * 0.5, 0, Math.PI * 2); g.fill();
  drawObject(g, view.x, view.y, view.s, false);
  if (L.done) { // victory gleam sweeping across
    const k = clamp(1 - finishT / 1.1, 0, 1);
    g.save(); g.globalCompositeOperation = 'lighter'; g.globalAlpha = 0.35 * Math.sin(k * Math.PI);
    g.fillStyle = lin(g, view.x + k * S * view.s - 120, 0, view.x + k * S * view.s + 120, 0, [[0, 'rgba(255,255,255,0)'], [0.5, '#fff'], [1, 'rgba(255,255,255,0)']]);
    g.fillRect(view.x, view.y, S * view.s, S * view.s); g.restore();
  }
  g.save(); g.translate(view.x, view.y); g.scale(view.s, view.s); drawParts(g); g.restore();
  if (!L.done && !paused && ptr.seen && (ptr.down || matchMedia('(pointer: fine)').matches)) drawTool(g, L.phases[L.pi], ptr.x, ptr.y);
  if (hintOn) { // tutorial hand swiping
    const t = performance.now() / 1000, hx = cx + Math.sin(t * 2.4) * S * view.s * 0.25, hy = cy + Math.cos(t * 4.8) * 30;
    drawTool(g, L.phases[L.pi], hx, hy);
    g.beginPath(); g.arc(hx + 10, hy + 40, 18, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,.85)'; g.fill();
  }
}

// ---------------------------------------------------------------- main loop (no setTimeout game logic)
let last = performance.now(), firstFrame = true;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (!paused && L) {
    if (!L.done) {
      L.t += dt;
      const p = L.phases[L.pi];
      if (p === 'scrub') { // the washer cleans even when the finger holds still
        loopVol('washer', ptr.down ? 0.5 : 0);
        if (ptr.down) { const lp = toLogical(ptr.x, ptr.y); stamp(lp.x, lp.y, dt * 5); spray(lp.x, lp.y, 2); }
      } else loopVol(TOOLS[p].loop, ptr.down ? clamp(ptr.speed / 1500, 0, 1) * 0.6 : 0);
      ptr.speed *= Math.pow(0.02, dt); // decays when the finger stops
      const pr = progress();
      $('fill').style.width = (pr * 100).toFixed(1) + '%';
      if (pr >= 0.965) phaseDone();
    } else if (finishT > 0) {
      finishT -= dt;
      if (finishT <= 0 && $('end').style.display !== 'grid' && $('shop').style.display !== 'grid') showEnd();
    }
    updateParts(dt);
  }
  render();
  if (firstFrame) { firstFrame = false; if (yt) { try { yt.game.firstFrameReady(); } catch (e) { /* ignore */ } } }
}

// ---------------------------------------------------------------- boot
async function boot() {
  resize();
  await initPlatform();
  await loadSave();
  if (pgReady && pg.platform.isAudioEnabled === false) platformAudio = false;
  startLevel();
  const today = new Date().toISOString().slice(0, 10); // daily bonus brings players back
  if (state.day && state.day !== today) { const b = 40 + state.level * 10; state.coins += b; toast('Daily bonus +' + fmt(b)); }
  if (state.day !== today) { state.day = today; save(); }
  hud();
  requestAnimationFrame(frame);
  const load = $('load'); load.style.opacity = '0';
  requestAnimationFrame(() => requestAnimationFrame(() => { load.style.display = 'none'; }));
  if (yt) { try { yt.game.gameReady(); } catch (e) { /* ignore */ } }
  if (pgReady) { try { pg.platform.sendMessage('game_ready'); } catch (e) { /* ignore */ } }
}
boot();

// test hooks (harmless in production)
window.__game = {
  get state() { return state; }, get level() { return L; }, progress, stamp: (x, y) => stamp(x, y),
  cover(w, h, title = true) { // store cover: half-dirty / half-clean objects + sponge
    const c = cv(w, h), g = c.getContext('2d');
    g.fillStyle = lin(g, 0, 0, w, h, [[0, '#7fd3ff'], [1, '#c6a8ff']]); g.fillRect(0, 0, w, h);
    const picks = w >= h ? [[3, 0.3, 0.58, 0.5], [9, 0.72, 0.6, 0.42]] : [[3, 0.5, 0.45, 0.62], [9, 0.5, 0.78, 0.45]];
    for (const [n, fx, fy, fs] of picks) {
      const lv = makeLevel(n), size = Math.min(w, h) * fs * (w >= h ? 1.25 : 1), x = w * fx - size / 2, y = h * fy - size / 2;
      g.save(); g.fillStyle = 'rgba(255,255,255,.55)'; g.beginPath(); g.arc(w * fx, h * fy, size * 0.5, 0, Math.PI * 2); g.fill(); g.restore();
      g.drawImage(lv.clean, x, y, size, size);
      g.save(); g.beginPath(); g.rect(x, y, size / 2, size); g.clip(); g.drawImage(lv.layers.scrub, x, y, size, size); g.restore();
      for (let i = 0; i < 6; i++) { g.fillStyle = '#fffbe0'; star(g, x + size * (0.55 + Math.random() * 0.4), y + size * (0.15 + Math.random() * 0.7), size * 0.05, size * 0.012, 4); g.fill(); }
    }
    const k = Math.min(w, h) / 800;
    g.save(); g.translate(w * (w >= h ? 0.5 : 0.62), h * (w >= h ? 0.62 : 0.5)); g.scale(k * 2.2, k * 2.2); g.rotate(-0.2);
    rr(g, -48, -30, 96, 60, 16); g.fillStyle = '#ffd23f'; g.fill(); rr(g, -48, 10, 96, 22, 10); g.fillStyle = '#3ddc97'; g.fill(); g.restore();
    if (title) {
      g.font = `900 ${Math.round(Math.min(w, h) * 0.13)}px "Segoe UI", Arial, sans-serif`; g.textAlign = 'center';
      g.lineWidth = Math.min(w, h) * 0.025; g.strokeStyle = '#1f2a44'; g.fillStyle = '#ffffff';
      const ty = h * (w >= h ? 0.17 : 0.13);
      g.strokeText('Scrub & Shine', w / 2, ty); g.fillText('Scrub & Shine', w / 2, ty);
    }
    return c;
  },
  sheet() { // all objects in one picture (for checking the art)
    const cols = 6, rows = Math.ceil(OBJECTS.length / cols), c = cv(cols * 200, rows * 200), g = c.getContext('2d');
    g.fillStyle = '#9fd5ef'; g.fillRect(0, 0, c.width, c.height);
    OBJECTS.forEach((o, i) => { const lv = makeLevel(i + 1); g.drawImage(lv.base, (i % cols) * 200, Math.floor(i / cols) * 200, 200, 200); });
    return c.toDataURL('image/jpeg', 0.8);
  },
  autoClean() { for (let y = 20; y < S; y += 30) for (let x = 20; x < S; x += 30) stamp(x, y); },
};
})();
