import { join } from 'node:path';
import { z } from 'zod';
import { FIELDS } from '../answers.js';
import type { Deps } from '../deps.js';
import { costAndMargin, getFact, publicFacts, type Fact } from '../facts.js';
import { FIXED_IMAGE_TEXT } from '../image-prompt.js';
import { asData, askModel, DATA_RULE } from '../models/ask.js';
import type { ImageInput } from '../models/types.js';
import { formatMoney, toAsciiDigits } from '../money.js';
import { loadPhoto } from '../photo.js';
import type { PlaybookName, Playbooks } from '../playbooks.js';
import type { PlanState } from '../state.js';
import type { Stage, StageName } from '../structure.js';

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
  adId: string;
  part: 'ad' | 'caption' | 'image';
  rule: string;
  /** Says what to fix, in words the writer and the owner both understand. */
  detail: string;
}

export function languagesOf(facts: Fact[]): Language[] {
  const wanted = getFact(facts, 'adLanguage')?.text;
  if (wanted === 'both') return ['bangla', 'english'];
  if (wanted === 'bangla' || wanted === 'english') return [wanted];
  throw new Error('An answer is missing or unknown: adLanguage.');
}

// What the writers may see

const NUMBER = /\p{Nd}+(?:,\p{Nd}+)*(?:\.\p{Nd}+)?/gu;
// An image shape such as 4:5 is no amount. Matching it whole keeps its parts from being read.
const SHAPE_OR_NUMBER =
  new RegExp(`(?<!\\p{Nd})\\p{Nd}{1,2}:\\p{Nd}{1,2}(?!\\p{Nd})|${NUMBER.source}`, 'gu');
const REMOVED = '[number removed]';

const wholeNumber = (found: string) => Number(toAsciiDigits(found).replaceAll(',', ''));
const numbersIn = (text: string) => (text.match(NUMBER) ?? []).map(wholeNumber);

/** "450,550" can be one number or two, so both readings count. */
const readings = (found: string) => [wholeNumber(found), ...found.split(',').map(wholeNumber)];

/** Figures of the plan that are private although no fact holds them. */
function workedOut({ facts, strategy }: PlanState): string[] {
  const currency = getFact(facts, 'currency')?.text;
  if (!currency) return [];
  const numbers = strategy?.numbers;
  return [
    ...costAndMargin(facts),
    ...(numbers ? [
      numbers.breakEven, numbers.expected.low, numbers.expected.high,
      ...numbers.stages.flatMap((stage) => [stage.budget, stage.dailyBudget]),
      ...numbers.rules.flatMap((rule) =>
        [rule.stopSpend, rule.stopCostPerOrder, rule.raiseCostPerOrder]),
    ] : []),
  ].map((minor) => formatMoney(minor, currency));
}

/** Keeps private numbers out of text that was written by a step which could see them. */
export function privacyFilter(state: PlanState) {
  const allowed = publicFacts(state.facts);
  const shown = new Set(allowed.flatMap(({ text }) => numbersIn(text)));
  const hidden = new Set([
    ...state.facts.filter((fact) => !allowed.includes(fact) && fact.source !== 'photo')
      .flatMap(({ text }) => numbersIn(text)),
    ...workedOut(state).flatMap(numbersIn),
    // The review reads the first message, which can hold numbers that never became a fact.
    ...numbersIn(state.idea).filter((number) => !shown.has(number)),
  ]);
  const isHidden = (found: string) => readings(found).some((number) => hidden.has(number));
  return {
    /** False if the text holds a private number, even one that is also a public number. */
    isSafe: (text: string) => !(text.match(NUMBER) ?? []).some(isHidden),
    /** Takes out private numbers. A number that a public fact also holds stays. */
    redact: (text: string) => text.replace(SHAPE_OR_NUMBER, (found) =>
      (!shown.has(wholeNumber(found)) && isHidden(found) ? REMOVED : found)),
  };
}

/** The public facts with their keys, and what the review found out about buyers. */
export function writerFacts(state: PlanState): string {
  const { isSafe } = privacyFilter(state);
  const { buyers = [], objections = [] } = state.review ?? {};
  const facts = publicFacts(state.facts).map(({ key, label, text }) => ({
    key,
    // The label of an extra fact is a question that the model wrote.
    ...(isSafe(label) && { about: label }),
    answer: (FIELDS as Record<string, { choices?: Record<string, string> } | undefined>)[key]
      ?.choices?.[text] ?? text,
  }));
  return `The owner's facts. In the answers, "I" is the shop:
${asData('facts', facts)}

Likely buyers and their worries. These are ideas about people, not facts about the product:
${asData('buyers', buyers.filter(({ who, why }) => isSafe(who) && isSafe(why)))}
${asData('worries', objections.map(({ objection }) => objection).filter(isSafe))}`;
}

const NAMES: Record<Language, string> = { bangla: 'Bangla', english: 'English' };
export const nameLanguages = (languages: Language[]) =>
  languages.map((language) => NAMES[language]).join(' and ');

/** The instructions that the ad writer and the caption writer share. */
export function writerSystem(
  role: string, languages: Language[], names: PlaybookName[], playbooks: Playbooks,
): string {
  const bangla = languages.includes('bangla') ? `
- Bangla must read like a post by a friendly local shop, not like a translation. Use short spoken sentences and the English words that people really use.` : '';
  const both = languages.length > 1 ? `
- Write each language on its own, from the same idea and facts. Never translate one version into the other.` : '';
  return `You write for a small shop on Facebook and Instagram. ${role}

${DATA_RULE}

Honesty:
- Say about the product, price, delivery and offer only what the data named "facts" says. The photo, the scene, the buyers, their worries and your own knowledge are not proof. Leave out any point that no fact supports.
- Never invent or work out a number. You may write an amount the way local customers do, such as without ".00", but the amount stays the same.
- Never invent a discount, review, shortage, deadline, guarantee or feature. Never promise a result.
- "factsUsed" lists the key of every fact that the text relies on, and no other key.
- "${REMOVED}" marks a number that customers must not see. Never guess it, and never copy the mark.

Wording:
- Write for one real person in one real situation, in the words that person would use with a friend or a shopkeeper.
- Be concrete. Avoid stock advertising phrases such as "elevate your style", "look no further", "must-have" or "perfect for every occasion", and their Bangla versions.${bangla}${both}

${names.map((name) => `# Playbook: ${name}\n${playbooks.text[name]}`).join('\n\n')}`;
}

// The answer

export const text = z.string().trim().min(1);

/** A list with exactly one entry for each language. */
export function oneForEach<T extends { language: Language }>(
  languages: Language[], entry: z.ZodType<T>,
) {
  return z.array(entry)
    .refine((list) => list.length === languages.length
      && languages.every((language) => list.some((item) => item.language === language)),
    `There must be exactly one entry for each of these languages: ${languages.join(', ')}.`)
    .transform((list) => languages.map((language) =>
      list.find((item) => item.language === language)!));
}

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

// The requests

const ROLE = 'You write ads that each speak to a different kind of customer, and a scene for the '
  + 'picture of each ad.';

const adSystem = (languages: Language[], playbooks: Playbooks) => `${writerSystem(ROLE, languages,
  ['angles', 'captions', 'image-prompts', 'claims', 'meta-policy'], playbooks)}`;

function choiceFor(state: PlanState, stage: StageName) {
  const campaign = state.strategy?.campaigns.find((one) => one.stage === stage);
  if (!campaign) throw new Error(`The strategy has no campaign called ${stage}.`);
  return campaign;
}

async function photoOf(deps: Deps, state: PlanState): Promise<ImageInput> {
  const name = getFact(state.facts, 'photo')?.text;
  if (!name) throw new Error('An answer is missing: photo.');
  return (await loadPhoto(join(deps.store.dir(state.id), name))).image;
}

function photoDetails(state: PlanState): string {
  const { isSafe } = privacyFilter(state);
  const details = state.facts.filter(({ source }) => source === 'photo')
    .map((fact) => fact.text).filter(isSafe);
  return details.length === 0 ? '' : `

Details seen in the photo, which the owner has not confirmed. They may guide the scene only. They are not for the ad text:
${asData('photo details, not for ad text', details)}`;
}

/** What every ad must keep to, whether it is new or rewritten. */
function adRules(languages: Language[], callToActions: string[], { limits }: Playbooks): string {
  return `Each ad:
- "copy" holds exactly one version for each language: ${nameLanguages(languages)}. In each, the primary text has at most ${limits.primaryText} characters and the headline at most ${limits.headline}, counting spaces.
- "callToAction" is the button: ${callToActions.map((button) => `"${button}"`).join(' or ')}. The text must lead to that step.
- "customerType" and "angle" are notes for the owner. Write them in the language of the data named "buyers", or in English if it is empty.
- "scene" is in English, for an image generator. It covers the setting, the light, the layout, where the empty space for text is, and the image shape. It fits this customer and this angle, and the camera angle of the attached photo.
- The tool puts this in front of every scene, so do not repeat or contradict it: "${FIXED_IMAGE_TEXT}"
- The scene never adds a feature, part, accessory or packaging to the product, and never asks for fake reviews, star ratings or before-and-after pictures.`;
}

const STRANGERS = 'These ads are for people who do not know the shop yet. The results will show '
  + 'which customer and which reason work best, so make the ads clearly different from each other.';

function stageNote({ name, winnerSlots }: Stage): string {
  switch (name) {
    case 'single':
    case 'test':
      return STRANGERS;
    case 'scale':
      return `These ads will run beside the ${winnerSlots} best ads from the test. Nobody knows yet which ads those are, so you cannot keep a winning angle, whatever the playbook says about later campaigns. Write fresh variations: a new customer type or a new reason that the test did not try.`;
    case 'warm':
      return 'These ads are for people who already showed interest, for example by sending a message or looking at the product, but have not ordered. Do not introduce the product from the start. Settle the last worry or make the next step easy. Do not say that you know what they did, and do not add pressure or an offer that the facts do not state.';
  }
}

/** Ads of the stages that come before this one. */
function earlierAds({ ads = [], strategy }: PlanState, stage: StageName): Ad[] {
  const order = strategy!.numbers.stages.map(({ name }) => name);
  return ads.filter((ad) => order.indexOf(ad.stage) < order.indexOf(stage));
}

function usedAngles(state: PlanState, ads: Ad[]): string {
  const { redact } = privacyFilter(state);
  return asData('angles already used', ads.map(({ stage, customerType, angle }) =>
    ({ campaign: stage, customerType: redact(customerType), angle: redact(angle) })));
}

/** Writes the new ads of one stage. */
export async function writeAds(deps: Deps, state: PlanState, stage: Stage): Promise<Ad[]> {
  const { playbooks } = deps;
  const { audience, choice } = choiceFor(state, stage.name);
  const languages = languagesOf(state.facts);
  const earlier = earlierAds(state, stage.name);
  const { ads } = await askModel(deps.model, {
    label: 'ads',
    system: adSystem(languages, playbooks),
    prompt: `${writerFacts(state)}${privacyFilter(state).isSafe(audience.description) ? `

Who this campaign is for:
${asData('audience', audience.description)}` : ''}${photoDetails(state)}

The campaign "${stage.name}":
${stageNote(stage)}${earlier.length === 0 ? '' : `

Earlier campaigns already use these angles. Do not use them again, even in other words:
${usedAngles(state, earlier)}`}

Write exactly ${stage.newAds} ads. Each one is for a different customer type and has a different angle, with at least one fact behind it. Give each one its own opening and a clearly different scene.

${adRules(languages, choice.callToActions, playbooks)}`,
    schema: z.object({
      ads: z.array(adSchema(languages, choice.callToActions)).refine(
        (list) => list.length === stage.newAds, `There must be exactly ${stage.newAds} ads.`),
    }),
    images: [await photoOf(deps, state)],
  });
  return ads.map((ad, index) => ({ id: `${stage.name}-${index + 1}`, stage: stage.name, ...ad }));
}

/** The problems to fix, without any private number that a check may have named. */
export function problemsBlock(state: PlanState, issues: Issue[]): string {
  const { redact } = privacyFilter(state);
  return `Fix every problem in this list. Where a problem names a wrong word, number or claim, take it out or replace it with something the facts say:
${asData('problems', issues.map(({ part, rule, detail }) => ({ part, rule, detail: redact(detail) })))}

Change only what the problems call for. Copy everything else exactly as it was, word for word.`;
}

/** Fixes one ad. Its id and stage stay the same. */
export async function rewriteAd(
  deps: Deps, state: PlanState, ad: Ad, issues: Issue[],
): Promise<Ad> {
  const { playbooks } = deps;
  const { redact } = privacyFilter(state);
  const { callToActions } = choiceFor(state, ad.stage).choice;
  const languages = languagesOf(state.facts);
  const others = (state.ads ?? []).filter(({ id }) => id !== ad.id);
  const fixed = await askModel(deps.model, {
    label: 'rewrite-ad',
    system: adSystem(languages, playbooks),
    prompt: `${writerFacts(state)}${photoDetails(state)}

This ad was checked and has problems:
${asData('ad', {
    customerType: redact(ad.customerType),
    angle: redact(ad.angle),
    copy: ad.copy.map(({ language, primaryText, headline }) =>
      ({ language, primaryText: redact(primaryText), headline: redact(headline) })),
    callToAction: ad.callToAction,
    scene: redact(ad.scene),
    factsUsed: ad.factsUsed,
  })}

${problemsBlock(state, issues)}${others.length === 0 ? '' : `

If you have to change the angle, do not use one of the other ads:
${usedAngles(state, others)}`}

${adRules(languages, callToActions, playbooks)}`,
    schema: adSchema(languages, callToActions),
    images: [await photoOf(deps, state)],
  });
  return { id: ad.id, stage: ad.stage, ...fixed };
}
