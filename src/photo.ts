import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, resolve, sep } from 'node:path';
import type { ImageInput } from './models/types.js';

const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = 'JPG, PNG or WebP';

/** A photo that cannot be used. The message is shown to the user as it is. */
export class PhotoError extends Error {
  override name = 'PhotoError';
}

/** Turns what a terminal gives for a typed or dragged file into a plain path. */
function cleanPath(input: string): string {
  let path = input.trim();
  const quoted = /^(["'])(.*)\1$/s.exec(path);
  if (quoted) {
    // Inside single quotes, a terminal writes an apostrophe as '\''.
    path = quoted[1] === "'" ? quoted[2]!.replaceAll("'\\''", "'") : quoted[2]!;
  } else if (sep === '/') {
    // On Windows a backslash separates folders, so it stays there.
    path = path.replace(/\\([^\p{L}\p{N}])/gu, '$1');
  }
  if (path === '~' || path.startsWith('~/')) path = homedir() + path.slice(1);
  return path;
}

function mediaTypeOf(bytes: Buffer): ImageInput['mediaType'] | undefined {
  const at = (start: number, expected: string) =>
    bytes.toString('latin1', start, start + expected.length) === expected;
  if (at(0, '\xff\xd8\xff')) return 'image/jpeg';
  if (at(0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  return undefined;
}

function isHeic(bytes: Buffer, path: string): boolean {
  const brand = bytes.toString('latin1', 4, 12);
  return /^ftyp(hei|hev|mif1|msf1)/.test(brand) || /^\.hei[cf]$/i.test(extname(path));
}

function cannotOpen(error: unknown, path: string): PhotoError {
  const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
  return new PhotoError(missing
    ? `There is no file at ${path}. Check the name, or drag the photo into this window.`
    : `The file at ${path} could not be opened. Copy it to another folder and try that copy.`,
  { cause: error });
}

async function readPhoto(path: string): Promise<Buffer> {
  try {
    const info = await stat(path);
    if (!info.isFile()) {
      throw new PhotoError(`${path} is a folder, not a photo. Give the photo file inside it.`);
    }
    if (info.size > MAX_BYTES) {
      // Rounded up, so that a file just over the limit is not shown as 5.0 MB.
      const size = (Math.ceil((info.size / 1024 / 1024) * 10) / 10).toFixed(1);
      throw new PhotoError(
        `This photo is ${size} MB. The most is 5 MB. Save a smaller copy and try that one.`);
    }
    return await readFile(path);
  } catch (error) {
    throw error instanceof PhotoError ? error : cannotOpen(error, path);
  }
}

/** Finds the photo the user named and checks that it can be used. Throws PhotoError. */
export async function loadPhoto(input: string): Promise<{ path: string; image: ImageInput }> {
  const cleaned = cleanPath(input);
  if (cleaned === '') {
    throw new PhotoError('Type where the photo is, or drag it into this window.');
  }
  const path = resolve(cleaned);
  const bytes = await readPhoto(path);
  const mediaType = mediaTypeOf(bytes);
  if (!mediaType) {
    throw new PhotoError(isHeic(bytes, path)
      ? `This is a HEIC photo, which cannot be used. Save or export it as JPG and give that file. The photo must be ${TYPES}.`
      : `This file is not a photo that can be used. The photo must be ${TYPES}. Save or export it as JPG and try again.`);
  }
  return { path, image: { mediaType, base64: bytes.toString('base64') } };
}
