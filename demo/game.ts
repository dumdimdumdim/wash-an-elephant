import { World } from './runtime/world.js';
import { presets, defaults } from './presets/index.js';

const preset = presets.find((item) => item.id === 'viscous-pour')!;
const gamePreset = { ...preset, camera: [1.65, 0.9, 0.05] as const, target: [0, 0.35, 0] as const };
const error = document.querySelector<HTMLElement>('#error')!;
const addMud = document.querySelector<HTMLButtonElement>('#add-mud')!;
const start = document.querySelector<HTMLButtonElement>('#start')!;
const loading = document.querySelector<HTMLElement>('#loading')!;
const loadError = document.querySelector<HTMLElement>('#load-error')!;
const infoDialog = document.querySelector<HTMLDialogElement>('#info-dialog')!;
const world = new World(gamePreset, () => {}, () => {}, (reason) => {
  error.textContent = `Could not start the water: ${String(reason)}`;
}, () => {});
world.looping = false;
world.ambientOcclusion = false;
document.querySelector<HTMLElement>('#stage')!.append(world.canvas);
try {
  await world.init(document.querySelector<HTMLElement>('#stage')!, defaults(gamePreset), 2500);
  world.start();
  addMud.disabled = false;
  start.disabled = false;
  loading.hidden = true;
} catch (reason) {
  error.textContent = `Could not start the water. A browser with WebGPU is required: ${String(reason)}`;
  loading.hidden = true;
  loadError.hidden = false;
  loadError.textContent = 'Could not load the game. A browser with WebGPU is required.';
}
start.addEventListener('click', () => document.querySelector('#intro')!.classList.add('hidden'));
document.querySelector('#info')!.addEventListener('click', () => infoDialog.showModal());
document.querySelector('#close-info')!.addEventListener('click', () => infoDialog.close());
infoDialog.addEventListener('click', (event) => { if (event.target === infoDialog) infoDialog.close(); });
window.addEventListener('elephant-cleanliness', (event) => {
  document.querySelector('#clean-percent')!.textContent = `${Math.round((event as CustomEvent<number>).detail)}%`;
});
let mudTimeout: number | undefined;
const mudDone = () => { window.clearTimeout(mudTimeout); addMud.disabled = false; };
window.addEventListener('elephant-mud-done', mudDone);
addMud.addEventListener('click', () => {
  addMud.disabled = true;
  window.dispatchEvent(new Event('elephant-mud-rain'));
  // The scene reports when the mud has landed; this only guards against it never doing so.
  mudTimeout = window.setTimeout(mudDone, 6000);
});

const sprayCanvas = document.querySelector<HTMLCanvasElement>('#spray')!;
const spray = sprayCanvas.getContext('2d')!;
const stage = document.querySelector<HTMLElement>('#stage')!;
let spraying = false;
let impact = false;
let impactX = 0, impactY = 0;
let tool = 'wash';
let pointerX = 0;
let pointerY = 0;
let pointerId: number | undefined;
const drops: { x: number; y: number; vx: number; vy: number; life: number; maxLife: number; size: number; mud?: boolean; rotation?: number; rain?: boolean; targetY?: number; mist?: boolean; grow?: number }[] = [];
// Pre-rendered soft sprites: a glossy streak for droplets and a faint puff for mist.
function makeSprite(width: number, height: number, stops: [number, string][]) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.scale(1, height / width);
  const gradient = context.createRadialGradient(width / 2, width / 2, 0, width / 2, width / 2, width / 2);
  for (const [offset, color] of stops) gradient.addColorStop(offset, color);
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, width);
  return canvas;
}
const dropSprite = makeSprite(64, 16, [[0, 'rgba(255,255,255,.95)'], [.45, 'rgba(205,236,242,.7)'], [.8, 'rgba(150,205,220,.28)'], [1, 'rgba(150,205,220,0)']]);
const mistSprite = makeSprite(64, 64, [[0, 'rgba(225,244,248,.5)'], [.55, 'rgba(205,234,242,.18)'], [1, 'rgba(205,234,242,0)']]);
function resizeSpray() {
  const ratio = Math.min(window.devicePixelRatio, 2);
  sprayCanvas.width = Math.round(innerWidth * ratio);
  sprayCanvas.height = Math.round(innerHeight * ratio);
  spray.setTransform(ratio, 0, 0, ratio, 0, 0);
}
resizeSpray();
window.addEventListener('resize', resizeSpray);
window.addEventListener('elephant-tool', (event) => { tool = (event as CustomEvent<string>).detail; spraying = false; });
window.addEventListener('elephant-impact', (event) => {
  const point = (event as CustomEvent<{x: number; y: number} | null>).detail;
  impact = Boolean(point);
  if (point) { impactX = point.x; impactY = point.y; }
});
window.addEventListener('elephant-mud-hit', () => {
  if (!spraying || tool !== 'wash' || !impact) return;
  for (let i = 0; i < 2 && drops.length < 180; i++) {
    const life = .35 + Math.random() * .35;
    drops.push({ x: impactX + (Math.random() - .5) * 12, y: impactY, vx: (Math.random() - .5) * 140, vy: -35 - Math.random() * 75, life, maxLife: life, size: 1.5 + Math.random() * 2.5, mud: true, rotation: Math.random() * Math.PI });
  }
});
stage.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  pointerId = event.pointerId;
  pointerX = event.clientX;
  pointerY = event.clientY;
  spraying = true;
});
window.addEventListener('pointermove', (event) => {
  if (event.pointerId !== pointerId) return;
  pointerX = event.clientX;
  pointerY = event.clientY;
});
function stop(event?: PointerEvent) {
  if (!event || event.pointerId === pointerId) { spraying = false; pointerId = undefined; }
}
window.addEventListener('pointerup', stop);
window.addEventListener('pointercancel', stop);
window.addEventListener('blur', () => stop());
let lastTime = performance.now();
function animateSpray(now: number) {
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;
  spray.clearRect(0, 0, innerWidth, innerHeight);
  if (spraying && tool === 'wash') {
    if (impact) {
      // Water bounces back off the skin in a fan, with a soft puff of mist where it lands.
      for (let i = 0; i < 6 && drops.length < 260; i++) {
        const angle = -Math.PI / 2 + (Math.random() - .5) * 2.5;
        const speed = 60 + Math.random() * 170;
        const life = .22 + Math.random() * .4;
        drops.push({ x: impactX + (Math.random() - .5) * 14, y: impactY + (Math.random() - .5) * 8, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, life, maxLife: life, size: .6 + Math.random() * 1.9 });
      }
      if (drops.length < 260 && Math.random() < .7) {
        const life = .35 + Math.random() * .3;
        drops.push({ x: impactX + (Math.random() - .5) * 18, y: impactY, vx: (Math.random() - .5) * 30, vy: -18 - Math.random() * 18, life, maxLife: life, size: 7 + Math.random() * 6, mist: true, grow: 38 });
      }
    }
  }
  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i]!;
    d.life -= dt;
    if (d.life <= 0) { drops.splice(i, 1); continue; }
    d.x += d.vx * dt; d.y += d.vy * dt; d.vy += (d.mist ? 0 : d.rain ? 500 : 330) * dt;
    if (d.rain && d.targetY !== undefined && d.y >= d.targetY) { drops.splice(i, 1); continue; }
    const fade = Math.min(1, d.life / d.maxLife);
    if (d.mist) {
      d.size += (d.grow ?? 0) * dt;
      spray.globalAlpha = fade * .55;
      spray.drawImage(mistSprite, d.x - d.size, d.y - d.size, d.size * 2, d.size * 2);
      spray.globalAlpha = 1;
      continue;
    }
    if (d.mud) {
      spray.beginPath();
      spray.ellipse(d.x, d.y, d.size, d.size * .65, d.rotation ?? 0, 0, Math.PI * 2);
      spray.fillStyle = `rgba(91,58,32,${Math.min(.9, fade)})`;
      spray.fill();
      spray.beginPath();
      spray.ellipse(d.x - d.size * .25, d.y - d.size * .25, d.size * .35, d.size * .2, d.rotation ?? 0, 0, Math.PI * 2);
      spray.fillStyle = `rgba(160,118,78,${Math.min(.5, fade * .5)})`;
      spray.fill();
      continue;
    }
    // Water: a streak stretched along its direction of travel, bright in the middle.
    const speed = Math.hypot(d.vx, d.vy);
    const length = Math.max(d.size * 2.4, Math.min(16, speed * .05));
    const width = Math.max(1.6, d.size * 1.7);
    spray.save();
    spray.globalAlpha = fade * .9;
    spray.translate(d.x, d.y);
    spray.rotate(Math.atan2(d.vy, d.vx));
    spray.drawImage(dropSprite, -length / 2, -width / 2, length, width);
    spray.restore();
  }
  requestAnimationFrame(animateSpray);
}
requestAnimationFrame(animateSpray);
