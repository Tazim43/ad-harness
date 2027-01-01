import { z } from 'zod';
import { FIELDS } from '../answers.js';
import type { Deps } from '../deps.js';
import { getFact, offerNumbers, publicFacts, type Fact } from '../facts.js';
import { asData, askModel, DATA_RULE } from '../models/ask.js';
import { breakEven, formatMoney, formatPercent } from '../money.js';
import type { PlaybookName, Playbooks } from '../playbooks.js';
import { measuringRules, type StageRules } from '../rules.js';
import type { PlanState } from '../state.js';
import { expectedCost, planStructure, type ExpectedCost, type Stage, type Warning } from '../structure.js';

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

function currencyOf(facts: Fact[]): string {
  const currency = getFact(facts, 'currency')?.text;
  if (!currency) throw new Error('An answer is missing: currency.');
  return currency;
}

const OFFER_KEYS = ['price', 'productCost', 'margin', 'deliveryCost', 'returnRate', 'returnCost'];

/** True when break-even rests on a guess. */
const guessedBreakEven = (facts: Fact[]) =>
  OFFER_KEYS.some((key) => getFact(facts, key)?.source === 'estimate');

/** The warnings that follow from the numbers, worded here so that every figure is right. */
function numberWarnings(facts: Fact[], numbers: Numbers, playbooks: Playbooks): string[] {
  const money = (minor: number) => formatMoney(minor, currencyOf(facts));
  const { expected, expectedOrders, breakEven: most } = numbers;
  const offer = offerNumbers(facts);
  const guessed = guessedBreakEven(facts);
  const cost = expected.source === 'estimate'
    ? `an estimated ${money(expected.high)} for one order`
    : `${money(expected.high)} for one order, as your past ads did`;
  const alsoCheck = offer.sellerDelivery > 0 ? 'let the customer pay for delivery or find a cheaper courier'
    : offer.returnRateBp > 0 ? 'cut down returned orders'
    : 'make the offer stronger, for example with a set of two';

  return numbers.warnings.map((warning) => {
    if (warning === 'tiny_budget') {
      const orders = expectedOrders === 0 ? 'less than one order'
        : expectedOrders === 1 ? 'about 1 order' : `about ${expectedOrders} orders`;
      return `Your budget of ${money(getFact(facts, 'budget')!.value!)} is small. At ${cost}, it `
        + `covers ${orders} (an estimate). That is too few to judge an ad fairly, which takes about `
        + `${playbooks.structure.tinyBudgetOrders}. To fix this, raise the budget. If you cannot, do `
        + 'not judge the ads from this run alone.';
    }
    const limit = `${guessed ? 'estimated ' : ''}break-even cost of ${money(most)} per order`;
    if (warning === 'loses_before_ads') {
      return `Every order loses money before any ad is paid for: the ${limit} leaves nothing for `
        + `ads. Before spending, raise the price or lower the product cost, or ${alsoCheck}.`;
    }
    return `These ads are likely to lose money. At ${cost}, you would pay as much as or more than `
      + `the ${limit}. First try a higher price or a lower product cost, or ${alsoCheck}.`;
  });
}

/** The figures as text. The model never sees an amount that it would have to convert. */
export function figures(facts: Fact[], numbers: Numbers): string {
  const money = (minor: number) => formatMoney(minor, currencyOf(facts));
  const offer = offerNumbers(facts);
  const { expected } = numbers;
  const guess = expected.source === 'estimate' ? ' (an estimate)' : ' (from past results)';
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

/** All facts with where they came from, and which of them no ad may show. */
export function factsBlock(facts: Fact[]): string {
  const shown = new Set(publicFacts(facts));
  return asData('facts', facts.filter(({ key }) => key !== 'photo').map((fact) => ({
    about: fact.label,
    answer: (FIELDS as Record<string, { choices?: Record<string, string> } | undefined>)[fact.key]
      ?.choices?.[fact.text] ?? fact.text,
    source: fact.source,
    ...(fact.source === 'photo' && { unconfirmed: true }),
    ...(!shown.has(fact) && { neverInAds: true }),
  })));
}

/** The instructions that the review and the strategy share. */
export function plannerSystem(role: string, playbooks: Playbooks): string {
  const names: PlaybookName[] = ['offers', 'angles', 'structure', 'objectives', 'measuring', 'meta-policy'];
  return `You plan Facebook and Instagram ads together with a shop owner who is not used to making ads. ${role}

${DATA_RULE}

Rules:
- Use only the figures supplied. Never work out, change or invent a number.
- Never promise sales, orders or any other result. Say what to test or check.
- A figure marked as an estimate is called an estimate whenever you mention it.
- A fact marked "neverInAds" must never appear in an ad or in anything a customer would see.
- A fact marked "unconfirmed" was seen in the photo and not checked by the owner. Do not rely on it.
- Claim nothing about the product or the offer that the facts do not say.
- Write every text in the language the owner used in the first message. Keep names and labels as given. Use plain words.

${names.map((name) => `# Playbook: ${name}\n${playbooks.text[name]}`).join('\n\n')}`;
}

const text = z.string().trim().min(1);

const schema = z.object({
  buyers: z.array(z.object({
    who: text.describe('A kind of buyer and their situation'),
    why: text.describe('The reason this buyer would care'),
  })).min(1),
  objections: z.array(z.object({
    objection: text.describe('What stops this buyer from ordering'),
    answer: text.describe('How to answer it using only known facts, or what the owner should find out'),
  })),
  warnings: z.array(z.string()).describe('Weak points of the offer itself. Empty if there are none'),
});

/** Who buys, what stops them, and what is weak. Warnings about the numbers come from code. */
export async function writeReview(deps: Deps, state: PlanState, numbers: Numbers): Promise<Review> {
  const fromNumbers = numberWarnings(state.facts, numbers, deps.playbooks);
  const { buyers, objections, warnings } = await askModel(deps.model, {
    label: 'review',
    system: plannerSystem(
      'Review the product and the offer before any ad is written. Be direct and kind.', deps.playbooks),
    prompt: `${asData('first message', state.idea)}

${factsBlock(state.facts)}

Figures worked out by the tool:
${figures(state.facts, numbers)}

The owner already sees these warnings about the numbers. Do not repeat them:
${fromNumbers.map((warning) => `- ${warning}`).join('\n') || '- none'}

Give the likely buyers, what may stop them, and any weak points of the offer.`,
    schema,
  });
  return {
    buyers, objections,
    warnings: [...fromNumbers, ...warnings.map((warning) => warning.trim()).filter(Boolean)],
  };
}
