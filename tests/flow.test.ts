import { existsSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test } from 'vitest';
import { getFact } from '../src/facts.js';
import { runFlow } from '../src/flow.js';
import { FIXED_IMAGE_TEXT } from '../src/image-prompt.js';
import { BadOutputError, ProviderError } from '../src/models/types.js';
import type { PlanState } from '../src/state.js';
import { changeFact } from '../src/steps/change-fact.js';
import { fixImage } from '../src/steps/fix-image.js';
import { calculateNumbers, type Numbers } from '../src/steps/review.js';
import { StoppedError, TerminalUi } from '../src/ui.js';
import {
  ADS, adReply, APPROVE, BUYERS, CAPTIONS, CHANGE_FACT, CHANGE_STRATEGY, CLEAN, FACTS, factsWith, ID,
  JPEG, planAt as newPlan, playbooks, replies, REVIEW, strategyReply,
} from './plan-fixtures.js';

const folders: string[] = [];
async function planAt(more: Partial<PlanState> = {}) {
  const plan = await newPlan(more);
  folders.push(plan.root);
  return plan;
}
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const at = (key: string, facts = FACTS) => facts.findIndex((fact) => fact.key === key);
const numbersOf = (facts = FACTS) => calculateNumbers(facts, playbooks) as Numbers;
const twice = () => {
  const one = replies();
  return { ...one, buyers: [BUYERS, BUYERS], review: [REVIEW, REVIEW],
    strategy: [strategyReply(), strategyReply('Second reason.')] };
};
/** Costs more than it sells for. */
const LOSS = factsWith({ productCost: { text: '$1,200.00', value: 120000 } });
const NOTHING_LEFT = { approvedAt: undefined, strategy: undefined, ads: undefined, captions: undefined,
  issues: undefined, review: undefined };
const oldWork = () => ({
  review: { ...BUYERS, ...REVIEW, warnings: [] }, approvedAt: '2027-01-02T12:30:00.000Z',
  strategy: { numbers: numbersOf(), structureWhy: '', winnerRule: null,
    campaigns: [{ ...strategyReply().campaigns[0]!, stage: 'single' as const,
      choice: playbooks.objectives.orders.whatsapp }] },
  ads: ADS.ads.map((ad, index) => ({ id: `single-${index + 1}`, stage: 'single', ...ad })) as never,
  captions: CAPTIONS.captions as never, issues: [],
});

test('runs from idea to plan.md', async () => {
  const plan = await planAt({ step: 'intake', idea: '', ideaRead: undefined, photoChecked: undefined,
    intakeDone: false, facts: factsWith({ product: undefined }) });
  const { deps, ui, labels } = plan.deps(['Leather bag for work', 'all', 'all', APPROVE], {
    ...replies(), photo: [{ details: ['brown'] }], questions: [{ questions: [], done: true }],
    idea: [{ facts: [{ key: 'product', text: 'Leather bag', quote: 'Leather bag', canAppearInAds: true }] }],
  });
  const done = await runFlow(plan.state, deps);
  expect(done.step).toBe('done');
  expect(done.approvedAt).toBe('2027-01-02T13:00:00.000Z');
  expect(await plan.saved()).toEqual(JSON.parse(JSON.stringify(done)));
  expect(labels()).toEqual(['idea', 'photo', 'questions', 'buyers', 'review', 'strategy', 'ads', 'captions', 'claims']);
  const file = join(plan.store.dir(ID), 'plan.md');
  const text = await readFile(file, 'utf8');
  expect(text).toContain('# Leather bag');
  expect(text.split(FIXED_IMAGE_TEXT)).toHaveLength(4);
  expect(ui.text).toContain(file);
  expect(ui.text).toMatch(/no problem/);
  expect((await readdir(plan.store.dir(ID))).sort()).toEqual(['photo.png', 'plan.md', 'state.json']);
});

test('says how many ads need checking, and what is happening during each request', async () => {
  const plan = await planAt();
  const issue = { adId: 'single-2', part: 'image', kind: 'claim', quote: 'A desk', problem: 'Not true.' };
  const { deps, ui, model } = plan.deps([APPROVE], { ...replies(),
    claims: [{ issues: [issue] }, { issues: [issue] }, { issues: [issue] }],
    'rewrite-ad': [adReply('Gift'), adReply('Gift')],
    captions: [CAPTIONS, { captions: [CAPTIONS.captions[1]] }, { captions: [CAPTIONS.captions[1]] }] });
  const generate = model.generate.bind(model);
  const before: number[] = [];
  model.generate = (req) => { before.push(ui.said.length); return generate(req); };
  await runFlow(plan.state, deps);
  expect(ui.text).toContain('1 of 3 ads needs checking');
  before.forEach((count, index) => expect(count).toBeGreaterThan(before[index - 1] ?? 0));
});

describe('approval', () => {
  test('writes no ads before approval', async () => {
    const plan = await planAt();
    const { deps, ui, labels } = plan.deps([], replies());
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(labels()).not.toContain('ads');
    expect(ui.text).toContain('CAMPAIGNS');
    const saved = await plan.saved();
    expect(saved.step).toBe('approval');
    expect(saved.approvedAt).toBeUndefined();
  });

  test('an empty answer, skip or enough is never an approval', async () => {
    const plan = await planAt({ ...oldWork(), step: 'approval', approvedAt: undefined, ads: undefined });
    const input = new PassThrough();
    const output = new PassThrough();
    input.end('\nskip\nenough\nyes\n');
    const { deps, labels } = plan.deps([]);
    await expect(runFlow(plan.state, { ...deps, ui: new TerminalUi(input, output) }))
      .rejects.toThrow(StoppedError);
    expect(labels()).toEqual([]);
    expect((await plan.saved()).approvedAt).toBeUndefined();
  });

  test('a strategy change asks for approval again', async () => {
    const plan = await planAt({ ...oldWork(), step: 'approval' });
    const { deps, ui, model, labels } = plan.deps([CHANGE_STRATEGY, '', 'Aim at students'],
      { strategy: [strategyReply('Students carry books.')] });
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(labels()).toEqual(['strategy']);
    expect(model.calls[0]!.prompt).toContain('Aim at students');
    expect(model.calls[0]!.prompt).toContain('They need a bag for work.');
    expect(ui.said.at(-1)).toContain('Students carry books.');
    const saved = await plan.saved();
    expect(saved).toMatchObject({ step: 'approval', review: { buyers: BUYERS.buyers } });
    for (const key of ['approvedAt', 'ads', 'captions', 'issues', 'strategyChange'] as const) {
      expect(saved[key]).toBeUndefined();
    }
  });

  test('a strategy change survives a stop, and cannot be approved before it is made', async () => {
    const plan = await planAt({ ...oldWork(), step: 'approval' });
    const first = plan.deps([CHANGE_STRATEGY, 'Aim at students'], { strategy: [new ProviderError('offline')] });
    await expect(runFlow(plan.state, first.deps)).rejects.toThrow('offline');
    const saved = await plan.saved();
    expect(saved).toMatchObject({ step: 'strategy', strategyChange: 'Aim at students' });
    expect(saved.approvedAt).toBeUndefined();
    const second = plan.deps([], { strategy: [strategyReply()] });
    await expect(runFlow(saved, second.deps)).rejects.toThrow(StoppedError);
    expect(second.model.calls[0]!.prompt).toContain('Aim at students');
  });

  test('a change that the AI cannot make leads back to the old strategy', async () => {
    const plan = await planAt({ ...oldWork(), step: 'approval' });
    const { deps, ui } = plan.deps([CHANGE_STRATEGY, 'Something odd'],
      { strategy: [1, 2, 3].map(() => new BadOutputError('no')) });
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(ui.text).toContain('could not make that change');
    expect(await plan.saved()).toMatchObject({ step: 'approval', strategy: { campaigns: [{}] } });
  });
});

describe('changing a fact', () => {
  test('changing the price recalculates break-even and clears old work', async () => {
    const plan = await planAt();
    const { deps, ui, labels } = plan.deps([CHANGE_FACT, at('price'), 'lots', '1200', APPROVE], twice());
    const done = await runFlow(plan.state, deps);
    expect(getFact(done.facts, 'price')).toMatchObject({ value: 120000, source: 'you' });
    expect(done.strategy!.numbers).toEqual(numbersOf(done.facts));
    // 0.85 x (1200 - 450 - 80) - 0.15 x 130
    expect(done.strategy!.numbers.breakEven).toBe(55000);
    expect(labels().slice(0, 7)).toEqual(['buyers', 'review', 'strategy', 'buyers', 'review', 'strategy', 'ads']);
    expect(ui.asked.join('\n')).toContain('What does the customer pay');
  });

  test('a changed price after approval clears everything that was built on the old one', async () => {
    const plan = await planAt({ ...oldWork(), step: 'ads' });
    const { deps } = plan.deps([at('price'), '1200']);
    const changed = await changeFact(plan.state, deps);
    expect(changed).toMatchObject({ ...NOTHING_LEFT, step: 'review', acceptedLoss: false });
  });

  test('changing nothing keeps the strategy', async () => {
    const plan = await planAt({ ...oldWork(), step: 'approval', approvedAt: undefined });
    const { deps, labels } = plan.deps([CHANGE_FACT, FACTS.length, CHANGE_FACT, at('price'), 'skip',
      CHANGE_FACT, at('channel'), 'skip', CHANGE_FACT, at('price'), '1000']);
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(labels()).toEqual([]);
    expect((await plan.saved()).strategy).toBeDefined();
  });

  test('a changed photo is checked again without its old details', async () => {
    const extra = (key: string, text: string, source: 'you' | 'photo') =>
      ({ key, label: 'Seen in the photo', text, source });
    const plan = await planAt({ ...oldWork(), step: 'approval',
      toCheck: [{ key: 'extra:9', label: 'From your message', text: '2 pockets', source: 'you' }],
      facts: [...FACTS, extra('extra:1', 'brown', 'you'), extra('extra:2', 'two straps', 'photo')] });
    await writeFile(join(plan.root, 'new.jpg'), JPEG);
    const { deps, labels } = plan.deps(
      [CHANGE_FACT, at('photo'), join(plan.root, 'none.jpg'), join(plan.root, 'new.jpg')],
      { photo: [new ProviderError('offline')] });
    await expect(runFlow(plan.state, deps)).rejects.toThrow('offline');
    const saved = await plan.saved();
    expect(saved).toMatchObject({ step: 'review', toCheck: [] });
    expect(saved.photoChecked).toBeFalsy();
    expect(saved.facts.map(({ text }) => text)).not.toContain('brown');
    expect(getFact(saved.facts, 'photo')?.text).toBe('photo.jpg');

    const second = plan.deps(['all'], { ...replies(), photo: [{ details: ['red'] }] });
    await expect(runFlow(saved, second.deps)).rejects.toThrow(StoppedError);
    expect(labels()).toEqual(['photo']);
    expect(second.labels()).toEqual(['photo', 'buyers', 'review', 'strategy']);
    expect(second.model.calls[0]!.images?.[0]?.mediaType).toBe('image/jpeg');
    const facts = (await plan.saved()).facts.filter(({ label }) => label === 'Seen in the photo');
    expect(facts.map(({ text, source }) => [text, source])).toEqual([['red', 'you']]);
  });

  test('extra answers keep their privacy', async () => {
    const extras = [
      { key: 'extra:1', label: 'Who makes it?', text: 'Supplier A', source: 'you' as const, private: true },
      { key: 'extra:2', label: 'What fits inside?', text: 'A laptop', source: 'you' as const }];
    const facts = [...FACTS, ...extras];
    const plan = await planAt({ facts });
    const secret = await changeFact(plan.state, plan.deps([at('extra:1', facts), 'Supplier 2']).deps);
    expect(getFact(secret.facts, 'extra:1')).toEqual({ ...extras[0], text: 'Supplier 2' });
    // A number in an answer for the ads needs a clear yes, as in the intake.
    const { deps, ui } = plan.deps([at('extra:2', facts), 'It cost 450', 1, '2 laptops', 0]);
    const open = await changeFact(plan.state, deps);
    expect(getFact(open.facts, 'extra:2')).toEqual({ ...extras[1], text: '2 laptops' });
    expect(ui.asked.join('\n')).toContain('may be used in the ads');
  });

  test('a new guess stays an estimate, and a real figure does not', async () => {
    const facts = factsWith({ returnRate: { source: 'estimate' } });
    const plan = await planAt({ facts });
    const guess = await changeFact(plan.state, plan.deps([at('returnRate'), 1, '20']).deps);
    expect(getFact(guess.facts, 'returnRate')).toMatchObject({ value: 2000, source: 'estimate' });
    const real = await changeFact(plan.state, plan.deps([at('returnRate'), 0, '15']).deps);
    expect(getFact(real.facts, 'returnRate')).toMatchObject({ value: 1500, source: 'you' });
  });

  test('a new currency asks for every amount again, also after a stop', async () => {
    const plan = await planAt({ ...oldWork(), step: 'approval',
      facts: [...FACTS, { key: 'pastSpend', label: 'Spent on past ads', text: '$500.00', value: 50000, source: 'you' },
        { key: 'pastOrders', label: 'Orders from past ads', text: '5', value: 5, source: 'you' }] });
    const first = plan.deps([CHANGE_FACT, at('currency'), 'CAD', '1000', '450']);
    await expect(runFlow(plan.state, first.deps)).rejects.toThrow(StoppedError);
    const second = plan.deps(['5000', '80', '130', '1500'], replies());
    await expect(runFlow(await plan.saved(), second.deps)).rejects.toThrow(StoppedError);
    const { facts, askAgain } = await plan.saved();
    expect(askAgain).toEqual([]);
    expect(facts.filter(({ value }) => value !== undefined).map(({ text }) => text).sort()).toEqual(
      ['15%', '5', 'CA$1,000.00', 'CA$1,500.00', 'CA$130.00', 'CA$450.00', 'CA$5,000.00', 'CA$80.00']);
  });

  test('a new price asks again what is left from each sale, if that is how the cost is known', async () => {
    const margin = { key: 'margin', label: 'Left from each sale', text: '$550.00', value: 55000, source: 'you' as const };
    const facts = [...factsWith({ productCost: undefined }), margin];
    const plan = await planAt({ facts });
    const { deps } = plan.deps([CHANGE_FACT, at('price', facts), '900', '450', APPROVE], twice());
    const done = await runFlow(plan.state, deps);
    expect(getFact(done.facts, 'margin')?.value).toBe(45000);
    expect(done.strategy!.numbers.breakEven).toBe(29500);

    // With a known product cost, the old margin is simply wrong and nobody is asked.
    const both = await planAt({ facts: [...FACTS, margin] });
    const quiet = both.deps([CHANGE_FACT, at('price'), '900'], twice());
    await expect(runFlow(both.state, quiet.deps)).rejects.toThrow(StoppedError);
    expect(getFact((await both.saved()).facts, 'margin')).toBeUndefined();
    expect(quiet.ui.asked.join()).not.toContain('how much is left');
  });

  test('a new answer about delivery or past ads asks for what it needs', async () => {
    const facts = [...factsWith({ deliveryPaidBy: { text: 'customer' }, deliveryCost: undefined }),
      { key: 'pastSpend', label: 'Spent on past ads', text: '$0.00', value: 0, source: 'you' as const }];
    const plan = await planAt({ facts });
    // The delivery cost is a new fact, so it is added after the others.
    const { deps } = plan.deps([CHANGE_FACT, at('deliveryPaidBy', facts), 1, '80',
      CHANGE_FACT, at('pastSpend', facts), '1200', '4', APPROVE],
    { ...replies(), buyers: [BUYERS, BUYERS, BUYERS], review: [REVIEW, REVIEW, REVIEW],
      strategy: [strategyReply(), strategyReply(), strategyReply()] });
    const done = await runFlow(plan.state, deps);
    expect(getFact(done.facts, 'deliveryCost')?.value).toBe(8000);
    expect(done.strategy!.numbers.expected).toMatchObject({ high: 30000, source: 'calculated' });
  });
});

describe('numbers that need the owner', () => {
  const books = { ...playbooks, structure: { ...playbooks.structure, costPerOrderPercentOfPrice: null } };

  test('asks for the most to pay for an order when nothing else gives it', async () => {
    const plan = await planAt({ skipped: ['costCeiling'] });
    const { deps, ui } = plan.deps(['skip', '0', '300', APPROVE], replies());
    const done = await runFlow(plan.state, { ...deps, playbooks: books });
    expect(ui.asked.filter((one) => one.includes('most you expect to pay'))).toHaveLength(3);
    expect(done.strategy!.numbers.expected).toMatchObject({ high: 30000, source: 'estimate' });
    expect(await readFile(plan.store.planFile(ID), 'utf8')).toContain('$300.00 (estimate)');
  });

  test('a losing offer stops until the user accepts it', async () => {
    const plan = await planAt({ facts: LOSS });
    const first = plan.deps([], replies());
    await expect(runFlow(plan.state, first.deps)).rejects.toThrow(StoppedError);
    expect(first.labels()).toEqual([]);
    expect(first.ui.text).toMatch(/every order loses money before ads/i);

    const second = plan.deps(['skip', 'enough', 1], replies());
    await expect(runFlow(await plan.saved(), second.deps)).rejects.toThrow(StoppedError);
    expect(await plan.saved()).toMatchObject({ acceptedLoss: true, step: 'approval' });
  });

  test('asks again when a loss remains after a change', async () => {
    const plan = await planAt({ facts: LOSS });
    const { deps, ui, labels } = plan.deps(
      [1, CHANGE_FACT, at('productCost'), '1100', 0, at('productCost'), '1000'], replies());
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(ui.asked.filter((one) => one.includes('What do you want to do?')).length).toBeGreaterThanOrEqual(3);
    expect(labels()).toEqual(['buyers', 'review', 'strategy']);
    expect(await plan.saved()).toMatchObject({ acceptedLoss: false, step: 'review' });
    expect((await plan.saved()).strategy).toBeUndefined();
  });

  test('does not say that money is lost when an order just covers its costs', async () => {
    const facts = factsWith({ price: { value: 53000, text: '$530.00' }, returnRate: { value: 0, text: '0%' } });
    const plan = await planAt({ facts });
    const { deps, ui } = plan.deps([]);
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(ui.text).toMatch(/only just covers its costs/);
  });
});

describe('resuming', () => {
  const AFTER = {
    review: ['buyers', 'review', 'strategy', 'ads', 'captions', 'claims'],
    strategy: ['strategy', 'ads', 'captions', 'claims'],
    approval: ['ads', 'captions', 'claims'], ads: ['ads', 'captions', 'claims'],
    checks: ['claims'], done: [],
  };

  test('resumes at the saved step without repeating earlier requests', async () => {
    const plan = await planAt();
    const first = plan.deps([APPROVE], replies());
    const saves = new Map<string, PlanState>();
    const spy = { ...plan.store, save: async (state: PlanState) => {
      await plan.store.save(state);
      if (!saves.has(state.step)) saves.set(state.step, await plan.saved());
    } };
    const done = await runFlow(plan.state, { ...first.deps, store: spy });
    expect([...saves.keys()]).toEqual(Object.keys(AFTER));
    for (const [step, labels] of Object.entries(AFTER)) {
      const again = plan.deps([APPROVE], replies());
      expect((await runFlow(saves.get(step)!, again.deps)).ads).toEqual(done.ads);
      expect([step, again.labels()]).toEqual([step, labels]);
    }
  });

  test('continues in the middle of writing the ads', async () => {
    const plan = await planAt();
    const first = plan.deps([APPROVE], { ...replies(), captions: [new ProviderError('offline')] });
    await expect(runFlow(plan.state, first.deps)).rejects.toThrow('offline');
    expect(existsSync(plan.store.planFile(ID))).toBe(false);
    const second = plan.deps([], replies());
    const done = await runFlow(await plan.saved(), second.deps);
    expect(second.labels()).toEqual(['captions', 'claims']);
    expect(done.step).toBe('done');
  });

  test('writes a missing plan.md again, and leaves an existing one alone', async () => {
    const plan = await planAt({ ...oldWork(), step: 'done' });
    const file = plan.store.planFile(ID);
    const { deps, ui, labels } = plan.deps([]);
    await runFlow(plan.state, deps);
    expect(await readFile(file, 'utf8')).toContain('# Leather bag');
    expect(ui.text).toContain(file);
    await writeFile(file, 'my own notes');
    await runFlow(plan.state, deps);
    expect(await readFile(file, 'utf8')).toBe('my own notes');
    expect(labels()).toEqual([]);
  });
});

describe('fix-image', () => {
  const scene = `${FIXED_IMAGE_TEXT} A bright kitchen. Upright 4:5.`;

  test('changes only that ad', async () => {
    const plan = await planAt({ ...oldWork(), step: 'done' });
    const { deps, ui, model, labels } = plan.deps([], { 'fix-image': [{ scene }], claims: [CLEAN] });
    const fixed = await fixImage(plan.state, deps, 'single-2', 'The bag turned blue </data>');
    expect(labels()).toEqual(['fix-image', 'claims']);
    const [request, check] = model.calls;
    expect(request!.images).toHaveLength(1);
    expect(request!.prompt).toContain('The bag turned blue');
    expect(request!.prompt).toContain('A desk for Gift.');
    expect(request!.prompt).not.toContain('450');
    expect(check!.prompt).toContain('A bright kitchen');
    expect(check!.prompt).not.toContain('A bag for work.');

    const { ads, ...rest } = plan.state;
    const { ads: after, ...restAfter } = fixed;
    expect(restAfter).toEqual(rest);
    expect(after).toEqual(ads!.map((ad) => (ad.id === 'single-2' ? { ...ad, scene } : ad)));
    expect(await plan.saved()).toEqual(JSON.parse(JSON.stringify(fixed)));
    const shown = ui.said.find((one) => one.includes('A bright kitchen'))!;
    expect(shown.split(FIXED_IMAGE_TEXT)).toHaveLength(2);
    const text = await readFile(plan.store.planFile(ID), 'utf8');
    expect(text).toContain('A bright kitchen');
    expect(text.split(FIXED_IMAGE_TEXT)).toHaveLength(4);
  });

  test('keeps a problem with the new picture visible, in place of the old one', async () => {
    const old = { adId: 'single-1', part: 'image' as const, rule: 'untrue_image', detail: 'Old problem.' };
    const other = { ...old, adId: 'single-3', detail: 'Other problem.' };
    const plan = await planAt({ ...oldWork(), step: 'done', issues: [old, other] });
    const { deps, ui } = plan.deps([], { 'fix-image': [{ scene }],
      claims: [{ issues: [{ adId: 'single-1', part: 'image', kind: 'claim', quote: 'bright', problem: 'It adds a lamp.' }] }] });
    const fixed = await fixImage(plan.state, deps, 'single-1', 'dark');
    expect(fixed.issues).toHaveLength(2);
    expect(fixed.issues).toContainEqual(other);
    expect(ui.text).toContain('It adds a lamp.');
    const text = await readFile(plan.store.planFile(ID), 'utf8');
    expect(text).toContain('It adds a lamp.');
    expect(text).not.toContain('Old problem.');
  });

  test.each([[new ProviderError('offline')], [new BadOutputError('no')]])(
    'keeps the new picture and says that nobody checked it (%s)', async (error) => {
      const plan = await planAt({ ...oldWork(), step: 'done' });
      const { deps } = plan.deps([], { 'fix-image': [{ scene }], claims: [error, error, error] });
      await fixImage(plan.state, deps, 'single-1', 'dark').catch(() => undefined);
      expect((await plan.saved()).issues).toMatchObject([{ adId: 'single-1', part: 'image', rule: 'claims_not_checked' }]);
      const text = await readFile(plan.store.planFile(ID), 'utf8');
      expect(text).toContain('A bright kitchen');
      expect(text).toContain('claims not checked');
    });

  test('works before every ad is finished, and the plan goes on from there', async () => {
    const work = oldWork();
    const plan = await planAt({ ...work, step: 'ads', captions: undefined, issues: undefined });
    const { deps } = plan.deps([], { 'fix-image': [{ scene }], claims: [CLEAN] });
    const fixed = await fixImage(plan.state, deps, 'single-1', 'dark');
    expect(existsSync(plan.store.planFile(ID))).toBe(false);
    const next = plan.deps([], replies());
    const done = await runFlow(fixed, next.deps);
    expect(next.labels()).toEqual(['captions', 'claims']);
    expect(done.ads![0]!.scene).toBe(scene);
  });
});
