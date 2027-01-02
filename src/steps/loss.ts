import type { Deps } from '../deps.js';
import { formatMoney } from '../money.js';
import type { PlanState } from '../state.js';
import { changeFact } from './change-fact.js';
import { chooseOne } from './choose-one.js';
import { currencyOf, guessedBreakEven, type Numbers } from './review.js';

/** Every order loses money. Only the owner can decide to go on, or change an answer. */
export async function askAboutLoss(
  state: PlanState, deps: Deps, { breakEven }: Numbers,
): Promise<PlanState> {
  const guess = guessedBreakEven(state.facts) ? ' (an estimate)' : '';
  const loss = formatMoney(Math.abs(breakEven), currencyOf(state.facts));
  deps.ui.say(breakEven === 0
    ? `Each order only just covers its costs${guess}, so nothing is left for ads. Every order that `
      + 'comes from an ad would lose money.'
    : `Every order loses money before ads: about ${loss}${guess} for each one. Ads would add to that loss.`);
  const choice = await chooseOne(deps.ui, 'What do you want to do?',
    ['Change one of my answers', 'Continue anyway'],
    'Please choose one of the two. I will not go on with a loss unless you say so.');
  return choice === 0 ? changeFact(state, deps) : { ...state, acceptedLoss: true };
}
