'use strict';
// Your own cloned voices from Mynah (github.com/kefirman9000/mynah).
// Mynah 1.3+ runs a small voice server on this PC (127.0.0.1:47830) while it's open.
// If it isn't open, this starts it in the background (no window); it closes itself
// after 30 idle minutes. Nothing goes over the internet.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 47830;
const CLIENT = 'Shelf Reader';
let cache = { t: 0, status: null };

function request(method, p, body, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, timeout,
      headers: { 'X-Mynah-Client': CLIENT, 'Content-Type': 'application/json', ...(data ? { 'Content-Length': data.length } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'] || '', body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function status(maxAge = 4000) {
  if (Date.now() - cache.t < maxAge) return cache.status;
  let s = null;
  try {
    const r = await request('GET', '/api/status', null, 1200);
    const j = JSON.parse(r.body.toString('utf8'));
    if (r.status === 200 && j.app === 'mynah') s = j;
  } catch (_) { s = null; }
  cache = { t: Date.now(), status: s };
  return s;
}

const isMynah = (d) => ['launch.py', 'engine.py', 'VERSION'].every((f) => { try { return fs.statSync(path.join(d, f)).isFile(); } catch (_) { return false; } });
const version = (d) => { try { return fs.readFileSync(path.join(d, 'VERSION'), 'utf8').trim().split('.').map((x) => +x || 0); } catch (_) { return []; } };
const newer = (a, b) => { for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); } return false; };

/** Mynah's folder: MYNAH_DIR, or the usual places (Documents, Downloads, Desktop). */
function findDir() {
  if (process.env.MYNAH_DIR && isMynah(process.env.MYNAH_DIR)) return process.env.MYNAH_DIR;
  const home = os.homedir();
  const roots = ['Documents', 'Downloads', 'Desktop', path.join('OneDrive', 'Documents'), path.join('OneDrive', 'Desktop')].map((d) => path.join(home, d)).concat(home);
  let best = null, bestV = [];
  for (const r of roots) {
    let names = [];
    try { names = fs.readdirSync(r); } catch (_) { continue; }
    for (const n of names) {
      const d = path.join(r, n);
      const cands = [d];
      if (/mynah/i.test(n)) { try { for (const x of fs.readdirSync(d)) cands.push(path.join(d, x)); } catch (_) {} }
      for (const c of cands) if (isMynah(c)) { const v = version(c); if (!best || newer(v, bestV)) { best = c; bestV = v; } }
    }
  }
  return best;
}

/** { running, installed, voices } for the voice menu. */
async function info() {
  const s = await status();
  if (s) return { running: true, installed: true, voices: s.voices || [] };
  const d = findDir();
  if (!d) return { running: false, installed: false, voices: [] };
  let voices = [];
  try {
    const vd = path.join(d, 'voices');
    voices = fs.readdirSync(vd).filter((n) => fs.existsSync(path.join(vd, n, 'reference.wav'))).sort();
  } catch (_) {}
  return { running: false, installed: true, voices, canStart: fs.existsSync(path.join(d, 'voiceserver.py')) };
}

function start() {
  const d = findDir();
  if (!d) throw new Error("Mynah isn't installed (looked in Documents, Downloads and Desktop).");
  if (!fs.existsSync(path.join(d, 'voiceserver.py'))) throw new Error('Your Mynah is too old to share its voices. Run update.bat in its folder.');
  const py = process.platform === 'win32' ? path.join(d, '.venv', 'Scripts', 'pythonw.exe') : path.join(d, '.venv', 'bin', 'python');
  if (!fs.existsSync(py)) throw new Error("Mynah's setup isn't finished. Open Mynah once with Start Mynah.bat.");
  const child = spawn(py, ['launch.py', '--server', '--idle-exit', '1800'], { cwd: d, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

let starting = null;
async function ensureRunning() {
  let s = await status(0);
  if (s && s.ready) return;
  if (!starting) {
    starting = (async () => {
      if (!s) start();
      for (let i = 0; i < 240; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        s = await status(0);
        if (s && s.ready) return;
      }
      throw new Error("Mynah didn't start in time. Open Mynah itself to see what's wrong.");
    })().finally(() => { starting = null; });
  }
  return starting;
}

/** Speak text in one of your voices. Returns a WAV Buffer. */
async function speak(voice, text, speed = 1, style = 'Normal') {
  await ensureRunning();
  const r = await request('POST', '/api/speak', { text, voice, style, speed: Math.max(0.5, Math.min(2, +speed || 1)) }, 10 * 60 * 1000);
  if (r.status !== 200) {
    let msg = 'Mynah couldn\'t speak';
    try { msg = JSON.parse(r.body.toString('utf8')).error || msg; } catch (_) {}
    throw new Error(msg);
  }
  return r.body;
}

module.exports = { info, speak, status, findDir };
