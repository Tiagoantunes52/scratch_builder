import { cp, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const basisEntry = require.resolve('three/examples/jsm/libs/basis/basis_transcoder.js');
const basisDir = dirname(basisEntry);
const outDir = 'public/basis';

await mkdir(outDir, { recursive: true });
for (const file of ['basis_transcoder.js', 'basis_transcoder.wasm']) {
  await cp(join(basisDir, file), join(outDir, file));
}
console.log(`Three.js Basis transcoder copied to ${outDir}/`);
