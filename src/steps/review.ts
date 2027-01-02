import { z } from 'zod';
import { answerText } from '../answers.js';
import type { Deps } from '../deps.js';
import { getFact, isPlanningKey, offerNumbers, publicFacts, type Fact } from '../facts.js';
import { asData, askModel, DATA_RULE } from '../models/ask.js';
import { breakEven, formatMoney, formatPercent } from '../money.js';
import type { PlaybookName, Playbooks } from '../playbooks.js';
import { measuringRules, type StageRules } from '../rules.js';
import type { PlanState } from '../state.js';
import { expectedCost, planStructure, type ExpectedCost, type Stage, type Warning } from '../structure.js';
import {
  askWithoutWebNumbers, findingsBlock, ownerLanguage, PEOPLE_ONLY, photoDetailsBlock, publicFactsBlock, text, webRule,
} from './prompt-parts.js';

/** Every figure of the plan. All of it comes from code. */
export interface Numbers {
  breakEven: number;
  expected: ExpectedCost;
  expectedOrders: number;
  stages: Stage[];
  warnings: Warning[];
  rules: StageRules[];
}

export interface Review {
  buyers: { who: string; why: string }[];
  objections: { objection: string; answer: string }[];
  /** The model's own doubts about the offer. */
  concerns: string[];
  /** Written by code only, so every figure in them is calculated. */
  warnings: string[];
}

export function calculateNumbers(facts: Fact[], playbooks: Playbooks): Numbers | 'need_cost_ceiling' {
  const offer = offerNumbers(facts);
  const budget = getFact(facts, 'budget')?.value;
  if (budget === undefined) throw new Error('A number is missing: budget.');
  const expected = expectedCost({
    price: offer.price,
    pastSpend: getFact(facts, 'pastSpend')?.value,
    pastOrders: getFact(facts, 'pastOrders')?.value,
    ceiling: getFact(facts, 'costCeiling')?.value,
    range: playbooks.structure.costPerOrderPercentOfPrice,
  });
  if (!expected) return 'need_cost_ceiling';
  const most = breakEven(offer);
  const plan = planStructure({ budget, expected, breakEven: most, settings: playbooks.structure });
  return {
    breakEven: most, expected, ...plan,
    rules: measuringRules(plan.stages, most, playbooks.measuring),
  };
}

export function currencyOf(facts: Fact[]): string {
  const currency = getFact(facts, 'currency')?.text;
  if (!currency) throw new Error('An answer is missing: currency.');
  return currency;
}

const OFFER_KEYS = ['price', 'productCost', 'margin', 'deliveryCost', 'returnRate', 'returnCost'];

/** True when break-even rests on a guess. */
export const guessedBreakEven = (facts: Fact[]) =>
  OFFER_KEYS.some((key) => getFact(facts, key)?.source === 'estimate');

export const aboutOrders = (orders: number) => (orders === 0 ? 'less than one order'
  : orders === 1 ? 'about 1 order' : `about ${orders} orders`);

/** What one order costs in ads, as the start of a sentence that says where the figure is from. */
export function costSentence({ basis, high }: ExpectedCost, money: (minor: number) => string): string {
  if (basis === 'past') return `Your past ads cost ${money(high)} for each order`;
  return `One order could cost up to ${money(high)} in ads (an estimate${
    basis === 'ceiling' ? ': the cost per order you chose' : ''})`;
}

/** The warnings that follow from the numbers, worded here so that every figure is right. */
function numberWarnings(facts: Fact[], numbers: Numbers, playbooks: Playbooks): string[] {
  const money = (minor: number) => formatMoney(minor, currencyOf(facts));
  const { expected, expectedOrders, breakEven: most, warnings } = numbers;
  const offer = offerNumbers(facts);
  const guess = guessedBreakEven(facts) ? ' (an estimate)' : '';
  const ranged = expected.low < expected.high;
  const ceiling = expected.basis === 'ceiling';
  const cost = expected.basis !== 'range' ? costSentence(expected, money)
    : ranged
      ? `One order could cost up to ${money(expected.high)} in ads (estimates run from `
        + `${money(expected.low)} to ${money(expected.high)}, and the plan uses the high end)`
      : `One order is estimated to cost ${money(expected.high)} in ads`;
  const alsoCheck = offer.sellerDelivery > 0 ? 'let the customer pay for delivery or find a cheaper courier'
    : offer.returnRateBp > 0 ? 'cut down returned orders'
    : 'make the offer stronger, for example with a set of two';
  const fix = `raise the price or lower the product cost, or ${alsoCheck}`;

  const out: string[] = [];
  const losing = warnings.includes('loses_before_ads') || warnings.includes('cost_above_break_even');
  if (warnings.includes('loses_before_ads')) {
    const left = most === 0
      ? `Each order only just covers its costs${guess}, with expected returns already allowed for, `
        + 'so nothing is left for ads.'
      : `You lose about ${money(Math.abs(most))}${guess} on each order placed, before any ad is `
        + 'paid for, with expected returns already allowed for.';
    out.push(`${left} Before spending on ads, ${fix}.`);
  } else if (losing) {
    // With break-even inside the range, some of the estimates still leave a profit.
    const chance = ceiling || most > expected.low ? 'could' : 'are likely to';
    const where = ceiling ? 'At the cost per order you chose, these'
      : ranged ? 'At the high end of the estimate, these' : 'These';
    const outcome = expected.high === most
      ? `${where} ads would only just break even` : `These ads ${chance} lose money`;
    out.push(`${outcome}. ${cost}. The most you can spend on ads per order `
      + 'without losing money, with expected returns already allowed for, is '
      + `${money(most)}${guess}. First ${fix}.`);
  }

  const pastSpend = getFact(facts, 'pastSpend')?.value ?? 0;
  const noOrders = pastSpend > 0 && getFact(facts, 'pastOrders')?.value === 0;
  if (noOrders) {
    out.push(`Your past ads cost ${money(pastSpend)} and brought no orders, so they could not be `
      + 'used to work out a cost per order. Before spending again, check what stopped people, such '
      + 'as the price, the offer or slow replies.');
  }

  if (warnings.includes('tiny_budget')) {
    const orders = aboutOrders(expectedOrders);
    const budget = `Your budget of ${money(getFact(facts, 'budget')!.value!)}`;
    // The loss warning has already dealt with the cost of an order.
    const size = losing
      ? `${budget} is also small, covering ${orders} at the expected ad cost (an estimate).`
      : `${budget} is small. ${cost}, so your budget covers ${orders} (an estimate).`;
    // More money would not help while something else stops the orders.
    const first = [...(losing ? ['the offer'] : []), ...(noOrders ? ['what stopped orders'] : [])];
    const advice = first.length > 0
      ? `Fix ${first.join(' and ')} first, and do not put more money into ads until then.`
      : 'To fix this, raise the budget. If you cannot, do not judge the ads from this run alone.';
    out.push(`${size} That is too few to judge an ad fairly, which takes about `
      + `${playbooks.structure.tinyBudgetOrders}. ${advice}`);
  }
  return out;
}

/** The figures as text. The model never sees an amount that it would have to convert. */
function figures(facts: Fact[], numbers: Numbers): string {
  const money = (minor: number) => formatMoney(minor, currencyOf(facts));
  const offer = offerNumbers(facts);
  const { expected } = numbers;
  const guess = { past: ' (from past results)', range: ' (an estimate)',
    ceiling: ' (an estimate: the cost per order the owner chose)' }[expected.basis];
  const lines = [
    `Price: ${money(offer.price)}`,
    `Total ad budget: ${money(getFact(facts, 'budget')!.value!)}`,
    `Share of orders returned: ${formatPercent(offer.returnRateBp)}`
      + (getFact(facts, 'returnRate')?.source === 'estimate' ? ' (an estimate)' : ''),
    `Break-even ad cost per order${guessedBreakEven(facts) ? ' (an estimate)' : ''}: `
      + money(numbers.breakEven),
    `Expected ad cost per order${guess}: ${expected.low === expected.high
      ? money(expected.high) : `${money(expected.low)} to ${money(expected.high)}`}`,
    ...(expected.note ? [`Note: ${expected.note}`] : []),
    `Expected orders from the budget (an estimate): ${numbers.expectedOrders}`,
    ...numbers.stages.map((stage) => `Campaign "${stage.name}": ${money(stage.budget)} over `
      + `${stage.days} days, about ${money(stage.dailyBudget)} a day, ${stage.newAds} new ads`
      + (stage.winnerSlots ? ` beside ${stage.winnerSlots} earlier winners` : '')),
    ...numbers.rules.map((rule) => `Rules for "${rule.stage}": stop an ad that has spent `
      + `${money(rule.stopSpend)} without an order. After ${rule.judgeAfterOrders} orders, stop it `
      + `if one order costs more than ${money(rule.stopCostPerOrder)}. After ${rule.raiseAfterOrders} `
      + `orders below ${money(rule.raiseCostPerOrder)} each, raise the budget by ${rule.raiseByPercent}%.`),
  ];
  return lines.join('\n');
}

/**
 * All facts about the offer with where they came from, and which of them no ad may show. Without the
 * facts for the calendar, a change of those needs no new review.
 */
function factsBlock(facts: Fact[]): string {
  const shown = new Set(publicFacts(facts));
  return asData('facts', facts.filter(({ key }) => key !== 'photo' && !isPlanningKey(key)).map((fact) => ({
    about: fact.label,
    answer: answerText(fact),
    source: fact.source,
    ...(fact.source === 'photo' && { unconfirmed: true }),
    ...(!shown.has(fact) && { neverInAds: true }),
  })));
}

/** The instructions that the requests about buyers, the offer and the strategy share. */
export function plannerSystem(
  role: string, state: PlanState, names: PlaybookName[], playbooks: Playbooks,
): string {
  return `You plan Facebook and Instagram ads together with a shop owner who is not used to making ads. ${role}

${DATA_RULE}

Rules:
- Never work out, change or invent a number. Use one only as it is given to you.
- Never promise sales, orders or any other result. Say what to test or check.
- Claim nothing about the product or the offer that the facts do not say.
- Write every text in ${ownerLanguage(state)}. Keep names and labels as given. Use plain words.${webRule(state)}

${names.map((name) => `# Playbook: ${name}\n${playbooks.text[name]}`).join('\n\n')}`;
}

const buyersSchema = z.object({
  buyers: z.array(z.object({
    who: text.describe('A kind of buyer and their situation'),
    why: text.describe('The reason this buyer would care'),
  })).min(1),
  objections: z.array(z.object({
    objection: text.describe('What stops this buyer from ordering'),
    answer: text.describe('How to answer it using only known facts, or what the owner should find out'),
  })),
});

const concernsSchema = z.object({
  concerns: z.array(z.string()).describe('Weak points of the offer itself. Empty if there are none'),
});

/** Who buys and what stops them. The ads build on this, so the request holds no private fact. */
export function findBuyers(
  { model, playbooks }: Deps, start: PlanState,
): Promise<Pick<Review, 'buyers' | 'objections'>> {
  return askWithoutWebNumbers(model, start, (state) => ({
    label: 'buyers',
    system: plannerSystem('Say who is likely to buy this product, and what may stop them.',
      state, ['angles', 'meta-policy'], playbooks) + (webRule(state) && `\n\n${PEOPLE_ONLY}`),
    prompt: `${publicFactsBlock(state.facts)}${photoDetailsBlock(state.facts,
      'They may help you picture the product. Do not rely on them:')}${findingsBlock(state)}

Give the likely buyers and what may stop them from ordering.`,
    schema: buyersSchema,
  }), ({ buyers, objections }) => [...buyers.flatMap(({ who, why }) => [who, why]),
    ...objections.flatMap(({ objection, answer }) => [objection, answer])]);
}

/** Who buys, what stops them, and what is weak. Warnings about the numbers come from code. */
export async function writeReview(deps: Deps, state: PlanState, numbers: Numbers): Promise<Review> {
  const fromNumbers = numberWarnings(state.facts, numbers, deps.playbooks);
  const { buyers, objections } = state.buyersFound ?? await findBuyers(deps, state);
  const { concerns } = await askModel(deps.model, {
    label: 'review',
    system: `${plannerSystem('Review the offer before any ad is written. Be direct and kind.', state,
      ['offers', 'angles', 'structure', 'objectives', 'measuring', 'meta-policy'], deps.playbooks)}

About the data in this request:
- A figure marked as an estimate is called an estimate whenever you mention it.
- A fact marked "neverInAds" is private. Only the owner reads your answer, so you may mention it, but never suggest putting it in an ad.
- A fact marked "unconfirmed" was seen in the photo and not checked by the owner. Do not rely on it.${webRule(state) && `
- When a concern rests on a web page, say that it comes from the web and may not fit this shop. A cost or price from the web never replaces a figure worked out by the tool.`}`,
    prompt: `${asData('first message', state.idea)}

${factsBlock(state.facts)}

Figures worked out by the tool:
${figures(state.facts, numbers)}

The owner already sees these warnings about the numbers. Do not repeat them:
${fromNumbers.map((warning) => `- ${warning}`).join('\n') || '- none'}${findingsBlock(state)}

Give any weak points of the offer.`,
    schema: concernsSchema,
  });
  return {
    buyers, objections,
    concerns: concerns.map((concern) => concern.trim()).filter(Boolean),
    warnings: fromNumbers,
  };
}
