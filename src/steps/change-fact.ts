import { describeFact, FIELDS } from '../answers.js';
import type { Deps } from '../deps.js';
import { CORE_KEYS, getFact, setFact, type CoreKey, type Fact } from '../facts.js';
import { askNewAnswer, PHOTO_LABEL } from '../intake.js';
import type { PlanState } from '../state.js';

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

/** The state with the new answer, back at the review and without anything built on the old one. */
function withNewAnswer(state: PlanState, fact: Fact): PlanState {
  const dependents: string[] = DEPENDENTS[fact.key as CoreKey] ?? [];
  const facts = setFact(state.facts, fact).filter(({ key }) => !dependents.includes(key));
  const next: PlanState = {
    ...state, ...WITHOUT_ADS, review: undefined, strategy: undefined, strategyChange: undefined,
    step: 'review', acceptedLoss: false, facts,
    // The number of past orders may be unknown because nothing had been spent.
    askAgain: CORE_KEYS.filter((key) => dependents.includes(key)
      && (key === 'pastOrders' || getFact(state.facts, key))),
    skipped: state.skipped?.filter((what) => !dependents.includes(what)),
  };
  return fact.key !== 'photo' ? next
    : { ...next, photoChecked: false, toCheck: [], facts: facts.filter((one) => !isFromPhoto(one)) };
}

/** Lets the owner change one answer. Gives back the same state if nothing changed. */
export async function changeFact(state: PlanState, deps: Deps): Promise<PlanState> {
  const given = state.facts.filter(({ source }) => source === 'you' || source === 'estimate');
  const choice = await deps.ui.choose('Which answer do you want to change?', [
    ...given.map((fact) => describeFact(fact) + (fact.source === 'estimate' ? ' (estimate)' : '')),
    'None of them',
  ]);
  const old = given[choice];
  const fact = old && await askNewAnswer(state, deps, old);
  const same = fact && fact.key !== 'photo' && fact.text === old.text && fact.value === old.value
    && fact.source === old.source && fact.private === old.private;
  if (!fact || same) {
    deps.ui.say('Nothing was changed.');
    return state;
  }
  return withNewAnswer(state, fact);
}
