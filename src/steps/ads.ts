import { join } from 'node:path';
import { z } from 'zod';
import type { Deps } from '../deps.js';
import { getFact, type Fact } from '../facts.js';
import { FIXED_IMAGE_TEXT } from '../image-prompt.js';
import { asData, askModel } from '../models/ask.js';
import type { ImageInput } from '../models/types.js';
import { loadPhoto } from '../photo.js';
import type { Playbooks } from '../playbooks.js';
import type { PlanState } from '../state.js';
import type { Stage, StageName } from '../structure.js';
import {
  buyersBlock, nameLanguages, oneForEach, ownerLanguage, photoDetailsBlock, problemsBlock,
  publicFactsBlock, STAGE_PURPOSE, text, writerSystem,
} from './prompt-parts.js';

export type Language = 'bangla' | 'english';

export interface Ad {
  /** The stage and a number, such as `test-1`. Given by code. */
  id: string;
  stage: StageName;
  customerType: string;
  angle: string;
  copy: { language: Language; primaryText: string; headline: string }[];
  callToAction: string;
  /** Only what goes around the product. buildImagePrompt makes the full image prompt. */
  scene: string;
  /** Keys of the facts behind the text. */
  factsUsed: string[];
}

export interface Issue {
  /** The ad, or the stage if the number of its ads is wrong. */
  adId: string;
  part: 'ad' | 'caption' | 'image';
  rule: string;
  /**
   * Says what to fix. It goes to the writer, so it quotes only text the writer itself wrote and
   * never names a private fact.
   */
  detail: string;
  /** The same in plain words for the owner, where `detail` is worded for the writer. */
  forOwner?: string;
}

export function languagesOf(facts: Fact[]): Language[] {
  const wanted = getFact(facts, 'adLanguage')?.text;
  if (wanted === 'both') return ['bangla', 'english'];
  if (wanted === 'bangla' || wanted === 'english') return [wanted];
  throw new Error('An answer is missing or unknown: adLanguage.');
}

// The requests

function adSchema(languages: Language[], callToActions: string[]) {
  return z.object({
    customerType: text.describe('The kind of customer and their situation, in a few words'),
    angle: text.describe('The one reason this customer would care, in a few words'),
    copy: oneForEach(languages, z.object({
      language: z.enum(languages), primaryText: text, headline: text,
    })),
    callToAction: z.enum(callToActions),
    scene: text.describe('In English: setting, light, layout, empty space for text, image shape'),
    factsUsed: z.array(text).describe('Keys of the facts that the text relies on'),
  });
}

const ROLE = 'You write ads that each speak to a different kind of customer, and a scene for the '
  + 'picture of each ad.';

const adSystem = (languages: Language[], playbooks: Playbooks) => `${writerSystem(ROLE, languages,
  ['angles', 'captions', 'image-prompts', 'claims', 'meta-policy'], playbooks)}`;

function choiceFor(state: PlanState, stage: StageName) {
  const campaign = state.strategy?.campaigns.find((one) => one.stage === stage);
  if (!campaign) throw new Error(`The strategy has no campaign called ${stage}.`);
  return campaign;
}

export async function photoOf(deps: Deps, state: PlanState): Promise<ImageInput> {
  const name = getFact(state.facts, 'photo')?.text;
  if (!name) throw new Error('An answer is missing: photo.');
  return (await loadPhoto(join(deps.store.dir(state.id), name))).image;
}

export const photoDetails = ({ facts }: PlanState) => photoDetailsBlock(facts,
  'They may guide the scene only. They are not for the ad text:');

/** What every ad must keep to, whether it is new or rewritten. */
function adRules(
  state: PlanState, languages: Language[], callToActions: string[], { limits }: Playbooks,
): string {
  return `Each ad:
- "copy" holds exactly one version for each language: ${nameLanguages(languages)}. In each, the primary text has at most ${limits.primaryText} characters and the headline at most ${limits.headline}, counting spaces.
- "callToAction" is the button: ${callToActions.map((button) => `"${button}"`).join(' or ')}. The text must lead to that step.
- "customerType" and "angle" are notes for the owner. Write them in ${ownerLanguage(state)}.
- "scene" is in English, for an image generator. It covers the setting, the light, the layout, where the empty space for text is, and the image shape. It fits this customer and this angle, and the camera angle of the attached photo.
- The tool puts this in front of every scene, so do not repeat or contradict it: "${FIXED_IMAGE_TEXT}"
- The scene asks for no added writing. Never ask for a picture without any writing, because the product's own label and text must stay.
- The scene never adds a feature, part, accessory or packaging to the product, and never asks for fake reviews, star ratings or before-and-after pictures.`;
}

const DIFFERENT = 'The results can only show that if the ads are clearly different from each other.';

/** What to keep in mind when writing for each stage, beside its purpose. */
const STAGE_ADVICE: Record<StageName, string> = {
  single: DIFFERENT,
  test: DIFFERENT,
  scale: 'Nobody knows yet which ads from the test are the best, so you cannot keep a winning angle, whatever the playbook says about later campaigns. Write fresh variations: a new customer type or a new reason that the test did not try.',
  warm: 'Do not introduce the product from the start. Settle the last worry or make the next step easy. Do not say that you know what they did, and do not add pressure or an offer that the facts do not state.',
};

/** Ads of the stages that come before this one. */
function earlierAds({ ads = [], strategy }: PlanState, stage: StageName): Ad[] {
  const order = strategy!.numbers.stages.map(({ name }) => name);
  return ads.filter((ad) => order.indexOf(ad.stage) < order.indexOf(stage));
}

const usedAngles = (ads: Ad[]) => asData('angles already used',
  ads.map(({ stage, customerType, angle }) => ({ campaign: stage, customerType, angle })));

/** Writes the new ads of one stage. */
export async function writeAds(deps: Deps, state: PlanState, stage: Stage): Promise<Ad[]> {
  const { playbooks } = deps;
  const { audience: { description, ageMin, ageMax }, choice } = choiceFor(state, stage.name);
  const languages = languagesOf(state.facts);
  const earlier = earlierAds(state, stage.name);
  const { ads } = await askModel(deps.model, {
    label: 'ads',
    system: adSystem(languages, playbooks),
    prompt: `${publicFactsBlock(state.facts)}

${buyersBlock(state)}

Who this campaign is for:
${asData('audience', { description, ageMin, ageMax })}${photoDetails(state)}

The campaign "${stage.name}":
${STAGE_PURPOSE[stage.name]}
${STAGE_ADVICE[stage.name]}${earlier.length === 0 ? '' : `

Earlier campaigns already use these angles. Do not use them again, even in other words:
${usedAngles(earlier)}`}

Write exactly ${stage.newAds} ads. Each one is for a different customer type and has a different angle, with at least one fact behind it. One fact may support more than one ad, when it matters to each customer for a different reason. If the facts are few, an honest angle close to another one is better than an angle that no fact supports. Give each ad its own opening and a clearly different scene.

${adRules(state, languages, choice.callToActions, playbooks)}`,
    schema: z.object({
      ads: z.array(adSchema(languages, choice.callToActions)).refine(
        (list) => list.length === stage.newAds, `There must be exactly ${stage.newAds} ads.`),
    }),
    images: [await photoOf(deps, state)],
  });
  return ads.map((ad, index) => ({ id: `${stage.name}-${index + 1}`, stage: stage.name, ...ad }));
}

/** Fixes one ad. Its id and stage stay the same. */
export async function rewriteAd(
  deps: Deps, state: PlanState, ad: Ad, issues: Issue[],
): Promise<Ad> {
  const { playbooks } = deps;
  const { callToActions } = choiceFor(state, ad.stage).choice;
  const languages = languagesOf(state.facts);
  const others = (state.ads ?? []).filter(({ id }) => id !== ad.id);
  const { id, stage, ...draft } = ad;
  const fixed = await askModel(deps.model, {
    label: 'rewrite-ad',
    system: adSystem(languages, playbooks),
    prompt: `${publicFactsBlock(state.facts)}

${buyersBlock(state)}${photoDetails(state)}

This ad was checked and has problems:
${asData('ad', draft)}

${problemsBlock(issues)}${others.length === 0 ? '' : `

If you have to change the angle, do not use one of the other ads:
${usedAngles(others)}`}

${adRules(state, languages, callToActions, playbooks)}`,
    schema: adSchema(languages, callToActions),
    images: [await photoOf(deps, state)],
  });
  return { id, stage, ...fixed };
}
