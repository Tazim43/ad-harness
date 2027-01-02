import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { missingPosts, newPostIds, planCalendar } from '../src/calendar.js';
import { checkPosts } from '../src/checks.js';
import { main } from '../src/cli.js';
import type { Fact } from '../src/facts.js';
import { runFlow } from '../src/flow.js';
import { FIXED_IMAGE_TEXT } from '../src/image-prompt.js';
import { BadOutputError, ProviderError, type ModelProvider } from '../src/models/types.js';
import { renderPlan } from '../src/output.js';
import { checkAndFixPosts, producePosts } from '../src/produce.js';
import type { PlanState } from '../src/state.js';
import type { Ad, Language } from '../src/steps/ads.js';
import { changeFact } from '../src/steps/change-fact.js';
import type { Caption } from '../src/steps/captions.js';
import { fixImage } from '../src/steps/fix-image.js';
import { PURPOSES, writePosts, type Post } from '../src/steps/posts.js';
import type { Stage } from '../src/structure.js';
import {
  adReply, APPROVE, BUYERS, CAPTIONS, CLEAN, factsWith, ID, planAt as newPlan, playbooks, replies, strategyReply,
} from './plan-fixtures.js';

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const ids = (count: number, from = 1) => Array.from({ length: count }, (_, i) => `post-${i + from}`);
// Clearly different from each other, so that only the tests that want a repeat have one.
const PLACES = ['train', 'kitchen', 'beach', 'library', 'garden', 'market', 'studio', 'bridge', 'garage',
  'balcony', 'museum'];
const placeOf = (id: string) => PLACES[Number(id.split('-')[1]) - 1]!;
const postReply = (id: string, more: Record<string, unknown> = {}, language: Language = 'english') => ({
  id, purpose: PURPOSES[(Number(id.split('-')[1]) - 1) % PURPOSES.length]!,
  scene: `${placeOf(id)} ${placeOf(id)}side ${placeOf(id)}yard. Upright.`, factsUsed: ['product'],
  versions: [{ language, opening: `About the ${placeOf(id)}?`, body: `A bag for the ${placeOf(id)}.`,
    callToAction: 'Tell us below.', hashtags: ['#bag'] }],
  ...more,
});
const BAD_BODY = 'Now only 900.';
const withBody = (id: string, body: string) =>
  postReply(id, { versions: [{ ...postReply(id).versions[0]!, body }] });
const post = (id: string, reply = postReply(id)): Post => {
  const { purpose, scene, versions, factsUsed } = reply;
  return { id, purpose, scene, caption: { adId: id, versions, factsUsed } };
};
const answer = (list: string[]) => ({ posts: list.map((id) => postReply(id)) });
const fixed = ({ id: _, ...rest }: ReturnType<typeof postReply>) => rest;
const bad = () => new BadOutputError('no');
const claim = (adId: string, part: string, quote: string, problem = 'No fact says this.') =>
  ({ adId, part, kind: 'claim', quote, problem });

const ADS = ['Work', 'Gift', 'Travel'].map((angle, index) =>
  ({ id: `single-${index + 1}`, stage: 'single', ...adReply(angle) })) as Ad[];
const SECRET: Fact = { key: 'extra:1', label: 'Supplier', text: 'SECRET supplier', source: 'you', private: true };

/** Ads and captions are ready. With 7 posts a week, 7 days need 4 new posts, and 14 days need 11. */
async function planWith({ days = 7, perWeek = 7, ...more }: { days?: number; perWeek?: number }
& Partial<PlanState> = {}) {
  const stages: Stage[] = [{ name: 'single', budget: 543200, days, dailyBudget: 77600, newAds: 3, winnerSlots: 0 }];
  const plan = await newPlan({
    step: 'posts', approvedAt: '2027-01-02T12:30:00.000Z', ads: ADS, captions: CAPTIONS.captions as Caption[],
    issues: [],
    facts: [...factsWith({ startDate: { text: '2027-01-29' },
      postsPerWeek: { text: String(perWeek), value: perWeek } }), SECRET],
    review: { ...BUYERS, objections: [{ objection: 'Is it heavy?', answer: 'PRIVATE ANSWER: find out.' }],
      concerns: [], warnings: [] },
    research: { searchesUsed: 1, doneTopics: [], failedTopics: [], problems: [], findings: [{ topic: 'events',
      summary: 'WEB FESTIVAL', url: 'https://made-up.example/', title: 'WEB TITLE', readOn: '2027-01-02',
      eventDate: '2027-02-01' }] },
    strategy: {
      numbers: { breakEven: 38765, expected: { low: 1, high: 1, source: 'estimate', basis: 'range' },
        expectedOrders: 1, stages, warnings: [], rules: [] },
      campaigns: [{ ...strategyReply().campaigns[0]!, stage: 'single', choice: playbooks.objectives.orders.whatsapp }],
      structureWhy: '', winnerRule: null,
    },
    ...more,
  });
  folders.push(plan.root);
  return plan;
}
const idsOf = (state: PlanState) => state.posts?.map(({ id }) => id);

describe('which posts are written', () => {
  test.each([[0, 0], [3, 0], [5, 2], [7, 4]])('%i posts a week need %i new ones', async (perWeek, count) => {
    const { state } = await planWith({ perWeek });
    expect(newPostIds(planCalendar(state))).toEqual(ids(count));
  });

  test.each([{ perWeek: 0 }, { perWeek: 3 }, { facts: factsWith({ startDate: undefined }) }])(
    'asks nothing when there is no new post: %j', async (more) => {
      const plan = await planWith(more);
      const { deps, labels } = plan.deps([]);
      const done = await checkAndFixPosts(await producePosts(plan.state, deps), deps);
      expect(labels()).toEqual([]);
      expect(done).toEqual(plan.state);
      expect(done.posts).toBeUndefined();
    });

  test('nothing is written before the strategy is approved', async () => {
    const plan = await planWith({ approvedAt: undefined });
    const { deps, labels } = plan.deps([]);
    await expect(producePosts(plan.state, deps)).rejects.toThrow(/approved/);
    expect(labels()).toEqual([]);
  });
});

describe('writePosts', () => {
  test('tells the writer only what it may know', async () => {
    const plan = await planWith({ posts: [post('post-1')] });
    const { deps, model } = plan.deps([], { posts: [answer(['post-2', 'post-3'])] });
    const written = await writePosts(deps, plan.state, ['post-2', 'post-3']);
    expect(written).toEqual([post('post-2'), post('post-3')]);
    const { system, prompt, images } = model.calls[0]!;
    expect(images).toHaveLength(1);
    for (const part of ['$1,000.00', 'Office workers', 'Is it heavy?', 'Adults who go to work', 'A desk for Gift.',
      'trainside', PURPOSES[0], 'February']) expect(prompt).toContain(part);
    const all = `${system}${prompt}`;
    expect(all).not.toMatch(/SECRET|PRIVATE ANSWER|WEB (?:FESTIVAL|TITLE)|made-up\.example|productCost|budget"/);
    // The cost, the budget, the figures of the plan, and the exact date.
    expect(all).not.toMatch(/450\.00|5,000|5432|776\b|387|postsPerWeek|startDate/);
    expect(prompt).not.toContain('2027');
    expect(system).toContain(playbooks.text['meta-policy']);
  });

  test('says which posts may ask for an order, at most one in three', async () => {
    const plan = await planWith({ days: 14 });
    const { deps, model } = plan.deps([], { posts: [answer(ids(5)), answer(['post-7'])] });
    await writePosts(deps, plan.state, ids(5));
    await writePosts(deps, plan.state, ['post-7']);
    expect(model.calls[0]!.prompt).toContain('Only these may ask for an order: post-3.');
    expect(model.calls[1]!.prompt).toContain('None of these posts asks for an order.');
  });

  test.each([
    ['too few', answer(['post-1'])], ['too many', answer(['post-1', 'post-2', 'post-2'])],
    ['the wrong ones', answer(['post-1', 'post-9'])],
    ['an unknown purpose', { posts: [postReply('post-1', { purpose: 'Sell' }), postReply('post-2')] }],
  ])('asks again for %s', async (_, wrong) => {
    const plan = await planWith();
    const { deps, labels } = plan.deps([], { posts: [wrong, answer(['post-1', 'post-2'])] });
    expect((await writePosts(deps, plan.state, ['post-1', 'post-2'])).map(({ id }) => id)).toEqual(['post-1', 'post-2']);
    expect(labels()).toEqual(['posts', 'posts']);
  });

  test('refuses more than 5 in one request', async () => {
    const plan = await planWith({ days: 14 });
    await expect(writePosts(plan.deps([]).deps, plan.state, ids(6))).rejects.toThrow(RangeError);
  });
});

describe('producePosts', () => {
  test('writes 5 at a time and saves after each request', async () => {
    const plan = await planWith({ days: 14 });
    const { deps, labels } = plan.deps([], { posts: [answer(ids(5)), answer(ids(5, 6)), answer(['post-11'])] });
    const saved: number[] = [];
    const store = { ...plan.store, save: async (s: PlanState) => { saved.push(s.posts!.length); await plan.store.save(s); } };
    const done = await producePosts(plan.state, { ...deps, store });
    expect(idsOf(done)).toEqual(ids(11));
    expect(labels()).toEqual(['posts', 'posts', 'posts']);
    expect(saved).toEqual([5, 10, 11]);
  });

  test('a stopped session continues at the next group', async () => {
    const plan = await planWith({ days: 14 });
    const first = plan.deps([], { posts: [answer(ids(5)), new ProviderError('No credit')] });
    await expect(runFlow(plan.state, first.deps)).rejects.toThrow('No credit');
    const saved = await plan.saved();
    expect([saved.step, idsOf(saved)]).toEqual(['posts', ids(5)]);

    const second = plan.deps([], { posts: [answer(ids(5, 6)), answer(['post-11'])], claims: [CLEAN, CLEAN, CLEAN] });
    const done = await runFlow(saved, second.deps);
    // The ads are checked already, so only the posts are.
    expect(second.labels()).toEqual(['posts', 'posts', 'claims', 'claims', 'claims']);
    expect(idsOf(done)).toEqual(ids(11));
    expect(second.model.calls[0]!.prompt).toContain('trainside');
  });

  test('a group without a usable answer does not stop the others or the plan', async () => {
    const issue = { adId: 'single-1', part: 'ad' as const, rule: 'number', detail: 'An old problem.' };
    const plan = await planWith({ days: 14, issues: [issue] });
    const { deps, ui } = plan.deps([], {
      posts: [answer(ids(5)), bad(), bad(), bad(), answer(['post-11'])], claims: [CLEAN, CLEAN] });
    const done = await runFlow(plan.state, deps);
    expect(done.step).toBe('done');
    expect(idsOf(done)).toEqual([...ids(5), 'post-11']);
    expect(missingPosts(done)).toEqual(ids(5, 6));
    expect(done.issues).toEqual([issue]);
    const text = await readFile(plan.store.planFile(ID), 'utf8');
    expect(text).toMatch(/missing.*post-6, post-7, post-8, post-9, post-10/);
    expect(ui.text).toMatch(/5 new posts are missing/);
  });

  test('no usable answer at all still gives the plan with its ads', async () => {
    const plan = await planWith();
    const { deps } = plan.deps([], { posts: [bad(), bad(), bad()] });
    const done = await runFlow(plan.state, deps);
    expect(done).toMatchObject({ step: 'done', posts: [] });
    const text = await readFile(plan.store.planFile(ID), 'utf8');
    expect(text).toContain('#### Ad single-1');
    expect(text).toMatch(/missing.*post-1, post-2, post-3, post-4/);
  });
});

describe('checking posts', () => {
  const check = async (posts: Post[], given: Record<string, unknown[]>, more: Parameters<typeof planWith>[0] = {}) => {
    const plan = await planWith({ posts, ...more });
    const run = plan.deps([], given);
    return { plan, ...run, done: await checkAndFixPosts(plan.state, run.deps) };
  };
  const good = ids(4).map((id) => post(id));
  const withPost = (one: Post) => good.map((old) => (old.id === one.id ? one : old));

  test('an invented claim in the text or the scene is rewritten, and only that post', async () => {
    for (const [part, quote] of [['caption', 'kitchen'], ['image', 'kitchenyard']] as const) {
      const { done, labels, model } = await check(good, {
        claims: [{ issues: [claim('post-2', part, quote)] }, CLEAN], 'rewrite-post': [fixed(withBody('post-2', 'New text.'))] });
      expect(labels()).toEqual(['claims', 'rewrite-post', 'claims']);
      expect(model.calls[0]!.prompt).toContain('kitchenyard');
      expect(model.calls[1]!.prompt).toContain(`\\"${quote}\\": No fact says this.`);
      expect(model.calls[2]!.prompt).not.toContain('trainside');
      expect(done.posts).toEqual(withPost(post('post-2', withBody('post-2', 'New text.'))));
      expect(done.issues).toEqual([]);
    }
  });

  test.each([
    ['number', { body: BAD_BODY }], ['claim_words', { body: 'A big discount.' }],
    ['language', { body: 'এটা একটা ব্যাগ।' }], ['length', { body: 'word '.repeat(600) }],
    ['language', { callToAction: 'আমাদের জানান' }],
  ])('uses the caption rule "%s"', async (rule, wrong) => {
    const versions = [{ ...postReply('post-1').versions[0]!, ...wrong }];
    const { done } = await check(withPost(post('post-1', postReply('post-1', { versions }))), {
      claims: [CLEAN], 'rewrite-post': Array.from({ length: 6 }, bad) });
    expect(done.issues).toMatchObject([{ adId: 'post-1', part: 'caption', rule }]);
  });

  test('a fact that is not for ads may not be used', async () => {
    const { done } = await check(withPost(post('post-1', postReply('post-1', { factsUsed: ['extra:1'] }))), {
      claims: [CLEAN], 'rewrite-post': Array.from({ length: 6 }, bad) });
    expect(done.issues).toMatchObject([{ adId: 'post-1', rule: 'unknown_fact' }]);
    expect(JSON.stringify(done.issues)).not.toContain('SECRET');
  });

  test('stops after two rewrites, saves each, and keeps the issue in the plan', async () => {
    const still = (body: string) => fixed(withBody('post-1', body));
    const plan = await planWith({ posts: withPost(post('post-1', withBody('post-1', BAD_BODY))) });
    const { deps, labels } = plan.deps([], { claims: [CLEAN, CLEAN, CLEAN],
      'rewrite-post': [still('Now only 901.'), still('Now only 902.')] });
    const saved = new Set<string>();
    const store = { ...plan.store, save: async (s: PlanState) => {
      saved.add(s.posts![0]!.caption.versions[0]!.body);
      await plan.store.save(s);
    } };
    const done = await runFlow(plan.state, { ...deps, store });
    expect(labels().filter((label) => label === 'rewrite-post')).toHaveLength(2);
    // The first is the save that goes with the first plan.md.
    expect([...saved]).toEqual([BAD_BODY, 'Now only 901.', 'Now only 902.']);
    expect(done.issues).toMatchObject([{ adId: 'post-1', part: 'caption', rule: 'number' }]);
    expect(await readFile(plan.store.planFile(ID), 'utf8')).toMatch(/### New post post-1.*\n\n\*\*Check\.\*\* .*902/);
  });

  test('a provider error in a rewrite stops the plan, and resume keeps the posts', async () => {
    const plan = await planWith({ posts: withPost(post('post-1', withBody('post-1', BAD_BODY))) });
    const first = plan.deps([], { claims: [CLEAN], 'rewrite-post': [new ProviderError('No credit')] });
    await expect(runFlow(plan.state, first.deps)).rejects.toThrow('No credit');
    const second = plan.deps([], { claims: [CLEAN, CLEAN], 'rewrite-post': [fixed(postReply('post-1'))] });
    const done = await runFlow(await plan.saved(), second.deps);
    expect(second.labels()).toEqual(['claims', 'rewrite-post', 'claims']);
    expect(done.posts).toEqual(good);
  });

  test('says so when the claim check did not run', async () => {
    const { done, labels } = await check(good, { claims: [bad(), bad(), bad()] });
    expect(labels()).toEqual(['claims', 'claims', 'claims']);
    expect(done.issues!.map(({ adId, part, rule }) => [adId, part, rule])).toEqual(
      ids(4).map((id) => [id, 'caption', 'claims_not_checked']));
    expect(done.issues![0]!.detail).toContain('image');
  });

  test('checks the claims 5 posts at a time, and marks only the group without an answer', async () => {
    const { done, model } = await check(ids(11).map((id) => post(id)),
      { claims: [CLEAN, bad(), bad(), bad(), CLEAN] }, { days: 14 });
    expect(done.issues!.map(({ adId, rule }) => [adId, rule])).toEqual(
      ids(5, 6).map((id) => [id, 'claims_not_checked']));
    const sent = model.calls.map(({ prompt }) => [...new Set(prompt.match(/post-\d+/g))]);
    expect([sent[0], sent[1], sent[4]]).toEqual([ids(5), ids(5, 6), ['post-11']]);
  });

  test('keeps the issues of the ads', async () => {
    const issue = { adId: 'single-1', part: 'ad' as const, rule: 'number', detail: 'An old problem.' };
    const { done } = await check(good, { claims: [CLEAN] }, { issues: [issue] });
    expect(done.issues).toEqual([issue]);
  });
});

describe('repeats', () => {
  const captions = CAPTIONS.captions as Caption[];
  const one = post('post-1', postReply('post-1', { scene: 'A wooden desk beside a window, soft morning light from the left.' }));
  const rules = (posts: Post[]) => checkPosts(posts, captions).map(({ adId, part, rule }) => [adId, part, rule]);
  const written = (id: string, opening: string, body = postReply(id).versions[0]!.body, language: Language = 'english') =>
    post(id, postReply(id, { versions: [{ ...postReply(id).versions[0]!, language, opening, body }] }));
  const { scene } = one;

  // post-1 and post-2 have different purposes, and every earlier post counts, not only the last.
  test('nearly the same scene, whatever the purpose', () => {
    for (const again of [scene, 'a wooden desk beside a WINDOW; soft evening light from the left']) {
      expect(rules([one, post('post-2'), post('post-3', postReply('post-3', { scene: again }))]))
        .toEqual([['post-3', 'image', 'repeated_scene']]);
    }
    expect(rules([one, post('post-2', postReply('post-2', { purpose: one.purpose }))])).toEqual([]);
  });

  test('the same opening or the same body, whatever the purpose', () => {
    expect(rules([one, post('post-2'), written('post-3', ' about the  TRAIN?')]))
      .toEqual([['post-3', 'caption', 'repeated_opening']]);
    expect(rules([one, written('post-2', 'Going out?', 'A bag for the TRAIN.')]))
      .toEqual([['post-2', 'caption', 'repeated_body']]);
  });

  test('nearly the same opening counts only together with nearly the same body', () => {
    const first = written('post-1', 'Where do you take it?', 'It has one large pocket with a zip inside.');
    const near = 'So where do you take it?';
    expect(rules([first, written('post-2', near, 'It has one big pocket with a zip inside.')]))
      .toEqual([['post-2', 'caption', 'repeated_text']]);
    expect(rules([first, written('post-2', near, 'Tell us about your way to work.')])).toEqual([]);
    expect(rules([first, written('post-2', 'Hello there.', 'It has one big pocket with a zip inside.')])).toEqual([]);
  });

  test('works for Bangla', () => {
    const found = (opening: string, body: string) => rules([
      written('post-1', 'অফিসের ব্যাগে সব জিনিস আঁটে না?', 'ভেতরে একটা বড় পকেট আছে।', 'bangla'),
      written('post-2', opening, body, 'bangla')]);
    expect(found('অফিসের ব্যাগে সব জিনিস আঁটে না!', 'ভেতরে একটা বড় পকেট আছে!')).toEqual([['post-2', 'caption', 'repeated_text']]);
    expect(found('অফিসের ব্যাগে সব জিনিস আঁটে না!', 'আজ কেমন দিন গেল?')).toEqual([]);
  });

  test('a post may not copy the caption of an ad', () => {
    expect(rules([written('post-1', 'Off to work!')])).toEqual([['post-1', 'caption', 'copied_caption']]);
    expect(rules([post('post-1', withBody('post-1', 'It is easy to carry'))]))
      .toEqual([['post-1', 'caption', 'copied_caption']]);
    expect(checkPosts([one], captions)).toEqual([]);
  });

  test('a repeat is rewritten, and the writer knows the other posts', async () => {
    const plan = await planWith({ perWeek: 5, posts: [one, post('post-2', postReply('post-2', { scene }))] });
    const { deps, model } = plan.deps([], { claims: [CLEAN, CLEAN], 'rewrite-post': [fixed(postReply('post-2'))] });
    const done = await checkAndFixPosts(plan.state, deps);
    expect(done.issues).toEqual([]);
    expect(model.calls[1]!.prompt).toContain('About the train?');
    expect(model.calls[1]!.prompt).not.toMatch(/SECRET|PRIVATE ANSWER|WEB FESTIVAL|450\.00/);
  });
});

describe('the whole flow', () => {
  const facts = factsWith({ postsPerWeek: { text: '7', value: 7 } });

  test('writes the posts after the ads have passed, and says so', async () => {
    const plan = await newPlan({ facts });
    folders.push(plan.root);
    const { deps, labels, ui } = plan.deps([APPROVE], { ...replies(), posts: [answer(ids(4))], claims: [CLEAN, CLEAN] });
    const done = await runFlow(plan.state, deps);
    expect(labels().slice(-5)).toEqual(['ads', 'captions', 'claims', 'posts', 'claims']);
    expect(idsOf(done)).toEqual(ids(4));
    expect(ui.text).toContain('Writing new posts');
    expect(await plan.saved()).toEqual(JSON.parse(JSON.stringify(done)));
  });

  test.each([['startDate', '5/2/2027'], ['postsPerWeek', '5'], ['location', 'Shelbyville']])(
    'a changed %s clears the posts', async (key, typed) => {
      const plan = await planWith({ step: 'approval', posts: [post('post-1')] });
      const given = plan.state.facts.filter(({ source }) => source === 'you');
      const { deps } = plan.deps([given.findIndex((fact) => fact.key === key), typed, 0, 0]);
      const changed = await changeFact(plan.state, deps);
      expect(changed.facts).not.toEqual(plan.state.facts);
      expect(changed.posts).toBeUndefined();
    });
});

describe('plan.md', () => {
  const issue = (adId: string, part: 'ad' | 'caption' | 'image', detail: string) => ({ adId, part, rule: 'x', detail });

  test('shows each text in a block of its own, with its notes, counted apart from the ads', async () => {
    const { state } = await planWith({ posts: ids(4).map((id) => post(id)), step: 'done',
      issues: [issue('single-1', 'ad', 'Ad note.'), issue('post-2', 'caption', 'Text note.'),
        issue('post-2', 'image', 'Picture note.')] });
    const text = renderPlan(state);
    expect(text).toContain('1 of 3 ads needs checking');
    expect(text).toContain('1 of 4 new posts needs checking before you publish:** post-2');
    for (const note of ['Ad note.', 'Text note.', 'Picture note.']) expect(text.split(note)).toHaveLength(2);
    const section = text.slice(text.indexOf('## New posts'));
    for (const id of ids(4)) {
      expect(section).toContain(`### New post ${id}: ${post(id).purpose}`);
      expect(section).toContain(`\`\`\`\nAbout the ${placeOf(id)}?\n\nA bag for the ${placeOf(id)}.\n\nTell us below.\n\n#bag\n\`\`\``);
      expect(section).toContain(`\`\`\`\n${FIXED_IMAGE_TEXT}\n\n${post(id).scene}`);
    }
    expect(text.split(FIXED_IMAGE_TEXT)).toHaveLength(3 + 4 + 1);
    expect(text).not.toContain('missing');
  });

  test('the fixed text is there once, also when the writer repeats it', async () => {
    const { state } = await planWith({ step: 'done', ads: [], captions: [],
      posts: [post('post-1', postReply('post-1', { scene: `${FIXED_IMAGE_TEXT} A lake.` }))] });
    expect(renderPlan(state).split(FIXED_IMAGE_TEXT)).toHaveLength(2);
  });

  test('a finished plan from before the posts stays as it is', async () => {
    const plan = await planWith({ step: 'done' });
    const text = renderPlan(plan.state);
    expect(text).not.toMatch(/new post/i);
    await plan.store.writePlan(ID, `${text}my notes`);
    const { deps, ui, labels } = plan.deps([]);
    await runFlow(await plan.saved(), deps);
    expect(labels()).toEqual([]);
    expect(ui.text).not.toMatch(/post/i);
    expect(await readFile(plan.store.planFile(ID), 'utf8')).toBe(`${text}my notes`);
  });
});

describe('plan.md before the posts', () => {
  const facts = factsWith({ postsPerWeek: { text: '7', value: 7 } });
  const copies = async (plan: Awaited<ReturnType<typeof newPlan>>) =>
    (await readdir(plan.store.dir(ID))).filter((name) => name.startsWith('plan-old'));
  const resume = `ad-expert resume ${ID}`;
  const fresh = async (more: Partial<PlanState> = { facts }) => {
    const plan = await newPlan(more);
    folders.push(plan.root);
    return { ...plan, text: () => readFile(plan.store.planFile(ID), 'utf8') };
  };
  type Fresh = Awaited<ReturnType<typeof fresh>>;
  const readyAds = (text: string) => {
    expect(text).toContain('#### Ad single-3');
    expect(text).toMatch(/4 new posts.*not written yet/);
    expect(text).toContain(resume);
    expect(text).not.toMatch(/missing|usable answer|### New post/);
  };
  const stopAtPosts = async (plan: Fresh, how: 'error' | 'Ctrl-C') => {
    const { deps, ui, model } = plan.deps([APPROVE],
      { ...replies(), posts: [new ProviderError('No credit left.')] });
    const hanging: ModelProvider = { name: 'hanging', generate: (req) => {
      if (req.label !== 'posts') return model.generate(req);
      setImmediate(() => process.emit('SIGINT'));
      return new Promise(() => {});
    } };
    expect(await main(['resume', ID], how === 'error' ? deps : { ...deps, model: hanging })).toBe(how === 'error' ? 1 : 130);
    return ui;
  };
  const finish = async (plan: Fresh) => {
    const { deps, ui } = plan.deps([], { posts: [answer(ids(4))], claims: [CLEAN] });
    expect(await main(['resume', ID], deps)).toBe(0);
    return ui;
  };

  test.each(['error', 'Ctrl-C'] as const)('%s on the first post request leaves the ads in plan.md', async (how) => {
    const plan = await fresh();
    const ui = await stopAtPosts(plan, how);
    readyAds(await plan.text());
    const last = ui.said.at(-1)!;
    expect(last).toMatch(/ads are ready/i);
    expect(last).toContain(plan.store.planFile(ID));
    expect(last).toMatch(new RegExp(`posts.*${resume}`));

    const again = await finish(plan);
    expect(again.text).not.toMatch(/plan-old|writing plan\.md again/);
    expect(await copies(plan)).toEqual([]);
    expect(await plan.text()).toContain('### New post post-4');
    expect(await plan.text()).not.toContain('not written yet');
  });

  test('keeps a note that the owner added between the two writes', async () => {
    const plan = await fresh();
    await stopAtPosts(plan, 'error');
    const noted = `${await plan.text()}my notes`;
    await writeFile(plan.store.planFile(ID), noted);
    const ui = await finish(plan);
    expect(ui.text).toContain('plan-old-1.md');
    expect(await readFile(join(plan.store.dir(ID), 'plan-old-1.md'), 'utf8')).toBe(noted);
    expect(await plan.text()).toContain('### New post post-4');
  });

  test('a failed second write is repeated on resume without a false report', async () => {
    const plan = await fresh();
    await stopAtPosts(plan, 'error');
    const first = plan.deps([], { posts: [answer(ids(4))], claims: [CLEAN] });
    const full = { ...plan.store, writePlan: () => Promise.reject(new Error('disk full')) };
    await expect(runFlow(await plan.saved(), { ...first.deps, store: full })).rejects.toThrow('disk full');
    const { deps, ui } = plan.deps([]);
    await runFlow(await plan.saved(), deps);
    expect(ui.text).not.toContain('plan-old');
    expect(await plan.text()).toContain('### New post post-4');
  });

  test('a failed first write is repeated on resume, before the posts', async () => {
    const plan = await fresh();
    const first = plan.deps([APPROVE], replies());
    const full = { ...plan.store, writePlan: () => Promise.reject(new Error('disk full')) };
    await expect(runFlow(plan.state, { ...first.deps, store: full })).rejects.toThrow('disk full');
    const second = plan.deps([], { posts: [new ProviderError('No credit')] });
    await expect(runFlow(await plan.saved(), second.deps)).rejects.toThrow('No credit');
    readyAds(await plan.text());
  });

  test('a new ad picture in between is in the first file, and is no note of the owner', async () => {
    const plan = await fresh();
    await stopAtPosts(plan, 'error');
    await fixImage(await plan.saved(),
      plan.deps([], { 'fix-image': [{ scene: 'A quiet lake.' }], claims: [CLEAN] }).deps, 'single-1', 'dark');
    expect(await plan.text()).toContain('A quiet lake.');
    readyAds(await plan.text());
    await finish(plan);
    expect(await copies(plan)).toEqual([]);
  });

  test('without new posts the file is written once, and never speaks of them', async () => {
    const plan = await fresh({});
    const { deps } = plan.deps([APPROVE], replies());
    const files: string[] = [];
    await runFlow(plan.state, { ...deps, store: { ...plan.store,
      writePlan: async (id, text) => { files.push(text); await plan.store.writePlan(id, text); } } });
    expect(files).toHaveLength(1);
    expect(files[0]).not.toMatch(/new post/i);
  });
});

describe('resuming a finished plan with missing posts', () => {
  const kept = [post('post-1', withBody('post-1', BAD_BODY)), post('post-3')];
  const issue = { adId: 'post-1', part: 'caption' as const, rule: 'number', detail: 'An old problem.' };
  const finished = async () => {
    const plan = await planWith({ step: 'done', posts: kept, issues: [issue] });
    await runFlow(plan.state, plan.deps([]).deps);
    return plan;
  };
  const QUESTION = 'Write the 2 missing posts now?';

  test.each(['', 'y', 'no', 'yes please', 'ok'])('"%s" sends nothing and changes nothing', async (typed) => {
    const plan = await finished();
    const before = await plan.saved();
    const { deps, ui, labels } = plan.deps([typed]);
    expect(await main(['resume', ID], deps)).toBe(0);
    expect(ui.asked).toHaveLength(1);
    expect(ui.asked[0]).toContain(QUESTION);
    expect(labels()).toEqual([]);
    expect(await plan.saved()).toEqual(before);
  });

  test.each(['yes', ' Yes ', 'হ্যাঁ'])('"%s" writes and checks only those', async (typed) => {
    const plan = await finished();
    const { deps, ui, model, labels } = plan.deps([typed],
      { posts: [answer(['post-2', 'post-4'])], claims: [CLEAN] });
    expect(await main(['resume', ID], deps)).toBe(0);
    expect(labels()).toEqual(['posts', 'claims']);
    expect(model.calls[1]!.prompt).not.toMatch(/post-[13]/);
    const { ads, captions, posts, issues, step, ...rest } = await plan.saved();
    expect([ads, captions]).toEqual([plan.state.ads, plan.state.captions]);
    expect(posts).toEqual([kept[0], post('post-2'), kept[1], post('post-4')]);
    expect([step, issues]).toEqual(['done', [issue]]);
    expect(rest).not.toHaveProperty('postsToWrite');
    expect(ui.text).not.toContain('plan-old');
    expect(await readFile(plan.store.planFile(ID), 'utf8')).toContain('### New post post-4');
  });

  test('a stop keeps the finished posts as they are, also after another resume', async () => {
    const plan = await finished();
    const first = plan.deps(['yes'], { posts: [answer(['post-2', 'post-4'])], claims: [new ProviderError('No credit')] });
    expect(await main(['resume', ID], first.deps)).toBe(1);
    const text = await readFile(plan.store.planFile(ID), 'utf8');
    expect(text).toContain('### New post post-3');
    expect(text).toMatch(/2 new posts.*not written yet/);
    const second = plan.deps([], { claims: [CLEAN] });
    expect(await main(['resume', ID], second.deps)).toBe(0);
    expect(second.labels()).toEqual(['claims']);
    const saved = await plan.saved();
    expect([saved.posts![0], saved.issues]).toEqual([kept[0], [issue]]);
    expect(second.ui.text).not.toContain('plan-old');
  });

  test('a new post that repeats a finished one is the one that is rewritten', async () => {
    const plan = await finished();
    const again = { posts: [postReply('post-2', { scene: kept[1]!.scene }), postReply('post-4')] };
    const { deps, labels } = plan.deps(['yes'], { posts: [again], claims: [CLEAN, CLEAN], 'rewrite-post': [fixed(postReply('post-2'))] });
    expect(await main(['resume', ID], deps)).toBe(0);
    expect(labels()).toEqual(['posts', 'claims', 'rewrite-post', 'claims']);
    expect((await plan.saved()).issues).toEqual([issue]);
  });
});

describe('fix-image for a post', () => {
  const picture = (issues: unknown[] = []) => ({ 'fix-image': [{ scene: 'A quiet lake.' }], claims: [{ issues }] });
  const posts = ids(4).map((id) => post(id));

  test('changes only the scene of that post, and checks it again', async () => {
    const old = { adId: 'post-2', part: 'image' as const, rule: 'untrue_image', detail: 'Old problem.' };
    const kept = { adId: 'post-2', part: 'caption' as const, rule: 'number', detail: 'Text problem.' };
    const plan = await planWith({ step: 'done', posts, issues: [old, kept] });
    const { deps, model, ui } = plan.deps([], picture([claim('post-2', 'image', 'lake', 'It adds a boat.')]));
    expect(await main(['fix-image', ID, 'post-2', 'too', 'dark'], { ...deps })).toBe(0);
    const saved = await plan.saved();
    const { posts: after, issues, ...rest } = saved;
    const { posts: _, issues: __, ...before } = JSON.parse(JSON.stringify(plan.state)) as PlanState;
    expect(rest).toEqual(before);
    expect(after).toEqual(posts.map((one) => (one.id === 'post-2' ? { ...one, scene: 'A quiet lake.' } : one)));
    expect(issues).toHaveLength(2);
    expect(issues).toContainEqual(kept);
    expect(ui.text).toContain('It adds a boat.');
    expect(ui.text.split(FIXED_IMAGE_TEXT)).toHaveLength(2);
    const [request, check] = model.calls;
    expect(request!.prompt).toContain('kitchenyard');
    expect(request!.prompt).toContain(post('post-2').purpose);
    expect(request!.images).toHaveLength(1);
    expect(check!.prompt).toContain('A quiet lake.');
    expect(check!.prompt).not.toContain('A bag for the kitchen.');
    expect(await readFile(plan.store.planFile(ID), 'utf8')).toContain('A quiet lake.');
  });

  test('finds a repeat in the new scene, and clears one that is gone', async () => {
    const same = [post('post-1', postReply('post-1', { scene: 'A quiet lake.' })),
      post('post-2', postReply('post-2', { purpose: PURPOSES[0] }))];
    const plan = await planWith({ step: 'done', perWeek: 5, posts: same });
    const repeated = await fixImage(plan.state, plan.deps([], picture()).deps, 'post-2', 'dark');
    expect(repeated.issues).toMatchObject([{ adId: 'post-2', part: 'image', rule: 'repeated_scene' }]);
    const other = { ...picture(), 'fix-image': [{ scene: 'A tall tower at noon.' }] };
    expect((await fixImage(repeated, plan.deps([], other).deps, 'post-1', 'dark')).issues).toEqual([]);
  });

  test('a problem with a new ad picture stays known while the posts are still missing', async () => {
    const plan = await planWith();
    const next = await fixImage(plan.state,
      plan.deps([], picture([claim('single-1', 'image', 'lake', 'It adds a boat.')])).deps, 'single-1', 'dark');
    const { deps } = plan.deps([], { posts: [answer(ids(4))], claims: [CLEAN] });
    expect((await runFlow(next, deps)).issues).toMatchObject([{ adId: 'single-1', part: 'image' }]);
  });

  test('asks what is wrong, and an unknown name lists the ads and the posts', async () => {
    const plan = await planWith({ step: 'done', posts });
    const asking = plan.deps(['Too dark'], picture());
    expect(await main(['fix-image', ID, 'post-1'], asking.deps)).toBe(0);
    expect(asking.ui.asked[0]).toContain(post('post-1').purpose);
    for (const argv of [['fix-image', ID], ['fix-image', ID, 'post-9']]) {
      const { deps, ui, labels } = plan.deps([]);
      expect(await main(argv, deps)).toBe(1);
      expect(ui.text).toContain('single-3');
      for (const id of ids(4)) expect(ui.text).toContain(`${id}  ${post(id).purpose}`);
      expect(labels()).toEqual([]);
    }
  });
});
