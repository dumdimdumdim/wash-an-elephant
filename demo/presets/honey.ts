import {
  AnimationMixer,
  Box3,
  BufferAttribute,
  CanvasTexture,
  Color,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  SkinnedMesh,
  Plane,
  PlaneGeometry,
  Quaternion,
  Raycaster,
  RepeatWrapping,
  Vector2,
  TorusGeometry,
  Vector3,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Fn, If, attribute, dot, float, instanceIndex, instancedArray, int, mix, positionLocal, sin, smoothstep, texture, uniform, uv, vec3, vec4 } from 'three/tsl';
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
    const cleanSkin = base;
    const detail = sin(positionLocal.x.mul(41).add(sin(positionLocal.z.mul(23)))).mul(sin(positionLocal.y.mul(31).add(positionLocal.z.mul(13))));
    const threshold = float(0.32).add(detail.mul(0.12));
    const coverage = smoothstep(threshold.sub(0.035), threshold.add(0.035), dirt);
    const muddyColor = mix(vec3(0.19, 0.105, 0.048), vec3(0.42, 0.27, 0.14), detail.mul(0.25).add(0.5));
    // A narrow shaded lip suggests a raised layer at the wash boundary.
    const edge = smoothstep(threshold.sub(0.11), threshold.sub(0.025), dirt)
      .mul(float(1).sub(smoothstep(threshold.add(0.025), threshold.add(0.11), dirt)));
    const raisedMud = mix(muddyColor, muddyColor.mul(0.45), edge.mul(0.7));
    material.colorNode = vec4(mix(cleanSkin.mul(float(1).sub(wetness.mul(0.12))), raisedMud, coverage), 1);
    material.roughnessNode = mix(float(0.78), float(0.28), wetness);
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
  // Soft, transparent shadow cards cost no extra shadow-map render pass.
  const shadowCanvas = document.createElement('canvas');
  shadowCanvas.width = shadowCanvas.height = 128;
  const shadowContext = shadowCanvas.getContext('2d')!;
  const gradient = shadowContext.createRadialGradient(64, 64, 0, 64, 64, 64);
  gradient.addColorStop(0, 'rgba(0,0,0,.72)');
  gradient.addColorStop(.42, 'rgba(0,0,0,.36)');
  gradient.addColorStop(1, 'rgba(0,0,0,0)');
  shadowContext.fillStyle = gradient;
  shadowContext.fillRect(0, 0, 128, 128);
  const shadowTexture = new CanvasTexture(shadowCanvas);
  const shadowGeometry = new PlaneGeometry(1, 1);
  const makeShadow = (x: number, z: number, width: number, depth: number, opacity: number) => {
    const shadow = new Mesh(shadowGeometry, new MeshBasicMaterial({ map: shadowTexture, transparent: true, opacity, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(x, .002, z);
    shadow.scale.set(width, depth, 1);
    shadow.renderOrder = 1;
    return shadow;
  };
  const shadows = [makeShadow(0, 0, .8, 1.3, .34),
    makeShadow(-.15, -.38, .22, .22, .65), makeShadow(.15, -.38, .22, .22, .65),
    makeShadow(-.15, .17, .22, .22, .65), makeShadow(.15, .17, .22, .22, .65)];
  elephant.updateMatrixWorld(true);
  const footBones = ['DEF-pad_fore.L_60', 'DEF-pad_fore.R_69', 'DEF-pad_hind.L_82', 'DEF-pad_hind.R_90']
    .map(name => elephant.getObjectByName(name));
  // Locate each sole from the actual deformed skin close to its corresponding foot bone.
  if (gameMode) {
    bakeHitProxies();
    const samples: Vector3[] = [];
    let ground = Infinity;
    for (const proxy of hitProxies) {
      const positions = proxy.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        brushPosition.fromBufferAttribute(positions, i).applyMatrix4(proxy.matrixWorld);
        ground = Math.min(ground, brushPosition.y);
        samples.push(brushPosition.clone());
      }
    }
    footBones.forEach((bone, i) => {
      if (!bone) return;
      const foot = bone.getWorldPosition(new Vector3());
      let x = 0, z = 0, count = 0;
      for (const point of samples) {
        if (point.y > ground + .08 || Math.hypot(point.x - foot.x, point.z - foot.z) > .14) continue;
        x += point.x; z += point.z; count++;
      }
      shadows[i + 1]!.position.set(count ? x / count : foot.x, ground + .002, count ? z / count : foot.z);
    });
    shadows[0]!.position.y = ground + .001;
  }

  // A lightweight three-dimensional sheet falls onto a sampled elephant surface.
  const sheetColumns = 24, sheetRows = 16;
  const sheetGeometry = new PlaneGeometry(1, 1, sheetColumns, sheetRows);
  sheetGeometry.rotateX(-Math.PI / 2);
  const sheetMaterial = new MeshStandardMaterial({ color: 0x65442c, roughness: 1, side: DoubleSide, transparent: true, depthWrite: false });
  const sheetMesh = new Mesh(sheetGeometry, sheetMaterial);
  sheetMesh.visible = false;
  sheetMesh.frustumCulled = false;
  const sheetPositions = sheetGeometry.getAttribute('position');
  const sheetSurface = new Float32Array(sheetPositions.count);
  let sheetAge = -1, sheetStartY = 0, sheetTop = 0, depositElapsed = 0;
  const mudRain = () => {
    if (pouring) stopPouring();
    bakeHitProxies();
    const points: Vector3[] = [];
    const bounds = new Box3();
    for (const proxy of hitProxies) {
      const positions = proxy.geometry.getAttribute('position');
      for (let i = 0; i < positions.count; i++) {
        brushPosition.fromBufferAttribute(positions, i).applyMatrix4(proxy.matrixWorld);
        points.push(brushPosition.clone());
        bounds.expandByPoint(brushPosition);
      }
    }
    const minX = bounds.min.x - .04, maxX = bounds.max.x + .04;
    const minZ = bounds.min.z - .04, maxZ = bounds.max.z + .04;
    sheetTop = bounds.max.y;
    sheetStartY = sheetTop + .62;
    sheetSurface.fill(.008);
    for (const point of points) {
      const cx = Math.round((point.x - minX) / (maxX - minX) * sheetColumns);
      const cz = Math.round((point.z - minZ) / (maxZ - minZ) * sheetRows);
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx, z = cz + dz;
        if (x < 0 || x > sheetColumns || z < 0 || z > sheetRows) continue;
        const index = z * (sheetColumns + 1) + x;
        sheetSurface[index] = Math.max(sheetSurface[index]!, point.y + .008);
      }
    }
    for (let z = 0; z <= sheetRows; z++) for (let x = 0; x <= sheetColumns; x++) {
      const i = z * (sheetColumns + 1) + x;
      sheetPositions.setXYZ(i, minX + (maxX - minX) * x / sheetColumns, sheetStartY, minZ + (maxZ - minZ) * z / sheetRows);
    }
    sheetPositions.needsUpdate = true;
    sheetMaterial.opacity = 1;
    sheetMesh.visible = true;
    sheetAge = 0;
    depositElapsed = 0;
  };
  function updateMudSheet(dt: number) {
    if (sheetAge < 0) return;
    sheetAge += dt;
    const fallingY = sheetStartY - 1.9 * sheetAge * sheetAge;
    for (let i = 0; i < sheetPositions.count; i++) {
      sheetPositions.setY(i, Math.max(sheetSurface[i]!, fallingY));
    }
    sheetPositions.needsUpdate = true;
    sheetGeometry.computeVertexNormals();
    depositElapsed += dt;
    if (sheetAge > .48 && depositElapsed > .09) {
      depositElapsed = 0;
      const level = sheetTop - Math.max(0, sheetAge - .48) * 1.35;
      for (const proxy of hitProxies) {
        const mesh = proxy.userData.skin as SkinnedMesh;
        const positions = proxy.geometry.getAttribute('position');
        const dirt = mesh.geometry.getAttribute('mudAmount');
        const wetness = mesh.geometry.getAttribute('wetAmount');
        for (let i = 0; i < positions.count; i++) {
          brushPosition.fromBufferAttribute(positions, i).applyMatrix4(proxy.matrixWorld);
          if (brushPosition.y < level) continue;
          if (dirt.getX(i) < .32) cleanVertices--;
          dirt.setX(i, .95);
          wetness.setX(i, 0);
        }
        dirt.needsUpdate = true; wetness.needsUpdate = true;
      }
      reportCleanliness();
    }
    if (sheetAge > 1.15) sheetMaterial.opacity = Math.max(0, 1 - (sheetAge - 1.15) / .55);
    if (sheetAge > 1.7) { sheetMesh.visible = false; sheetAge = -1; }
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
  const streamCanvas = document.createElement('canvas');
  streamCanvas.width = 64; streamCanvas.height = 256;
  const streamContext = streamCanvas.getContext('2d')!;
  streamContext.fillStyle = 'rgba(175, 210, 219, 0.24)';
  streamContext.fillRect(0, 0, 64, 256);
  for (let i = 0; i < 170; i++) {
    const x = Math.random() * 64, y = Math.random() * 256;
    streamContext.fillStyle = i % 2 ? 'rgba(255,255,255,.48)' : 'rgba(90,157,172,.16)';
    streamContext.beginPath();
    streamContext.ellipse(x, y, 0.5 + Math.random(), 2 + Math.random() * 12, 0, 0, Math.PI * 2);
    streamContext.fill();
  }
  const streamTexture = new CanvasTexture(streamCanvas);
  streamTexture.wrapS = streamTexture.wrapT = RepeatWrapping;
  const streamMesh = new Mesh(new CylinderGeometry(0.006, 0.009, 1, 10, 24, true), new MeshBasicMaterial({ map: streamTexture, color: 0xe2f1f3, transparent: true, opacity: 0.8, depthWrite: false }));
  streamMesh.visible = false;
  const streamStart = new Vector3(), streamEnd = new Vector3(), streamAxis = new Vector3();
  const jetDirectionAt = new Vector3(), jetOffset = new Vector3();
  const streamRight = new Vector3(), streamUp = new Vector3();
  const jetHistory: { time: number; origin: Vector3; direction: Vector3; distance: number; hit: {mesh: SkinnedMesh; point: Vector3} | undefined }[] = [];
  const jetSpeed = 6;
  const streamPosition = streamMesh.geometry.getAttribute('position');
  const streamRest = new Float32Array(streamPosition.array);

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
    objects: gameMode ? [...shadows, bunny.mesh, streamMesh, sheetMesh] : [basin(1.6, 1.1), bunny.mesh, nozzle, visual.surface.mesh, visual.dots],
    particleCount: count,
    substeps,
    iterations,
    async update(dt, time) {

      if (!pouring) {
        if (sheetAge < 0) mixer.update(gameMode ? dt * 0.6 : dt);
        if (jaw && jawRest) jaw.quaternion.copy(jawRest);
        elephant.updateMatrixWorld(true);
        updateMudSheet(dt);
        return;
      }
      updateMudSheet(dt);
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
        for (let i = 0; i < streamPosition.count; i++) {
          const along = streamRest[i * 3 + 1]! + .5;
          const sample = sampleAt(flightTime * along);
          jetDirectionAt.copy(sample.direction);
          streamRight.crossVectors(jetDirectionAt, cameraUp).normalize();
          streamUp.crossVectors(streamRight, jetDirectionAt).normalize();
          jetOffset.copy(sample.origin).addScaledVector(jetDirectionAt, sample.distance * along)
            .addScaledVector(streamRight, streamRest[i * 3]!)
            .addScaledVector(streamUp, streamRest[i * 3 + 2]!);
          streamPosition.setXYZ(i, jetOffset.x, jetOffset.y, jetOffset.z);
        }
        streamPosition.needsUpdate = true;
        streamTexture.offset.y = -time * 2;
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
      sheetGeometry.dispose();
      sheetMaterial.dispose();
      shadowTexture.dispose();
      shadowGeometry.dispose();
      for (const shadow of shadows) shadow.material.dispose();
      streamMesh.geometry.dispose();
      streamMesh.material.dispose();
      streamTexture.dispose();
      visual.surface.dispose();
      bunnyCollider.dispose();
      particles.dispose();
      loop.dispose();
    },
  };
}
