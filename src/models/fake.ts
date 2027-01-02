import {
  checkMaxSearches, type ModelProvider, type ModelRequest, type SearchRequest, type SearchResult,
} from './types.js';

type Queues = Map<string, unknown[]>;

/**
 * A stand-in for tests: gives the queued replies for each label, in order.
 * It can search only when it is given search results, which may be an empty object.
 */
export class FakeModel implements ModelProvider {
  readonly name = 'fake';
  readonly calls: ModelRequest<unknown>[] = [];
  readonly searches: SearchRequest[] = [];
  readonly search?: (req: SearchRequest) => Promise<SearchResult>;
  private readonly replies: Queues;

  constructor(
    replies: Record<string, unknown[]>,
    searchResults?: Record<string, (SearchResult | Error)[]>,
  ) {
    this.replies = queues(replies);
    if (searchResults) {
      const results = queues(searchResults);
      this.search = async (req) => {
        checkMaxSearches(req);
        this.searches.push(req);
        return next(results, req.label) as SearchResult;
      };
    }
  }

  async generate<T>(req: ModelRequest<T>): Promise<unknown> {
    this.calls.push(req);
    return next(this.replies, req.label);
  }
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
