import { rmSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const roots = ['packages', 'apps'];
for (const root of roots) {
  if (!existsSync(root)) continue;
  for (const entry of readdirSync(root)) {
    const dist = join(root, entry, 'dist');
    const tsbuild = join(root, entry, 'tsconfig.tsbuildinfo');
    if (existsSync(dist)) rmSync(dist, { recursive: true, force: true });
    if (existsSync(tsbuild)) rmSync(tsbuild, { force: true });
  }
}
console.log('Cleaned build outputs.');
