import { describe, expect, test } from 'vitest';
import {
  breakEven, formatMoney, isCurrency, parseMoney, parsePercent, toAsciiDigits,
} from '../src/money.js';

const bag = { price: 100000, productCost: 45000, sellerDelivery: 8000,
  returnRateBp: 1500, returnCost: 13000, resalable: true };

describe('breakEven', () => {
  test('matches the spec example', () => expect(breakEven(bag)).toBe(38000));
  test('adds product cost when returns cannot be resold', () =>
    expect(breakEven({ ...bag, resalable: false })).toBe(31250));
  test('is negative when every order loses money', () =>
    expect(breakEven({ ...bag, productCost: 100000 })).toBeLessThan(0));
  test('handles every order returned', () =>
    expect(breakEven({ ...bag, returnRateBp: 10000 })).toBe(-13000));
  test('rounds down to whole minor units', () =>
    expect(breakEven({ ...bag, price: 100001 })).toBe(38000));
});

describe('parseMoney', () => {
  test.each([['1000', 100000], ['1,200', 120000], ['১,২০০', 120000],
    ['1,20,000', 12000000], ['৳500', 50000], ['1000 taka', 100000],
    ['99.50', 9950]])('parses %s', (text, minor) =>
    expect(parseMoney(text, 'BDT')).toEqual({ ok: true, minor }));

  test.each([['  Tk. 500 ', 50000], ['৫০০ টাকা', 50000], ['1,200,000', 120000000], ['0', 0]])('parses %s', (text, minor) =>
    expect(parseMoney(text, 'BDT')).toEqual({ ok: true, minor }));

  test.each(['500-600', 'about it', '', '-5', '1.000,50', '12.345', '5 or 6'])(
    'refuses %s', (text) => expect(parseMoney(text, 'BDT').ok).toBe(false));

  // Each of these would silently become the wrong number.
  test.each(['1,5', '12,34', '1,2000', '500k', '2 lakh', '5 thousand', '৫ হাজার',
    '15%', '15 percent', '~500', '500+', '99999999999999999'])(
    'refuses %s', (text) => expect(parseMoney(text, 'BDT').ok).toBe(false));

  // Only words known to belong to the currency may sit next to the number.
  test.each(['2 hazar', '2 hazaar', '2hazar', '2 হাজারটাকা', '২ হাজারের', '2 lk', '2 koti',
    '2k৳', '5L', '3 thousands', '5 mil', '5万', 'under 500', 'over 500', 'half 500',
    'minus 500', 'about 500', '0,500', '00,500', '.5', '৳.5', 'Rs 500', '500 dollars'])(
    'refuses %s', (text) => expect(parseMoney(text, 'BDT').ok).toBe(false));

  test.each([['৳500 taka', 'BDT'], ['bdt 500', 'BDT'], ['500 BDT', 'BDT'],
    ['500 Bangladeshi takas', 'BDT'], ['500 TAKA', 'BDT'], ['$500', 'USD'], ['US$500', 'USD'],
    ['500 US dollars', 'USD'], ['500 dollar', 'USD'], ['৫০০ ডলার', 'USD'],
    ['Rs. 500', 'INR'], ['₹500', 'INR']])('parses %s as %s', (text, currency) =>
    expect(parseMoney(text, currency)).toEqual({ ok: true, minor: 50000 }));

  test.each(['$500', '500€', 'US$5'])('names the expected currency for %s', (text) =>
    expect(parseMoney(text, 'BDT')).toEqual({
      ok: false, reason: 'That is a different currency. Please type the amount in BDT.',
    }));

  // A lone letter such as the kyat "K" is too easy to mean "thousand".
  test('refuses a one letter symbol', () => expect(parseMoney('2K', 'MMK').ok).toBe(false));

  test('uses the currency decimals', () => {
    expect(parseMoney('500', 'JPY')).toEqual({ ok: true, minor: 500 });
    expect(parseMoney('1.234', 'KWD')).toEqual({ ok: true, minor: 1234 });
    expect(parseMoney('500.5', 'JPY').ok).toBe(false);
  });

  test('says why in plain words', () =>
    expect(parseMoney('500-600', 'BDT')).toEqual({
      ok: false, reason: 'Please type one amount as a full number in digits, for example 1200.',
    }));
});

describe('parsePercent', () => {
  test.each([['15', 1500], ['১৫%', 1500], ['2.5%', 250], ['100', 10000], ['0', 0],
    ['15 percent', 1500]])('parses %s percent', (t, bp) =>
    expect(parsePercent(t)).toEqual({ ok: true, bp }));
  test('refuses more than 100 percent', () => expect(parsePercent('120').ok).toBe(false));
  test.each(['', '-5', '10-15', 'about 15', '2.555', '1,5'])('refuses %s', (t) =>
    expect(parsePercent(t).ok).toBe(false));
});

test('toAsciiDigits changes digits from any script and nothing else', () => {
  expect(toAsciiDigits('০১২৩৪৫৬৭৮৯ টাকা')).toBe('0123456789 টাকা');
  expect(toAsciiDigits('٤٥ and ९')).toBe('45 and 9');
});

describe('formatMoney', () => {
  // Intl puts a non-breaking space between code and number.
  const plain = (s: string) => s.replace(/\u00a0/g, ' ');
  // Only words known to belong to the currency may sit next to the number.
  test.each(['2 hazar', '2 hazaar', '2hazar', '2 হাজারটাকা', '২ হাজারের', '2 lk', '2 koti',
    '2k৳', '5L', '3 thousands', '5 mil', '5万', 'under 500', 'over 500', 'half 500',
    'minus 500', 'about 500', '0,500', '00,500', '.5', '৳.5', 'Rs 500', '500 dollars'])(
    'refuses %s', (text) => expect(parseMoney(text, 'BDT').ok).toBe(false));

  test.each([['৳500 taka', 'BDT'], ['bdt 500', 'BDT'], ['500 BDT', 'BDT'],
    ['500 Bangladeshi takas', 'BDT'], ['500 TAKA', 'BDT'], ['$500', 'USD'], ['US$500', 'USD'],
    ['500 US dollars', 'USD'], ['500 dollar', 'USD'], ['৫০০ ডলার', 'USD'],
    ['Rs. 500', 'INR'], ['₹500', 'INR']])('parses %s as %s', (text, currency) =>
    expect(parseMoney(text, currency)).toEqual({ ok: true, minor: 50000 }));

  test.each(['$500', '500€', 'US$5'])('names the expected currency for %s', (text) =>
    expect(parseMoney(text, 'BDT')).toEqual({
      ok: false, reason: 'That is a different currency. Please type the amount in BDT.',
    }));

  // A lone letter such as the kyat "K" is too easy to mean "thousand".
  test('refuses a one letter symbol', () => expect(parseMoney('2K', 'MMK').ok).toBe(false));

  test('uses the currency decimals', () => {
    expect(plain(formatMoney(123450, 'BDT'))).toBe('BDT 1,234.50');
    expect(plain(formatMoney(500, 'JPY'))).toBe('¥500');
  });
  test('keeps the minus sign', () =>
    expect(plain(formatMoney(-13000, 'BDT'))).toBe('-BDT 130.00'));
});

test('isCurrency knows real codes only', () => {
  expect(isCurrency('BDT')).toBe(true);
  expect(isCurrency('usd')).toBe(true);
  expect(isCurrency('taka')).toBe(false);
  expect(isCurrency('ZZZ')).toBe(false);
  expect(isCurrency('')).toBe(false);
});
