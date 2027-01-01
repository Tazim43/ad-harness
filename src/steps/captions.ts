import { z } from 'zod';
import type { Deps } from '../deps.js';
import { asData, askModel } from '../models/ask.js';
import type { Playbooks } from '../playbooks.js';
import type { PlanState } from '../state.js';
import {
  languagesOf, nameLanguages, oneForEach, privacyFilter, problemsBlock, text, writerFacts,
  writerSystem, type Ad, type Issue, type Language,
} from './ads.js';

/** The text of a normal post that shows the picture of one ad. */
export interface Caption {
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

function captionFields(languages: Language[]) {
  return {
    versions: oneForEach(languages, z.object({
      language: z.enum(languages),
      opening: text,
      body: text,
      callToAction: text.describe('One clear step that fits how the shop takes orders'),
      hashtags: z.array(text).describe('Each starts with # and has no spaces'),
    })),
    factsUsed: z.array(text).describe('Keys of the facts that the text relies on'),
  };
}

const captionSystem = (languages: Language[], playbooks: Playbooks) => writerSystem(
  'You write captions for normal posts. Each post shows the picture of one ad, to people who stopped to look.',
  languages, ['captions', 'claims', 'meta-policy'], playbooks);

const captionRules = (languages: Language[], { limits }: Playbooks) => `Each caption:
- "versions" holds exactly one version for each language: ${nameLanguages(languages)}. Each has an opening line, a body, a call to action and hashtags, with at most ${limits.caption} characters in all. Good captions are far shorter.
- It does not repeat the ad text: no sentence, opening or headline from it, also not in other words. Tell something the ad had no room for.
- The call to action is a sentence in the post, not the button of the ad. It fits the place where people order.`;

/** What a caption writer needs to know about the ad. */
function aboutAd(state: PlanState, { customerType, angle, copy, scene }: Ad) {
  const { redact } = privacyFilter(state);
  return {
    customerType: redact(customerType),
    angle: redact(angle),
    scene: redact(scene),
    adText: copy.flatMap(({ primaryText, headline }) => [redact(primaryText), redact(headline)]),
  };
}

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
    prompt: `${writerFacts(state)}

The ads. ${SCENE_NOTE}
${asData('ads', ads.map((ad) => ({ adId: ad.id, ...aboutAd(state, ad) })))}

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
  const { redact } = privacyFilter(state);
  const languages = languagesOf(state.facts);
  const ad = state.ads?.find(({ id }) => id === caption.adId);
  const fixed = await askModel(deps.model, {
    label: 'rewrite-caption',
    system: captionSystem(languages, deps.playbooks),
    prompt: `${writerFacts(state)}${ad ? `

The ad that this caption belongs to. ${SCENE_NOTE}
${asData('ad', aboutAd(state, ad))}` : ''}

This caption was checked and has problems:
${asData('caption', {
    versions: caption.versions.map(({ language, opening, body, callToAction, hashtags }) => ({
      language, opening: redact(opening), body: redact(body), callToAction: redact(callToAction),
      hashtags: hashtags.map(redact),
    })),
    factsUsed: caption.factsUsed,
  })}

${problemsBlock(state, issues)}

${captionRules(languages, deps.playbooks)}`,
    schema: z.object(captionFields(languages)),
  });
  return { adId: caption.adId, ...fixed };
}
