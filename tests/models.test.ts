import Anthropic from '@anthropic-ai/sdk';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { askModel } from '../src/models/ask.js';
import { ClaudeModel, type ClaudeClient } from '../src/models/claude.js';
import { FakeModel } from '../src/models/fake.js';
import { createProvider } from '../src/models/index.js';
import { BadOutputError, PhotoRefusedError, ProviderError, type ModelRequest } from '../src/models/types.js';

const req: ModelRequest<{ items: { title: string }[] }> = {
  label: 'angles',
  system: 'You plan ads.',
  prompt: 'List angles.',
  schema: z.object({ items: z.array(z.object({ title: z.string() })) }),
};
const good = { items: [{ title: 'Soft' }] };

describe('askModel', () => {
  it('returns a valid answer', async () => {
    const fake = new FakeModel({ angles: [good] });
    await expect(askModel(fake, req)).resolves.toEqual(good);
    expect(fake.calls).toHaveLength(1);
  });

  it('retries a wrong shape twice, then gives up', async () => {
    const fake = new FakeModel({ angles: [{}, {}, {}] });
    await expect(askModel(fake, req)).rejects.toThrow(BadOutputError);
    expect(fake.calls).toHaveLength(3);
  });

  it('recovers on the second try', async () => {
    const fake = new FakeModel({ angles: [{}, good] });
    await expect(askModel(fake, req)).resolves.toEqual(good);
    expect(fake.calls).toHaveLength(2);
  });

  it('tells the model what was wrong on a retry', async () => {
    const fake = new FakeModel({ angles: [{ items: [{ title: 1 }] }, good] });
    await askModel(fake, req);
    expect(fake.calls[1]?.prompt).toContain('List angles.');
    expect(fake.calls[1]?.prompt).toContain('items.0.title');
    expect(req.prompt).toBe('List angles.');
  });

  it('retries when the provider reports unusable output', async () => {
    const fake = new FakeModel({ angles: [new BadOutputError('the answer was cut off'), good] });
    await expect(askModel(fake, req)).resolves.toEqual(good);
    expect(fake.calls[1]?.prompt).toContain('the answer was cut off');
  });

  it('says what may help after the last try, without the name of the step', async () => {
    const fake = new FakeModel({ angles: [{}, {}, {}] });
    const error = await askModel(fake, req).catch((one: unknown) => one) as Error;
    expect(error.message).toBe('The AI did not give a usable answer after 3 tries. It may have refused the request, or '
      + 'the answer was too long. Try again. If it happens again, change your product description or your last answer.');
  });

  it('does not retry a ProviderError', async () => {
    const fake = new FakeModel({ angles: [new ProviderError('Not signed in.'), good] });
    await expect(askModel(fake, req)).rejects.toThrow('Not signed in.');
    expect(fake.calls).toHaveLength(1);
  });
});

describe('createProvider', () => {
  it('rejects an unknown provider name', () => {
    const make = () => createProvider({ provider: 'other', model: 'm', effort: 'medium' });
    expect(make).toThrow(ProviderError);
    expect(make).toThrow(/claude/);
  });

  it('rejects an unknown effort level', () => {
    expect(() => createProvider({ provider: 'claude', model: 'm', effort: 'huge' })).toThrow(/medium/);
  });

  it('accepts the shipped config file without needing a key', async () => {
    const config = JSON.parse(await readFile(new URL('../ad-expert.config.json', import.meta.url), 'utf8'));
    expect(config).toEqual({ provider: 'claude', model: 'claude-opus-5-6', effort: 'medium' });
    expect(createProvider(config).name).toBe('claude');
  });
});

type Params = Parameters<ClaudeClient['messages']['parse']>[0];
type Reply = Awaited<ReturnType<ClaudeClient['messages']['parse']>>;

function claude(parse: (params: Params) => Promise<Reply>): ClaudeModel {
  return new ClaudeModel({ model: 'claude-opus-5-6', effort: 'medium' }, () => ({ messages: { parse } }));
}

const replying = (reply: Reply) => claude(async () => reply);
const failing = (error: Error) => claude(async () => { throw error; });

async function problem(model: ClaudeModel): Promise<Error> {
  return model.generate(req).then(
    () => { throw new Error('expected a failure'); },
    (error: Error) => error,
  );
}

const apiError = (status: number, type: string, message: string) =>
  Anthropic.APIError.generate(status, { type: 'error', error: { type, message } }, undefined, new Headers());

describe('ClaudeModel', () => {
  it('sends images before the text and no sampling or thinking settings', async () => {
    let sent: Params | undefined;
    const model = claude(async (params) => {
      sent = params;
      return { stop_reason: 'end_turn', parsed_output: good };
    });
    await expect(model.generate({ ...req, images: [{ mediaType: 'image/png', base64: 'QUJD' }] }))
      .resolves.toEqual(good);
    expect(sent).toMatchObject({
      model: 'claude-opus-5-6',
      max_tokens: 16000,
      system: 'You plan ads.',
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
          { type: 'text', text: 'List angles.' },
        ],
      }],
      output_config: { effort: 'medium', format: { type: 'json_schema' } },
    });
    for (const key of ['thinking', 'temperature', 'top_p']) expect(sent).not.toHaveProperty(key);
  });

  it('passes on the signal that ends a request', async () => {
    const { signal } = new AbortController();
    let options: unknown;
    const model = new ClaudeModel({ model: 'm', effort: 'medium' }, () => ({ messages: {
      parse: async (_params, given) => {
        options = given;
        return { stop_reason: 'end_turn', parsed_output: good };
      },
    } }));
    await model.generate({ ...req, signal });
    expect(options).toEqual({ signal });
  });

  it.each(['refusal', 'max_tokens', 'schema_enforcement_failed'] as const)(
    'treats stop reason %s as bad output', async (stop_reason) => {
      await expect(replying({ stop_reason, parsed_output: good }).generate(req)).rejects.toThrow(BadOutputError);
    });

  it('treats an empty answer as bad output', async () => {
    await expect(replying({ stop_reason: 'end_turn', parsed_output: null }).generate(req))
      .rejects.toThrow(BadOutputError);
  });

  it('treats unreadable JSON as bad output', async () => {
    const model = claude(async (params) => {
      const format = params.output_config?.format as unknown as { parse(text: string): unknown };
      try {
        format.parse('{"items": [');
      } catch (error) {
        // The SDK wraps whatever the format's parser throws.
        throw new Anthropic.AnthropicError(`Failed to parse structured output: ${String(error)}`);
      }
      throw new Error('the parser accepted cut-off JSON');
    });
    await expect(model.generate(req)).rejects.toThrow(BadOutputError);
  });

  it('leaves shape checking to askModel', async () => {
    const model = claude(async (params) => {
      const format = params.output_config?.format as unknown as { parse(text: string): unknown };
      return { stop_reason: 'end_turn', parsed_output: format.parse('{"items": 1}') };
    });
    await expect(model.generate(req)).resolves.toEqual({ items: 1 });
  });

  it.each<[string, Error, RegExp]>([
    ['not signed in', apiError(401, 'authentication_error', 'invalid x-api-key'), /ant auth login.*ANTHROPIC_API_KEY/],
    ['missing credentials', new Anthropic.CredentialsError('Could not resolve'), /ant auth login/],
    ['no credit', apiError(400, 'invalid_request_error', 'Your credit balance is too low to access the API.'), /add credit/i],
    ['billing error', apiError(402, 'billing_error', 'raw-body'), /add credit/i],
    ['a broken server that speaks of credit', apiError(500, 'api_error', 'Your credit balance is too low to access the API.'), /having trouble/i],
    ['no access', apiError(403, 'permission_error', 'raw-body'), /access/i],
    ['unknown model', apiError(404, 'not_found_error', 'raw-body'), /ad-expert\.config\.json/],
    ['rate limit', apiError(429, 'rate_limit_error', 'raw-body'), /wait/i],
    ['no connection', new Anthropic.APIConnectionError({ message: 'raw-body' }), /internet connection/i],
    ['server trouble', apiError(529, 'overloaded_error', 'raw-body'), /try again/i],
    ['anything else', new Error('raw-body sk-ant-secret'), /try again/i],
  ])('explains %s in plain words', async (_name, thrown, advice) => {
    const error = await problem(failing(thrown));
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.message).toMatch(advice);
    expect(error.message).not.toMatch(/raw-body|sk-ant|x-api-key/);
  });

  it.each([[400, 'invalid_request_error'], [413, 'request_too_large']])(
    'says that the photo was not accepted, for error %i with a photo only', async (status, type) => {
      const model = failing(apiError(status, type, 'raw-body'));
      const images = [{ mediaType: 'image/png' as const, base64: 'QUJD' }];
      const error = await model.generate({ ...req, images }).catch((one: unknown) => one);
      expect(error).toBeInstanceOf(PhotoRefusedError);
      expect((error as Error).message).toBe('The AI provider did not accept the photo. It may be too large. '
        + 'Save a smaller JPG copy and give that one.');
      expect(await problem(model)).not.toBeInstanceOf(PhotoRefusedError);
      const poor = failing(apiError(400, 'invalid_request_error', 'Your credit balance is too low to access the API.'));
      expect(((await poor.generate({ ...req, images }).catch((one: unknown) => one)) as Error).message).toMatch(/add credit/i);
    });

  it('creates the client only on the first request, and reports a failure to create it', async () => {
    let created = 0;
    const model = new ClaudeModel({ model: 'm', effort: 'medium' }, () => {
      created += 1;
      throw new Anthropic.AnthropicError('no credentials');
    });
    expect(created).toBe(0);
    const error = await problem(model);
    expect(created).toBe(1);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.message).toMatch(/ant auth login/);
  });
});
