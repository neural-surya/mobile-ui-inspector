'use strict';

// ── State ─────────────────────────────────────────────────────────────────────
let ws = null;
let wsReconnectTimer = null;
let mode = 'explore';
let deviceInfo = null;   // { id, width, height, model, platform, targetType }
let elements = [];
let hoveredElement = null;
let lastFrame = null;
let isDumping = false;
let dumpPollTimer = null;
let frameCount = 0;
let dragStart = null;
const DRAG_THRESHOLD = 8;

// ── DOM refs ──────────────────────────────────────────────────────────────────
const setupScreen      = document.getElementById('setup-screen');
const mirrorScreen     = document.getElementById('mirror-screen');
const deviceListEl     = document.getElementById('device-list');
const deviceBadge      = document.getElementById('device-badge');
const devicePlatBadge  = document.getElementById('device-platform-badge');
const noFrameOverlay   = document.getElementById('no-frame-overlay');
const noFrameMsg       = document.getElementById('no-frame-msg');

const screenCanvas     = document.getElementById('screenCanvas');
const overlayCanvas    = document.getElementById('overlayCanvas');
const sCtx             = screenCanvas.getContext('2d');
const oCtx             = overlayCanvas.getContext('2d');

const propsContent     = document.getElementById('props-content');

const refreshBtn       = document.getElementById('refresh-btn');
const modeExploreBtn   = document.getElementById('mode-explore');
const modeActionBtn    = document.getElementById('mode-action');
const disconnectBtn    = document.getElementById('disconnect-btn');
const refreshDumpBtn   = document.getElementById('refresh-dump-btn');

const statusMode       = document.getElementById('status-mode');
const statusElements   = document.getElementById('status-elements');
const statusResolution = document.getElementById('status-resolution');
const statusCursor     = document.getElementById('status-cursor');
const statusDump       = document.getElementById('status-dump');

// ── Init ──────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  refreshBtn.addEventListener('click', loadDevices);
  modeExploreBtn.addEventListener('click', () => setMode('explore'));
  modeActionBtn.addEventListener('click', () => setMode('action'));
  disconnectBtn.addEventListener('click', disconnect);
  refreshDumpBtn.addEventListener('click', () => fetchDump(true));

  overlayCanvas.addEventListener('mousemove', onMouseMove);
  overlayCanvas.addEventListener('mouseleave', onMouseLeave);
  overlayCanvas.addEventListener('mousedown', onMouseDown);
  overlayCanvas.addEventListener('mouseup', onMouseUp);
  overlayCanvas.addEventListener('click', onCanvasClick);
  overlayCanvas.addEventListener('wheel', onWheel, { passive: false });
  overlayCanvas.addEventListener('contextmenu', e => { if (mode === 'action') e.preventDefault(); });

  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', () => resizeCanvases());

  loadDevices();
  connectWS();
});

// ── WebSocket ─────────────────────────────────────────────────────────────────
function connectWS() {
  if (ws && ws.readyState <= 1) return;
  ws = new WebSocket(`ws://${window.location.host}`);

  ws.onopen = () => clearTimeout(wsReconnectTimer);

  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'frame') {
      handleFrame(msg.data);
    } else if (msg.type === 'deviceInfo') {
      deviceInfo = msg.device;
      showMirrorScreen();
    } else if (msg.type === 'disconnected') {
      showSetupScreen();
      loadDevices();
    } else if (msg.type === 'status') {
      updateStatus('dump', escHtml(msg.message));
    }
  };

  ws.onclose = () => { wsReconnectTimer = setTimeout(connectWS, 2000); };
  ws.onerror = () => ws.close();
}

// ── Frame handling ────────────────────────────────────────────────────────────
function handleFrame(base64) {
  const img = new Image();
  img.onload = () => {
    lastFrame = img;
    frameCount++;
    sCtx.drawImage(img, 0, 0, screenCanvas.width, screenCanvas.height);
    if (frameCount === 1) noFrameOverlay.classList.add('hidden');
    if (hoveredElement && mode === 'explore') drawOverlay(hoveredElement);
  };
  img.src = 'data:image/png;base64,' + base64;
}

// ── Device loading ────────────────────────────────────────────────────────────
async function loadDevices() {
  deviceListEl.innerHTML = '<div class="state-msg">Scanning for devices&hellip;</div>';
  try {
    const res = await fetch('/api/devices');
    const data = await res.json();

    if (data.error) {
      deviceListEl.innerHTML = `<div class="state-msg error">${escHtml(data.error)}</div>`;
      return;
    }

    const devs = data.devices || [];
    if (devs.length === 0) {
      deviceListEl.innerHTML = `<div class="state-msg">No devices found.<br>Connect an Android device via USB or start an iOS simulator.</div>`;
      return;
    }

    deviceListEl.innerHTML = '';
    devs.forEach(dev => {
      const isAndroid = dev.platform === 'android';
      const isBooted = !dev.state || dev.state === 'Booted' || isAndroid;

      const item = document.createElement('div');
      item.className = 'device-item';
      item.innerHTML = `
        <div class="device-item-icon ${dev.platform}">
          ${isAndroid
            ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <path d="M7 3.34A10 10 0 0 1 17 3.34M2 9h20M12 19v2M8 19h8"/>
                <rect x="3" y="8" width="18" height="12" rx="2"/>
               </svg>`
            : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                <rect x="5" y="2" width="14" height="20" rx="2"/>
                <circle cx="12" cy="18" r="1"/>
               </svg>`
          }
        </div>
        <div class="device-item-info">
          <div class="device-item-name">${escHtml(dev.model)}</div>
          <div class="device-item-meta">
            <span class="device-item-id">${escHtml(dev.id.slice(0, 24))}${dev.id.length > 24 ? '…' : ''}</span>
            ${dev.state ? `<span class="device-state ${dev.state.toLowerCase()}">${escHtml(dev.state)}</span>` : ''}
            ${dev.osVersion ? `<span class="device-item-version">${escHtml(dev.osVersion)}</span>` : ''}
          </div>
        </div>
        ${dev.idbUnavailable
          ? `<button class="connect-btn" style="background:#888;cursor:not-allowed" title="Install idb to use iOS">No idb</button>`
          : `<button class="connect-btn">${isBooted ? 'Connect' : 'Boot &amp; Connect'}</button>`
        }
      `;

      if (!dev.idbUnavailable) {
        item.querySelector('.connect-btn').addEventListener('click', () =>
          connectDevice(dev.id, dev.model, dev.platform, dev.targetType));
      }
      deviceListEl.appendChild(item);
    });

    if (data.errors) {
      const errDiv = document.createElement('div');
      errDiv.className = 'state-msg error';
      errDiv.style.fontSize = '11px';
      errDiv.style.padding = '8px 16px';
      errDiv.textContent = data.errors.join('; ');
      deviceListEl.appendChild(errDiv);
    }

  } catch (e) {
    deviceListEl.innerHTML = `<div class="state-msg error">Failed to load devices: ${escHtml(e.message)}</div>`;
  }
}

// ── Connect / Disconnect ──────────────────────────────────────────────────────
async function connectDevice(id, model, platform, targetType) {
  deviceListEl.innerHTML = `<div class="state-msg">
    ${platform === 'ios' && targetType === 'simulator' ? 'Booting simulator…' : 'Connecting…'}
    <br><small style="color:var(--text-faint)">${escHtml(model)}</small>
  </div>`;

  try {
    const res = await fetch('/api/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: id, platform, targetType }),
    });
    const data = await res.json();
    if (data.error) {
      deviceListEl.innerHTML = `<div class="state-msg error">${escHtml(data.error)}</div>`;
      return;
    }
    deviceInfo = data.device;
    showMirrorScreen();
  } catch (e) {
    deviceListEl.innerHTML = `<div class="state-msg error">Connection failed: ${escHtml(e.message)}</div>`;
  }
}

async function disconnect() {
  stopDumpPolling();
  try { await fetch('/api/disconnect', { method: 'POST' }); } catch { /* */ }
  showSetupScreen();
  loadDevices();
}

// ── Screen visibility ─────────────────────────────────────────────────────────
function showMirrorScreen() {
  setupScreen.style.display = 'none';
  mirrorScreen.style.display = 'flex';

  const isAndroid = deviceInfo.platform === 'android';
  devicePlatBadge.textContent = isAndroid ? 'ANDROID' : 'iOS';
  devicePlatBadge.className = `platform-badge ${deviceInfo.platform}`;
  deviceBadge.textContent = deviceInfo.model || deviceInfo.id;
  statusResolution.textContent = `${deviceInfo.width} × ${deviceInfo.height}`;

  noFrameOverlay.classList.remove('hidden');
  noFrameMsg.textContent = deviceInfo.platform === 'ios' && deviceInfo.targetType === 'simulator'
    ? 'Starting simulator stream…'
    : 'Waiting for frames…';
  frameCount = 0;
  lastFrame = null;
  elements = [];
  hoveredElement = null;

  resizeCanvases();
  setMode('explore');
  startDumpPolling();
}

function showSetupScreen() {
  mirrorScreen.style.display = 'none';
  setupScreen.style.display = 'flex';
  deviceInfo = null;
  elements = [];
  hoveredElement = null;
  oCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  setPropsEmpty();
}

// ── Canvas sizing ─────────────────────────────────────────────────────────────
function resizeCanvases() {
  if (!deviceInfo) return;
  const availW = window.innerWidth - 290 - 32;
  const availH = window.innerHeight - 48 - 24 - 32;
  const aspect = deviceInfo.width / deviceInfo.height;
  let cW = availW, cH = cW / aspect;
  if (cH > availH) { cH = availH; cW = cH * aspect; }
  cW = Math.max(Math.round(cW), 80);
  cH = Math.max(Math.round(cH), 80);

  screenCanvas.width = overlayCanvas.width = cW;
  screenCanvas.height = overlayCanvas.height = cH;

  if (lastFrame) sCtx.drawImage(lastFrame, 0, 0, cW, cH);
  if (hoveredElement && mode === 'explore') drawOverlay(hoveredElement);
}

// ── Coordinate helpers ────────────────────────────────────────────────────────
function canvasToDevice(cx, cy) {
  return {
    x: Math.round(cx * (deviceInfo.width  / screenCanvas.width)),
    y: Math.round(cy * (deviceInfo.height / screenCanvas.height)),
  };
}

function deviceToCanvas(dx, dy) {
  return {
    x: dx * (screenCanvas.width  / deviceInfo.width),
    y: dy * (screenCanvas.height / deviceInfo.height),
  };
}

function getCanvasXY(event) {
  const r = overlayCanvas.getBoundingClientRect();
  return { x: event.clientX - r.left, y: event.clientY - r.top };
}

// ── Dump polling ──────────────────────────────────────────────────────────────
function startDumpPolling() {
  if (dumpPollTimer) return;
  fetchDump();
  dumpPollTimer = setInterval(() => { if (mode === 'explore') fetchDump(); }, 2000);
}

function stopDumpPolling() {
  clearInterval(dumpPollTimer);
  dumpPollTimer = null;
}

async function fetchDump(force = false) {
  if (isDumping || !deviceInfo) return;
  isDumping = true;
  updateStatus('dump', 'fetching UI…');

  try {
    const res = await fetch('/api/dump');
    if (res.status === 429) { isDumping = false; return; }
    const data = await res.json();

    if (data.error) {
      updateStatus('dump', 'dump failed');
      return;
    }

    if (data.format === 'android' && data.xml) {
      elements = parseAndroidXML(data.xml);
    } else if (data.format === 'ios' && data.elements) {
      elements = parseIOSElements(data.elements);
    }

    updateStatus('elements', `${elements.length} elements`);
    updateStatus('dump', 'UI ready');

  } catch (e) {
    updateStatus('dump', 'dump error');
  } finally {
    isDumping = false;
  }
}

// ── Android XML parsing ───────────────────────────────────────────────────────
function parseAndroidXML(xmlStr) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlStr, 'text/xml');
  const results = [];

  function traverse(node) {
    if (node.nodeType !== 1) return;
    const bounds = node.getAttribute('bounds');
    if (bounds) {
      const m = bounds.match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
      if (m) {
        const left = +m[1], top = +m[2], right = +m[3], bottom = +m[4];
        if (right > left && bottom > top) {
          results.push({
            platform: 'android',
            // Identity
            class:        node.getAttribute('class')         || '',
            resourceId:   node.getAttribute('resource-id')  || '',
            package:      node.getAttribute('package')       || '',
            index:        node.getAttribute('index')         || '0',
            // Content
            text:         node.getAttribute('text')          || '',
            contentDesc:  node.getAttribute('content-desc')  || '',
            // State
            clickable:     node.getAttribute('clickable')     === 'true',
            longClickable: node.getAttribute('long-clickable') === 'true',
            scrollable:    node.getAttribute('scrollable')    === 'true',
            checkable:     node.getAttribute('checkable')     === 'true',
            enabled:       node.getAttribute('enabled')       === 'true',
            focusable:     node.getAttribute('focusable')     === 'true',
            focused:       node.getAttribute('focused')       === 'true',
            checked:       node.getAttribute('checked')       === 'true',
            selected:      node.getAttribute('selected')      === 'true',
            password:      node.getAttribute('password')      === 'true',
            bounds: { left, top, right, bottom },
          });
        }
      }
    }
    for (const child of node.children) traverse(child);
  }
  traverse(doc.documentElement);
  return results;
}

// ── iOS JSON parsing (idb ui describe-all) ────────────────────────────────────
// Actual idb output fields: type, role, role_description, AXLabel, AXValue,
// AXUniqueId, frame {x,y,width,height}, enabled, subrole, title, help
function parseIOSElements(rawElements) {
  const results = [];

  function traverse(el) {
    const frame = el.frame || el.rect;
    if (frame) {
      const left   = Math.round(frame.x);
      const top    = Math.round(frame.y);
      const right  = Math.round(frame.x + frame.width);
      const bottom = Math.round(frame.y + frame.height);

      if (right > left && bottom > top) {
        const role = el.role || '';
        const type = el.type || el.role_description || '';
        results.push({
          platform: 'ios',
          // Identity
          class:          type,
          resourceId:     el.AXUniqueId || '',
          package:        '',
          role:           role,
          roleDescription: el.role_description || '',
          // Content
          text:           el.AXLabel    || el.title || '',
          contentDesc:    String(el.AXValue ?? ''),
          helpText:       el.help       || '',
          // State
          clickable:     role.includes('Button') || role.includes('Link') || type === 'Button' || type === 'Link',
          longClickable: false,
          scrollable:    role.includes('ScrollArea') || role.includes('Scrollable'),
          checkable:     role.includes('CheckBox') || role.includes('RadioButton'),
          enabled:       el.enabled !== false,
          focusable:     true,
          focused:       false,
          checked:       false,
          selected:      false,
          password:      role.includes('SecureTextField') || type.includes('SecureTextField'),
          traits:        [],
          bounds: { left, top, right, bottom },
        });
      }
    }

    // Recursively traverse children if present (some idb versions nest them)
    if (el.children && Array.isArray(el.children)) {
      for (const child of el.children) traverse(child);
    }
  }

  for (const el of rawElements) traverse(el);
  return results;
}

// ── Hit testing ───────────────────────────────────────────────────────────────
function findElementAt(deviceX, deviceY) {
  let best = null, bestArea = Infinity;
  for (const el of elements) {
    const { left, top, right, bottom } = el.bounds;
    if (deviceX >= left && deviceX <= right && deviceY >= top && deviceY <= bottom) {
      const area = (right - left) * (bottom - top);
      if (area < bestArea) { best = el; bestArea = area; }
    }
  }
  return best;
}

// ── Mouse events ──────────────────────────────────────────────────────────────
function onMouseMove(ev) {
  const { x, y } = getCanvasXY(ev);
  const { x: dX, y: dY } = canvasToDevice(x, y);
  updateStatus('cursor', `${dX}, ${dY}`);

  if (mode !== 'explore') return;

  const el = findElementAt(dX, dY);
  if (el !== hoveredElement) {
    hoveredElement = el;
    oCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    if (el) { drawOverlay(el); showProps(el); }
    else setPropsEmpty();
  }
}

function onMouseLeave() {
  hoveredElement = null;
  oCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  updateStatus('cursor', '');
  if (mode === 'explore') setPropsEmpty();
}

// ── Overlay drawing ───────────────────────────────────────────────────────────
function drawOverlay(el) {
  const b = el.bounds;
  const tl = deviceToCanvas(b.left, b.top);
  const br = deviceToCanvas(b.right, b.bottom);
  const w = br.x - tl.x, h = br.y - tl.y;

  oCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

  // Choose color by platform
  const color = el.platform === 'ios' ? '255, 149, 0' : '64, 165, 255'; // orange for iOS, blue for Android

  oCtx.fillStyle = `rgba(${color}, 0.12)`;
  oCtx.fillRect(tl.x, tl.y, w, h);

  oCtx.strokeStyle = `rgb(${color})`;
  oCtx.lineWidth = 1.5;
  oCtx.strokeRect(tl.x + 0.5, tl.y + 0.5, w - 1, h - 1);

  // Corner dots
  oCtx.fillStyle = `rgb(${color})`;
  [[tl.x, tl.y], [br.x, tl.y], [tl.x, br.y], [br.x, br.y]].forEach(([cx, cy]) => {
    oCtx.beginPath();
    oCtx.arc(cx, cy, 3, 0, Math.PI * 2);
    oCtx.fill();
  });

  // Label tooltip — for iOS prefer label text; for Android prefer text/contentDesc
  const label = el.text || el.contentDesc || shortClass(el.class);
  if (label) {
    oCtx.font = '10px SF Mono, Fira Code, monospace';
    const tw = oCtx.measureText(label).width;
    const lw = tw + 8, lh = 16;
    let lx = tl.x, ly = tl.y - lh - 2;
    if (ly < 0) ly = tl.y + 2;
    if (lx + lw > overlayCanvas.width) lx = overlayCanvas.width - lw - 2;

    oCtx.fillStyle = 'rgba(20, 26, 40, 0.92)';
    oCtx.beginPath();
    if (oCtx.roundRect) oCtx.roundRect(lx, ly, lw, lh, 3);
    else oCtx.rect(lx, ly, lw, lh);
    oCtx.fill();

    oCtx.strokeStyle = `rgb(${color})`;
    oCtx.lineWidth = 1;
    oCtx.stroke();

    oCtx.fillStyle = '#e2e8f0';
    oCtx.fillText(label, lx + 4, ly + 11);
  }
}

// ── Properties panel ──────────────────────────────────────────────────────────
function showProps(el) {
  const b = el.bounds;
  const w = b.right - b.left, h = b.bottom - b.top;
  const isIOS = el.platform === 'ios';

  const boolRows = isIOS
    ? [
        ['Enabled',    el.enabled],
        ['Focused',    el.focused],
        ['Selected',   el.selected],
        ['Clickable',  el.clickable],
        ['Scrollable', el.scrollable],
      ]
    : [
        ['Clickable',   el.clickable],
        ['Long Click',  el.longClickable],
        ['Scrollable',  el.scrollable],
        ['Checkable',   el.checkable],
        ['Enabled',     el.enabled],
        ['Focusable',   el.focusable],
        ['Focused',     el.focused],
        ['Checked',     el.checked],
        ['Selected',    el.selected],
        ['Password',    el.password],
      ];

  propsContent.innerHTML = `
    <div class="prop-section">
      <div class="prop-section-title">Identity</div>
      <div class="prop-row">
        <span class="prop-label">${isIOS ? 'Type' : 'Class'}</span>
        <span class="prop-value" title="${escHtml(el.class)}">${escHtml(shortClass(el.class))}</span>
      </div>
      ${isIOS ? `
      <div class="prop-row">
        <span class="prop-label">Role</span>
        <span class="prop-value">${escHtml(el.role) || dash()}</span>
      </div>
      <div class="prop-row">
        <span class="prop-label">Role desc</span>
        <span class="prop-value">${escHtml(el.roleDescription) || dash()}</span>
      </div>` : `
      <div class="prop-row">
        <span class="prop-label">Full class</span>
        <span class="prop-value" style="font-size:10px">${escHtml(el.class) || dash()}</span>
      </div>
      <div class="prop-row">
        <span class="prop-label">Package</span>
        <span class="prop-value">${escHtml(el.package) || dash()}</span>
      </div>`}
      <div class="prop-row">
        <span class="prop-label">${isIOS ? 'Identifier' : 'Resource ID'}</span>
        <span class="prop-value">${escHtml(el.resourceId) || dash()}</span>
      </div>
    </div>

    <div class="prop-section">
      <div class="prop-section-title">Content</div>
      <div class="prop-row">
        <span class="prop-label">${isIOS ? 'Label' : 'Text'}</span>
        <span class="prop-value">${escHtml(el.text) || dash()}</span>
      </div>
      <div class="prop-row">
        <span class="prop-label">${isIOS ? 'Value' : 'Description'}</span>
        <span class="prop-value">${escHtml(el.contentDesc) || dash()}</span>
      </div>
      ${isIOS && el.traits && el.traits.length ? `
      <div class="prop-row">
        <span class="prop-label">Traits</span>
        <div class="trait-list">
          ${el.traits.map(t => `<span class="trait-tag">${escHtml(t)}</span>`).join('')}
        </div>
      </div>` : ''}
    </div>

    <div class="prop-section">
      <div class="prop-section-title">Bounds</div>
      <div class="prop-row">
        <span class="prop-label">Position</span>
        <span class="prop-value">[${b.left}, ${b.top}]</span>
      </div>
      <div class="prop-row">
        <span class="prop-label">Size</span>
        <span class="prop-value">${w} × ${h}${isIOS ? ' pt' : ' px'}</span>
      </div>
      <div class="prop-row">
        <span class="prop-label">Raw</span>
        <span class="prop-value">[${b.left},${b.top}][${b.right},${b.bottom}]</span>
      </div>
    </div>

    <div class="prop-section">
      <div class="prop-section-title">State</div>
      <div class="bool-grid">
        ${boolRows.map(([label, val]) => `
          <div class="bool-item">
            <span class="bi-label">${label}</span>
            <span class="bool-tag ${val ? 't' : 'f'}">${val ? 'true' : 'false'}</span>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function setPropsEmpty() {
  propsContent.innerHTML = '<div class="props-empty">Hover over an element in<br>Explore mode to inspect it</div>';
}

// ── Action mode ───────────────────────────────────────────────────────────────
async function onCanvasClick(ev) {
  if (mode !== 'action') return;
  if (dragStart) {
    const { x, y } = getCanvasXY(ev);
    if (Math.hypot(x - dragStart.x, y - dragStart.y) > DRAG_THRESHOLD) return;
  }
  const { x, y } = getCanvasXY(ev);
  const { x: dX, y: dY } = canvasToDevice(x, y);
  try {
    await apiFetch('/api/touch', { x: dX, y: dY });
    setTimeout(() => fetchDump(true), 600);
  } catch { /* */ }
}

function onMouseDown(ev) {
  if (mode === 'action') dragStart = getCanvasXY(ev);
}

async function onMouseUp(ev) {
  if (mode !== 'action' || !dragStart) return;
  const end = getCanvasXY(ev);
  const dist = Math.hypot(end.x - dragStart.x, end.y - dragStart.y);
  if (dist > DRAG_THRESHOLD) {
    const s = canvasToDevice(dragStart.x, dragStart.y);
    const e = canvasToDevice(end.x, end.y);
    try {
      await apiFetch('/api/swipe', { x1: s.x, y1: s.y, x2: e.x, y2: e.y, duration: 300 });
      setTimeout(() => fetchDump(true), 700);
    } catch { /* */ }
  }
  dragStart = null;
}

async function onWheel(ev) {
  if (mode !== 'action') return;
  ev.preventDefault();
  const { x, y } = getCanvasXY(ev);
  const { x: dX, y: dY } = canvasToDevice(x, y);
  const dy = ev.deltaY > 0 ? 300 : -300;
  try {
    await apiFetch('/api/swipe', { x1: dX, y1: dY, x2: dX, y2: dY - dy, duration: 250 });
    setTimeout(() => fetchDump(true), 600);
  } catch { /* */ }
}

// ── Keyboard ──────────────────────────────────────────────────────────────────
// Android: ADB keyevent codes
const ANDROID_KEYS = {
  Backspace: 67, Delete: 67, Enter: 66, Escape: 4,
  Tab: 61, ArrowLeft: 21, ArrowRight: 22, ArrowUp: 19, ArrowDown: 20,
  F1: 3, F2: 4, F3: 82,
};

// iOS: idb key names
const IOS_KEYS = {
  Backspace: 'delete', Delete: 'delete', Enter: 'return',
  Escape: 'escape', Tab: 'tab',
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
  F1: 'home', F2: 'back',
};

async function onKeyDown(ev) {
  if (mode !== 'action') return;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(ev.target.tagName)) return;
  ev.preventDefault();

  const isIOS = deviceInfo && deviceInfo.platform === 'ios';

  if (isIOS) {
    const keyname = IOS_KEYS[ev.key];
    if (keyname) {
      await apiFetch('/api/key', { keyname }).catch(() => {});
    } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      await apiFetch('/api/text', { text: ev.key }).catch(() => {});
    }
  } else {
    const keycode = ANDROID_KEYS[ev.key];
    if (keycode !== undefined) {
      await apiFetch('/api/key', { keycode }).catch(() => {});
    } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      await apiFetch('/api/text', { text: ev.key }).catch(() => {});
    }
  }

  setTimeout(() => fetchDump(true), 500);
}

// ── Mode switching ────────────────────────────────────────────────────────────
function setMode(newMode) {
  mode = newMode;
  modeExploreBtn.classList.toggle('active', mode === 'explore');
  modeActionBtn.classList.toggle('active', mode === 'action');
  statusMode.textContent = mode.toUpperCase();
  statusMode.className = `status-chip ${mode}`;
  overlayCanvas.style.cursor = mode === 'action' ? 'crosshair' : 'default';

  if (mode === 'action') {
    hoveredElement = null;
    oCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
    setPropsEmpty();
  }
  if (mode === 'explore') startDumpPolling();
}

// ── Utilities ─────────────────────────────────────────────────────────────────
function updateStatus(key, html) {
  const map = {
    mode: statusMode, elements: statusElements, resolution: statusResolution,
    cursor: statusCursor, dump: statusDump,
  };
  if (map[key]) map[key].innerHTML = html;
}

function shortClass(cls) {
  if (!cls) return '';
  return cls.split('.').pop();
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function dash() { return '<span style="color:var(--text-faint)">—</span>'; }

async function apiFetch(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}
