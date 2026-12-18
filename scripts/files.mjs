import { readFile, writeFile, rename } from 'node:fs/promises';

export const dataFile = name => new URL('../data/' + name, import.meta.url);

export function validateSnapshot(snapshot) {
  const history = snapshot?.supply?.history;
  if (snapshot?.schemaVersion !== 1 || !Number.isFinite(Date.parse(snapshot.lastDay + 'T00:00:00Z')) ||
      !Array.isArray(history) || history.at(-1)?.date !== snapshot.lastDay) {
    throw Error('Missing validated daily snapshot');
  }
}

export async function readJSON(file, fallback) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' && fallback !== undefined) return fallback;
    throw error;
  }
}

export async function saveJSON(file, value, {compact = false} = {}) {
  const temporary = new URL(file.href + '.' + process.pid + '.tmp');
  await writeFile(temporary, JSON.stringify(value, null, compact ? undefined : 2) + '\n');
  await rename(temporary, file);
}
