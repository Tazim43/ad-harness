import { FIELDS } from './answers.js';
import { getFact, publicFacts, type CoreKey, type Fact } from './facts.js';
import { formatMoney, toAsciiDigits } from './money.js';
import type { ClaimKind, Playbooks } from './playbooks.js';
import type { Ad, Issue, Language } from './steps/ads.js';
import type { Caption } from './steps/captions.js';
import type { Stage } from './structure.js';

// Checks made by code. An issue goes to the writer and into the plan, so its detail quotes only the
// text being checked. It never names a private fact, not even to say that it was used.

export interface CheckContext {
  facts: Fact[];
  playbooks: Playbooks;
  languages: Language[];
  /** The buttons that the campaign of the ad allows. */
  callToActions: string[];
}

/** One language version of an ad or a caption, as the customer reads it. */
interface Version {
  language: Language;
  /** What each part is called in an issue, and its text. */
  parts: Record<string, string>;
  hashtags: string[];
}

const quoted = (words: string[]) => [...new Set(words)].map((word) => `"${word}"`).join(', ');

/** Without the invisible characters that can hide inside a word or a number. */
const visible = (text: string) => text.normalize().replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/gu, '');

// A hashtag needs a letter, so "#1" and the start of "#50% off" are ordinary text.
const HASHTAG = /#(?=[\p{N}_]*\p{L})[\p{L}\p{M}\p{N}_]+/gu;

// Numbers

// Every Bangla word here must be in the same Unicode form as the text it is compared with.
const COUNT_WORDS = ([
  ['hundreds?|শত|শো|শ', 2], ['k|thousands?|হাজার', 3], ['lakhs?|lacs?|লাখ|লক্ষ', 5],
  ['millions?|মিলিয়ন', 6], ['crores?|কোটি', 7],
] as [words: string, zeros: number][]).map(([words, zeros]) => [words.normalize(), zeros] as const);
const PERCENT_WORDS = '%|٪|per\\s?cent|pct|শতাংশ|পার্সেন্ট|পারসেন্ট';
const NUMBER = new RegExp('(?<number>\\p{Nd}+(?:,\\p{Nd}+)*(?:\\.\\p{Nd}+)?)(?:[^\\S\\n]*(?:'
  + `(?<percent>${PERCENT_WORDS})|(?<count>${COUNT_WORDS.map(([words]) => words).join('|')})`
  + '(?:ের|ে|টা|টি|ো)?(?![\\p{L}\\p{M}\\p{N}])))?', 'giu');
// Groups of three, or groups of two that end in three (1,20,000). Other commas make a list.
const GROUPED = /^(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})*,\d{3})(?:\.\d+)?$/;
// With spaces around it, a dash may join two different things: "1000 taka - 10% off".
const RANGE = /^(?:[\p{Pd}~]|\s+(?:to|থেকে)\s+)$/iu;

interface FoundNumber {
  written: string;
  /** The same for every way to write the same number. A percentage ends in %. */
  key: string;
}

/** Plain digits, with the decimal point moved to the right. */
function plainNumber(written: string, zeros: number): string {
  const [whole = '', fraction = ''] = written.replaceAll(',', '').split('.');
  const moved = fraction.padEnd(zeros, '0');
  const left = (whole + moved.slice(0, zeros)).replace(/^0+(?=\d)/, '');
  const right = moved.slice(zeros).replace(/0+$/, '');
  return right ? `${left}.${right}` : left;
}

function numbersIn(text: string): FoundNumber[] {
  // Full-width signs and digits in emoji boxes become ordinary ones.
  const plain = visible(text).normalize('NFKC').replace(/[\uFE0F\u20E3]/gu, '');
  const found = [...plain.matchAll(NUMBER)].map((match) => {
    const { number, percent, count } = match.groups!;
    const zeros = count && COUNT_WORDS.find(([words]) => new RegExp(`^(?:${words})$`, 'iu').test(count))![1];
    return {
      written: match[0], number: toAsciiDigits(number!), start: match.index,
      end: match.index + match[0].length,
      unit: percent ? '%' as const : zeros || undefined,
    };
  });
  // In "5-10%" and "2-3 thousand", the last word belongs to every number of the range.
  for (let i = found.length - 2; i >= 0; i -= 1) {
    const [one, next] = [found[i]!, found[i + 1]!];
    if (RANGE.test(plain.slice(one.end, next.start))) one.unit ??= next.unit;
  }
  return found.flatMap(({ written, number, unit }) =>
    (GROUPED.test(number) ? [number] : number.split(',')).map((one) => ({
      written,
      key: unit === '%' ? `${plainNumber(one, 0)}%` : plainNumber(one, unit ?? 0),
    })));
}

/** Every number that the owner gave for the ads. A label is the tool's wording, not an answer. */
function allowedNumbers(facts: Fact[]): Set<string> {
  const currency = getFact(facts, 'currency')?.text;
  const texts = publicFacts(facts).flatMap(({ key, text, value }) => {
    const isMoney = (FIELDS as Partial<typeof FIELDS>)[key as CoreKey]?.kind === 'money';
    return isMoney && value !== undefined && currency ? [text, formatMoney(value, currency)] : [text];
  });
  return new Set(texts.flatMap(numbersIn).map(({ key }) => key));
}

// Claim words

const WORD = '[\\p{L}\\p{M}\\p{N}]';
const STARTS = new RegExp(`^${WORD}`, 'u');
const ENDS = new RegExp(`${WORD}$`, 'u');

/** Finds the phrases as whole words, however they are spaced or joined. */
function phraseFinder(phrases: string[]): RegExp {
  const patterns = phrases.map((phrase) => {
    const words = visible(phrase).trim().split(/\s+/u);
    const body = words.map((word, i) => {
      const before = words[i - 1];
      const gap = before === undefined ? ''
        : ENDS.test(before) && STARTS.test(word) ? '[\\s\\p{Pd}_]+' : '\\s*';
      return gap + word.replace(/[\\^$.*+?()[\]{}|/]/gu, '\\$&');
    }).join('');
    return (STARTS.test(words[0]!) ? `(?<!${WORD})` : '') + body
      + (ENDS.test(words.at(-1)!) ? `(?!${WORD})` : '');
  });
  return new RegExp(patterns.join('|'), 'giu');
}

/** Opens up hashtags such as #FlashSale, so that their words can be found. */
const openHashtags = (text: string) =>
  text.replace(HASHTAG, (tag) => tag.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, ' '));

const KIND_NAMES: Record<Exclude<ClaimKind, 'salesPromise'>, string> = {
  discount: 'a discount or offer', review: 'reviews or popularity',
  scarcity: 'low stock or short time', guarantee: 'a guarantee',
};

function claimProblems(
  texts: string[], factsUsed: string[], { facts, playbooks }: CheckContext,
): string[] {
  const listed = publicFacts(facts).filter(({ key }) => factsUsed.includes(key));
  const problems: string[] = [];
  for (const [name, phrases] of Object.entries(playbooks.claimWords)) {
    const kind = name as ClaimKind;
    const finder = phraseFinder(phrases);
    const find = (text: string) => visible(openHashtags(text)).match(finder) ?? [];
    const found = texts.flatMap(find);
    if (found.length === 0) continue;
    if (kind === 'salesPromise') {
      problems.push(`The text promises sales or results: ${quoted(found)}. An ad must never do that. Take it out.`);
    } else if (!listed.some(({ text }) => find(text).length > 0)) {
      problems.push(`The text claims ${KIND_NAMES[kind]}: ${quoted(found)}. No fact listed in "factsUsed" says so. Take it out, or list the fact that says it.`);
    }
  }
  return problems;
}

// Language

const NAMES: Record<Language, string> = { bangla: 'Bangla', english: 'English' };
const LETTERS: Record<Language, RegExp> = {
  bangla: /\p{Script=Bengali}/u, english: /\p{Script=Latin}/u,
};
const WORDS = /[\p{L}\p{M}\p{N}]+/gu;

/** Words that may stay in the other script: the product's name, and names in other facts. */
function nameWords(facts: Fact[]): Set<string> {
  const words = publicFacts(facts).flatMap(({ key, text }) =>
    (visible(text).match(WORDS) ?? []).filter((word) => key === 'product' || /^\p{Lu}/u.test(word)));
  return new Set(words.map((word) => word.toLowerCase()));
}

function languageProblems(versions: Version[], { languages, facts }: CheckContext): string[] {
  const names = nameWords(facts);
  const problems = languages
    .filter((language) => !versions.some((version) => version.language === language))
    .map((language) => `The ${NAMES[language]} version is missing.`);
  for (const { language, parts } of versions) {
    const name = NAMES[language];
    if (!languages.includes(language)) {
      problems.push(`There is a ${name} version, but the ads are not in ${name}.`);
      continue;
    }
    const counts = Object.entries(parts).map(([part, text]) => {
      const letters = (visible(text).replace(HASHTAG, '').replace(/(?:https?:\/\/|www\.)\S+/giu, '')
        .match(WORDS) ?? [])
        .filter((word) => !names.has(word.toLowerCase())).join('').match(/[\p{L}\p{M}]/gu) ?? [];
      const right = letters.filter((letter) => LETTERS[language].test(letter)).length;
      return { part, right, wrong: letters.length - right };
    });
    const sum = (key: 'right' | 'wrong') => counts.reduce((total, count) => total + count[key], 0);
    // A short part with a name in it may hold more letters of the other script, but not only those.
    const foreign = counts.filter(({ right, wrong }) => right === 0 && wrong > 0);
    if (foreign.length > 0) {
      problems.push(`In the ${name} version, this is not written in ${name}: ${foreign.map(({ part }) => part).join(', ')}.`);
    } else if (sum('wrong') > 0 && sum('right') <= sum('wrong')) {
      problems.push(`The ${name} version must be written mainly in ${name}.`);
    }
  }
  return problems;
}

// Length

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** Characters as a reader sees them, because Bangla vowel signs count extra in `.length`. */
const lengthOf = (text: string) => [...graphemes.segment(text)].length;

function lengthProblem(language: Language, part: string, text: string, limit: number): string[] {
  const length = lengthOf(text);
  return length <= limit ? [] : [
    `The ${part} of the ${NAMES[language]} version has ${length} characters. It may have at most ${limit}.`];
}

// Whole items

/** The checks that ads and captions share. */
function commonProblems(
  versions: Version[], factsUsed: string[], context: CheckContext,
): [rule: string, detail: string][] {
  const { facts } = context;
  const texts = versions.flatMap(({ parts, hashtags }) => [...Object.values(parts), ...hashtags]);
  const allowed = allowedNumbers(facts);
  const wrong = texts.flatMap((text) => numbersIn(text.replace(HASHTAG, ' ')))
    .filter(({ key }) => !allowed.has(key));
  const known = new Set(publicFacts(facts).map(({ key }) => key));
  return [
    ...languageProblems(versions, context).map((detail): [string, string] => ['language', detail]),
    ...(factsUsed.every((key) => known.has(key)) ? [] : [['unknown_fact',
      '"factsUsed" lists something that is not one of the facts for ads. List only keys of those facts, and take out any text that relied on it.'] as [string, string]]),
    ...(wrong.length === 0 ? [] : [['number',
      `The facts for ads do not give this number: ${quoted(wrong.map(({ written }) => written))}. Take it out, or use the exact number from a fact.`] as [string, string]]),
    ...claimProblems(texts, factsUsed, context).map((detail): [string, string] => ['claim_words', detail]),
  ];
}

export function checkAd(ad: Ad, ctx: CheckContext): Issue[] {
  const { limits } = ctx.playbooks;
  const problems: [string, string][] = ad.copy.flatMap(({ language, primaryText, headline }) => [
    ...lengthProblem(language, 'primary text', primaryText, limits.primaryText),
    ...lengthProblem(language, 'headline', headline, limits.headline),
  ]).map((detail) => ['length', detail]);
  if (!ctx.callToActions.includes(ad.callToAction)) {
    problems.push(['call_to_action',
      `The button "${ad.callToAction}" does not fit this campaign. Use: ${quoted(ctx.callToActions)}.`]);
  }
  const versions = ad.copy.map(({ language, primaryText, headline }): Version =>
    ({ language, parts: { 'primary text': primaryText, headline }, hashtags: [] }));
  problems.push(...commonProblems(versions, ad.factsUsed, ctx));
  return problems.map(([rule, detail]) => ({ adId: ad.id, part: 'ad', rule, detail }));
}

export function checkCaption(c: Caption, ctx: CheckContext): Issue[] {
  const problems: [string, string][] = c.versions.flatMap(
    ({ language, opening, body, callToAction, hashtags }) => lengthProblem(language, 'whole caption',
      // As it is posted, with an empty line between the parts.
      [opening, body, callToAction, hashtags.join(' ')].filter(Boolean).join('\n\n'),
      ctx.playbooks.limits.caption)).map((detail) => ['length', detail]);
  const versions = c.versions.map(({ language, opening, body, callToAction, hashtags }): Version =>
    ({ language, parts: { opening, body, 'call to action': callToAction }, hashtags }));
  problems.push(...commonProblems(versions, c.factsUsed, ctx));
  return problems.map(([rule, detail]) => ({ adId: c.adId, part: 'caption', rule, detail }));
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
      issues.push({ adId: name, part: 'ad', rule: 'count',
        detail: `The campaign "${name}" has ${written} new ads, but it should have ${wanted}.` });
    }
  }
  const first = new Map<string, string>();
  for (const { id, angle } of ads) {
    const same = first.get(plainAngle(angle));
    if (same === undefined) first.set(plainAngle(angle), id);
    else {
      issues.push({ adId: id, part: 'ad', rule: 'same_angle',
        detail: `The angle "${angle}" is the same as in the ad ${same}. Give this ad a different reason to care.` });
    }
  }
  return issues;
}
