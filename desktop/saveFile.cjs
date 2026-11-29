const { randomUUID } = require('node:crypto');
const { mkdir, open, rename, rm } = require('node:fs/promises');
const path = require('node:path');

const maxSaveBytes = 8 * 1024 * 1024;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateSnapshot(json) {
  if (typeof json !== 'string' || json.length > maxSaveBytes || Buffer.byteLength(json) > maxSaveBytes) {
    throw new Error('Invalid save payload size or type');
  }
  const data = JSON.parse(json);
  if (!isRecord(data) || !Number.isSafeInteger(data.version) || data.version < 1 ||
      ![data.settings, data.progress, data.history].every(isRecord) ||
      (data.recentOptions !== undefined && !isRecord(data.recentOptions))) {
    throw new Error('Invalid save document');
  }
}

async function readSnapshot(target) {
  const file = await open(target, 'r');
  try {
    const stats = await file.stat();
    const { size } = stats;
    if (!stats.isFile() || size > maxSaveBytes) throw new Error('Save is not a readable file within the size limit');
    const buffer = Buffer.alloc(size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== size) throw new Error('Save file changed while reading');
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
  } finally {
    await file.close();
  }
}

async function replaceSnapshot(target, json, replace) {
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx');
  try {
    try {
      await file.writeFile(json, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    await replace(temporary, target);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

function createSaveFile(profile, replace = rename) {
  const target = path.join(profile, 'Saves', 'save.json');
  let tail = Promise.resolve();
  let writable = false;
  return {
    async read() {
      await tail;
      try {
        const json = await readSnapshot(target);
        writable = true;
        return { status: 'ok', json };
      } catch (error) {
        writable = error.code === 'ENOENT';
        return { status: writable ? 'missing' : 'error' };
      }
    },
    async write(json) {
      validateSnapshot(json);
      if (!writable) throw new Error('Save file is not writable');
      const pending = tail.then(() => replaceSnapshot(target, json, replace));
      tail = pending.catch(() => {});
      return pending;
    },
    drain: () => tail,
  };
}

module.exports = { createSaveFile, maxSaveBytes };