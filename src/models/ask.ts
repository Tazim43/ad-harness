import { BadOutputError, type ModelProvider, type ModelRequest } from './types.js';

const ATTEMPTS = 3;

/** Asks the model and checks the answer, trying again if it cannot be used. */
export async function askModel<T>(provider: ModelProvider, req: ModelRequest<T>): Promise<T> {
  let prompt = req.prompt;
  let problem = '';
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const result = req.schema.safeParse(await provider.generate({ ...req, prompt }));
      if (result.success) return result.data;
      problem = result.error.issues
        .map((issue) => `${issue.path.join('.') || '(whole answer)'}: ${issue.message}`)
        .join('\n');
    } catch (error) {
      if (!(error instanceof BadOutputError)) throw error;
      problem = error.message;
    }
    prompt = `${req.prompt}\n\nYour last answer could not be used:\n${problem}\nAnswer again and fix this.`;
  }
  throw new BadOutputError(
    `The AI did not give a usable answer for "${req.label}" after ${ATTEMPTS} tries. Please try again.`,
    { cause: problem },
  );
}
