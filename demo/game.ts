import { World } from './runtime/world.js';
import { presets, defaults } from './presets/index.js';

const preset = presets.find((item) => item.id === 'viscous-pour')!;
const gamePreset = { ...preset, camera: [1.65, 0.9, 0.05] as const, target: [0, 0.35, 0] as const };
const error = document.querySelector<HTMLElement>('#error')!;
const addMud = document.querySelector<HTMLButtonElement>('#add-mud')!;
const start = document.querySelector<HTMLButtonElement>('#start')!;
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
  start.textContent = 'Start washing';
} catch (reason) {
  error.textContent = `Could not start the water. A browser with WebGPU is required: ${String(reason)}`;
  start.textContent = 'WebGPU is required';
}
start.addEventListener('click', () => document.querySelector('#intro')!.classList.add('hidden'));
document.querySelector('#info')!.addEventListener('click', () => infoDialog.showModal());
document.querySelector('#close-info')!.addEventListener('click', () => infoDialog.close());
infoDialog.addEventListener('click', (event) => { if (event.target === infoDialog) infoDialog.close(); });
window.addEventListener('elephant-cleanliness', (event) => {
  document.querySelector('#clean-percent')!.textContent = `${Math.round((event as CustomEvent<number>).detail)}%`;
});
addMud.addEventListener('click', () => {
  addMud.disabled = true;
  window.dispatchEvent(new Event('elephant-mud-rain'));
  window.setTimeout(() => { addMud.disabled = false; }, 1800);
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
const drops: { x: number; y: number; vx: number; vy: number; life: number; maxLife: number; size: number; mud?: boolean; rotation?: number; rain?: boolean; targetY?: number }[] = [];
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
      for (let i = 0; i < 8 && drops.length < 180; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = 30 + Math.random() * 95;
        const life = .18 + Math.random() * .35;
        drops.push({ x: impactX + (Math.random() - .5) * 20, y: impactY + (Math.random() - .5) * 20, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 30, life, maxLife: life, size: .4 + Math.random() * 1.8 });
      }
    }
  }
  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i]!;
    d.life -= dt;
    if (d.life <= 0) { drops.splice(i, 1); continue; }
    d.x += d.vx * dt; d.y += d.vy * dt; d.vy += (d.rain ? 500 : 330) * dt;
    if (d.rain && d.targetY !== undefined && d.y >= d.targetY) { drops.splice(i, 1); continue; }
    spray.beginPath();
    if (d.mud) {
      spray.ellipse(d.x, d.y, d.size, d.size * .65, d.rotation ?? 0, 0, Math.PI * 2);
      spray.fillStyle = `rgba(91,58,32,${Math.min(.9, d.life / d.maxLife)})`;
    } else {
      spray.ellipse(d.x, d.y, d.size * .6, d.size * 1.7, 0, 0, Math.PI * 2);
      spray.fillStyle = `rgba(177,207,208,${Math.min(.7, d.life / d.maxLife)})`;
    }
    spray.fill();
  }
  requestAnimationFrame(animateSpray);
}
requestAnimationFrame(animateSpray);
