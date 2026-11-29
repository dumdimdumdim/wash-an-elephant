import { cp, mkdir, rm, writeFile } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await cp('dist-demo', 'dist', { recursive: true });
await writeFile('dist/index.html', '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=./game.html?game=1"><title>Wash an elephant</title></head><body><a href="./game.html?game=1">Open the game</a></body></html>');
