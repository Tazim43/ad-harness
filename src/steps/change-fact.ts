import { commandIn, describeFact, fieldFor, FIELDS, sourceMark } from '../answers.js';
import type { Deps } from '../deps.js';
import { CORE_KEYS, getFact, isPlanningKey, publicFacts, setFact, type CoreKey, type Fact } from '../facts.js';
import { askNewAnswer, askPlannedCost, isShownNumber, PHOTO_LABEL } from '../intake.js';
import { oneLine } from '../output/text.js';
import { researchAgain } from '../research.js';
import { formatMoney } from '../money.js';
import type { PlanState } from '../state.js';
import type { Ui } from '../ui.js';
import { isOpenField } from './questions.js';
import { calculateNumbers, currencyOf } from './review.js';

/** Everything that rests on an approved strategy. */
export const WITHOUT_ADS = {
  approvedAt: undefined, ads: undefined, captions: undefined, posts: undefined, postsToWrite: undefined,
  issues: undefined,
} satisfies Partial<PlanState>;

/**
 * Answers that a new answer makes wrong. They are asked again, unless they are no longer needed:
 * the product cost gives what is left from a sale, and the other way round.
 */
const DEPENDENTS: Partial<Record<CoreKey, CoreKey[]>> = {
  currency: CORE_KEYS.filter((key) => FIELDS[key].kind === 'money'),
  price: ['margin'],
  productCost: ['margin'],
  margin: ['productCost'],
  pastSpend: ['pastOrders'],
  // The same amount means the cost of the shop or the charge for the customer, and only one is private.
  deliveryPaidBy: ['deliveryCost'],
};

const isFromPhoto = (fact: Fact) => fact.source === 'photo' || fact.label === PHOTO_LABEL;

/** What the plan does while an answer is missing. */
const ASSUMED: Partial<Record<CoreKey, string>> = {
  goal: 'the plan aims for orders',
  resalable: 'the plan assumes they can',
  pastSpend: 'the plan uses an estimate of what one order costs',
  pastOrders: 'the plan uses an estimate of what one order costs',
};

/** Answers that were skipped or never asked, and that would change the plan. */
function openFields(state: PlanState, deps: Deps): CoreKey[] {
  return CORE_KEYS.filter((key) => isOpenField(deps, { ...state, skipped: undefined }, key)
    // The spending comes first, and then leads to this question.
    && !(key === 'pastOrders' && !getFact(state.facts, 'pastSpend')));
}

export const quoteAll = (requests: string[]) => requests.map((one) => `"${oneLine(one)}"`).join(', ');

/** What the owner asked for in the strategy, which a new strategy will not know about. */
const requestsIn = ({ strategyRequests = [], strategyChange }: PlanState) =>
  [...strategyRequests, ...(strategyChange ? [strategyChange] : [])];

/** Back at the review, without the strategy and everything that was built on it. */
const withoutStrategy = (state: PlanState): PlanState => ({
  ...state, ...WITHOUT_ADS, review: undefined, strategy: undefined, strategyChange: undefined,
  strategyRequests: undefined, lostRequests: [...(state.lostRequests ?? []), ...requestsIn(state)],
  step: 'review',
});

/** Says what the new strategy will not know about. */
function sayWhatIsLost(state: PlanState, ui: Ui): void {
  const lost = requestsIn(state);
  if (lost.length > 0) {
    ui.say('The strategy will be written again from the start, without what you asked for '
      + `before: ${quoteAll(lost)}. You can ask for it again when you see the new strategy.`);
  }
}

/** The state with the new answer, back at the review and without anything built on the old one. */
function withNewAnswer(state: PlanState, fact: Fact): PlanState {
  const dependents: string[] = DEPENDENTS[fact.key as CoreKey] ?? [];
  const facts = setFact(state.facts, fact).filter(({ key }) => !dependents.includes(key));
  const next: PlanState = {
    ...withoutStrategy(state), buyersFound: undefined, acceptedLoss: false, facts,
    // The number of past orders may be unknown because nothing had been spent.
    askAgain: CORE_KEYS.filter((key) => dependents.includes(key)
      && (key === 'pastOrders' || getFact(state.facts, key))),
    skipped: state.skipped?.filter((what) => what !== fact.key && !dependents.includes(what)),
    // An answer such as "only 1000 this week" would let the ads show the old price.
    ...((fact.key === 'price' || fact.key === 'currency')
      // By the old facts, because a question with the old price is no longer public after the change.
      && { recheck: publicFacts(state.facts).filter(isShownNumber).map(({ key }) => key) }),
  };
  return fact.key !== 'photo' ? next
    : { ...next, photoChecked: false, toCheck: [], facts: facts.filter((one) => !isFromPhoto(one)) };
}

/** Lets the owner change or add one answer. Gives back the same state if nothing changed. */
export async function changeFact(state: PlanState, deps: Deps): Promise<PlanState> {
  // The cost per order has a choice of its own.
  const given = state.facts.filter(({ key, source }) =>
    key !== 'costCeiling' && (source === 'you' || source === 'estimate' || source === 'suggested'));
  const open = openFields(state, deps);
  const choice = await deps.ui.choose('Which answer do you want to change?', [
    ...given.map((fact) => describeFact(fact) + sourceMark(fact)),
    ...open.map((key) => `${fieldFor(key, state.facts).label}: not answered${ASSUMED[key] ? `, ${ASSUMED[key]}` : ''}`),
    'None of them',
  ]);
  const old = given[choice];
  const key = old?.key ?? open[choice - given.length];
  const fact = key && await askNewAnswer(state, deps, key);
  const same = fact && old && fact.key !== 'photo' && fact.text === old.text
    && fact.value === old.value && fact.source === old.source && fact.private === old.private;
  if (!fact || same) {
    deps.ui.say('Nothing was changed.');
    return state;
  }
  // Only the new posts rest on these, so everything else stays.
  if (isPlanningKey(fact.key)) return { ...state, posts: undefined, facts: setFact(state.facts, fact) };
  sayWhatIsLost(state, deps.ui);
  const next = withNewAnswer(state, fact);
  sayIfCostIsNew(state, next, deps.ui);
  if (fact.key === 'product') {
    deps.ui.say('If this is a different product, also change the photo and your other answers, or start a new plan.');
  }
  return { ...next, ...researchAgain(state, fact.key, deps.ui) };
}

/** The figures may have rested on the range or on past results, while a cost of the owner was saved. */
function sayIfCostIsNew({ strategy }: PlanState, { facts, askAgain }: PlanState, ui: Ui): void {
  const cost = getFact(facts, 'costCeiling');
  const spent = getFact(facts, 'pastSpend')?.value;
  const orders = getFact(facts, 'pastOrders')?.value;
  if (!cost || !strategy || strategy.numbers.expected.basis === 'ceiling' || (spent && orders)) return;
  const unless = spent && askAgain?.includes('pastOrders') ? ', unless your past ads give one' : '';
  ui.say(`The new plan will use the cost per order you gave earlier, ${cost.text} (an estimate)${unless}. `
    + 'You can change or remove it when you see the new strategy.');
}

/** What the owner chooses for the cost per order. Undefined leaves it as it is. */
async function askCost(state: PlanState, deps: Deps): Promise<Fact[] | undefined> {
  const old = getFact(state.facts, 'costCeiling');
  const inUse = state.strategy?.numbers.expected.basis === 'ceiling';
  const without = state.facts.filter((fact) => fact !== old);
  const numbers = calculateNumbers(without, deps.playbooks);
  // Without a range in the settings, the plan cannot do without the owner's amount.
  if (old && !inUse && numbers !== 'need_cost_ceiling') {
    const choice = await deps.ui.chooseOr(
      `You gave a cost per order earlier, ${old.text}, but the figures of this plan do not use it.`,
      ['Enter the amount to use', 'Forget that amount, and keep the plan as it is', 'Go back without a change'], commandIn);
    if (choice === 1) return without;
    if (choice !== 0) return undefined;
  } else if (old && numbers !== 'need_cost_ceiling') {
    const money = (minor: number) => formatMoney(minor, currencyOf(state.facts));
    const { low, high } = numbers.expected;
    const choice = await deps.ui.chooseOr(`The plan uses the cost per order you chose, ${old.text} (an estimate).`, [
      'Enter another amount',
      `Remove it, and use the starting estimate of ${low === high ? money(high) : `${money(low)} to ${money(high)}`}`,
      'Go back without a change'], commandIn);
    if (choice === 1) return without;
    if (choice !== 0) return undefined;
  }
  const fact = await askPlannedCost(state, deps);
  return !fact || (inUse && fact.value === old?.value) ? undefined : setFact(state.facts, fact);
}

/** Lets the owner choose the cost per order, or take it back. The same state if nothing changed. */
export async function changeCost(state: PlanState, deps: Deps): Promise<PlanState> {
  const facts = await askCost(state, deps);
  if (!facts) {
    deps.ui.say('Nothing was changed.');
    return state;
  }
  // The amount that was taken out had no part in the figures.
  if (!getFact(facts, 'costCeiling') && state.strategy?.numbers.expected.basis === 'range') return { ...state, facts };
  sayWhatIsLost(state, deps.ui);
  const { review } = state;
  return { ...withoutStrategy(state), facts,
    // Who buys does not depend on the cost.
    ...(review && { buyersFound: { buyers: review.buyers, objections: review.objections } }) };
}
