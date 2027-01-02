import { existsSync } from 'node:fs';
import { missingPosts } from './calendar.js';
import type { Deps } from './deps.js';
import { renderPlan } from './output.js';
import type { PlanState } from './state.js';

type Needs = Pick<Deps, 'ui' | 'store'>;

/**
 * Saves a finished plan and writes its plan.md. `previous` is the state that the file was written
 * from, if that is known. A file that differs from it, and from the one written before the new posts,
 * may hold the owner's notes, so it is kept.
 */
export async function savePlan(
  state: PlanState, previous: PlanState | undefined, { ui, store }: Needs,
): Promise<PlanState> {
  // Saved first, so that a resume writes the file if that fails here.
  await store.save({ ...state, planUnwritten: true });
  const text = renderPlan(state);
  const existing = await store.readPlan(state.id);
  const known = [state, ...(previous ? [previous] : []), { ...state, step: 'posts' as const }].map(renderPlan);
  if (existing !== undefined && !known.includes(existing)) {
    const kept = await store.keepOldPlan(state.id);
    if (kept) ui.say(`I am writing plan.md again. The file that was there, with any notes of yours, is now ${kept}`);
  }
  await store.writePlan(state.id, text);
  const written: PlanState = { ...state, planUnwritten: undefined,
    ...(state.step === 'done' && { postsToWrite: undefined }) };
  await store.save(written);
  return written;
}

/** True when plan.md is missing or older than the saved plan. */
export const needsPlanFile = ({ planUnwritten, id }: PlanState, store: Deps['store']) =>
  planUnwritten === true || !existsSync(store.planFile(id));

/** Says where the finished plan is. Writes it only if it is missing or out of date. */
export async function showPlan(state: PlanState, deps: Needs): Promise<PlanState> {
  const file = deps.store.planFile(state.id);
  const shown = needsPlanFile(state, deps.store)
    ? await savePlan(state, undefined, deps) : state;
  const { ads = [], posts = [], issues = [] } = shown;
  const flaggedIn = (all: { id: string }[]) =>
    all.filter(({ id }) => issues.some(({ adId }) => adId === id)).length;
  const [flagged, flaggedPosts] = [flaggedIn(ads), flaggedIn(posts)];
  const missing = missingPosts(shown).length;
  deps.ui.say([
    `Your plan is ready: ${file}`,
    flagged === 0 ? 'The checks found no problem in any single ad. They are not perfect.'
      : `${flagged} of ${ads.length} ads ${flagged === 1 ? 'needs' : 'need'} checking. `
        + 'Look for the word "Check" beside them in the plan.',
    ...(posts.length === 0 ? [] : [flaggedPosts === 0 ? `The checks found no problem in the ${posts.length} new posts.`
      : `${flaggedPosts} of ${posts.length} new posts ${flaggedPosts === 1 ? 'needs' : 'need'} checking too.`]),
    ...(missing === 0 ? [] : [`${missing} new ${missing === 1 ? 'post is' : 'posts are'} missing, because the AI `
      + 'gave no usable answer. The plan says which.']),
    posts.length === 0 ? 'Read every ad yourself before you publish it.'
      : 'Read every ad and every post yourself before you publish it.',
  ].join('\n'));
  return shown;
}
