import { allowedNumbers, numbersIn, RANGE, readable, type FoundNumber } from './checks.js';
import type { Fact } from './facts.js';
import { isMoneyWord } from './money.js';
import type { Finding } from './research.js';
import { MAX_AGE, MIN_AGE } from './state.js';

// The ad writer reads the texts about buyers and the audience, so no figure from a web page may be
// in them. Nothing is cut out of a text here, because that would also hit ordinary words and ages.

/** One or two digits, or two such numbers that belong together, as in "25 to 45". */
const AGES = '(?<!\\p{Nd}[.,]?)\\p{Nd}{1,2}(?:\\s*(?:[\\p{Pd}~]|to|and|or|থেকে|ও)\\s*\\p{Nd}{1,2})?(?![.,]?\\p{Nd})';
const AGE_TEXT = new RegExp([
  `(?<!\\p{L})(?:aged?|ages|age groups?|age range)[\\s:]*(?:(?:of|from|between|over|under)\\s+)?${AGES}`,
  `${AGES}[\\s\\p{Pd}]*(?:years?|yrs?)[\\s\\p{Pd}]*olds?(?!\\p{L})`,
  `বয়স[\\p{L}\\p{M}]*[\\s:]*${AGES}`,
  `${AGES}\\s*(?:বছর[\\p{L}\\p{M}]*\\s*)?বয়[\\p{L}\\p{M}]*`,
].join('|').normalize(), 'giu');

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

const isAdultAge = ({ key }: FoundNumber) =>
  /^\d{2}$/.test(key) && Number(key) >= MIN_AGE && Number(key) <= MAX_AGE;

/**
 * The numbers, as written, that a finding gives and no fact for ads does. Ages are not among them:
 * those that the text calls ages, and a range such as "25 to 45" unless the web gives it as a price.
 */
export function webNumbers(text: string, findings: Finding[], facts: Fact[]): string[] {
  const fromWeb = findings.flatMap(({ summary, eventDate }) => [
    ...read(readable(summary)),
    // The day and the year. Nobody writes the month of "14 February" as a number.
    ...(eventDate ? read(eventDate.replace(/-\d\d-/, ' of ')) : []),
  ]);
  if (fromWeb.length === 0) return [];
  const web = new Set(fromWeb.map(({ key }) => key));
  const prices = new Set(fromWeb.filter(({ isMoney }) => isMoney).map(({ key }) => key));
  const allowed = allowedNumbers(facts);
  const plain = readable(text);
  const ages = [...plain.matchAll(AGE_TEXT)].map(({ index, 0: { length } }) => [index, index + length] as const);

  const isAge = (one: Read) => /^\d{1,2}$/.test(one.key) && !one.isMoney
    && (ages.some(([start, end]) => start <= one.start && one.end <= end)
      || (one.partner !== undefined && [one, one.partner].every((end) => isAdultAge(end) && !prices.has(end.key))));
  return read(plain).filter((one) => web.has(one.key) && !allowed.has(one.key) && !isAge(one))
    .map(({ start, end }) => plain.slice(start, end));
}
