import {
  checkMaxSearches, type ModelProvider, type ModelRequest, type SearchRequest, type SearchResult,
} from './types.js';

type Queues = Map<string, unknown[]>;

/**
 * A stand-in for tests: gives the queued replies for each label, in order.
 * It can search only when it is given search results, which may be an empty object.
 * Unless a search result has its own passages, its whole text cites all its sources.
 */
export class FakeModel implements ModelProvider {
  readonly name = 'fake';
  readonly calls: ModelRequest<unknown>[] = [];
  readonly searches: SearchRequest[] = [];
  readonly search?: (req: SearchRequest) => Promise<SearchResult>;
  private readonly replies: Queues;

  constructor(
    replies: Record<string, unknown[]>,
    searchResults?: Record<string, (Partial<SearchResult> | Error)[]>,
  ) {
    this.replies = queues(replies);
    if (searchResults) {
      const results = queues(searchResults);
      this.search = async (req) => {
        checkMaxSearches(req);
        this.searches.push(req);
        return fillIn(next(results, req.label) as Partial<SearchResult>);
      };
    }
  }

  async generate<T>(req: ModelRequest<T>): Promise<unknown> {
    this.calls.push(req);
    return next(this.replies, req.label);
  }
}

function fillIn(result: Partial<SearchResult>): SearchResult {
  const { text = '', sources = [] } = result;
  return {
    text,
    sources,
    passages: text ? [{ text, urls: sources.map(({ url }) => url) }] : [],
    searchesUsed: 1,
    complete: text !== '',
    ...result,
  };
}

function queues(replies: Record<string, unknown[]>): Queues {
  return new Map(Object.entries(replies).map(([label, queue]) => [label, [...queue]]));
}

function next(replies: Queues, label: string): unknown {
  const queue = replies.get(label);
  if (!queue?.length) throw new Error(`FakeModel has no reply left for "${label}"`);
  const reply = queue.shift();
  if (reply instanceof Error) throw reply;
  return reply;
}
