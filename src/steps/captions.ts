import { z } from 'zod';
import type { Deps } from '../deps.js';
import { asData, askModel } from '../models/ask.js';
import type { Playbooks } from '../playbooks.js';
import type { PlanState } from '../state.js';
import { languagesOf, type Ad, type Issue, type Language } from './ads.js';
import {
  buyersBlock, nameLanguages, oneForEach, problemsBlock, publicFactsBlock, text, writerSystem,
} from './prompt-parts.js';

/** The text of a normal post that shows the picture of one ad, or of a new post. */
export interface Caption {
  /** The ad or the new post. */
  adId: string;
  versions: {
    language: Language;
    opening: string;
    body: string;
    callToAction: string;
    hashtags: string[];
  }[];
  factsUsed: string[];
}

/** `step` says what the call to action should be. */
export function captionFields(
  languages: Language[], step = 'One clear step that fits how the shop takes orders',
) {
  return {
    versions: oneForEach(languages, z.object({
      language: z.enum(languages),
      opening: text,
      body: text,
      callToAction: text.describe(step),
      hashtags: z.array(text).describe('Each starts with # and has no spaces'),
    })),
    factsUsed: z.array(text).describe('Keys of the facts that the text relies on'),
  };
}

const captionSystem = (languages: Language[], playbooks: Playbooks) => writerSystem(
  'You write captions for normal posts. Each post shows the picture of one ad, to people who stopped to look.',
  languages, ['captions', 'claims', 'meta-policy'], playbooks);

export const versionsRule = (languages: Language[], { limits }: Playbooks) => `"versions" holds exactly one version for each language: ${nameLanguages(languages)}. Each has an opening line, a body, a call to action and hashtags, with at most ${limits.caption} characters in all. Good captions are far shorter.`;

const captionRules = (languages: Language[], playbooks: Playbooks) => `Each caption:
- ${versionsRule(languages, playbooks)}
- It does not repeat the ad text: no sentence, opening or headline from it, also not in other words. Tell something the ad had no room for.
- The call to action is a sentence in the post, not the button of the ad. It fits the place where people order.`;

/** What a caption writer needs to know about the ad. */
const aboutAd = ({ customerType, angle, copy, scene }: Ad) => ({
  customerType, angle, scene,
  adText: copy.flatMap(({ primaryText, headline }) => [primaryText, headline]),
});

const SCENE_NOTE = '"scene" says what the picture will show. It is not proof of anything about the '
  + 'product. "adText" is there only so that you do not repeat it.';

/** Writes one caption for each ad, in a request of its own so that it does not copy the ad. */
export async function writeCaptions(deps: Deps, state: PlanState, ads: Ad[]): Promise<Caption[]> {
  if (ads.length === 0) return [];
  const languages = languagesOf(state.facts);
  const ids = ads.map(({ id }) => id);
  const { captions } = await askModel(deps.model, {
    label: 'captions',
    system: captionSystem(languages, deps.playbooks),
    prompt: `${publicFactsBlock(state.facts)}

${buyersBlock(state)}

The ads. ${SCENE_NOTE}
${asData('ads', ads.map((ad) => ({ adId: ad.id, ...aboutAd(ad) })))}

Write exactly one caption for each of these ads, with its "adId": ${ids.join(', ')}. Keep the customer and the angle of the ad, and give each caption its own opening.

${captionRules(languages, deps.playbooks)}`,
    schema: z.object({
      captions: z.array(z.object({ adId: z.enum(ids), ...captionFields(languages) })).refine(
        (list) => list.length === ids.length && ids.every((id) => list.some(({ adId }) => adId === id)),
        `There must be exactly one caption for each of these ads: ${ids.join(', ')}.`),
    }),
  });
  return ids.map((id) => captions.find(({ adId }) => adId === id)!);
}

/** Fixes one caption. It stays with the same ad. */
export async function rewriteCaption(
  deps: Deps, state: PlanState, caption: Caption, issues: Issue[],
): Promise<Caption> {
  const languages = languagesOf(state.facts);
  const ad = state.ads?.find(({ id }) => id === caption.adId);
  const { adId, ...draft } = caption;
  const fixed = await askModel(deps.model, {
    label: 'rewrite-caption',
    system: captionSystem(languages, deps.playbooks),
    prompt: `${publicFactsBlock(state.facts)}

${buyersBlock(state)}${ad ? `

The ad that this caption belongs to. ${SCENE_NOTE}
${asData('ad', aboutAd(ad))}` : ''}

This caption was checked and has problems:
${asData('caption', draft)}

${problemsBlock(issues)}

${captionRules(languages, deps.playbooks)}`,
    schema: z.object(captionFields(languages)),
  });
  return { adId, ...fixed };
}
