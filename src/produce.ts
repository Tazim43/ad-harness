import { newPostIds, pendingPosts, planCalendar } from './calendar.js';
import { checkAd, checkCaption, checkPosts, checkSet } from './checks.js';
import type { Deps } from './deps.js';
import { BadOutputError } from './models/types.js';
import type { PlanState } from './state.js';
import { languagesOf, rewriteAd, writeAds, type Ad, type Issue } from './steps/ads.js';
import { rewriteCaption, writeCaptions, type Caption } from './steps/captions.js';
import { findUnsupportedClaims } from './steps/claims.js';
import { POSTS_AT_ONCE, rewritePost, writePosts, type Post } from './steps/posts.js';
import type { Strategy } from './steps/strategy.js';
import type { Stage } from './structure.js';

const MOST_REWRITES = 2;
/** The claim check gave no answer. A rewrite cannot fix that. */
export const NOT_CHECKED = 'claims_not_checked';

function approvedStrategy({ strategy, approvedAt }: PlanState): Strategy {
  if (!strategy || !approvedAt) {
    throw new Error('The strategy has not been approved yet, so no ads or posts can be written.');
  }
  return strategy;
}

/** Saves new ads or captions. Issues found before belong to the old ones, so they are dropped. */
async function saveWork(
  deps: Deps, { issues: _, ...state }: PlanState, work: { ads?: Ad[]; captions?: Caption[] },
): Promise<PlanState> {
  const next = { ...state, ...work };
  await deps.store.save(next);
  return next;
}

/** Writes a caption for each of these ads that has none, and keeps the captions in order. */
async function fillCaptions(deps: Deps, state: PlanState, ads: Ad[]): Promise<PlanState> {
  const captions = state.captions ?? [];
  const without = ads.filter(({ id }) => !captions.some(({ adId }) => adId === id));
  if (without.length === 0) return state;
  const all = [...captions, ...await writeCaptions(deps, state, without)];
  return saveWork(deps, state, {
    captions: (state.ads ?? []).flatMap(({ id }) => all.filter(({ adId }) => adId === id)),
  });
}

/** Gives the ads of a stage if they are all there, and nothing otherwise. */
function finishedAds({ ads = [] }: PlanState, { name, newAds }: Stage): Ad[] {
  const written = ads.filter(({ stage }) => stage === name);
  const complete = written.length === newAds
    && written.every(({ id }, index) => id === `${name}-${index + 1}`);
  return complete ? written : [];
}

/** Writes what is still missing: the ads of each stage, and one caption for each ad. */
export async function produceAds(state: PlanState, deps: Deps): Promise<PlanState> {
  const { stages } = approvedStrategy(state).numbers;
  const ads = stages.flatMap((stage) => finishedAds(state, stage));
  const captions = ads.flatMap(({ id }) => state.captions?.find(({ adId }) => adId === id) ?? []);
  const leftovers = (state.ads ?? []).length !== ads.length
    || (state.captions ?? []).length !== captions.length;
  let current: PlanState = { ...state, ads, captions };
  if (leftovers) current = await saveWork(deps, current, {});

  for (const stage of stages) {
    let own = finishedAds(current, stage);
    if (own.length === 0) {
      own = await writeAds(deps, current, stage);
      const all = [...current.ads!, ...own];
      current = await saveWork(deps, current, {
        ads: stages.flatMap(({ name }) => all.filter((ad) => ad.stage === name)),
      });
    }
    current = await fillCaptions(deps, current, own);
  }
  return current;
}

/** Gives undefined if the model has no usable answer. Any other error stops the plan at this step. */
async function unlessUnusable<T>(answer: Promise<T>): Promise<T | undefined> {
  try {
    return await answer;
  } catch (error) {
    if (!(error instanceof BadOutputError)) throw error;
    return undefined;
  }
}

/** The claim check, or an issue for each item if it gives no answer. */
async function claimIssues(
  deps: Deps, state: PlanState, ads: Ad[], captions: Caption[], posts: Post[] = [],
): Promise<{ ran: boolean; found: Issue[] }> {
  const found = await unlessUnusable(findUnsupportedClaims(deps, state, ads, captions, posts));
  if (found) return { ran: true, found };
  const inAds = new Set(ads.map(({ id }) => id));
  const inPosts = new Set(posts.map(({ id }) => id));
  const ids = new Set([...inAds, ...captions.map(({ adId }) => adId), ...inPosts]);
  return {
    ran: false,
    found: [...ids].map((adId) => ({
      adId, part: inAds.has(adId) ? 'ad' : 'caption', rule: NOT_CHECKED,
      detail: `The check for claims that no fact supports did not run on this ${
        inAds.has(adId) ? 'ad, its image and its caption' : inPosts.has(adId) ? 'post and its image' : 'caption'}. Read every claim yourself before you publish.`,
    })),
  };
}

const checkContext = ({ facts }: PlanState, deps: Deps) => ({
  facts, playbooks: deps.playbooks, languages: languagesOf(facts), year: deps.now().getFullYear() });

function codeIssues(state: PlanState, deps: Deps, { numbers, campaigns }: Strategy): Issue[] {
  const { ads = [], captions = [] } = state;
  const context = checkContext(state, deps);
  return [
    ...ads.flatMap((ad) => checkAd(ad, {
      ...context,
      callToActions: campaigns.find(({ stage }) => stage === ad.stage)?.choice.callToActions ?? [],
    })),
    ...captions.flatMap((caption) => checkCaption(caption, { ...context, callToActions: [] })),
    ...checkSet(ads, numbers.stages),
  ];
}

/** Checks everything, rewrites what failed up to twice, and keeps the issues that are left. */
export async function checkAndFix(state: PlanState, deps: Deps): Promise<PlanState> {
  const strategy = approvedStrategy(state);
  let current = state;
  let claims: Issue[] = [];
  // What the claim check has read. A rewritten item is a new object, so it is read again.
  const checked = new Set<Ad | Caption>();
  const rewrites = new Map<string, number>();
  const mayRewrite = (item: string) => (rewrites.get(item) ?? 0) < MOST_REWRITES;
  const countRewrite = (item: string) => rewrites.set(item, (rewrites.get(item) ?? 0) + 1);

  for (;;) {
    // A rewritten ad has lost its caption, also when the program stopped right after the rewrite.
    current = await fillCaptions(deps, current, current.ads ?? []);
    const { ads = [], captions = [] } = current;

    const newAds = ads.filter((ad) => !checked.has(ad));
    const newCaptions = captions.filter((caption) => !checked.has(caption));
    const { ran, found } = await claimIssues(deps, current, newAds, newCaptions);
    claims = [
      ...claims.filter(({ adId, part }) => !(part === 'caption' ? newCaptions.some((one) => one.adId === adId)
        : newAds.some(({ id }) => id === adId))),
      ...found,
    ];
    if (ran) for (const item of [...newAds, ...newCaptions]) checked.add(item);

    const issues = [...codeIssues(current, deps, strategy), ...claims];
    const problemsOf = (id: string, ofCaption: boolean) => issues.filter(({ adId, part, rule }) =>
      adId === id && (part === 'caption') === ofCaption && rule !== NOT_CHECKED);
    const badAds = ads.filter(({ id }) => problemsOf(id, false).length > 0 && mayRewrite(`ad ${id}`));
    // The caption of a rewritten ad is written from the start, so it needs no rewrite.
    const badCaptions = captions.filter(({ adId }) => problemsOf(adId, true).length > 0
      && mayRewrite(`caption ${adId}`) && !badAds.some(({ id }) => id === adId));
    if (badAds.length === 0 && badCaptions.length === 0) {
      current = { ...current, issues };
      await deps.store.save(current);
      return current;
    }

    // Without a usable answer, the old item stays with its issues, and the try counts.
    for (const ad of badAds) {
      countRewrite(`ad ${ad.id}`);
      const fixed = await unlessUnusable(rewriteAd(deps, current, ad, problemsOf(ad.id, false)));
      if (!fixed) continue;
      current = await saveWork(deps, current, {
        ads: current.ads!.map((one) => (one === ad ? fixed : one)),
        captions: current.captions!.filter(({ adId }) => adId !== ad.id),
      });
    }
    for (const caption of badCaptions) {
      countRewrite(`caption ${caption.adId}`);
      const fixed = await unlessUnusable(
        rewriteCaption(deps, current, caption, problemsOf(caption.adId, true)));
      if (!fixed) continue;
      current = await saveWork(deps, current, {
        captions: current.captions!.map((one) => (one === caption ? fixed : one)),
      });
    }
  }
}

// The new posts. They come after the ads, whose issues stay as they are.

/** As many as one request writes or checks. */
const inGroups = <T>(items: T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / POSTS_AT_ONCE) }, (_, index) =>
    items.slice(index * POSTS_AT_ONCE, (index + 1) * POSTS_AT_ONCE));

async function savePosts(deps: Deps, state: PlanState, posts: Post[]): Promise<PlanState> {
  const next = { ...state, posts };
  await deps.store.save(next);
  return next;
}

/**
 * Writes the new posts of the calendar that are still missing. A group without a usable answer stays
 * missing, which the plan says, because posts must never hold back the ads.
 */
export async function producePosts(state: PlanState, deps: Deps): Promise<PlanState> {
  approvedStrategy(state);
  const wanted = newPostIds(planCalendar(state));
  if (wanted.length === 0) return { ...state, posts: undefined };
  const inOrder = (posts: Post[]) => wanted.flatMap((id) => posts.find((post) => post.id === id) ?? []);
  let current: PlanState = { ...state, posts: inOrder(state.posts ?? []) };
  const missing = wanted.filter((id) => !current.posts!.some((post) => post.id === id));
  for (const ids of inGroups(missing)) {
    const written = await unlessUnusable(writePosts(deps, current, ids));
    if (written) current = await savePosts(deps, current, inOrder([...current.posts!, ...written]));
  }
  return current;
}

/** Checks the pending posts like the ads, and rewrites each that failed up to twice. */
export async function checkAndFixPosts(state: PlanState, deps: Deps): Promise<PlanState> {
  const pending = new Set(pendingPosts(state));
  if (!state.posts?.some(({ id }) => pending.has(id))) return state;
  let current = state;
  let claims: Issue[] = [];
  const checked = new Set<Post>();
  const rewrites = new Map<string, number>();

  for (;;) {
    const posts = current.posts!.filter(({ id }) => pending.has(id));
    const finished = current.posts!.filter(({ id }) => !pending.has(id));
    // In groups, so that one answer that cannot be used does not leave every post unchecked.
    for (const group of inGroups(posts.filter((post) => !checked.has(post)))) {
      const { ran, found } = await claimIssues(deps, current, [], [], group);
      claims = [...claims.filter(({ adId }) => !group.some(({ id }) => id === adId)), ...found];
      if (ran) for (const post of group) checked.add(post);
    }

    const context = { ...checkContext(current, deps), callToActions: [] };
    const issues = [...posts.flatMap(({ caption }) => checkCaption(caption, context)),
      // The finished ones come first, so that a repeat is found in the post that may still change.
      ...checkPosts([...finished, ...posts], current.captions ?? []).filter(({ adId }) => pending.has(adId)),
      ...claims];
    const problemsOf = (id: string) => issues.filter(({ adId, rule }) => adId === id && rule !== NOT_CHECKED);
    const bad = posts.filter(({ id }) => problemsOf(id).length > 0 && (rewrites.get(id) ?? 0) < MOST_REWRITES);
    if (bad.length === 0) {
      const others = (state.issues ?? []).filter(({ adId }) => !pending.has(adId));
      return { ...current, issues: [...others, ...issues] };
    }
    // Without a usable answer, the old post stays with its issues, and the try counts.
    for (const post of bad) {
      rewrites.set(post.id, (rewrites.get(post.id) ?? 0) + 1);
      const fixed = await unlessUnusable(rewritePost(deps, current, post, problemsOf(post.id)));
      if (fixed) {
        current = await savePosts(deps, current, current.posts!.map((one) => (one === post ? fixed : one)));
      }
    }
  }
}
