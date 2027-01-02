import { existsSync } from 'node:fs';
import type { Deps } from './deps.js';
import { askCostCeiling, runIntake } from './intake.js';
import { BadOutputError } from './models/types.js';
import { renderPlan } from './output.js';
import { checkAndFix, produceAds } from './produce.js';
import { withProgress } from './progress.js';
import type { PlanState, Step } from './state.js';
import { askApproval } from './steps/approval.js';
import { askAboutLoss } from './steps/loss.js';
import { calculateNumbers, writeReview } from './steps/review.js';
import { writeStrategy } from './steps/strategy.js';

/** Does one step, or the part of it up to an answer that changes the plan. The loop saves the result. */
type DoStep = (state: PlanState, deps: Deps) => Promise<PlanState>;

const STEPS: Record<Exclude<Step, 'done'>, DoStep> = {
  intake: async (state, deps) => ({ ...await runIntake(state, deps), step: 'review' }),

  review: async (state, deps) => {
    // After a changed fact, this asks for what the change has left open.
    const known = await runIntake(state, deps);
    const numbers = calculateNumbers(known.facts, deps.playbooks);
    if (numbers === 'need_cost_ceiling') return askCostCeiling(known, deps);
    if (numbers.breakEven <= 0 && !known.acceptedLoss) return askAboutLoss(known, deps, numbers);
    return { ...known, review: await writeReview(deps, known, numbers), step: 'strategy' };
  },

  strategy: async (state, deps) => {
    const numbers = calculateNumbers(state.facts, deps.playbooks);
    // Only after the playbooks were edited between two sessions.
    if (numbers === 'need_cost_ceiling' || (numbers.breakEven <= 0 && !state.acceptedLoss)) {
      return { ...state, step: 'review' };
    }
    const { strategyChange } = state;
    const next: PlanState = { ...state, strategyChange: undefined, step: 'approval' };
    try {
      return { ...next, strategy: await writeStrategy(deps, state, numbers, strategyChange) };
    } catch (error) {
      if (!(error instanceof BadOutputError) || !strategyChange) throw error;
      // Otherwise every resume would fail on the same request.
      deps.ui.say('The AI could not make that change, so the strategy is as it was. '
        + 'You can ask for it again in other words.');
      return next;
    }
  },

  approval: askApproval,

  ads: async (state, deps) => ({ ...await produceAds(state, deps), step: 'checks' }),

  checks: async (state, deps) => {
    const checked = await checkAndFix(state, deps);
    // Written first, so that a plan saved as done always had its file.
    await deps.store.writePlan(checked.id, renderPlan(checked));
    return { ...checked, step: 'done' };
  },
};

/** Continues from the saved step until plan.md is there. */
export async function runFlow(start: PlanState, given: Deps): Promise<PlanState> {
  const deps = withProgress(given);
  let state = start;
  while (state.step !== 'done') {
    state = await STEPS[state.step](state, deps);
    await deps.store.save(state);
  }
  await showPlan(state, deps);
  return state;
}

async function showPlan(state: PlanState, { ui, store }: Deps): Promise<void> {
  const file = store.planFile(state.id);
  // An existing file may hold the owner's own notes.
  if (!existsSync(file)) await store.writePlan(state.id, renderPlan(state));
  const { ads = [], issues = [] } = state;
  const flagged = ads.filter(({ id }) => issues.some(({ adId }) => adId === id)).length;
  ui.say([
    `Your plan is ready: ${file}`,
    flagged === 0 ? 'The checks found no problem in any single ad. They are not perfect.'
      : `${flagged} of ${ads.length} ads ${flagged === 1 ? 'needs' : 'need'} checking. `
        + 'Look for the word "Check" beside them in the plan.',
    'Read every ad yourself before you publish it.',
  ].join('\n'));
}
