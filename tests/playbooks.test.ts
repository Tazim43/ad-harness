import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { loadPlaybooks, PlaybookError } from '../src/playbooks.js';

const shipped = 'playbooks';

describe('the shipped playbooks', () => {
  test('loads the shipped playbooks', async () => {
    const { objectives, text } = await loadPlaybooks(shipped);
    for (const goal of ['orders', 'messages', 'awareness'] as const) {
      for (const channel of ['messenger', 'whatsapp', 'instagram', 'website', 'phone'] as const) {
        expect(objectives[goal][channel].callToActions.length, `${goal}/${channel}`)
          .toBeGreaterThan(0);
      }
    }
    expect(Object.keys(text).sort()).toEqual(['angles', 'captions', 'claims', 'image-prompts',
      'measuring', 'meta-policy', 'objectives', 'offers', 'questions', 'structure']);
  });

  test('has the agreed starting settings', async () => {
    const { structure, measuring } = await loadPlaybooks(shipped);
    expect(structure).toEqual({
      twoStagesFrom: 20, threeStagesFrom: 60, minOrdersPerStage: 10, tinyBudgetOrders: 5,
      split2: [40, 60], split3: [30, 50, 20],
      days: { single: 7, test: 5, scale: 10, warm: 7 },
      costPerOrderPercentOfPrice: { low: 10, high: 30 }, assumedReturnRatePercent: 15,
    });
    expect(measuring).toEqual({ stopAfterBreakEvens: 3, judgeAfterOrders: 5,
      raiseBelowPercent: 70, raiseAfterOrders: 10, raiseByPercent: 20 });
  });

  test('has claim words in English and Bangla for every kind', async () => {
    const { claimWords } = await loadPlaybooks(shipped);
    for (const [kind, words] of Object.entries(claimWords)) {
      expect(words.some((word) => /[a-z]/i.test(word)), `${kind} in English`).toBe(true);
      expect(words.some((word) => /\p{Script=Bengali}/u.test(word)), `${kind} in Bangla`).toBe(true);
    }
  });

  test('gives the model the text without the settings', async () => {
    const { text } = await loadPlaybooks(shipped);
    for (const [name, body] of Object.entries(text)) expect(body, name).toMatch(/^# /);
    expect(text.structure).not.toContain('twoStagesFrom:');
  });

  // The model sees only the text, so a number repeated there goes stale when the setting is edited.
  test.each(['structure', 'measuring', 'captions'] as const)(
    'does not repeat the settings of %s in its text', async (name) => {
      const { text, structure, measuring, limits } = await loadPlaybooks(shipped);
      const settings = { structure, measuring, captions: limits }[name];
      const numbers = JSON.stringify(settings).match(/\d+/g)!;
      expect(numbers.length).toBeGreaterThan(0);
      const inText = text[name].match(/\d+/g) ?? [];
      expect(inText.filter((number) => numbers.includes(number))).toEqual([]);
    });
});

describe('an edited playbook', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'playbooks-'));
    await cp(shipped, dir, { recursive: true });
  });
  afterEach(() => rm(dir, { recursive: true }));

  /** Changes one piece of a file, and fails if that piece is not there. */
  async function edit(file: string, from: string | RegExp, to: string) {
    const path = join(dir, file);
    const before = await readFile(path, 'utf8');
    const after = before.replace(from, to);
    expect(after).not.toBe(before);
    await writeFile(path, after);
  }

  async function problem(): Promise<string> {
    const error: unknown = await loadPlaybooks(dir).then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(PlaybookError);
    return (error as PlaybookError).message;
  }

  test('names the file and field of a bad value', async () => {
    await edit('structure.md', /twoStagesFrom: .*/, 'twoStagesFrom: many');
    const message = await problem();
    expect(message).toMatch(/structure\.md.*twoStagesFrom/);
    expect(message).toMatch(/whole number/);
    expect(message).toContain('many');
  });

  test('names a missing file', async () => {
    await rm(join(dir, 'angles.md'));
    expect(await problem()).toMatch(/angles\.md.*missing/);
  });

  test('splits must total 100', async () => {
    await edit('structure.md', /split2: .*/, 'split2: [40, 50]');
    expect(await problem()).toMatch(/structure\.md.*split2.*100/);
  });

  test.each([
    ['a missing field', 'measuring.md', /judgeAfterOrders: .*\n/, '', /measuring\.md.*judgeAfterOrders.*missing/],
    ['an empty field', 'measuring.md', /judgeAfterOrders: .*/, 'judgeAfterOrders:', /judgeAfterOrders.*empty/],
    ['a misspelled field', 'structure.md', 'split3:', 'spilt3:', /structure\.md.*spilt3.*not a setting/],
    ['a field inside a group', 'structure.md', /days: .*/, 'days: { single: 7, test: 0, scale: 10, warm: 7 }', /structure\.md.*days\.test/],
    ['a group replaced by a number', 'structure.md', /days: .*/, 'days: 7', /structure\.md.*days/],
    ['a split with a number missing', 'structure.md', /split3: .*/, 'split3: [50, 50]', /split3.*three/],
    ['limits in the wrong order', 'structure.md', /threeStagesFrom: .*/, 'threeStagesFrom: 20', /threeStagesFrom.*twoStagesFrom/],
    ['a range in the wrong order', 'structure.md', /low: 10/, 'low: 40', /costPerOrderPercentOfPrice/],
    ['an unquoted percent sign', 'claims.md', /"% off"/, '% off', /claims\.md.*line \d+/],
    ['an empty claim word', 'claims.md', /"% off"/, '""', /claims\.md.*claimWords\.discount, entry 1, is empty/],
    ['a link that is not one', 'captions.md', /- https/, '- xhttps', /captions\.md.*sources, entry 1,.*web link/],
    ['settings that are not fields', 'measuring.md', /^---[^]*?\n---\n/, '---\nhello\n---\n', /measuring\.md: The settings block is/],
    ['no closing line', 'measuring.md', /\n---\n/, '\n', /measuring\.md.*---/],
    ['no settings at all', 'measuring.md', /^---[^]*?\n---\n/, '', /measuring\.md.*settings/],
    ['no text', 'angles.md', /^[^]*$/, '\n', /angles\.md.*text/],
  ])('explains %s', async (_, file, from, to, expected) => {
    await edit(file, from, to);
    expect(await problem()).toMatch(expected);
  });

  test('reports every bad field at once', async () => {
    await edit('measuring.md', /judgeAfterOrders: .*/, 'judgeAfterOrders: few');
    await edit('measuring.md', /raiseByPercent: .*/, 'raiseByPercent: lots');
    const message = await problem();
    expect(message).toContain('judgeAfterOrders');
    expect(message).toContain('raiseByPercent');
  });

  test('the cost range can be switched off', async () => {
    await edit('structure.md', /costPerOrderPercentOfPrice: .*/, 'costPerOrderPercentOfPrice: null');
    expect((await loadPlaybooks(dir)).structure.costPerOrderPercentOfPrice).toBeNull();
  });

  test('accepts a file saved by a Windows editor', async () => {
    const path = join(dir, 'measuring.md');
    const text = await readFile(path, 'utf8');
    await writeFile(path, '\uFEFF' + text.replaceAll('\n', '\r\n'));
    const loaded = await loadPlaybooks(dir);
    expect(loaded.measuring.judgeAfterOrders).toBe(5);
    expect(loaded.text.measuring).toMatch(/^# /);
  });

  test('stores Bangla claim words in one spelling', async () => {
    // The same letter can be typed as one character or as two.
    await edit('claims.md', /"% off"/, '"\u099B\u09BE\u09DC"');
    expect((await loadPlaybooks(dir)).claimWords.discount[0]).toBe('\u099B\u09BE\u09A1\u09BC');
  });
});
