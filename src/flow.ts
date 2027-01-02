import type { Deps } from './deps.js';
import { pendingPosts } from './calendar.js';
import { askCostCeiling, askPlanning, runIntake, withAcceptedPhoto } from './intake.js';
import { BadOutputError } from './models/types.js';
import { needsPlanFile, savePlan, showPlan } from './plan-file.js';
import { checkAndFix, checkAndFixPosts, produceAds, producePosts } from './produce.js';
import { withProgress } from './progress.js';
import { runResearch } from './research.js';
import type { PlanState, Step } from './state.js';
import { askApproval } from './steps/approval.js';
import { askAboutLoss } from './steps/loss.js';
import { calculateNumbers, findBuyers, writeReview, type Numbers } from './steps/review.js';
import { writeStrategy } from './steps/strategy.js';

/** Does one step, or the part of it up to an answer that changes the plan. The loop saves the result. */
type DoStep = (state: PlanState, deps: Deps) => Promise<PlanState>;

/**
 * A change of the audience keeps the basis of the cost. Otherwise a cost that an older plan saved but
 * did not use would change the figures without a word.
 */
function numbersForStrategy({ facts, strategy }: PlanState, { playbooks }: Deps): Numbers | 'need_cost_ceiling' {
  const numbers = calculateNumbers(facts, playbooks);
  if (strategy?.numbers.expected.basis !== 'range') return numbers;
  const kept = calculateNumbers(facts.filter(({ key }) => key !== 'costCeiling'), playbooks);
  return kept === 'need_cost_ceiling' ? numbers : kept;
}

const STEPS: Record<Exclude<Step, 'done'>, DoStep> = {
  intake: async (state, deps) => ({ ...await runIntake(state, deps), step: 'research' }),

  research: async (state, deps) => {
    // No search is spent on a product or place that the owner may still correct.
    const known = state.recheck?.length ? await runIntake(state, deps) : state;
    return { ...await runResearch(known, deps), step: 'review' };
  },

  review: async (state, deps) => {
    // After a changed fact, this asks for what the change has left open.
    const known = await runIntake(state, deps);
    // A corrected product or place needs new research first.
    if (known.step !== state.step) return known;
    const numbers = calculateNumbers(known.facts, deps.playbooks);
    if (numbers === 'need_cost_ceiling') return askCostCeiling(known, deps);
    if (numbers.breakEven <= 0 && !known.acceptedLoss) return askAboutLoss(known, deps, numbers);
    // Saved by itself, so that a failure in the second request does not repeat the first.
    if (!known.buyersFound) return { ...known, buyersFound: await findBuyers(deps, known) };
    const review = await writeReview(deps, known, numbers);
    return { ...known, review, buyersFound: undefined, step: 'strategy' };
  },

  strategy: async (state, deps) => {
    const numbers = numbersForStrategy(state, deps);
    // Only after the playbooks were edited between two sessions.
    if (numbers === 'need_cost_ceiling' || (numbers.breakEven <= 0 && !state.acceptedLoss)) {
      return { ...state, step: 'review' };
    }
    const { strategyChange } = state;
    const next: PlanState = { ...state, strategyChange: undefined, step: 'approval' };
    try {
      const strategy = await writeStrategy(deps, state, numbers, strategyChange);
      const strategyRequests = [...(state.strategyRequests ?? []), ...(strategyChange ? [strategyChange] : [])];
      return { ...next, strategy, strategyRequests };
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

  checks: async (state, deps) => ({ ...await checkAndFix(state, deps), step: 'posts', planUnwritten: true }),

  // After the ads have passed, so that a stop here repeats nothing of theirs and leaves them in plan.md.
  posts: async (state, deps) => {
    const ready = pendingPosts(state).length > 0 && needsPlanFile(state, deps.store)
      ? await savePlan(state, undefined, deps) : state;
    const done = await checkAndFixPosts(await producePosts(ready, deps), deps);
    return savePlan({ ...done, step: 'done' }, undefined, deps);
  },
};

/** The steps between the questions and the approval. After it, the dates of a plan stay as they are. */
const BEFORE_APPROVAL: Step[] = ['research', 'review', 'strategy', 'approval'];

/** Continues from the saved step until plan.md is there. */
export async function runFlow(start: PlanState, given: Deps): Promise<PlanState> {
  const deps = withProgress(given);
  let state = start;
  while (state.step !== 'done') {
    const { step } = state;
    // Also for a start date that has passed since the last session, and for plans from before the calendar.
    if (BEFORE_APPROVAL.includes(step)) state = await askPlanning(state, deps);
    state = await withAcceptedPhoto(state, deps, (current) => STEPS[step](current, deps));
    await deps.store.save(state);
  }
  return showPlan(state, deps);
}
