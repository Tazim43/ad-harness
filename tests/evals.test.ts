import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  chooseSamples, countingModel, main, mostCalls, runSample, saidYes, usualCalls, workOf,
} from '../evals/run.js';
import { buildState, loadSamples, SAMPLES_DIR, type Sample } from '../evals/samples.js';
import { getFact } from '../src/facts.js';
import type { ModelProvider, ModelRequest, SearchRequest } from '../src/models/types.js';
import { MAX_SEARCHES, TOPICS } from '../src/research.js';
import { PlanStateSchema, type PlanState } from '../src/state.js';
import { PURPOSES } from '../src/steps/posts.js';
import { calculateNumbers, type Numbers } from '../src/steps/review.js';
import { ScriptedUi } from '../src/ui.js';
import { PNG, playbooks } from './plan-fixtures.js';

const samples = await loadSamples(SAMPLES_DIR);

const folders: string[] = [];
async function folder() {
  const made = await mkdtemp(join(tmpdir(), 'eval-'));
  folders.push(made);
  return made;
}
afterEach(async () => {
  for (const made of folders.splice(0)) await rm(made, { recursive: true, force: true });
});

const base: PlanState = {
  version: 1, id: '2027-01-02-abcd', createdAt: '2027-01-02T12:00:00.000Z', step: 'intake',
  idea: '', facts: [], optionalRounds: 0, intakeDone: false, acceptedLoss: false,
};
const numbersOf = (sample: Sample) =>
  calculateNumbers(buildState(sample, base).facts, playbooks) as Numbers;

const daily = (sample: Sample): Sample => ({ ...sample, facts: { ...sample.facts, postsPerWeek: '7' } });

// The stages have at most 5 ads, and the samples need at most 5 new posts, numbered from 1.
const ANGLES = ['Work', 'Gift', 'Travel', 'Home', 'Study', 'Garden'];
const BANGLA = ['অফিস', 'উপহার', 'ভ্রমণ', 'বাড়ি', 'পড়াশোনা', 'বাগান'];

/** Answers every request of one sample with something that passes the checks. */
function preparedModel(sample: Sample): ModelProvider & { calls: (ModelRequest<unknown> | SearchRequest)[] } {
  const state = buildState(sample, base);
  const { stages } = numbersOf(sample);
  const goal = (getFact(state.facts, 'goal')?.text ?? 'orders') as 'orders';
  const channel = getFact(state.facts, 'channel')!.text as 'phone';
  const button = playbooks.objectives[goal][channel].callToActions[0]!;
  const wanted = getFact(state.facts, 'adLanguage')!.text;
  const languages = wanted === 'both' ? ['bangla', 'english'] : [wanted];
  const written: string[] = [];
  let next = 0;
  const ad = (stage: number, index: number) => {
    const word = `${ANGLES[index]} ${stage}`;
    const bangla = `${BANGLA[index]} ${['এক', 'দুই', 'তিন'][stage]}`;
    return {
      customerType: `Buyers ${word}`, angle: word, callToAction: button, factsUsed: ['product'],
      scene: `A table for ${word}. Upright 4:5.`,
      copy: languages.map((language) => (language === 'bangla'
        ? { language, primaryText: `${bangla} এর জন্য দেখুন।`, headline: `${bangla} এর জন্য` }
        : { language, primaryText: `Made for ${word.replace(/ \d/, '')} days, part ${'i'.repeat(stage + 1)}.`,
          headline: `For ${word.replace(/ \d/, '')} ${'i'.repeat(stage + 1)}` })),
    };
  };
  const caption = (adId: string) => ({
    adId, factsUsed: [], versions: languages.map((language) => (language === 'bangla'
      ? { language, opening: 'কেমন আছেন?', body: 'সহজে বেছে নিন।', callToAction: 'আমাদের জানান।', hashtags: [] }
      : { language, opening: 'Looking around?', body: 'Have a calm look.', callToAction: 'Tell us.', hashtags: [] })),
  });
  const calls: (ModelRequest<unknown> | SearchRequest)[] = [];
  const url = 'https://made-up.example/';
  return {
    name: 'fake',
    calls,
    async search(req) {
      calls.push(req);
      return { text: 'A made-up point.', sources: [{ title: 'Made up', url }], searchesUsed: req.maxSearches,
        passages: [{ text: 'A made-up point.', urls: [url] }], complete: true };
    },
    async generate<T>(req: ModelRequest<T>): Promise<unknown> {
      calls.push(req);
      switch (req.label) {
        case 'questions':
          return { done: false, questions: [{ field: 'extra', question: 'Who bought last?',
            why: 'It picks the buyer.', canAppearInAds: false }] };
        case 'research-question': return { question: 'What do buyers check first?' };
        case 'findings':
          return { findings: [{ summary: 'A made-up point.', passage: 1, link: url, eventDate: null }] };
        case 'buyers': return { buyers: [{ who: 'Neighbours', why: 'It is close by' }], objections: [] };
        case 'review': return { concerns: [] };
        case 'strategy':
          return { campaigns: stages.map(({ name }) => ({ stage: name, why: 'They fit.',
            audience: { description: 'Adults', ageMin: 20, ageMax: 50, interests: [] } })) };
        case 'ads': {
          const stage = next++;
          const ads = Array.from({ length: stages[stage]!.newAds }, (_, index) => ad(stage, index));
          written.length = 0;
          written.push(...ads.map((_, index) => `${stages[stage]!.name}-${index + 1}`));
          return { ads };
        }
        case 'captions': return { captions: written.map(caption) };
        case 'posts':
          return { posts: [...new Set(req.prompt.match(/\bpost-\d+/g))].map((id) => {
            const { adId: _, ...text } = caption(id);
            const place = id.replace('post-', 'place');
            return { id, purpose: PURPOSES[0], scene: `${place} ${place}a ${place}b.`, ...text,
              versions: text.versions.map((one) => ({ ...one,
                opening: `${(one.language === 'bangla' ? BANGLA : ANGLES)[Number(id.slice(5))]}?`,
                body: `${(one.language === 'bangla' ? BANGLA : ANGLES)[Number(id.slice(5))]}.` })) };
          }) };
        case 'claims': return { issues: [] };
        default: throw new Error(`No prepared answer for "${req.label}"`);
      }
    },
  };
}

describe('the samples', () => {
  test('there are six, from different kinds of shops', () => {
    expect(samples.map(({ name }) => name)).toEqual(
      ['clothing', 'handmade-gift', 'home-food', 'losing-offer', 'phone-stand', 'tiny-budget']);
  });

  test('each is marked as made up and builds a state that passes the real schema', () => {
    for (const sample of samples) {
      expect(sample.sample).toBe(true);
      expect(sample.note).toMatch(/made up/i);
      const state = buildState(sample, base);
      expect(PlanStateSchema.parse(state)).toEqual(state);
      expect(state).toMatchObject({ step: 'research', idea: sample.idea, intakeDone: true });
    }
  });

  test('cover two or more currencies, all three language choices and Bangla ideas', () => {
    const answers = (key: string) =>
      new Set(samples.map((sample) => getFact(buildState(sample, base).facts, key)!.text));
    expect(answers('currency').size).toBeGreaterThanOrEqual(2);
    expect(answers('adLanguage')).toEqual(new Set(['bangla', 'english', 'both']));
    expect(samples.some(({ idea }) => /\p{Script=Bengali}/u.test(idea))).toBe(true);
    // Bangla typed in English letters.
    expect(samples.find(({ name }) => name === 'home-food')!.idea).toMatch(/^[\x20-\x7e]*\bami\b[\x20-\x7e]*$/i);
  });

  test('only the losing sample accepts a loss, and only it needs to', () => {
    for (const sample of samples) {
      const losing = sample.name === 'losing-offer';
      expect(buildState(sample, base).acceptedLoss, sample.name).toBe(losing);
      expect(numbersOf(sample).breakEven <= 0, sample.name).toBe(losing);
    }
  });

  test('one wants no posts, and one needs new posts', () => {
    expect(samples.filter(({ facts }) => facts.postsPerWeek === '0').map(({ name }) => name)).toEqual(['tiny-budget']);
    expect(samples.filter((sample) => workOf(sample, playbooks).newPosts > 0).map(({ name }) => name))
      .toEqual(['home-food']);
  });

  test('the tiny budget sample has a tiny budget', () => {
    expect(numbersOf(samples.find(({ name }) => name === 'tiny-budget')!).warnings).toContain('tiny_budget');
  });

  test('a broken sample is refused with its file name', async () => {
    const dir = await folder();
    const good = { ...samples[0]!, name: undefined, dir: undefined };
    for (const broken of [
      { ...good, sample: false },
      { ...good, facts: { ...good.facts, budget: undefined } },
      { ...good, facts: { ...good.facts, price: 'a lot' } },
      { ...good, toldAtStart: ['goal'], facts: { ...good.facts, goal: undefined } },
    ]) {
      await writeFile(join(dir, 'bad.json'), JSON.stringify(broken));
      await expect(loadSamples(dir)).rejects.toThrow('bad.json');
    }
  });
});

describe('a run', () => {
  test.each(samples.map((sample) => [sample.name, sample] as const))(
    '%s runs through to plan.md', async (name, sample) => {
      const out = await folder();
      const model = preparedModel(sample);
      const { calls } = await runSample(sample, { model, playbooks, outDir: out, log: () => {} });
      const plan = await readFile(join(out, name, 'plan.md'), 'utf8');
      expect(plan).toContain('## Campaign 1 of');
      expect(plan).toContain('The checks found no problem');
      expect(await readFile(join(out, name, 'questions.md'), 'utf8')).toContain('Who bought last?');
      expect(calls).toBe(model.calls.length);
      expect(calls).toBeLessThanOrEqual(mostCalls(workOf(sample, playbooks)));
      expect(model.calls.filter((call) => 'maxSearches' in call)).toHaveLength(TOPICS.length);
      expect(plan).not.toContain('No web research was done');
      const work = workOf(sample, playbooks);
      // Nothing was rewritten, so the lower number on the screen is exact.
      expect(calls).toBe(usualCalls(work));
      const searches = model.calls.flatMap((call) => ('maxSearches' in call ? [call.maxSearches] : []));
      expect(searches.reduce((sum, one) => sum + one, 0)).toBeLessThanOrEqual(MAX_SEARCHES);
      expect(plan).toContain('## What I found on the web');
      expect(plan).toContain('## Calendar');
      expect(plan.includes('No normal posts were planned')).toBe(sample.facts.postsPerWeek === '0');
      expect(plan.match(/^### New post post-\d+:/gm) ?? []).toHaveLength(work.newPosts);
      // No photo in the sample, so none is sent.
      expect(model.calls.flatMap((call) => ('images' in call ? call.images ?? [] : []))).toEqual([]);
    });

  test('writes the new posts of a sample that needs them', async () => {
    const sample = daily(samples.find(({ name }) => name === 'handmade-gift')!);
    const out = await folder();
    const model = preparedModel(sample);
    const { calls } = await runSample(sample, { model, playbooks, outDir: out, log: () => {} });
    expect(model.calls.filter(({ label }) => label === 'posts')).toHaveLength(1);
    expect(calls).toBeLessThanOrEqual(mostCalls(workOf(sample, playbooks)));
    expect(await readFile(join(out, sample.name, 'plan.md'), 'utf8')).toContain('### New post post-4');
  });

  test('the first questions see only what the idea tells', async () => {
    const sample = samples.find(({ name }) => name === 'clothing')!;
    const model = preparedModel(sample);
    await runSample(sample, { model, playbooks, outDir: await folder(), log: () => {} });
    const first = model.calls[0]!;
    expect(first.label).toBe('questions');
    expect(first.prompt).not.toContain(getFact(buildState(sample, base).facts, 'budget')!.text);
  });

  test('a photo in a sample is sent with the ad requests', async () => {
    const dir = await folder();
    const original = samples[0]!;
    await writeFile(join(dir, 'item.png'), PNG);
    await writeFile(join(dir, 'with-photo.json'),
      JSON.stringify({ ...original, name: undefined, dir: undefined, photo: 'item.png' }));
    const [sample] = await loadSamples(dir);
    const model = preparedModel(sample!);
    await runSample(sample!, { model, playbooks, outDir: await folder(), log: () => {} });
    expect(model.calls.find(({ label }) => label === 'ads')).toMatchObject({ images: [{}] });
  });
});

describe('choosing and counting', () => {
  test('all samples, or one by its name', () => {
    expect(chooseSamples(samples, [])).toEqual(samples);
    expect(chooseSamples(samples, ['clothing']).map(({ name }) => name)).toEqual(['clothing']);
    expect(() => chooseSamples(samples, ['shoes'])).toThrow(/clothing, handmade-gift/);
    expect(() => chooseSamples(samples, ['clothing', 'home-food'])).toThrow(/one sample/);
  });

  test('only a clear yes counts', () => {
    for (const typed of ['yes', ' Yes ', 'YES']) expect(saidYes(typed)).toBe(true);
    for (const typed of ['', 'y', 'no', 'ok', 'enough', 'yes please', 'yes\nno']) {
      expect(saidYes(typed), typed).toBe(false);
    }
  });

  test('counts each call, and stops before going over the limit', async () => {
    let sent = 0;
    const counted = countingModel({ name: 'fake', generate: async () => (sent += 1),
      search: async () => { sent += 1; return {} as never; } }, 2);
    const request = { label: 'x', system: '', prompt: '', schema: null as never, maxSearches: 1 };
    await counted.model.generate(request);
    await counted.model.search!(request);
    await expect(counted.model.generate(request)).rejects.toThrow('2');
    await expect(counted.model.search!(request)).rejects.toThrow('2');
    expect([sent, counted.calls()]).toEqual([2, 2]);
    expect(countingModel({ name: 'fake', generate: async () => 1 }, 2).model.search).toBeUndefined();
  });

  test('the highest number allows for retries and rewrites of every ad', () => {
    const work = workOf(samples.find(({ name }) => name === 'handmade-gift')!, playbooks);
    // One campaign with 3 ads: 6 first requests, 6 ad and 6 caption rewrites,
    // 6 new captions and 12 more claim checks, each tried up to 3 times. The research adds one
    // question and 5 readings, also tried up to 3 times, and 5 searches that are never repeated.
    // The buyers and the strategy may each be asked once more without the web findings.
    expect(work.newPosts).toBe(0);
    expect(mostCalls(work)).toBe((4 + 2 + 1 + 6 + 6 + 6 + 12 + 1 + 5) * 3 + 5 + 2);
  });

  test('the highest number also allows for the new posts', () => {
    const sample = samples.find(({ name }) => name === 'handmade-gift')!;
    const work = workOf(daily(sample), playbooks);
    // 7 days with a post each. The 3 ad captions fill 3 of them, so 4 posts are new.
    expect(work.newPosts).toBe(4);
    // 1 request for the 4 posts, 2 rewrites of each, and a claim check at first and after each
    // rewrite: 1 + 8 + 9 = 18, each tried up to 3 times.
    expect(mostCalls(work) - mostCalls({ ...work, newPosts: 0 })).toBe(54);
    // 6 posts are written in 2 requests and checked in 2. At worst, one post is rewritten at a time and
    // no check gives an answer, so both groups are checked 1 + 12 times: 2 + 12 + 2 x 13 = 40.
    expect(mostCalls({ ...work, newPosts: 6 }) - mostCalls({ ...work, newPosts: 0 })).toBe(120);
  });
});

describe('the command', () => {
  const quiet = () => {
    const lines: string[] = [];
    return { lines, log: (line: string) => lines.push(line), text: () => lines.join('\n') };
  };
  const noCalls: ModelProvider = {
    name: 'fake', generate: async () => { throw new Error('a call was made'); },
  };

  test('input that is not a terminal ends it without a call', async () => {
    const out = await folder();
    const screen = quiet();
    const ui = new ScriptedUi(['yes']);
    const code = await main([], { model: noCalls, ui, isTerminal: false, outDir: out, log: screen.log });
    expect(code).toBe(1);
    expect(ui.asked).toEqual([]);
    expect(screen.text()).toContain('terminal');
    expect(existsSync(join(out, 'clothing'))).toBe(false);
  });

  test('says what will run before asking, and anything but yes makes no call', async () => {
    const screen = quiet();
    const ui = new ScriptedUi(['y']);
    const code = await main(['clothing'],
      { model: noCalls, ui, isTerminal: true, outDir: await folder(), log: screen.log });
    expect(code).toBe(1);
    expect(screen.text()).toContain('clothing');
    expect(screen.text()).not.toContain('home-food');
    expect(screen.text()).toContain('claude-opus-5-6');
    expect(screen.text()).toContain(String(mostCalls(workOf(samples[0]!, playbooks))));
    expect(screen.text()).toContain(`Web searches: never more than ${MAX_SEARCHES}.`);
    expect(screen.text()).toContain('Nothing was sent');
  });

  test('adds up the searches of all samples', async () => {
    const screen = quiet();
    await main([], { model: noCalls, ui: new ScriptedUi(['no']), isTerminal: true, outDir: await folder(), log: screen.log });
    expect(screen.text()).toContain(`Web searches: never more than ${MAX_SEARCHES * samples.length}.`);
  });

  test('a missing sign-in ends it before the question', async () => {
    const screen = quiet();
    const ui = new ScriptedUi([]);
    const model = { ...noCalls, signInProblem: async () => 'Sign in first.' };
    expect(await main([], { model, ui, isTerminal: true, outDir: await folder(), log: screen.log })).toBe(1);
    expect(screen.text()).toContain('Sign in first.');
  });

  test('one failed sample does not stop the others, and is listed at the end', async () => {
    const dir = await folder();
    for (const name of ['a-fails', 'b-works']) {
      await writeFile(join(dir, `${name}.json`), JSON.stringify({ ...samples[0]!, name: undefined, dir: undefined }));
    }
    const prepared = preparedModel(samples[0]!);
    let first = true;
    const model: ModelProvider = {
      name: 'fake',
      generate: async (req) => {
        if (first) { first = false; throw new Error('The line is down.'); }
        return prepared.generate(req);
      },
    };
    const out = await folder();
    const screen = quiet();
    const code = await main([], {
      model, ui: new ScriptedUi(['yes']), isTerminal: true, samplesDir: dir, outDir: out, log: screen.log,
    });
    expect(code).toBe(1);
    expect(existsSync(join(out, 'b-works', 'plan.md'))).toBe(true);
    expect(screen.lines.at(-1)).toContain('a-fails: The line is down.');
    expect(screen.text()).toMatch(/Model calls made: \d+/);
  });
});
