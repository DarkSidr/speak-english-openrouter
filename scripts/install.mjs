// Copies dist/ into an app data root: <data root>/plugins/<plugin id>/dist, taking the id from manifest.json.
// The sibling data/ folder (store, keys, audio) is never touched.
// Usage: node scripts/install.mjs <data root>
//   e.g. node scripts/install.mjs ~/.config/LearnHarness/data
import { cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [dataRoot] = process.argv.slice(2);
if (!dataRoot) { console.error('Usage: node scripts/install.mjs <data root>'); process.exit(1); }
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = path.join(root, 'dist');
await stat(path.join(source, 'manifest.json')).catch(() => { console.error('dist/ is missing. Run `npm run build` first.'); process.exit(1); });
await stat(dataRoot).catch(() => { console.error(`Data root not found: ${dataRoot}`); process.exit(1); });
const { id } = JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8'));
const target = path.join(path.resolve(dataRoot), 'plugins', id, 'dist');
await rm(target, { recursive: true, force: true });
await mkdir(path.dirname(target), { recursive: true });
await cp(source, target, { recursive: true });
console.log(`Installed ${id} to ${target}`);
