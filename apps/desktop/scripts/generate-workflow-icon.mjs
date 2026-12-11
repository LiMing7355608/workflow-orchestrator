// Run from a workspace with its dependencies installed: node apps/desktop/scripts/generate-workflow-icon.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { workflowShellMarkSvg } from '../../../packages/web/src/lib/workflow-brand.ts';

const source = Buffer.from(workflowShellMarkSvg);
const sizes = [16, 24, 32, 48, 64, 128, 256];
const frames = await Promise.all(sizes.map(size => sharp(source, { density: 288 }).resize(size, size).png().toBuffer()));
const index = Buffer.alloc(6 + frames.length * 16);
index.writeUInt16LE(1, 2); // ICO, not CUR
index.writeUInt16LE(frames.length, 4);
let start = index.length;
for (let n = 0; n < frames.length; n++) {
  const offset = 6 + n * 16;
  index[offset] = index[offset + 1] = sizes[n] === 256 ? 0 : sizes[n];
  index.writeUInt16LE(1, offset + 4);
  index.writeUInt16LE(32, offset + 6);
  index.writeUInt32LE(frames[n].length, offset + 8);
  index.writeUInt32LE(start, offset + 12);
  start += frames[n].length;
}
const branding = new URL('../branding/', import.meta.url);
const publicFiles = new URL('../../../packages/web/public/', import.meta.url);
for (const path of [branding, publicFiles]) mkdirSync(fileURLToPath(path), { recursive: true });
writeFileSync(new URL('workflow-waveball-mono.ico', branding), Buffer.concat([index, ...frames]));
writeFileSync(new URL('workflow-icon.svg', publicFiles), workflowShellMarkSvg + '\n');
