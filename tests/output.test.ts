import { beforeAll, describe, expect, test } from 'vitest';
import { checkAd, checkCaption, checkSet, type CheckContext } from '../src/checks.js';
import type { Fact } from '../src/facts.js';
import { buildImagePrompt } from '../src/image-prompt.js';
import { formatMoney } from '../src/money.js';
import { FakeModel } from '../src/models/fake.js';
import { JUDGE_TEST, missingPosts } from '../src/calendar.js';
import { renderPlan, renderStrategy } from '../src/output.js';
import { PlanStateSchema, type PlanState } from '../src/state.js';
import { loadPlaybooks, type Channel, type Goal, type Playbooks } from '../src/playbooks.js';
import type { Ad, Issue } from '../src/steps/ads.js';
import type { Caption } from '../src/steps/captions.js';
import type { Post } from '../src/steps/posts.js';
import { findUnsupportedClaims } from '../src/steps/claims.js';
import { calculateNumbers, type Numbers } from '../src/steps/review.js';
import { INTERESTS_NOTE, winnerRule, type Strategy } from '../src/steps/strategy.js';

let playbooks: Playbooks;
beforeAll(async () => { playbooks = await loadPlaybooks('playbooks'); });

const fact = (key: string, text: string, more: Partial<Fact> = {}): Fact =>
  ({ key, label: key, text, source: 'you', ...more });
const money = (minor: number) => formatMoney(minor, 'USD');

interface Offer { budget?: number; cost?: number; delivery?: number; returns?: Fact['source'];
  resalable?: string; past?: [spend: number, orders: number] }
const factsFor = ({ budget = 900000, cost = 45000, delivery = 8000, returns = 'estimate',
  resalable = 'yes', past }: Offer = {}): Fact[] => [
  fact('product', 'Leather bag'), fact('photo', 'photo.png'), fact('currency', 'USD'),
  fact('price', money(100000), { value: 100000 }),
  fact('productCost', money(cost), { value: cost, private: true }),
  fact('budget', money(budget), { value: budget }),
  fact('deliveryPaidBy', 'seller'), fact('deliveryCost', money(delivery), { value: delivery }),
  fact('returnRate', '15%', { value: 1500, source: returns }),
  fact('returnCost', money(13000), { value: 13000 }), fact('resalable', resalable),
  fact('location', 'Springfield and nearby'),
  ...(past ? [fact('pastSpend', money(past[0]), { value: past[0] }),
    fact('pastOrders', String(past[1]), { value: past[1] })] : []),
];

const strategyFor = (numbers: Numbers): Strategy => ({
  numbers,
  campaigns: numbers.stages.map(({ name }) => ({
    stage: name, why: `Reason for ${name}.`,
    choice: { objective: 'Sales', conversionLocation: 'Messaging apps', callToActions: ['Send message'] },
    audience: { description: 'Adults who carry things', ageMin: 20, ageMax: 45, interests: ['Handbags'] },
  })),
  structureWhy: 'The budget is split because of reasons.',
  winnerRule: numbers.stages.some(({ name }) => name === 'scale') ? 'Choose the cheapest orders.' : null,
});

const adFor = (id: string, more: Partial<Ad> = {}): Ad => ({
  id, stage: id.split('-')[0] as Ad['stage'], customerType: 'Office workers', angle: `Angle of ${id}`,
  copy: [
    { language: 'bangla', primaryText: `ব্যাগ ${id}`, headline: `শিরোনাম ${id}` },
    { language: 'english', primaryText: `Primary ${id}\nsecond line`, headline: `Headline ${id}` },
  ],
  callToAction: 'Send message', scene: `A desk for ${id}, 4:5.`, factsUsed: ['price'], ...more,
});
const captionFor = (adId: string): Caption => ({
  adId, factsUsed: [],
  versions: (['bangla', 'english'] as const).map((language) => ({
    language, opening: `Opening ${language} ${adId}`, body: `Body ${adId}`,
    callToAction: 'Message us.', hashtags: ['#bag', '#work'],
  })),
});

function stateFor(offer: Offer = {}, more: Partial<PlanState> = {}): PlanState {
  const facts = factsFor(offer);
  const numbers = calculateNumbers(facts, playbooks) as Numbers;
  const ids = numbers.stages.flatMap(({ name, newAds }) =>
    Array.from({ length: newAds }, (_, i) => `${name}-${i + 1}`));
  return {
    version: 1, id: '2027-01-02-ab12', createdAt: '2027-01-02T12:00:00.000Z', step: 'done',
    idea: 'bags', facts, optionalRounds: 0, intakeDone: true, acceptedLoss: false,
    review: {
      buyers: [{ who: 'Commuters', why: 'Their hands are full' }],
      objections: [{ objection: 'Will it last?', answer: 'Find out how long it lasts.' }],
      concerns: ['Nothing shows why this bag is better.'],
      warnings: ['A warning written by code.'],
    },
    strategy: strategyFor(numbers), approvedAt: '2027-01-02T13:00:00.000Z',
    ads: ids.map((id) => adFor(id)), captions: ids.map(captionFor), issues: [],
    ...more,
  };
}

/** The same plan with another goal, and with the winner rule that belongs to it. */
function withGoal(goal: Goal, channel: Channel = 'messenger', offer: Offer = {}): PlanState {
  const state = stateFor(offer);
  const { strategy } = state;
  return { ...state, facts: [...state.facts, fact('goal', goal), fact('channel', channel)],
    strategy: { ...strategy!, winnerRule: strategy!.winnerRule && winnerRule(goal, channel, 5) } };
}
const lines = (text: string) => text.split('\n');
const headings = (text: string) => lines(text).filter((line) => /^#{1,6} /.test(line));
/** The contents of the fenced blocks, and the lines outside them. */
function split(markdown: string): { blocks: string[]; outside: string[] } {
  const blocks: string[] = [];
  const outside: string[] = [];
  let fence: string | undefined;
  let body: string[] = [];
  for (const line of lines(markdown)) {
    if (fence === undefined) {
      const open = /^(`{3,})/.exec(line)?.[1];
      if (open) { fence = open; body = []; } else outside.push(line);
    } else if (line.startsWith(fence)) {
      blocks.push(body.join('\n'));
      fence = undefined;
    } else body.push(line);
  }
  expect(fence).toBeUndefined();
  return { blocks, outside };
}
const between = (text: string, from: string, to: string) =>
  text.slice(text.indexOf(from), text.indexOf(to));
const issue = (adId: string, part: Issue['part'], detail: string, rule = 'claim'): Issue =>
  ({ adId, part, rule, detail });

describe.each([['plan', renderPlan], ['approval screen', renderStrategy]] as const)('%s', (_, render) => {
  test('labels estimates', () => {
    const state = stateFor();
    const { expected, breakEven, rules } = state.strategy!.numbers;
    const figures = [expected.low, expected.high, breakEven,
      ...rules.flatMap((rule) => [rule.stopSpend, rule.stopCostPerOrder, rule.raiseCostPerOrder])]
      .map(money);
    const showing = lines(render(state)).filter((line) => figures.some((one) => line.includes(one)));
    expect(showing.length).toBeGreaterThan(5);
    for (const line of showing) expect(line).toMatch(/estimate/i);
    for (const line of lines(render(state))) {
      if (/15%|\b\d+ orders? from/.test(line)) expect(line).toMatch(/estimate/i);
    }
  });

  test('does not label what comes from past results and the owner', () => {
    const state = stateFor({ returns: 'you', past: [50000, 5] });
    const { breakEven } = state.strategy!.numbers;
    const showing = lines(render(state)).filter((line) =>
      line.includes(money(breakEven)) || line.includes(money(10000)) || line.includes(money(900000)));
    expect(showing.length).toBeGreaterThan(2);
    // Only the number of orders that the budget may bring is a forecast.
    for (const line of showing.filter((one) => !/orders from/i.test(one))) {
      expect(line).not.toMatch(/estimate/i);
    }
  });

  test('shows the warnings first, the numbers, campaigns, reasons and rules', () => {
    const out = render(stateFor());
    for (const wanted of ['A warning written by code.', 'Springfield and nearby',
      'The budget is split because of reasons.', 'Reason for test.', 'Reason for scale.',
      'Choose the cheapest orders.', INTERESTS_NOTE, 'Handbags', 'Adults who carry things',
      'Nothing shows why this bag is better.', 'Stop an ad', 'Raise the budget by 20%']) {
      expect(out).toContain(wanted);
    }
    expect(out.indexOf('A warning written by code.')).toBeLessThan(out.search(/break-even/i));
    expect(out).toMatch(/results are not guaranteed/i);
  });

  test('says why there are no rules when nothing is left for ads', () => {
    const out = render(stateFor({ cost: 99000 }));
    expect(out).not.toContain('Stop an ad');
    expect(out).toMatch(/no stop or raise rules/i);
    expect(out).toMatch(/lose money on each order/i);
  });

  test('works with the optional fields left out, and with an older plan', () => {
    const state = stateFor({}, {
      review: undefined, ads: undefined, captions: undefined, issues: undefined,
    });
    state.facts = state.facts.filter(({ key }) => key !== 'location' && key !== 'resalable');
    state.strategy = { ...state.strategy!, structureWhy: '', winnerRule: null };
    state.strategy.campaigns[0]!.audience.interests = [];
    const out = render(state);
    expect(out).not.toContain('undefined');
    expect(out).toContain('Reason for test.');
  });

  test('says so when there is no strategy yet', () => {
    const state = stateFor({}, { strategy: undefined, ads: undefined, captions: undefined });
    expect(render(state)).toMatch(/no strategy/i);
  });

  test('shows the expected cost note', () => {
    const out = render(stateFor({ past: [50000, 0] }));
    expect(out).toContain('Your past spending brought no orders');
  });
});

describe('what a small budget can show', () => {
  // 900,000 over 30 days: 360,000 for 4 test ads, 540,000 for 2 new ads and 2 winners.
  const inRules = (out: string, from: string, to: string) =>
    between(out.slice(out.indexOf('## Measuring rules')), from, to);

  test('says what an even share of each campaign could bring', () => {
    const out = renderPlan(stateFor());
    const inTest = inRules(out, '### Test campaign', '### Scale campaign');
    expect(inTest).toMatch(/each of the 4 ads gets about \$900\.00.*about 3 orders \(estimate\)/);
    expect(inTest).toContain('Meta does not share it evenly');
    expect(inTest).toContain('Many of the ads may not reach the 5 orders needed to judge their cost per order');
    expect(inTest).toContain('The stop rule for an ad with no orders still applies.');
    expect(inTest).toContain('If no ad reaches 5 orders, use the second measure in the rule for choosing winners.');
    expect(inTest).not.toMatch(/probably|most ads/i);
    expect(inTest).toContain('first sign and not proof');
    expect(inTest).toContain('second measure');
    const inScale = inRules(out, '### Scale campaign', '## What was not done');
    expect(inScale).toMatch(/each of the 4 ads gets about \$1,350\.00.*about 4 orders \(estimate\)/);
    expect(inScale).not.toContain('second measure');
  });

  test('does not warn when an even share is enough, and counts one ad in no share', () => {
    const out = renderPlan(stateFor({ budget: 900000, past: [10000, 10] }));
    expect(out).toContain('Meta does not share it evenly');
    expect(out).not.toContain('first sign');
  });

  test('speaks of messages, and not of a second measure, when the goal is messages', () => {
    const state = withGoal('messages');
    const inTest = inRules(renderPlan(state), '### Test campaign', '### Scale campaign');
    expect(inTest).toContain('each of the 4 ads gets about $900.00. This plan cannot say how many messages that brings, '
      + 'because it has no figure for the cost of one message. Meta does not share it evenly.');
    expect(inTest).toContain('the cost per message is a first sign and not proof');
    expect(inTest).not.toMatch(/second measure|about 3 orders|needed to judge/);
    expect(renderStrategy(state)).toContain('Even share: $900.00 for each of 4 ads. Meta does not share evenly, '
      + 'and with few messages the cost per message is only a first sign, not proof.');
  });

  test('compares the cost per 1,000 people when the goal is awareness', () => {
    const state = withGoal('awareness');
    expect(inRules(renderPlan(state), '### Test campaign', '### Scale campaign'))
      .toContain('each of the 4 ads gets about $900.00. Meta does not share it evenly, so compare the cost per 1,000 people reached, not the totals.');
    expect(renderStrategy(state)).toContain('Even share: $900.00 for each of 4 ads. Meta does not share evenly, so compare the cost per 1,000 people reached.');
  });

  test('has one line for each campaign on the approval screen', () => {
    const found = lines(renderStrategy(stateFor({}, { ads: undefined })))
      .filter((line) => line.includes('Even share'));
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/\$900\.00 for each of 4 ads, about 3 orders each \(estimate\).*first sign/);
  });

  test('is left out when there are no rules', () => {
    for (const render of [renderPlan, renderStrategy]) {
      expect(render(stateFor({ cost: 99000 }))).not.toMatch(/even(ly| share)/i);
    }
  });

  test('says on both that cost per order is only a first sign', () => {
    for (const render of [renderPlan, renderStrategy]) {
      expect(render(stateFor())).toMatch(/first sign(,| and) not (proof)/);
      expect(render(stateFor())).toMatch(/cost per order is (only )?a first sign/);
    }
  });

  test('says after a raise that the money runs out sooner', () => {
    for (const render of [renderPlan, renderStrategy]) {
      expect(render(stateFor())).toMatch(/daily budget from.*runs out sooner.*unless you add more/);
    }
  });
});

describe('the warm campaign', () => {
  const WHO = 'In Ads Manager, choose a custom audience of people who messaged your Page, interacted with it or visited '
    + 'your website. Without it, these ads go to strangers. If Ads Manager says that group is too small, leave this '
    + 'campaign out and keep its money for the Scale campaign.';
  const big = () => stateFor({ budget: 2000000 });

  test.each([['plan', renderPlan, /^## Campaign 3 of 3: Warm/m, /^## Measuring rules/m, `- **Who sees it:** ${WHO}`],
    ['approval screen', renderStrategy, /^3\. Warm/m, /^DATES|^MEASURING RULES/m, `   Who sees it: ${WHO}`]] as const)(
    'says once in the %s who must see it, and has no interests', (_, render, from, to, line) => {
      const out = render(big());
      expect(out.split('Who sees it:')).toHaveLength(2);
      const start = out.search(from);
      const warm = out.slice(start, start + out.slice(start).search(to));
      expect(warm).toContain(line.trim());
      // The saved plan is from before this rule, so it holds interests for warm.
      expect(warm.replace(INTERESTS_NOTE, '')).not.toMatch(/interests/i);
      expect(out).toContain('Handbags');
      expect(render(stateFor())).not.toContain('Who sees it:');
    });

  test('needs no note on interests when only it had any', () => {
    const state = big();
    for (const { stage, audience } of state.strategy!.campaigns) if (stage !== 'warm') audience.interests = [];
    for (const render of [renderPlan, renderStrategy]) expect(render(state)).not.toMatch(/Handbags|Interests/);
  });

  test('the calendar reminds of the audience on its first day only', () => {
    const state = big();
    const dated = { ...state, facts: [...state.facts, fact('startDate', '2027-01-04'), fact('postsPerWeek', '0', { value: 0 })] };
    expect(lines(renderPlan(dated)).filter((line) => line.includes('Choose its custom audience first'))).toEqual(
      [expect.stringContaining('Start the Warm campaign (Campaign 3).')]);
  });
});

describe('the goal', () => {
  const BUDGETS = [300000, 900000, 2000000];
  const both = [['plan', renderPlan], ['approval screen', renderStrategy]] as const;

  test.each(both)('of the %s decides the rules: awareness is not judged by orders', (_, render) => {
    for (const budget of BUDGETS) {
      const out = render(withGoal('awareness', 'messenger', { budget }));
      expect(out).not.toMatch(/without an order|about \d+ orders?\b|without a single|Raise the budget|starting guesses/);
      expect(out).toContain('These ads are not built to bring orders, so the number of orders does not show whether they work. '
        + 'Compare the cost per 1,000 people reached.');
      expect(out).toContain('Do not stop an ad only because it brought no orders.');
      expect(out).toContain('Orders from this budget: no forecast, because awareness ads are not built to bring orders.');
      expect(out).toContain('an order that costs more than $380.00 in ads loses money (estimate).');
    }
    expect(render(withGoal('awareness'))).toContain('Keep to the planned budget of $3,600.00.');
  });

  test.each(both)('of the %s decides the rules: messages are judged first by messages', (_, render) => {
    const out = render(withGoal('messages'));
    expect(out).toContain('Your goal is messages, so compare the cost per message first.');
    expect(out).toContain('Stop an ad when it has spent $1,140.00 without a single message (estimate).');
    expect(out).toContain('If an ad has spent $1,140.00 (estimate) and brought messages but no order, first check how fast you reply');
    expect(out).toContain('Stop an ad when, after 5 orders or more from its messages, one order costs more than $380.00 (estimate).');
    expect(out).toContain('Keep an ad running while it brings messages and one order costs $380.00 or less (estimate).');
    expect(out).toMatch(/Raise the budget by 20% only when, after at least 10 orders, one order costs less than \$266\.00 \(estimate\)\. That takes the daily budget/);
    expect(out).toContain('Orders from this budget: about 30 orders (estimate), and only if enough messages become orders.');
    expect(out).toContain('Cost per order is the money spent');
    expect(out).not.toContain('without an order');
  });

  test.each(both)('calls are called calls, in the %s', (_, render) => {
    const out = render(withGoal('messages', 'phone'));
    expect(out).toContain('without a single call');
    expect(out).toContain('first check how you answer, the price');
    expect(out.slice(out.search(/measuring rules\n/i)).split('POINTS TO')[0]!.split('## What was')[0]).not.toMatch(/message/i);
  });

  test.each(both)('orders keep their text, also when nobody gave a goal, in the %s', (_, render) => {
    for (const state of [stateFor(), { ...stateFor(), facts: [...factsFor(), fact('goal', 'orders')] }]) {
      const out = render(state);
      expect(out).toContain('Stop an ad when it has spent $1,140.00 without an order (estimate).');
      expect(out).toMatch(/Orders from this budget: about 30 orders \(estimate\)$/m);
      expect(out).toContain('Keep an ad running while one order costs $380.00 or less (estimate).');
    }
  });
});

describe.each([['plan', renderPlan], ['approval screen', renderStrategy]] as const)('what was chosen, in the %s', (_, render) => {
  test('the goal is shown, and that it was assumed', () => {
    expect(render(stateFor())).toMatch(/Goal:\**\s+Get orders \(you did not say, so I assumed this\)/);
    const given = render(withGoal('messages'));
    expect(given).toMatch(/Goal:\** /);
    expect(given).not.toContain('I assumed this');
    expect(given.match(/Goal:/g)).toHaveLength(1);
  });

  test('a website shop that wants messages is told to answer in Messenger', () => {
    const note = 'You take orders on a website, but this goal sends people to Messenger. Make sure someone answers there.';
    expect(render(withGoal('messages', 'website')).split(note)).toHaveLength(2);
    for (const state of [withGoal('orders', 'website'), withGoal('awareness', 'website'), withGoal('messages', 'whatsapp')]) {
      expect(render(state)).not.toContain(note);
    }
  });
});

test('the approval screen gives the objective and the conversion location a line each', () => {
  expect(renderStrategy(stateFor())).toMatch(/^ +Objective: Sales\n +Conversion location: Messaging apps$/m);
});

describe('the button', () => {
  const wrong: Issue = { adId: 'test-1', part: 'ad', rule: 'call_to_action', detail: 'Wrong button.' };

  test('is not offered for choosing while a note says it is wrong', () => {
    const state = stateFor({}, { issues: [wrong] });
    state.ads![0] = adFor('test-1', { callToAction: 'Shop now' });
    const out = renderPlan(state);
    const first = between(out, 'Ad test-1', 'Ad test-2');
    expect(first).toContain('**Call to action:** see the note above');
    expect(first).not.toContain('Shop now');
    expect(between(out, 'Ad test-2', 'Ad test-3')).toContain('(choose this button): Send message');
  });

  test.each([[['Send message'], 'Choose this instead: "Send message".'],
    [['Order now', 'Send message'], 'Choose one of these instead: "Order now", "Send message".']])(
    'with %j allowed says which to choose', (callToActions, said) => {
      const [found] = checkAd(adFor('test-1', { callToAction: 'Shop now' }), { facts: factsFor(), playbooks,
        languages: ['bangla', 'english'], callToActions, year: 2027 })
        .filter(({ rule }) => rule === 'call_to_action');
      expect(found!.forOwner).toContain(said);
    });
});

test.each([1, 3])('the note for %i ads instead of 2 fits', (written) => {
  const ads = Array.from({ length: written }, (_, i) => adFor(`test-${i + 1}`));
  const [found] = checkSet(ads, [{ name: 'test', newAds: 2, winnerSlots: 0, budget: 1, days: 1, dailyBudget: 1 }]);
  expect(found!.forOwner).toContain('with fewer, you learn less; with more, each ad gets less money');
  expect(found!.forOwner).not.toContain('enough');
});

test('a note about a whole campaign is not labelled as an ad on the screen', () => {
  const out = renderStrategy(stateFor({}, { issues: [issue('test', 'ad', 'Wrong number of ads.', 'count'),
    issue('scale-1', 'caption', 'Caption problem.')] }));
  expect(out).toContain('- Test campaign: Wrong number of ads.');
  expect(out).toContain('- scale-1 (caption): Caption problem.');
});

describe('a losing offer', () => {
  test.each([['below zero', { cost: 99000 }], ['zero', { cost: 92000, returns: 'you' as const }]])(
    'the working says that nothing is left for ads when break-even is %s', (name, offer) => {
      const state = stateFor(offer);
      if (name === 'zero') {
        state.facts = state.facts.map((one) =>
          (one.key === 'returnRate' || one.key === 'returnCost' ? { ...one, value: 0 } : one));
        state.strategy = strategyFor(calculateNumbers(state.facts, playbooks) as Numbers);
        expect(state.strategy.numbers.breakEven).toBe(0);
      }
      expect(between(renderPlan(state), 'How it was worked out', '## How the budget'))
        .toMatch(/nothing is left to spend on ads/i);
    });
});

describe('other shapes of plan', () => {
  test.each([[300000, ['single']], [2000000, ['test', 'scale', 'warm']]])(
    'a budget of %i gives the campaigns %s, each with its ads and rules', (budget, names) => {
      const state = stateFor({ budget });
      expect(state.strategy!.numbers.stages.map(({ name }) => name)).toEqual(names);
      const out = renderPlan(state);
      expect(headings(out).filter((line) => /^## Campaign \d/.test(line))).toHaveLength(names.length);
      for (const ad of state.ads!) expect(headings(out).join('\n')).toContain(`Ad ${ad.id}:`);
      expect(out.match(/^### \w+ campaign$/gm)).toHaveLength(names.length);
      expect(renderStrategy(state).match(/Even share/g)).toHaveLength(names.length);
    });

  test.each(['bangla', 'english'] as const)('ads in %s only', (language) => {
    const state = stateFor();
    state.ads = state.ads!.map((ad) => ({ ...ad, copy: ad.copy.filter((one) => one.language === language) }));
    state.captions = state.captions!.map((one) =>
      ({ ...one, versions: one.versions.filter((version) => version.language === language) }));
    const out = renderPlan(state);
    const other = language === 'bangla' ? 'English' : 'Bangla';
    expect(out).toContain(`Primary text (${language === 'bangla' ? 'Bangla' : 'English'})`);
    expect(out).not.toContain(`(${other})`);
    expect(split(out).blocks).toContain(state.ads[0]!.copy[0]!.primaryText);
  });
});

test('the winner rule stands under the Scale campaign on the approval screen', () => {
  const out = renderStrategy(stateFor());
  expect(out.indexOf('Choose the cheapest orders.')).toBeGreaterThan(out.indexOf('2. Scale'));
  expect(out.indexOf('Choose the cheapest orders.')).toBeLessThan(out.indexOf(INTERESTS_NOTE));
  expect(out.indexOf('1. Test')).toBeLessThan(out.indexOf('2. Scale'));
  expect(between(out, '1. Test', '2. Scale')).not.toContain('Choose the cheapest');
});

describe('notes for the owner', () => {
  const INTERNAL = /factsUsed|list only|facts for ads|primaryText|callToAction|customerType|adId|claim_words|unknown_fact|same_angle|call_to_action|claims_not_checked/i;

  function realIssues(): Issue[] {
    const context: CheckContext = { facts: factsFor(), playbooks, languages: ['english'],
      callToActions: ['Send message'], year: 2027 };
    const ad = (id: string, primaryText: string, more: Partial<Ad> = {}) => adFor(id, {
      angle: 'Same angle', factsUsed: [],
      copy: [{ language: 'english', primaryText, headline: 'A bag' }], ...more,
    });
    const words = Object.values(playbooks.claimWords).map((phrases) => phrases[0]).join('. ');
    const ads = [
      ad('test-1', `${'long '.repeat(200)}777 taka. ${words}.`, { callToAction: 'Shop now', factsUsed: ['nothing'] }),
      ad('test-2', 'অফিসের ব্যাগ'),
    ];
    ads[1]!.copy.push({ language: 'bangla', primaryText: 'ব্যাগ', headline: 'ব্যাগ' });
    return [
      ...ads.flatMap((one) => checkAd(one, context)),
      ...checkCaption({ ...captionFor('test-1'), factsUsed: ['nothing'], versions: [{ language: 'english',
        opening: 'অফিসের ব্যাগ', body: `Only 888. ${words}. ${'long '.repeat(600)}`,
        callToAction: 'Write.', hashtags: [] }] }, context),
      ...checkCaption(captionFor('test-2'), { ...context, languages: ['bangla'] }),
      ...checkSet(ads, [{ name: 'test', newAds: 4, winnerSlots: 0, budget: 1, days: 1, dailyBudget: 1 }]),
      { adId: 'test-3', part: 'ad', rule: 'claims_not_checked',
        detail: 'The check for claims that no fact supports did not run on this ad. Read every claim yourself before you publish.' },
    ];
  }

  test.each(['as checked now', 'saved before owner wording'])('name no internal field, %s', (when) => {
    let issues = realIssues();
    expect(new Set(issues.map(({ rule }) => rule))).toEqual(new Set(['length', 'call_to_action',
      'language', 'unknown_fact', 'number', 'claim_words', 'count', 'same_angle', 'claims_not_checked']));
    if (when !== 'as checked now') issues = issues.map(({ forOwner: _, ...one }) => one);
    for (const render of [renderPlan, renderStrategy]) {
      const out = render(stateFor({}, { issues })).replace(/\\/g, '');
      expect(out).not.toMatch(INTERNAL);
      for (const quoted of ['"777"', '"888"', '"Shop now"', '"Same angle"']) expect(out).toContain(quoted);
    }
  });

  /** What the claim checker gives when its sentence names internal fields. */
  async function claimIssues(problem: string): Promise<Issue[]> {
    const found = (part: string, kind: string, quote: string) => ({ adId: 'test-1', part, kind, quote, problem });
    const model = new FakeModel({ claims: [{ issues: [found('ad', 'claim', 'second line'),
      found('ad', 'policy', 'second line'), found('image', 'claim', 'A desk')] }] });
    return findUnsupportedClaims({ model, playbooks } as never, stateFor(), [adFor('test-1')], []);
  }

  test.each(['factsUsed', 'primaryText', 'callToAction', 'adId', 'productCost', 'extra:1'])(
    'a claim checker sentence with %s is replaced for the owner only', async (name) => {
      const issues = await claimIssues(`Take it out of ${name}.`);
      expect(issues.map(({ rule }) => rule))
        .toEqual(['unsupported_claim', 'meta_policy', 'untrue_image']);
      for (const { detail } of issues) expect(detail).toContain(name);
      for (const render of [renderPlan, renderStrategy]) {
        const out = render(stateFor({}, { issues })).replace(/\\/g, '');
        expect(out).not.toContain(name);
        expect(out).toContain('"second line"');
        expect(out).toContain('"A desk"');
        for (const general of [/Nothing you told us for ads backs up this claim/, /may break Meta's ad rules/,
          /may show something untrue/]) expect(out).toMatch(general);
      }
    });

  test('a plain claim checker sentence is shown as it is, also with a name like iPhone', async () => {
    const issues = await claimIssues('No answer of yours says it fits an iPhone.');
    expect(renderPlan(stateFor({}, { issues }))).toContain('No answer of yours says it fits an iPhone.');
  });

  test('never name a private value that the ad did not hold', () => {
    for (const { forOwner = '' } of realIssues()) expect(forOwner).not.toMatch(/450|productCost|private/i);
  });
});

describe('plan', () => {
  test('starts with the product, the date and the plan name, and warns that it is private', () => {
    const out = renderPlan(stateFor());
    expect(lines(out)[0]).toBe('# Leather bag');
    expect(out).toContain('2027-01-02');
    expect(out).toContain('ad-expert fix-image 2027-01-02-ab12');
    expect(between(out, '# Leather bag', '## Numbers')).toMatch(/private figures/i);
  });

  test('explains break-even and shows how it was worked out', () => {
    const out = renderPlan(stateFor());
    expect(out).toContain('most you can spend on ads for one order without losing money');
    for (const figure of [100000, 45000, 8000, 47000, 13000]) expect(out).toContain(money(figure));
    expect(out).toMatch(/85% of \$470\.00.*15% of \$130\.00.*\$380\.00 \(estimate\)/);
  });

  test('adds the product to the loss of a return that cannot be sold again', () => {
    expect(renderPlan(stateFor({ resalable: 'no' }))).toContain(money(58000));
  });

  test('the command for a picture names a real ad, and is left out without ads', () => {
    expect(renderPlan(stateFor({ budget: 300000 })))
      .toContain('`ad-expert fix-image 2027-01-02-ab12 single-1`');
    const none = renderPlan(stateFor({}, { ads: undefined, captions: undefined, issues: undefined }));
    expect(none).not.toContain('fix-image');
  });

  test('counts the ads that are listed, and says nothing when there are none', () => {
    const state = stateFor();
    const fewer = renderPlan({ ...state, ads: state.ads!.filter(({ id }) => id !== 'test-4') });
    expect(fewer).toContain('in the one ad set: 3 new ads.');
    expect(fewer).toContain('2 new ads, plus 2 winners from the test');
    expect(renderPlan({ ...state, ads: [state.ads![0]!] })).toContain('in the one ad set: 1 new ad.');
    expect(renderPlan({ ...state, ads: [] })).not.toContain('one ad set:');
  });

  test('uses Ads Manager order', () => {
    const found = headings(renderPlan(stateFor()));
    const at = (start: string) => found.findIndex((line) => line.includes(start));
    expect(at('Campaign 1')).toBeGreaterThan(-1);
    expect(at('Campaign 1')).toBeLessThan(at('Ad set'));
    expect(at('Ad set')).toBeLessThan(at('Ad test-1'));
    expect(at('Ad test-4')).toBeLessThan(at('Campaign 2'));
    expect(at('Campaign 2')).toBeLessThan(at('Ad scale-1'));
    const order = ['Warnings', 'Product review', 'Numbers', 'Campaign 1', 'Measuring rules',
      'What was not done'].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
  });

  test('every ad has copy-ready blocks', () => {
    const state = stateFor();
    const { blocks } = split(renderPlan(state));
    for (const ad of state.ads!) {
      expect(blocks).toContain(`${ad.id} ${ad.angle}`);
      for (const { primaryText, headline } of ad.copy) {
        expect(blocks).toContain(primaryText);
        expect(blocks).toContain(headline);
      }
      expect(blocks).toContain(buildImagePrompt(ad.scene));
      for (const { opening, body, callToAction, hashtags } of captionFor(ad.id).versions) {
        expect(blocks).toContain(`${opening}\n\n${body}\n\n${callToAction}\n\n${hashtags.join(' ')}`);
      }
    }
    expect(renderPlan(state)).toContain('Send message');
    expect(renderPlan(state)).toMatch(/attach (the|your) product photo/i);
  });

  test('a caption containing backticks does not break its block', () => {
    const body = 'Use this:\n```\n# Not a heading\n````\ndone';
    const caption = captionFor('test-1');
    caption.versions = [{ ...caption.versions[1]!, body }];
    const out = renderPlan(stateFor({}, { captions: [caption] }));
    expect(split(out).blocks.some((block) => block.includes(body))).toBe(true);
    expect(split(out).outside).not.toContain('# Not a heading');
  });

  test('text from the owner or the model cannot change the structure', () => {
    const bad = 'x\n# Injected\n<script>alert(1)</script> ```';
    const state = stateFor();
    state.facts = state.facts.map((one) =>
      (one.key === 'product' || one.key === 'location' ? { ...one, text: bad } : one));
    state.review = {
      buyers: [{ who: bad, why: bad }], objections: [{ objection: bad, answer: bad }],
      concerns: [bad, '# Injected'], warnings: [bad],
    };
    const campaign = state.strategy!.campaigns[0]!;
    campaign.why = bad;
    campaign.audience = { ...campaign.audience, description: bad, interests: [bad] };
    state.ads![0] = adFor('test-1', { angle: bad, customerType: bad, callToAction: bad });
    state.issues = [issue('test-1', 'ad', bad)];
    const out = renderPlan(state);
    const { outside } = split(out);
    expect(outside.filter((line) => /^\s*#+ Injected/.test(line))).toEqual([]);
    expect(outside.join('\n')).not.toMatch(/(?<!\\)<script/);
    expect(outside.join('\n')).not.toMatch(/(?<!\\)```/);
    expect(renderStrategy(state)).not.toMatch(/^\s*# Injected/m);
  });

  test('shows unresolved issues beside the ad with the word Check', () => {
    const out = renderPlan(stateFor({}, { issues: [
      issue('test-1', 'ad', 'Problem with the words.'),
      issue('test-2', 'caption', 'Problem with the caption.'),
      issue('test-3', 'image', 'Problem with the picture.'),
    ] }));
    expect(between(out, 'Ad test-1', 'Ad test-2')).toMatch(/Check.*Problem with the words\./);
    const second = between(out, 'Ad test-2', 'Ad test-3');
    expect(second).toMatch(/Check.*Problem with the caption\./);
    expect(second.indexOf('Problem with the caption.')).toBeGreaterThan(second.indexOf('Image prompt'));
    const third = between(out, 'Ad test-3', 'Ad test-4');
    expect(third).toMatch(/Check.*Problem with the picture\./);
    expect(third.indexOf('Problem with the picture.')).toBeLessThan(third.indexOf('Caption'));
    expect(out.slice(0, out.indexOf('## Product review'))).toContain('3 of 6 ads need checking');
  });

  test('drops no issue, and shows that claims were not checked', () => {
    const out = renderPlan(stateFor({}, { captions: [], issues: [
      issue('test', 'ad', 'Wrong number of ads.', 'count'),
      issue('warm', 'ad', 'A campaign that is not there.', 'count'),
      issue('test-1', 'ad', 'The claim check did not run.', 'claims_not_checked'),
      issue('test-2', 'caption', 'Caption that is gone.'),
    ] }));
    const top = out.slice(0, out.indexOf('## Product review'));
    expect(top).toContain('A campaign that is not there.');
    expect(top).toMatch(/claims were not checked.*test-1/i);
    expect(between(out, '## Campaign 1', 'Ad test-1')).toContain('Wrong number of ads.');
    expect(between(out, 'Ad test-1', 'Ad test-2')).toMatch(/Check: claims not checked/i);
    expect(between(out, 'Ad test-2', 'Ad test-3')).toContain('Caption that is gone.');
    expect(top).toContain('2 of 6 ads need checking');
  });

  test('says when the ads have not been checked', () => {
    expect(renderPlan(stateFor({}, { issues: undefined }))).toMatch(/have not been checked/i);
  });

  test('says no web research was done and nothing was published', () => {
    const out = renderPlan(stateFor());
    const end = out.slice(out.indexOf('## What was not done'));
    expect(end).toMatch(/no web research was done/i);
    expect(end).toMatch(/nothing was published/i);
  });

  test('does not say that no web research was done when it was', () => {
    const research = { searchesUsed: 2, doneTopics: ['worries' as const], failedTopics: [], problems: [], findings: [{
      topic: 'worries' as const, summary: 'Buyers ask about the strap.', url: 'https://bags.example/',
      title: 'Bags', readOn: '2027-01-02' }] };
    const end = (more: object) => renderPlan(stateFor({}, { research: { ...research, ...more } }))
      .split('## What was not done')[1]!;
    expect(end({})).not.toMatch(/web research/i);
    expect(end({})).toMatch(/nothing was published/i);
    expect(end({ findings: [] })).toMatch(/web research found nothing useful/i);
    const failed = end({ failedTopics: ['ad_costs'], problems: ['Look in my_own_file *now*.'] });
    expect(failed).toContain('Ad costs. Look in my\\_own\\_file \\*now\\*.');
    expect(end({ findings: [], searchesUsed: 0 })).toMatch(/no web research was done/i);
  });

  test('reminds the user to read ads before publishing', () => {
    expect(renderPlan(stateFor())).toMatch(/read every ad and caption yourself before you publish/i);
  });

  test('says results are not guaranteed', () => {
    expect(renderPlan(stateFor())).toMatch(/results are not guaranteed/i);
  });

  test('leaves out calendar and follow-up headings', () => {
    const out = renderPlan(stateFor());
    expect(out).not.toMatch(/calendar|follow-?up|results mode/i);
  });
});

const event = (eventDate: string, more = {}) => ({ topic: 'events' as const, summary: 'A spring fair opens.',
  url: 'https://made-up.example/fair', title: 'Fairs', readOn: '2027-01-02', eventDate, ...more });
const postFor = (id: string, more: Partial<Post> = {}): Post =>
  ({ id, purpose: 'Answer a worry', scene: `A shelf for ${id}.`, caption: captionFor(id), ...more });

/** A plan with three campaigns over 15 days from Monday, 4 January 2027. 7 posts a week need 5 new ones. */
function dated(perWeek: number, more: Partial<PlanState> = {}, budget = 2000000): PlanState {
  const state = stateFor({ budget }, more);
  state.facts = [...state.facts, fact('startDate', '2027-01-04'),
    fact('postsPerWeek', String(perWeek), { value: perWeek })];
  return state;
}
const calendarOf = (out: string) => {
  const from = out.indexOf('## Calendar');
  expect(from).toBeGreaterThan(-1);
  return out.slice(from, out.indexOf('\n## ', from + 1));
};
/** Each day of the calendar with its lines. */
const daysOf = (out: string) => calendarOf(out).split('\n- ').slice(1)
  .filter((entry) => /^\*\*\w+day, /.test(entry) && !entry.includes(' to '));
const dayOf = (out: string, date: string) => {
  const found = daysOf(out).filter((entry) => entry.startsWith(`**${date}**`));
  expect(found, date).toHaveLength(1);
  return found[0]!;
};

describe('the calendar', () => {
  const FIVE = ['1', '2', '3', '4', '5'].map((number) => `post-${number}`);
  const full = (more: Partial<PlanState> = {}) => dated(7, { posts: FIVE.map((id) => postFor(id)), ...more });

  test('stands after the campaigns and before the posts', () => {
    const found = headings(renderPlan(full()));
    const order = ['## Campaign 3', '## Measuring rules', '## Calendar', '## New posts', '## What was not done']
      .map((start) => found.findIndex((line) => line.startsWith(start)));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test('shows when each campaign runs, and its first and last day', () => {
    const out = renderPlan(full());
    for (const line of ['**Test:** Monday, 4 January 2027 to Friday, 8 January 2027',
      '**Scale:** Saturday, 9 January 2027 to Monday, 18 January 2027',
      '**Warm:** Tuesday, 12 January 2027 to Monday, 18 January 2027']) expect(calendarOf(out)).toContain(line);
    expect(dayOf(out, 'Monday, 4 January 2027')).toContain('Start the Test campaign (Campaign 1)');
    expect(dayOf(out, 'Friday, 8 January 2027')).toContain('Last day of the Test campaign');
    const last = dayOf(out, 'Monday, 18 January 2027');
    expect(last).toContain('Last day of the Scale campaign');
    expect(last).toContain('Last day of the Warm campaign');
  });

  test('says on the first day of scale to judge the test, and what moves if the owner waits', () => {
    const out = renderPlan(full());
    const scale = dayOf(out, 'Saturday, 9 January 2027');
    expect(scale).toMatch(/Judge the test first.*wait/);
    expect(scale.indexOf('Judge the test')).toBeLessThan(scale.indexOf('Start the Scale campaign'));
    expect(scale).toMatch(/If you wait, the later dates of the ads move by as many days\. Events keep their dates, and the posts need not move/);
    expect(calendarOf(out).match(/Judge the test first/g)).toHaveLength(1);
    expect(out).not.toMatch(/every later date/i);
    expect(renderPlan(dated(3, {}, 300000))).not.toContain('Judge the test');
  });

  test.each(['orders', 'messages', 'awareness'] as const)(
    'the advice to wait agrees with the rule for choosing winners for the goal %s, everywhere', (goal) => {
      const state = full();
      state.facts = [...state.facts, fact('goal', goal)];
      const rule = winnerRule(goal, 'messenger', 5);
      state.strategy = { ...state.strategy!, winnerRule: rule };
      const scale = dayOf(renderPlan(state), 'Saturday, 9 January 2027');
      const dates = renderStrategy(state).split('DATES')[1]!.split('\n\n')[0]!;
      for (const text of [scale, dates]) {
        expect(text).toContain(JUDGE_TEST);
        expect(text).not.toMatch(/too few/i);
      }
      // Only the rule for orders has a second measure, for when there are too few of them.
      expect(rule.includes('If no ad has that many')).toBe(goal === 'orders');
      expect(JUDGE_TEST).toMatch(/also when it (?:names|uses) a second measure/);
      expect(JUDGE_TEST).toMatch(/Wait only if .*no answer.*hardly anyone has seen or clicked the ads, written, called or ordered/);
    });

  test('says what happens to the test while the owner waits', () => {
    expect(JUDGE_TEST).toMatch(/may keep running.*costs more than planned.*pause it, and then start Scale with only the new ads, or stop there/);
  });

  test('the playbook gives the same advice', () => {
    expect(playbooks.text.measuring).toMatch(/too few orders.*second measure/i);
    expect(playbooks.text.measuring).not.toContain('Wait for enough orders before judging.');
  });

  test('names the ads whose notes must be read before their campaign starts', () => {
    const out = renderPlan(full({ issues: [issue('test-3', 'ad', 'A.'), issue('test-4', 'image', 'B.'),
      issue('test-5', 'caption', 'C.'), issue('warm-1', 'ad', 'D.', 'claims_not_checked')] }));
    const startOf = (date: string) => lines(dayOf(out, date)).find((line) => line.includes('Start the'))!;
    expect(startOf('Monday, 4 January 2027')).toContain('**Check** the notes at test-3, test-4 first.');
    expect(startOf('Saturday, 9 January 2027')).not.toContain('Check');
    expect(startOf('Tuesday, 12 January 2027')).toContain('**Check** the notes at warm-1 first.');
  });

  test('names each post with what it is about and where its text is, without the text', () => {
    const out = renderPlan(full());
    expect(dayOf(out, 'Monday, 4 January 2027')).toMatch(
      /ad test-1 \(Angle of test-1\).*in Campaign 1, under "Ad test-1"/);
    const calendar = calendarOf(out);
    for (const { id } of full().ads!) expect(calendar.split(`under "Ad ${id}"`)).toHaveLength(2);
    for (const id of FIVE) {
      expect(calendar).toMatch(new RegExp(`${id} \\(Answer a worry\\).*under "New post ${id}"`));
    }
    expect(calendar).not.toMatch(/Opening|Body|```|Check\b/);
    expect(out.split('Body test-1')).toHaveLength(3);
    expect(daysOf(out)).toHaveLength(15);
  });

  test('lists only days with something to do, in the order of the dates', () => {
    const out = renderPlan(dated(1, { research: { searchesUsed: 1, doneTopics: [], failedTopics: [], problems: [],
      findings: [event('2027-01-13'), event('2027-02-20', { summary: 'Too late.' })] } }));
    const days = daysOf(out).map((entry) => Number(/, (\d+) January/.exec(entry)![1]));
    expect(days).toEqual([...days].sort((a, b) => a - b));
    expect(days.length).toBeLessThan(10);
    expect(days).toEqual(expect.arrayContaining([4, 8, 9, 12, 13, 18]));
    const fair = dayOf(out, 'Wednesday, 13 January 2027');
    expect(fair).toContain('A spring fair opens.');
    expect(fair).toContain('check the date');
    expect(fair).toContain('<https://made-up.example/fair>');
    expect(calendarOf(out)).not.toContain('Too late.');
    expect(calendarOf(out)).toContain('not every caption');
  });

  test('marks a post that needs checking, but not for a note about the text of the ad', () => {
    const out = renderPlan(full({ issues: [issue('test-1', 'caption', 'A.'), issue('test-2', 'image', 'B.'),
      issue('test-3', 'ad', 'C.'), issue('test-4', 'ad', 'D.', 'claims_not_checked'), issue('post-2', 'image', 'E.')] }));
    const marked = daysOf(out).flatMap((entry) => lines(entry))
      .filter((line) => line.includes('Post:') && line.includes('**Check')).map((entry) => /(?:test|scale|warm|post)-\d/.exec(entry)![0]);
    expect(marked.sort()).toEqual(['post-2', 'test-1', 'test-2', 'test-4']);
  });

  test('marks posts that are missing, at the end too', () => {
    const state = full({ posts: FIVE.slice(1).map((id) => postFor(id)),
      captions: stateFor({ budget: 2000000 }).captions!.slice(1) });
    expect(missingPosts(state)).toEqual(['post-1']);
    const out = renderPlan(state);
    expect(daysOf(out).filter((entry) => entry.includes('**Missing')).map((entry) =>
      /(?:test|post)-\d/.exec(entry)![0]).sort()).toEqual(['post-1', 'test-1']);
    expect(out.slice(out.indexOf('## What was not done'))).toMatch(/new post.*not written: post-1/i);
  });

  test('says which posts are not written yet', () => {
    const out = renderPlan(full({ step: 'posts', posts: [postFor('post-1')],
      issues: [issue('post-1', 'caption', 'Not for now.')] }));
    expect(daysOf(out).filter((entry) => entry.includes('**Not written yet'))).toHaveLength(5);
    expect(out).not.toMatch(/Not for now|missing/i);
    expect(out.slice(out.indexOf('## What was not done'))).toContain('post-1, post-2, post-3, post-4, post-5');
  });

  test('with 0 posts a week shows the ads and says that no posts were planned', () => {
    const out = renderPlan(dated(0));
    expect(calendarOf(out)).toMatch(/No normal posts were planned, because.*0 a week/);
    expect(daysOf(out)).toHaveLength(5);
    expect(calendarOf(out)).not.toMatch(/test-1|not every caption/);
    expect(out).not.toContain('## New posts');
  });

  test('marks dates and numbers that the tool suggested', () => {
    const state = dated(3);
    state.facts = state.facts.map((one) => (one.key === 'startDate' ? { ...one, source: 'suggested' } : one));
    expect(calendarOf(renderPlan(state))).toMatch(/Monday, 4 January 2027 \(my suggestion\)/);
  });

  test('text from web pages and the model cannot change its structure', () => {
    const bad = 'x\n# Injected\n<script>';
    const state = full({ research: { searchesUsed: 1, doneTopics: [], failedTopics: [], problems: [],
      findings: [event('2027-01-05', { summary: bad, url: 'javascript:alert(1)' })] } });
    state.ads![0] = adFor('test-1', { angle: bad });
    const calendar = calendarOf(renderPlan(state));
    expect(calendar).not.toMatch(/^\s*# Injected/m);
    expect(calendar).not.toMatch(/(?<!\\)<(?:script|javascript)/);
  });

  test('is left out of a plan from before it, which still opens', () => {
    const state = PlanStateSchema.parse(JSON.parse(JSON.stringify(stateFor())));
    expect(renderPlan(state)).not.toMatch(/calendar/i);
  });
});

describe('the contents', () => {
  const contentsOf = (out: string) => out.split('## What is in this file')[1]!.split('\n## ')[0]!;

  test.each([
    ['everything', () => dated(7, { posts: [postFor('post-1')], research: { searchesUsed: 1, doneTopics: [],
      failedTopics: [], problems: [], findings: [event('2027-01-13')] } })],
    ['an older plan', () => stateFor()],
    ['no review, one campaign', () => dated(0, { review: undefined }, 300000)],
    ['no strategy', () => stateFor({}, { strategy: undefined, ads: undefined, captions: undefined })],
  ])('name every section once, in order: %s', (_, make) => {
    const out = renderPlan(make());
    const named = [...contentsOf(out).matchAll(/^- \*\*(.+?):\*\*/gm)].map(([, name]) => name);
    const sections = [...new Set(headings(out).filter((line) => line.startsWith('## ')).slice(1)
      .map((line) => line.slice(3).replace(/^(?:Campaign \d.*|How the budget is split)$/, 'Campaigns')))]
      .filter((name) => name !== 'Warnings');
    expect(named).toEqual(sections);
  });
});
