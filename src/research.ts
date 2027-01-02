import type { Deps } from './deps.js';
import { BadOutputError, ProviderError, SearchUnavailableError, type SearchResult } from './models/types.js';
import { oneLine } from './output/text.js';
import { localDate, type PlanState } from './state.js';
import { extractFindings } from './steps/extract-findings.js';
import { chooseProductQuestion, searchTopic } from './steps/search-topic.js';
import { StoppedError } from './ui.js';

/** The most web searches for one plan, over all its sessions. */
export const MAX_SEARCHES = 8;
/** How they are shared out, in the order in which the topics are searched. */
export const SEARCH_SHARE = { competitors: 2, worries: 2, events: 1, ad_costs: 1, product: 2 };
export type Topic = keyof typeof SEARCH_SHARE;
export const TOPICS = Object.keys(SEARCH_SHARE) as Topic[];

const TOPIC_NAMES: Record<Topic, string> = {
  competitors: 'Competitor offers', worries: 'Customer worries', events: 'Season and events',
  ad_costs: 'Ad costs', product: 'This product',
};

/** What a web page says. It is never a fact about the product, and no ad may use it. */
export interface Finding {
  topic: Topic;
  summary: string;
  url: string;
  /** Empty when the page has none. */
  title: string;
  /** The owner's own date, as YYYY-MM-DD. */
  readOn: string;
  eventDate?: string;
}

export interface Research {
  /** Includes searches that may have run in a request that failed or was stopped. */
  searchesUsed: number;
  /** Topics that are not searched again, including failed ones. */
  doneTopics: Topic[];
  findings: Finding[];
  /** One plain line for the owner about each thing that went wrong. */
  problems: string[];
}

type Result<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Gives an error back as a value, so that the plan goes on. Only Ctrl-C still stops. */
async function attempt<T>(ask: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await ask() };
  } catch (error) {
    if (error instanceof StoppedError) throw error;
    return { ok: false, error };
  }
}

/** A plain line that repeats nothing from an unexpected error. */
function explain(error: unknown): string {
  if (error instanceof ProviderError) return oneLine(error.message);
  return error instanceof BadOutputError ? 'The AI gave no usable answer.' : 'Something went wrong.';
}

const counted = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function closingLine({ findings, problems }: Research): string {
  if (findings.length === 0) return 'I found nothing useful on the web, so the plan goes on without it.';
  const pages = new Set(findings.map(({ url }) => url)).size;
  return `Found ${counted(findings.length, 'useful point')} from ${counted(pages, 'page')}.`
    + (problems.length > 0 ? ' Some things could not be looked up.' : '');
}

/** Searches the topics that are still open, and saves after every part. */
export async function runResearch(start: PlanState, deps: Deps): Promise<PlanState> {
  const { model, store, ui } = deps;
  const readOn = localDate(deps.now());
  let state = start;
  let research: Research = start.research ?? { searchesUsed: 0, doneTopics: [], findings: [], problems: [] };

  async function save(change: Partial<Research>): Promise<void> {
    research = { ...research, ...change };
    state = { ...state, research };
    await store.save(state);
  }
  const openTopics = () => TOPICS.filter((topic) => !research.doneTopics.includes(topic));

  async function finish(topic: Topic, problems: string[], findings: Finding[] = []): Promise<void> {
    await save({
      doneTopics: [...research.doneTopics, topic],
      findings: [...research.findings, ...findings],
      problems: problems.length === 0 ? research.problems
        : [...research.problems, `${TOPIC_NAMES[topic]}: ${problems.join(' ')}`],
    });
  }

  /** Nothing can be searched at all, which is said and noted once for all topics. */
  async function endWithoutSearch(why: string): Promise<PlanState> {
    await save({
      doneTopics: [...research.doneTopics, ...openTopics()],
      problems: [...new Set([...research.problems, why])],
    });
    ui.say(why);
    return state;
  }

  /** Counts the whole share as used before the request, because a failed one may have searched too. */
  async function search(topic: Topic, allowed: number, question?: string): Promise<Result<SearchResult>> {
    const before = research.searchesUsed;
    await save({ searchesUsed: before + allowed });
    const result = await attempt(() => searchTopic(model, state.facts, { topic, question, today: readOn, maxSearches: allowed }));
    if (result.ok) await save({ searchesUsed: before + result.value.searchesUsed });
    return result;
  }

  for (const topic of openTopics()) {
    if (!model.search) {
      return endWithoutSearch('The chosen AI provider cannot search the web, so the plan goes on without web research.');
    }
    const allowed = Math.min(SEARCH_SHARE[topic], MAX_SEARCHES - research.searchesUsed);
    if (allowed < 1) {
      await finish(topic, ['No web searches were left for this.']);
      continue;
    }

    let question: string | undefined;
    if (topic === 'product') {
      const chosen = await attempt(() => chooseProductQuestion(model, state.facts));
      if (!chosen.ok) {
        await finish(topic, [explain(chosen.error)]);
        continue;
      }
      question = chosen.value;
    }

    const found = await search(topic, allowed, question);
    if (!found.ok) {
      if (found.error instanceof SearchUnavailableError) return endWithoutSearch(explain(found.error));
      await finish(topic, [explain(found.error)]);
      continue;
    }
    const { complete, problem } = found.value;
    const problems = [
      ...(problem ? [oneLine(problem)] : []),
      ...(complete ? [] : ['The answer was cut short, so points may be missing.']),
    ];
    const read = await attempt(() => extractFindings(model, state, { topic, question, readOn, result: found.value }));
    if (!read.ok) problems.push(explain(read.error));
    const findings = read.ok ? read.value : [];
    if (findings.length === 0 && problems.length === 0) problems.push('No useful point with a source was found.');
    await finish(topic, problems, findings);
  }
  ui.say(closingLine(research));
  return state;
}
