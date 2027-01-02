import { commandIn } from '../answers.js';
import type { Deps } from '../deps.js';
import { renderStrategy } from '../output.js';
import { askPlanning, openPlanning } from '../intake.js';
import type { PlanState } from '../state.js';
import { changeCost, changeFact, quoteAll, WITHOUT_ADS } from './change-fact.js';
import { chooseOne } from './choose-one.js';

const APPROVE = 'Yes, write the ads';
const CHANGE_STRATEGY = 'Change who the ads are for';
const CHANGE_FACT = 'Change one of my answers, such as the price or the budget';
const CHANGE_COST = 'Use a different cost per order';

/** Undefined if the owner has changed their mind. */
async function askWhatToChange({ ui }: Deps): Promise<string | undefined> {
  for (;;) {
    const typed = (await ui.ask('What should be different? Say it in your own words, such as '
      + '"aim at younger people".\nThe budget and other figures follow from your answers. To go '
      + 'back, type "skip".')).trim();
    if (commandIn(typed)) return undefined;
    if (typed !== '') return typed;
  }
}

/** Shows the strategy and waits for a decision. Only a clear yes leads to the ads. */
export async function askApproval(state: PlanState, deps: Deps): Promise<PlanState> {
  const { ui, now } = deps;
  if (!state.strategy) return { ...state, step: 'review' };
  ui.say(renderStrategy(state));
  if (state.lostRequests?.length) {
    ui.say(`This strategy does not include what you asked for before: ${quoteAll(state.lostRequests)}. `
      + `To ask for it again, choose "${CHANGE_STRATEGY}".`);
  }
  // Past results come first, so a chosen cost would change nothing.
  const canChangeCost = state.strategy.numbers.expected.basis !== 'past';
  if (!canChangeCost) {
    ui.say('The cost per order comes from your past ads, which are a better guide than an estimate. '
      + `If those numbers are wrong, choose "${CHANGE_FACT}".`);
  }
  for (;;) {
    const choice = await chooseOne(ui, 'Do you approve this strategy?',
      [APPROVE, CHANGE_STRATEGY, CHANGE_FACT, ...(canChangeCost ? [CHANGE_COST] : [])],
      'I write no ads until you choose. To decide later, press Ctrl-C. Everything is saved.');
    // The start date can pass while the screen is open. The new one is shown before approval.
    if (choice === 0 && openPlanning(state, deps).length > 0) return askPlanning(state, deps);
    if (choice === 0) return { ...state, approvedAt: now().toISOString(), step: 'ads' };
    if (choice === 1) {
      const strategyChange = await askWhatToChange(deps);
      // The old strategy stays until the new one is there, because the change builds on it.
      if (strategyChange) {
        return { ...state, ...WITHOUT_ADS, lostRequests: undefined, strategyChange, step: 'strategy' };
      }
    } else {
      const changed = await (choice === 2 ? changeFact : changeCost)(state, deps);
      if (changed !== state) return changed;
    }
  }
}
