import Anthropic from '@anthropic-ai/sdk';
import { loadConfig } from '@anthropic-ai/sdk/core/credentials';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import {
  BadOutputError, checkMaxSearches, ProviderError, SearchUnavailableError,
  type ModelProvider, type ModelRequest, type SearchRequest, type SearchResult,
} from './types.js';
import { visibleLine } from '../output/text.js';

export type Effort = NonNullable<Anthropic.OutputConfig['effort']>;

/** The part of the SDK client used here, so that tests can pass a stub. */
export interface ClaudeClient {
  messages: {
    parse(
      params: Anthropic.MessageCreateParamsNonStreaming,
      options?: { signal?: AbortSignal },
    ): PromiseLike<{ stop_reason: Anthropic.StopReason | null; parsed_output: unknown }>;
    /** Used only to search, so a stub that does not search can leave it out. */
    create?(
      params: Anthropic.MessageCreateParamsNonStreaming,
      options?: { signal?: AbortSignal; maxRetries?: number },
    ): PromiseLike<Anthropic.Message>;
  };
}

const SIGN_IN = 'You are not signed in to Claude. Run "ant auth login", or set ANTHROPIC_API_KEY '
  + 'to your API key, then try again.';
const SEARCH_OFF = 'Web search is turned off for your Claude account. Somebody who manages the account '
  + 'can turn it on in the Claude Console settings, under Capabilities.';
const MAX_TOKENS = 16000;
const MAX_TITLE = 200;

export class ClaudeModel implements ModelProvider {
  readonly name = 'claude';
  private client: ClaudeClient | undefined;

  constructor(
    private readonly settings: { model: string; effort: Effort },
    private readonly createClient: () => ClaudeClient = () => new Anthropic(),
  ) {}

  async generate<T>(req: ModelRequest<T>): Promise<unknown> {
    const client = this.connect();
    let unreadable = false;
    // The SDK's own parser also checks the schema. askModel does that for every
    // provider, so only read the JSON here and note when it cannot be read.
    const format = {
      ...zodOutputFormat(req.schema),
      parse: (text: string): unknown => {
        try {
          return JSON.parse(text);
        } catch (error) {
          unreadable = true;
          throw error;
        }
      },
    };
    const images: Anthropic.ImageBlockParam[] = (req.images ?? []).map((image) => ({
      type: 'image',
      source: { type: 'base64', media_type: image.mediaType, data: image.base64 },
    }));

    let reply;
    try {
      reply = await client.messages.parse({
        model: this.settings.model,
        max_tokens: MAX_TOKENS,
        system: req.system,
        messages: [{ role: 'user', content: [...images, { type: 'text', text: req.prompt }] }],
        output_config: { effort: this.settings.effort, format },
      }, { signal: req.signal });
    } catch (error) {
      if (unreadable) throw new BadOutputError('the answer was cut off or was not valid JSON');
      throw explain(error);
    }

    if (reply.stop_reason !== 'end_turn') {
      throw new BadOutputError(`the model stopped early (${reply.stop_reason})`);
    }
    if (reply.parsed_output == null) throw new BadOutputError('the answer was empty');
    return reply.parsed_output;
  }

  async search(req: SearchRequest): Promise<SearchResult> {
    checkMaxSearches(req);
    const { messages } = this.connect();
    if (!messages.create) throw new SearchUnavailableError('Web search is not available here.');

    let reply;
    try {
      reply = await messages.create({
        model: this.settings.model,
        max_tokens: MAX_TOKENS,
        system: req.system,
        messages: [{ role: 'user', content: req.prompt }],
        tools: [{
          type: 'web_search_20260318',
          name: 'web_search',
          max_uses: req.maxSearches,
          // Without this, searches run from code that Claude writes.
          allowed_callers: ['direct'],
        }],
        output_config: { effort: this.settings.effort },
      // A request sent again could run its searches again, and nobody would count them.
      }, { signal: req.signal, maxRetries: 0 });
    } catch (error) {
      if (searchIsOff(error)) throw new SearchUnavailableError(SEARCH_OFF, { cause: error });
      throw explain(error);
    }
    return readSearch(reply, req.maxSearches);
  }

  async signInProblem(): Promise<string | undefined> {
    // A header set by hand may hold a sign-in of its own.
    if (['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS']
      .some((name) => process.env[name]?.trim())) return undefined;
    try {
      // Only says which kind of sign-in is set up. It does not read the secret itself.
      return await loadConfig() ? undefined : SIGN_IN;
    } catch {
      return undefined;
    }
  }

  private connect(): ClaudeClient {
    try {
      this.client ??= this.createClient();
    } catch (error) {
      throw new ProviderError(SIGN_IN, { cause: error });
    }
    return this.client;
  }
}

/** The API has no error type for this, so it is known only by its message. */
function searchIsOff(error: unknown): boolean {
  return error instanceof Anthropic.BadRequestError
    && /web.?search[^.]*(not enabled|disabled)/i.test(error.message);
}

function readSearch(reply: Anthropic.Message, maxSearches: number): SearchResult {
  const stop = reply.stop_reason;
  const cutOff = stop === 'max_tokens' || stop === 'model_context_window_exceeded';
  // A paused answer could be resumed, but that could go over the limit, so it ends here.
  if (stop !== 'end_turn' && stop !== 'pause_turn' && !cutOff) {
    throw new BadOutputError(`the model stopped early (${stop})`);
  }

  let text = '';
  let inText = false;
  let requests = 0;
  let failure: string | undefined;
  const blocks: Anthropic.TextBlock[] = [];
  const sources = new Map<string, SearchResult['sources'][number]>();
  for (const block of reply.content) {
    if (block.type === 'text') {
      // Citations split one sentence over several blocks. Only other blocks separate paragraphs.
      text += inText || !text ? block.text : `\n\n${block.text}`;
      inText = true;
      if (block.text.trim()) blocks.push(block);
      continue;
    }
    inText = false;
    if (block.type === 'server_tool_use' && block.name === 'web_search') requests += 1;
    if (block.type !== 'web_search_tool_result') continue;
    if (!Array.isArray(block.content)) {
      failure ??= block.content.error_code;
      continue;
    }
    for (const { title, url } of block.content) {
      const key = linkKey(url);
      if (key && !sources.has(key)) sources.set(key, { title: shortTitle(title), url });
    }
  }
  text = text.trim();

  if (!text) {
    if (cutOff) throw new BadOutputError(`the model stopped early (${stop})`);
    if (failure && !sources.size) throw new ProviderError(searchProblem(failure).join(' '));
    if (!failure && !(stop === 'pause_turn' && sources.size)) throw new BadOutputError('the answer was empty');
  }
  return {
    text,
    sources: [...sources.values()],
    passages: blocks.map((block) => ({ text: block.text, urls: citedSources(block, sources) })),
    searchesUsed: countSearches(reply.usage, requests, maxSearches),
    complete: stop === 'end_turn' && text !== '',
    ...(failure && { problem: searchProblem(failure)[0] }),
  };
}

/** The links a text block cites, written as they are in the sources. Other links are left out. */
function citedSources(block: Anthropic.TextBlock, sources: Map<string, { url: string }>): string[] {
  const urls = new Set<string>();
  for (const citation of block.citations ?? []) {
    if (citation.type !== 'web_search_result_location') continue;
    const source = sources.get(linkKey(citation.url) ?? '');
    if (source) urls.add(source.url);
  }
  return [...urls];
}

/**
 * The reported usage may leave out failed searches, but those count towards the limit too.
 * Counting too many is the safe side when the reply does not say.
 */
function countSearches(usage: Anthropic.Usage | undefined, requests: number, maxSearches: number): number {
  const reported = usage && (usage.server_tool_use?.web_search_requests ?? 0);
  if (reported !== undefined && Number.isInteger(reported) && reported >= 0) return Math.max(reported, requests);
  return requests || maxSearches;
}

/** What makes two links the same page, or undefined if the link is not a plain web link. */
function linkKey(url: string): string | undefined {
  // Invisible and text-direction characters can make a link look like another one.
  if (/[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test(url)) return undefined;
  const link = URL.parse(url);
  if (!link || !['http:', 'https:'].includes(link.protocol) || link.username || link.password) return undefined;
  link.hash = '';
  return link.href;
}

function shortTitle(title: string | null | undefined): string {
  const letters = [...visibleLine(title ?? '')];
  return letters.length > MAX_TITLE ? `${letters.slice(0, MAX_TITLE - 1).join('')}…` : letters.join('');
}

/** What went wrong with a search inside a reply, and what to do about it. */
function searchProblem(code: string): [problem: string, advice: string] {
  if (code === 'too_many_requests') {
    return ['There were too many web searches at once.', 'Wait a minute, then try again.'];
  }
  if (code === 'max_uses_exceeded') return ['The web search limit was reached.', 'Nothing was found before that.'];
  if (code === 'unavailable') return ['Web search was not working.', 'Try again in a few minutes.'];
  return ['A web search could not be done.', 'Please try again.'];
}

/** Turns an SDK error into advice, without repeating anything the server sent. */
function explain(error: unknown): ProviderError {
  return new ProviderError(advice(error), { cause: error });
}

function advice(error: unknown): string {
  if (error instanceof Anthropic.APIConnectionError) {
    return 'Could not reach Claude. Check your internet connection, then try again.';
  }
  // WorkloadIdentityError is a failed sign-in token exchange; the SDK does not export it here.
  if (error instanceof Anthropic.CredentialsError || error instanceof Anthropic.AuthenticationError
    || (error instanceof Error && error.constructor.name === 'WorkloadIdentityError')) {
    return SIGN_IN;
  }
  if (error instanceof Anthropic.APIError) {
    // An empty balance can arrive as an ordinary bad request, known only by its message.
    if (error.status === 402 || error.type === 'billing_error'
      || error.message.includes('credit balance is too low')) {
      return 'Your Claude account has no credit left. Add credit on the billing page of the '
        + 'Claude Console, then try again.';
    }
    if (error instanceof Anthropic.PermissionDeniedError) {
      return 'Your Claude account does not have access to this. Check which account you are signed '
        + 'in with, or ask the account owner for access.';
    }
    if (error instanceof Anthropic.NotFoundError) {
      return 'Claude does not know the chosen model. Check the model name in ad-expert.config.json.';
    }
    if (error instanceof Anthropic.RateLimitError) {
      return 'Too many requests to Claude just now. Wait a minute, then try again.';
    }
    if (error instanceof Anthropic.InternalServerError) {
      return 'Claude is having trouble right now. Wait a few minutes, then try again.';
    }
  }
  const status = error instanceof Anthropic.APIError && error.status ? ` (error ${error.status})` : '';
  return `The request to Claude failed${status}. Please try again. If it keeps happening, check `
    + 'the settings in ad-expert.config.json.';
}
