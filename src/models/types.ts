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

export interface ModelProvider {
  name: string;
  /** Returns the raw answer. Use askModel, which checks it against the schema. */
  generate<T>(req: ModelRequest<T>): Promise<unknown>;
  /** What to tell a user who is not signed in, as far as that is known without the network. */
  signInProblem?(): Promise<string | undefined>;
}

/** The model answered, but the answer cannot be used. Asking again may help. */
export class BadOutputError extends Error {
  override name = 'BadOutputError';
}

/** The provider could not be used. The message is shown to the user as it is. */
export class ProviderError extends Error {
  override name = 'ProviderError';
}
