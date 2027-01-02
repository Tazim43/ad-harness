import { existsSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, test } from 'vitest';
import { getFact } from '../src/facts.js';
import { runFlow } from '../src/flow.js';
import { FIXED_IMAGE_TEXT } from '../src/image-prompt.js';
import { main } from '../src/cli.js';
import { BadOutputError, PhotoRefusedError, ProviderError } from '../src/models/types.js';
import { runResearch } from '../src/research.js';
import type { PlanState } from '../src/state.js';
import { changeFact } from '../src/steps/change-fact.js';
import { fixImage } from '../src/steps/fix-image.js';
import { calculateNumbers, type Numbers } from '../src/steps/review.js';
import { StoppedError, TerminalUi } from '../src/ui.js';
import {
  ADS, adReply, APPROVE, BUYERS, CAPTIONS, CHANGE_FACT, CHANGE_STRATEGY, CLEAN, FACTS, factsWith, ID,
  JPEG, NOW, planAt as newPlan, playbooks, replies, REVIEW, strategyReply,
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
/** Open answers stand after the given ones. FACTS leaves the goal and past spending open. */
const openAt = (index: number, facts = FACTS) => facts.length + index;
const extraFact = (key: string, text: string) =>
  ({ key, label: 'What else is good to know?', text, source: 'you' as const });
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
  expect(done.approvedAt).toBe(NOW.toISOString());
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
    const { deps, labels } = plan.deps([CHANGE_FACT, openAt(2), CHANGE_FACT, at('price'), 'skip',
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
      ['15%', '3', '5', 'CA$1,000.00', 'CA$1,500.00', 'CA$130.00', 'CA$450.00', 'CA$5,000.00', 'CA$80.00']);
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

describe('a photo that is refused after the questions', () => {
  const refused = () => new PhotoRefusedError('NOT ACCEPTED');

  test('is asked for again, and the plan goes on with its work', async () => {
    const plan = await planAt({ ...oldWork(), step: 'ads', ads: undefined, captions: undefined, issues: undefined });
    const small = join(plan.root, 'small.jpg');
    await writeFile(small, JPEG);
    const { deps, ui, model, labels } = plan.deps(['skip', small], { ...replies(), ads: [refused(), ADS] });
    const done = await runFlow(plan.state, deps);
    expect(done.step).toBe('done');
    expect(ui.text).toContain('NOT ACCEPTED');
    expect(getFact(done.facts, 'photo')?.text).toBe('photo.jpg');
    expect(labels().slice(0, 3)).toEqual(['ads', 'ads', 'captions']);
    expect(model.calls[1]!.images![0]!.mediaType).toBe('image/jpeg');
  });

  test('lets the owner stop, and nothing is lost', async () => {
    const plan = await planAt({ ...oldWork(), step: 'ads', ads: undefined, captions: undefined, issues: undefined });
    await expect(runFlow(plan.state, plan.deps([], { ads: [refused()] }).deps)).rejects.toThrow(StoppedError);
    expect(await plan.saved()).toEqual(JSON.parse(JSON.stringify(plan.state)));
  });

  test('works for fix-image too', async () => {
    const plan = await planAt({ ...oldWork(), step: 'done' });
    const small = join(plan.root, 'small.jpg');
    await writeFile(small, JPEG);
    const { deps, ui } = plan.deps([small], { 'fix-image': [refused(), { scene: 'A quiet lake.' }], claims: [CLEAN] });
    expect(await main(['fix-image', ID, 'single-1', 'dark'], deps)).toBe(0);
    expect(ui.text).toContain('A quiet lake.');
    const saved = await plan.saved();
    expect([getFact(saved.facts, 'photo')?.text, saved.ads![0]!.scene]).toEqual(['photo.jpg', 'A quiet lake.']);
  });
});

test('a new product says that the photo and the other answers stay', async () => {
  const NOTE = 'If this is a different product, also change the photo and your other answers, or start a new plan.';
  for (const [key, answers, says] of [['product', ['Canvas bag'], true], ['product', ['Leather bag'], false],
    ['location', ['Riverton'], false]] as const) {
    const plan = await planAt({ ...oldWork(), step: 'approval' });
    const { deps, ui } = plan.deps([at(key), ...answers]);
    await changeFact(plan.state, deps);
    expect(ui.text.includes(NOTE)).toBe(says);
  }
});

describe('changing who pays for delivery', () => {
  const searched = { 'search-competitors': [{}], 'search-worries': [{}], 'search-events': [{}],
    'search-ad_costs': [{}], 'search-product': [{}] };

  test.each([['60', '$60.00'], ['skip', undefined]])(
    'to the customer: the old cost is gone, and the charge is asked (%s)', async (typed, text) => {
      const plan = await planAt({ ...oldWork(), step: 'approval' });
      const changed = await changeFact(plan.state, plan.deps([at('deliveryPaidBy'), 0]).deps);
      expect(getFact(changed.facts, 'deliveryCost')).toBeUndefined();
      const { deps, ui, model } = plan.deps([typed, APPROVE],
        { ...replies(), 'research-question': [{ question: 'Which size fits?' }] }, searched);
      const done = await runFlow({ ...changed, intakeDone: true }, deps);
      expect(ui.asked[0]).toContain('What do you charge the customer for delivery?');
      expect(getFact(done.facts, 'deliveryCost')?.text).toBe(text);
      await runResearch({ ...done, research: undefined }, deps);
      expect(model.searches.length).toBeGreaterThan(3);
      const sent = [...model.calls, ...model.searches].map(({ prompt }) => prompt);
      for (const prompt of sent) expect(prompt).not.toContain('$80.00');
      expect(sent.some((prompt) => prompt.includes('Delivery charge the customer pays'))).toBe(text !== undefined);
    });

  test('to the shop: the old charge is not used as its cost', async () => {
    const facts = factsWith({ deliveryPaidBy: { text: 'customer' }, deliveryCost: { text: '$60.00', value: 6000 } });
    const plan = await planAt({ facts, ...oldWork(), step: 'approval' });
    const { deps, ui, model } = plan.deps([CHANGE_FACT, at('deliveryPaidBy'), 1, '80', APPROVE], replies());
    const done = await runFlow(plan.state, deps);
    expect(ui.asked.join('\n')).toContain('What does it cost to deliver one order?');
    expect(done.strategy!.numbers.breakEven).toBe(38000);
    for (const { prompt } of model.calls) expect(prompt).not.toContain('$60.00');
  });
});

describe('a number in a question', () => {
  const asked = (label: string) => [...FACTS, { key: 'extra:1', label, text: 'Real leather', source: 'you' as const }];

  test('that is private reaches no search and no request for the ads, also in an older plan', async () => {
    const plan = await planAt({ facts: asked('You spend 450 on each bag. What makes it special?'), step: 'research' });
    const { deps, model } = plan.deps([APPROVE],
      { ...replies(), 'research-question': [{ question: 'Which size fits?' }] },
      { 'search-competitors': [{}], 'search-worries': [{}], 'search-events': [{}], 'search-ad_costs': [{}],
        'search-product': [{}] });
    await runFlow(plan.state, deps);
    expect(model.searches).toHaveLength(5);
    for (const { prompt } of [...model.calls.filter(({ label }) => label !== 'review'), ...model.searches]) {
      expect(prompt).not.toMatch(/450|Real leather/);
    }
  });

  test('that is the old price leads to a new question after a price change', async () => {
    const facts = asked('Why do people pay 1000 for it?');
    for (const [answers, text] of [[[0], 'Real leather'], [[1, 'Full-grain leather'], 'Full-grain leather']] as const) {
      const plan = await planAt({ facts });
      const { deps, ui, model } = plan.deps([CHANGE_FACT, at('price'), '1200', ...answers, APPROVE], twice());
      const done = await runFlow(plan.state, deps);
      expect(ui.asked.join('\n')).toMatch(/price or currency is new.*Why do people pay 1000/);
      expect(getFact(done.facts, 'extra:1')?.text).toBe(text);
      // The old price stands in the question, so the answer cannot be sent with it.
      expect(ui.text).toContain('That answer now stays out of the ads');
      expect(model.calls.find(({ label }) => label === 'ads')!.prompt).not.toMatch(/pay 1000/);
    }
  });
});

describe('answers that are still open', () => {
  test('a skipped goal can be changed at approval', async () => {
    const plan = await planAt({ ...oldWork(), step: 'approval', skipped: ['goal', 'Who sews it?'] });
    const { deps, ui } = plan.deps([CHANGE_FACT, openAt(0), 1, APPROVE], replies());
    const menus: string[][] = [];
    const chooseOr = ui.chooseOr.bind(ui);
    ui.chooseOr = (question, options, other) => { menus.push(options); return chooseOr(question, options, other); };
    const done = await runFlow(plan.state, deps);
    expect(menus[1]).toContain('Goal: not answered, the plan aims for orders');
    expect(menus[1]!.filter((one) => one.includes('not answered'))).toHaveLength(2);
    expect(ui.asked).toContain('What should this campaign do first of all?');
    expect(getFact(done.facts, 'goal')).toMatchObject({ text: 'messages', source: 'you' });
    expect(done.skipped).toEqual(['Who sews it?']);
    expect(done.strategy!.campaigns[0]!.choice).toEqual(playbooks.objectives.messages.whatsapp);
  });

  test('past results given at approval replace the cost estimate', async () => {
    const plan = await planAt({ ...oldWork(), step: 'approval', skipped: ['pastSpend', 'pastOrders'] });
    const { deps } = plan.deps([CHANGE_FACT, openAt(1), '1,400', '4', APPROVE], replies());
    const done = await runFlow(plan.state, deps);
    expect(done.strategy!.numbers).toEqual(numbersOf(done.facts));
    expect(done.strategy!.numbers.expected).toEqual({ low: 35000, high: 35000, source: 'calculated', basis: 'past' });
    expect(done.skipped).toEqual([]);
  });

  test('lists only what would change something, and skip leaves it open', async () => {
    const facts = [...factsWith({ resalable: undefined, deliveryPaidBy: { text: 'customer' }, deliveryCost: undefined }),
      { key: 'pastSpend', label: 'Spent on past ads', text: '$0.00', value: 0, source: 'you' as const }];
    const plan = await planAt({ ...oldWork(), facts });
    const { deps, ui } = plan.deps([openAt(0, facts), 'skip']);
    let menu: string[] = [];
    const choose = ui.choose.bind(ui);
    ui.choose = (question, options) => { menu = options; return choose(question, options); };
    expect(await changeFact(plan.state, deps)).toBe(plan.state);
    expect(menu.slice(facts.length)).toEqual(['Delivery charge the customer pays: not answered',
      'Returned products can be sold again: not answered, the plan assumes they can',
      'Goal: not answered, the plan aims for orders', 'None of them']);
  });
});

describe('public answers with a number, after a new price or currency', () => {
  const facts = [...FACTS, extraFact('extra:1', 'Only $1000 this week'), extraFact('extra:2', 'Fits a 15 inch laptop'),
    extraFact('extra:3', 'Two for ১৯০০'), { ...extraFact('extra:4', 'Supplier wants 300'), private: true },
    extraFact('extra:5', 'Mothers love it')];

  test('are confirmed, corrected or removed before anything is written', async () => {
    const plan = await planAt({ facts });
    const first = plan.deps([CHANGE_FACT, at('price', facts), '1200', 1, 'skip', 1, 'Only $1200 this week', 0, 0], twice());
    await expect(runFlow(plan.state, first.deps)).rejects.toThrow(StoppedError);
    expect(first.labels()).toEqual(['buyers', 'review', 'strategy']);
    const second = plan.deps(['skip', 2], replies());
    await expect(runFlow(await plan.saved(), second.deps)).rejects.toThrow(StoppedError);
    expect(second.ui.asked.join()).toContain('Two for ১৯০০');
    expect(second.ui.asked.join()).not.toContain('laptop');
    const saved = await plan.saved();
    expect(saved.step).toBe('approval');
    expect(saved.facts.filter(({ key }) => key.startsWith('extra:')).map(({ text, private: hidden }) => [text, hidden]))
      .toEqual([['Only $1200 this week', undefined], ['Fits a 15 inch laptop', undefined],
        ['Supplier wants 300', true], ['Mothers love it', undefined]]);
  });

  test('a product with a number can be corrected but not removed', async () => {
    const plan = await planAt({ facts: factsWith({ product: { text: '2 bags for $1000' } }) });
    const { deps, ui } = plan.deps([CHANGE_FACT, at('price'), '1200', 1, '2 bags for $1200', 0], twice());
    const options: string[][] = [];
    const chooseOr = ui.chooseOr.bind(ui);
    ui.chooseOr = (question, list, other) => { options.push(list); return chooseOr(question, list, other); };
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(getFact((await plan.saved()).facts, 'product')?.text).toBe('2 bags for $1200');
    expect(options.find((list) => list[0]!.includes('still right'))).toHaveLength(2);
  });

  test('are left alone after any other change', async () => {
    const plan = await planAt({ facts });
    const { deps } = plan.deps([CHANGE_FACT, at('budget', facts), '4500'], twice());
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect((await plan.saved()).step).toBe('approval');
  });
});

test('names the strategy request that a changed fact drops, also after a stop', async () => {
  const plan = await planAt({ ...oldWork(), step: 'approval' });
  const first = plan.deps([CHANGE_STRATEGY, 'Aim at students', CHANGE_FACT, at('price'), '1200'],
    { strategy: [strategyReply()], buyers: [new ProviderError('offline')] });
  await expect(runFlow(plan.state, first.deps)).rejects.toThrow('offline');
  expect(first.ui.text).toContain('"Aim at students"');
  const second = plan.deps([CHANGE_STRATEGY, 'Aim at students again'],
    { ...replies(), strategy: [strategyReply(), strategyReply()] });
  await expect(runFlow(await plan.saved(), second.deps)).rejects.toThrow(StoppedError);
  expect(second.model.calls.find(({ label }) => label === 'strategy')!.prompt).not.toContain('students');
  expect(second.ui.said.filter((one) => one.includes('"Aim at students"'))).toHaveLength(1);
});

test('a plan at approval without a strategy goes back to the review', async () => {
  const plan = await planAt({ step: 'approval' });
  const { deps, labels } = plan.deps([], replies());
  await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
  expect(labels()).toEqual(['buyers', 'review', 'strategy']);
  expect((await plan.saved()).strategy).toBeDefined();
});

test('a failed offer review does not ask for the buyers again, unless a fact changes', async () => {
  const plan = await planAt();
  const first = plan.deps([], { ...replies(), review: [new ProviderError('offline')] });
  await expect(runFlow(plan.state, first.deps)).rejects.toThrow('offline');
  const second = plan.deps([], replies());
  await expect(runFlow(await plan.saved(), second.deps)).rejects.toThrow(StoppedError);
  expect(second.labels()).toEqual(['review', 'strategy']);
  const saved = await plan.saved();
  expect(saved.review).toMatchObject({ ...BUYERS, ...REVIEW });
  expect(saved.buyersFound).toBeUndefined();
  const changed = await changeFact({ ...plan.state, buyersFound: BUYERS }, plan.deps([at('price'), '1200']).deps);
  expect(changed.buyersFound).toBeUndefined();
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
    checks: ['claims'], posts: [], done: [],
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

describe('plan.md', () => {
  const picture = () => ({ 'fix-image': [{ scene: 'A bright kitchen.' }], claims: [CLEAN] });
  const files = async (plan: Awaited<ReturnType<typeof planAt>>) =>
    (await readdir(plan.store.dir(ID))).filter((name) => name.endsWith('.md')).sort();

  test('keeps the notes of the owner in a copy before it is written again', async () => {
    const plan = await planAt({ ...oldWork(), step: 'done' });
    await runFlow(plan.state, plan.deps([]).deps);
    const first = await fixImage(await plan.saved(), plan.deps([], picture()).deps, 'single-1', 'dark');
    expect(await files(plan)).toEqual(['plan.md']);

    let state = first;
    for (const number of [1, 2]) {
      await writeFile(plan.store.planFile(ID), `my notes ${number}`);
      const { deps, ui } = plan.deps([], picture());
      state = await fixImage(state, deps, 'single-1', 'dark');
      expect(ui.said.filter((one) => one.includes(`plan-old-${number}.md`))).toHaveLength(1);
      expect(await readFile(join(plan.store.dir(ID), `plan-old-${number}.md`), 'utf8')).toBe(`my notes ${number}`);
    }
    expect(await files(plan)).toEqual(['plan-old-1.md', 'plan-old-2.md', 'plan.md']);
    expect(await readFile(plan.store.planFile(ID), 'utf8')).toContain('A bright kitchen.');
  });

  test.each(['fix-image', 'the last step'])('is written on resume when writing failed in %s', async (where) => {
    const fixing = where === 'fix-image';
    const plan = await planAt({ ...oldWork(), step: fixing ? 'done' : 'checks' });
    if (fixing) await writeFile(plan.store.planFile(ID), 'my notes');
    const first = plan.deps([], picture());
    const full = { ...plan.store, writePlan: () => Promise.reject(new Error('disk full')) };
    const deps = { ...first.deps, store: full };
    await expect(fixing ? fixImage(plan.state, deps, 'single-1', 'dark') : runFlow(plan.state, deps))
      .rejects.toThrow('disk full');
    const saved = await plan.saved();
    expect(saved).toMatchObject({ step: 'done', planUnwritten: true });

    const again = plan.deps([]);
    const done = await runFlow(saved, again.deps);
    expect(again.labels()).toEqual([]);
    expect(done.planUnwritten).toBeUndefined();
    expect((await plan.saved()).planUnwritten).toBeUndefined();
    expect(await readFile(plan.store.planFile(ID), 'utf8')).toContain(fixing ? 'A bright kitchen.' : '# Leather bag');
    if (fixing) expect(await readFile(join(plan.store.dir(ID), 'plan-old-1.md'), 'utf8')).toBe('my notes');
    else expect(await files(plan)).toEqual(['plan.md']);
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
