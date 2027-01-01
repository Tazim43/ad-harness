import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Deps } from '../src/deps.js';
import type { Fact, Source } from '../src/facts.js';
import { buildImagePrompt, FIXED_IMAGE_TEXT } from '../src/image-prompt.js';
import { FakeModel } from '../src/models/fake.js';
import { BadOutputError, type ModelRequest } from '../src/models/types.js';
import { PhotoError } from '../src/photo.js';
import { loadPlaybooks, type Playbooks } from '../src/playbooks.js';
import { filePlanStore, type PlanState, type PlanStore } from '../src/state.js';
import { languagesOf, rewriteAd, writeAds, type Ad, type Issue } from '../src/steps/ads.js';
import { rewriteCaption, writeCaptions, type Caption } from '../src/steps/captions.js';
import { calculateNumbers } from '../src/steps/review.js';
import type { Stage, StageName } from '../src/structure.js';
import { ScriptedUi } from '../src/ui.js';

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);

let playbooks: Playbooks;
let dir: string;
let store: PlanStore;
beforeAll(async () => { playbooks = await loadPlaybooks('playbooks'); });
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ads-'));
  store = filePlanStore(dir);
  await mkdir(store.dir(ID));
  await writeFile(join(store.dir(ID), 'photo.png'), png);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const ID = '2027-01-02-abcd';
const fact = (key: string, text: string, value?: number, source: Source = 'you'): Fact =>
  ({ key, label: key, text, source, ...(value !== undefined && { value }) });

// Margin 550, break-even 380. The budget is large enough for three stages.
const FACTS: Fact[] = [
  fact('product', 'Leather bag'), fact('photo', 'photo.png'), fact('currency', 'USD'),
  fact('price', '$1,000.00', 100000), fact('productCost', '$450.00', 45000),
  fact('budget', '$18,000.00', 1800000), fact('deliveryCost', '$80.00', 8000),
  fact('deliveryPaidBy', 'seller'), fact('returnRate', '15%', 1500),
  fact('returnCost', '$130.00', 13000), fact('location', 'Springfield'),
  fact('channel', 'whatsapp'), fact('adLanguage', 'english'),
  { ...fact('extra:1', 'Has a zip pocket inside'), label: 'What do buyers like?' },
];
const withFacts = (...changed: Fact[]) =>
  [...FACTS.filter((old) => !changed.some(({ key }) => key === old.key)), ...changed];

function stateWith(facts = FACTS, more: Partial<PlanState> = {}): PlanState {
  const numbers = calculateNumbers(facts, playbooks);
  if (numbers === 'need_cost_ceiling') throw new Error('no numbers');
  return {
    version: 1, id: ID, createdAt: '2027-01-02T12:00:00.000Z', step: 'ads',
    idea: 'SECRET-IDEA leather bags', facts, optionalRounds: 0, intakeDone: true, acceptedLoss: false,
    review: {
      buyers: [{ who: 'Office workers', why: 'They carry a laptop' }],
      objections: [{ objection: 'Is it strong?', answer: 'SECRET-ANSWER' }],
      concerns: ['SECRET-CONCERN'], warnings: ['SECRET-WARNING'],
    },
    strategy: {
      numbers, winnerRule: 'SECRET-RULE',
      campaigns: numbers.stages.map(({ name }) => ({
        stage: name, why: 'SECRET-WHY',
        choice: structuredClone(playbooks.objectives.orders.whatsapp),
        audience: { description: 'Adults who carry work things', ageMin: 22, ageMax: 45, interests: [] },
      })),
    },
    ...more,
  };
}
const stageOf = (state: PlanState, name: StageName): Stage =>
  state.strategy!.numbers.stages.find((stage) => stage.name === name)!;

const BUTTON = 'Send WhatsApp message';
const adReply = (n: number, languages = ['english']) => ({
  customerType: `Customer ${n}`, angle: `Angle ${n}`,
  copy: languages.map((language) => ({ language, primaryText: `${language} text ${n}`, headline: `Head ${n}` })),
  callToAction: BUTTON, scene: `Scene ${n}. Upright 4:5 picture.`, factsUsed: ['price'],
});
const adsReply = (count: number, languages?: string[]) =>
  ({ ads: Array.from({ length: count }, (_, i) => adReply(i + 1, languages)) });
const ad = (id: string, more: Partial<Ad> = {}): Ad =>
  ({ id, stage: id.split('-')[0] as StageName, ...adReply(1), ...more }) as Ad;
const version = (language: string) => ({
  language, opening: `${language} opening`, body: 'Body', callToAction: 'Message us', hashtags: ['#bag'],
});
const captionReply = (adId: string, languages = ['english']) =>
  ({ adId, versions: languages.map(version), factsUsed: ['price'] });
const caption = (adId: string) => captionReply(adId) as Caption;
const issue = (adId: string, detail: string, part: Issue['part'] = 'ad'): Issue =>
  ({ adId, part, rule: 'number', detail });

function setup(replies: Record<string, unknown[]>) {
  const model = new FakeModel(replies);
  const deps: Deps = { model, ui: new ScriptedUi([]), playbooks, store, now: () => new Date() };
  return { model, deps };
}
const all = (call: ModelRequest<unknown> | undefined) => `${call!.system}\n${call!.prompt}`;

describe('buildImagePrompt', () => {
  const [first, ...others] = FIXED_IMAGE_TEXT.split(/(?<=\.) /);
  test.each([
    ['a plain scene', 'A wooden desk. Soft light.'],
    ['the text itself', `${FIXED_IMAGE_TEXT} A wooden desk. ${FIXED_IMAGE_TEXT}`],
    ['other case and spacing', `A desk. ${FIXED_IMAGE_TEXT.toUpperCase().replaceAll(' ', '\n ')}`],
    ['the text split around itself', `Use the attached ${FIXED_IMAGE_TEXT} product photo. ${others.join(' ')} A desk.`],
    ['one sentence of it', `A desk. ${first}`],
    ['nothing', '  '],
  ])('every image prompt contains the fixed text exactly once: %s', (_, scene) => {
    const prompt = buildImagePrompt(scene);
    expect(prompt.split(FIXED_IMAGE_TEXT)).toHaveLength(2);
    expect(prompt.toLowerCase().split('use the attached product photo')).toHaveLength(2);
    if (/desk/.test(scene)) expect(prompt).toMatch(/desk\./);
  });
});

test('languagesOf reads the language choice', () => {
  const of = (choice: string) => languagesOf([fact('adLanguage', choice)]);
  expect([of('bangla'), of('english'), of('both')])
    .toEqual([['bangla'], ['english'], ['bangla', 'english']]);
  expect(() => languagesOf([])).toThrow(/adLanguage/);
});

describe('writeAds', () => {
  const write = async (state: PlanState, name: StageName = 'test', replies?: unknown[]) => {
    const stage = stageOf(state, name);
    const { model, deps } = setup({ ads: replies ?? [adsReply(stage.newAds)] });
    const ads = await writeAds(deps, state, stage);
    return { ads, model, prompt: model.calls[0]!.prompt, system: model.calls[0]!.system };
  };

  test('code gives the ids and the stage', async () => {
    const { ads } = await write(stateWith());
    expect(ads.map(({ id, stage }) => [id, stage])).toEqual(
      [1, 2, 3, 4, 5].map((n) => [`test-${n}`, 'test']));
  });

  test('the photo is sent with the ads request', async () => {
    const { model } = await write(stateWith());
    expect(model.calls[0]!.images).toEqual([{ mediaType: 'image/png', base64: png.toString('base64') }]);
  });

  test('says so when the photo is gone', async () => {
    await rm(join(store.dir(ID), 'photo.png'));
    await expect(write(stateWith())).rejects.toThrow(PhotoError);
  });

  test('asks for exactly newAds ads', async () => {
    const { ads, model, prompt } = await write(stateWith(), 'test', [adsReply(4), adsReply(6), adsReply(5)]);
    expect(prompt).toContain('exactly 5 ads');
    expect(model.calls).toHaveLength(3);
    expect(model.calls[1]!.prompt).toContain('There must be exactly 5 ads');
    expect(ads).toHaveLength(5);
  });

  test.each([
    ['a missing language', adsReply(5, ['bangla'])],
    ['the same language twice', adsReply(5, ['bangla', 'bangla'])],
    ['a button that is not allowed', { ads: adsReply(5, ['bangla', 'english']).ads.map((one) => ({ ...one, callToAction: 'Buy' })) }],
  ])('tries again after %s', async (_, bad) => {
    const good = adsReply(5, ['english', 'bangla']);
    const { ads, model } = await write(stateWith(withFacts(fact('adLanguage', 'both'))), 'test', [bad, good]);
    expect(model.calls).toHaveLength(2);
    expect(ads[0]!.copy.map(({ language }) => language)).toEqual(['bangla', 'english']);
  });

  test('gives up after three bad answers', async () => {
    await expect(write(stateWith(), 'test', [adsReply(1), adsReply(1), adsReply(1)]))
      .rejects.toThrow(BadOutputError);
  });

  test('states the limits, the allowed buttons and the fact keys', async () => {
    const { prompt } = await write(stateWith());
    expect(prompt).toContain(`at most ${playbooks.limits.primaryText} characters`);
    expect(prompt).toContain(`headline at most ${playbooks.limits.headline}`);
    expect(prompt).toContain(`"${BUTTON}"`);
    expect(prompt).toContain('"key": "extra:1"');
    expect(prompt).toContain('Adults who carry work things');
  });

  test('later stages know the angles already used', async () => {
    const ads = [ad('test-1', { angle: 'Fits a laptop' }), ad('scale-1', { angle: 'A gift' }),
      ad('warm-1', { angle: 'Old warm angle' })];
    const state = stateWith(FACTS, { ads });
    const warm = (await write(state, 'warm')).prompt;
    expect(warm).toContain('Fits a laptop');
    expect(warm).toContain('A gift');
    expect(warm).not.toContain('Old warm angle');
    expect(warm).toContain('already showed interest');
    const scale = (await write(state, 'scale')).prompt;
    expect(scale).toContain('Fits a laptop');
    expect(scale).not.toContain('A gift');
    expect(scale).toContain('fresh variations');
    expect((await write(state)).prompt).not.toContain('already use these angles');
  });

  test('photo details guide the scene only', async () => {
    const seen = fact('extra:2', 'Brown with a brass buckle', undefined, 'photo');
    const { prompt } = await write(stateWith(withFacts(seen)));
    const block = prompt.slice(prompt.indexOf('<data name="photo details, not for ad text">'));
    expect(block).toContain('Brown with a brass buckle');
    expect(prompt.split('Brown with a brass buckle')).toHaveLength(2);
  });
});

describe('private facts', () => {
  const secret: Fact = { ...fact('extra:9', 'My supplier charges 77'), private: true };
  const leaky = (facts: Fact[], text: string) => {
    const state = stateWith(facts);
    state.review!.buyers.push({ who: 'Leaky buyer', why: text });
    state.review!.objections.push({ objection: `Leaky worry ${text}`, answer: '' });
    for (const campaign of state.strategy!.campaigns) campaign.audience.description = `Leaky audience ${text}`;
    return state;
  };
  const prompts = async (state: PlanState) => {
    const { model, deps } = setup({ ads: [adsReply(5)], captions: [{ captions: [captionReply('test-1')] }] });
    await writeAds(deps, state, stageOf(state, 'test'));
    await writeCaptions(deps, state, [ad('test-1')]);
    return model.calls.map(all);
  };

  test.each([
    ['product cost', withFacts(fact('margin', '$550.00', 55000))],
    ['margin only', [...FACTS.filter(({ key }) => key !== 'productCost'), fact('margin', '$550.00', 55000)]],
    ['product cost only', FACTS],
  ])('private numbers never reach the ad writer: %s', async (_, facts) => {
    for (const text of ['costs 450 to make', '৪৫০ টাকা খরচ', 'leaves ৫৫০', 'keeps $550.00', '450,550']) {
      for (const prompt of await prompts(leaky(facts, text))) {
        expect(prompt).not.toMatch(/450|550|৪৫০|৫৫০|Leaky/);
        expect(prompt).toContain('Office workers');
      }
    }
  });

  test.each(['break-even 380', 'budget 18,000', 'বাজেট ১৮,০০০', 'বাজেট ১৮০০০', '15% come back', 'supplier 77'])(
    'leaves out an item that says "%s"', async (text) => {
      for (const prompt of await prompts(leaky(withFacts(secret), text))) {
        expect(prompt).not.toContain('Leaky');
        expect(prompt).not.toContain('supplier');
      }
    });

  test('keeps items whose numbers are not private', async () => {
    const [ads] = await prompts(leaky(FACTS, 'carries a 14 inch laptop for $1,000'));
    expect(ads).toContain('Leaky buyer');
    expect(ads).toContain('Leaky worry');
    expect(ads).toContain('Leaky audience');
  });

  test('a number from the first message that is no public fact is private', async () => {
    const state = { ...leaky(FACTS, 'bought at 333'), idea: 'I buy at ৩৩৩' };
    for (const prompt of await prompts(state)) expect(prompt).not.toContain('Leaky');
  });

  test('a question that names a private number is left out, but its answer stays', async () => {
    const extra = { ...fact('extra:2', 'Sewn by hand'), label: 'What is special at a cost of 450?' };
    for (const prompt of await prompts(stateWith(withFacts(extra)))) {
      expect(prompt).not.toContain('450');
      expect(prompt).toContain('Sewn by hand');
    }
  });

  test('the idea, warnings, concerns, answers and reasons are never passed', async () => {
    for (const prompt of await prompts(stateWith())) expect(prompt).not.toContain('SECRET');
  });

  test('a rewrite takes private numbers out and keeps public numbers and image shapes', async () => {
    // Four past orders must not spoil the shape 4:5, and a budget like the price must not hide it.
    const state = stateWith(withFacts(
      fact('pastSpend', '$1,000.00', 100000), fact('pastOrders', '4', 4)));
    const bad = ad('test-1', {
      copy: [{ language: 'english', primaryText: 'Costs us ৪৫০, yours for 1,000', headline: 'Bag' }] });
    const { model, deps } = setup({ 'rewrite-ad': [adReply(1)], 'rewrite-caption': [captionReply('test-1')] });
    await rewriteAd(deps, { ...state, ads: [bad] }, bad, [issue('test-1', 'The real cost is 450, not 1000')]);
    await rewriteCaption(deps, { ...state, ads: [bad] },
      { ...caption('test-1'), versions: [{ ...caption('test-1').versions[0]!, body: 'Cost 450' }] },
      [issue('test-1', 'Remove 450', 'caption')]);
    for (const call of model.calls) expect(all(call)).not.toMatch(/450|৪৫০/);
    expect(model.calls[0]!.prompt).toContain('Costs us [number removed], yours for 1,000');
    expect(model.calls[0]!.prompt).toContain('The real cost is [number removed], not 1000');
    expect(model.calls[0]!.prompt).toContain('Upright 4:5 picture');
  });
});

describe('writeCaptions', () => {
  const ads = [ad('test-1'), ad('test-2')];

  test('both languages give two copies per ad and two versions per caption', async () => {
    const state = stateWith(withFacts(fact('adLanguage', 'both')));
    const both = ['bangla', 'english'];
    const { model, deps } = setup({
      ads: [adsReply(5, both)], captions: [{ captions: [captionReply('test-1', both)] }] });
    const written = await writeAds(deps, state, stageOf(state, 'test'));
    expect(written.every(({ copy }) => copy.length === 2)).toBe(true);
    const [only] = await writeCaptions(deps, state, written.slice(0, 1));
    expect(only!.versions.map(({ language }) => language)).toEqual(both);
    for (const { system } of model.calls) {
      expect(system).toContain('not like a translation');
      expect(system).toContain('Never translate one version into the other');
    }
  });

  test('gives one caption for each ad, in order, and says not to repeat the ad', async () => {
    const { model, deps } = setup({ captions: [
      { captions: [captionReply('test-1')] },
      { captions: [captionReply('test-1'), captionReply('test-1')] },
      { captions: [captionReply('test-1'), captionReply('other-1')] },
    ] });
    await expect(writeCaptions(deps, stateWith(), ads)).rejects.toThrow(BadOutputError);
    expect(model.calls).toHaveLength(3);

    const good = setup({ captions: [{ captions: [captionReply('test-2'), captionReply('test-1')] }] });
    const captions = await writeCaptions(good.deps, stateWith(), ads);
    expect(captions.map(({ adId }) => adId)).toEqual(['test-1', 'test-2']);
    const { prompt } = good.model.calls[0]!;
    expect(prompt).toContain('does not repeat the ad text');
    expect(prompt).toContain('english text 1');
    expect(prompt).toContain(`at most ${playbooks.limits.caption} characters`);
  });

  test('asks nothing when there are no ads', async () => {
    const { model, deps } = setup({});
    expect(await writeCaptions(deps, stateWith(), [])).toEqual([]);
    expect(model.calls).toEqual([]);
  });
});

describe('rewrites', () => {
  test('a rewrite keeps id and stage, and its prompt contains the issue details', async () => {
    const old = ad('scale-2');
    const other = ad('test-1', { angle: 'Fits a laptop' });
    const { model, deps } = setup({ 'rewrite-ad': [{ ...adReply(7), id: 'x', stage: 'warm' }] });
    const fixed = await rewriteAd(deps, stateWith(FACTS, { ads: [other, old] }), old,
      [issue('scale-2', 'The headline is too long')]);
    expect(fixed).toEqual({ id: 'scale-2', stage: 'scale', ...adReply(7) });
    const { prompt, images } = model.calls[0]!;
    expect(prompt).toContain('The headline is too long');
    expect(prompt).toContain('Copy everything else exactly as it was');
    expect(prompt).toContain('Fits a laptop');
    expect(images).toHaveLength(1);
  });

  test('a rewritten caption stays with its ad', async () => {
    const { model, deps } = setup({ 'rewrite-caption': [captionReply('other-9')] });
    const fixed = await rewriteCaption(deps, stateWith(FACTS, { ads: [ad('test-1')] }), caption('test-1'),
      [issue('test-1', 'The body makes a claim', 'caption')]);
    expect(fixed.adId).toBe('test-1');
    expect(model.calls[0]!.prompt).toContain('The body makes a claim');
    expect(model.calls[0]!.prompt).toContain('Copy everything else exactly as it was');
  });
});

describe('saved plans', () => {
  test('keeps ads, captions and issues, and still loads a plan without them', async () => {
    const old = stateWith();
    await store.save(old);
    expect(await store.load(ID)).toEqual(old);
    const full = { ...old, ads: [ad('test-1')], captions: [caption('test-1')], issues: [issue('test-1', 'x')] };
    await store.save(full);
    expect(await store.load(ID)).toEqual(full);
  });

  test.each([
    ['ads', { ...ad('test-1'), surprise: 1 }], ['ads', { ...ad('test-1'), stage: 'other' }],
    ['captions', { ...caption('test-1'), versions: [{ language: 'french' }] }],
    ['issues', { ...issue('test-1', 'x'), part: 'other' }],
  ])('refuses a damaged entry in %s', async (field, entry) => {
    const file = join(store.dir(ID), 'state.json');
    await store.save(stateWith());
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), [field]: [entry] }));
    await expect(store.load(ID)).rejects.toThrow(/damaged/);
  });
});
