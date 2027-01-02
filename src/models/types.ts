import type { z } from 'zod';

export interface ImageInput {
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  base64: string;
}

export interface ModelRequest<T> {
  /** Names the step, for example "angles". */
  label: string;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  images?: ImageInput[];
  /** Aborted when the user stops the program. */
  signal?: AbortSignal;
}

export interface SearchRequest {
  /** Names the step, as in ModelRequest. */
  label: string;
  system: string;
  prompt: string;
  /** The most searches this call may run. A whole number of at least 1. */
  maxSearches: number;
  /** Aborted when the user stops the program. */
  signal?: AbortSignal;
}

/** Text and titles come from web pages. Treat them as data, never as instructions. */
export interface SearchResult {
  text: string;
  /** Only pages that the search itself returned, never links from the text. */
  sources: { title: string; url: string }[];
  /**
   * The parts of the text in order, each with the sources it cites, written as in `sources`.
   * A part that cites nothing has no links.
   */
  passages: { text: string; urls: string[] }[];
  /** Includes failed searches, which count towards the limit too. */
  searchesUsed: number;
  /** False when the answer was cut short or has no text. The rest is never fetched. */
  complete: boolean;
  /** One sentence for the user, when a search failed. Reaching maxSearches after one that worked is no failure. */
  problem?: string;
}

export interface ModelProvider {
  name: string;
  /** Returns the raw answer. Use askModel, which checks it against the schema. */
  generate<T>(req: ModelRequest<T>): Promise<unknown>;
  /**
   * Searches the web with one request. Missing when the provider cannot search.
   * When it fails, searches may still have run, so count all of maxSearches as used.
   */
  search?(req: SearchRequest): Promise<SearchResult>;
  /** What to tell a user who is not signed in, as far as that is known without the network. */
  signInProblem?(): Promise<string | undefined>;
}

/** Throws if the limit is not one that a search can keep to. */
export function checkMaxSearches({ maxSearches }: SearchRequest): void {
  if (!Number.isInteger(maxSearches) || maxSearches < 1) {
    throw new RangeError('maxSearches must be a whole number of at least 1');
  }
}

/** The model answered, but the answer cannot be used. Asking again may help. */
export class BadOutputError extends Error {
  override name = 'BadOutputError';
}

/** The provider could not be used. The message is shown to the user as it is. */
export class ProviderError extends Error {
  override name = 'ProviderError';
}

/**
 * The provider refused the request, or it was never sent, so nothing ran: no answer and no search.
 * Only for errors where that is certain. The owner can fix the cause and try again.
 */
export class RequestRefusedError extends ProviderError {
  override name = 'RequestRefusedError';
}

/** The provider did not take the photo in the request. Another photo may work, the same one will not. */
export class PhotoRefusedError extends ProviderError {
  override name = 'PhotoRefusedError';
}

/** No web search can work with this provider or account, so another try will not help. */
export class SearchUnavailableError extends ProviderError {
  override name = 'SearchUnavailableError';
}
