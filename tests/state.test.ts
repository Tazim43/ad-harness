import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { filePlanStore, PlanError, type PlanState, type PlanStore } from '../src/state.js';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]);

let temp: string;
let root: string;
let store: PlanStore;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), 'state-'));
  root = join(temp, 'plans');
  store = filePlanStore(root);
});
afterEach(() => rm(temp, { recursive: true, force: true }));

const now = new Date(2027, 0, 2, 12);

describe('filePlanStore', () => {
  test('creates a saved, empty plan with a dated id', async () => {
    const state = await store.create(now);
    expect(state.id).toMatch(/^2027-01-02-[a-z0-9]{4}$/);
    expect(state).toEqual({
      version: 1, id: state.id, createdAt: now.toISOString(), step: 'intake', idea: '', facts: [],
      optionalRounds: 0, intakeDone: false, acceptedLoss: false,
    });
    expect(store.dir(state.id)).toBe(join(root, state.id));
    expect(await store.load(state.id)).toEqual(state);
  });

  test('lists only real plan folders', async () => {
    expect(await store.list()).toEqual([]);
    const { id } = await store.create(now);
    await mkdir(join(root, 'notes'));
    await symlink(temp, join(root, '2027-01-02-link'));
    expect(await store.list()).toEqual([id]);
  });

  test('round-trips a state and leaves no .tmp file', async () => {
    const state = await store.create(now);
    const changed: PlanState = {
      ...state, step: 'review', idea: 'আমার পণ্য', optionalRounds: 2, intakeDone: true,
      acceptedLoss: true,
      facts: [{ key: 'price', label: 'Price', text: '1,000', source: 'you', value: 100000 }],
    };
    await store.save(changed);
    expect(await store.load(state.id)).toEqual(changed);
    expect(await readdir(store.dir(state.id))).toEqual(['state.json']);
  });

  test('does not write a state that could not be loaded again', async () => {
    const state = await store.create(now);
    await expect(store.save({ ...state, optionalRounds: 1.5 })).rejects.toThrow();
    expect(await store.load(state.id)).toEqual(state);
  });

  test.each([
    ['not JSON', '{"version": 1,'],
    ['the wrong shape', '{"version": 1}'],
  ])('names the file when state.json is %s', async (_, content) => {
    const { id } = await store.create(now);
    const file = join(store.dir(id), 'state.json');
    await writeFile(file, content);
    await expect(store.load(id)).rejects.toThrow(file);
  });

  test('refuses a state that belongs to another folder', async () => {
    const state = await store.create(now);
    const copy = '2027-01-02-zzzz';
    await mkdir(join(root, copy));
    await writeFile(join(root, copy, 'state.json'), JSON.stringify(state));
    await expect(store.load(copy)).rejects.toThrow(/state\.json/);
  });

  test('says when there is no such plan', async () => {
    await expect(store.load('2027-01-02-none')).rejects.toThrow(/no plan/i);
  });

  test.each(['../x', '..', '', 'a/b', '2027-01-02-ab/..', '2027-01-02-abcd\n'])(
    'refuses the id %j', async (id) => {
      await expect(store.load(id)).rejects.toThrow(/not a plan name/);
      expect(() => store.dir(id)).toThrow(/not a plan name/);
      await expect(store.attachPhoto(id, 'x')).rejects.toThrow(/not a plan name/);
    });

  test('says in plain words when the photo cannot be saved', async () => {
    const source = join(temp, 'bag.png');
    await writeFile(source, png);
    const error: unknown = await store.attachPhoto('2027-01-02-none', source).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlanError);
    expect((error as Error).message).toMatch(/could not be saved/);
  });

  test('copies the photo into the plan and returns only its name', async () => {
    const { id } = await store.create(now);
    const first = join(temp, 'my bag.jpg');
    await writeFile(first, png);
    expect(await store.attachPhoto(id, `'${first}'`)).toBe('photo.png');
    expect(await readFile(join(store.dir(id), 'photo.png'))).toEqual(png);

    const second = join(temp, 'other.jpg');
    await writeFile(second, jpeg);
    expect(await store.attachPhoto(id, second)).toBe('photo.jpg');
    expect((await readdir(store.dir(id))).sort()).toEqual(['photo.jpg', 'state.json']);
    expect(await store.attachPhoto(id, join(store.dir(id), 'photo.jpg'))).toBe('photo.jpg');
  });

  describe.skipIf(process.platform === 'win32')('private files', () => {
    const mode = async (path: string) => ((await stat(path)).mode & 0o777).toString(8);

    test('can be read only by the owner of the computer account', async () => {
      const { id } = await store.create(now);
      const folder = store.dir(id);
      const source = join(temp, 'bag.png');
      await writeFile(source, png, { mode: 0o644 });
      await store.attachPhoto(id, source);
      // As an older version left it.
      await writeFile(store.planFile(id), 'my notes', { mode: 0o644 });
      await store.keepOldPlan(id);
      await store.writePlan(id, 'new');
      const release = await store.lock(id);
      const found = Object.fromEntries(await Promise.all((await readdir(folder)).sort()
        .map(async (name) => [name, await mode(join(folder, name))])));
      await release();
      expect(found).toEqual({ 'photo.png': '600', 'plan-old-1.md': '600', 'plan.md': '600',
        'session.lock': '600', 'state.json': '600' });
      expect(await readFile(join(folder, 'plan-old-1.md'), 'utf8')).toBe('my notes');
      expect([await mode(folder), await mode(root)]).toEqual(['700', '700']);
    });

    test('a plans folder that is already there keeps its mode', async () => {
      await mkdir(root);
      await chmod(root, 0o755);
      const { id } = await store.create(now);
      expect([await mode(root), await mode(store.dir(id))]).toEqual(['755', '700']);
    });
  });
});
