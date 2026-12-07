// Lets `node --test tests/` (a directory argument) work: Node resolves the
// directory to this file, which loads every *.test.mjs beside it.
// (`node --test` with no arguments also finds the *.test.mjs files directly.)
import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
for (const f of readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort()) {
  await import(pathToFileURL(`${dir}/${f}`).href);
}
