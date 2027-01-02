import type { Finding, Research } from '../research.js';
import { TOPICS, type Topic } from '../topics.js';
import { inline, visibleLine } from './text.js';

const TOPIC_NAMES: Record<Topic, string> = {
  competitors: 'Competitor offers', worries: 'Customer worries', events: 'Season and events',
  ad_costs: 'Ad costs', product: 'What matters most for this product',
};

/** What is missing from the research, and why. Undefined when it worked and found something. */
export function researchGap(research: Research | undefined): string | undefined {
  const { searchesUsed, failedTopics, findings, problems } = research
    ?? { searchesUsed: 0, failedTopics: [], findings: [], problems: [] };
  const empty = findings.length === 0;
  if (empty && searchesUsed === 0) return ['No web research was done.', ...problems].join(' ');
  if (failedTopics.length === 0) {
    return empty ? 'The web research found nothing useful for this plan.' : undefined;
  }
  if (empty && failedTopics.length === TOPICS.length) {
    return ['The web research could not be done.', ...problems].join(' ');
  }
  return [
    'The web research could not be finished.',
    `What is missing: ${failedTopics.map((topic) => TOPIC_NAMES[topic]).join(', ')}.`,
    ...problems,
    ...(empty ? ['The other searches found nothing useful.'] : []),
  ].join(' ');
}

const counted = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** What the owner reads when the research ends. */
export function researchResult(research: Research): string {
  const { findings } = research;
  const pages = new Set(findings.map(({ url }) => url)).size;
  const gap = researchGap(research);
  return [
    ...(findings.length > 0
      ? [`Found ${counted(findings.length, 'useful point')} from ${counted(pages, 'page')}.`] : []),
    ...(gap ? [gap] : []),
  ].join(' ');
}

// The findings. The words come from web pages, so each goes on one line without hidden characters.

const MOST_ON_SCREEN = 2;
const LONGEST_TITLE = 70;
const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function shortened(title: string): string {
  const all = [...letters.segment(title)].map(({ segment }) => segment);
  return all.length <= LONGEST_TITLE ? title : `${all.slice(0, LONGEST_TITLE - 1).join('').trim()}…`;
}

const MAY_BE_WRONG = 'These points come from web pages and may be wrong. They changed no figure in '
  + 'this plan. Do not use them as claims in your ads.';

const byTopic = (findings: Finding[], topics: Topic[]) => topics.flatMap((topic) => {
  const found = findings.filter((one) => one.topic === topic);
  return found.length === 0 ? [] : [{ topic, found }];
});

const eventLine = ({ topic, eventDate }: Finding) => (topic !== 'events' ? []
  : [eventDate ? `Date: ${eventDate} (check the date)` : 'No exact date was found (check the date)']);

/** Each link stands at the end of a line of its own, so that it can be copied. */
function screenLines(found: Finding[]): string[] {
  const more = found.length - MOST_ON_SCREEN;
  return [
    ...found.slice(0, MOST_ON_SCREEN).flatMap((finding) => [
      `- ${visibleLine(finding.summary)}`,
      ...eventLine(finding).map((line) => `  ${line}`),
      `  ${shortened(visibleLine(finding.title)) || 'Page without a title'}, read on ${finding.readOn}`,
      `  ${visibleLine(finding.url)}`,
    ]),
    ...(more > 0 ? [`There ${more === 1 ? 'is' : 'are'} ${more} more. The plan file will list all of them.`] : []),
  ];
}

/** What web pages say about ad costs, to stand beside the expected cost. */
export function adCostLines({ findings }: Research): string[] {
  const found = findings.filter(({ topic }) => topic === 'ad_costs');
  return found.length === 0 ? [] : [
    'Ad costs from the web, which may not fit this shop. They change no figure here:',
    ...screenLines(found).map((line) => `  ${line}`),
  ];
}

/** The findings of the other topics, for the approval screen. */
export function findingLines({ findings }: Research): string[] {
  const groups = byTopic(findings, TOPICS.filter((topic) => topic !== 'ad_costs'));
  return groups.length === 0 ? [] : [MAY_BE_WRONG, ...groups.flatMap(({ topic, found }) =>
    [`${TOPIC_NAMES[topic]}:`, ...screenLines(found).map((line) => `  ${line}`)])];
}

/** A link that Markdown shows in full and as it is. */
export function plainLink(url: string): string {
  const link = visibleLine(url);
  return /^https?:/i.test(link)
    ? `<${link.replace(/[<>\s]/gu, (sign) => encodeURIComponent(sign))}>` : inline(link);
}

/** Every finding, for the plan file. */
export function findingsSection({ findings }: Research): string[] {
  if (findings.length === 0) return [];
  return ['## What I found on the web', MAY_BE_WRONG, ...byTopic(findings, [...TOPICS]).flatMap(({ topic, found }) => [
    `### ${TOPIC_NAMES[topic]}`,
    found.map((finding) => [
      `- ${inline(visibleLine(finding.summary))}`,
      ...eventLine(finding),
      `${inline(visibleLine(finding.title) || 'Page without a title')}, read on ${finding.readOn}: ${plainLink(finding.url)}`,
    ].join('\\\n  ')).join('\n'),
  ])];
}
