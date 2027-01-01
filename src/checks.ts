import { FIELDS } from './answers.js';
import { getFact, publicFacts, type CoreKey, type Fact } from './facts.js';
import { currencyWords, formatMoney, toAsciiDigits } from './money.js';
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
/** Opens up hashtags such as #FlashSale, so that their words can be found. */
const openHashtags = (text: string) =>
  text.replace(HASHTAG, (tag) => tag.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, ' '));

// Numbers

// Every Bangla word here must be in the same Unicode form as the text it is compared with.
const COUNT_WORDS = ([
  ['hundreds?|শত|শো|শ', 2], ['k|thousands?|হাজার', 3], ['lakhs?|lacs?|লাখ|লক্ষ', 5],
  ['millions?|মিলিয়ন', 6], ['crores?|কোটি', 7],
] as [words: string, zeros: number][]).map(([words, zeros]) => [words.normalize(), zeros] as const);
const PERCENT_WORDS = '%|٪|per\\s?cent|pct|শতাংশ|পার্সেন্ট|পারসেন্ট';
const DIGITS = '\\p{Nd}+(?:,\\p{Nd}+)*(?:\\.\\p{Nd}+)?';
// "1 000", but not the "2 100%" in "2 100% cotton bags".
const SPACED = '(?<![\\p{Nd},.])\\p{Nd}{1,3}(?: \\p{Nd}{3})+(?:\\.\\p{Nd}+)?'
  + `(?![\\p{Nd},]|[^\\S\\n]*(?:${PERCENT_WORDS}))`;
const numberFinder = (digits: string) => new RegExp(`(?<number>${digits})(?:[^\\S\\n]*(?:`
  + `(?<percent>${PERCENT_WORDS})|(?<count>${COUNT_WORDS.map(([words]) => words).join('|')})`
  + '(?:ের|ে|টা|টি|ো)?(?![\\p{L}\\p{M}\\p{N}])))?', 'giu');
const NUMBER = numberFinder(`${SPACED}|${DIGITS}`);
/** Reads "15 256" as two numbers. */
const NUMBER_APART = numberFinder(DIGITS);
// Groups of three, or groups of two that end in three (1,20,000). Other commas make a list.
const GROUPED = /^(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})*,\d{3})(?:\.\d+)?$/;
// With spaces around it, a dash may join two different things: "1000 taka - 10% off".
const RANGE = /^(?:[\p{Pd}~]|\s+(?:to|থেকে)\s+)$/iu;

interface FoundNumber {
  /** The same for every way to write the same number. A percentage ends in %. */
  key: string;
  start: number;
  end: number;
  hasUnit: boolean;
}

/** Plain digits, with the decimal point moved to the right. */
function plainNumber(written: string, zeros: number): string {
  const [whole = '', fraction = ''] = written.replace(/[, ]/g, '').split('.');
  const moved = fraction.padEnd(zeros, '0');
  const left = (whole + moved.slice(0, zeros)).replace(/^0+(?=\d)/, '');
  const right = moved.slice(zeros).replace(/0+$/, '');
  return right ? `${left}.${right}` : left;
}

/** Full-width signs and digits in emoji boxes become ordinary ones. */
const readable = (text: string) => visible(text).normalize('NFKC').replace(/[\uFE0F\u20E3]/gu, '');

/** The numbers in a text from `readable`. */
function numbersIn(text: string, finder = NUMBER): FoundNumber[] {
  const found = [...text.matchAll(finder)].map((match) => {
    const { number, percent, count } = match.groups!;
    const zeros = count && COUNT_WORDS.find(([words]) => new RegExp(`^(?:${words})$`, 'iu').test(count))![1];
    return {
      number: toAsciiDigits(number!), start: match.index, end: match.index + match[0].length,
      unit: percent ? '%' as const : zeros || undefined,
      isWord: count !== undefined && count.toLowerCase() !== 'k',
    };
  });
  // In "5-10%" and "2-3 thousand", the last word belongs to every number of the range.
  for (let i = found.length - 2; i >= 0; i -= 1) {
    const [one, next] = [found[i]!, found[i + 1]!];
    if (RANGE.test(text.slice(one.end, next.start))) one.unit ??= next.unit;
  }
  const numbers: (FoundNumber & { isWord: boolean })[] = [];
  for (const { number, start, end, unit, isWord } of found.toReversed()) {
    const keys = (GROUPED.test(number) ? [number] : number.split(',')).map((one) =>
      (unit === '%' ? `${plainNumber(one, 0)}%` : plainNumber(one, unit ?? 0)));
    const next = numbers[0];
    // "1 thousand 200" is one number. The second part must fit into the zeros of the first.
    if (next && isWord && typeof unit === 'number' && /^\d+$/.test(number)
      && /^\d+$/.test(next.key) && next.key.length <= unit && /^[^\S\n]+$/u.test(text.slice(end, next.start))) {
      next.key = plainNumber(number, 0) + next.key.padStart(unit, '0');
      next.start = start;
      Object.assign(next, { hasUnit: true, isWord: true });
    } else {
      numbers.unshift(...keys.map((key) => ({ key, start, end, hasUnit: unit !== undefined, isWord })));
    }
  }
  return numbers;
}

/** Every number that the owner gave for the ads. A label is the tool's wording, not an answer. */
function allowedNumbers(facts: Fact[]): Set<string> {
  const currency = getFact(facts, 'currency')?.text;
  const texts = publicFacts(facts).flatMap(({ key, text, value }) => {
    const isMoney = (FIELDS as Partial<typeof FIELDS>)[key as CoreKey]?.kind === 'money';
    return isMoney && value !== undefined && currency ? [text, formatMoney(value, currency)] : [text];
  });
  // "iPhone 15 256 GB" holds 15 and 256, and "1 000 sold" holds 1000. Nobody can tell them apart.
  return new Set(texts.map(readable).flatMap((text) =>
    [...numbersIn(text), ...numbersIn(text, NUMBER_APART)]).map(({ key }) => key));
}

const YEAR = /^(?:19|20)\d\d$/;
// Words that turn the digits beside them into an amount. The currency adds its own.
const AMOUNT_WORDS = ['off', 'save', 'discount', 'only', 'under', 'below', 'price', 'percent', 'pct',
  '%', '٪', 'ছাড়', 'ডিসকাউন্ট', 'মাত্র', 'দাম', 'শতাংশ', 'পার্সেন্ট', 'পারসেন্ট'].map((word) => word.normalize());

/** True for the year in a hashtag such as #eid2027, but not for #2000taka. */
function isTagYear(
  text: string, { start, end, hasUnit }: FoundNumber, moneyWords: string[],
): boolean {
  const tag = [...text.matchAll(HASHTAG)]
    .find(({ index, 0: { length } }) => index < start && end <= index + length);
  if (!tag || hasUnit || !YEAR.test(toAsciiDigits(text.slice(start, end)))) return false;
  const before = openHashtags(text.slice(tag.index, start)).toLowerCase().split(/[\s#_]+/u)
    .filter(Boolean).at(-1) ?? '';
  const tagEnd = tag.index + tag[0].length;
  const after = text.slice(end, tagEnd).toLowerCase().replace(/^_+/u, '');
  // "#eid2000 taka" is an amount, but in "#eid2027 Tk 1000" the word belongs to the next number.
  const next = end === tagEnd
    ? /^[^\S\n]+(\S+)(?!\S|\s*\p{Nd})/u.exec(text.slice(tagEnd))?.[1]?.toLowerCase() ?? '' : '';
  if (['off', ...moneyWords].some((word) => next.startsWith(word))) return false;
  // A short word must stand alone before the year, so that #flowers2027 does not end in "rs".
  return ![...AMOUNT_WORDS, ...moneyWords].some((word) => after.startsWith(word)
    || before === word || (word.length > 3 && before.endsWith(word)));
}

/** The numbers, as written, that no fact for ads gives. */
function unknownNumbers(texts: string[], facts: Fact[]): string[] {
  const allowed = allowedNumbers(facts);
  const currency = getFact(facts, 'currency')?.text;
  const moneyWords = currency ? [...currencyWords(currency)].map(readable) : [];
  return texts.map(readable).flatMap((text) => numbersIn(text)
    .filter((number) => !allowed.has(number.key) && !isTagYear(text, number, moneyWords))
    .map(({ start, end }) => text.slice(start, end)));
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
): string[] {
  const listed = publicFacts(facts).filter(({ key }) => factsUsed.includes(key));
  const problems: string[] = [];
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
// Leaves out the invisible marks in emojis, and signs such as the one in the information emoji.
const LETTERS_OF_A_SCRIPT = /(?![\p{Script=Inherited}\p{Script=Common}])[\p{L}\p{M}]/gu;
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
        .filter((word) => !names.has(word.toLowerCase())).join('').match(LETTERS_OF_A_SCRIPT) ?? [];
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
  const wrong = unknownNumbers(texts, facts);
  const known = new Set(publicFacts(facts).map(({ key }) => key));
  return [
    ...languageProblems(versions, context).map((detail): [string, string] => ['language', detail]),
    ...(factsUsed.every((key) => known.has(key)) ? [] : [['unknown_fact',
      '"factsUsed" lists something that is not one of the facts for ads. List only keys of those facts, and take out any text that relied on it.'] as [string, string]]),
    ...(wrong.length === 0 ? [] : [['number',
      `The facts for ads do not give this number: ${quoted(wrong)}. Take it out, or use the exact number from a fact.`] as [string, string]]),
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
