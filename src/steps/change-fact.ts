import { describeFact, FIELDS } from '../answers.js';
import type { Deps } from '../deps.js';
import { CORE_KEYS, getFact, publicFacts, setFact, type CoreKey, type Fact } from '../facts.js';
import { askNewAnswer, isShownNumber, PHOTO_LABEL } from '../intake.js';
import { oneLine } from '../output/text.js';
import type { PlanState } from '../state.js';
import { isOpenField } from './questions.js';

/** Everything that rests on an approved strategy. */
export const WITHOUT_ADS = {
  approvedAt: undefined, ads: undefined, captions: undefined, issues: undefined,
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

/** The state with the new answer, back at the review and without anything built on the old one. */
function withNewAnswer(state: PlanState, fact: Fact): PlanState {
  const dependents: string[] = DEPENDENTS[fact.key as CoreKey] ?? [];
  const facts = setFact(state.facts, fact).filter(({ key }) => !dependents.includes(key));
  const next: PlanState = {
    ...state, ...WITHOUT_ADS, review: undefined, buyersFound: undefined, strategy: undefined,
    strategyChange: undefined, strategyRequests: undefined,
    lostRequests: [...(state.lostRequests ?? []), ...requestsIn(state)],
    step: 'review', acceptedLoss: false, facts,
    // The number of past orders may be unknown because nothing had been spent.
    askAgain: CORE_KEYS.filter((key) => dependents.includes(key)
      && (key === 'pastOrders' || getFact(state.facts, key))),
    skipped: state.skipped?.filter((what) => what !== fact.key && !dependents.includes(what)),
    // An answer such as "only 1000 this week" would let the ads show the old price.
    ...((fact.key === 'price' || fact.key === 'currency')
      && { recheck: publicFacts(facts).filter(isShownNumber).map(({ key }) => key) }),
  };
  return fact.key !== 'photo' ? next
    : { ...next, photoChecked: false, toCheck: [], facts: facts.filter((one) => !isFromPhoto(one)) };
}

/** Lets the owner change or add one answer. Gives back the same state if nothing changed. */
export async function changeFact(state: PlanState, deps: Deps): Promise<PlanState> {
  const given = state.facts.filter(({ source }) => source === 'you' || source === 'estimate');
  const open = openFields(state, deps);
  const choice = await deps.ui.choose('Which answer do you want to change?', [
    ...given.map((fact) => describeFact(fact) + (fact.source === 'estimate' ? ' (estimate)' : '')),
    ...open.map((key) => `${FIELDS[key].label}: not answered${ASSUMED[key] ? `, ${ASSUMED[key]}` : ''}`),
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
  const lost = requestsIn(state);
  if (lost.length > 0) {
    deps.ui.say('The strategy will be written again from the start, without what you asked for '
      + `before: ${quoteAll(lost)}. You can ask for it again when you see the new strategy.`);
  }
  return withNewAnswer(state, fact);
}
