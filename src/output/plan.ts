import { pendingPosts } from '../calendar.js';
import { getFact } from '../facts.js';
import { goalNotes, goalText, rulesIntro } from '../goal-texts.js';
import type { PlanState } from '../state.js';
import type { Review } from '../steps/review.js';
import { INTERESTS_NOTE, interestsOf, WARM_AUDIENCE, type Strategy } from '../steps/strategy.js';
import { adBlocks } from './ads.js';
import { calendarSection, unwrittenPosts } from './calendar.js';
import {
  adCountLine, BREAK_EVEN_MEANING, budgetLine, CAMPAIGN_NAMES, NO_STRATEGY, noRulesReason, NOT_GUARANTEED, numberLines, orderNote, ruleLines,
  shareText, workingLines,
} from './figures.js';
import { checkSummary, issueBlock } from './issues.js';
import { postsSection } from './posts.js';
import { findingsSection, researchGap } from './research.js';
import { inline } from './text.js';

const list = (items: string[]) => items.map((item) => `- ${item}`).join('\n');
/** A heading and its list, or nothing when the list is empty. */
const listed = (heading: string, items: string[]) =>
  (items.length === 0 ? [] : [heading, list(items)]);

function header({ facts, id, strategy, ads = [], posts = [] }: PlanState): string[] {
  const first = ads[0]?.id;
  const product = getFact(facts, 'product')?.text;
  return [
    `# ${product ? inline(product) : 'Ad plan'}`,
    `Date: ${id.slice(0, 10)}. Plan: ${id}.`,
    ...(strategy ? [`**Goal:** ${goalText(facts)}`, ...goalNotes(facts)] : []),
    ...(first ? ['If a generated picture is wrong, get a better image prompt with this command, '
      + `ending in the name of that ad${posts.length > 0 ? ' or new post' : ''}: \`ad-expert fix-image ${id} ${inline(first)}\``] : []),
  ];
}

function beforePublishing(state: PlanState): string[] {
  const { review, ads = [], posts = [], strategy, issues } = state;
  const campaigns = strategy?.campaigns.map(({ stage }) => stage) ?? [];
  return [
    ...listed('## Warnings', (review?.warnings ?? []).map((one) => `**Warning:** ${inline(one)}`)),
    '## Before you publish',
    ...checkSummary(ads, posts, campaigns, issues),
    list([
      `Read every ad${posts.length > 0 ? ', new post' : ''} and caption yourself before you publish. The checks can miss things.`,
      'Look at every picture. The product must look as it does in your photo.',
      NOT_GUARANTEED,
      'This file holds private figures, such as what the product costs you. Do not share it as it is.',
    ]),
  ];
}

function productReview(review: Review | undefined): string[] {
  if (!review) return [];
  return [
    '## Product review',
    ...listed('### Who may buy, and why',
      review.buyers.map(({ who, why }) => `**${inline(who)}:** ${inline(why)}`)),
    ...listed('### What may stop them',
      review.objections.map(({ objection, answer }) => `**${inline(objection)}** ${inline(answer)}`)),
    ...listed('### Points to think about', review.concerns.map(inline)),
  ];
}

function numbersSection(state: PlanState, { numbers }: Strategy): string[] {
  return [
    '## Numbers',
    list(numberLines(state, numbers).map(inline)),
    BREAK_EVEN_MEANING,
    ...listed('How it was worked out:', workingLines(state, numbers)),
  ];
}

function campaignSection(state: PlanState, strategy: Strategy, index: number): string[] {
  const { numbers, campaigns, winnerRule } = strategy;
  const { stage: name, choice, audience, why } = campaigns[index]!;
  const interests = interestsOf(campaigns[index]!);
  const stage = numbers.stages.find((one) => one.name === name);
  const place = getFact(state.facts, 'location')?.text;
  const issues = state.issues ?? [];
  const ads = (state.ads ?? []).filter((ad) => ad.stage === name);
  const adIds = new Set((state.ads ?? []).map(({ id }) => id));
  return [
    `## Campaign ${index + 1} of ${campaigns.length}: ${CAMPAIGN_NAMES[name]}`,
    // A count issue carries the name of the campaign, not of an ad.
    ...issues.filter(({ adId }) => adId === name && !adIds.has(adId)).map(issueBlock),
    list([`**Objective:** ${inline(choice.objective)}`]),
    ...(name === 'scale' && winnerRule ? [inline(winnerRule)] : []),
    '### Ad set',
    list([
      `**Conversion location:** ${inline(choice.conversionLocation)}`,
      ...(stage ? [`**Budget:** ${budgetLine(state, stage)}`] : []),
      ...(place ? [`**Location:** ${inline(place)}`] : []),
      ...(name === 'warm' ? [`**Who sees it:** ${WARM_AUDIENCE}`] : []),
      `**Ages:** ${audience.ageMin} to ${audience.ageMax}`,
      `**Audience:** ${inline(audience.description)}`,
      ...(interests.length > 0
        ? [`**Interests:** ${interests.map(inline).join(', ')}`] : []),
      `**Why:** ${inline(why)}`,
    ]),
    ...(interests.length > 0 ? [INTERESTS_NOTE] : []),
    ...(ads.length > 0 ? ['### Ads'] : []),
    ...(stage && ads.length > 0
      ? [`Put all of these in the one ad set: ${adCountLine(ads.length, stage)}.`] : []),
    ...ads.flatMap((ad) =>
      adBlocks(ad, state.captions?.find(({ adId }) => adId === ad.id), issues)),
  ];
}

function campaignSections(state: PlanState, strategy: Strategy): string[] {
  const { campaigns, structureWhy } = strategy;
  return [
    ...(structureWhy ? ['## How the budget is split', inline(structureWhy)] : []),
    ...orderNote(state, strategy.numbers),
    ...campaigns.flatMap((_, index) => campaignSection(state, strategy, index)),
  ];
}

function measuringSection(state: PlanState, strategy: Strategy): string[] {
  const { numbers } = strategy;
  if (numbers.rules.length === 0) return ['## Measuring rules', noRulesReason(numbers)];
  return [
    '## Measuring rules',
    ...rulesIntro(state.facts),
    ...numbers.rules.flatMap((rule) => [
      ...listed(`### ${CAMPAIGN_NAMES[rule.stage]} campaign`, ruleLines(state, numbers, rule)),
      ...shareText(state, strategy, rule),
    ]),
  ];
}

/** Without posts that may still change, so that the file stays the same until all of them are done. */
function withoutPending(state: PlanState): PlanState {
  const pending = new Set(pendingPosts(state));
  return pending.size === 0 ? state : { ...state,
    posts: state.posts?.filter(({ id }) => !pending.has(id)),
    issues: state.issues?.filter(({ adId }) => !pending.has(adId)) };
}

function notDone(state: PlanState): string[] {
  const gap = researchGap(state.research);
  const unwritten = unwrittenPosts(state);
  return ['## What was not done', list([
    ...(gap ? [inline(gap)] : []),
    ...(unwritten.length > 0 ? [`Some new posts were not written: ${unwritten.join(', ')}.`] : []),
    'Nothing was published.',
  ])];
}

/** A part of the file, for the list of contents. */
interface Part {
  name: string;
  about: string;
  blocks: string[];
}

/** The contents name only the parts that are there. */
function contents(parts: Part[]): string[] {
  return ['## What is in this file', list(parts.map(({ name, about }) => `**${name}:** ${about}`))];
}

export function renderPlan(given: PlanState): string {
  const state = withoutPending(given);
  const { strategy, research } = state;
  const parts: Part[] = [
    { name: 'Before you publish', about: 'warnings, and what to check yourself.', blocks: beforePublishing(state) },
    { name: 'Product review', about: 'who may buy, and what may stop them.', blocks: productReview(state.review) },
    ...(strategy ? [
      { name: 'Numbers', about: 'what you can spend on ads for one order.', blocks: numbersSection(state, strategy) },
      { name: 'Campaigns', about: 'the settings for Ads Manager, and each ad with its caption and image prompt.',
        blocks: campaignSections(state, strategy) },
      { name: 'Measuring rules', about: 'when to stop an ad or raise the budget.', blocks: measuringSection(state, strategy) },
    ] : []),
    { name: 'Calendar', about: 'what to start and post on which day.', blocks: calendarSection(state) },
    { name: 'New posts', about: 'normal posts for your page, with their captions and image prompts.',
      blocks: postsSection(state) },
    { name: 'What I found on the web', about: 'the research, with links.', blocks: research ? findingsSection(research) : [] },
    { name: 'What was not done', about: 'what the tool could not do, or leaves to you.', blocks: notDone(state) },
  ].filter(({ blocks }) => blocks.length > 0);
  return `${[
    ...header(state),
    ...(strategy ? [] : [NO_STRATEGY]),
    ...contents(parts),
    ...parts.flatMap(({ blocks }) => blocks),
  ].join('\n\n')}\n`;
}
