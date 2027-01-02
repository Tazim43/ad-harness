import { toAsciiDigits } from './money.js';

// Reads the numbers in a text, in Bangla or English digits.

/** Without the invisible characters that can hide inside a word or a number. */
export const visible = (text: string) => text.normalize().replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/gu, '');

// Every Bangla word here must be in the same Unicode form as the text it is compared with.
const COUNT_WORDS = ([
  ['hundreds?|শত|শো|শ', 2], ['k|thousands?|হাজার', 3], ['lakhs?|lacs?|লাখ|লক্ষ', 5],
  ['millions?|মিলিয়ন', 6], ['crores?|কোটি', 7],
] as [words: string, zeros: number][]).map(([words, zeros]) => [words.normalize(), zeros] as const);
const PERCENT_WORDS = '%|٪|per\\s?cent|pct|শতাংশ|পার্সেন্ট|পারসেন্ট';
const DIGITS = '\\p{Nd}+(?:,\\p{Nd}+)*(?:\\.\\p{Nd}+)?';
// "1 000", but not the "2 100%" in "2 100% cotton bags", and no part of a longer number.
const SPACED = '(?<!\\p{Nd}[,.]?)\\p{Nd}{1,3}(?: \\p{Nd}{3})+(?:\\.\\p{Nd}+)?'
  + `(?!,?\\p{Nd}|[^\\S\\n]*(?:${PERCENT_WORDS}))`;
const numberFinder = (digits: string) => new RegExp(`(?<number>${digits})(?:[^\\S\\n]*(?:`
  + `(?<percent>${PERCENT_WORDS})|(?<count>${COUNT_WORDS.map(([words]) => words).join('|')})`
  + '(?:ের|ে|টা|টি|ো)?(?![\\p{L}\\p{M}\\p{N}])))?', 'giu');
const NUMBER = numberFinder(`${SPACED}|${DIGITS}`);
/** Reads "15 256" as two numbers. */
const NUMBER_APART = numberFinder(DIGITS);
// Groups of three, or groups of two that end in three (1,20,000). Other commas make a list.
const GROUPED = /^(?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})*,\d{3})(?:\.\d+)?$/;
// With spaces around it, a dash may join two different things: "1000 taka - 10% off".
export const RANGE = /^(?:[\p{Pd}~]|\s+(?:to|থেকে)\s+)$/iu;

export interface FoundNumber {
  /** The same for every way to write the same number. A percentage ends in %. */
  key: string;
  start: number;
  end: number;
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
export const readable = (text: string) => visible(text).normalize('NFKC').replace(/[\uFE0F\u20E3]/gu, '');

/** The numbers in a text from `readable`. */
export function numbersIn(text: string, finder = NUMBER): FoundNumber[] {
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
      next.isWord = true;
    } else {
      numbers.unshift(...keys.map((key) => ({ key, start, end, isWord })));
    }
  }
  return numbers;
}

/** Every number that the texts may mean. */
export function numberKeys(texts: string[]): Set<string> {
  // "iPhone 15 256 GB" holds 15 and 256, and "1 000 sold" holds 1000. Nobody can tell them apart.
  return new Set(texts.map(readable).flatMap((text) =>
    [...numbersIn(text), ...numbersIn(text, NUMBER_APART)]).map(({ key }) => key));
}

// Without a digit, as in "four hundred" or "সাড়ে চারশো". Words for small numbers are in too many ordinary sentences.
const AMOUNT_IN_WORDS = new RegExp('(?<![\\p{L}\\p{M}])(?:hundreds?|thousands?|lakhs?|lacs?|millions?|crores?)(?![\\p{L}\\p{M}])'
  + '|(?<![\\p{L}\\p{M}])(?:(?:এক|দুই|দু|তিন|চার|পাঁচ|ছয়|ছ|সাত|আট|নয়|ন)?শ(?:ো|ত)?|হাজার|লাখ|লক্ষ|কোটি)(?:ের|ে|টা|টি)?(?![\\p{L}\\p{M}])'.normalize(), 'iu');

/** True when the text gives a number that is not among these. A large number in words counts as one. */
export function hasOtherNumber(text: string, known: Set<string>): boolean {
  const plain = readable(text);
  const found = numbersIn(plain);
  const rest = found.reduceRight((left, { start, end }) => `${left.slice(0, start)} ${left.slice(end)}`, plain);
  return found.some(({ key }) => !known.has(key)) || AMOUNT_IN_WORDS.test(rest);
}
