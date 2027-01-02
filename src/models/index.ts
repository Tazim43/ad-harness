import { ClaudeModel, type Effort } from './claude.js';
import { ProviderError, type ModelProvider } from './types.js';

const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

const PROVIDERS = new Map<string, (model: string, effort: Effort) => ModelProvider>([
  ['claude', (model, effort) => new ClaudeModel({ model, effort })],
]);

export function createProvider(
  config: { provider: string; model: string; effort: string },
): ModelProvider {
  // The messages do not repeat what is in the file, in case somebody put a key there.
  const make = PROVIDERS.get(config.provider);
  if (!make) {
    throw new ProviderError('The AI provider in ad-expert.config.json is not known. '
      + `Use one of: ${[...PROVIDERS.keys()].join(', ')}.`);
  }
  const effort = EFFORTS.find((known) => known === config.effort);
  if (!effort) {
    throw new ProviderError('The effort in ad-expert.config.json is not known. '
      + `Use one of: ${EFFORTS.join(', ')}.`);
  }
  return make(config.model, effort);
}
