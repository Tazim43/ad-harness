import { answerText, sourceMark } from '../answers.js';
import { JUDGE_TEST, stageDates } from '../calendar.js';
import { dateInWords } from '../dates.js';
import { getFact } from '../facts.js';
import { goalNotes, goalText, rulesIntro } from '../goal-texts.js';
import type { PlanState } from '../state.js';
import type { Issue } from '../steps/ads.js';
import type { Numbers } from '../steps/review.js';
import { INTERESTS_NOTE, interestsOf, WARM_AUDIENCE, type Strategy } from '../steps/strategy.js';
import type { StageName } from '../structure.js';
import {
  adCountLine, BREAK_EVEN_MEANING, budgetLine, CAMPAIGN_NAMES, NO_STRATEGY, noRulesReason, NOT_GUARANTEED, numberLines, orderNote, ruleLines,
  shareLine,
} from './figures.js';
import { ownerText } from './issues.js';
import { adCostLines, findingLines } from './research.js';
import { oneLine } from './text.js';

// The approval screen is read in a terminal, so it has no Markdown.

const section = (title: string, lines: string[]) =>
  (lines.length === 0 ? [] : [[title, ...lines].join('\n')]);
const indented = (lines: string[]) => lines.map((line) => `  ${line}`);

function campaignLines(state: PlanState, { numbers, campaigns, winnerRule }: Strategy): string[] {
  const place = getFact(state.facts, 'location')?.text;
  return campaigns.flatMap((campaign, index) => {
    const { stage: name, choice, audience, why } = campaign;
    const stage = numbers.stages.find((one) => one.name === name);
    const interests = interestsOf(campaign).map(oneLine).join(', ');
    return [
      `${index + 1}. ${CAMPAIGN_NAMES[name]}`,
      ...indented([
        ...(stage ? [`Budget: ${budgetLine(state, stage)}`, `Ads: ${adCountLine(stage.newAds, stage)}`] : []),
        `Objective: ${oneLine(choice.objective)}`,
        `Conversion location: ${oneLine(choice.conversionLocation)}`,
        ...(name === 'warm' ? [`Who sees it: ${WARM_AUDIENCE}`] : []),
        `Audience: ${oneLine(audience.description)}, ages ${audience.ageMin} to ${audience.ageMax}`,
        ...(place ? [`Place: ${oneLine(place)}`] : []),
        ...(interests ? [`Interests: ${interests}`] : []),
        `Reason: ${oneLine(why)}`,
        ...(name === 'scale' && winnerRule ? [oneLine(winnerRule)] : []),
      ]),
    ];
  });
}

/** Nothing for a plan from before the calendar. */
function dateLines({ facts }: PlanState, { stages }: Numbers): string[] {
  const start = getFact(facts, 'startDate');
  const posts = getFact(facts, 'postsPerWeek');
  if (!start || !posts) return [];
  return [
    `Ads start: ${answerText(start)}${sourceMark(start)}`,
    ...stageDates(start.text, stages).map(({ stage, first, last }) =>
      `${CAMPAIGN_NAMES[stage]}: ${dateInWords(first)} to ${dateInWords(last)}`),
    `Normal posts: ${posts.text} a week${sourceMark(posts)}`,
    ...(stages.length > 1 ? [JUDGE_TEST] : []),
    'You can change the start date and the number of posts like any other answer.',
  ];
}

function strategySections(state: PlanState, strategy: Strategy): string[] {
  const { numbers, campaigns, structureWhy } = strategy;
  const rules = numbers.rules.flatMap((rule) =>
    [`${CAMPAIGN_NAMES[rule.stage]}:`, ...indented(
      [...ruleLines(state, numbers, rule), ...shareLine(state, numbers, rule)])]);
  return [
    ...section('NUMBERS', indented([
      ...numberLines(state, numbers), BREAK_EVEN_MEANING,
      ...(state.research ? adCostLines(state.research) : [])])),
    ...section('CAMPAIGNS', [
      `Goal: ${goalText(state.facts)}`,
      ...goalNotes(state.facts),
      ...(structureWhy ? [oneLine(structureWhy)] : []),
      ...campaignLines(state, strategy),
      ...(campaigns.some((one) => interestsOf(one).length > 0) ? [INTERESTS_NOTE] : []),
      ...orderNote(state, numbers),
    ]),
    ...section('DATES', indented(dateLines(state, numbers))),
    ...section('MEASURING RULES', indented(rules.length > 0
      ? [...rulesIntro(state.facts), ...rules] : [noRulesReason(numbers)])),
  ];
}

/** A note about a whole campaign carries the name of the stage in place of an ad. */
function issueLine(issue: Issue): string {
  const { adId, part } = issue;
  const about = Object.hasOwn(CAMPAIGN_NAMES, adId)
    ? `${CAMPAIGN_NAMES[adId as StageName]} campaign` : `${adId} (${part})`;
  return `${about}: ${ownerText(issue)}`;
}

export function renderStrategy(state: PlanState): string {
  const { review, strategy } = state;
  const bullets = (texts: string[]) => texts.map((one) => `  - ${oneLine(one)}`);
  return [
    ...section('WARNINGS', bullets(review?.warnings ?? [])),
    ...(strategy ? strategySections(state, strategy) : [NO_STRATEGY]),
    ...section('ADS TO CHECK', bullets((state.issues ?? []).map(issueLine))),
    ...section('POINTS TO THINK ABOUT', bullets(review?.concerns ?? [])),
    ...section('WHAT I FOUND ON THE WEB', indented(state.research ? findingLines(state.research) : [])),
    NOT_GUARANTEED,
  ].join('\n\n');
}
