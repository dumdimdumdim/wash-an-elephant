# Wash an elephant

A small, relaxing elephant-washing prototype built with Three.js and WebGPU. Hold and drag to wash, right-drag to rotate, and use the wheel to zoom. The information button shows the current cleanliness; **Add mud** starts another wash.

## Run the game

Requires Node.js 22.12 or newer and a browser with WebGPU support.

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:5173/game.html?game=1` (use the port printed by Vite if it differs). Build with `npm run build:demo`; the game entry is `dist-demo/game.html?game=1` and needs an HTTP server.

The elephant is a simplified, modified version of [African Elephant Bull - Rigged & Animated](https://sketchfab.com/3d-models/african-elephant-bull-rigged-animated-436483857ce84c77bd0f6c76fb3d4d2d) by [Animal Animator](https://sketchfab.com/animalanimator), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Attribution and license details are included in `public/elephant/license.txt`.

The prototype builds on [threejs-particle-fluids](https://github.com/dgreenheck/threejs-particle-fluids), by Daniel Greenheck, distributed under the MIT license. The original library documentation follows.

