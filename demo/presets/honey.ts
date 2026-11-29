import {
  AdditiveBlending,
  AnimationMixer,
  Box3,
  BufferAttribute,
  CanvasTexture,
  Color,
  BufferGeometry,
  CylinderGeometry,
  Float32BufferAttribute,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  SkinnedMesh,
  Plane,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  RepeatWrapping,
  SphereGeometry,
  Vector2,
  TorusGeometry,
  Vector3,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Fn, If, attribute, clamp, dFdx, dFdy, dot, float, instanceIndex, instancedArray, int, materialNormal, mix, mx_fractal_noise_float, normalLocal, fwidth, normalView, positionGeometry, positionLocal, positionView, smoothstep, texture, uniform, uv, vec3, vec4 } from 'three/tsl';
import {
  FluidSystem,
  ParticleSystem,
  PrimitiveSet,
  SDFCollider,
  SimLoop,
  ViscositySolver,
  decodeSdfBinary,
  type SDFData,
} from '../../src/index.js';
import { basin, material } from '../runtime/stage.js';
import type { BuildContext, Experiment, Values } from '../types.js';
import { liquidVisual } from './liquids.js';
import { scaledSubsteps, tank } from './shared.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export const BUNNY_YAW = 2.16;
const MESH_MAGIC = 0x4e554242;
/** Height of the circling nozzle above the floor, and the speed of the stream leaving it. */
const NOZZLE_HEIGHT = 0.75,
  POUR_SPEED = 1.6;

/** Thickness of a fresh mud layer in metres. */
const MUD_THICKNESS = 0.010;
/** Side of the baked ground-shadow square in metres, and its resolution. */
const GROUND_SIZE = 3.0,
  GROUND_PX = 768;

/**
 * Bake a soft ground shadow from the elephant's actual skinned silhouette.
 * `points` are world-space xyz triplets. Three layers are stacked: a broad vertical
 * occlusion under the body, a softer cast shadow along the key light, and a tight
 * contact shadow around whatever is near the floor. Overlapping translucent sprites
 * saturate like a real density, so this needs no shadow-map pass.
 */
function bakeGroundShadow(points: ArrayLike<number>, groundY: number, light: Vector3): HTMLCanvasElement {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 64;
  const sc = sprite.getContext('2d')!;
  const g = sc.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(0,0,0,1)');
  g.addColorStop(0.35, 'rgba(0,0,0,.6)');
  g.addColorStop(0.7, 'rgba(0,0,0,.16)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  sc.fillStyle = g;
  sc.fillRect(0, 0, 64, 64);

  const layers = [
    // Broad occlusion straight below the body.
    { base: 0.05, spread: 0.22, maxY: Infinity, shift: 0, sprite: 0.05, strength: 0.34 },
    // Cast shadow, displaced away from the key light and softer with height.
    { base: 0.018, spread: 0.075, maxY: Infinity, shift: 0.6, sprite: 0.06, strength: 0.34 },
    // Tight contact darkening around the feet and anything close to the floor.
    { base: 0.02, spread: 0.12, maxY: 0.2, shift: 0, sprite: 0.1, strength: 0.5 },
  ];
  const out = document.createElement('canvas');
  out.width = out.height = GROUND_PX;
  const oc = out.getContext('2d')!;
  const pxPerMetre = GROUND_PX / GROUND_SIZE;
  const layer = document.createElement('canvas');
  layer.width = layer.height = GROUND_PX;
  const lc = layer.getContext('2d')!;
  for (const l of layers) {
    lc.clearRect(0, 0, GROUND_PX, GROUND_PX);
    lc.globalAlpha = l.sprite;
    for (let i = 0; i < points.length; i += 6) {
      const h = Math.max(0, points[i + 1]! - groundY);
      if (h > l.maxY) continue;
      const sigma = l.base + l.spread * h;
      const x = points[i]! - (light.x / light.y) * h * l.shift;
      const z = points[i + 2]! - (light.z / light.y) * h * l.shift;
      const r = sigma * pxPerMetre * 1.6;
      lc.drawImage(sprite, (0.5 + x / GROUND_SIZE) * GROUND_PX - r, (0.5 + z / GROUND_SIZE) * GROUND_PX - r, r * 2, r * 2);
    }
    oc.globalAlpha = l.strength;
    oc.drawImage(layer, 0, 0);
  }
  return out;
}

/** Decode the quantized Stanford bunny written by `npm run assets:honey`. */
export async function loadBunny(): Promise<{ mesh: Mesh; sdf: SDFData; aim: Vector3 }> {
  const base = `${import.meta.env.BASE_URL}models/honey/`;
  const [meshBytes, sdfBytes] = await Promise.all(
    ['bunny.mesh.bin', 'bunny.sdf.bin'].map(async (file) => {
      const response = await fetch(base + file);
      if (!response.ok) throw new Error(`Could not load ${file}.`);
      return response.arrayBuffer();
    }),
  );
  const view = new DataView(meshBytes!);
  if (view.getUint32(0, true) !== MESH_MAGIC) throw new Error('The bunny mesh is invalid.');
  const vertices = view.getUint32(4, true),
    indexCount = view.getUint32(8, true);
  const min = [0, 1, 2].map((k) => view.getFloat32(12 + k * 4, true));
  const max = [0, 1, 2].map((k) => view.getFloat32(24 + k * 4, true));
  const quantized = new Uint16Array(meshBytes!, 36, vertices * 3);
  const positions = new Float32Array(vertices * 3);
  for (let i = 0; i < positions.length; i++)
    positions[i] = min[i % 3]! + (quantized[i]! / 65535) * (max[i % 3]! - min[i % 3]!);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(
    new BufferAttribute(new Uint16Array(meshBytes!, 36 + vertices * 6, indexCount), 1),
  );
  geometry.computeVertexNormals();
  const mesh = new Mesh(
    geometry,
    new MeshStandardMaterial({ color: 0xf4f0ea, roughness: 0.32, metalness: 0 }),
  );
  mesh.rotation.y = BUNNY_YAW;
  mesh.castShadow = mesh.receiveShadow = true;
  // Aim the nozzle's circle at the head and upper back, below the ears.
  const top = max[1]!;
  const aim = new Vector3();
  let n = 0;
  for (let i = 0; i < positions.length; i += 3)
    if (positions[i + 1]! > top * 0.5 && positions[i + 1]! < top * 0.78) {
      aim.x += positions[i]!;
      aim.z += positions[i + 2]!;
      n++;
    }
  aim.divideScalar(Math.max(1, n)).applyAxisAngle(new Vector3(0, 1, 0), BUNNY_YAW);
  return { mesh, sdf: decodeSdfBinary(sdfBytes!), aim };
}

export async function buildHoney(ctx: BuildContext, values: Values): Promise<Experiment> {
  // A fixed ~34 L of honey, split into the requested number of particles.
  const count = ctx.particles;
  const gameMode = new URLSearchParams(location.search).has('game');
  const spacing = Math.cbrt((gameMode ? 0.009 : 0.0343) / count);
  const radius = spacing / 2;
  // Every particle waits pinned in a sparse grid far below the floor until the
  // nozzle releases it.
  const particles = new ParticleSystem(ctx.renderer, count, radius);
  particles.uploadParticles(
    Array.from({ length: count }, (_, k) => ({
      position: [(k % 150) * 0.25 - 18.75, -30, Math.floor(k / 150) * 0.25 - 12.5] as const,
    })),
  );
  const fluid = new FluidSystem(particles, {
    viscosity: 0.03,
    surfaceTension: values['tension']!,
  });
  particles.setInvMass(fluid.range, 0);
  const viscosity = new ViscositySolver(fluid, {
    viscosity: values['viscosity']!,
    // Finer particles need more sweeps to diffuse across the same distance.
    iterations: gameMode ? 3 : Math.round(16 * Math.cbrt(count / 10000)),
  });

  // Honey sticks to what it touches: high friction everywhere.
  const walls = tank(particles, gameMode ? 2.1 : 0.8, gameMode ? 2.1 : 0.55, { muS: 0.08, muK: 0.04 });
  const elephantData = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}elephant/elephant-simplified.glb`);
  const elephant = elephantData.scene;
  const originalBounds = new Box3().setFromObject(elephant);
  const size = originalBounds.getSize(new Vector3());
  const center = originalBounds.getCenter(new Vector3());
  const elephantScale = 1.25 / Math.max(size.x, size.y, size.z);
  elephant.scale.setScalar(elephantScale);
  elephant.position.set(-center.x * elephantScale, -originalBounds.min.y * elephantScale, -center.z * elephantScale);
  let tool: 'wash' | 'mud' = 'wash';
  const skinMeshes: SkinnedMesh[] = [];
  elephant.updateMatrixWorld(true);
  elephant.traverse((object) => {
    if (!(object instanceof SkinnedMesh) || !(object.material instanceof MeshStandardMaterial) || object.material.name !== 'African_Elephant_Male_skin') return;
    object.geometry = object.geometry.clone();
    const sourceMaterial = object.material;
    const material = new MeshStandardNodeMaterial();
    material.name = sourceMaterial.name;
    material.normalMap = sourceMaterial.normalMap;
    material.normalScale.copy(sourceMaterial.normalScale);
    material.roughness = 0.8;
    const dirt = float(attribute('mudAmount', 'float') as Any);
    const wetness = float(attribute('wetAmount', 'float') as Any);
    const base = sourceMaterial.map ? texture(sourceMaterial.map, uv()).rgb : vec3(0.45);

    // Noise is sampled in bind-pose space, so the mud stays put while ears and trunk animate.
    const patches: Any = mx_fractal_noise_float(positionGeometry.mul(2.6) as Any, 3, 2, 0.5);
    const lumps: Any = mx_fractal_noise_float(positionGeometry.mul(9) as Any, 3, 2.1, 0.5);
    const grain: Any = mx_fractal_noise_float(positionGeometry.mul(48) as Any, 2, 2.3, 0.5);
    const threshold: Any = float(0.32).add(patches.mul(0.06)).add(lumps.mul(0.03));
    // The edge width follows the screen-space rate of change, so the rim stays smooth at any zoom.
    const edge: Any = float(0.016).max((fwidth(dirt) as Any).mul(0.8));
    const coverage: Any = smoothstep(threshold.sub(edge), threshold.add(edge), dirt);

    // Mud is a layer with volume: thin at the rim, thicker inside, slightly lumpy on top.
    const bevel: Any = smoothstep(threshold, threshold.add(0.12), dirt);
    const lumpy: Any = float(0.85).add(lumps.mul(0.15));
    const layer: Any = coverage.mul(float(0.25).add(bevel.mul(0.75))).mul(lumpy);
    const height: Any = layer.mul(MUD_THICKNESS); // metres

    // Turn the layer height into a normal (Mikkelsen's surface-gradient bump, in metres), so
    // the rim of a washed patch catches the light as a real lip.
    const bumpNormal: Any = Fn(([h, n]: Any) => {
      const dhx = dFdx(h), dhy = dFdy(h);
      const sx = dFdx(positionView), sy = dFdy(positionView);
      const r1 = sy.cross(n), r2 = n.cross(sx);
      const det = sx.dot(r1);
      const grad = det.sign().mul(dhx.mul(r1).add(dhy.mul(r2))).mul(1.0);
      return det.abs().mul(n).sub(grad).normalize();
    });
    // Mud hides the fine skin wrinkles, so relax toward the smooth surface normal first.
    const skinNormal: Any = (mix(materialNormal as Any, normalView as Any, coverage.mul(0.65)) as Any).normalize();
    material.normalNode = bumpNormal(height, skinNormal);

    // Mud is darker and glossier where it is thick, lighter and drier toward the rim.
    const mudTone: Any = clamp(lumps.mul(0.45).add(grain.mul(0.12)).add(0.42), 0, 1);
    const mud: Any = mix(vec3(0.07, 0.038, 0.017), vec3(0.23, 0.14, 0.07), mudTone).mul(float(1.14).sub(layer.mul(0.32)));
    // Contact shade on the bare skin just outside the rim, where the layer blocks ambient light.
    const rimShade: Any = smoothstep(threshold.sub(0.16), threshold.sub(0.01), dirt).mul(float(1).sub(coverage));
    const skin: Any = base.mul(float(1).sub(wetness.mul(0.12))).mul(float(1).sub(rimShade.mul(0.32)));
    material.colorNode = vec4(mix(skin, mud, coverage) as Any, 1);
    const skinRough: Any = mix(float(0.78), float(0.28), wetness);
    material.roughnessNode = mix(skinRough, float(0.46).add(grain.mul(0.08)), coverage);

    // A small push along the normal gives the layer a real silhouette where you wash its edge.
    const worldScale = object.getWorldScale(new Vector3()).x || 1;
    const pushed: Any = smoothstep(0.3, 0.52, dirt).mul(float(0.85).add(lumps.mul(0.15)));
    material.positionNode = (positionLocal as Any).add((normalLocal as Any).normalize().mul(pushed.mul(MUD_THICKNESS / worldScale)));
    object.material = material as unknown as MeshStandardMaterial;
    const count = object.geometry.attributes.position!.count;
    object.geometry.setAttribute('mudAmount', new BufferAttribute(new Float32Array(count), 1));
    object.geometry.setAttribute('wetAmount', new BufferAttribute(new Float32Array(count), 1));
    skinMeshes.push(object);
  });
  let cleanVertices = 0;
  const totalVertices = skinMeshes.reduce((sum, mesh) => sum + mesh.geometry.getAttribute('mudAmount').count, 0);
  const reportCleanliness = () => window.dispatchEvent(new CustomEvent('elephant-cleanliness', { detail: totalVertices ? cleanVertices / totalVertices * 100 : 0 }));
  function resetSkin() {
    cleanVertices = tool === 'mud' ? totalVertices : 0;
    for (const mesh of skinMeshes) {
      const dirt = mesh.geometry.getAttribute('mudAmount');
      const wetness = mesh.geometry.getAttribute('wetAmount');
      const pos = mesh.geometry.getAttribute('position');
      for (let i = 0; i < dirt.count; i++) {
        const n = Math.sin(pos.getX(i) * 2.3 + Math.sin(pos.getZ(i) * 1.5)) * Math.cos(pos.getY(i) * 1.8 + pos.getZ(i));
        dirt.setX(i, tool === 'mud' ? 0 : 0.75 + (n + 1) * 0.20);
        wetness.setX(i, 0);
      }
      dirt.needsUpdate = true;
      wetness.needsUpdate = true;
    }
  }
  resetSkin();
  // During a stroke the elephant is still. Bake its pose once so pointer hits and
  // brush strokes do not repeatedly skin every triangle on the main thread.
  const hitProxies = skinMeshes.map((mesh) => {
    const geometry = mesh.geometry.clone();
    const proxy = new Mesh(geometry, mesh.material);
    proxy.matrixAutoUpdate = false;
    proxy.userData.skin = mesh;
    return proxy;
  });
  const brushPosition = new Vector3();
  function bakeHitProxies() {
    for (const proxy of hitProxies) {
      const mesh = proxy.userData.skin as SkinnedMesh;
      mesh.updateWorldMatrix(true, false);
      mesh.skeleton.update();
      const source = mesh.geometry.getAttribute('position');
      const positions = proxy.geometry.getAttribute('position');
      for (let i = 0; i < source.count; i++) {
        brushPosition.fromBufferAttribute(source, i);
        mesh.applyBoneTransform(i, brushPosition);
        positions.setXYZ(i, brushPosition.x, brushPosition.y, brushPosition.z);
      }
      positions.needsUpdate = true;
      proxy.geometry.computeBoundingBox();
      proxy.geometry.computeBoundingSphere();
      proxy.matrixWorld.copy(mesh.matrixWorld);
    }
  }
  function paintSkin(mesh: SkinnedMesh, hit: Vector3, dt: number) {
    const positions = hitProxies.find(proxy => proxy.userData.skin === mesh)?.geometry.getAttribute('position') ?? mesh.geometry.getAttribute('position');
    const dirt = mesh.geometry.getAttribute('mudAmount');
    const wetness = mesh.geometry.getAttribute('wetAmount');
    mesh.updateWorldMatrix(true, false);
    let hitDirty = false;
    for (let i = 0; i < positions.count; i++) {
      brushPosition.fromBufferAttribute(positions, i);
      brushPosition.applyMatrix4(mesh.matrixWorld);
      const dy = brushPosition.y - hit.y;
      const horizontal = Math.hypot(brushPosition.x - hit.x, brushPosition.z - hit.z);
      // The jet cleans at its impact point; runoff extends downwards, never upwards.
      if (dy > 0.025 || dy < -0.16 || horizontal >= 0.10) continue;
      const vertical = dy >= 0 ? 1 - dy / 0.025 : 1 + dy / 0.16;
      const falloff = Math.max(0, (1 - horizontal / 0.10) * vertical);
      const current = dirt.getX(i);
      if (current > 0.4 && falloff > 0.35) hitDirty = true;
      const next = tool === 'wash' ? Math.max(0, current - dt * 3 * falloff) : Math.min(1.1, current + dt * 3 * falloff);
      if (current >= 0.32 && next < 0.32) cleanVertices++;
      else if (current < 0.32 && next >= 0.32) cleanVertices--;
      dirt.setX(i, next);
      if (tool === 'wash') wetness.setX(i, Math.max(wetness.getX(i), falloff));
    }
    dirt.needsUpdate = true;
    wetness.needsUpdate = true;
    reportCleanliness();
    if (tool === 'wash' && hitDirty) window.dispatchEvent(new Event('elephant-mud-hit'));
  }
  const setTool = (event: Event) => { tool = (event as CustomEvent<'wash' | 'mud'>).detail; };
  const reset = () => { resetSkin(); reportCleanliness(); };
  window.addEventListener('elephant-tool', setTool);
  window.addEventListener('elephant-reset', reset);
  const jaw = elephant.getObjectByName('DEF-jaw_41');
  const jawRest = jaw?.quaternion.clone().multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -0.45));
  const mixer = new AnimationMixer(elephant);
  const idle = elephantData.animations.find((clip) => /idle/i.test(clip.name));
  if (idle) {
    if (gameMode) idle.tracks = idle.tracks.filter(track => /head|trunk|ear/i.test(track.name));
    mixer.clipAction(idle).play();
  }
  const bunnyCollider = new PrimitiveSet(particles);
  bunnyCollider.addSphere(new Vector3(0, 0.4, -0.14), 0.32, { muS: 0.05, muK: 0.04 });
  bunnyCollider.addSphere(new Vector3(0, 0.43, 0.27), 0.23, { muS: 0.05, muK: 0.04 });
  bunnyCollider.addCapsule(new Vector3(-0.15, 0.08, -0.38), new Vector3(-0.15, 0.3, -0.38), 0.1);
  bunnyCollider.addCapsule(new Vector3(0.15, 0.08, -0.38), new Vector3(0.15, 0.3, -0.38), 0.1);
  bunnyCollider.addCapsule(new Vector3(-0.15, 0.08, 0.17), new Vector3(-0.15, 0.3, 0.17), 0.1);
  bunnyCollider.addCapsule(new Vector3(0.15, 0.08, 0.17), new Vector3(0.15, 0.3, 0.17), 0.1);
  // Each ear is deformable, so a few small colliders follow its rig rather
  // than using a single fixed shape beside the head.
  elephant.updateMatrixWorld(true);
  for (const side of ['L', 'R']) {
    for (const [section, suffix] of [['top_01', side === 'L' ? '20' : '30'], ['top_02', side === 'L' ? '19' : '29'], ['mid_01', side === 'L' ? '23' : '33'], ['mid_02', side === 'L' ? '22' : '32'], ['low_01', side === 'L' ? '26' : '36'], ['low_02', side === 'L' ? '25' : '35']]) {
      const bone = elephant.getObjectByName(`DEF-ear_${section}.${side}_${suffix}`);
      if (!bone) continue;
      const slot = bunnyCollider.addSphere(new Vector3(), 0.075, { muS: 0.05, muK: 0.04 });
      bunnyCollider.attach(slot, bone);
    }
  }
  const bunny = { mesh: elephant, aim: new Vector3(0, 0.3, 0) };
  // The game has no floor mesh. Give the elephant a soft pool of light to stand in and a shadow
  // baked from its real silhouette (cheaper than another shadow-map pass, and it matches the pose).
  const ground: Mesh[] = [];
  const groundTextures: CanvasTexture[] = [];
  const groundGeometry = new PlaneGeometry(1, 1);
  if (gameMode) {
    elephant.updateMatrixWorld(true);
    bakeHitProxies();
    const world: number[] = [];
    let floorY = Infinity;
    for (const proxy of hitProxies) {
      const positions = proxy.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        brushPosition.fromBufferAttribute(positions, i).applyMatrix4(proxy.matrixWorld);
        world.push(brushPosition.x, brushPosition.y, brushPosition.z);
        floorY = Math.min(floorY, brushPosition.y);
      }
    }
    const poolCanvas = document.createElement('canvas');
    poolCanvas.width = poolCanvas.height = 256;
    const poolContext = poolCanvas.getContext('2d')!;
    const pool = poolContext.createRadialGradient(128, 128, 0, 128, 128, 128);
    pool.addColorStop(0, 'rgba(255,255,255,.95)');
    pool.addColorStop(0.5, 'rgba(255,255,255,.5)');
    pool.addColorStop(1, 'rgba(255,255,255,0)');
    poolContext.fillStyle = pool;
    poolContext.fillRect(0, 0, 256, 256);
    // Same direction as the key light in world.ts.
    const keyDirection = new Vector3(1.5, 4, 2).normalize();
    groundTextures.push(new CanvasTexture(poolCanvas), new CanvasTexture(bakeGroundShadow(world, floorY, keyDirection)));
    const poolMesh = new Mesh(groundGeometry, new MeshBasicMaterial({ map: groundTextures[0]!, color: 0x454a4d, transparent: true, depthWrite: false }));
    poolMesh.scale.set(4.6, 4.6, 1);
    const shadowMesh = new Mesh(groundGeometry, new MeshBasicMaterial({ map: groundTextures[1]!, color: 0x000000, transparent: true, depthWrite: false }));
    shadowMesh.scale.set(GROUND_SIZE, GROUND_SIZE, 1);
    [poolMesh, shadowMesh].forEach((mesh, i) => {
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = floorY - 0.003 + i * 0.0015;
      mesh.renderOrder = i + 1;
      ground.push(mesh);
    });
  }

  // "Add mud": clumps of mud fall from above, land on the real surface, splat and stain the skin
  // around the impact (running a little way down), and whatever is still bare then fills in from
  // the top down as the mud slides over it.
  const MUD_CLUMPS = 220, MUD_FLECKS = 420, MUD_CELL = 0.016, MUD_GRAVITY = 7;
  const mudBits = new InstancedMesh(new SphereGeometry(1, 10, 8), new MeshStandardMaterial({ color: 0x4a2c16, roughness: 0.4 }), MUD_CLUMPS + MUD_FLECKS);
  mudBits.frustumCulled = false;
  mudBits.visible = false;
  const mudDummy = new Object3D();
  const mudColor = new Color();
  // Per-instance brightness around the material colour, so the clumps are not all identical.
  for (let i = 0; i < MUD_CLUMPS + MUD_FLECKS; i++) mudBits.setColorAt(i, mudColor.setScalar(0.7 + Math.random() * 0.55));
  type Clump = { x: number; y: number; z: number; vy: number; size: number; delay: number; landY: number; run: number; state: 0 | 1 | 2 | 3; t: number };
  type Fleck = { x: number; y: number; z: number; vx: number; vy: number; vz: number; size: number; life: number; age: number };
  type Landing = { x: number; y: number; z: number; r: number; run: number };
  const mud = {
    active: false,
    time: 0,
    clumps: [] as Clump[],
    flecks: Array.from({ length: MUD_FLECKS }, (): Fleck => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0, life: 0, age: 1 })),
    fleckNext: 0,
    landings: [] as Landing[],
    points: [] as { mesh: SkinnedMesh; xyz: Float32Array; fillAt: Float32Array }[],
    grid: new Float32Array(0),
    cols: 0,
    rows: 0,
    minX: 0,
    minZ: 0,
    floorY: 0,
  };
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  // Highest skin point in each ground cell, so a clump lands on the elephant rather than the floor.
  const surfaceAt = (x: number, z: number) => {
    const cx = Math.floor((x - mud.minX) / MUD_CELL), cz = Math.floor((z - mud.minZ) / MUD_CELL);
    return cx < 0 || cz < 0 || cx >= mud.cols || cz >= mud.rows ? mud.floorY : mud.grid[cz * mud.cols + cx]!;
  };
  const mudRain = () => {
    if (mud.active) return;
    if (pouring) stopPouring();
    bakeHitProxies();
    const bounds = new Box3();
    mud.points = hitProxies.map((proxy) => {
      const positions = proxy.geometry.getAttribute('position');
      const xyz = new Float32Array(positions.count * 3);
      for (let i = 0; i < positions.count; i++) {
        brushPosition.fromBufferAttribute(positions, i).applyMatrix4(proxy.matrixWorld);
        xyz.set([brushPosition.x, brushPosition.y, brushPosition.z], i * 3);
        bounds.expandByPoint(brushPosition);
      }
      return { mesh: proxy.userData.skin as SkinnedMesh, xyz, fillAt: new Float32Array(positions.count) };
    });
    const floorY = bounds.min.y, top = bounds.max.y, span = Math.max(top - floorY, 1e-3);
    mud.floorY = floorY;
    mud.minX = bounds.min.x - 0.06;
    mud.minZ = bounds.min.z - 0.06;
    mud.cols = Math.ceil((bounds.max.x + 0.06 - mud.minX) / MUD_CELL) + 1;
    mud.rows = Math.ceil((bounds.max.z + 0.06 - mud.minZ) / MUD_CELL) + 1;
    const raw = new Float32Array(mud.cols * mud.rows).fill(floorY);
    for (const { xyz } of mud.points) {
      for (let i = 0; i < xyz.length; i += 3) {
        const cell = Math.floor((xyz[i + 2]! - mud.minZ) / MUD_CELL) * mud.cols + Math.floor((xyz[i]! - mud.minX) / MUD_CELL);
        if (xyz[i + 1]! > raw[cell]!) raw[cell] = xyz[i + 1]!;
      }
    }
    // One cell of dilation so clumps that clip an edge still land on it.
    mud.grid = new Float32Array(raw.length);
    for (let z = 0; z < mud.rows; z++) for (let x = 0; x < mud.cols; x++) {
      let best = floorY;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, nz = z + dz;
        if (nx >= 0 && nz >= 0 && nx < mud.cols && nz < mud.rows) best = Math.max(best, raw[nz * mud.cols + nx]!);
      }
      mud.grid[z * mud.cols + x] = best;
    }
    // Bare skin fills in later, top first, with some scatter so there is no visible front.
    for (const { xyz, fillAt } of mud.points)
      for (let i = 0; i < fillAt.length; i++)
        fillAt[i] = 1 + (1 - (xyz[i * 3 + 1]! - floorY) / span) * 0.5 + Math.random() * 0.45;
    mud.clumps = Array.from({ length: MUD_CLUMPS }, (_, k): Clump => {
      let x = 0, z = 0;
      for (let attempt = 0; attempt < 14; attempt++) {
        x = bounds.min.x + Math.random() * (bounds.max.x - bounds.min.x);
        z = bounds.min.z + Math.random() * (bounds.max.z - bounds.min.z);
        // A few clumps are allowed to miss and splash on the floor.
        if (surfaceAt(x, z) > floorY + 0.03 || (attempt === 0 && Math.random() < 0.1)) break;
      }
      const size = k < 10 ? 0.028 + Math.random() * 0.012 : 0.008 + Math.random() ** 2 * 0.02;
      return { x, z, y: top + 0.5 + Math.random() * 0.55, vy: -0.4 - Math.random() * 0.5, size, delay: Math.random() ** 0.9 * 1.05, landY: surfaceAt(x, z), run: 0.1 + Math.random() * 0.22, state: 0, t: 0 };
    });
    for (const fleck of mud.flecks) fleck.age = fleck.life = 1;
    mud.landings.length = 0;
    mud.time = 0;
    mud.active = true;
    mudBits.visible = true;
  };
  function landClump(c: Clump) {
    c.state = 2;
    c.t = 0;
    c.y = c.landY;
    mud.landings.push({ x: c.x, y: c.landY, z: c.z, r: 0.04 + c.size * 1.6, run: c.run });
    for (let n = 3 + Math.round(c.size * 140); n > 0; n--) {
      const fleck = mud.flecks[mud.fleckNext]!;
      mud.fleckNext = (mud.fleckNext + 1) % MUD_FLECKS;
      const angle = Math.random() * Math.PI * 2, speed = 0.25 + Math.random() * 0.55;
      Object.assign(fleck, { x: c.x, y: c.landY + 0.004, z: c.z, vx: Math.cos(angle) * speed, vy: 0.5 + Math.random() * 1.1, vz: Math.sin(angle) * speed, size: 0.004 + Math.random() * 0.007, life: 0.3 + Math.random() * 0.35, age: 0 });
    }
  }
  // Stain the skin around each impact, and a short strip below it where the mud runs down.
  function paintLandings() {
    if (!mud.landings.length) return;
    const batch = mud.landings.splice(0, 30);
    for (const { mesh, xyz } of mud.points) {
      const dirt = mesh.geometry.getAttribute('mudAmount'), wetness = mesh.geometry.getAttribute('wetAmount');
      let changed = false;
      for (let i = 0; i < dirt.count; i++) {
        const px = xyz[i * 3]!, py = xyz[i * 3 + 1]!, pz = xyz[i * 3 + 2]!;
        let value = 0;
        for (const hit of batch) {
          const reach = hit.r * 1.15;
          const dx = px - hit.x;
          if (dx > reach || dx < -reach) continue;
          const dz = pz - hit.z;
          if (dz > reach || dz < -reach) continue;
          if (py - hit.y > hit.r * 0.35) continue;
          const below = hit.y - py;
          if (below > hit.run) continue;
          const radial = 1 - smooth(hit.r * 0.55, reach, Math.hypot(dx, dz));
          value = Math.max(value, 1.15 * radial * (1 - smooth(hit.run * 0.6, hit.run, below)));
        }
        value = Math.min(value, 1.05);
        const old = dirt.getX(i);
        if (value > old) {
          if (old < 0.32 && value >= 0.32) cleanVertices--;
          dirt.setX(i, value);
          wetness.setX(i, 0);
          changed = true;
        }
      }
      if (changed) { dirt.needsUpdate = true; wetness.needsUpdate = true; }
    }
    reportCleanliness();
  }
  function fillBare(now: number) {
    for (const { mesh, fillAt } of mud.points) {
      const dirt = mesh.geometry.getAttribute('mudAmount'), wetness = mesh.geometry.getAttribute('wetAmount');
      let changed = false;
      for (let i = 0; i < dirt.count; i++) {
        if (now < fillAt[i]! || dirt.getX(i) >= 0.72) continue;
        if (dirt.getX(i) < 0.32) cleanVertices--;
        dirt.setX(i, 0.76 + ((i * 2654435761) % 1000) / 1000 * 0.26);
        wetness.setX(i, 0);
        changed = true;
      }
      if (changed) { dirt.needsUpdate = true; wetness.needsUpdate = true; }
    }
  }
  function updateMud(dt: number) {
    if (!mud.active) return;
    mud.time += dt;
    let live = false;
    mud.clumps.forEach((c, k) => {
      if (c.state === 0 && mud.time >= c.delay) c.state = 1;
      if (c.state === 1) {
        c.vy -= MUD_GRAVITY * dt;
        c.y += c.vy * dt;
        if (c.y - c.size * 0.6 <= c.landY) landClump(c);
      } else if (c.state === 2) {
        c.t += dt;
        if (c.t >= 0.26) c.state = 3;
      }
      if (c.state < 3) live = true;
      if (c.state === 1) {
        mudDummy.position.set(c.x, c.y, c.z);
        mudDummy.scale.set(c.size * 0.85, c.size * 1.3, c.size * 0.85);
      } else if (c.state === 2) {
        // Squash and spread over the surface while the stain takes over.
        // Squash against the skin and sink into it while the stain takes over.
        const k2 = c.t / 0.26, fade = 1 - k2 * k2;
        const flat = c.size * (0.85 - 0.45 * k2) * fade, wide = c.size * (1.1 + 0.7 * k2) * fade;
        mudDummy.position.set(c.x, c.landY + flat * 0.4 - c.size * 0.3 * k2, c.z);
        mudDummy.scale.set(wide, flat, wide);
      } else mudDummy.scale.setScalar(0);
      mudDummy.updateMatrix();
      mudBits.setMatrixAt(k, mudDummy.matrix);
    });
    mud.flecks.forEach((f, j) => {
      f.age += dt;
      if (f.age < f.life) {
        live = true;
        f.vy -= MUD_GRAVITY * dt;
        f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
        if (f.age > 0.05 && f.y < surfaceAt(f.x, f.z)) f.age = f.life;
      }
      mudDummy.position.set(f.x, f.y, f.z);
      mudDummy.scale.setScalar(f.age < f.life ? f.size * (1 - 0.6 * f.age / f.life) : 0);
      mudDummy.updateMatrix();
      mudBits.setMatrixAt(MUD_CLUMPS + j, mudDummy.matrix);
    });
    mudBits.instanceMatrix.needsUpdate = true;
    paintLandings();
    if (mud.time > 1) fillBare(mud.time);
    if (!live && mud.time > 1.9) {
      fillBare(Infinity);
      reportCleanliness();
      mud.active = false;
      mudBits.visible = false;
      window.dispatchEvent(new Event('elephant-mud-done'));
    }
  }
  window.addEventListener('elephant-mud-rain', mudRain);
  const substeps = gameMode ? 2 : scaledSubsteps(3, ctx.particles),
    iterations = gameMode ? 1 : 2;
  const loop = new SimLoop(particles, {
    substeps,
    iterations,
    gravity: new Vector3(0, -values['gravity']!, 0),
    colliders: [walls, bunnyCollider],
    materials: [fluid, viscosity],
  });

  const nozzle = new Mesh(
    new CylinderGeometry(0.03, 0.03, 0.14, 48, 1, true),
    material(0xb2a896, 0.23, 0.8),
  );
  const lip = new Mesh(new TorusGeometry(0.03, 0.006, 12, 64), nozzle.material);
  lip.rotation.x = Math.PI / 2;
  lip.position.y = -0.07;
  nozzle.add(lip);
  nozzle.visible = false;
  // The jet is a glossy tube that reflects the room environment, with a thin bright core inside it.
  // Streaks scroll along it; its radius ripples and widens toward the impact.
  const streamCanvas = document.createElement('canvas');
  streamCanvas.width = 64; streamCanvas.height = 256;
  const streamContext = streamCanvas.getContext('2d')!;
  streamContext.fillStyle = 'rgba(255,255,255,.62)';
  streamContext.fillRect(0, 0, 64, 256);
  for (let i = 0; i < 150; i++) {
    const x = Math.random() * 64, y = Math.random() * 256, length = 3 + Math.random() * 12;
    streamContext.fillStyle = i % 3 ? 'rgba(255,255,255,.4)' : 'rgba(110,180,198,.22)';
    streamContext.beginPath();
    streamContext.ellipse(x, y, 0.5 + Math.random() * 1.6, length, 0, 0, Math.PI * 2);
    streamContext.fill();
  }
  // Thin the water in places so the jet reads as moving, broken-up water rather than a solid rod.
  streamContext.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 40; i++) {
    streamContext.fillStyle = 'rgba(0,0,0,.35)';
    streamContext.beginPath();
    streamContext.ellipse(Math.random() * 64, Math.random() * 256, 1 + Math.random() * 3, 6 + Math.random() * 26, 0, 0, Math.PI * 2);
    streamContext.fill();
  }
  const streamTexture = new CanvasTexture(streamCanvas);
  streamTexture.wrapS = streamTexture.wrapT = RepeatWrapping;
  streamTexture.repeat.set(1, 7);
  const streamMesh = new Mesh(
    new CylinderGeometry(0.0085, 0.0036, 1, 24, 24, true),
    new MeshStandardMaterial({ map: streamTexture, color: 0xcfeaf0, emissive: 0x2c5a66, emissiveIntensity: 0.45, roughness: 0.16, metalness: 0, transparent: true, opacity: 0.92, depthWrite: false }),
  );
  streamMesh.visible = false;
  const streamCore = new Mesh(
    new CylinderGeometry(0.0032, 0.0015, 1, 8, 24, true),
    new MeshBasicMaterial({ color: 0xf4fcff, transparent: true, opacity: 0.62, blending: AdditiveBlending, depthWrite: false }),
  );
  streamCore.frustumCulled = false;
  // Draw the water after the transparent ground planes, or the baked shadow lands on top of it.
  streamMesh.renderOrder = streamCore.renderOrder = 10;
  streamMesh.frustumCulled = false;
  streamMesh.add(streamCore);
  const streamParts = [streamMesh, streamCore].map((mesh) => {
    const position = mesh.geometry.getAttribute('position');
    return { position, rest: new Float32Array(position.array) };
  });
  const streamStart = new Vector3(), streamEnd = new Vector3();
  const jetDirectionAt = new Vector3(), jetOffset = new Vector3();
  const streamRight = new Vector3(), streamUp = new Vector3();
  const jetHistory: { time: number; origin: Vector3; direction: Vector3; distance: number; hit: {mesh: SkinnedMesh; point: Vector3} | undefined }[] = [];
  const jetSpeed = 6;

  const visual = liquidVisual(ctx, fluid, {
    bounds: gameMode ? new Box3(new Vector3(-1.8, 0.015, -1.8), new Vector3(1.8, 1.5, 1.8)) : new Box3(new Vector3(-0.83, -0.02, -0.58), new Vector3(0.83, 1.15, 0.58)),
    ...(gameMode ? { voxelBudget: 900000 } : {}),
    colliders: [walls, bunnyCollider],
    motionStretch: 0.025,
    ...(gameMode ? { dotColor: 0xa4d7df } : {}),
    appearance: {
      color: gameMode ? 0x6bb6cb : 0xd1efff,
      attenuationDistance: gameMode ? 0.08 : 1.2,
      scattering: gameMode ? 0.30 : 0.03,
      ior: 1.33,
      roughness: 0.12,
    },
  });



  // Release whole layers of a square lattice clipped to the nozzle disc, one
  // particle spacing apart, so new particles never overlap the stream.
  const disc: number[] = [];
  const reach = Math.floor(0.02 / spacing);
  for (let i = -reach; i <= reach; i++)
    for (let j = -reach; j <= reach; j++)
      if ((i * i + j * j) * spacing * spacing <= 0.02 ** 2)
        disc.push(i * spacing, 0, j * spacing, 0);
  const discOffsets = instancedArray(new Float32Array(disc), 'vec4');
  const perLayer = disc.length / 4;
  const source = uniform(new Vector3());
  const sweep = uniform(new Vector3());
  const jetDirection = uniform(new Vector3(0, -1, 0));
  const jetRight = uniform(new Vector3(1, 0, 0));
  const jetUp = uniform(new Vector3(0, 0, 1));
  const emitStart = uniform(0, 'float');
  const emitLayers = uniform(0, 'float');
  const newestDrop = uniform(0, 'float');
  const speed = uniform(0.5, 'float');
  const emit = Fn(() => {
    const i: Any = instanceIndex;
    const slot: Any = int(i).sub(emitStart.toInt()).toVar();
    const layers: Any = emitLayers.toInt();
    If(slot.greaterThanEqual(0).and(slot.lessThan(layers.mul(perLayer))), () => {
      const layer: Any = slot.div(perLayer);
      const offset: Any = discOffsets.element(slot.mod(perLayer)).xyz;
      const drop: Any = newestDrop.add(layers.sub(1).sub(layer).toFloat().mul(spacing));
      const position: Any = vec4(source.add(jetRight.mul(offset.x)).add(jetUp.mul(offset.z)).add(jetDirection.mul(drop)), 0);
      particles.positions.element(i).assign(position);
      particles.predictedPositions.element(i).assign(position);
      particles.velocities.element(i).assign(vec4(jetDirection.mul(speed).add(sweep), 0));
      particles.invMass.element(i).assign(1 / fluid.mass);
      // Waiting particles have no neighbors, so their density is stale.
      fluid.density.element(i).assign(fluid.restDensity);
    });
  })().compute(count);
  const drain = Fn(() => {
    const i: Any = instanceIndex;
    const position: Any = particles.positions.element(i);
    If(position.y.lessThan(0.025).and(position.y.greaterThan(-10)), () => {
      particles.positions.element(i).assign(vec4(0, -30, 0, 0));
      particles.predictedPositions.element(i).assign(vec4(0, -30, 0, 0));
      particles.velocities.element(i).assign(vec4(0));
      particles.invMass.element(i).assign(0);
    });
  })().compute(count);
  let released = 0,
    travelled = 0;
  let pouring = false;
  let paintElapsed = 0;
  let activePointer: number | undefined;
  const pointer = new Vector2();
  const raycaster = new Raycaster();
  const targetPlane = new Plane(new Vector3(0, 1, 0), -0.65);
  const target = new Vector3(0, 0.65, 0);
  let aimHit: { mesh: SkinnedMesh; point: Vector3 } | undefined;
  let paintHit: typeof aimHit;
  const onPointerMove = (event: PointerEvent) => {
    if (!pouring || event.pointerId !== activePointer) return;
    const rect = ctx.renderer.domElement.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    raycaster.setFromCamera(pointer, ctx.camera);
    const hit = gameMode ? raycaster.intersectObjects(hitProxies, false)[0] : undefined;
    aimHit = hit ? { mesh: hit.object.userData.skin as SkinnedMesh, point: hit.point.clone() } : undefined;
    if (hit) target.copy(hit.point);
    else if (gameMode) raycaster.ray.at(1.7, target);
    else {
      raycaster.ray.intersectPlane(targetPlane, target);
      target.x = Math.max(-0.65, Math.min(0.65, target.x));
      target.z = Math.max(-0.4, Math.min(0.4, target.z));
    }
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    if (gameMode) bakeHitProxies();
    pouring = true;
    activePointer = event.pointerId;
    nozzle.visible = !gameMode && tool === 'wash';
    streamMesh.visible = gameMode && tool === 'wash';
    onPointerMove(event);
    streamEnd.copy(aimHit?.point ?? target);
    jetHistory.length = 0;
    paintHit = undefined;
  };
  const onPointerUp = (event: PointerEvent) => {
    if (event.pointerId === activePointer) {
      pouring = false;
      nozzle.visible = false;
      streamMesh.visible = false;
      activePointer = undefined;
    }
  };
  const stopPouring = () => { pouring = false; nozzle.visible = false; streamMesh.visible = false; activePointer = undefined; };
  ctx.renderer.domElement.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  window.addEventListener('blur', stopPouring);

  return {
    particles,
    loop,
    objects: gameMode ? [...ground, bunny.mesh, streamMesh, mudBits] : [basin(1.6, 1.1), bunny.mesh, nozzle, visual.surface.mesh, visual.dots],
    particleCount: count,
    substeps,
    iterations,
    async update(dt, time) {

      if (!pouring) {
        if (!mud.active) mixer.update(gameMode ? dt * 0.6 : dt);
        if (jaw && jawRest) jaw.quaternion.copy(jawRest);
        elephant.updateMatrixWorld(true);
        updateMud(dt);
        return;
      }
      updateMud(dt);
      if (gameMode && tool === 'wash') {
        const cameraForward = new Vector3();
        ctx.camera.getWorldDirection(cameraForward);
        const cameraRight = new Vector3().setFromMatrixColumn(ctx.camera.matrixWorld, 0);
        const cameraUp = new Vector3().setFromMatrixColumn(ctx.camera.matrixWorld, 1);
        streamStart.copy(ctx.camera.position).addScaledVector(cameraForward, 0.48).addScaledVector(cameraRight, 0.19).addScaledVector(cameraUp, -0.18);
        const aim = aimHit?.point ?? target;
        const distance = streamStart.distanceTo(aim);
        jetHistory.push({ time, origin: streamStart.clone(), direction: aim.clone().sub(streamStart).normalize(), distance, hit: aimHit });
        while (jetHistory.length > 2 && jetHistory[1]!.time < time - .6) jetHistory.shift();
        const sampleAt = (age: number) => {
          const wanted = time - age;
          let i = jetHistory.length - 1;
          while (i > 0 && jetHistory[i]!.time > wanted) i--;
          return jetHistory[i]!;
        };
        const flightTime = Math.min(distance / jetSpeed, .5);
        const impactSample = sampleAt(flightTime);
        paintHit = impactSample.hit;
        streamMesh.position.set(0, 0, 0);
        streamMesh.quaternion.identity();
        streamMesh.scale.set(1, 1, 1);
        // The jet is aimed slightly high and falls onto the target, so it arcs a little.
        const arc = 9.8 * flightTime * flightTime / 8 * 4;
        for (const { position, rest } of streamParts) {
          for (let i = 0; i < position.count; i++) {
            const along = rest[i * 3 + 1]! + .5;
            const sample = sampleAt(flightTime * along);
            jetDirectionAt.copy(sample.direction);
            streamRight.crossVectors(jetDirectionAt, cameraUp).normalize();
            streamUp.crossVectors(streamRight, jetDirectionAt).normalize();
            const ripple = 1 + 0.1 * Math.sin(along * 52 - time * 44) + Math.max(0, along - 0.8) * 1.6;
            jetOffset.copy(sample.origin).addScaledVector(jetDirectionAt, sample.distance * along)
              .addScaledVector(streamRight, rest[i * 3]! * ripple)
              .addScaledVector(streamUp, rest[i * 3 + 2]! * ripple);
            jetOffset.y += arc * along * (1 - along);
            position.setXYZ(i, jetOffset.x, jetOffset.y, jetOffset.z);
          }
          position.needsUpdate = true;
        }
        streamTexture.offset.y = -time * 3.2;
        if (paintHit) {
          const screen = paintHit.point.clone().project(ctx.camera);
          const rect = ctx.renderer.domElement.getBoundingClientRect();
          window.dispatchEvent(new CustomEvent('elephant-impact', { detail: { x: rect.left + (screen.x + 1) * rect.width / 2, y: rect.top + (1 - screen.y) * rect.height / 2 } }));
        } else window.dispatchEvent(new CustomEvent('elephant-impact', { detail: null }));
      }
      paintElapsed += dt;
      if (paintHit && paintElapsed >= 0.05) {
        paintSkin(paintHit.mesh, paintHit.point, Math.min(paintElapsed, 0.08));
        paintElapsed = 0;
      } else if (!paintHit) paintElapsed = 0;
      if (gameMode || tool === 'mud') return;
      const x = target.x;
      const z = target.z;
      // Release 11 cm up inside the 14 cm nozzle so the start of the flow is hidden.
      if (gameMode) {
        const forward = new Vector3();
        ctx.camera.getWorldDirection(forward);
        const right = new Vector3().setFromMatrixColumn(ctx.camera.matrixWorld, 0);
        const up = new Vector3().setFromMatrixColumn(ctx.camera.matrixWorld, 1);
        source.value.copy(ctx.camera.position).addScaledVector(forward, 0.48).addScaledVector(right, 0.22).addScaledVector(up, -0.20);
        const distance = source.value.distanceTo(target);
        const flightTime = distance / 6;
        jetDirection.value.copy(target).sub(source.value);
        jetDirection.value.y += 0.5 * values['gravity']! * flightTime * flightTime;
        jetDirection.value.normalize();
        jetRight.value.crossVectors(jetDirection.value, up).normalize();
        jetUp.value.crossVectors(jetRight.value, jetDirection.value).normalize();
      } else {
        source.value.set(x, NOZZLE_HEIGHT + 0.11, z);
        jetDirection.value.set(0, -1, 0);
        jetRight.value.set(1, 0, 0);
        jetUp.value.set(0, 0, 1);
      }
      sweep.value.set(0, 0, 0);
      nozzle.position.set(x, NOZZLE_HEIGHT + 0.07, z);
      speed.value = gameMode ? 6 : POUR_SPEED;
      travelled += speed.value * dt;
      if (released + perLayer > count) released = 0;
      const layers = Math.min(
        Math.floor(travelled / spacing),
        Math.floor((count - released) / perLayer),
      );
      travelled -= Math.floor(travelled / spacing) * spacing;
      if (layers <= 0) return;
      emitStart.value = released;
      emitLayers.value = layers;
      newestDrop.value = travelled;
      released += layers * perLayer;
      await ctx.renderer.computeAsync(emit);
    },
    prepareRender: () => visual.update(),
    setReflections: (enabled) => (visual.surface.reflections = enabled),
    setParticleView: (enabled) => visual.setParticleView(enabled),
    setParameter(key, value) {
      values[key] = value;
      if (key === 'gravity') loop.gravity.y = -value;
      if (key === 'viscosity') viscosity.viscosity = value;
      if (key === 'tension') fluid.surfaceTension = value;
      if (key === 'friction') {
        // The proxy colliders retain their preset friction.
      }
    },
    dispose() {
      ctx.renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('blur', stopPouring);
      window.removeEventListener('elephant-tool', setTool);
      window.removeEventListener('elephant-reset', reset);
      window.removeEventListener('elephant-mud-rain', mudRain);
      for (const proxy of hitProxies) proxy.geometry.dispose();
      mudBits.geometry.dispose();
      (mudBits.material as MeshStandardMaterial).dispose();
      mudBits.dispose();
      groundGeometry.dispose();
      for (const texture of groundTextures) texture.dispose();
      for (const mesh of ground) (mesh.material as MeshBasicMaterial).dispose();
      streamMesh.geometry.dispose();
      streamMesh.material.dispose();
      streamCore.geometry.dispose();
      streamCore.material.dispose();
      streamTexture.dispose();
      visual.surface.dispose();
      bunnyCollider.dispose();
      particles.dispose();
      loop.dispose();
    },
  };
}
