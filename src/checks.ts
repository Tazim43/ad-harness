import { FIELDS, LANGUAGE_NAMES } from './answers.js';
import { getFact, publicFacts, type CoreKey, type Fact } from './facts.js';
import { formatMoney } from './money.js';
import { numberKeys, numbersIn, readable, visible, type FoundNumber } from './numbers.js';
import type { ClaimKind, Playbooks } from './playbooks.js';
import type { Ad, Issue, Language } from './steps/ads.js';
import type { Caption } from './steps/captions.js';
import type { Post } from './steps/posts.js';
import type { Stage } from './structure.js';

// Checks made by code. An issue goes to the writer, as `detail`, and into the plan, as `forOwner`.
// Both quote only the text being checked. Neither names a private fact, not even to say it was used.

export const UNKNOWN_FACT = 'The writer relied on something that is not among your answers for ads. '
  + 'Check that every claim here is true.';
export const NOT_BACKED = 'Nothing you told us for ads backs this up. Take it out unless it is true.';

interface Problem { detail: string; forOwner: string }

export interface CheckContext {
  facts: Fact[];
  playbooks: Playbooks;
  languages: Language[];
  /** The buttons that the campaign of the ad allows. */
  callToActions: string[];
  /** The current year. Hashtags such as #eid2027 may name it, or the next one. */
  year: number;
}

/** One language version of an ad or a caption, as the customer reads it. */
interface Version {
  language: Language;
  /** What each part is called in an issue, and its text. */
  parts: Record<string, string>;
  hashtags: string[];
}

const quoted = (words: string[]) => [...new Set(words)].map((word) => `"${word}"`).join(', ');

// A hashtag needs a letter, so "#1" and the start of "#50% off" are ordinary text.
const HASHTAG = /#(?=[\p{N}_]*\p{L})[\p{L}\p{M}\p{N}_]+/gu;
/** Opens up hashtags such as #FlashSale, so that their words can be found. */
const openHashtags = (text: string) =>
  text.replace(HASHTAG, (tag) => tag.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, ' '));

// Numbers

/** Every number that the owner gave for the ads. A label is the tool's wording, not an answer. */
export function allowedNumbers(facts: Fact[]): Set<string> {
  const currency = getFact(facts, 'currency')?.text;
  const texts = publicFacts(facts).flatMap(({ key, text, value }) => {
    const isMoney = (FIELDS as Partial<typeof FIELDS>)[key as CoreKey]?.kind === 'money';
    return isMoney && value !== undefined && currency ? [text, formatMoney(value, currency)] : [text];
  });
  return numberKeys(texts);
}

/** The numbers, as written, that no fact for ads gives. */
function unknownNumbers(texts: string[], { facts, year }: CheckContext): string[] {
  const allowed = allowedNumbers(facts);
  const years = [String(year), String(year + 1)];
  return texts.map(readable).flatMap((text) => {
    const tags = [...text.matchAll(HASHTAG)];
    const isTagYear = ({ key, start, end }: FoundNumber) => years.includes(key)
      && tags.some(({ index, 0: { length } }) => index < start && end <= index + length);
    return numbersIn(text).filter((number) => !allowed.has(number.key) && !isTagYear(number))
      .map(({ start, end }) => text.slice(start, end));
  });
}

// Claim words

const WORD = '[\\p{L}\\p{M}\\p{N}]';
const LETTER = '[\\p{L}\\p{M}]';
const STARTS = new RegExp(`^${WORD}`, 'u');
const ENDS = new RegExp(`${WORD}$`, 'u');

/**
 * Finds the phrases as whole words, however they are spaced. A digit ends a word, as in "50discount",
 * unless the phrase has a digit there itself: "5 star" is not in "15 star". In a hashtag, the words
 * may also be joined.
 */
function phraseFinder(phrases: string[], inHashtag = false): RegExp {
  const edge = (character: string) => (/\p{N}/u.test(character) ? WORD : LETTER);
  const patterns = phrases.map((phrase) => {
    const plain = visible(phrase).trim();
    const words = plain.split(/\s+/u);
    const body = words.map((word, i) => {
      const before = words[i - 1];
      const gap = before === undefined ? ''
        : ENDS.test(before) && STARTS.test(word) ? `[\\s\\p{Pd}_]${inHashtag ? '*' : '+'}` : '\\s*';
      return gap + word.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&');
    }).join('');
    return (STARTS.test(plain) ? `(?<!${edge(plain[0]!)})` : '') + body
      + (ENDS.test(plain) ? `(?!${edge(plain.at(-1)!)})` : '');
  });
  return new RegExp(patterns.join('|'), 'giu');
}

const KIND_NAMES: Record<Exclude<ClaimKind, 'salesPromise'>, string> = {
  discount: 'a discount or offer', review: 'reviews or popularity',
  scarcity: 'low stock or short time', guarantee: 'a guarantee',
};

function claimProblems(
  texts: string[], factsUsed: string[], { facts, playbooks }: CheckContext,
): Problem[] {
  const listed = publicFacts(facts).filter(({ key }) => factsUsed.includes(key));
  const problems: Problem[] = [];
  for (const [name, phrases] of Object.entries(playbooks.claimWords)) {
    const kind = name as ClaimKind;
    const finder = phraseFinder(phrases);
    const tagFinder = phraseFinder(phrases, true);
    const find = (text: string) => {
      const plain = visible(text);
      return [...openHashtags(plain).match(finder) ?? [],
        ...(plain.match(HASHTAG) ?? []).flatMap((tag) => openHashtags(tag).match(tagFinder) ?? [])];
    };
    const found = texts.flatMap(find);
    if (found.length === 0) continue;
    if (kind === 'salesPromise') {
      const detail = `The text promises sales or results: ${quoted(found)}. An ad must never do that. Take it out.`;
      problems.push({ detail, forOwner: detail });
    } else if (!listed.some(({ text }) => find(text).length > 0)) {
      const claim = `The text claims ${KIND_NAMES[kind]}: ${quoted(found)}.`;
      problems.push({
        detail: `${claim} No fact listed in "factsUsed" says so. Take it out, or list the fact that says it.`,
        forOwner: `${claim} ${NOT_BACKED}`,
      });
    }
  }
  return problems;
}

// Language

const LETTERS: Record<Language, RegExp> = {
  bangla: /\p{Script=Bengali}/u, english: /\p{Script=Latin}/u,
};
// Leaves out the invisible marks in emojis, and signs such as the one in the information emoji.
const LETTERS_OF_A_SCRIPT = /(?![\p{Script=Inherited}\p{Script=Common}])[\p{L}\p{M}]/gu;
const WORDS = /[\p{L}\p{M}\p{N}]+/gu;

/** Words that may stay in the other script: the product's name, and names in other facts. */
function nameWords(facts: Fact[]): Set<string> {
  const words = publicFacts(facts).flatMap(({ key, text }) =>
    (visible(text).match(WORDS) ?? []).filter((word) => key === 'product' || /^\p{Lu}/u.test(word)));
  return new Set(words.map((word) => word.toLowerCase()));
}

function languageProblems(versions: Version[], { languages, facts }: CheckContext): Problem[] {
  const names = nameWords(facts);
  const problems: Problem[] = languages
    .filter((language) => !versions.some((version) => version.language === language))
    .map((language) => {
      const detail = `The ${LANGUAGE_NAMES[language]} version is missing.`;
      return { detail, forOwner: `${detail} Write it yourself before you publish in ${LANGUAGE_NAMES[language]}.` };
    });
  for (const { language, parts } of versions) {
    const name = LANGUAGE_NAMES[language];
    if (!languages.includes(language)) {
      const detail = `There is a ${name} version, but the ads are not in ${name}.`;
      problems.push({ detail, forOwner: `Do not use the ${name} version. You did not ask for ads in ${name}.` });
      continue;
    }
    const counts = Object.entries(parts).map(([part, text]) => {
      const letters = (visible(text).replace(HASHTAG, '').replace(/(?:https?:\/\/|www\.)\S+/giu, '')
        .match(WORDS) ?? [])
        .filter((word) => !names.has(word.toLowerCase())).join('').match(LETTERS_OF_A_SCRIPT) ?? [];
      const right = letters.filter((letter) => LETTERS[language].test(letter)).length;
      return { part, right, wrong: letters.length - right };
    });
    const sum = (key: 'right' | 'wrong') => counts.reduce((total, count) => total + count[key], 0);
    // A short part with a name in it may hold more letters of the other script, but not only those.
    const foreign = counts.filter(({ right, wrong }) => right === 0 && wrong > 0);
    if (foreign.length > 0) {
      const detail = `In the ${name} version, this is not written in ${name}: ${foreign.map(({ part }) => part).join(', ')}.`;
      problems.push({ detail, forOwner: `${detail} Rewrite it in ${name}.` });
    } else if (sum('wrong') > 0 && sum('right') <= sum('wrong')) {
      const detail = `The ${name} version must be written mainly in ${name}.`;
      problems.push({ detail, forOwner: `${detail} Rewrite it before you use it.` });
    }
  }
  return problems;
}

// Length

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** Characters as a reader sees them, because Bangla vowel signs count extra in `.length`. */
const lengthOf = (text: string) => [...graphemes.segment(text)].length;

function lengthProblem(language: Language, part: string, text: string, limit: number): Problem[] {
  const length = lengthOf(text);
  if (length <= limit) return [];
  const detail = `The ${part} of the ${LANGUAGE_NAMES[language]} version has ${length} characters. It may have at most ${limit}.`;
  return [{ detail, forOwner: `${detail} Shorten it before you publish.` }];
}

// Whole items

/** The checks that ads and captions share. */
function commonProblems(
  versions: Version[], factsUsed: string[], context: CheckContext,
): (Problem & { rule: string })[] {
  const { facts } = context;
  const texts = versions.flatMap(({ parts, hashtags }) => [...Object.values(parts), ...hashtags]);
  const wrong = unknownNumbers(texts, context);
  const known = new Set(publicFacts(facts).map(({ key }) => key));
  const named = (rule: string, problems: Problem[]) => problems.map((problem) => ({ rule, ...problem }));
  return [
    ...named('language', languageProblems(versions, context)),
    ...named('unknown_fact', factsUsed.every((key) => known.has(key)) ? [] : [{
      detail: '"factsUsed" lists something that is not one of the facts for ads. List only keys of those facts, and take out any text that relied on it.',
      forOwner: UNKNOWN_FACT,
    }]),
    ...named('number', wrong.length === 0 ? [] : [{
      detail: `The facts for ads do not give this number: ${quoted(wrong)}. Take it out, or use the exact number from a fact.`,
      forOwner: `Your answers for ads do not give this number: ${quoted(wrong)}. Take it out if it is not right.`,
    }]),
    ...named('claim_words', claimProblems(texts, factsUsed, context)),
  ];
}

export function checkAd(ad: Ad, ctx: CheckContext): Issue[] {
  const { limits } = ctx.playbooks;
  const problems = ad.copy.flatMap(({ language, primaryText, headline }) => [
    ...lengthProblem(language, 'primary text', primaryText, limits.primaryText),
    ...lengthProblem(language, 'headline', headline, limits.headline),
  ]).map((problem) => ({ rule: 'length', ...problem }));
  if (!ctx.callToActions.includes(ad.callToAction)) {
    const wrong = `The button "${ad.callToAction}" does not fit this campaign.`;
    const choose = ctx.callToActions.length > 1 ? 'Choose one of these instead' : 'Choose this instead';
    problems.push({ rule: 'call_to_action',
      detail: `${wrong} Use: ${quoted(ctx.callToActions)}.`,
      forOwner: `${wrong} ${choose}: ${quoted(ctx.callToActions)}.` });
  }
  const versions = ad.copy.map(({ language, primaryText, headline }): Version =>
    ({ language, parts: { 'primary text': primaryText, headline }, hashtags: [] }));
  problems.push(...commonProblems(versions, ad.factsUsed, ctx));
  return problems.map((problem) => ({ adId: ad.id, part: 'ad', ...problem }));
}

export function checkCaption(c: Caption, ctx: CheckContext): Issue[] {
  const problems = c.versions.flatMap(
    ({ language, opening, body, callToAction, hashtags }) => lengthProblem(language, 'whole caption',
      // As it is posted, with an empty line between the parts.
      [opening, body, callToAction, hashtags.join(' ')].filter(Boolean).join('\n\n'),
      ctx.playbooks.limits.caption)).map((problem) => ({ rule: 'length', ...problem }));
  const versions = c.versions.map(({ language, opening, body, callToAction, hashtags }): Version =>
    ({ language, parts: { opening, body, 'call to action': callToAction }, hashtags }));
  problems.push(...commonProblems(versions, c.factsUsed, ctx));
  return problems.map((problem) => ({ adId: c.adId, part: 'caption', ...problem }));
}

const plainAngle = (angle: string) => visible(angle).toLowerCase().replace(/\s+/gu, ' ').trim();

/** Compares all ads with each other. A `count` issue has the name of the stage as its `adId`. */
export function checkSet(ads: Ad[], stages: Stage[]): Issue[] {
  const issues: Issue[] = [];
  const names = new Set([...stages, ...ads.map(({ stage }) => ({ name: stage }))].map(({ name }) => name));
  for (const name of names) {
    const wanted = stages.find((stage) => stage.name === name)?.newAds ?? 0;
    const written = ads.filter(({ stage }) => stage === name).length;
    if (written !== wanted) {
      const detail = `The campaign "${name}" has ${written} new ads, but it should have ${wanted}.`;
      issues.push({ adId: name, part: 'ad', rule: 'count', detail,
        forOwner: `The campaign "${name}" has ${written} new ${written === 1 ? 'ad' : 'ads'}, but the `
          + `plan is for ${wanted}. Check its ads before you start it: with fewer, you learn less; `
          + 'with more, each ad gets less money.' });
    }
  }
  const first = new Map<string, string>();
  for (const { id, angle } of ads) {
    const same = first.get(plainAngle(angle));
    if (same === undefined) first.set(plainAngle(angle), id);
    else {
      const repeated = `The angle "${angle}" is the same as in the ad ${same}.`;
      issues.push({ adId: id, part: 'ad', rule: 'same_angle',
        detail: `${repeated} Give this ad a different reason to care.`,
        forOwner: `${repeated} Two like this teach you little, so change one or leave it out.` });
    }
  }
  return issues;
}

const wordSet = (text: string) => new Set(visible(text).toLowerCase().match(WORDS) ?? []);
/** The claim check gave no answer. A rewrite cannot fix that. */
export const NOT_CHECKED = 'claims_not_checked';
/** The rule of a scene that is nearly the same as an earlier one. */
export const REPEATED_SCENE = 'repeated_scene';
/** The share of all words of two texts that must be in both. Only a small change stays above it. */
const NEARLY_ALL = 0.75;

/** True when two texts have almost the same words, however they are ordered or punctuated. */
function nearlySame(one: string, other: string): boolean {
  if (plainAngle(one) === plainAngle(other)) return true;
  const [a, b] = [wordSet(one), wordSet(other)];
  const shared = [...a].filter((word) => b.has(word)).length;
  const all = a.size + b.size - shared;
  return all > 0 && shared / all >= NEARLY_ALL;
}

/** True when this holds for the versions of two captions in the same language. */
const inSomeLanguage = (
  one: Caption, other: Caption, holds: (a: Caption['versions'][number], b: Caption['versions'][number]) => boolean,
) => one.versions.some((a) => other.versions.some((b) => a.language === b.language && holds(a, b)));

const TEXT_PARTS = ['opening', 'body'] as const;

/**
 * Compares each new post with every earlier one and with the captions of the ads. The later post is the
 * repeat. Short openings often look alike, so nearly the same opening counts only with such a body.
 */
export function checkPosts(posts: Post[], captions: Caption[]): Issue[] {
  return posts.flatMap(({ id, scene, caption }, index) => {
    const issues: Issue[] = [];
    const add = (part: Issue['part'], rule: string, repeated: string) => issues.push({ adId: id, part, rule,
      detail: `${repeated} Write something clearly different.`,
      forOwner: `${repeated} Change it or leave this post out, so that people do not see the same thing twice.` });
    const before = posts.slice(0, index);

    const sameScene = before.find((one) => nearlySame(one.scene, scene));
    if (sameScene) add('image', REPEATED_SCENE, `The scene is nearly the same as in ${sameScene.id}.`);

    const sameText = before.find((one) => inSomeLanguage(caption, one.caption, (a, b) =>
      TEXT_PARTS.every((part) => nearlySame(a[part], b[part]))));
    if (sameText) add('caption', 'repeated_text', `The opening and the body are nearly the same as in ${sameText.id}.`);
    else {
      for (const part of TEXT_PARTS) {
        const same = before.find((one) => inSomeLanguage(caption, one.caption, (a, b) =>
          plainAngle(a[part]) === plainAngle(b[part])));
        if (same) add('caption', `repeated_${part}`, `The ${part} is the same as in ${same.id}.`);
      }
    }

    for (const part of TEXT_PARTS) {
      const copied = captions.find((one) => inSomeLanguage(caption, one, (a, b) => nearlySame(a[part], b[part])));
      if (copied) add('caption', 'copied_caption', `The ${part} is nearly the same as in the caption of the ad ${copied.adId}.`);
    }
    return issues;
  });
}
