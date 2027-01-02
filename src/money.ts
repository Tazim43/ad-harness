export type ParseResult = { ok: true; minor: number } | { ok: false; reason: string };

export interface OfferNumbers {
  price: number;
  productCost: number;
  sellerDelivery: number;
  returnRateBp: number;
  returnCost: number;
  resalable: boolean;
}

const MONEY_REASON = 'Please type one amount as a full number in digits, for example 1200.';
const PERCENT_REASON = 'Please type one percentage from 0 to 100, for example 15.';

// Everyday short forms that Intl lacks, by currency code.
const SHORT_FORMS: Record<string, string[]> = {
  BDT: ['Tk', 'taka', 'takas', 'টাকা'],
  INR: ['Rs', 'rupee', 'rupees'],
  LKR: ['Rs', 'rupee', 'rupees'],
  NPR: ['Rs', 'rupee', 'rupees'],
  PKR: ['Rs', 'rupee', 'rupees'],
};

// Whatever stands before the number, the number, and whatever stands after it.
const AMOUNT = /^(?<before>\D*?)\s*(?<number>\d[\d,]*(?:\.\d+)?)\s*(?<after>\D*)$/u;
// No commas, groups of three, or groups of two ending in three (1,20,000).
const GROUPED =
  /^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})*,\d{3})(?:\.\d+)?$/;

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

/** Lower case, without the full stop of a short form such as "Tk.". */
function plainWord(word: string): string {
  return word.normalize().toLowerCase().replace(/(?<=[\p{L}\p{M}])\.$/u, '');
}

/** Every symbol, code and name that may stand next to an amount in this currency. */
function wordsFor(currency: string): Set<string> {
  const code = currency.toUpperCase();
  const words = [code, ...(SHORT_FORMS[code] ?? [])];
  for (const locale of ['en', 'bn']) {
    for (const currencyDisplay of ['symbol', 'narrowSymbol', 'name'] as const) {
      const format = new Intl.NumberFormat(locale, {
        style: 'currency', currency: code, currencyDisplay,
        // Without decimals, 1 gets the singular name.
        minimumFractionDigits: 0, maximumFractionDigits: 0,
      });
      // 1 and 2 give the singular and plural names.
      for (const amount of [1, 2]) {
        const word = format.formatToParts(amount).find((part) => part.type === 'currency')?.value;
        // A lone letter such as "K" or "L" is too easy to mean something else.
        if (!word || /^\p{L}$/u.test(word)) continue;
        words.push(word);
        // The last word of a name is the unit: "US dollars" gives "dollars".
        if (currencyDisplay === 'name') words.push(word.split(/\s/u).at(-1)!);
      }
    }
  }
  return new Set(words.map(plainWord));
}

let signs: Set<string> | undefined;

/** The symbols of all currencies that hold a currency sign, such as "$" or "HK$". */
function currencySigns(): Set<string> {
  signs ??= new Set(Intl.supportedValuesOf('currency')
    .flatMap((code) => [...wordsFor(code)])
    .filter((word) => /\p{Sc}/u.test(word)));
  return signs;
}

let names: Set<string> | undefined;

/** True for the sign, the name or the code of any currency. */
export function isMoneyWord(word: string): boolean {
  if (/\p{Sc}/u.test(word)) return true;
  const plain = plainWord(word);
  const codes = Intl.supportedValuesOf('currency');
  // In small letters, codes such as ALL and TRY are ordinary words.
  if (codes.includes(word)) return true;
  names ??= new Set(codes.flatMap((code) => [...wordsFor(code)].filter((one) => one !== code.toLowerCase())));
  // Bangla adds endings, as in টাকার.
  return names.has(plain) || (/\p{Script=Bengali}/u.test(plain)
    && [...names].some((name) => /\p{Script=Bengali}{3}/u.test(name) && plain.startsWith(name)));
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
  const { before = '', number = '', after = '' } = found;
  const known = wordsFor(currency);
  const unknown = [before, after]
    .map((word) => plainWord(word.trim()))
    .filter((word) => word !== '' && !known.has(word));
  const otherCurrency = unknown.some((word) => currencySigns().has(word));
  if (otherCurrency) {
    return {
      ok: false,
      reason: `That is a different currency. Please type the amount in ${currency.toUpperCase()}.`,
    };
  }
  if (unknown.length > 0 || !GROUPED.test(number)) return refused;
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

/** The codes of all currencies that go by this code, sign or name. "dollars" gives many. */
export function findCurrencies(text: string): string[] {
  const code = text.trim().toUpperCase();
  if (isCurrency(code)) return [code];
  const word = plainWord(text.trim());
  return Intl.supportedValuesOf('currency').filter((known) => wordsFor(known).has(word));
}

export function formatPercent(bp: number): string {
  return `${bp / 100}%`;
}

/** What break-even is worked out from, so that the owner can be shown the working. */
export function breakEvenParts(o: OfferNumbers): { profit: number; loss: number; keptBp: number } {
  return {
    profit: o.price - o.productCost - o.sellerDelivery,
    loss: o.returnCost + (o.resalable ? 0 : o.productCost),
    keptBp: 10000 - o.returnRateBp,
  };
}

/** The most that can be spent on ads per order without losing money. */
export function breakEven(o: OfferNumbers): number {
  const { profit, loss, keptBp } = breakEvenParts(o);
  return Math.floor((keptBp * profit - o.returnRateBp * loss) / 10000);
}
