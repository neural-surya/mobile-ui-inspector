'use strict';

const express = require('express');
const { WebSocketServer } = require('ws');
const { exec, spawn } = require('child_process');
const { promisify } = require('util');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');

const execAsync = promisify(exec);
const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Binary resolution ──────────────────────────────────────────────────────────
let ADB_BIN = 'adb';
let IDB_BIN = null;  // null = not available

async function resolveAdb() {
  const fallback = path.join(process.env.HOME || '', 'Library/Android/sdk/platform-tools/adb');
  try { await execAsync('adb version'); ADB_BIN = 'adb'; }
  catch {
    try { await execAsync(`"${fallback}" version`); ADB_BIN = fallback; }
    catch { console.warn('WARNING: adb not found'); }
  }
}

async function resolveIdb() {
  // Try to find idb via `type -P` (handles PATH aliases), then known locations
  const knownPaths = [
    '/Library/Frameworks/Python.framework/Versions/3.13/bin/idb',
    '/Library/Frameworks/Python.framework/Versions/3.12/bin/idb',
    '/Library/Frameworks/Python.framework/Versions/3.11/bin/idb',
    '/opt/homebrew/bin/idb',
    '/usr/local/bin/idb',
    path.join(process.env.HOME || '', '.local/bin/idb'),
  ];

  // First try locating via shell PATH
  try {
    const { stdout } = await execAsync('type -P idb || which idb');
    const bin = stdout.trim();
    if (bin) { IDB_BIN = bin; console.log(`idb found: ${IDB_BIN}`); return; }
  } catch { /* fall through */ }

  // Then try known install locations
  for (const p of knownPaths) {
    if (fs.existsSync(p)) {
      IDB_BIN = p;
      console.log(`idb found: ${IDB_BIN}`);
      return;
    }
  }

  console.warn('WARNING: idb not found — iOS UI inspection will be unavailable.');
  console.warn('  Install: brew tap facebook/fb && brew install idb-companion && pip3 install fb-idb');
}

// ── State ──────────────────────────────────────────────────────────────────────
let currentDevice = null;   // serial (Android) or UDID (iOS)
let deviceInfo = null;      // { id, width, height, model, platform, targetType }
let isStreaming = false;
let streamToken = 0;
let isDumpBusy = false;
const clients = new Set();

// ── Logical screen size lookup (iOS points) ────────────────────────────────────
const IOS_SIZES = {
  'iPhone SE (3rd generation)': { width: 375, height: 667 },
  'iPhone 14':          { width: 390, height: 844 },
  'iPhone 14 Plus':     { width: 428, height: 926 },
  'iPhone 14 Pro':      { width: 393, height: 852 },
  'iPhone 14 Pro Max':  { width: 430, height: 932 },
  'iPhone 15':          { width: 393, height: 852 },
  'iPhone 15 Plus':     { width: 430, height: 932 },
  'iPhone 15 Pro':      { width: 393, height: 852 },
  'iPhone 15 Pro Max':  { width: 430, height: 932 },
  'iPhone 16':          { width: 393, height: 852 },
  'iPhone 16 Plus':     { width: 430, height: 932 },
  'iPhone 16 Pro':      { width: 402, height: 874 },
  'iPhone 16 Pro Max':  { width: 440, height: 956 },
  'iPhone 17':          { width: 393, height: 852 },
  'iPhone 17 Pro':      { width: 402, height: 874 },
  'iPhone 17 Pro Max':  { width: 440, height: 956 },
  'iPad Pro 11-inch (M4)':   { width: 834, height: 1194 },
  'iPad Pro 13-inch (M4)':   { width: 1024, height: 1366 },
  'iPad Air 11-inch (M2)':   { width: 820, height: 1180 },
  'iPad Air 13-inch (M2)':   { width: 1024, height: 1366 },
  'iPad mini (6th generation)': { width: 744, height: 1133 },
};

function iosScreenSize(model) {
  // Exact match
  if (IOS_SIZES[model]) return IOS_SIZES[model];
  // Partial match (e.g. "iPhone 16 Pro" matches "iPhone 16 Pro (PRODUCT)RED")
  for (const [key, val] of Object.entries(IOS_SIZES)) {
    if (model.includes(key) || key.includes(model)) return val;
  }
  return { width: 393, height: 852 }; // iPhone 16 default
}

// ── API: List devices (both platforms) ────────────────────────────────────────
app.get('/api/devices', async (req, res) => {
  const devices = [];
  const errors = [];

  // Android via ADB
  try {
    const { stdout } = await execAsync(`"${ADB_BIN}" devices -l`);
    for (const line of stdout.trim().split('\n').slice(1)) {
      if (!line.trim()) continue;
      const parts = line.split(/\s+/);
      if (parts.length >= 2 && parts[1] === 'device') {
        const id = parts[0];
        const model = (line.match(/model:(\S+)/) || [])[1]
          || (line.match(/product:(\S+)/) || [])[1]
          || id;
        devices.push({ id, model: model.replace(/_/g, ' '), platform: 'android', targetType: 'device' });
      }
    }
  } catch (e) {
    errors.push(`ADB: ${e.message}`);
  }

  // iOS via idb
  if (IDB_BIN) {
    try {
      const { stdout } = await execAsync(`"${IDB_BIN}" list-targets --json`);
      // idb may output one JSON object per line or a JSON array
      let targets = [];
      const trimmed = stdout.trim();
      if (trimmed.startsWith('[')) {
        targets = JSON.parse(trimmed);
      } else {
        // NDJSON (one JSON object per line)
        targets = trimmed.split('\n').filter(Boolean).map(l => JSON.parse(l));
      }
      for (const t of targets) {
        if (t.state === 'unavailable') continue;
        devices.push({
          id: t.udid,
          model: t.name,
          platform: 'ios',
          targetType: t.target_type || t.type || 'simulator', // idb uses 'type', not 'target_type'
          state: t.state,
          osVersion: t.os_version || '',
        });
      }
    } catch (e) {
      errors.push(`idb: ${e.message}`);
    }
  } else {
    // Fallback: list iOS simulators via xcrun simctl
    try {
      const { stdout } = await execAsync('xcrun simctl list devices --json');
      const data = JSON.parse(stdout);
      for (const [rt, devs] of Object.entries(data.devices)) {
        if (!rt.toLowerCase().includes('ios') && !rt.toLowerCase().includes('iphone')) continue;
        const osMatch = rt.match(/iOS-(\d+)-(\d+)/);
        const osVersion = osMatch ? `iOS ${osMatch[1]}.${osMatch[2]}` : rt;
        for (const dev of devs) {
          if (!dev.isAvailable) continue;
          devices.push({
            id: dev.udid,
            model: dev.name,
            platform: 'ios',
            targetType: 'simulator',
            state: dev.state,
            osVersion,
            idbUnavailable: true, // mark that idb is not available
          });
        }
      }
    } catch (e) {
      errors.push(`simctl: ${e.message}`);
    }
  }

  res.json({ devices, errors: errors.length ? errors : undefined });
});

// ── API: Connect ───────────────────────────────────────────────────────────────
app.post('/api/connect', async (req, res) => {
  const { deviceId, platform, targetType } = req.body;
  if (!deviceId) return res.status(400).json({ error: 'deviceId required' });

  try {
    if (platform === 'android') {
      const { stdout } = await execAsync(`"${ADB_BIN}" -s "${deviceId}" shell wm size`);
      const match = stdout.match(/Physical size:\s*(\d+)x(\d+)/);
      const width = match ? parseInt(match[1]) : 1080;
      const height = match ? parseInt(match[2]) : 1920;
      let model = deviceId;
      try { const { stdout: m } = await execAsync(`"${ADB_BIN}" -s "${deviceId}" shell getprop ro.product.model`); model = m.trim() || deviceId; } catch { /**/ }

      currentDevice = deviceId;
      deviceInfo = { id: deviceId, width, height, model, platform: 'android', targetType: 'device' };

    } else if (platform === 'ios') {
      if (!IDB_BIN && targetType !== 'simulator') {
        return res.status(503).json({ error: 'idb not installed. Run: brew install idb-companion && pip3 install fb-idb' });
      }

      // Boot simulator if shut down
      if (targetType === 'simulator') {
        try {
          const { stdout } = await execAsync('xcrun simctl list devices --json');
          const data = JSON.parse(stdout);
          let state = 'Shutdown';
          for (const devs of Object.values(data.devices)) {
            const found = devs.find(d => d.udid === deviceId);
            if (found) { state = found.state; break; }
          }
          if (state !== 'Booted') {
            broadcast({ type: 'status', message: 'Booting simulator…' });
            await execAsync(`xcrun simctl boot "${deviceId}"`);
            await sleep(4000); // allow time to boot
          }
        } catch { /* continue */ }
      }

      // Get model name
      let model = deviceId;
      try {
        const { stdout: simList } = await execAsync('xcrun simctl list devices --json');
        const data = JSON.parse(simList);
        for (const devs of Object.values(data.devices)) {
          const found = devs.find(d => d.udid === deviceId);
          if (found) { model = found.name; break; }
        }
      } catch { /* use id as model */ }

      const { width, height } = iosScreenSize(model);
      currentDevice = deviceId;
      deviceInfo = { id: deviceId, width, height, model, platform: 'ios', targetType: targetType || 'simulator' };

    } else {
      return res.status(400).json({ error: 'Unknown platform' });
    }

    startStreaming();
    res.json({ success: true, device: deviceInfo });

  } catch (err) {
    res.status(500).json({ error: 'Connect failed: ' + err.message });
  }
});

// ── API: Disconnect ────────────────────────────────────────────────────────────
app.post('/api/disconnect', (req, res) => {
  stopStreaming();
  currentDevice = null;
  deviceInfo = null;
  broadcast({ type: 'disconnected' });
  res.json({ success: true });
});

// ── API: UI Dump ───────────────────────────────────────────────────────────────
app.get('/api/dump', async (req, res) => {
  if (!currentDevice || !deviceInfo) return res.status(400).json({ error: 'No device connected' });
  if (isDumpBusy) return res.status(429).json({ error: 'Dump in progress' });

  isDumpBusy = true;
  try {
    if (deviceInfo.platform === 'android') {
      await execAsync(`"${ADB_BIN}" -s "${currentDevice}" shell uiautomator dump /sdcard/dump.xml`);
      const { stdout: xml } = await execAsync(`"${ADB_BIN}" -s "${currentDevice}" shell cat /sdcard/dump.xml`);
      res.json({ xml, format: 'android' });

    } else if (deviceInfo.platform === 'ios') {
      if (!IDB_BIN) return res.status(503).json({ error: 'idb not available' });
      const { stdout } = await execAsync(`"${IDB_BIN}" ui describe-all --udid "${currentDevice}"`);
      // idb outputs JSON — either an array or NDJSON
      let elements = [];
      const trimmed = stdout.trim();
      if (trimmed.startsWith('[')) {
        elements = JSON.parse(trimmed);
      } else if (trimmed.startsWith('{')) {
        elements = trimmed.split('\n').filter(Boolean).map(l => JSON.parse(l));
      }
      res.json({ elements, format: 'ios' });
    }
  } catch (err) {
    res.status(500).json({ error: 'Dump failed: ' + err.message });
  } finally {
    isDumpBusy = false;
  }
});

// ── API: Touch ─────────────────────────────────────────────────────────────────
app.post('/api/touch', (req, res) => {
  if (!currentDevice || !deviceInfo) return res.status(400).json({ error: 'No device' });
  const { x, y } = req.body;

  let proc;
  if (deviceInfo.platform === 'android') {
    proc = spawn(ADB_BIN, ['-s', currentDevice, 'shell', 'input', 'tap',
      String(Math.round(x)), String(Math.round(y))]);
  } else {
    if (!IDB_BIN) return res.status(503).json({ error: 'idb not available' });
    proc = spawn(IDB_BIN, ['ui', 'tap', String(Math.round(x)), String(Math.round(y)), '--udid', currentDevice]);
  }

  proc.on('close', code => code === 0 ? res.json({ success: true }) : res.status(500).json({ error: `tap failed (${code})` }));
  proc.on('error', e => res.status(500).json({ error: e.message }));
});

// ── API: Swipe ─────────────────────────────────────────────────────────────────
app.post('/api/swipe', (req, res) => {
  if (!currentDevice || !deviceInfo) return res.status(400).json({ error: 'No device' });
  const { x1, y1, x2, y2, duration = 300 } = req.body;

  let proc;
  if (deviceInfo.platform === 'android') {
    proc = spawn(ADB_BIN, ['-s', currentDevice, 'shell', 'input', 'swipe',
      String(Math.round(x1)), String(Math.round(y1)),
      String(Math.round(x2)), String(Math.round(y2)),
      String(duration)]);
  } else {
    if (!IDB_BIN) return res.status(503).json({ error: 'idb not available' });
    // idb swipe takes x1 y1 x2 y2 --duration <seconds>
    const durationSec = (duration / 1000).toFixed(2);
    proc = spawn(IDB_BIN, ['ui', 'swipe',
      String(Math.round(x1)), String(Math.round(y1)),
      String(Math.round(x2)), String(Math.round(y2)),
      '--duration', durationSec, '--udid', currentDevice]);
  }

  proc.on('close', code => code === 0 ? res.json({ success: true }) : res.status(500).json({ error: `swipe failed (${code})` }));
  proc.on('error', e => res.status(500).json({ error: e.message }));
});

// ── API: Key event ─────────────────────────────────────────────────────────────
app.post('/api/key', (req, res) => {
  if (!currentDevice || !deviceInfo) return res.status(400).json({ error: 'No device' });
  const { keycode, keyname } = req.body; // keycode for Android, keyname for iOS

  let proc;
  if (deviceInfo.platform === 'android') {
    proc = spawn(ADB_BIN, ['-s', currentDevice, 'shell', 'input', 'keyevent', String(keycode)]);
  } else {
    if (!IDB_BIN) return res.status(503).json({ error: 'idb not available' });
    proc = spawn(IDB_BIN, ['key', keyname, '--udid', currentDevice]);
  }

  proc.on('close', code => code === 0 ? res.json({ success: true }) : res.status(500).json({ error: `key failed (${code})` }));
  proc.on('error', e => res.status(500).json({ error: e.message }));
});

// ── API: Text input ────────────────────────────────────────────────────────────
app.post('/api/text', (req, res) => {
  if (!currentDevice || !deviceInfo) return res.status(400).json({ error: 'No device' });
  const { text } = req.body;

  let proc;
  if (deviceInfo.platform === 'android') {
    const encoded = String(text).replace(/ /g, '%s');
    proc = spawn(ADB_BIN, ['-s', currentDevice, 'shell', 'input', 'text', encoded]);
  } else {
    if (!IDB_BIN) return res.status(503).json({ error: 'idb not available' });
    proc = spawn(IDB_BIN, ['type', String(text), '--udid', currentDevice]);
  }

  proc.on('close', code => code === 0 ? res.json({ success: true }) : res.status(500).json({ error: `text failed (${code})` }));
  proc.on('error', e => res.status(500).json({ error: e.message }));
});

// ── Screen streaming ───────────────────────────────────────────────────────────
function startStreaming() {
  isStreaming = true;
  const token = ++streamToken;
  captureLoop(token);
}

function stopStreaming() {
  isStreaming = false;
  streamToken++;
}

async function captureLoop(token) {
  while (isStreaming && token === streamToken && currentDevice) {
    const buf = await captureFrame();
    if (buf && clients.size > 0) {
      broadcast({ type: 'frame', data: buf.toString('base64') });
    }
    await sleep(50);
  }
}

function captureFrame() {
  if (!deviceInfo) return Promise.resolve(null);

  if (deviceInfo.platform === 'android') {
    return captureAndroid();
  } else if (deviceInfo.platform === 'ios') {
    if (deviceInfo.targetType === 'simulator') {
      return captureIOSSimulator();
    } else {
      return captureIOSDevice();
    }
  }
  return Promise.resolve(null);
}

function captureAndroid() {
  return new Promise((resolve) => {
    const proc = spawn(ADB_BIN, ['-s', currentDevice, 'exec-out', 'screencap', '-p']);
    const chunks = [];
    proc.stdout.on('data', c => chunks.push(c));
    proc.stdout.on('end', () => {
      const buf = Buffer.concat(chunks);
      // Validate PNG magic
      resolve(buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 ? buf : null);
    });
    proc.on('error', () => resolve(null));
    proc.stderr.resume();
  });
}

function captureIOSSimulator() {
  return new Promise((resolve) => {
    const proc = spawn('xcrun', ['simctl', 'io', currentDevice, 'screenshot', '-']);
    const chunks = [];
    proc.stdout.on('data', c => chunks.push(c));
    proc.stdout.on('end', () => {
      const buf = Buffer.concat(chunks);
      resolve(buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 ? buf : null);
    });
    proc.on('error', () => resolve(null));
    proc.stderr.resume();
  });
}

async function captureIOSDevice() {
  if (!IDB_BIN) return null;
  const tmpPath = path.join(os.tmpdir(), `ios_frame_${currentDevice.replace(/[^a-z0-9]/gi, '_')}.png`);
  try {
    await execAsync(`"${IDB_BIN}" screenshot "${tmpPath}" --udid "${currentDevice}"`);
    const buf = fs.readFileSync(tmpPath);
    try { fs.unlinkSync(tmpPath); } catch { /* */ }
    return buf;
  } catch {
    return null;
  }
}

// ── WebSocket ──────────────────────────────────────────────────────────────────
wss.on('connection', (ws) => {
  clients.add(ws);
  if (deviceInfo) ws.send(JSON.stringify({ type: 'deviceInfo', device: deviceInfo }));
  ws.on('close', () => clients.delete(ws));
  ws.on('error', () => clients.delete(ws));
});

function broadcast(obj) {
  const msg = JSON.stringify(obj);
  clients.forEach(c => { if (c.readyState === 1) c.send(msg); });
}

// ── Helpers ────────────────────────────────────────────────────────────────────
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ── Start ──────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;

Promise.all([resolveAdb(), resolveIdb()]).then(() => {
  function onPortError(err) {
    if (err.code === 'EADDRINUSE') {
      console.error(`\nError: Port ${PORT} is already in use.`);
      console.error(`Kill the existing process and try again:\n`);
      console.error(`  lsof -ti:${PORT} | xargs kill -9\n`);
      process.exit(1);
    } else {
      throw err;
    }
  }
  server.on('error', onPortError);
  wss.on('error', onPortError);

  server.listen(PORT, () => {
    console.log(`\nMobile UI Inspector running at http://localhost:${PORT}`);
    console.log(`ADB: ${ADB_BIN}`);
    console.log(`idb: ${IDB_BIN || 'not found (iOS UI inspection disabled)'}`);
    if (!IDB_BIN) {
      console.log('\nTo enable iOS support:');
      console.log('  brew tap facebook/fb && brew install idb-companion');
      console.log('  pip3 install fb-idb\n');
    }
  });
});
