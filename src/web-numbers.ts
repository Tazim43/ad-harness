import { allowedNumbers } from './checks.js';
import type { Fact } from './facts.js';
import { isMoneyWord } from './money.js';
import { numberKeys, numbersIn, RANGE, readable, type FoundNumber } from './numbers.js';
import type { Finding } from './research.js';
import { MAX_AGE, MIN_AGE } from './state.js';

// The ad writer reads the texts about buyers and the audience, so no figure from a web page may be
// in them. Nothing is cut out of a text here, because that would also hit ordinary words and ages.

/** One or two digits, or two such numbers that belong together, as in "25 to 45". */
const AGES = '(?<!\\p{Nd}[.,]?)\\p{Nd}{1,2}(?:\\s*(?:[\\p{Pd}~]|to|and|or|থেকে|ও)\\s*\\p{Nd}{1,2})?(?![.,]?\\p{Nd})';
const pattern = (...parts: string[]) => new RegExp(parts.join('|').normalize(), 'giu');

/** Says by itself that the number is an age. */
const AGE_TEXT = pattern(
  `(?<!\\p{L})(?:aged?|ages|age groups?|age range)[\\s:]*(?:(?:of|from|between|over|under)\\s+)?${AGES}`,
  `${AGES}[\\s\\p{Pd}]*(?:years?|yrs?)[\\s\\p{Pd}]*olds?(?!\\p{L})`,
  `${AGES}\\s*(?:years?|yrs?)?\\s*(?:and|or)\\s+(?:older|younger)(?!\\p{L})`,
  `${AGES}\\s*(?:years?|yrs?)\\s+(?:and|or)\\s+(?:over|under|above|up)(?!\\p{L})`,
  '(?<!\\p{L})in\\s+(?:their|his|her|the)\\s+(?:(?:early|mid|late)[\\s\\p{Pd}]*)?[1-9]0s(?:\\s*(?:and|or|to|\\p{Pd})\\s*[1-9]0s)?(?!\\p{L})',
  `বয়স[\\p{L}\\p{M}]*[\\s:]*${AGES}`,
  `${AGES}\\s*(?:বছর[\\p{L}\\p{M}]*\\s*)?(?:(?:বেশি|কম|উপরে|ওপরে|নিচে|ঊর্ধ্ব)[\\p{L}\\p{M}]*\\s*)?বয়[\\p{L}\\p{M}]*`);

/** May be an age, if nothing around it says otherwise. */
const MAYBE_AGE = pattern(
  `(?<!\\p{L})(?<!(?:costs?|prices?|priced|sells?|sold|pays?|charges?|spends?)\\s+(?:for\\s+)?)(?:over|under|above|below|between)\\s+${AGES}`,
  `${AGES}\\s+(?:and|or)\\s+(?:over|under|above|up)(?!\\p{L})`,
  '(?<!\\p{Nd}[.,]?)\\p{Nd}{2}\\+');

/** What is counted or measured. Ages are followed by people, by a pause or by nothing. */
const UNIT_AFTER = new RegExp(`^(?:[\\s\\p{Pd}+]*(?:${[
  '%', 'per\\s?cent', 'hundred', 'thousand', 'k', 'lakhs?', 'million',
  'seconds?', 'minutes?', 'mins?', 'hours?', 'days?', 'nights?', 'weeks?', 'months?', 'years?\\s+of(?!\\s+age)',
  'mm', 'cm', 'm', 'km', 'met(?:er|re)s?', 'centimet(?:er|re)s?', 'inch(?:es)?', 'in(?=\\s*(?:$|[,.;)]))', 'f(?:ee|oo)t', 'ft',
  'g', 'gm', 'grams?', 'kg', 'kgs', 'kilos?', 'ml', 'lit(?:er|re)s?', 'oz', 'lbs?', 'gb', 'mah', 'watts?', 'w',
  'pieces?', 'pcs?', 'items?', 'products?', 'sets?', 'packs?', 'pairs?', 'boxes', 'units?', 'bags?', 'orders?', 'sales',
  'colou?rs?', 'sizes?', 'designs?', 'models?', 'types?', 'kinds?', 'styles?', 'options?', 'pages?', 'steps?', 'times',
  'reviews?', 'stars?', 'ratings?', 'points?', 'shops?', 'stores?', 'sellers?', 'brands?', 'customers?', 'buyers?', 'people',
  'শতাংশ', 'হাজার', 'লাখ', 'সেকেন্ড', 'মিনিট', 'ঘণ্টা', 'ঘন্টা', 'দিন', 'সপ্তাহ', 'মাস', 'সেমি', 'সেন্টিমিটার', 'মিটার', 'ইঞ্চি', 'ফুট',
  'গ্রাম', 'কেজি', 'লিটার', 'পিস', 'সেট', 'জোড়া', 'রঙ', 'রং', 'কালার', 'সাইজ', 'ডিজাইন', 'মডেল', 'দোকান', 'অর্ডার', 'জন',
].join('|')})(?:(?<=\\p{Script=Bengali}\\p{M}*)[\\p{L}\\p{M}]*|(?![\\p{L}\\p{M}]))|টি|টা|খানা)`.normalize(), 'iu');
const SIZE_BEFORE = new RegExp('(?:(?<!\\p{L})sizes?|সাইজ[\\p{L}\\p{M}]*)[\\s:]*(?:(?:is|are|of|from)\\s+)?$'.normalize(), 'iu');

// Words for people and ages. Only these tell an age from a price without a currency.
const PERSON = `(?:(?<!\\p{L})(?:${[
  'wom[ae]n', 'm[ae]n', 'lad(?:y|ies)', 'girls?', 'boys?', 'guys?', 'people', 'persons?', 'adults?', 'students?', 'teens?',
  'teenagers?', 'parents?', 'mothers?', 'fathers?', 'mums?', 'moms?', 'dads?', 'couples?', 'professionals?', 'workers?',
  'commuters?', 'travell?ers?', 'buyers?', 'customers?', 'shoppers?', 'users?', 'owners?', 'anyone', 'everyone', 'those',
  'aged?', 'ages', 'years?',
].join('|')})(?!\\p{L})|(?<![\\p{L}\\p{M}])(?:${[
  'নারী', 'মহিলা', 'পুরুষ', 'মানুষ', 'তরুণ', 'ছাত্র', 'শিক্ষার্থী', 'মায়ে', 'বাবা', 'মেয়ে', 'ছেলে', 'অভিভাবক', 'চাকরিজীবী', 'ক্রেতা',
  'গ্রাহক', 'বছর', 'বয়স',
].join('|')})[\\p{L}\\p{M}]*)`;
const PERSON_BEFORE = new RegExp(`${PERSON}[\\s,:(]*(?:who(?:\\s+are|['’]re)\\s+)?$`.normalize(), 'iu');
const PERSON_AFTER = new RegExp(`^[\\s\\p{Pd}]*${PERSON}`.normalize(), 'iu');
const isAboutPeople = (text: string, start: number, end: number) =>
  PERSON_BEFORE.test(text.slice(0, start)) || PERSON_AFTER.test(text.slice(end));

/** True when the words around a number or a range say that it counts or measures something. */
const isMeasured = (text: string, start: number, end: number) =>
  SIZE_BEFORE.test(text.slice(0, start)) || UNIT_AFTER.test(text.slice(end));

/** True when a currency stands right before or after the number. */
function hasMoneyBeside(text: string, { start, end }: FoundNumber): boolean {
  const before = /(\p{Sc}|[\p{L}\p{M}]+\.?)\s*$/u.exec(text.slice(0, start))?.[1];
  const [, one, two] = /^\s*(\p{Sc}|[\p{L}\p{M}]+)(?:\s+([\p{L}\p{M}]+))?/u.exec(text.slice(end)) ?? [];
  return [before, one, one && two && `${one} ${two}`].some((word) => word !== undefined && isMoneyWord(word));
}

interface Read extends FoundNumber {
  isMoney: boolean;
  /** The other end, when the number is part of a range. */
  partner?: FoundNumber;
}

function read(text: string): Read[] {
  const found = numbersIn(text);
  return found.map((one, i): Read => {
    const isRange = (a?: FoundNumber, b?: FoundNumber) =>
      a !== undefined && b !== undefined && (RANGE.test(text.slice(a.end, b.start)) || isMoneyRange(text, a, b));
    const partner = isRange(one, found[i + 1]) ? found[i + 1] : isRange(found[i - 1], one) ? found[i - 1] : undefined;
    return { ...one, ...(partner && { partner }),
      // In "25 to 45 dollars", the currency belongs to both.
      isMoney: [one, partner].some((end) => end !== undefined && hasMoneyBeside(text, end)) };
  });
}

/** "$25 to $45": the sign of the second number stands between the two. */
function isMoneyRange(text: string, a: FoundNumber, b: FoundNumber): boolean {
  return RANGE.test(text.slice(a.end, b.start).replace(/\p{Sc}$/u, ''));
}

const isBetween = ({ key }: FoundNumber, least: number, most: number) =>
  /^\d{1,2}$/.test(key) && Number(key) >= least && Number(key) <= most;

/** The numbers of a text that are ages. `prices` holds the amounts of money that the web gives. */
function agesIn(text: string, numbers: Read[], prices: Set<string>): Set<Read> {
  const ages = new Set<Read>();
  const addAll = (finder: RegExp, fits: (found: Read[], start: number, end: number) => boolean) => {
    for (const { index, 0: { length } } of text.matchAll(finder)) {
      const found = numbers.filter(({ start, end }) => index <= start && end <= index + length);
      if (!found.some(({ isMoney }) => isMoney) && fits(found, index, index + length)) found.forEach((one) => ages.add(one));
    }
  };
  addAll(AGE_TEXT, (found) => found.every((one) => isBetween(one, 1, 99)));
  /** A number that the web gives as a price needs a word for a person or an age beside it. */
  const mayBeAge = (found: FoundNumber[], start: number, end: number) => !isMeasured(text, start, end)
    && (!found.some(({ key }) => prices.has(key)) || isAboutPeople(text, start, end));
  addAll(MAYBE_AGE, (found, start, end) =>
    found.every((one) => isBetween(one, 13, 99)) && mayBeAge(found, start, end));
  for (const one of numbers) {
    // A range alone, such as "Women 25 to 45", needs the most care.
    const ends = one.partner && [one, one.partner];
    if (ends && !one.isMoney && ends.every((end) => isBetween(end, MIN_AGE, MAX_AGE))
      && mayBeAge(ends, Math.min(...ends.map(({ start }) => start)), Math.max(...ends.map(({ end }) => end)))) {
      ages.add(one);
    }
  }
  return ages;
}

/**
 * The numbers, as written, that a finding gives and neither a fact for ads nor the owner's own
 * request does. Ages are not among them.
 */
export function webNumbers(text: string, findings: Finding[], facts: Fact[], requests: string[] = []): string[] {
  const fromWeb = findings.flatMap(({ summary, eventDate }) => [
    ...read(readable(summary)),
    // The day and the year. Nobody writes the month of "14 February" as a number.
    ...(eventDate ? read(eventDate.replace(/-\d\d-/, ' of ')) : []),
  ]);
  if (fromWeb.length === 0) return [];
  const web = new Set(fromWeb.map(({ key }) => key));
  const prices = new Set(fromWeb.filter(({ isMoney }) => isMoney).map(({ key }) => key));
  const allowed = new Set([...allowedNumbers(facts), ...numberKeys(requests)]);
  const plain = readable(text);
  const numbers = read(plain);
  const ages = agesIn(plain, numbers, prices);
  return numbers.filter((one) => web.has(one.key) && !allowed.has(one.key) && !ages.has(one))
    .map(({ start, end }) => plain.slice(start, end));
}
