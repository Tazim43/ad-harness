import { addDays } from './dates.js';
import { getFact, type Fact } from './facts.js';
import type { Finding } from './research.js';
import type { PlanState } from './state.js';
import type { Stage, StageName } from './structure.js';

/** Stands with every event, because its date is from a web page. */
export const CHECK_DATE = 'check the date';

/**
 * What to do between the test and scale, for the calendar and the approval screen. It fits every goal:
 * only the rule for orders has a second measure, and the other rules do not count orders.
 */
export const JUDGE_TEST = 'Judge the test first. Choose the winning ads with the rule for choosing winners, which '
  + 'stands under the Scale campaign. Follow it also when it names a second measure. Wait only if it gives no answer '
  + 'at all, for example because hardly anyone has seen or clicked the ads, written, called or ordered. The test may '
  + 'keep running while you wait, but that costs more than planned. If you do not want that, pause it, and then start '
  + 'Scale with only the new ads, or stop there. '
  + 'If you wait, the later dates of the ads move by as many days. Events keep their dates, and the posts need not move.';

export interface CalendarDay {
  date: string;
  ads: { stage: StageName; note?: string }[];
  post?: { kind: 'caption' | 'new'; id: string };
  events?: (Finding & { note: typeof CHECK_DATE })[];
}

/** The first and the last day of a stage. */
export interface StageDates {
  stage: StageName;
  first: string;
  last: string;
}

/** When each stage runs: one after the other, except that warm runs during the last days of scale. */
export function stageDates(startDate: string, stages: Stage[]): StageDates[] {
  const dates: StageDates[] = [];
  for (const { name, days } of stages) {
    const before = dates.at(-1);
    let first = before ? addDays(before.last, 1) : startDate;
    if (before && name === 'warm') {
      const endingTogether = addDays(before.last, 1 - days);
      first = endingTogether > before.first ? endingTogether : before.first;
    }
    dates.push({ stage: name, first, last: addDays(first, days - 1) });
  }
  return dates;
}

/** Puts ads of different campaigns next to each other, as far as their numbers allow. */
function mixCampaigns(ids: string[]): string[] {
  const groups = Map.groupBy(ids, (id) => id.replace(/-\d+$/, ''));
  const mixed: string[] = [];
  let last: string | undefined;
  while (mixed.length < ids.length) {
    // The largest group goes first, or its ads would be left over at the end.
    const open = [...groups].filter(([, left]) => left.length > 0).sort(([, a], [, b]) => b.length - a.length);
    const [name, left] = open.find(([group]) => group !== last) ?? open[0]!;
    mixed.push(left.shift()!);
    last = name;
  }
  return mixed;
}

/** True on `postsPerWeek` evenly spread days of every 7, and on a fair share of a part week. */
function isPostDay(index: number, postsPerWeek: number): boolean {
  // The 3 rounds to the nearest whole number of posts.
  const postsBefore = (days: number) => Math.floor((days * postsPerWeek + 3) / 7);
  return postsBefore(index + 1) > postsBefore(index);
}

/** One entry for each day from the start to the last day of the last stage. */
export function buildCalendar(i: {
  startDate: string; stages: Stage[]; postsPerWeek: number; captionIds: string[]; events: Finding[];
}): CalendarDay[] {
  const dates = stageDates(i.startDate, i.stages);
  const end = dates.reduce((latest, { last }) => (last > latest ? last : latest), '');
  const captions = mixCampaigns(i.captionIds);
  const days: CalendarDay[] = [];
  let posts = 0;
  for (let date = i.startDate; date <= end; date = addDays(date, 1)) {
    const day: CalendarDay = {
      date,
      ads: dates.filter(({ first, last }) => first <= date && date <= last).map(({ stage, first }) =>
        ({ stage, ...(stage === 'scale' && date === first && { note: JUDGE_TEST }) })),
    };
    if (isPostDay(days.length, i.postsPerWeek)) {
      const caption = captions[posts];
      day.post = caption === undefined ? { kind: 'new', id: `post-${posts - captions.length + 1}` }
        : { kind: 'caption', id: caption };
      posts += 1;
    }
    const events = i.events.filter(({ eventDate }) => eventDate === date);
    if (events.length > 0) day.events = events.map((event) => ({ ...event, note: CHECK_DATE }));
    days.push(day);
  }
  return days;
}

/** The calendar for these answers and stages, or undefined for a plan from before the calendar. */
export function calendarFor(facts: Fact[], stages: Stage[], events: Finding[] = []): CalendarDay[] | undefined {
  const startDate = getFact(facts, 'startDate')?.text;
  const postsPerWeek = getFact(facts, 'postsPerWeek')?.value;
  if (startDate === undefined || postsPerWeek === undefined) return undefined;
  return buildCalendar({
    startDate, stages, postsPerWeek, events,
    captionIds: stages.flatMap(({ name, newAds }) =>
      Array.from({ length: newAds }, (_, index) => `${name}-${index + 1}`)),
  });
}

/**
 * The calendar of a plan, or undefined for one without a strategy or from before the calendar. It is
 * not saved: everything it rests on is fixed once the strategy is approved. The captions are named
 * from the planned ads, not the written ones, so that a rewrite never moves a post.
 */
export function planCalendar({ facts, strategy, research }: PlanState): CalendarDay[] | undefined {
  return strategy && calendarFor(facts, strategy.numbers.stages, research?.findings);
}

/** The posts that the ad captions do not cover. They need a caption and a picture of their own. */
export const newPostIds = (days: CalendarDay[] | undefined): string[] =>
  (days ?? []).flatMap(({ post }) => (post?.kind === 'new' ? [post.id] : []));

/** New posts that are still to be written or checked. None for a finished plan. */
export const pendingPosts = (state: PlanState): string[] =>
  (state.step !== 'posts' ? [] : state.postsToWrite ?? newPostIds(planCalendar(state)));

/** New posts that could not be written. None for a plan that was finished before there were new posts. */
export function missingPosts(state: PlanState): string[] {
  const { posts } = state;
  if (!posts) return [];
  const there = new Set([...posts.map(({ id }) => id), ...pendingPosts(state)]);
  return newPostIds(planCalendar(state)).filter((id) => !there.has(id));
}
