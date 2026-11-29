import type { Control, Preset, Values } from '../types.js';
import { buildHoney } from './honey.js';

const gravity = (value: number): Control => ({ key: 'gravity', label: 'Gravity', description: 'Downward acceleration.', min: 0, max: 15, step: 0.1, value });
const tension = (value: number): Control => ({ key: 'tension', label: 'Surface tension', description: 'Pulls the liquid together.', min: 0, max: 0.28, step: 0.01, value });
export const presets: readonly Preset[] = [
  {
    id: 'viscous-pour',
    number: '05',
    name: 'Elephant Water Test',
    category: 'VISCOSITY',
    group: 'Liquids',
    description:
      'Hold the left mouse button to pour. The elephant pauses while water is running. Drag with the right mouse button to orbit.',
    accent: '#eac08e',
    camera: [1.05, 0.85, 1.55],
    target: [0, 0.25, 0],
    duration: 40,
    controls: [
      gravity(9.8),
      {
        key: 'viscosity',
        label: 'Viscosity',
        description:
          'Implicit diffusion resists shear without becoming unstable at high viscosity.',
        min: 0.1,
        max: 30,
        step: 0.5,
        value: 0.1,
      },
      tension(0.015),
      {
        key: 'friction',
        label: 'Bunny friction',
        description: 'How strongly honey grips the bunny. Low values let it slide off.',
        min: 0,
        max: 2,
        step: 0.05,
        value: 0.1,
      },
    ],
    build: buildHoney,
  }
];
export function defaults(preset: Preset): Values {
  return Object.fromEntries(preset.controls.map((control) => [control.key, control.value]));
}
