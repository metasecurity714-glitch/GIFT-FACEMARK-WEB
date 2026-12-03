/* GIFT FACEMARK – face attendance web app
   Runs in the phone browser. Camera frames come from the ESP32-CAM (/capture),
   recognition is done on the phone (face-api.js), results go to the OLED (/display). */
(() => {
'use strict';

/* ---------- constants ---------- */
const MODEL_URLS = ['models/', 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/model/'];
const KEY = 'gift_facemark_v1';
const MIN_FACE_W = 90;          // px in 640x480 frame for recognition
const REG_SAMPLES = 6;
const REG_MIN_SCORE = 0.85;
const REG_MIN_W = 110;
const DUP_REG_DIST = 0.45;      // refuse to register a face that matches an existing student this closely
const AMBIG_MARGIN = 0.04;      // best match must beat second-best student by this much
const UNKNOWN_EXTRA = 0.05;     // distance above threshold before a face is called "not registered"

/* ---------- tiny helpers ---------- */
const $ = id => document.getElementById(id);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function todayStr(d = new Date()) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function timeStr(d = new Date()) { return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); }
function ascii(s) {
  s = String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E]/g, '').trim();
  return s;
}
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, ms);
}

/* ---------- storage ---------- */
let db = { students: [], attendance: [], settings: { camUrl: '', thr: 0.5, conf: 3, session: 'General' } };
const descCache = new Map();    // student id -> Float32Array[]

function enc(f32) {
  const u8 = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
  let s = ''; for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s);
}
function dec(b64) {
  const s = atob(b64), u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return new Float32Array(u8.buffer);
}
function rebuildCache() {
  descCache.clear();
  db.students.forEach(s => {
    try { descCache.set(s.id, (s.desc || []).map(dec).filter(d => d.length === 128)); }
    catch (e) { descCache.set(s.id, []); }
  });
}
function loadDb() {
  try {
    const j = localStorage.getItem(KEY);
    if (j) {
      const o = JSON.parse(j);
      db.students = Array.isArray(o.students) ? o.students : [];
      db.attendance = Array.isArray(o.attendance) ? o.attendance : [];
      db.settings = Object.assign(db.settings, o.settings || {});
    }
  } catch (e) { console.warn('load failed', e); }
  rebuildCache();
}
function saveDb() {
  try { localStorage.setItem(KEY, JSON.stringify(db)); return true; }
  catch (e) { toast('Could not save – browser storage full or blocked. Export a backup!', 5000); return false; }
}

/* ---------- camera / ESP32 ---------- */
function isEspOrigin() {
  return location.protocol === 'http:' && (/^\d{1,3}(\.\d{1,3}){3}$/.test(location.hostname) || /\.local$/i.test(location.hostname));
}
function camBase() {
  if (isEspOrigin()) return location.origin;
  let u = (db.settings.camUrl || '').trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  return u.replace(/\/+$/, '');
}
async function fetchT(url, opt = {}, ms = 6000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, Object.assign({ cache: 'no-store', signal: c.signal }, opt)); }
  finally { clearTimeout(t); }
}
async function grabFrame() {
  const base = camBase();
  if (!base) throw new Error('Camera address not set (Settings)');
  const r = await fetchT(base + '/capture?t=' + Date.now());
  if (!r.ok) throw new Error('Camera HTTP ' + r.status);
  const b = await r.blob();
  if (!b.size) throw new Error('Empty frame');
  return await createImageBitmap(b);
}
function sendOled(status, name, roll) {
  const base = camBase(); if (!base) return;
  const body = [ascii(status), ascii(name), ascii(roll)].join('\n');
  fetchT(base + '/display', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body }, 4000).catch(() => {});
}
function setConn(ok, msg) {
  const c = $('conn');
  c.className = 'pill ' + (ok ? 'ok' : 'off');
  c.textContent = ok ? 'Camera: connected' : (msg || 'Camera: not connected');
}

/* ---------- face models ---------- */
let modelsReady = false, modelsLoading = null;
async function ensureModels(setMsg) {
  if (modelsReady) return;
  if (modelsLoading) return modelsLoading;
  modelsLoading = (async () => {
    if (!window.faceapi) throw new Error('Face library failed to load. Phone needs internet (mobile data) for the first load.');
    setMsg && setMsg('Loading face models…');
    try { await faceapi.tf.setBackend('webgl'); await faceapi.tf.ready(); }
    catch (e) { try { await faceapi.tf.setBackend('cpu'); await faceapi.tf.ready(); } catch (e2) {} }
    let lastErr;
    for (const url of MODEL_URLS) {
      try {
        await faceapi.nets.ssdMobilenetv1.loadFromUri(url);
        await faceapi.nets.faceLandmark68Net.loadFromUri(url);
        await faceapi.nets.faceRecognitionNet.loadFromUri(url);
        modelsReady = true; return;
      } catch (e) { lastErr = e; }
    }
    throw new Error('Could not load face models (' + (lastErr && lastErr.message || 'network') + ')');
  })();
  try { await modelsLoading; } finally { modelsLoading = null; }
}
const detOpts = () => new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5, maxResults: 5 });

/* ---------- matching ---------- */
function dist(a, b) { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); }
function bestMatches(desc) {
  const list = [];
  for (const s of db.students) {
    const ds = descCache.get(s.id) || []; if (!ds.length) continue;
    // average of the 2 closest samples -> robust against one odd sample
    const all = ds.map(d => dist(d, desc)).sort((x, y) => x - y);
    const m = all.length > 1 ? (all[0] + all[1]) / 2 : all[0];
    list.push({ s, d: m, min: all[0] });
  }
  list.sort((a, b) => a.d - b.d);
  return list;
}
function decide(desc) {
  const thr = Number(db.settings.thr) || 0.5;
  const l = bestMatches(desc);
  if (!l.length) return { kind: 'unknown', d: 9 };
  const b = l[0], sec = l[1] ? l[1].d : 9;
  if (b.d <= thr && (sec - b.d >= AMBIG_MARGIN)) return { kind: 'known', s: b.s, d: b.d };
  if (b.d > thr + UNKNOWN_EXTRA) return { kind: 'unknown', d: b.d };
  return { kind: 'unsure', d: b.d };
}

/* ---------- attendance ---------- */
function currentSession() { return ($('session').value || 'General').trim() || 'General'; }
function markAttendance(s) {
  const date = todayStr(), session = currentSession();
  const dup = db.attendance.find(a => a.sid === s.id && a.date === date && a.session === session);
  if (dup) return { status: 'dup', rec: dup };
  const rec = { id: uid(), sid: s.id, roll: s.roll, name: s.name, cls: s.cls || '', date, time: timeStr(), session };
  db.attendance.push(rec);
  if (!saveDb()) { db.attendance.pop(); return { status: 'error' }; }
  return { status: 'present', rec };
}

/* ---------- canvas drawing ---------- */
const cvLive = $('cv'), cvReg = $('cvReg');
function drawFrame(cv, bmp) {
  if (cv.width !== bmp.width || cv.height !== bmp.height) { cv.width = bmp.width; cv.height = bmp.height; }
  cv.getContext('2d').drawImage(bmp, 0, 0);
}
function drawBox(cv, box, color, label) {
  const g = cv.getContext('2d'); g.lineWidth = Math.max(3, cv.width / 200); g.strokeStyle = color;
  g.strokeRect(box.x, box.y, box.width, box.height);
  if (label) {
    const fs = Math.max(16, cv.width / 32); g.font = '600 ' + fs + 'px sans-serif';
    const w = g.measureText(label).width + 12, y = Math.max(0, box.y - fs - 8);
    g.fillStyle = color; g.fillRect(box.x, y, w, fs + 8);
    g.fillStyle = '#04101c'; g.fillText(label, box.x + 6, y + fs);
  }
}

/* ---------- main loop ---------- */
let running = false, loopActive = false, tab = 'live';
let streak = { key: null, n: 0 };
const lastOled = {};
let lastFps = 0;

function setResult(cls, html) { const r = $('result'); r.className = 'result ' + cls; r.innerHTML = html; }

async function startCamera() {
  if (running) return;
  if (!camBase()) { toast('Set the ESP32-CAM address in Settings first'); showTab('set'); return; }
  running = true; $('btnStart').textContent = 'Stop';
  const msg = tab === 'reg' ? $('regMsg') : $('viewMsg');
  try { await ensureModels(m => { msg.textContent = m; msg.hidden = false; }); }
  catch (e) { running = false; $('btnStart').textContent = 'Start'; msg.textContent = e.message; msg.hidden = false; toast(e.message, 5000); return; }
  if (!loopActive) mainLoop();
}
function stopCamera() { running = false; $('btnStart').textContent = 'Start'; setResult('idle', 'Stopped'); }

async function mainLoop() {
  loopActive = true; let fails = 0;
  while (running) {
    if (document.hidden || (tab !== 'live' && tab !== 'reg')) { await sleep(400); continue; }
    const t0 = performance.now();
    try {
      const bmp = await grabFrame();
      fails = 0; setConn(true);
      const cv = tab === 'reg' ? cvReg : cvLive;
      drawFrame(cv, bmp);
      $('viewMsg').hidden = true; $('regMsg').hidden = true;
      const dets = await faceapi.detectAllFaces(cv, detOpts()).withFaceLandmarks().withFaceDescriptors();
      if (tab === 'live') handleLive(dets, cv); else handleReg(dets, cv);
      bmp.close && bmp.close();
      const dt = performance.now() - t0;
      lastFps = lastFps ? lastFps * 0.7 + (1000 / dt) * 0.3 : 1000 / dt;
      $('stat').textContent = 'Frame ' + Math.round(dt) + ' ms · ' + lastFps.toFixed(1) + ' fps · faces: ' + dets.length;
    } catch (e) {
      fails++;
      setConn(false, 'Camera: ' + (fails > 2 ? 'offline' : 'retrying…'));
      const m = isMixed() ? 'Browser blocked the camera (HTTPS page → HTTP board). Open the board address in your browser instead – see banner.' : 'Cannot reach camera: ' + e.message;
      $('viewMsg').textContent = m; $('viewMsg').hidden = false; $('regMsg').textContent = m; $('regMsg').hidden = false;
      await sleep(Math.min(3000, 600 * fails));
    }
    await sleep(30);
  }
  loopActive = false;
}

function largest(dets) { return dets.reduce((a, b) => (!a || b.detection.box.area > a.detection.box.area) ? b : a, null); }
function cooled(key, ms) { const n = Date.now(); if (!lastOled[key] || n - lastOled[key] > ms) { lastOled[key] = n; return true; } return false; }

function handleLive(dets, cv) {
  const f = largest(dets);
  if (!f) { streak = { key: null, n: 0 }; setResult('idle', 'Looking for a face…'); return; }
  const box = f.detection.box;
  if (box.width < MIN_FACE_W) { streak = { key: null, n: 0 }; drawBox(cv, box, '#ffb020', 'Come closer'); setResult('idle', 'Come closer to the camera'); return; }
  if (f.detection.score < 0.7) { streak = { key: null, n: 0 }; drawBox(cv, box, '#ffb020', 'Hold still'); setResult('idle', 'Hold still / improve light'); return; }
  const r = decide(f.descriptor);
  if (r.kind === 'unsure') { streak = { key: null, n: 0 }; drawBox(cv, box, '#ffb020', 'Verifying…'); setResult('idle', 'Verifying…'); return; }
  const key = r.kind === 'known' ? r.s.id : 'unknown';
  streak = (streak.key === key) ? { key, n: streak.n + 1 } : { key, n: 1 };
  const need = (db.settings.conf | 0) + (key === 'unknown' ? 1 : 0);
  if (streak.n < need) { drawBox(cv, box, '#18e0ff', 'Checking ' + streak.n + '/' + need); setResult('idle', 'Checking…'); return; }

  if (key === 'unknown') {
    drawBox(cv, box, '#ff4d6d', 'Not registered');
    setResult('bad', 'NOT REGISTERED');
    if (cooled('unknown', 6000)) sendOled('NOT REGISTERED', '', '');
    return;
  }
  const s = r.s, res = markAttendance(s);
  if (res.status === 'error') { setResult('bad', 'Could not save'); return; }
  if (res.status === 'present') {
    drawBox(cv, box, '#25d366', s.name);
    setResult('ok', '✔ PRESENT<small>' + esc(s.name) + ' · ' + esc(s.roll) + '</small>');
    sendOled('PRESENT', s.name, s.roll); lastOled[s.id] = Date.now();
    renderToday(); toast(s.name + ' marked present');
  } else {
    drawBox(cv, box, '#ffb020', s.name);
    setResult('dup', 'ALREADY PRESENT<small>' + esc(s.name) + ' · ' + esc(s.roll) + ' · ' + esc(res.rec.time) + '</small>');
    if (cooled(s.id, 6000)) sendOled('ALREADY PRESENT', s.name, s.roll);
  }
}

/* ---------- registration ---------- */
let reg = null;
function regStatus(t) { $('regStatus').textContent = t; }
function handleReg(dets, cv) {
  if (!reg) { dets.forEach(d => drawBox(cv, d.detection.box, '#18e0ff')); return; }
  if (dets.length !== 1) { regStatus(dets.length ? 'Only ONE person should be in view.' : 'No face found – look at the camera.'); return; }
  const d = dets[0], box = d.detection.box;
  if (d.detection.score < REG_MIN_SCORE || box.width < REG_MIN_W) { drawBox(cv, box, '#ffb020', 'Move closer / more light'); regStatus('Move closer, face the camera, improve lighting.'); return; }
  drawBox(cv, box, '#25d366', 'Sample ' + (reg.samples.length + 1) + '/' + REG_SAMPLES);
  const now = performance.now(); if (now - reg.last < 700) return;
  if (reg.samples.length && dist(reg.samples[0], d.descriptor) > 0.5) { regStatus('Face changed – only the same person may be captured.'); return; }
  reg.last = now; reg.samples.push(d.descriptor);
  $('regBar').style.width = (reg.samples.length / REG_SAMPLES * 100) + '%';
  regStatus('Captured ' + reg.samples.length + '/' + REG_SAMPLES + ' – turn your head slightly…');
  if (reg.samples.length >= REG_SAMPLES) finishReg();
}
function finishReg() {
  const r = reg; reg = null; $('btnReg').disabled = false; $('btnReg').textContent = 'Capture & Save';
  const avg = r.samples; // keep all samples
  for (const s of db.students) {
    const ds = descCache.get(s.id) || [];
    const m = Math.min(9, ...ds.map(x => Math.min(...avg.map(a => dist(x, a)))));
    if (m < DUP_REG_DIST) { regStatus('Rejected: this face already matches ' + s.name + ' (' + s.roll + ').'); toast('Face already registered as ' + s.name, 5000); $('regBar').style.width = '0'; return; }
  }
  const st = { id: uid(), name: r.name, roll: r.roll, cls: r.cls, created: new Date().toISOString(), desc: avg.map(d => enc(new Float32Array(d))) };
  db.students.push(st);
  if (!saveDb()) { db.students.pop(); return; }
  rebuildCache(); renderStudents(); renderToday();
  regStatus('✔ Saved ' + st.name + ' (' + st.roll + ').'); toast('Registered ' + st.name);
  $('rName').value = ''; $('rRoll').value = ''; $('rClass').value = ''; $('regBar').style.width = '0';
}
$('btnReg').onclick = async () => {
  const name = $('rName').value.trim().replace(/\s+/g, ' '), roll = $('rRoll').value.trim(), cls = $('rClass').value.trim();
  if (!name || !roll) return toast('Enter name and roll number');
  if (db.students.some(s => s.roll.toLowerCase() === roll.toLowerCase())) return toast('Roll number already exists');
  if (!running) await startCamera();
  if (!running) return;
  reg = { name, roll, cls, samples: [], last: 0 };
  $('regBar').style.width = '0'; $('btnReg').disabled = true; $('btnReg').textContent = 'Capturing…';
  regStatus('Look at the camera…');
  setTimeout(() => { if (reg) { reg = null; $('btnReg').disabled = false; $('btnReg').textContent = 'Capture & Save'; regStatus('Timed out – try again with better light.'); } }, 45000);
};

/* ---------- renderers ---------- */
function renderToday() {
  const date = todayStr(), ses = currentSession();
  const rows = db.attendance.filter(a => a.date === date && a.session === ses).sort((a, b) => b.time.localeCompare(a.time));
  $('todayCount').textContent = rows.length + ' / ' + db.students.length;
  $('todayList').innerHTML = rows.length ? rows.map(a => '<div class="item"><div><div class="n">' + esc(a.name) + '</div><div class="s">Roll ' + esc(a.roll) + '</div></div><div class="s">' + esc(a.time) + '</div></div>').join('') : '<div class="muted small">No one marked yet.</div>';
}
function renderStudents() {
  const q = $('stuSearch').value.trim().toLowerCase();
  const rows = db.students.filter(s => !q || s.name.toLowerCase().includes(q) || s.roll.toLowerCase().includes(q)).sort((a, b) => a.roll.localeCompare(b.roll, undefined, { numeric: true }));
  $('stuCount').textContent = db.students.length;
  $('stuList').innerHTML = rows.length ? rows.map(s => '<div class="item"><div><div class="n">' + esc(s.name) + '</div><div class="s">Roll ' + esc(s.roll) + (s.cls ? ' · ' + esc(s.cls) : '') + ' · ' + (s.desc || []).length + ' samples</div></div><button class="btn danger" data-del="' + esc(s.id) + '">Delete</button></div>').join('') : '<div class="muted small">No students registered.</div>';
}
$('stuList').onclick = e => {
  const id = e.target.dataset && e.target.dataset.del; if (!id) return;
  const s = db.students.find(x => x.id === id);
  if (s && confirm('Delete ' + s.name + ' and all their attendance records?')) {
    db.students = db.students.filter(x => x.id !== id); db.attendance = db.attendance.filter(a => a.sid !== id);
    saveDb(); rebuildCache(); renderStudents(); renderToday(); renderRecords();
  }
};
$('stuSearch').oninput = renderStudents;

let showAbsent = false;
function renderRecords() {
  const date = $('fDate').value || todayStr();
  const sessions = [...new Set(db.attendance.filter(a => a.date === date).map(a => a.session))];
  const sel = $('fSession'), prev = sel.value;
  sel.innerHTML = '<option value="*">All sessions</option>' + sessions.map(s => '<option>' + esc(s) + '</option>').join('');
  sel.value = sessions.includes(prev) || prev === '*' ? prev : '*';
  const ses = sel.value;
  const rows = db.attendance.filter(a => a.date === date && (ses === '*' || a.session === ses)).sort((a, b) => a.time.localeCompare(b.time));
  const presentIds = new Set(rows.map(r => r.sid));
  $('attSummary').textContent = 'Present: ' + presentIds.size + ' of ' + db.students.length + ' registered';
  if (showAbsent) {
    const ab = db.students.filter(s => !presentIds.has(s.id));
    $('attList').innerHTML = ab.length ? ab.map(s => '<div class="item"><div><div class="n">' + esc(s.name) + '</div><div class="s">Roll ' + esc(s.roll) + '</div></div><span class="pill off">Absent</span></div>').join('') : '<div class="muted small">Everyone is present.</div>';
  } else {
    $('attList').innerHTML = rows.length ? rows.map(a => '<div class="item"><div><div class="n">' + esc(a.name) + '</div><div class="s">Roll ' + esc(a.roll) + ' · ' + esc(a.session) + '</div></div><div class="s">' + esc(a.time) + '</div></div>').join('') : '<div class="muted small">No records for this date.</div>';
  }
  $('btnAbsent').textContent = showAbsent ? 'Show present' : 'Show absentees';
}
$('fDate').onchange = renderRecords; $('fSession').onchange = renderRecords;
$('btnAbsent').onclick = () => { showAbsent = !showAbsent; renderRecords(); };
function csvCell(v) { v = String(v == null ? '' : v); if (/^[=+\-@]/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; }
function download(name, text, type) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}
$('btnCsv').onclick = () => {
  const date = $('fDate').value || todayStr(), ses = $('fSession').value;
  const rows = db.attendance.filter(a => a.date === date && (ses === '*' || a.session === ses)).sort((a, b) => a.time.localeCompare(b.time));
  if (!rows.length) return toast('No records to export');
  const head = ['Date', 'Time', 'Session', 'Roll', 'Name', 'Class'];
  const csv = '\ufeff' + [head.map(csvCell).join(',')].concat(rows.map(a => [a.date, a.time, a.session, a.roll, a.name, a.cls].map(csvCell).join(','))).join('\r\n');
  download('attendance_' + date + '.csv', csv, 'text/csv;charset=utf-8');
};

/* ---------- settings ---------- */
function syncSettingsUi() {
  $('sCam').value = isEspOrigin() ? location.origin : (db.settings.camUrl || '');
  $('sCam').disabled = isEspOrigin();
  $('sThr').value = db.settings.thr; $('thrVal').textContent = Number(db.settings.thr).toFixed(2);
  $('sConf').value = db.settings.conf; $('cfVal').textContent = db.settings.conf;
  $('session').value = db.settings.session || 'General';
}
$('sCam').onchange = () => { db.settings.camUrl = $('sCam').value.trim(); saveDb(); updateBanner(); };
$('sThr').oninput = () => { db.settings.thr = Number($('sThr').value); $('thrVal').textContent = db.settings.thr.toFixed(2); saveDb(); };
$('sConf').oninput = () => { db.settings.conf = Number($('sConf').value); $('cfVal').textContent = db.settings.conf; saveDb(); };
$('session').onchange = () => { db.settings.session = currentSession(); saveDb(); renderToday(); };
$('btnPing').onclick = async () => {
  const o = $('pingOut'); o.textContent = 'Testing…';
  try {
    const r = await fetchT(camBase() + '/status', {}, 5000); const j = await r.json();
    o.textContent = '✔ Connected · ' + j.mode + ' · ' + j.ip + ' · signal ' + j.rssi + ' dBm · OLED ' + (j.oled ? 'OK' : 'NOT FOUND');
    setConn(true);
  } catch (e) { o.textContent = '✘ Failed: ' + (isMixed() ? 'blocked by browser (HTTPS→HTTP). See banner.' : e.message); setConn(false); }
};
$('btnOled').onclick = () => { sendOled('PRESENT', 'TEST STUDENT', 'ROLL 001'); toast('Sent to OLED'); };
$('btnExport').onclick = () => download('gift-facemark-backup-' + todayStr() + '.json', JSON.stringify({ app: 'gift-facemark', v: 1, students: db.students, attendance: db.attendance, settings: { thr: db.settings.thr, conf: db.settings.conf } }), 'application/json');
$('fileImport').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const o = JSON.parse(await f.text());
    if (o.app !== 'gift-facemark' || !Array.isArray(o.students) || !Array.isArray(o.attendance)) throw new Error('Not a GIFT FACEMARK backup');
    let ns = 0, na = 0;
    for (const s of o.students) { if (s && s.id && s.roll && Array.isArray(s.desc) && !db.students.some(x => x.id === s.id || x.roll.toLowerCase() === String(s.roll).toLowerCase())) { db.students.push(s); ns++; } }
    for (const a of o.attendance) { if (a && a.id && !db.attendance.some(x => x.id === a.id)) { db.attendance.push(a); na++; } }
    saveDb(); rebuildCache(); renderStudents(); renderToday(); renderRecords();
    toast('Imported ' + ns + ' students, ' + na + ' records', 4000);
  } catch (err) { toast('Import failed: ' + err.message, 4000); }
};
$('btnWipeAtt').onclick = () => { if (confirm('Delete ALL attendance records? Students are kept.') && confirm('Really delete? This cannot be undone.')) { db.attendance = []; saveDb(); renderToday(); renderRecords(); } };

/* ---------- tabs / banner ---------- */
function isMixed() { return location.protocol === 'https:' && camBase().startsWith('http:'); }
function updateBanner() {
  const b = $('banner');
  if (!camBase()) { b.hidden = false; b.textContent = 'Set the ESP32-CAM address in Settings (it is shown on the OLED), or open that address directly in your phone browser.'; }
  else if (isMixed()) { b.hidden = false; b.innerHTML = 'You opened this site over HTTPS, so the browser blocks the camera board (HTTP). Fix: on your phone browser open <b>' + esc(camBase()) + '</b> – the board loads this same website for you.'; }
  else b.hidden = true;
}
function showTab(t) {
  tab = t;
  document.querySelectorAll('.tab').forEach(s => s.classList.toggle('active', s.id === 'tab-' + t));
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  if (t === 'stu') renderStudents(); if (t === 'att') { if (!$('fDate').value) $('fDate').value = todayStr(); renderRecords(); }
  if (t === 'set') syncSettingsUi(); if (t === 'live') renderToday();
  if (t === 'reg' && !running && camBase()) startCamera();
}
document.querySelector('.tabs').onclick = e => { const t = e.target.dataset && e.target.dataset.tab; if (t) showTab(t); };
$('btnStart').onclick = () => running ? stopCamera() : startCamera();
document.addEventListener('visibilitychange', async () => { if (!document.hidden && running && navigator.wakeLock) { try { await navigator.wakeLock.request('screen'); } catch (e) {} } });

/* ---------- init ---------- */
loadDb(); syncSettingsUi(); $('fDate').value = todayStr();
renderToday(); renderStudents(); updateBanner();
if (navigator.wakeLock) navigator.wakeLock.request('screen').catch(() => {});
if (camBase()) fetchT(camBase() + '/status', {}, 4000).then(() => setConn(true)).catch(() => {});
})();
