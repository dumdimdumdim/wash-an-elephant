import type { InstancedMesh } from 'three';
import { FluidSurfaceRenderer, type FluidSystem, type FluidSurfaceRendererOptions } from '../../src/index.js';
import type { BuildContext } from '../types.js';
import { particleView } from './shared.js';

/** A fluid's rendered surface plus the particle view the demo can switch to. */
export interface LiquidVisual {
  readonly surface: FluidSurfaceRenderer;
  readonly dots: InstancedMesh;
  update(): Promise<void>;
  setParticleView(enabled: boolean): void;
}

export function liquidVisual(
  ctx: BuildContext,
  fluid: FluidSystem,
  options: Omit<FluidSurfaceRendererOptions, 'renderer' | 'scene' | 'camera'> & {
    readonly dotColor?: number;
  },
): LiquidVisual {
  const surface = new FluidSurfaceRenderer(fluid, {
    renderer: ctx.renderer,
    scene: ctx.scene,
    camera: ctx.camera,
    ...options,
  });
  const dots = particleView(fluid.particles, {
    range: fluid.range,
    color: options.dotColor ?? options.appearance?.color ?? 0x5fb9ff,
  });
  let particlesShown = false;
  return {
    surface,
    dots,
    // The surface is skipped while the particles are shown.
    update: () => (particlesShown ? Promise.resolve() : surface.update()),
    setParticleView(enabled) {
      particlesShown = enabled;
      dots.visible = enabled;
      surface.mesh.visible = !enabled;
    },
  };
}

