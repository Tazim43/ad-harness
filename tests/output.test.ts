import { beforeAll, describe, expect, test } from 'vitest';
import type { Fact } from '../src/facts.js';
import { buildImagePrompt } from '../src/image-prompt.js';
import { formatMoney } from '../src/money.js';
import { renderPlan, renderStrategy } from '../src/output.js';
import { loadPlaybooks, type Playbooks } from '../src/playbooks.js';
import type { PlanState } from '../src/state.js';
import type { Ad, Issue } from '../src/steps/ads.js';
import type { Caption } from '../src/steps/captions.js';
import { calculateNumbers, type Numbers } from '../src/steps/review.js';
import { INTERESTS_NOTE, type Strategy } from '../src/steps/strategy.js';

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
