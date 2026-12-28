// DSH expects one classic script. Embed two self-contained factories without
// adding a production bundler, extra browser requests or installation hooks.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createPolicy } from './policy.js';
import { createClientState } from './client-state.js';

const entry = await readFile(new URL('./client.js', import.meta.url), 'utf8');
const bundle = ['(() => {', "'use strict';", createPolicy.toString(), createClientState.toString(), entry, '})();', ''];
await mkdir(new URL('./dist/', import.meta.url), { recursive: true });
await writeFile(new URL('./dist/client.js', import.meta.url), bundle.join('\n'));
