import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import saveFile from '../desktop/saveFile.cjs';

const { createSaveFile, maxSaveBytes } = saveFile;
const snapshot = (theme) => JSON.stringify({ version: 13, settings: { theme }, progress: {}, history: {} });

async function isolatedProfile(t) {
  const profile = await mkdtemp(join(tmpdir(), 'jigsaws-4-my-wife-save-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  return profile;
}

test('missing saves are not created until the first write and replacements are ordered', async (t) => {
  const profile = await isolatedProfile(t);
  const replacements = [];
  const store = createSaveFile(profile, async (from, to) => {
    replacements.push(await readFile(from, 'utf8'));
    return rename(from, to);
  });
  assert.deepEqual(await store.read(), { status: 'missing' });
  assert.deepEqual(await readdir(profile), []);
  const snapshots = [snapshot('first'), snapshot('second'), snapshot('third')];
  await Promise.all(snapshots.map(store.write));
  assert.deepEqual(replacements, snapshots);
  assert.deepEqual(await store.read(), { status: 'ok', json: snapshots.at(-1) });
  assert.deepEqual(await readdir(join(profile, 'Saves')), ['save.json']);
});

test('a failed replacement preserves the last good file and does not block a retry', async (t) => {
  const profile = await isolatedProfile(t);
  let fail = false;
  const store = createSaveFile(profile, (from, to) => {
    if (fail) throw new Error('replacement failed');
    return rename(from, to);
  });
  await store.read();
  await store.write(snapshot('original'));
  fail = true;
  await assert.rejects(store.write(snapshot('lost')), /replacement failed/);
  assert.equal(await readFile(join(profile, 'Saves', 'save.json'), 'utf8'), snapshot('original'));
  assert.deepEqual(await readdir(join(profile, 'Saves')), ['save.json']);
  fail = false;
  await store.write(snapshot('retry'));
  assert.deepEqual(await store.read(), { status: 'ok', json: snapshot('retry') });
});

test('an unreadable save is not treated as missing or writable', async (t) => {
  const profile = await isolatedProfile(t);
  await mkdir(join(profile, 'Saves', 'save.json'), { recursive: true });
  const store = createSaveFile(profile);
  assert.deepEqual(await store.read(), { status: 'error' });
  await assert.rejects(store.write(snapshot('new')), /not writable/);
});

test('invalid snapshot payloads are rejected before touching storage', async (t) => {
  const profile = await isolatedProfile(t);
  const store = createSaveFile(profile);
  await store.read();
  for (const invalid of [{}, 'not JSON', 'null', '{"version":13}', snapshot('é'.repeat(maxSaveBytes / 2))]) {
    await assert.rejects(store.write(invalid));
  }
  assert.deepEqual(await readdir(profile), []);
});