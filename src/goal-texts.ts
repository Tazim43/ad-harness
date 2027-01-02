import { FIELDS } from './answers.js';
import { getFact, type Fact } from './facts.js';
import type { Goal } from './playbooks.js';
import { raisedDailyBudget, type EvenShare, type StageRules } from './rules.js';
import type { Stage } from './structure.js';

// Everything that the owner or the offer review reads differently for each goal, in one place, so that
// the plan, the approval screen and the review request cannot drift apart.

const ESTIMATE = ' (estimate)';

/** A plan without an answer aims for orders. */
export const goalOf = (facts: Fact[]) => (getFact(facts, 'goal')?.text ?? 'orders') as Goal;

/** The goal as the owner chose it, or that the plan assumes one. */
export const goalText = (facts: Fact[]) => FIELDS.goal.choices![goalOf(facts)]!
  + (getFact(facts, 'goal') ? '' : ' (you did not say, so I assumed this)');

/** What the choices of the goal and the channel mean together, where the owner may not expect it. */
export const goalNotes = (facts: Fact[]): string[] =>
  (goalOf(facts) === 'messages' && getFact(facts, 'channel')?.text === 'website'
    ? ['You take orders on a website, but this goal sends people to Messenger. Make sure someone answers there.'] : []);

/** What the ads bring first when the goal is messages. With the phone channel, these are calls. */
const contactOf = (facts: Fact[]) => (getFact(facts, 'channel')?.text === 'phone'
  ? { one: 'call', many: 'calls', check: 'how you answer' }
  : { one: 'message', many: 'messages', check: 'how fast you reply' });

export const aboutOrders = (orders: number) => (orders === 0 ? 'less than one order'
  : orders === 1 ? 'about 1 order' : `about ${orders} orders`);

/** What the budget may bring. A forecast, whatever it rests on. */
export function ordersLine(facts: Fact[], orders: number): string {
  const start = 'Orders from this budget:';
  const goal = goalOf(facts);
  if (goal === 'awareness') return `${start} no forecast, because awareness ads are not built to bring orders.`;
  const forecast = `${start} ${aboutOrders(orders)}${ESTIMATE}`;
  return goal === 'orders' ? forecast
    : `${forecast}, and only if enough ${contactOf(facts).many} become orders.`;
}

/** Follows the number of orders in the reason for the structure. */
export const structureNote = (facts: Fact[]) => (goalOf(facts) !== 'awareness' ? ''
  : ' Here that number only measures the size of the budget. It is not a forecast, because awareness ads '
    + 'are not built to bring orders.');

// The measuring rules

const COST_PER_ORDER = 'Cost per order is the money spent on an ad divided by the orders '
  + 'placed because of it. Count each order when it is placed. Returns are already allowed for.';
const GUESSED_SETTINGS = 'The numbers of orders to wait for and the size of each raise are '
  + 'starting guesses. Change them as you learn from your own results.';

/** What holds for the rules of every campaign. It stands once, before them. */
export function rulesIntro(facts: Fact[]): string[] {
  const goal = goalOf(facts);
  if (goal === 'awareness') {
    return ['Your goal is to make the shop known. These ads are not built to bring orders, so the number of '
      + 'orders does not show whether they work. Compare the cost per 1,000 people reached.'];
  }
  const { one, many } = contactOf(facts);
  return [
    ...(goal === 'orders' ? [] : [`Your goal is ${many}, so compare the cost per ${one} first. `
      + `${many[0]!.toUpperCase()}${many.slice(1)} pay off only when they become orders, so also count the orders `
      + 'that come from them.']),
    COST_PER_ORDER,
    GUESSED_SETTINGS,
  ];
}

interface RuleContext {
  facts: Fact[];
  money: (minor: number) => string;
  /** Marks a figure that rests on an estimated break-even. Empty when it does not. */
  guess: string;
}

/** What to do, for one campaign. */
export function ruleTexts({ facts, money, guess }: RuleContext, rule: StageRules, stage: Stage | undefined): string[] {
  const spend = money(rule.stopSpend);
  const most = money(rule.stopCostPerOrder);
  const goal = goalOf(facts);
  if (goal === 'awareness') {
    return [
      'Do not stop an ad only because it brought no orders.',
      'If one ad costs clearly more than the others for 1,000 people reached, you can stop it. There is no '
        + 'fixed amount, because the tool has no figure for a good cost.',
      `Keep to the planned budget${stage ? ` of ${money(stage.budget)}` : ''}. Cheap reach alone is no reason to `
        + 'raise it, because it does not show that the ads earn their money back.',
      `If you also count orders: an order that costs more than ${most} in ads loses money${guess}.`,
    ];
  }
  const raised = stage === undefined ? ''
    : ` That takes the daily budget from ${money(stage.dailyBudget)} to `
      + `${money(raisedDailyBudget(stage.dailyBudget, rule.raiseByPercent))}. The campaign's money then runs out `
      + 'sooner than planned, unless you add more.';
  const raise = (when: string) => `Raise the budget by ${rule.raiseByPercent}% ${when}, after at least `
    + `${rule.raiseAfterOrders} orders, one order costs less than ${money(rule.raiseCostPerOrder)}${guess}.${raised}`;
  if (goal === 'orders') {
    return [
      `Stop an ad when it has spent ${spend} without an order${guess}.`,
      `Stop an ad when, after ${rule.judgeAfterOrders} orders or more, one order costs more than ${most}${guess}.`,
      `Keep an ad running while one order costs ${most} or less${guess}.`,
      raise('when'),
    ];
  }
  const { one, many, check } = contactOf(facts);
  return [
    `Stop an ad when it has spent ${spend} without a single ${one}${guess}.`,
    `If an ad has spent ${spend}${guess} and brought ${many} but no order, first check ${check}, the price, and `
      + 'what the ad promised. If those are in order, stop it.',
    `Stop an ad when, after ${rule.judgeAfterOrders} orders or more from its ${many}, one order costs more than `
      + `${most}${guess}.`,
    `Keep an ad running while it brings ${many} and one order costs ${most} or less${guess}.`,
    raise('only when'),
  ];
}

// What a campaign with several ads can show

interface ShareContext {
  facts: Fact[];
  money: (minor: number) => string;
  judgeAfterOrders: number;
  /** Which cost the forecast of orders rests on. */
  atCost: string;
  /** The rule for choosing winners has a second measure, and it matters for this campaign. */
  secondMeasure: boolean;
}

/** For the plan. */
export function shareText(share: EvenShare, { facts, money, judgeAfterOrders, atCost, secondMeasure }: ShareContext): string {
  const start = `If the budget is shared evenly, each of the ${share.ads} ads gets about ${money(share.adBudget)}`;
  const goal = goalOf(facts);
  if (goal === 'awareness') {
    return `${start}. Meta does not share it evenly, so compare the cost per 1,000 people reached, not the totals.`;
  }
  if (goal === 'messages') {
    const { one, many } = contactOf(facts);
    return `${start}. This plan cannot say how many ${many} that brings, because it has no figure for the cost of `
      + `one ${one}. Meta does not share it evenly. With only a few ${many}, an ad can look cheap by chance, so the `
      + `cost per ${one} is a first sign and not proof.`;
  }
  return [
    `${start}, which could bring ${aboutOrders(share.orders)}${ESTIMATE} ${atCost}.`,
    'Meta does not share it evenly: some ads get much more than others.',
    ...(share.enoughToJudge ? [] : [
      `Many of the ads may not reach the ${judgeAfterOrders} orders needed to judge their `
        + 'cost per order, so the cost per order is a first sign and not proof. The stop rule for '
        + 'an ad with no orders still applies.',
      ...(secondMeasure ? [`If no ad reaches ${judgeAfterOrders} orders, use the second measure `
        + 'in the rule for choosing winners.'] : []),
    ]),
  ].join(' ');
}

/** The same in one line, for the approval screen. */
export function shareLine(share: EvenShare, { facts, money, atCost }: ShareContext): string {
  const start = `Even share: ${money(share.adBudget)} for each of ${share.ads} ads`;
  const goal = goalOf(facts);
  if (goal === 'awareness') {
    return `${start}. Meta does not share evenly, so compare the cost per 1,000 people reached.`;
  }
  if (goal === 'messages') {
    const { one, many } = contactOf(facts);
    return `${start}. Meta does not share evenly, and with few ${many} the cost per ${one} is only a first sign, not proof.`;
  }
  return `${start}, ${aboutOrders(share.orders)} each${ESTIMATE} ${atCost}. Meta does not share evenly`
    + `${share.enoughToJudge ? '' : ', so cost per order is only a first sign, not proof'}.`;
}

// For the offer review

export const AWARENESS_WARNING = 'You chose to make the shop known. These ads are not built to bring orders, so do '
  + 'not expect them to pay for themselves. If you need sales now, change the goal to "Get orders".';
export const smallAwarenessBudget = (budget: string) => `Your budget of ${budget} is small, so the test can show `
  + 'little. Do not judge the ads from this run alone.';

/** The expected orders and the rules, as the review request gives them. */
export function reviewFigures(
  facts: Fact[], money: (minor: number) => string, expectedOrders: number, rules: StageRules[], stages: Stage[],
): { orders: string; rules: string[] } {
  const goal = goalOf(facts);
  if (goal === 'awareness') {
    return { orders: 'Goal: awareness. The ads are not built to bring orders.', rules: [] };
  }
  const orders = `Expected orders from the budget (an estimate): ${expectedOrders}`;
  if (goal === 'orders') {
    return { orders, rules: rules.map((rule) => `Rules for "${rule.stage}": stop an ad that has spent `
      + `${money(rule.stopSpend)} without an order. After ${rule.judgeAfterOrders} orders, stop it `
      + `if one order costs more than ${money(rule.stopCostPerOrder)}. After ${rule.raiseAfterOrders} `
      + `orders below ${money(rule.raiseCostPerOrder)} each, raise the budget by ${rule.raiseByPercent}%.`) };
  }
  return {
    orders: `${orders}, and only if enough ${contactOf(facts).many} become orders`,
    // The line about break-even already says whether these amounts rest on an estimate.
    rules: rules.length === 0 ? [] : [`For every campaign: ${rulesIntro(facts)[0]}`, ...rules.map((rule) =>
      `Rules for "${rule.stage}": ${ruleTexts({ facts, money, guess: '' }, rule,
        stages.find(({ name }) => name === rule.stage)).join(' ')}`)],
  };
}
