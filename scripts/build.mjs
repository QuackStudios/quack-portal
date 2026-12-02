import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';

const source = new URL('../src/', import.meta.url);
const output = new URL('../dist/', import.meta.url);
await mkdir(output, { recursive: true });
for (const entry of await readdir(source, { withFileTypes: true })) {
  if (entry.isFile() && !['demo.mjs','runtime.mjs'].includes(entry.name)) {
    await copyFile(new URL(entry.name,source),new URL(entry.name,output));
  }
}
await rm(new URL('demo.mjs',output),{force:true});
await writeFile(new URL('runtime.mjs',output),'export const demoMode = false;\n');
console.log('Authenticated frontend assets are in dist/.');
