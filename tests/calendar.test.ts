import { rm } from 'node:fs/promises';
import { afterEach, describe, expect, test } from 'vitest';
import { readAnswer } from '../src/answers.js';
import { buildCalendar, CHECK_DATE, planCalendar, stageDates, type CalendarDay } from '../src/calendar.js';
import { allowedNumbers } from '../src/checks.js';
import { addDays, dateInWords, readDate } from '../src/dates.js';
import { getFact, missingRequired, publicFacts, type Fact } from '../src/facts.js';
import { runFlow } from '../src/flow.js';
import { orderNote } from '../src/output/figures.js';
import { renderPlan, renderStrategy } from '../src/output.js';
import type { Finding } from '../src/research.js';
import { localDate, PlanStateSchema, type PlanState } from '../src/state.js';
import { calculateNumbers, type Numbers } from '../src/steps/review.js';
import type { Stage, StageName } from '../src/structure.js';
import { StoppedError } from '../src/ui.js';
import {
  APPROVE, BUYERS, CHANGE_FACT, FACTS, factsWith, planAt as newPlan, playbooks, replies, REVIEW, strategyReply,
} from './plan-fixtures.js';

const folders: string[] = [];
async function planAt(more: Partial<PlanState> = {}) {
  const plan = await newPlan(more);
  folders.push(plan.root);
  return plan;
}
const zone = process.env.TZ;
afterEach(async () => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

const TODAY = '2027-01-02';
const stage = (name: StageName, days: number): Stage =>
  ({ name, days, budget: days * 1000, dailyBudget: 1000, newAds: 3, winnerSlots: 0 });
const SINGLE = [stage('single', 7)];
const TWO = [stage('test', 5), stage('scale', 10)];
const THREE = [...TWO, stage('warm', 7)];
const ids = (name: string, count: number) => Array.from({ length: count }, (_, i) => `${name}-${i + 1}`);
const build = (more: Partial<Parameters<typeof buildCalendar>[0]> = {}) => buildCalendar(
  { startDate: '2027-01-04', stages: THREE, postsPerWeek: 3, captionIds: [], events: [], ...more });
const event = (eventDate: string | undefined, summary = 'A festival'): Finding => ({
  topic: 'events', summary, url: 'https://made-up.example/', title: 'Made up', readOn: TODAY,
  ...(eventDate && { eventDate }) });
const posts = (days: CalendarDay[]) => days.flatMap(({ post }) => (post ? [post.id] : []));
const postDays = (days: CalendarDay[]) => days.flatMap(({ post }, index) => (post ? [index] : []));
const spans = (startDate: string, stages: Stage[]) =>
  stageDates(startDate, stages).map(({ stage: name, first, last }) => [name, first, last]);

describe.each(['Asia/Dhaka', 'America/New_York', 'Pacific/Kiritimati'])('dates in %s', (tz) => {
  test('no day is lost or doubled, also when the clocks change', () => {
    process.env.TZ = tz;
    const offsets = { 'Asia/Dhaka': -360, 'America/New_York': 300, 'Pacific/Kiritimati': -840 };
    expect(new Date('2027-01-02T12:00:00Z').getTimezoneOffset()).toBe(offsets[tz as 'Asia/Dhaka']);
    const all = build({ startDate: '2027-01-01', stages: [stage('single', 730)] }).map(({ date }) => date);
    expect(new Set(all).size).toBe(730);
    expect(all.at(-1)).toBe('2028-12-30');
    expect(all).toContain('2028-02-29');
    expect(addDays('2027-03-14', 1)).toBe('2027-03-15');
    expect(addDays('2027-11-07', 1)).toBe('2027-11-08');
    expect(dateInWords('2027-01-04')).toBe('Monday, 4 January 2027');
    expect(readDate('1 March', '2027-02-28')).toMatchObject({ date: '2027-03-01' });
  });

  test('today is the date of the owner', () => {
    process.env.TZ = tz;
    const today = localDate(new Date('2027-01-02T20:00:00Z'));
    expect(today).toBe(tz === 'America/New_York' ? '2027-01-02' : '2027-01-03');
    expect(readDate('tomorrow', today)).toMatchObject({ date: addDays(today, 1) });
  });
});

describe('reading a start date', () => {
  test.each([
    ['2027-01-25', '2027-01-25'], ['25/1/2027', '2027-01-25'], ['25-01-2027', '2027-01-25'],
    ['25.1.27', '2027-01-25'], ['২৫/০১/২০২৭', '2027-01-25'], ['২০২৭-০১-২৫', '2027-01-25'],
    ['today', TODAY], ['Tomorrow.', '2027-01-03'], ['আজ', TODAY], ['আগামীকাল', '2027-01-03'],
    ['আগামী কাল', '2027-01-03'], ['কাল', '2027-01-03'],
    ['25/1', '2027-01-25'], ['1/1', '2028-01-01'], ['2/1', TODAY], ['২৫/১', '2027-01-25'],
    ['25 January', '2027-01-25'], ['Jan 25', '2027-01-25'], ['25th of January, 2027', '2027-01-25'],
    ['January 3rd, 2027', '2027-01-03'], ['1 JAN', '2028-01-01'], ['3Sept', '2027-09-03'], ['25-Jan-2027', '2027-01-25'],
    ['২৫ জানুয়ারি', '2027-01-25'], ['৩রা জানুয়ারী ২০২৭', '2027-01-03'], ['১লা ফেব্রুয়ারি', '2027-02-01'],
    ['ফেব্রুয়ারির ৫ তারিখ', '2027-02-05'], ['১৬ই ডিসেম্বর', '2027-12-16'], ['২০শে আগস্ট', '2027-08-20'],
    ['2028-01-02', '2028-01-02'],
  ])('%s', (typed, date) => {
    for (const text of [typed, typed.normalize('NFD')]) {
      const read = readDate(text, TODAY);
      expect(read).toMatchObject({ ok: true, date });
      expect(read.ok && read.note).toContain(dateInWords(date));
    }
  });

  test.each([
    ['1/1/2027', 'Friday, 1 January 2027 has already passed'],
    ['2026-12-31', 'has already passed'], ['2028-01-03', 'more than a year'], ['3 March 2029', 'more than a year'],
    ['30/2/2027', 'no such date'], ['1/25/2027', 'day first'], ['2027-13-01', 'no such date'],
    ['29 February 2027', 'no such date'],
    ['soon', 'cannot read'], ['', 'cannot read'], ['5', 'cannot read'], ['January 2027', 'cannot read'],
    ['25 January or 26 January', 'cannot read'], ['not tomorrow', 'cannot read'], ['গতকাল', 'cannot read'],
  ])('refuses "%s"', (typed, reason) => {
    const read = readDate(typed, TODAY);
    expect(read.ok).toBe(false);
    expect(!read.ok && read.reason).toContain(reason);
  });

  test('says how it was read when the day and the month could be swapped', () => {
    const note = (typed: string) => { const read = readDate(typed, TODAY); return read.ok ? read.note : ''; };
    expect(note('৩/৪/2027')).toContain('day 3, month 4');
    for (const clear of ['25/1/2027', '4/4/2027', '2027-04-03', '3 April']) expect(note(clear)).not.toContain('month');
  });

  test('a year is a full year from a leap day, and 29 February needs a leap year', () => {
    expect(readDate('28/2/2029', '2028-02-29')).toMatchObject({ date: '2029-02-28' });
    expect(readDate('1/3/2029', '2028-02-29').ok).toBe(false);
    expect(readDate('29 Feb', '2027-06-01')).toMatchObject({ date: '2028-02-29' });
  });

  test('posts a week are 0 to 7', () => {
    for (const [typed, value] of [['0', 0], ['৩', 3], ['7', 7]] as const) {
      expect(readAnswer('postsPerWeek', typed, [])).toMatchObject({ ok: true, fact: { value } });
    }
    for (const typed of ['8', '-1', '2.5', 'many', '']) expect(readAnswer('postsPerWeek', typed, []).ok).toBe(false);
  });
});

describe('the stages', () => {
  test('follow each other, and warm ends with scale', () => {
    expect(spans('2027-01-04', SINGLE)).toEqual([['single', '2027-01-04', '2027-01-10']]);
    expect(spans('2027-12-29', TWO)).toEqual(
      [['test', '2027-12-29', '2028-01-02'], ['scale', '2028-01-03', '2028-01-12']]);
    expect(spans('2028-02-25', THREE)).toEqual([['test', '2028-02-25', '2028-02-29'],
      ['scale', '2028-03-01', '2028-03-10'], ['warm', '2028-03-04', '2028-03-10']]);
  });

  test('a warm stage that is longer than scale starts with it', () => {
    const days = build({ stages: [...TWO, stage('warm', 12)] });
    expect(days).toHaveLength(17);
    expect(days[5]!.ads.map(({ stage: name }) => name)).toEqual(['scale', 'warm']);
    expect(days.at(-1)!.ads.map(({ stage: name }) => name)).toEqual(['warm']);
  });

  test('every day is there once, with its ads', () => {
    const days = build();
    expect(days.map(({ date }) => date)).toEqual(Array.from({ length: 15 }, (_, i) => addDays('2027-01-04', i)));
    expect(days.map(({ ads }) => ads.map(({ stage: name }) => name[0]).join(''))).toEqual(
      [...Array(5).fill('t'), ...Array(3).fill('s'), ...Array(7).fill('sw')]);
    const noted = days.filter(({ ads }) => ads.some(({ note }) => note));
    expect(noted.map(({ date }) => date)).toEqual(['2027-01-09']);
    expect(noted[0]!.ads[0]!.note).toMatch(/choose the winning ads.*wait only if/i);
  });
});

describe('the posts', () => {
  const long = (postsPerWeek: number, days = 28) => build({ stages: [stage('single', days)], postsPerWeek });

  test.each([0, 1, 2, 3, 4, 5, 6, 7])('%i a week are spread evenly', (count) => {
    const found = postDays(long(count));
    for (let week = 0; week < 4; week += 1) {
      expect(found.filter((day) => Math.floor(day / 7) === week)).toHaveLength(count);
    }
    const gaps = found.slice(1).map((day, index) => day - found[index]!);
    if (gaps.length > 0) expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  });

  test('a part week gets its fair share', () => {
    for (let count = 0; count <= 7; count += 1) {
      for (let days = 1; days <= 20; days += 1) {
        expect(postDays(long(count, days))).toHaveLength(Math.round((count * days) / 7));
      }
    }
  });

  test('captions come first, each once, and then new posts', () => {
    const days = build({ stages: TWO, postsPerWeek: 7, captionIds: ids('test', 2) });
    expect(posts(days)).toEqual(['test-1', 'test-2', ...ids('post', 13)]);
    expect(days.slice(0, 3).map(({ post }) => post!.kind)).toEqual(['caption', 'caption', 'new']);
  });

  test('mixes the campaigns', () => {
    const captionIds = [...ids('test', 5), ...ids('scale', 2), ...ids('warm', 3)];
    const days = build({ postsPerWeek: 7, captionIds });
    const used = posts(days).slice(0, 10);
    expect([...used].sort()).toEqual([...captionIds].sort());
    used.slice(1).forEach((id, index) => expect(id.split('-')[0]).not.toBe(used[index]!.split('-')[0]));
    // With fewer posts than captions, there are no new ones.
    expect(posts(build({ captionIds }))).toEqual(used.slice(0, 6));
  });

  test('the same input gives the same calendar, and is not changed', () => {
    const input = { startDate: '2027-01-04', stages: THREE, postsPerWeek: 5, captionIds: ids('test', 4),
      events: [event('2027-01-05')] };
    const before = structuredClone(input);
    expect(buildCalendar(input)).toEqual(buildCalendar(input));
    expect(input).toEqual(before);
  });
});

test('shows only dated events inside the calendar, and every one of them', () => {
  const days = build({ events: [event('2027-01-03'), event('2027-01-04', 'First'), event('2027-01-18', 'A'),
    event('2027-01-18', 'B'), event('2027-01-19'), event(undefined)] });
  expect(days.flatMap(({ date, events = [] }) => events.map(({ summary, note }) => [date, summary, note]))).toEqual(
    [['2027-01-04', 'First', CHECK_DATE], ['2027-01-18', 'A', CHECK_DATE], ['2027-01-18', 'B', CHECK_DATE]]);
  expect(CHECK_DATE).toBe('check the date');
});

// The questions, in the flow

const PLANNING = { startDate: undefined, postsPerWeek: undefined };
const OPEN = factsWith(PLANNING);
const START = /When should the ads start/;
const at = (key: string) => FACTS.findIndex((fact) => fact.key === key);
const numbersOf = (facts: Fact[] = FACTS) => calculateNumbers(facts, playbooks) as Numbers;
const ready = (facts: Fact[] = FACTS): Partial<PlanState> => ({
  step: 'approval', facts, review: { ...BUYERS, ...REVIEW, warnings: [] },
  strategy: { numbers: numbersOf(facts), structureWhy: '',
    winnerRule: null, campaigns: numbersOf(facts).stages.map(({ name }) => ({ ...strategyReply().campaigns[0]!,
      stage: name, choice: playbooks.objectives.orders.whatsapp })) },
});
/** The day after the "now" of the fixtures, in the time zone of this computer. */
const TOMORROW = addDays(localDate(new Date('2027-01-02T13:00:00Z')), 1);
const PASSED = factsWith({ startDate: { text: '2027-01-01' } });

describe('the two questions', () => {
  const start = (more: Partial<PlanState> = {}) =>
    planAt({ step: 'intake', intakeDone: false, facts: OPEN, ...more });
  const DONE = { questions: [], done: true };

  test('come last, together, and do not count as a round', async () => {
    const plan = await start({ facts: factsWith({ ...PLANNING, location: undefined }) });
    const { deps, ui, model } = plan.deps(['Springfield', 'soon', '1/1/2027', '৩/৪', '0'],
      { ...replies(), questions: [DONE, DONE] });
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(ui.asked.slice(0, 5).map((one) => one.split('\n')[0])).toEqual(['Which places can you sell to?',
      ...Array(3).fill('When should the ads start?'), 'How many normal posts, not ads, can you manage each week?']);
    expect(ui.asked[1]).toContain(dateInWords(TOMORROW));
    expect(ui.said.find((line) => START.test(line))).toMatch(/^1\. .*\n.*Why: .*\n2\. /);
    expect(ui.text).toContain('has already passed');
    expect(ui.text).toContain('day 3, month 4');
    const saved = await plan.saved();
    expect(saved.optionalRounds).toBe(0);
    expect(getFact(saved.facts, 'startDate')).toMatchObject({ text: '2027-04-03', source: 'you' });
    expect(getFact(saved.facts, 'postsPerWeek')).toMatchObject({ value: 0, source: 'you' });
    for (const { prompt } of model.calls.filter(({ label }) => label === 'questions')) {
      expect(prompt).not.toMatch(/startDate|postsPerWeek/);
    }
  });

  test.each([[['skip', 'skip']], [['enough']]])('%j takes the suggestions, marked as such', async (answers) => {
    const plan = await start();
    const { deps, ui } = plan.deps(answers, { ...replies(), questions: [DONE] });
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    const { facts } = await plan.saved();
    expect(getFact(facts, 'startDate')).toMatchObject({ text: TOMORROW, source: 'suggested' });
    expect(getFact(facts, 'postsPerWeek')).toMatchObject({ value: 3, source: 'suggested' });
    expect(ui.asked.filter((one) => START.test(one))).toHaveLength(1);
    expect(ui.said.at(-1)).toContain(`${dateInWords(TOMORROW)} (my suggestion)`);
    expect(ui.said.at(-1)).toContain('3 a week (my suggestion)');
  });

  test('a stop between them keeps the first answer', async () => {
    const plan = await start();
    const first = plan.deps(['5/2'], { questions: [DONE] });
    await expect(runFlow(plan.state, first.deps)).rejects.toThrow(StoppedError);
    const second = plan.deps(['2'], replies());
    await expect(runFlow(await plan.saved(), second.deps)).rejects.toThrow(StoppedError);
    expect(second.ui.asked[0]).toContain('How many normal posts');
    expect(getFact((await plan.saved()).facts, 'startDate')?.text).toBe('2027-02-05');
  });
});

describe('privacy', () => {
  const facts = factsWith({ startDate: { text: '2027-02-05' }, postsPerWeek: { text: '3', value: 3 } });

  test('no ad, writer or search gets the two facts', async () => {
    expect(publicFacts(facts).map(({ key }) => key)).not.toEqual(expect.arrayContaining(['startDate']));
    expect(publicFacts(facts).map(({ key }) => key)).not.toEqual(expect.arrayContaining(['postsPerWeek']));
    for (const number of ['3', '5', '2027']) expect(allowedNumbers(facts).has(number)).toBe(false);
    expect(missingRequired(OPEN)).toEqual([]);

    const plan = await planAt({ step: 'research', facts });
    const { deps, model } = plan.deps([APPROVE], { ...replies(), 'research-question': [{ question: 'Which size?' }] }, {
      'search-competitors': [{}], 'search-worries': [{}], 'search-events': [{}], 'search-ad_costs': [{}], 'search-product': [{}],
    });
    await runFlow(plan.state, deps);
    expect(model.searches).toHaveLength(5);
    for (const { label, system, prompt } of [...model.calls, ...model.searches]) {
      expect([label, `${system}${prompt}`]).not.toEqual([label,
        expect.stringMatching(/2027-02-05|5 February|Start date|Normal posts|startDate|postsPerWeek/)]);
    }
  });
});

describe('at approval', () => {
  test('both can be changed without new research, review or strategy', async () => {
    const plan = await planAt(ready());
    const { deps, ui, labels } = plan.deps([CHANGE_FACT, at('startDate'), '5/2/2027', CHANGE_FACT, at('postsPerWeek'), '৫']);
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(labels()).toEqual([]);
    const saved = await plan.saved();
    expect(saved).toMatchObject({ step: 'approval', strategy: plan.state.strategy, review: plan.state.review });
    // The screen shows both, so the owner sees it again before approving.
    const screens = ui.said.filter((one) => one.includes('DATES'));
    expect(screens).toHaveLength(3);
    expect(screens[2]).toContain('Friday, 5 February 2027');
    expect(screens[2]).toContain('5 a week');
  });

  test('a suggestion becomes the answer of the owner when they type it themselves', async () => {
    const plan = await planAt(ready(factsWith({ startDate: { source: 'suggested' } })));
    const { deps, ui } = plan.deps([CHANGE_FACT, at('startDate'), 'skip', CHANGE_FACT, at('startDate'), 'tomorrow']);
    await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
    expect(ui.text).toContain('I suggested');
    expect(getFact((await plan.saved()).facts, 'startDate')).toMatchObject({ text: TOMORROW, source: 'you' });
  });

  test('a date that passed while the screen was open is asked again', async () => {
    const plan = await planAt(ready());
    const { deps, ui } = plan.deps([APPROVE, '20/1', APPROVE], replies());
    let now = new Date('2027-01-02T13:00:00Z');
    const choose = ui.chooseOr.bind(ui);
    ui.chooseOr = (...args) => { now = new Date('2027-01-10T13:00:00Z'); return choose(...args); };
    const done = await runFlow(plan.state, { ...deps, now: () => now });
    expect(ui.text).toContain('has passed');
    expect(ui.asked.filter((one) => one.includes('Do you approve'))).toHaveLength(2);
    expect(getFact(done.facts, 'startDate')?.text).toBe('2027-01-20');
    expect(done.step).toBe('done');
  });

  test.each(['research', 'review', 'strategy', 'approval'] as const)(
    'a passed date is asked again before the step %s goes on', async (step) => {
      const plan = await planAt({ ...ready(PASSED), step });
      const { deps, ui, labels } = plan.deps([]);
      await expect(runFlow(plan.state, deps)).rejects.toThrow(StoppedError);
      expect(ui.asked).toHaveLength(1);
      expect(ui.asked[0]).toMatch(START);
      expect(labels()).toEqual([]);
      expect(getFact((await plan.saved()).facts, 'startDate')?.text).toBe('2027-01-01');
    });
});

describe('plans from before the calendar', () => {
  test('ask the two questions before approval', async () => {
    const plan = await planAt(ready(OPEN));
    const { deps, ui } = plan.deps(['skip', '2']);
    await expect(runFlow(await plan.saved(), deps)).rejects.toThrow(StoppedError);
    expect(ui.asked).toHaveLength(3);
  });

  test.each([[OPEN], [PASSED]])('ask nothing once approved', async (facts) => {
    const plan = await planAt({ ...ready(facts), step: 'ads', approvedAt: '2027-01-02T12:30:00.000Z' });
    const { deps, ui } = plan.deps([], replies());
    const done = await runFlow(plan.state, deps);
    expect(ui.asked).toEqual([]);
    const again = plan.deps([]);
    await runFlow(await plan.saved(), again.deps);
    expect(again.ui.asked).toEqual([]);
    expect(done.facts).toEqual(facts);
    expect(planCalendar(done)?.[0]?.date).toBe(getFact(facts, 'startDate')?.text);
  });
});

describe('the calendar of a plan', () => {
  const facts = factsWith({ budget: { text: '$30,000.00', value: 3000000 } });
  const state = PlanStateSchema.parse({ version: 1, id: '2027-01-02-abcd', createdAt: '2027-01-02T12:00:00.000Z',
    idea: 'bags', optionalRounds: 0, intakeDone: true, acceptedLoss: false, ...ready(facts) });

  test('is the same before the ads, during a rewrite and after', () => {
    const before = planCalendar(state)!;
    expect(before).toHaveLength(15);
    expect(posts(before)).toHaveLength(6);
    expect(planCalendar({ ...state, ads: [], captions: [] })).toEqual(before);
    expect(planCalendar({ ...state, strategy: undefined })).toBeUndefined();
  });

  test('the texts agree with it', () => {
    const numbers = numbersOf(facts);
    const [, scale, warm] = numbers.stages;
    const both = `$${((scale!.dailyBudget + warm!.dailyBudget) / 100).toLocaleString('en', { minimumFractionDigits: 2 })}`;
    for (const text of [renderStrategy(state), renderPlan(state)]) {
      expect(text).not.toContain('one after the other');
      expect(text).toContain('last 7 days');
      expect(text).toContain(both);
    }
    expect(renderStrategy(state)).toContain('Warm: Monday, 11 January 2027 to Sunday, 17 January 2027');
    const note = (stages: Stage[]) => orderNote(state, { ...numbers, stages }).join();
    expect(note(SINGLE)).toBe('');
    expect(note(TWO)).toContain('one after the other');
    expect(note([...TWO, stage('warm', 10)])).toContain('from the first day of scale to its last');
    expect(note([...TWO, stage('warm', 11)])).toContain('from the first day of scale, and for 1 day after it');
    expect(playbooks.text.structure).not.toContain('Stages run one after the other');
  });
});

test('the plan says what to do when the ads start on another day', () => {
  const state: PlanState = { version: 1, id: '2027-01-02-abcd', createdAt: TODAY, idea: '', optionalRounds: 0,
    intakeDone: true, acceptedLoss: false, facts: FACTS, ...ready(), step: 'done' };
  expect(renderPlan(state)).toContain('you start each campaign and publish each post. If you start the ads on another '
    + 'day, move the dates of all campaigns by as many days. Events keep their dates, and the posts need not move.');
});
