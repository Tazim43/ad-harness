import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import type { Deps } from '../src/deps.js';
import type { Fact } from '../src/facts.js';
import { FakeModel } from '../src/models/fake.js';
import { BadOutputError, ProviderError } from '../src/models/types.js';
import { loadPlaybooks, type Playbooks } from '../src/playbooks.js';
import { checkAndFix, produceAds } from '../src/produce.js';
import { filePlanStore, type PlanState, type PlanStore } from '../src/state.js';
import type { Ad } from '../src/steps/ads.js';
import type { Caption } from '../src/steps/captions.js';
import { findUnsupportedClaims } from '../src/steps/claims.js';
import type { Stage, StageName } from '../src/structure.js';
import { ScriptedUi } from '../src/ui.js';

const ID = '2027-01-02-abcd';
let playbooks: Playbooks;
let dir: string;
let store: PlanStore;
beforeAll(async () => { playbooks = await loadPlaybooks('playbooks'); });
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'produce-'));
  store = filePlanStore(dir);
  await mkdir(store.dir(ID));
  await writeFile(join(store.dir(ID), 'photo.png'),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const fact = (key: string, text: string, more: Partial<Fact> = {}): Fact =>
  ({ key, label: key, text, source: 'you', ...more });
const FACTS = [
  fact('product', 'Leather bag'), fact('photo', 'photo.png'), fact('currency', 'USD'),
  fact('price', '$1,000.00', { value: 100000 }), fact('productCost', '$457.00', { value: 45700 }),
  fact('channel', 'whatsapp'), fact('adLanguage', 'english'),
  fact('extra:1', 'SECRET supplier', { private: true }),
];
const stage = (name: StageName, newAds: number): Stage =>
  ({ name, newAds, budget: 100, days: 1, dailyBudget: 100, winnerSlots: 0 });

function stateWith(stages: Stage[], more: Partial<PlanState> = {}): PlanState {
  return {
    version: 1, id: ID, createdAt: '2027-01-02T12:00:00.000Z', step: 'ads', idea: 'bags',
    facts: FACTS, optionalRounds: 0, intakeDone: true, acceptedLoss: false,
    approvedAt: '2027-01-02T13:00:00.000Z',
    strategy: {
      numbers: { breakEven: 1, expected: { low: 1, high: 1, source: 'estimate', basis: 'range' },
        expectedOrders: 1, stages, warnings: [], rules: [] },
      campaigns: stages.map(({ name }) => ({
        stage: name, why: 'Why', choice: playbooks.objectives.orders.whatsapp,
        audience: { description: 'Adults', ageMin: 20, ageMax: 50, interests: [] },
      })),
      structureWhy: '', winnerRule: null,
    },
    ...more,
  };
}

const adReply = (angle: string, primaryText = 'A bag for work.') => ({
  customerType: 'Office workers', angle, copy: [{ language: 'english', primaryText, headline: 'Leather bag' }],
  callToAction: 'Send WhatsApp message', scene: 'A desk. 4:5.', factsUsed: ['price'],
});
const ad = (id: string, text?: string) =>
  ({ id, stage: id.split('-')[0], ...adReply(`Angle ${id}`, text) }) as Ad;
const captionReply = (adId: string, body = 'It is easy to carry.') => ({
  adId, factsUsed: [],
  versions: [{ language: 'english', opening: 'Off to work?', body, callToAction: 'Message us.', hashtags: ['#bag'] }],
});
const caption = (adId: string, body?: string) => captionReply(adId, body) as Caption;
const claim = (adId: string, part = 'ad', quote = 'for work', problem = 'No fact says this.') =>
  ({ adId, part, kind: 'claim', quote, problem });
const clean = { issues: [] };
const bad = () => new BadOutputError('no');

function setup(replies: Record<string, unknown[]>) {
  const model = new FakeModel(replies);
  const saved: PlanState[] = [];
  const spy: PlanStore = { ...store, save: async (s) => { await store.save(s); saved.push(s); } };
  const deps: Deps = { model, ui: new ScriptedUi([]), playbooks, store: spy, now: () => new Date() };
  return { model, deps, saved, labels: () => model.calls.map(({ label }) => label) };
}
const ids = (list: { id: string }[] | undefined) => list?.map(({ id }) => id);
const adIds = (list: { adId: string }[] | undefined) => list?.map(({ adId }) => adId);

describe('produceAds', () => {
  const stages = [stage('test', 2), stage('scale', 1)];
  const ads1 = { ads: [adReply('a'), adReply('b')] };
  const captions1 = { captions: [captionReply('test-1'), captionReply('test-2')] };
  const ads2 = { ads: [adReply('c')] };
  const captions2 = { captions: [captionReply('scale-1')] };
  const ALL = ['test-1', 'test-2', 'scale-1'];

  test.each([{ approvedAt: undefined }, { strategy: undefined }])(
    'writes nothing before the strategy is approved %#', async (more) => {
      const { model, deps, saved } = setup({});
      await expect(produceAds(stateWith(stages, more), deps)).rejects.toThrow(/approved/);
      expect([model.calls, saved]).toEqual([[], []]);
    });

  test('writes the ads and captions of each stage, and saves after each step', async () => {
    const { deps, saved } = setup({ ads: [ads1, ads2], captions: [captions1, captions2] });
    const done = await produceAds(stateWith(stages), deps);
    expect(ids(done.ads)).toEqual(ALL);
    expect(adIds(done.captions)).toEqual(ALL);
    expect(saved.map(({ ads, captions }) => [ads?.length, captions?.length]))
      .toEqual([[2, 0], [2, 2], [3, 2], [3, 3]]);
    expect(await store.load(ID)).toEqual(done);
  });

  test('continues after a stop without redoing finished work', async () => {
    const first = setup({ ads: [ads1], captions: [new ProviderError('No credit')] });
    await expect(produceAds(stateWith(stages), first.deps)).rejects.toThrow('No credit');
    const second = setup({ ads: [ads2], captions: [captions1, captions2] });
    const done = await produceAds(await store.load(ID), second.deps);
    expect(second.labels()).toEqual(['captions', 'ads', 'captions']);
    expect(adIds(done.captions)).toEqual(ALL);

    const third = setup({});
    expect(await produceAds(done, third.deps)).toEqual(done);
    expect(third.saved).toEqual([]);
  });

  test('writes only the missing caption', async () => {
    const { model, deps } = setup({ captions: [{ captions: [captionReply('test-1')] }] });
    const done = await produceAds(stateWith(stages,
      { ads: ALL.map((id) => ad(id)), captions: [caption('test-2'), caption('scale-1')] }), deps);
    expect(adIds(done.captions)).toEqual(ALL);
    expect(model.calls).toHaveLength(1);
  });

  test('writes a stage again when its ads are not the right ones, and drops leftovers', async () => {
    const old = [ad('test-1'), ad('scale-1'), ad('warm-1')];
    const { deps, labels } = setup({ ads: [ads1], captions: [captions1] });
    const done = await produceAds(stateWith(stages, {
      ads: old, captions: old.map(({ id }) => caption(id)), issues: [],
    }), deps);
    expect(ids(done.ads)).toEqual(ALL);
    expect(adIds(done.captions)).toEqual(ALL);
    expect(labels()).toEqual(['ads', 'captions']);
    expect(done.issues).toBeUndefined();
  });
});

describe('checkAndFix', () => {
  const stages = [stage('test', 2)];
  const BAD = 'Now only 900.';
  const state = (ads = [ad('test-1'), ad('test-2')],
    captions = ads.map(({ id }) => caption(id)), more: Partial<PlanState> = {}) =>
    stateWith(stages, { ads, captions, ...more });
  const fixedCaption = (id = 'test-1') => ({ captions: [captionReply(id, 'A new caption.')] });

  test('a good plan passes with one request', async () => {
    const { deps, labels } = setup({ claims: [clean] });
    const done = await checkAndFix(state(), deps);
    expect(done.issues).toEqual([]);
    expect(labels()).toEqual(['claims']);
    expect(await store.load(ID)).toEqual(done);
  });

  test('takes the year for hashtags from the clock', async () => {
    const tagged = state([ad('test-1', 'A bag for work. #eid2031'), ad('test-2')]);
    const { deps } = setup({ claims: [clean] });
    const done = await checkAndFix(tagged, { ...deps, now: () => new Date(2031, 0, 1) });
    expect(done.issues).toEqual([]);
  });

  test('rewrites a failed ad, then passes', async () => {
    const { model, deps, labels } = setup({
      claims: [clean, clean], 'rewrite-ad': [adReply('Angle test-1')], captions: [fixedCaption()] });
    const done = await checkAndFix(state([ad('test-1', BAD), ad('test-2')]), deps);
    expect(done.issues).toEqual([]);
    expect(done.ads![0]!.copy[0]!.primaryText).toBe('A bag for work.');
    expect(labels()).toEqual(['claims', 'rewrite-ad', 'captions', 'claims']);
    expect(model.calls[1]!.prompt).toContain('\\"900\\"');
  });

  test('a rewritten ad also gets a new caption', async () => {
    const { deps } = setup({
      claims: [clean, clean], 'rewrite-ad': [adReply('Angle test-1')], captions: [fixedCaption()] });
    const done = await checkAndFix(state([ad('test-1', BAD), ad('test-2')]), deps);
    expect(done.captions!.map(({ versions }) => versions[0]!.body))
      .toEqual(['A new caption.', 'It is easy to carry.']);
  });

  test('stops after two rewrites and keeps the issue', async () => {
    const { deps, labels } = setup({ claims: [clean, clean, clean],
      'rewrite-ad': [adReply('Angle test-1', BAD), adReply('Angle test-1', BAD)],
      captions: [fixedCaption(), fixedCaption()] });
    const done = await checkAndFix(state([ad('test-1', BAD), ad('test-2')]), deps);
    expect(done.issues).toMatchObject([{ adId: 'test-1', part: 'ad', rule: 'number' }]);
    expect(labels().filter((label) => label === 'rewrite-ad')).toHaveLength(2);
  });

  test('rewrites only the failed items, and checks only those again', async () => {
    const { model, deps, labels } = setup({
      claims: [clean, clean], 'rewrite-caption': [captionReply('test-2')] });
    const before = state(undefined, [caption('test-1'), caption('test-2', BAD)]);
    const done = await checkAndFix(before, deps);
    expect(labels()).toEqual(['claims', 'rewrite-caption', 'claims']);
    expect(done.ads).toEqual(before.ads);
    expect(done.captions![0]).toEqual(before.captions![0]);
    expect(done.issues).toEqual([]);
    expect(model.calls[2]!.prompt).toContain('test-2');
    expect(model.calls[2]!.prompt).not.toContain('test-1');
  });

  test('stops after two rewrites of a caption', async () => {
    const { deps } = setup({ claims: [clean, clean, clean],
      'rewrite-caption': [captionReply('test-1', BAD), captionReply('test-1', BAD)] });
    const done = await checkAndFix(state(undefined, [caption('test-1', BAD), caption('test-2')]), deps);
    expect(done.issues).toMatchObject([{ adId: 'test-1', part: 'caption', rule: 'number' }]);
  });

  test.each(['ad', 'image'])('an unsupported claim found by the model triggers a rewrite: %s', async (part) => {
    const { model, deps } = setup({ claims: [{ issues: [claim('test-1', part)] }, clean],
      'rewrite-ad': [adReply('Angle test-1')], captions: [fixedCaption()] });
    const done = await checkAndFix(state(), deps);
    expect(model.calls[1]!.label).toBe('rewrite-ad');
    expect(model.calls[1]!.prompt).toContain('No fact says this.');
    expect(done.issues).toEqual([]);
  });

  test('a claim in an item at its limit stays, while another item is still being fixed', async () => {
    const found = { issues: [claim('test-1')] };
    const { deps } = setup({ claims: [found, found, found],
      'rewrite-ad': [adReply('Angle test-1'), adReply('Angle test-1')],
      captions: [fixedCaption(), fixedCaption()] });
    const done = await checkAndFix(state(), deps);
    expect(done.issues).toMatchObject([{ adId: 'test-1', rule: 'unsupported_claim' }]);
  });

  test('compares a rewritten ad with the whole set', async () => {
    const { deps } = setup({ claims: [clean, clean, clean],
      'rewrite-ad': [adReply('angle  TEST-2'), adReply('Fresh')],
      captions: [fixedCaption(), fixedCaption('test-2')] });
    const done = await checkAndFix(state([ad('test-1', BAD), ad('test-2')]), deps);
    expect(done.issues).toEqual([]);
    expect(done.ads!.map(({ angle }) => angle)).toEqual(['angle  TEST-2', 'Fresh']);
  });

  test('says so when the claim check did not run, and does not rewrite for it', async () => {
    const { deps, labels } = setup({ claims: [bad(), bad(), bad()] });
    const done = await checkAndFix(state(), deps);
    expect(adIds(done.issues)).toEqual(['test-1', 'test-2']);
    for (const { rule, detail } of done.issues!) {
      expect(rule).toBe('claims_not_checked');
      expect(detail).toMatch(/did not run/);
    }
    expect(labels()).toEqual(['claims', 'claims', 'claims']);
  });

  test('a rewritten item whose claim check failed is marked', async () => {
    const { deps } = setup({ claims: [clean, bad(), bad(), bad()],
      'rewrite-ad': [adReply('Angle test-1')], captions: [fixedCaption()] });
    const done = await checkAndFix(state([ad('test-1', BAD), ad('test-2')]), deps);
    expect(done.issues).toMatchObject([{ adId: 'test-1', rule: 'claims_not_checked' }]);
  });

  test('a later round clears the mark when the claim check works again', async () => {
    const { model, deps } = setup({ claims: [bad(), bad(), bad(), clean],
      'rewrite-ad': [adReply('Angle test-1')], captions: [fixedCaption()] });
    const done = await checkAndFix(state([ad('test-1', BAD), ad('test-2')]), deps);
    expect(done.issues).toEqual([]);
    expect(model.calls.at(-1)!.prompt).toContain('test-2');
  });

  test('a rewrite without a usable answer counts, and keeps the old item with its issues', async () => {
    const { deps, labels } = setup({ claims: [{ issues: [claim('test-1')] }],
      'rewrite-ad': Array.from({ length: 6 }, bad), 'rewrite-caption': Array.from({ length: 6 }, bad) });
    const before = state([ad('test-1', BAD), ad('test-2')], [caption('test-1'), caption('test-2', BAD)]);
    const done = await checkAndFix(before, deps);
    expect([done.ads, done.captions]).toEqual([before.ads, before.captions]);
    expect(done.issues!.map(({ adId, part, rule }) => [adId, part, rule])).toEqual([
      ['test-1', 'ad', 'number'], ['test-2', 'caption', 'number'], ['test-1', 'ad', 'unsupported_claim']]);
    expect(labels().filter((label) => label === 'claims')).toHaveLength(1);
  });

  test('a provider error in a rewrite stops the plan', async () => {
    const { deps } = setup({ claims: [clean], 'rewrite-ad': [new ProviderError('No credit')] });
    await expect(checkAndFix(state([ad('test-1', BAD), ad('test-2')]), deps)).rejects.toThrow(ProviderError);
  });

  test('after a stop, the saved plan does not look checked and a rewritten ad still gets its caption', async () => {
    const first = setup({ claims: [clean], 'rewrite-ad': [adReply('Angle test-1')],
      captions: [new ProviderError('No credit')] });
    await expect(checkAndFix(state([ad('test-1', BAD), ad('test-2')], undefined, { issues: [] }), first.deps))
      .rejects.toThrow('No credit');
    const saved = await store.load(ID);
    expect(saved.issues).toBeUndefined();
    expect(adIds(saved.captions)).toEqual(['test-2']);
    const second = setup({ claims: [clean], captions: [fixedCaption()] });
    const done = await checkAndFix(saved, second.deps);
    expect(adIds(done.captions)).toEqual(['test-1', 'test-2']);
    expect(done.issues).toEqual([]);
  });

  test('keeps a count issue without rewriting for it', async () => {
    const { deps } = setup({ claims: [clean] });
    const done = await checkAndFix(state([ad('test-1')]), deps);
    expect(done.issues).toMatchObject([{ adId: 'test', rule: 'count' }]);
  });

  test('needs an approved strategy', async () => {
    await expect(checkAndFix(state(undefined, undefined, { approvedAt: undefined }), setup({}).deps))
      .rejects.toThrow(/approved/);
  });
});

describe('findUnsupportedClaims', () => {
  const run = async (issues: unknown[], ads = [ad('test-1')], captions = [caption('test-1')]) => {
    const { model, deps } = setup({ claims: [{ issues }] });
    return { model, found: await findUnsupportedClaims(deps, stateWith([]), ads, captions) };
  };

  test('sends the texts and scenes with public facts only', async () => {
    const { model } = await run([]);
    const { system, prompt } = model.calls[0]!;
    for (const part of ['A bag for work.', 'A desk. 4:5.', 'It is easy to carry.', '$1,000.00']) {
      expect(prompt).toContain(part);
    }
    expect(`${system}${prompt}`).not.toMatch(/457|SECRET|productCost/);
    expect(system).toContain(playbooks.text['meta-policy']);
  });

  test.each([['bags', 'English'], ['আমি ব্যাগ বিক্রি করি', 'Bangla']])(
    'for the idea "%s" asks for a sentence in %s that the owner can read', async (idea, language) => {
      const { model, deps } = setup({ claims: [clean] });
      await findUnsupportedClaims(deps, stateWith([], { idea }), [ad('test-1')], []);
      const schema = JSON.stringify(z.toJSONSchema(model.calls[0]!.schema));
      expect(schema).toContain(`The shop owner reads it too, so write it in ${language}`);
      expect(schema).toContain('no field, key or data names');
    });

  test.each([
    ['an unknown ad', claim('test-9')],
    ['a caption that was not sent', claim('test-1', 'caption')],
    ['an ad when only its caption was sent', claim('test-2')],
    ['the image when only the caption was sent', claim('test-2', 'image')],
  ])('asks again when a finding is for %s', async (_, wrong) => {
    const { model, deps } = setup({ claims: [{ issues: [wrong] }, { issues: [claim('test-1')] }] });
    const found = await findUnsupportedClaims(deps, stateWith([]), [ad('test-1')], [caption('test-2')]);
    expect(model.calls).toHaveLength(2);
    expect(found).toEqual([{ adId: 'test-1', part: 'ad', rule: 'unsupported_claim',
      detail: '"for work": No fact says this.' }]);
  });

  test('gives up, and loses nothing, when the findings stay unusable', async () => {
    const wrong = { issues: [claim('test-1')] };
    const { deps } = setup({ claims: [wrong, wrong, wrong] });
    await expect(findUnsupportedClaims(deps, stateWith([]), [], [caption('test-1')]))
      .rejects.toThrow(BadOutputError);
  });

  test('does not quote words that are not in the text, but keeps the problem', async () => {
    const { found } = await run([claim('test-1', 'image', 'a dog')]);
    expect(found).toEqual([{ adId: 'test-1', part: 'image', rule: 'untrue_image', detail: 'No fact says this.' }]);
  });

  test('asks nothing when there is nothing to check', async () => {
    const { model, deps } = setup({});
    expect(await findUnsupportedClaims(deps, stateWith([]), [], [])).toEqual([]);
    expect(model.calls).toEqual([]);
  });
});
