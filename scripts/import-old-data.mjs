// Copies the practice data of an earlier installation of the Speak English plugin (the version
// that used Azure and ElevenLabs) into this edition's data directory. It copies only what the
// learner made: passages, sentences, attempts, cached reference audio and whole-passage readings.
// It never copies secrets: the old Azure/ElevenLabs keys are useless here, and this edition's own
// OpenRouter key is not touched. Speech settings are cleared by the version 2 → 3 store upgrade on
// first open, so no synthetic audio is re-generated behind the learner's back.
// Usage: node scripts/import-old-data.mjs <old data dir> <target plugin data dir> [--dry-run]
//   Old data dir:       <data root>/plugins/speak-english/data
//   Target plugin data: <data root>/plugins/speak-english-openrouter/data
// A target store is backed up first as store.before-import-<timestamp>.json.
import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [sourceDir, targetDir, ...flags] = process.argv.slice(2);
if (!sourceDir || !targetDir) {
  console.error('Usage: node scripts/import-old-data.mjs <old data dir> <target plugin data dir> [--dry-run]');
  process.exit(1);
}
const dryRun = flags.includes('--dry-run');
const isDirectory = async target => (await stat(target).catch(() => null))?.isDirectory() === true;
const exists = async target => (await stat(target).catch(() => null)) !== null;

const sourceStore = path.join(sourceDir, 'store.json');
if (!(await exists(sourceStore))) {
  console.error(`No store.json in ${sourceDir}. Point this at the data directory of the earlier "speak-english" installation.`);
  process.exit(1);
}
await mkdir(targetDir, { recursive: true });

if (await exists(path.join(targetDir, 'store.json'))) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.join(targetDir, `store.before-import-${stamp}.json`);
  console.log(dryRun ? `Would back up the current store to ${backup}` : `Backing up the current store to ${backup}`);
  if (!dryRun) await cp(path.join(targetDir, 'store.json'), backup);
}

const store = JSON.parse(await readFile(sourceStore, 'utf8'));
const version = store.version ?? 1;
const counts = {
  passages: Object.keys(store.passages ?? {}).length,
  sentences: Object.keys(store.sentences ?? {}).length,
  attempts: (store.attempts ?? []).length,
};
console.log(`Old store version ${version}: ${counts.passages} passages, ${counts.sentences} sentences, ${counts.attempts} attempts.`);
if (!dryRun) {
  await cp(sourceStore, path.join(targetDir, 'store.json'));
  if (version < 3) {
    const note = [
      'This data was written by the earlier version of the plugin and is imported as it is.',
      version < 3
        ? 'On first open this edition upgrades the store: it drops the Azure region and the ElevenLabs voices, keeps every passage, sentence and attempt, and keeps the old pronunciation scores only as history.'
        : '',
      'No audio is synthesized during the import; use "Re-synthesize all audio" on a passage when you want new OpenRouter audio.',
      '',
    ].filter(Boolean).join('\n');
    await writeFile(path.join(targetDir, 'IMPORTED.txt'), note);
  }
}

// Cached audio and readings are plain files next to the store; copy the folders that exist.
for (const folder of ['audio', 'readings']) {
  const from = path.join(sourceDir, folder);
  if (!(await isDirectory(from))) continue;
  const entries = await readdir(from);
  console.log(dryRun ? `Would copy ${entries.length} file(s) from ${folder}/` : `Copying ${entries.length} file(s) from ${folder}/`);
  if (!dryRun) await cp(from, path.join(targetDir, folder), { recursive: true, force: true });
}

console.log(dryRun ? 'Dry run: nothing was written.' : `Imported into ${targetDir}. Start LearnHarness, enable Speak English — OpenRouter Edition and add your OpenRouter key.`);
