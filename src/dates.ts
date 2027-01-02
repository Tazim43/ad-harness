import { toAsciiDigits } from './money.js';

// A date here is a plain calendar date, written as YYYY-MM-DD. All sums use UTC, which has no clock
// changes, so neither the time zone nor the season can move a day. Such dates also sort as text.

const DAY_MS = 86_400_000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December'];

const atMidnight = (date: string) => new Date(`${date}T00:00:00Z`);

export function addDays(date: string, days: number): string {
  return new Date(atMidnight(date).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** Such as "Monday, 4 January 2027". */
export function dateInWords(date: string): string {
  const day = atMidnight(date);
  return `${WEEKDAYS[day.getUTCDay()]}, ${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${day.getUTCFullYear()}`;
}

/** Such as "January". */
export const monthOf = (date: string) => MONTHS[atMidnight(date).getUTCMonth()]!;

/** Undefined if there is no such day. */
function dateOf(year: number, month: number, day: number): string | undefined {
  const two = (n: number) => String(n).padStart(2, '0');
  const date = `${String(year).padStart(4, '0')}-${two(month)}-${two(day)}`;
  const read = atMidnight(date);
  return !Number.isNaN(read.getTime()) && read.toISOString().startsWith(date) ? date : undefined;
}

const plain = (text: string) => toAsciiDigits(text.normalize()).toLowerCase();

// In this question "কাল" can only mean tomorrow, because yesterday would be refused.
const DAYS_AHEAD = new Map([
  ['today', 0], ['tomorrow', 1], ['আজ', 0], ['আজকে', 0], ['আগামীকাল', 1], ['আগামী কাল', 1], ['কাল', 1],
  ['কালকে', 1],
].map(([word, days]) => [plain(word as string), days as number]));

const BANGLA_MONTHS = [['জানুয়ারি', 'জানুয়ারী'], ['ফেব্রুয়ারি', 'ফেব্রুয়ারী'], ['মার্চ'], ['এপ্রিল'], ['মে'],
  ['জুন'], ['জুলাই'], ['আগস্ট', 'আগষ্ট', 'অগাস্ট'], ['সেপ্টেম্বর'], ['অক্টোবর'], ['নভেম্বর'], ['ডিসেম্বর']];
const MONTH_NUMBERS = new Map(MONTHS.flatMap((name, index) =>
  [name, name.slice(0, 3), ...(name === 'September' ? ['Sept'] : []), ...BANGLA_MONTHS[index]!]
    .map((word): [string, number] => [plain(word), index + 1])));
/** Bangla may add an ending, as in "জানুয়ারির ৫ তারিখ". */
const monthNumber = (word: string) => MONTH_NUMBERS.get(word) ?? MONTH_NUMBERS.get(word.replace(/র$/u, ''));

const ORDINAL = new RegExp(`(?<=\\d)(?:st|nd|rd|th|${['লা', 'রা', 'ঠা', 'ই', 'শে'].join('|')})(?![\\p{L}\\p{M}])`.normalize(), 'gu');
const FILLER = new Set(['of', 'তারিখ'].map(plain));

interface Parts {
  day: number;
  month: number;
  year?: number;
  /** Written in numbers, with the day first. */
  isDayFirst?: boolean;
}

function readParts(text: string): Parts | undefined {
  const yearFirst = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(text);
  if (yearFirst) return { year: Number(yearFirst[1]), month: Number(yearFirst[3]), day: Number(yearFirst[4]) };
  const yearOf = (digits?: string) =>
    (digits === undefined ? {} : { year: Number(digits) + (digits.length === 2 ? 2000 : 0) });
  const dayFirst = /^(\d{1,2})([-/.])(\d{1,2})(?:\2(\d{4}|\d{2}))?$/.exec(text);
  if (dayFirst) {
    return { day: Number(dayFirst[1]), month: Number(dayFirst[3]), ...yearOf(dayFirst[4]), isDayFirst: true };
  }
  const words = text.replace(ORDINAL, ' ').replace(/(?<=\d)(?=\p{L})/gu, ' ').split(/[\s,./-]+/u)
    .filter((word) => word !== '' && !FILLER.has(word));
  const [one = '', two = '', year, ...rest] = words;
  const [dayText, month] = /^\d/.test(one) ? [one, monthNumber(two)] : [two, monthNumber(one)];
  if (rest.length > 0 || month === undefined || !/^\d{1,2}$/.test(dayText)
    || (year !== undefined && !/^(?:\d{4}|\d{2})$/.test(year))) return undefined;
  return { day: Number(dayText), month, ...yearOf(year) };
}

/** The day in the given year, or the next such day from today. Undefined if there is none. */
function findDate({ day, month, year }: Parts, today: string): string | undefined {
  if (year !== undefined) return dateOf(year, month, day);
  const thisYear = Number(today.slice(0, 4));
  // Up to 8 years can lie between two leap days.
  return Array.from({ length: 9 }, (_, index) => dateOf(thisYear + index, month, day))
    .find((date) => date !== undefined && date >= today);
}

/** Reads a typed date from today up to a year ahead. `note` tells the owner how it was read. */
export function readDate(
  typed: string, today: string,
): { ok: true; date: string; note: string } | { ok: false; reason: string } {
  const refuse = (reason: string) => ({ ok: false as const, reason });
  const text = plain(typed).replace(/\s+/gu, ' ').trim().replace(/[\s.,!?।]+$/u, '');
  const ahead = DAYS_AHEAD.get(text);
  const parts = ahead === undefined ? readParts(text) : undefined;
  if (ahead === undefined && !parts) {
    return refuse('I cannot read that as a date. Please type one such as 15/3 or 15 March, with the day '
      + 'first, or "today" or "tomorrow".');
  }
  const date = parts ? findDate(parts, today) : addDays(today, ahead!);
  if (!date) return refuse('There is no such date. Please type the day first and then the month, such as 15/3.');
  const words = dateInWords(date);
  if (date < today) return refuse(`${words} has already passed. Please give today or a later date.`);
  const nextYear = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;
  if (date > nextYear) return refuse(`${words} is more than a year away. Please give an earlier date.`);
  const canSwap = parts?.isDayFirst && parts.day <= 12 && parts.month <= 12 && parts.day !== parts.month;
  return { ok: true, date, note: canSwap
    ? `I read that as day ${parts.day}, month ${parts.month}: ${words}. If that is wrong, you can change it `
      + 'when you see the strategy.'
    : `I read that as ${words}.` };
}
