import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createProvider } from './models/index.js';
import { ProviderError, type ModelProvider } from './models/types.js';
import { loadPlaybooks, type Playbooks } from './playbooks.js';
import type { Ui } from './ui.js';

/** The installed package. This file is directly inside src/ or dist/. */
const PACKAGE = fileURLToPath(new URL('../', import.meta.url));

/** The owner's own copy in the current folder, or the one that came with the package. */
function find(name: string): string {
  const own = join(process.cwd(), name);
  return existsSync(own) ? own : join(PACKAGE, name);
}

export const findPlaybooks = (): Promise<Playbooks> => loadPlaybooks(find('playbooks'));

const SETTINGS = 'ad-expert.config.json';
const word = z.string().trim().min(1);
const settingsSchema = z.strictObject({ provider: word, model: word, effort: word });

export async function findModel(): Promise<ModelProvider> {
  const file = find(SETTINGS);
  let settings: z.infer<typeof settingsSchema>;
  try {
    settings = settingsSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (error) {
    // Never quotes the file, in case somebody put a key into it.
    throw new ProviderError(`The settings in ${file} cannot be used. The file must be JSON with `
      + 'exactly these three texts: provider, model and effort.', { cause: error });
  }
  return createProvider(settings);
}

const NOTICE = 'Before we start: your answers and your product photo are sent to the AI provider '
  + 'that writes the plan. The provider may keep them for 30 days. It also searches the web for things '
  + 'such as competitor offers, without seeing your costs, budget or past results for that. This tool '
  + 'publishes nothing and spends no ad money.';

/** Says once on each computer where the owner's details go. */
export async function showNoticeOnce(ui: Ui): Promise<void> {
  const given = process.env.XDG_CONFIG_HOME ?? '';
  // A relative path there must be ignored, by the rules for that variable.
  const folder = join(isAbsolute(given) ? given : join(homedir(), '.config'), 'ad-expert');
  const marker = join(folder, 'provider-notice-shown');
  if (existsSync(marker)) return;
  ui.say(NOTICE);
  try {
    await mkdir(folder, { recursive: true });
    await writeFile(marker, '');
  } catch {
    // Then it is shown again next time, which does no harm.
  }
}
