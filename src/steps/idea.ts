import { z } from 'zod';
import { FIELDS } from '../answers.js';
import type { Deps } from '../deps.js';
import { CORE_KEYS, isPlanningKey } from '../facts.js';
import { asData, askModel, DATA_RULE } from '../models/ask.js';

const KEYS = CORE_KEYS.filter((key) => key !== 'photo' && !isPlanningKey(key));

const schema = z.object({
  facts: z.array(z.object({
    key: z.enum([...KEYS, 'extra']),
    text: z.string().describe('The answer alone, such as 1200, 15% or a choice code'),
    quote: z.string().describe('The exact words in the message that say this, copied unchanged'),
    canAppearInAds: z.boolean(),
  })),
});
export type IdeaFact = z.infer<typeof schema>['facts'][number];

const plain = (text: string) => text.normalize().replace(/\s+/gu, ' ').trim();

/** Finds facts in the user's first message. Each one comes with the words that say it. */
export async function readIdea(deps: Deps, idea: string): Promise<IdeaFact[]> {
  const fields = KEYS.map((key) => {
    const { label, hint, choices } = FIELDS[key];
    return `- ${key}: ${label}.${hint ? ` ${hint}` : ''}`
      + (choices ? ` Use one of these codes: ${Object.keys(choices).join(', ')}.` : '');
  });
  const { facts } = await askModel(deps.model, {
    label: 'idea',
    system: 'You read a shop owner\'s first message about a product they want to advertise, and pick '
      + `out the facts it states. ${DATA_RULE}`,
    prompt: `${asData('message', idea)}

Pick out only what the message clearly says. Leave out anything you would have to guess or calculate.

Keys:
${fields.join('\n')}
- extra: anything else that matters for the ads, such as who buys it, the material or a real offer.

Rules:
- "quote" must be copied letter for letter from the message, in its own language. Keep it short.
- For product, location and extra, the quote itself is stored. Quote only the words for that one thing, and never include a cost, profit or other private number.
- For currency, give the three-letter code, only if the message names a currency or uses its sign.
- deliveryCost is what the customer is charged when the customer pays for delivery, and otherwise what delivery costs the shop.
- For amounts, give digits only. Leave out an amount if you are not sure what it is for.
- A daily amount is not the budget. Leave it out.
- Leave out when the ads should start and how often the shop posts. The tool asks for both later.
- "canAppearInAds" is true only for something the owner would gladly tell customers. It is false for costs, profit, suppliers, past results and problems.`,
    schema,
  });
  const message = plain(idea);
  return facts.filter(({ quote }) => plain(quote) !== '' && message.includes(plain(quote)));
}
