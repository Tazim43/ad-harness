import { answerText, sourceMark } from '../answers.js';
import { missingPosts, newPostIds, pendingPosts, planCalendar, stageDates, type CalendarDay } from '../calendar.js';
import { dateInWords } from '../dates.js';
import { getFact } from '../facts.js';
import type { PlanState } from '../state.js';
import type { Strategy } from '../steps/strategy.js';
import type { StageName } from '../structure.js';
import { CAMPAIGN_NAMES } from './figures.js';
import { hasCheck } from './issues.js';
import { plainLink } from './research.js';
import { inline, visibleLine } from './text.js';

type DayPost = NonNullable<CalendarDay['post']>;

const MISSING = '**Missing.** Write one yourself, or leave it out.';

/** The ad whose picture and caption are posted. Only notes about those two matter here. */
function captionLine({ ads = [], captions = [], issues = [] }: PlanState, { campaigns }: Strategy, id: string): string {
  const ad = ads.find((one) => one.id === id);
  if (!ad) return `Post: ad ${id}. ${MISSING}`;
  const place = `Campaign ${campaigns.findIndex(({ stage }) => stage === ad.stage) + 1}, under "Ad ${inline(id)}"`;
  return `Post: the picture and caption of ad ${inline(id)} (${inline(ad.angle)}). They are in ${place}.`
    + (captions.some(({ adId }) => adId === id) ? '' : ` The caption: ${MISSING}`)
    + (hasCheck(issues, id, ['caption', 'image']) ? ' **Check** the note there first.' : '');
}

function newPostLine(state: PlanState, id: string): string {
  const { posts, issues = [] } = state;
  if (pendingPosts(state).includes(id)) return `Post: new post ${id}. **Not written yet.**`;
  // A plan that was finished before the tool wrote such posts.
  if (!posts) return 'Post: something of your own. This plan has no text for this day.';
  const post = posts.find((one) => one.id === id);
  if (!post) return `Post: new post ${id}. ${MISSING}`;
  return `Post: new post ${inline(id)} (${inline(post.purpose)}). It is in "New posts", under "New post ${inline(id)}".`
    + (hasCheck(issues, id, ['caption', 'image']) ? ' **Check** the note there first.' : '');
}

/** New posts of the calendar that are not in this file. None for a plan from before there were any. */
export function unwrittenPosts(state: PlanState): string[] {
  const unwritten = new Set([...pendingPosts(state), ...missingPosts(state)]);
  return newPostIds(planCalendar(state)).filter((id) => unwritten.has(id));
}

/** What the owner does on each day, in the order of the dates. Nothing for a plan from before the calendar. */
export function calendarSection(state: PlanState): string[] {
  const { facts, strategy } = state;
  const days = planCalendar(state);
  const start = getFact(facts, 'startDate');
  const perWeek = getFact(facts, 'postsPerWeek');
  if (!strategy || !days || !start || !perWeek) return [];
  const dates = stageDates(start.text, strategy.numbers.stages);
  const numberOf = (name: StageName) => strategy.campaigns.findIndex(({ stage }) => stage === name) + 1;

  /** The notes that matter for the ads themselves. Those about a caption stand with its post. */
  const startLine = (name: StageName) => {
    const toCheck = (state.ads ?? []).filter(({ id, stage }) =>
      stage === name && hasCheck(state.issues ?? [], id, ['ad', 'image'])).map(({ id }) => inline(id));
    return `Start the ${CAMPAIGN_NAMES[name]} campaign (Campaign ${numberOf(name)}).`
      + (name === 'warm' ? ' Choose its custom audience first, as the campaign says.' : '')
      + (toCheck.length > 0 ? ` **Check** the notes at ${toCheck.join(', ')} first.` : '');
  };
  const postLine = ({ kind, id }: DayPost) =>
    (kind === 'caption' ? captionLine(state, strategy, id) : newPostLine(state, id));
  const entries = days.flatMap(({ date, ads, post, events = [] }) => {
    const lines = [
      // Before the campaign that waits for it.
      ...ads.flatMap(({ note }) => (note ? [note] : [])),
      ...dates.filter(({ first }) => first === date).map(({ stage }) => startLine(stage)),
      ...(post ? [postLine(post)] : []),
      ...events.map(({ summary, url, note }) =>
        `Event (${note}): ${inline(visibleLine(summary))} Page: ${plainLink(url)}`),
      ...dates.filter(({ last }) => last === date).map(({ stage }) =>
        `Last day of the ${CAMPAIGN_NAMES[stage]} campaign.`),
    ];
    return lines.length === 0 ? [] : [`- **${dateInWords(date)}**\n${lines.map((line) => `  - ${line}`).join('\n')}`];
  });

  const planned = strategy.numbers.stages.reduce((sum, { newAds }) => sum + newAds, 0);
  const used = days.filter(({ post }) => post?.kind === 'caption').length;
  return [
    '## Calendar',
    'These are planned dates. Nothing starts by itself: you start each campaign and publish each post. '
      + 'If you start the ads on another day, move the dates of all campaigns by as many days. Events keep their dates, '
      + 'and the posts need not move.',
    [
      `- **Ads start:** ${answerText(start)}${sourceMark(start)}`,
      ...dates.map(({ stage, first, last }) =>
        `- **${CAMPAIGN_NAMES[stage]}:** ${dateInWords(first)} to ${dateInWords(last)}`),
      `- **Normal posts:** ${perWeek.text} a week${sourceMark(perWeek)}`,
    ].join('\n'),
    ...(perWeek.value === 0 ? ['No normal posts were planned, because the plan is for 0 a week.']
      : used < planned ? ['There are fewer posts than ads, so not every caption has a day. The others are spare.'] : []),
    '### Day by day',
    'A campaign that has started runs until its last day. Days with nothing to start, post or check are left out.',
    entries.join('\n'),
  ];
}
