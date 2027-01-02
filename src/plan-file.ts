import { existsSync } from 'node:fs';
import type { Deps } from './deps.js';
import { renderPlan } from './output.js';
import type { PlanState } from './state.js';

type Needs = Pick<Deps, 'ui' | 'store'>;

/**
 * Saves a finished plan and writes its plan.md. `previous` is the state that the file was written
 * from, if that is known. A file that differs from it may hold the owner's notes, so it is kept.
 */
export async function savePlan(
  state: PlanState, previous: PlanState | undefined, { ui, store }: Needs,
): Promise<PlanState> {
  // Saved first, so that a resume writes the file if that fails here.
  await store.save({ ...state, planUnwritten: true });
  const text = renderPlan(state);
  const existing = await store.readPlan(state.id);
  const known = previous && renderPlan(previous);
  if (existing !== undefined && existing !== text && existing !== known) {
    const kept = await store.keepOldPlan(state.id);
    if (kept) ui.say(`I am writing plan.md again. The file that was there, with any notes of yours, is now ${kept}`);
  }
  await store.writePlan(state.id, text);
  const written: PlanState = { ...state, planUnwritten: undefined };
  await store.save(written);
  return written;
}

/** Says where the finished plan is. Writes it only if it is missing or out of date. */
export async function showPlan(state: PlanState, deps: Needs): Promise<PlanState> {
  const file = deps.store.planFile(state.id);
  const shown = state.planUnwritten || !existsSync(file)
    ? await savePlan(state, undefined, deps) : state;
  const { ads = [], issues = [] } = shown;
  const flagged = ads.filter(({ id }) => issues.some(({ adId }) => adId === id)).length;
  deps.ui.say([
    `Your plan is ready: ${file}`,
    flagged === 0 ? 'The checks found no problem in any single ad. They are not perfect.'
      : `${flagged} of ${ads.length} ads ${flagged === 1 ? 'needs' : 'need'} checking. `
        + 'Look for the word "Check" beside them in the plan.',
    'Read every ad yourself before you publish it.',
  ].join('\n'));
  return shown;
}
