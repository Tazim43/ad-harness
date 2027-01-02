import type { Deps } from './deps.js';
import {
  BadOutputError, ProviderError, RequestRefusedError, SearchUnavailableError, type SearchResult,
} from './models/types.js';
import { researchResult } from './output/research.js';
import { oneLine } from './output/text.js';
import { localDate, type PlanState } from './state.js';
import { extractFindings } from './steps/extract-findings.js';
import { chooseProductQuestion, searchTopic } from './steps/search-topic.js';
import { MAX_SEARCHES, SEARCH_SHARE, TOPICS, type Topic } from './topics.js';
import { StoppedError, type Ui } from './ui.js';

export { MAX_SEARCHES, SEARCH_SHARE, TOPICS, type Topic } from './topics.js';

/** What a web page says. It is never a fact about the product, and no ad may use it. */
export interface Finding {
  topic: Topic;
  summary: string;
  url: string;
  /** Empty when the page has none. */
  title: string;
  /** The owner's own date, as YYYY-MM-DD. */
  readOn: string;
  /** Only for the topic of events. */
  eventDate?: string;
}

/** What a search brought back. It is web text, so it goes only to the request that reads it. */
export interface Unread extends Pick<SearchResult, 'sources' | 'passages' | 'complete' | 'problem'> {
  topic: Topic;
  /** Only for the topic "product". */
  question?: string;
  readOn: string;
}

export interface Research {
  /** Includes searches that may have run in a request that failed or was stopped. */
  searchesUsed: number;
  /** Topics that are not searched again, including failed ones. */
  doneTopics: Topic[];
  /** Topics where something went wrong. One that only found nothing useful is not here. */
  failedTopics: Topic[];
  findings: Finding[];
  /** Why topics failed: each reason once, in plain words for the owner. */
  problems: string[];
  /** Kept until it is read, so that a stop in between costs no second search. */
  unread?: Unread;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: unknown };

/** Gives an error back as a value, so that the plan goes on. Ctrl-C still stops. */
async function attempt<T>(ask: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await ask() };
  } catch (error) {
    if (error instanceof StoppedError) throw error;
    return { ok: false, error };
  }
}

/** The owner can fix what was refused and resume, so this stops the plan like any other step. */
function stopIfRefused(result: Result<unknown>): void {
  if (!result.ok && result.error instanceof RequestRefusedError) throw result.error;
}

/** A plain line that repeats nothing from an unexpected error. */
function explain(error: unknown): string {
  if (error instanceof ProviderError) return oneLine(error.message);
  return error instanceof BadOutputError ? 'The AI gave no usable answer.' : 'Something went wrong.';
}

/** The answers that every search is about. */
const SEARCHED_FOR: Record<string, string> = { product: 'product', location: 'places you sell to' };

/**
 * What changes in the plan when the answer with this key does: the old findings no longer fit a new
 * product or place, so they go, and only the searches that are left can look again.
 */
export function researchAgain({ research }: PlanState, key: string, ui: Ui): Partial<PlanState> {
  const changed = SEARCHED_FOR[key];
  // A plan from before there was research goes on without it.
  if (!research || !changed) return {};
  const { findings, doneTopics } = research;
  const drop = findings.length > 0
    ? `What I found on the web was for your old answer about the ${changed}, so I have dropped it. ` : '';
  const left = Math.max(0, MAX_SEARCHES - research.searchesUsed);
  // Nothing to say when another changed answer has just led here.
  if (drop || doneTopics.length > 0) {
    ui.say(drop + (left === 0 ? `All ${MAX_SEARCHES} searches of this plan are used, so nothing new was looked up.`
      : `I will look again on the web with the ${left === 1 ? '1 search that is' : `${left} searches that are`} left.`));
  }
  return {
    research: { searchesUsed: research.searchesUsed, doneTopics: [], failedTopics: [], findings: [], problems: [] },
    step: 'research',
  };
}

/** Searches the topics that are still open, and saves after every part. */
export async function runResearch(start: PlanState, deps: Deps): Promise<PlanState> {
  const { model, store, ui } = deps;
  const today = localDate(deps.now());
  let state = start;
  let research: Research = start.research
    ?? { searchesUsed: 0, doneTopics: [], failedTopics: [], findings: [], problems: [] };

  async function save(change: Partial<Research>): Promise<void> {
    research = { ...research, ...change };
    state = { ...state, research };
    await store.save(state);
  }
  const openTopics = () => TOPICS.filter((topic) => !research.doneTopics.includes(topic));

  async function finish(topics: Topic[], problems: string[], findings: Finding[] = []): Promise<void> {
    const { unread: _, ...rest } = research;
    research = rest;
    await save({
      doneTopics: [...research.doneTopics, ...topics],
      failedTopics: problems.length === 0 ? research.failedTopics : [...research.failedTopics, ...topics],
      findings: [...research.findings, ...findings],
      problems: [...new Set([...research.problems, ...problems])],
    });
  }

  /** Searches one topic. Undefined when that did not work, which is then saved already. */
  async function search(topic: Topic): Promise<Unread | undefined> {
    const before = research.searchesUsed;
    const maxSearches = Math.min(SEARCH_SHARE[topic], MAX_SEARCHES - before);
    if (!model.search) {
      await finish(openTopics(), ['The chosen AI provider cannot search the web.']);
      return undefined;
    }
    if (maxSearches < 1) {
      await finish([topic], ['No web searches were left for this plan.']);
      return undefined;
    }

    let question: string | undefined;
    if (topic === 'product') {
      const chosen = await attempt(() => chooseProductQuestion(model, state.facts));
      stopIfRefused(chosen);
      if (!chosen.ok) {
        await finish([topic], [explain(chosen.error)]);
        return undefined;
      }
      question = chosen.value;
    }

    // Counted in full before the request, because one that fails or is stopped may have searched too.
    // The limit relies on the provider: it must keep to maxSearches inside one request.
    await save({ searchesUsed: before + maxSearches });
    const found = await attempt(() => searchTopic(model, state.facts, { topic, question, today, maxSearches }));
    if (!found.ok) {
      const off = found.error instanceof SearchUnavailableError;
      // Nothing was searched in these two cases.
      if (off || found.error instanceof RequestRefusedError) await save({ searchesUsed: before });
      stopIfRefused(found);
      await finish(off ? openTopics() : [topic], [explain(found.error)]);
      return undefined;
    }
    const { searchesUsed, sources, passages, complete, problem } = found.value;
    const unread: Unread = {
      topic, ...(question !== undefined && { question }), readOn: today, sources, passages, complete,
      ...(problem !== undefined && { problem }),
    };
    await save({ searchesUsed: before + searchesUsed, unread });
    return unread;
  }

  for (let topic = openTopics()[0]; topic; topic = openTopics()[0]) {
    // A stopped session may have left an answer that nobody has read.
    const unread = research.unread ?? await search(topic);
    if (!unread) continue;
    const read = await attempt(() => extractFindings(model, state, unread, today));
    stopIfRefused(read);
    await finish([unread.topic], [
      ...(unread.problem ? [oneLine(unread.problem)] : []),
      ...(unread.complete ? [] : ['The answer was cut short, so points may be missing.']),
      ...(read.ok ? [] : [explain(read.error)]),
    ], read.ok ? read.value : []);
  }
  ui.say(researchResult(research));
  return state;
}
