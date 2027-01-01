import type { ModelProvider, ModelRequest } from './types.js';

/** A stand-in for tests: gives the queued replies for each label, in order. */
export class FakeModel implements ModelProvider {
  readonly name = 'fake';
  readonly calls: ModelRequest<unknown>[] = [];
  private readonly replies: Map<string, unknown[]>;

  constructor(replies: Record<string, unknown[]>) {
    this.replies = new Map(Object.entries(replies).map(([label, queue]) => [label, [...queue]]));
  }

  async generate<T>(req: ModelRequest<T>): Promise<unknown> {
    this.calls.push(req);
    const queue = this.replies.get(req.label);
    if (!queue?.length) throw new Error(`FakeModel has no reply left for "${req.label}"`);
    const reply = queue.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  }
}
