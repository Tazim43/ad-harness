import { readFile, rm, writeFile } from 'node:fs/promises';

/** The files that this process holds. Without this, two sessions in one process look the same. */
const held = new Set<string>();

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** Makes the file with this process id in it. False if there is such a file already. */
async function create(file: string): Promise<boolean> {
  try {
    await writeFile(file, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false;
    throw error;
  }
}

/** Whether the lock is gone, was left behind by a program that no longer runs, or is in use. */
async function look(file: string): Promise<'gone' | 'left' | 'in use'> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return 'gone';
    throw error;
  }
  // A file without a number may be one that is being written right now.
  if (!/^[1-9]\d*\n$/.test(text)) return 'in use';
  const pid = Number(text);
  // This process does not hold it, so an earlier one had the same number.
  if (pid === process.pid) return 'left';
  try {
    process.kill(pid, 0);
    return 'in use';
  } catch (error) {
    return codeOf(error) === 'ESRCH' ? 'left' : 'in use';
  }
}

/** Only one window at a time may remove a lock, or it could remove the new one of another window. */
async function takeOver(file: string): Promise<boolean> {
  const turn = `${file}.takeover`;
  if (!await create(turn)) return false;
  try {
    const now = await look(file);
    if (now === 'in use') return false;
    if (now === 'left') await rm(file);
    return await create(file);
  } finally {
    await rm(turn, { force: true });
  }
}

/** Gives what releases the lock, or undefined if somebody else has it. */
export async function lockFile(file: string): Promise<(() => Promise<void>) | undefined> {
  if (held.has(file)) return undefined;
  held.add(file);
  let locked = false;
  try {
    locked = await create(file) || (await look(file) !== 'in use' && await takeOver(file));
  } finally {
    if (!locked) held.delete(file);
  }
  return !locked ? undefined : async () => {
    // If this fails, the next session takes the lock over.
    await rm(file, { force: true }).catch(() => undefined);
    held.delete(file);
  };
}
