import init, { loadFile } from './pkg/brick_cartographer.js';

const DEFAULT_SCALE = 0.1;
const MAX_SCALE = 20;
const MIN_SCALE = 0.01;
const SCROLL_INTENSITY = 1.2;
const ROTATE_ANGLE = Math.PI / 8;
const WORLD_POLL_MS = 30000;

// mirrors src/m3.rs in BrickCartographer so marker positions
// go through the exact same transform as the webgl vertices
const m3 = {
  multiply(a, b) {
    return [
      b[0] * a[0] + b[1] * a[3] + b[2] * a[6],
      b[0] * a[1] + b[1] * a[4] + b[2] * a[7],
      b[0] * a[2] + b[1] * a[5] + b[2] * a[8],
      b[3] * a[0] + b[4] * a[3] + b[5] * a[6],
      b[3] * a[1] + b[4] * a[4] + b[5] * a[7],
      b[3] * a[2] + b[4] * a[5] + b[5] * a[8],
      b[6] * a[0] + b[7] * a[3] + b[8] * a[6],
      b[6] * a[1] + b[7] * a[4] + b[8] * a[7],
      b[6] * a[2] + b[7] * a[5] + b[8] * a[8],
    ];
  },
  projection(w, h) {
    return [2 / w, 0, 0, 0, -2 / h, 0, -1, 1, 1];
  },
  translate(m, tx, ty) {
    return m3.multiply(m, [1, 0, 0, 0, 1, 0, tx, ty, 1]);
  },
  rotate(m, angle) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return m3.multiply(m, [c, -s, 0, s, c, 0, 0, 0, 1]);
  },
  scale(m, sx, sy) {
    return m3.multiply(m, [sx, 0, 0, 0, sy, 0, 0, 0, 1]);
  },
};

const canvas = document.querySelector('.map-canvas');
const markersEl = document.getElementById('markers');
const worldNameEl = document.getElementById('world-name');
const playerCountEl = document.getElementById('player-count');
const loadingEl = document.getElementById('loading');
const errorEl = document.getElementById('error');

const state = {
  save: null,
  centroid: [0, 0],
  pan: { x: 0, y: 0 },
  scale: DEFAULT_SCALE,
  rotation: 0,
  dragPos: null,
  worldEtag: null,
  players: [],
  markerEls: new Map(),
};

function showError(msg) {
  errorEl.textContent = msg;
  errorEl.classList.remove('hidden');
}

function clearError() {
  errorEl.classList.add('hidden');
}

function viewMatrix() {
  let m = m3.projection(canvas.width, canvas.height);
  m = m3.translate(m, canvas.width / 2, canvas.height / 2);
  m = m3.scale(m, state.scale, state.scale);
  m = m3.rotate(m, state.rotation);
  m = m3.translate(m, state.pan.x - state.centroid[0], state.pan.y - state.centroid[1]);
  return m;
}

function worldToScreen(m, wx, wy) {
  const clipX = m[0] * wx + m[3] * wy + m[6];
  const clipY = m[1] * wx + m[4] * wy + m[7];
  return [((clipX + 1) / 2) * canvas.width, ((1 - clipY) / 2) * canvas.height];
}

function redraw() {
  if (!state.save) return;
  if (canvas.width !== canvas.clientWidth || canvas.height !== canvas.clientHeight) {
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
  }
  state.save.render(canvas.width, canvas.height, state.pan.x, state.pan.y, state.scale, state.rotation);
  updateMarkers();
}

function updateMarkers() {
  const m = state.save ? viewMatrix() : null;
  const seen = new Set();

  for (const player of state.players) {
    seen.add(player.name);
    let el = state.markerEls.get(player.name);
    if (!el) {
      el = document.createElement('div');
      el.className = 'marker';
      const dot = document.createElement('div');
      dot.className = 'dot';
      const label = document.createElement('div');
      label.className = 'label';
      label.textContent = player.name;
      el.append(dot, label);
      markersEl.appendChild(el);
      state.markerEls.set(player.name, el);
    }
    el.classList.toggle('dead', player.isDead);
    if (m && player.pos) {
      const [sx, sy] = worldToScreen(m, player.pos[0], player.pos[1]);
      el.style.transform = `translate(-50%, -50%) translate(${sx}px, ${sy}px)`;
      el.style.display = '';
    } else {
      el.style.display = 'none';
    }
  }

  for (const [name, el] of state.markerEls) {
    if (!seen.has(name)) {
      el.remove();
      state.markerEls.delete(name);
    }
  }

  playerCountEl.textContent = `${state.players.length} player${state.players.length === 1 ? '' : 's'} online`;
}

async function loadWorld(firstLoad) {
  const res = await fetch('/api/world');
  if (!res.ok) {
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error || `world fetch failed (${res.status})`);
  }
  state.worldEtag = res.headers.get('ETag');
  worldNameEl.textContent = decodeURIComponent(res.headers.get('X-World-Name') || 'world');

  const body = new Uint8Array(await res.arrayBuffer());
  const save = loadFile(body);
  save.buildVertexBuffer(false, true);

  if (state.save) state.save.free();
  state.save = save;
  state.centroid = Array.from(save.centroid());

  if (firstLoad) resetView();
  redraw();
}

async function refreshWorldIfChanged() {
  try {
    const res = await fetch('/api/world', { method: 'HEAD' });
    if (res.ok && res.headers.get('ETag') !== state.worldEtag) {
      await loadWorld(false);
    }
  } catch (err) {
    console.error('world refresh failed:', err);
  }
}

async function pollPlayers() {
  try {
    const res = await fetch('/api/players');
    if (res.ok) {
      state.players = await res.json();
      updateMarkers();
    }
  } catch (err) {
    console.error('player poll failed:', err);
  }
}

function resetView() {
  state.pan = { x: 0, y: 0 };
  state.scale = DEFAULT_SCALE;
  state.rotation = 0;
}

function zoomIn() {
  if (state.scale < MAX_SCALE) state.scale *= SCROLL_INTENSITY;
}

function zoomOut() {
  if (state.scale > MIN_SCALE) state.scale /= SCROLL_INTENSITY;
}

function panBetween(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const cos = Math.cos(state.rotation);
  const sin = Math.sin(state.rotation);
  return {
    x: state.pan.x + (dx * cos - dy * sin) / state.scale,
    y: state.pan.y + (dx * sin + dy * cos) / state.scale,
  };
}

function pointerPos(e) {
  return e.touches ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : { x: e.clientX, y: e.clientY };
}

function onDragStart(e) {
  state.dragPos = pointerPos(e);
  canvas.classList.add('dragging');
}

function onDragMove(e) {
  if (!state.dragPos) return;
  e.preventDefault();
  const pos = pointerPos(e);
  state.pan = panBetween(state.dragPos, pos);
  state.dragPos = pos;
  redraw();
}

function onDragEnd() {
  state.dragPos = null;
  canvas.classList.remove('dragging');
}

function onWheel(e) {
  e.preventDefault();
  const mouse = { x: e.clientX, y: e.clientY };
  const center = { x: canvas.width / 2, y: canvas.height / 2 };
  state.pan = panBetween(mouse, center);
  if (e.deltaY > 0) zoomOut();
  else zoomIn();
  state.pan = panBetween(center, mouse);
  redraw();
}

canvas.addEventListener('mousedown', onDragStart);
canvas.addEventListener('mousemove', onDragMove);
window.addEventListener('mouseup', onDragEnd);
canvas.addEventListener('touchstart', onDragStart, { passive: true });
canvas.addEventListener('touchmove', onDragMove, { passive: false });
canvas.addEventListener('touchend', onDragEnd);
canvas.addEventListener('touchcancel', onDragEnd);
canvas.addEventListener('wheel', onWheel, { passive: false });
window.addEventListener('resize', redraw);

document.getElementById('zoom-in').onclick = () => { zoomIn(); redraw(); };
document.getElementById('zoom-out').onclick = () => { zoomOut(); redraw(); };
document.getElementById('rotate-cw').onclick = () => { state.rotation -= ROTATE_ANGLE; redraw(); };
document.getElementById('rotate-ccw').onclick = () => { state.rotation += ROTATE_ANGLE; redraw(); };
document.getElementById('home').onclick = () => { resetView(); redraw(); };

async function main() {
  loadingEl.classList.remove('hidden');
  try {
    await init({ module_or_path: './pkg/brick_cartographer_bg.wasm' });

    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;

    await loadWorld(true);
    clearError();
  } catch (err) {
    console.error(err);
    showError(String(err));
  } finally {
    loadingEl.classList.add('hidden');
  }

  const info = await fetch('/api/info').then(r => r.json()).catch(() => ({}));
  const pollMs = Math.max(500, (info.playerPollSeconds || 2) * 1000);

  pollPlayers();
  setInterval(pollPlayers, pollMs);
  setInterval(refreshWorldIfChanged, WORLD_POLL_MS);
}

main();
