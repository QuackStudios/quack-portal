import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

for (const dir of ['src','scripts','tests','examples']) {
  const root=new URL('../'+dir+'/',import.meta.url);
  for (const file of (await readdir(root)).filter(name=>name.endsWith('.mjs'))) {
    const checked=spawnSync(process.execPath,['--check',fileURLToPath(new URL(file,root))],{stdio:'inherit'});
    if (checked.status!==0) process.exit(checked.status??1);
  }
}
