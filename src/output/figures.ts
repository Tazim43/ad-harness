import { getFact, offerNumbers, type Fact } from '../facts.js';
import { breakEvenParts, formatMoney, formatPercent } from '../money.js';
import { evenShare, raisedDailyBudget, type EvenShare, type StageRules } from '../rules.js';
import type { PlanState } from '../state.js';
import type { Strategy } from '../steps/strategy.js';
import { aboutOrders, currencyOf, guessedBreakEven, type Numbers } from '../steps/review.js';
import type { CostBasis, Stage, StageName } from '../structure.js';

// The lines with figures, shared by the approval screen and the plan. Every line that shows an
// estimated figure, or one worked out from an estimate, says so.

export const CAMPAIGN_NAMES: Record<StageName, string> = {
  single: 'Single', test: 'Test', scale: 'Scale', warm: 'Warm',
};

export const NO_STRATEGY = 'There is no strategy yet, so there are no numbers or campaigns.';
export const BREAK_EVEN_MEANING = 'Break-even is the most you can spend on ads for one order without '
  + 'losing money, with expected returns already taken off.';
export const NOT_GUARANTEED = 'Results are not guaranteed. Every forecast here may turn out wrong.';

/** Which cost a forecast of orders rests on. */
const AT_COST: Record<CostBasis, string> = {
  past: 'at the cost per order of your past ads', range: 'at the high end of the estimated cost per order',
  ceiling: 'at the cost per order you chose',
};

const ESTIMATE = ' (estimate)';
const mark = (guess: boolean) => (guess ? ESTIMATE : '');

export function moneyFor({ facts }: PlanState): (minor: number) => string {
  const currency = currencyOf(facts);
  return (minor) => formatMoney(minor, currency);
}

/** Facts that the working of break-even needs, when they were all answered. */
function hasOffer(facts: Fact[]): boolean {
  return ['price', 'deliveryPaidBy', 'returnRate', 'returnCost'].every((key) => getFact(facts, key))
    && Boolean(getFact(facts, 'productCost') ?? getFact(facts, 'margin'));
}

/** How break-even follows from the owner's figures, one line for each step. */
export function workingLines(state: PlanState, { breakEven }: Numbers): string[] {
  const { facts } = state;
  if (!hasOffer(facts)) return [];
  const money = moneyFor(state);
  const offer = offerNumbers(facts);
  const { profit, loss, keptBp } = breakEvenParts(offer);
  const guess = (...keys: string[]) => mark(keys.some((key) => getFact(facts, key)?.source === 'estimate'));
  const productKeys = ['productCost', 'margin'];
  const delivery = getFact(facts, 'deliveryPaidBy')?.text === 'seller'
    ? `, minus delivery that you pay ${money(offer.sellerDelivery)}`
    : ' (the customer pays for delivery)';
  const lost = offer.resalable
    ? `the cost of one returned order, ${money(offer.returnCost)}`
    : `the cost of one returned order, ${money(offer.returnCost)}, plus the product, `
      + `${money(offer.productCost)}, which cannot be sold again`;
  return [
    `A delivered order leaves ${money(profit)}: price ${money(offer.price)}, minus product cost `
      + `${money(offer.productCost)}${delivery}${guess('price', ...productKeys, 'deliveryCost')}.`,
    `A returned or refused order loses ${money(loss)}: ${lost}`
      + `${guess('returnCost', ...(offer.resalable ? [] : productKeys))}.`,
    `${formatPercent(offer.returnRateBp)} of orders are returned or refused, so `
      + `${formatPercent(keptBp)} are kept${guess('returnRate')}.`,
    `Break-even: ${formatPercent(keptBp)} of ${money(profit)}, minus `
      + `${formatPercent(offer.returnRateBp)} of ${money(loss)}, gives ${money(breakEven)}`
      + `${mark(guessedBreakEven(facts))}.`,
    ...(breakEven > 0 ? [] : [`${breakEven < 0 ? 'That is below zero, so nothing' : 'Nothing'} `
      + 'is left to spend on ads.']),
  ];
}

export function numberLines(state: PlanState, numbers: Numbers): string[] {
  const { facts } = state;
  const money = moneyFor(state);
  const { expected, expectedOrders, breakEven } = numbers;
  const price = getFact(facts, 'price')?.value;
  const budget = getFact(facts, 'budget')?.value;
  const guess = mark(expected.source === 'estimate');
  const source = expected.basis === 'past' ? ' (from your past ads)' : guess;
  const cost = expected.low === expected.high
    ? `${money(expected.high)}${source}`
    : `${money(expected.low)} to ${money(expected.high)}${source}. The plan uses the high end.`;
  return [
    ...(price === undefined ? [] : [`Price: ${money(price)}`]),
    ...(budget === undefined ? [] : [`Total ad budget: ${money(budget)}`]),
    `Break-even ad cost per order: ${money(breakEven)}${mark(guessedBreakEven(facts))}`,
    `Expected ad cost per order: ${cost}`,
    ...(expected.note ? [expected.note] : []),
    // A forecast, whatever it rests on.
    `Orders from this budget: ${aboutOrders(expectedOrders)}${ESTIMATE}`,
  ];
}

export function budgetLine(state: PlanState, stage: Stage): string {
  const money = moneyFor(state);
  return `${money(stage.dailyBudget)} a day for ${stage.days} days, ${money(stage.budget)} in total`;
}

const inDays = (days: number) => (days === 1 ? '1 day' : `${days} days`);

/** In which order the campaigns run, as in the calendar. Empty for a single campaign. */
export function orderNote(state: PlanState, { stages }: Numbers): string[] {
  const scale = stages.find(({ name }) => name === 'scale');
  const warm = stages.find(({ name }) => name === 'warm');
  if (!scale) return [];
  if (!warm) {
    return ['Campaigns run one after the other. Do not start the next one until you have judged the one before.'];
  }
  const extra = warm.days - scale.days;
  const when = extra < 0 ? `during the last ${inDays(warm.days)} of scale`
    : `from the first day of scale${extra > 0 ? `, and for ${inDays(extra)} after it` : ' to its last'}`;
  return ['Scale follows the test. Do not start scale until you have judged the test. Warm runs '
    + `${when}. While both run, you pay two daily budgets, together `
    + `${moneyFor(state)(scale.dailyBudget + warm.dailyBudget)} a day. Your total budget stays the same.`];
}

export function adCountLine(newAds: number, { winnerSlots }: Stage): string {
  return `${newAds} new ${newAds === 1 ? 'ad' : 'ads'}`
    + (winnerSlots ? `, plus ${winnerSlots} winners from the test` : '');
}

/** Why there are no rules, in the one case where that happens. */
export function noRulesReason({ breakEven }: Numbers): string {
  const why = breakEven < 0
    ? 'you lose money on each order before any ad is paid for'
    : 'each order only just covers its costs, so any ad spending would lose money on each order';
  return `There are no stop or raise rules: at these figures ${why}.`;
}

export const COST_PER_ORDER = 'Cost per order is the money spent on an ad divided by the orders '
  + 'placed because of it. Count each order when it is placed. Returns are already allowed for.';
export const GUESSED_SETTINGS = 'The numbers of orders to wait for and the size of each raise are '
  + 'starting guesses. Change them as you learn from your own results.';

/** What to do, for one campaign. */
export function ruleLines(state: PlanState, numbers: Numbers, rule: StageRules): string[] {
  const money = moneyFor(state);
  const guess = mark(guessedBreakEven(state.facts));
  const daily = numbers.stages.find(({ name }) => name === rule.stage)?.dailyBudget;
  const raised = daily === undefined ? ''
    : ` That takes the daily budget from ${money(daily)} to `
      + `${money(raisedDailyBudget(daily, rule.raiseByPercent))}. The campaign's money then runs out `
      + 'sooner than planned, unless you add more.';
  return [
    `Stop an ad when it has spent ${money(rule.stopSpend)} without an order${guess}.`,
    `Stop an ad when, after ${rule.judgeAfterOrders} orders or more, one order costs more than `
      + `${money(rule.stopCostPerOrder)}${guess}.`,
    `Keep an ad running while one order costs ${money(rule.stopCostPerOrder)} or less${guess}.`,
    `Raise the budget by ${rule.raiseByPercent}% when, after at least ${rule.raiseAfterOrders} `
      + `orders, one order costs less than ${money(rule.raiseCostPerOrder)}${guess}.${raised}`,
  ];
}

/** The ads that share a campaign's budget: the written ones, or the planned ones, and the winners. */
function shareFor(state: PlanState, numbers: Numbers, rule: StageRules): EvenShare | null {
  const stage = numbers.stages.find(({ name }) => name === rule.stage);
  if (!stage) return null;
  const written = (state.ads ?? []).filter((ad) => ad.stage === stage.name).length;
  return evenShare({
    budget: stage.budget,
    ads: (written || stage.newAds) + stage.winnerSlots,
    costPerOrder: numbers.expected.high,
    judgeAfterOrders: rule.judgeAfterOrders,
  });
}

/** What a campaign with several ads can show, for the plan. */
export function shareText(state: PlanState, strategy: Strategy, rule: StageRules): string[] {
  const share = shareFor(state, strategy.numbers, rule);
  if (!share) return [];
  const money = moneyFor(state);
  // Only a test whose winners are picked by orders has a second measure to fall back on.
  const byOrders = (getFact(state.facts, 'goal')?.text ?? 'orders') === 'orders';
  const fallback = rule.stage === 'test' && byOrders && strategy.winnerRule;
  return [[
    `If the budget is shared evenly, each of the ${share.ads} ads gets about `
      + `${money(share.adBudget)}, which could bring ${aboutOrders(share.orders)}${ESTIMATE} ${AT_COST[strategy.numbers.expected.basis]}.`,
    'Meta does not share it evenly: some ads get much more than others.',
    ...(share.enoughToJudge ? [] : [
      `Many of the ads may not reach the ${rule.judgeAfterOrders} orders needed to judge their `
        + 'cost per order, so the cost per order is a first sign and not proof. The stop rule for '
        + 'an ad with no orders still applies.',
      ...(fallback ? [`If no ad reaches ${rule.judgeAfterOrders} orders, use the second measure `
        + 'in the rule for choosing winners.'] : []),
    ]),
  ].join(' ')];
}

/** The same in one line, for the approval screen. */
export function shareLine(state: PlanState, numbers: Numbers, rule: StageRules): string[] {
  const share = shareFor(state, numbers, rule);
  if (!share) return [];
  return [`Even share: ${moneyFor(state)(share.adBudget)} for each of ${share.ads} ads, `
    + `${aboutOrders(share.orders)} each${ESTIMATE} ${AT_COST[numbers.expected.basis]}. Meta does not share evenly`
    + `${share.enoughToJudge ? '' : ', so cost per order is only a first sign, not proof'}.`];
}
