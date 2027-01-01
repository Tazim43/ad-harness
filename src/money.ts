export type ParseResult = { ok: true; minor: number } | { ok: false; reason: string };

export interface OfferNumbers {
  price: number;
  productCost: number;
  sellerDelivery: number;
  returnRateBp: number;
  returnCost: number;
  resalable: boolean;
}

const MONEY_REASON = 'Please type one amount as a number, for example 1200.';
const PERCENT_REASON = 'Please type one percentage from 0 to 100, for example 15.';

// A symbol or word next to the amount, such as a currency sign or name.
const AFFIX = String.raw`(?:\p{L}*\p{Sc}|\p{L}[\p{L}\p{M}]*\.?)`;
const AMOUNT = new RegExp(
  String.raw`^(?<before>${AFFIX})?\s*(?<number>\d[\d,]*(?:\.\d+)?)\s*(?<after>${AFFIX})?$`, 'u');
// Either no commas, groups of three, or groups of two ending in three (1,20,000).
const GROUPED = /^(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d+)?$/;
// Words that change the size or meaning of a number. Ignoring one would guess wrong.
const CHANGES_NUMBER = new Set([
  'k', 'm', 'b', 'bn', 'mn', 'grand', 'dozen', 'hundred', 'thousand', 'million', 'billion',
  'lac', 'lacs', 'lakh', 'lakhs', 'cr', 'crore', 'crores', 'hajar',
  'শ', 'শত', 'শো', 'হাজার', 'লাখ', 'লক্ষ', 'কোটি', 'percent', 'pc',
].map((word) => word.normalize()));

/** Changes decimal digits of any script to 0-9. */
export function toAsciiDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, (digit) => {
    const code = digit.codePointAt(0)!;
    // Unicode digits come in runs of ten that start at zero.
    let start = code;
    while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
    return String((code - start) % 10);
  });
}

function currencyFormat(currency: string): Intl.NumberFormat {
  return new Intl.NumberFormat('en', { style: 'currency', currency });
}

function decimalsOf(currency: string): number {
  return currencyFormat(currency).resolvedOptions().maximumFractionDigits!;
}

/** "12.5" with 2 places is 1250. Returns undefined if it does not fit exactly. */
function toUnits(number: string, places: number): number | undefined {
  const [whole = '', fraction = ''] = number.replaceAll(',', '').split('.');
  if (fraction.length > places) return undefined;
  const units = Number(whole + fraction.padEnd(places, '0'));
  return Number.isSafeInteger(units) ? units : undefined;
}

export function parseMoney(text: string, currency: string): ParseResult {
  const refused: ParseResult = { ok: false, reason: MONEY_REASON };
  const found = AMOUNT.exec(toAsciiDigits(text.normalize()).trim())?.groups;
  if (!found) return refused;
  const { before, after, number = '' } = found;
  const changesNumber = [before, after].some(
    (word) => word && CHANGES_NUMBER.has(word.toLowerCase().replace(/\.$/, '')));
  if ((before && after) || changesNumber || !GROUPED.test(number)) return refused;
  const minor = toUnits(number, decimalsOf(currency));
  return minor === undefined ? refused : { ok: true, minor };
}

export function parsePercent(
  text: string,
): { ok: true; bp: number } | { ok: false; reason: string } {
  const number = /^(\d+(?:\.\d+)?)\s*(?:%|percent)?$/i.exec(toAsciiDigits(text).trim())?.[1];
  const bp = number === undefined ? undefined : toUnits(number, 2);
  return bp === undefined || bp > 10000
    ? { ok: false, reason: PERCENT_REASON }
    : { ok: true, bp };
}

export function formatMoney(minor: number, currency: string): string {
  return currencyFormat(currency).format(minor / 10 ** decimalsOf(currency));
}

export function isCurrency(code: string): boolean {
  return Intl.supportedValuesOf('currency').includes(code.toUpperCase());
}

/** The most that can be spent on ads per order without losing money. */
export function breakEven(o: OfferNumbers): number {
  const profit = o.price - o.productCost - o.sellerDelivery;
  const loss = o.returnCost + (o.resalable ? 0 : o.productCost);
  return Math.floor(((10000 - o.returnRateBp) * profit - o.returnRateBp * loss) / 10000);
}
