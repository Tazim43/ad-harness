import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { loadPhoto, PhotoError } from '../src/photo.js';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const webp = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1');
const heic = Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1');

let dir: string;
const file = async (name: string, content: Buffer | string) => {
  const path = join(dir, name);
  await writeFile(path, content);
  return path;
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'photo-'));
  await file('my bag.png', png);
  await file("it's (1).png", png);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('loadPhoto', () => {
  test.each([
    ['a plain path', () => `${dir}/my bag.png`],
    ['single quotes', () => `'${dir}/my bag.png'`],
    ['double quotes and a trailing space', () => `"${dir}/my bag.png" `],
    ['backslashes before spaces', () => `${dir}/my\\ bag.png `],
  ])('accepts %s', async (_, input) => {
    const { path, image } = await loadPhoto(input());
    expect(path).toBe(join(dir, 'my bag.png'));
    expect(image).toEqual({ mediaType: 'image/png', base64: png.toString('base64') });
  });

  test.each([
    ['quoted with an apostrophe', () => `'${dir}/it'\\''s (1).png'`],
    ['escaped brackets and apostrophe', () => `${dir}/it\\'s\\ \\(1\\).png`],
  ])('accepts a dragged path %s', async (_, input) => {
    expect((await loadPhoto(input())).path).toBe(join(dir, "it's (1).png"));
  });

  test('understands ~/', async () => {
    vi.stubEnv('HOME', dir);
    try {
      expect((await loadPhoto('~/my\\ bag.png')).path).toBe(join(dir, 'my bag.png'));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test('reads the type from the content, not the name', async () => {
    expect((await loadPhoto(await file('a.png', jpeg))).image.mediaType).toBe('image/jpeg');
    expect((await loadPhoto(await file('b', webp))).image.mediaType).toBe('image/webp');
  });

  const refusal = async (input: string) => {
    const error: unknown = await loadPhoto(input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PhotoError);
    return (error as PhotoError).message;
  };

  test('tells how to fix a HEIC photo', async () => {
    const message = await refusal(await file('IMG_1.HEIC', heic));
    expect(message).toContain('JPG, PNG or WebP');
    expect(message).toMatch(/export it as JPG/);
  });

  test('refuses text named .jpg', async () => {
    expect(await refusal(await file('note.jpg', 'hello'))).toContain('JPG, PNG or WebP');
  });

  test('refuses a file over 5 MB and gives its size', async () => {
    const big = Buffer.alloc(6 * 1024 * 1024);
    jpeg.copy(big);
    const message = await refusal(await file('big.jpg', big));
    expect(message).toContain('6.0 MB');
    expect(message).toContain('JPG, PNG or WebP');
    const barely = Buffer.alloc(5 * 1024 * 1024 + 1);
    jpeg.copy(barely);
    expect(await refusal(await file('barely.jpg', barely))).toContain('5.1 MB');
  });

  test('gives the HEIC advice, not the size, for a large HEIC photo', async () => {
    const big = Buffer.alloc(6 * 1024 * 1024);
    heic.copy(big);
    const message = await refusal(await file('big.heic', big));
    expect(message).toMatch(/HEIC.*export it as JPG/);
    expect(message).not.toContain('MB');
  });

  test.runIf(process.platform !== 'win32')('finds an unusual name again by its full path', async () => {
    for (const name of ['odd\\(1).png', 'ends with space.png ']) {
      const path = await file(name, png);
      expect((await loadPhoto(path)).path).toBe(path);
    }
  });

  test('says when there is no file', async () => {
    expect(await refusal(join(dir, 'gone.jpg'))).toMatch(/no file/i);
    expect(await refusal('   ')).toMatch(/type|drag/i);
    expect(await refusal(dir)).toMatch(/folder/);
  });
});
