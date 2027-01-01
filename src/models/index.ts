import { ClaudeModel, type Effort } from './claude.js';
import { ProviderError, type ModelProvider } from './types.js';

const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

const PROVIDERS = new Map<string, (model: string, effort: Effort) => ModelProvider>([
  ['claude', (model, effort) => new ClaudeModel({ model, effort })],
]);

export function createProvider(
  config: { provider: string; model: string; effort: string },
): ModelProvider {
  const make = PROVIDERS.get(config.provider);
  if (!make) {
    throw new ProviderError(`Unknown AI provider "${config.provider}" in the settings. `
      + `Use one of: ${[...PROVIDERS.keys()].join(', ')}.`);
  }
  const effort = EFFORTS.find((known) => known === config.effort);
  if (!effort) {
    throw new ProviderError(`Unknown effort level "${config.effort}" in the settings. `
      + `Use one of: ${EFFORTS.join(', ')}.`);
  }
  return make(config.model, effort);
}
