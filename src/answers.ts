import { dateInWords, readDate } from './dates.js';
import { getFact, type CoreKey, type Fact, type Source } from './facts.js';
import { findCurrencies, formatMoney, formatPercent, parseMoney, parsePercent, toAsciiDigits } from './money.js';
import type { Channel, Goal } from './playbooks.js';
import type { Language } from './steps/ads.js';

/** `note` tells the owner how a typed answer was read. */
export type AnswerResult = { ok: true; fact: Fact; note?: string } | { ok: false; reason: string };

interface Field {
  label: string;
  kind: 'text' | 'currency' | 'money' | 'percent' | 'count' | 'choice' | 'photo' | 'date' | 'perWeek';
  /** Used when the model has no better wording. */
  question: string;
  why: string;
  /** Always shown with the question, so that the answer means what the sums expect. */
  hint?: string;
  aboveZero?: boolean;
  /** The code that is stored, and the words the user sees. */
  choices?: Record<string, string>;
}

const IN_ADS = 'Your answer may be used in the ads.';
const CHANNELS: Record<Channel, string> = {
  messenger: 'Messenger', whatsapp: 'WhatsApp', instagram: 'Instagram messages',
  website: 'A website', phone: 'Phone calls',
};
const GOALS: Record<Goal, string> = {
  orders: 'Get orders', messages: 'Get people to message or call', awareness: 'Make the shop known',
};

export const LANGUAGE_NAMES: Record<Language, string> = { bangla: 'Bangla', english: 'English' };

export const FIELDS: Record<CoreKey, Field> = {
  product: {
    label: 'Product', kind: 'text', hint: IN_ADS,
    question: 'What is the product, in a few words?',
    why: 'Everything in the plan is built around it.',
  },
  photo: {
    label: 'Product photo', kind: 'photo',
    question: 'Where is your product photo?',
    why: 'The image prompts are written to fit your real photo.',
    hint: 'Drag the photo into this window, or type where it is. JPG, PNG or WebP.',
  },
  currency: {
    label: 'Currency', kind: 'currency',
    question: 'Which currency do you sell in?',
    why: 'I need it to read your amounts correctly.',
    hint: 'Type its name or three-letter code.',
  },
  price: {
    label: 'Price', kind: 'money', aboveZero: true,
    question: 'What does the customer pay for the product?',
    why: 'This sets how much you can spend to win one order.',
    hint: 'For one order, without the delivery charge.',
  },
  productCost: {
    label: 'Product cost', kind: 'money',
    question: 'What does the product cost you, to buy or to make?',
    why: 'This shows what is left to pay for ads. It is never shown in an ad.',
    hint: 'For one order, without delivery.',
  },
  margin: {
    label: 'Left from each sale', kind: 'money',
    question: 'How much is left from one sale after you pay for the product?',
    why: 'This shows what is left to pay for ads. It is never shown in an ad.',
    hint: 'An amount, not a percentage, before delivery and ads.',
  },
  budget: {
    label: 'Total budget for the whole campaign', kind: 'money', aboveZero: true,
    question: 'How much can you spend on ads?',
    why: 'This decides how many ads can be tested fairly.',
    hint: 'The total for the whole campaign, not per day.',
  },
  deliveryPaidBy: {
    label: 'Who pays for delivery', kind: 'choice',
    question: 'Who pays for delivery?',
    why: 'This changes what you keep from each order, and what the ads can say.',
    choices: { customer: 'The customer pays', seller: 'I pay' },
  },
  deliveryCost: {
    label: 'Delivery cost', kind: 'money',
    question: 'What does it cost to deliver one order?',
    why: 'Delivery can take a large part of what is left from a sale.',
    hint: 'For one order. Use the usual amount if it changes by area.',
  },
  returnRate: {
    label: 'Orders returned or refused', kind: 'percent',
    question: 'Out of 100 orders, how many are returned or refused?',
    why: 'Each returned order costs money, so it lowers what you can spend on ads.',
    hint: 'A number from 0 to 100.',
  },
  returnCost: {
    label: 'Cost of one returned order', kind: 'money',
    question: 'When an order comes back, what does it cost you?',
    why: 'This is taken off what you can spend on ads.',
    hint: 'For one order: delivery there, delivery back and anything else, without the product itself.',
  },
  resalable: {
    label: 'Returned products can be sold again', kind: 'choice',
    question: 'Can you sell a returned product again?',
    why: 'If not, each return also costs you the product.',
    choices: { yes: 'Yes', no: 'No' },
  },
  goal: {
    label: 'Goal', kind: 'choice',
    question: 'What should this campaign do first of all?',
    why: 'This decides what to choose in Ads Manager.',
    choices: GOALS,
  },
  location: {
    label: 'Where the buyers are', kind: 'text', hint: `Place names only. ${IN_ADS}`,
    question: 'Which places can you sell to?',
    why: 'The ads should only reach people you can deliver to.',
  },
  channel: {
    label: 'Where people order', kind: 'choice',
    question: 'Where do you want people to order?',
    why: 'This decides the button on the ads and where it leads.',
    choices: CHANNELS,
  },
  adLanguage: {
    label: 'Language of the ads', kind: 'choice',
    question: 'Which language should the ads use?',
    why: 'The ads should sound the way your customers speak.',
    choices: { ...LANGUAGE_NAMES, both: 'Both' },
  },
  pastSpend: {
    label: 'Spent on past ads', kind: 'money',
    question: 'How much did you spend on past ads for this product?',
    why: 'Your own results are a better guide than any estimate.',
    hint: 'The total. Type 0 if you have not run any.',
  },
  pastOrders: {
    label: 'Orders from past ads', kind: 'count',
    question: 'How many orders did those past ads bring?',
    why: 'Your own results are a better guide than any estimate.',
    hint: 'The total for the same ads as the spending.',
  },
  costCeiling: {
    label: 'Most you expect to pay in ads for one order', kind: 'money', aboveZero: true,
    question: 'What is the most you expect to pay in ads to get one order?',
    why: 'Without past results, I need a starting figure for the plan.',
    hint: 'For one order.',
  },
  startDate: {
    label: 'Start date of the ads', kind: 'date',
    question: 'When should the ads start?',
    why: 'The calendar counts its days from here.',
    hint: 'Type a date such as 15/3 or 15 March, with the day first, or "today" or "tomorrow".',
  },
  postsPerWeek: {
    label: 'Normal posts a week', kind: 'perWeek',
    question: 'How many normal posts, not ads, can you manage each week?',
    why: 'The calendar spreads them over the days. The captions of your ads are used first.',
    hint: 'A number from 0 to 7. Type 0 if you want no normal posts.',
  },
};

/** What the amount means when the customer pays. It is no cost of the shop then, and the ads may say it. */
const DELIVERY_CHARGE: Field = {
  label: 'Delivery charge the customer pays', kind: 'money',
  question: 'What do you charge the customer for delivery?',
  why: 'Buyers ask about it, and the ads may say it.',
  hint: 'For one order. Use the usual amount if it changes by area.',
};

/** The field as it fits what is known. Only the delivery amount depends on another answer. */
export const fieldFor = (key: CoreKey, facts: Fact[]): Field =>
  (key === 'deliveryCost' && getFact(facts, 'deliveryPaidBy')?.text === 'customer' ? DELIVERY_CHARGE : FIELDS[key]);

const LONGEST_TEXT = 200;

const currencyName = (code: string) =>
  `${new Intl.DisplayNames('en', { type: 'currency' }).of(code)} (${code})`;

/** What must be known before this can be asked or read. */
export function neededBefore(key: CoreKey): CoreKey[] {
  if (key === 'productCost' || key === 'margin') return ['currency', 'price'];
  if (key === 'deliveryCost') return ['currency', 'deliveryPaidBy'];
  if (key === 'pastOrders') return ['currency', 'pastSpend'];
  return FIELDS[key].kind === 'money' ? ['currency'] : [];
}

/**
 * Reads one typed answer or choice code. The photo is handled by the plan store instead. Only a date
 * needs `today`, the owner's own date.
 */
export function readAnswer(
  key: CoreKey, typed: string, facts: Fact[], source: Source = 'you', today?: string,
): AnswerResult {
  const field = fieldFor(key, facts);
  const refuse = (reason: string): AnswerResult => ({ ok: false, reason });
  const accept = (text: string, value?: number, note?: string): AnswerResult => ({
    ok: true,
    // What the owner expects to pay is never more than an estimate.
    fact: { key, label: field.label, text, source: key === 'costCeiling' ? 'estimate' : source, ...(value !== undefined && { value }) },
    ...(note !== undefined && { note }),
  });
  const text = typed.trim();
  switch (field.kind) {
    case 'text':
      if (text === '') return refuse('Please type a short answer.');
      return text.length > LONGEST_TEXT
        ? refuse('That is a little long. Please say it in one short line.') : accept(text);
    case 'currency': {
      const codes = findCurrencies(text);
      if (codes.length === 1) return accept(codes[0]!);
      if (codes.length === 0) {
        return refuse('I do not know that currency. Please type its three-letter code.');
      }
      const few = codes.length <= 6 ? `: ${codes.map(currencyName).join(', ')}` : '';
      return refuse(`More than one currency goes by that name${few}. Please type its three-letter code.`);
    }
    case 'money': {
      const currency = getFact(facts, 'currency')?.text;
      if (!currency) return refuse('Please tell me the currency first.');
      const money = parseMoney(text, currency);
      if (!money.ok) return refuse(money.reason);
      if (field.aboveZero && money.minor === 0) return refuse('This must be more than zero.');
      if (key === 'margin') {
        const price = getFact(facts, 'price')?.value;
        if (price === undefined) return refuse('Please tell me the price first.');
        if (money.minor > price) return refuse('This cannot be more than the price.');
      }
      return accept(formatMoney(money.minor, currency), money.minor);
    }
    case 'percent': {
      const percent = parsePercent(text);
      return percent.ok ? accept(formatPercent(percent.bp), percent.bp) : refuse(percent.reason);
    }
    case 'count': {
      const digits = toAsciiDigits(text).replaceAll(',', '');
      const count = Number(digits);
      return /^\d+$/.test(digits) && Number.isSafeInteger(count)
        ? accept(String(count), count)
        : refuse('Please type one whole number, for example 12.');
    }
    case 'perWeek': {
      const count = toAsciiDigits(text);
      return /^[0-7]$/.test(count) ? accept(count, Number(count))
        : refuse('Please type one whole number from 0 to 7. The plan has at most one normal post a day.');
    }
    case 'date': {
      if (today === undefined) throw new Error('A date cannot be read without the date of today.');
      const read = readDate(text, today);
      return read.ok ? accept(read.date, undefined, read.note) : refuse(read.reason);
    }
    case 'choice':
      return Object.hasOwn(field.choices!, text)
        ? accept(text) : refuse('Please choose one of the options.');
    case 'photo':
      return refuse('Please add the photo file.');
  }
}

/** The answer in plain words, also for a choice or a date, which is stored as a code. */
export function answerText(fact: Fact): string {
  const field = (FIELDS as Record<string, Field | undefined>)[fact.key];
  return field?.kind === 'date' ? dateInWords(fact.text) : field?.choices?.[fact.text] ?? fact.text;
}

/** To be shown after an answer that did not come from the owner. */
export const sourceMark = ({ source }: Fact) =>
  (source === 'estimate' ? ' (estimate)' : source === 'suggested' ? ' (my suggestion)' : '');

/** One line for the user, with plain words in place of stored codes. */
export function describeFact(fact: Fact): string {
  const shown = fact.key === 'currency' ? currencyName(fact.text) : answerText(fact);
  return `${fact.label}: ${shown}`;
}

const wordSet = (...words: string[]) => new Set(words.map((word) => word.normalize()));
const SKIP = wordSet(
  'skip', 'skip it', 'skip this', 'idk', 'i dont know', 'i do not know', 'dont know', 'no idea',
  'i have no idea', 'not sure', 'im not sure', 'i am not sure',
  'স্কিপ', 'জানি না', 'জানিনা', 'আমি জানি না', 'আমি জানিনা', 'নিশ্চিত না', 'বাদ দিন', 'বাদ দাও');
const ENOUGH = wordSet(
  'enough', 'thats enough', 'that is enough', 'enough questions', 'no more questions', 'stop',
  'stop asking', 'যথেষ্ট', 'আর না', 'আর প্রশ্ন না', 'থামুন', 'থামো');
const ALL = wordSet('all', 'yes', 'সব', 'হ্যাঁ');
const NONE = wordSet('none', 'no', 'কোনোটা না', 'না');

export type Command = 'skip' | 'enough';

/** Tells an answer from a request to skip the question or to end the questions. */
export function commandIn(typed: string): Command | undefined {
  // Only the whole answer counts, so these words can still be part of a real one.
  const plain = typed.normalize().toLowerCase().replace(/["'“”‘’]/gu, '')
    .replace(/\s+/gu, ' ').trim().replace(/[\s.,!?।…]+$/u, '');
  if (SKIP.has(plain)) return 'skip';
  return ENOUGH.has(plain) ? 'enough' : undefined;
}

/** Reads "all", "none" or "1, 3" as positions from 0. Anything else is undefined. */
export function readPicks(typed: string, count: number): number[] | undefined {
  const plain = toAsciiDigits(typed.normalize()).trim().toLowerCase().replace(/[.।]$/u, '');
  if (ALL.has(plain)) return [...Array(count).keys()];
  if (NONE.has(plain)) return [];
  // Strict, because "1 is wrong" must not be read as "1 is right".
  if (!/^\d+(?:(?:\s*,\s*|\s+|\s*and\s*)\d+)*$/.test(plain)) return undefined;
  const picks = plain.match(/\d+/g)!.map((number) => Number(number) - 1);
  return picks.every((pick) => pick >= 0 && pick < count) ? picks : undefined;
}
