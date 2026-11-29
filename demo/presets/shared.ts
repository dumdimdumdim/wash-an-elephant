import { Vector3 } from 'three';
import { PrimitiveSet, type ParticleSystem } from '../../src/index.js';

/** A floor and four walls around the origin. */
export function tank(
  particles: ParticleSystem,
  halfX: number,
  halfZ: number,
  friction = { muS: 0.08, muK: 0.04 },
): PrimitiveSet {
  const walls = new PrimitiveSet(particles);
  walls.addPlane(new Vector3(0, 1, 0), new Vector3(), friction);
  walls.addPlane(new Vector3(1, 0, 0), new Vector3(-halfX, 0, 0), friction);
  walls.addPlane(new Vector3(-1, 0, 0), new Vector3(halfX, 0, 0), friction);
  walls.addPlane(new Vector3(0, 0, 1), new Vector3(0, 0, -halfZ), friction);
  walls.addPlane(new Vector3(0, 0, -1), new Vector3(0, 0, halfZ), friction);
  return walls;
}

