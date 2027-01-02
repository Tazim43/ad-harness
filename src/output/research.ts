import type { Research } from '../research.js';
import { TOPICS, type Topic } from '../topics.js';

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
