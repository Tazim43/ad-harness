import { beforeAll, describe, expect, test } from 'vitest';
import { checkAd, checkCaption, checkSet, type CheckContext } from '../src/checks.js';
import type { Fact } from '../src/facts.js';
import { loadPlaybooks } from '../src/playbooks.js';
import type { Ad, Issue, Language } from '../src/steps/ads.js';
import type { Caption } from '../src/steps/captions.js';
import { problemsBlock } from '../src/steps/prompt-parts.js';
import type { Stage } from '../src/structure.js';

const fact = (key: string, text: string, more: Partial<Fact> = {}): Fact =>
  ({ key, label: key.replace(/:\d+$/, ''), text, source: 'you', ...more });
const FACTS = [
  fact('product', 'Leather bag'), fact('currency', 'BDT'),
  fact('price', 'BDT 1,000.00', { value: 100000 }),
  fact('productCost', 'BDT 450.00', { value: 45000 }),
  fact('extra:1', '10% off this week'),
];

let ctx: CheckContext;
beforeAll(async () => {
  ctx = { facts: FACTS, playbooks: await loadPlaybooks('playbooks'), languages: ['english'],
    callToActions: ['Send message'], year: 2027 };
});
const withFacts = (...extra: Fact[]): CheckContext => ({ ...ctx, facts: [...FACTS, ...extra] });

const adWith = (primaryText: string, factsUsed: string[] = [], more: Partial<Ad> = {}): Ad => ({
  id: 'test-1', stage: 'test', customerType: 'Office workers', angle: 'Saves time',
  copy: [{ language: 'english', primaryText, headline: 'A bag for work' }],
  callToAction: 'Send message', scene: 'A desk, 4:5.', factsUsed, ...more,
});
const copyOf = (language: Language, primaryText: string, headline: string) =>
  adWith('', [], { copy: [{ language, primaryText, headline }] });
const captionWith = (more: Partial<Caption['versions'][number]> = {}, factsUsed: string[] = []): Caption => ({
  adId: 'test-1', factsUsed,
  versions: [{ language: 'english', opening: 'Heading to work?', body: 'A bag that is easy to carry.',
    callToAction: 'Message us.', hashtags: ['#bag'], ...more }],
});
const names = (issues: Issue[]) => issues.map(({ rule }) => rule);
const rules = (ad: Ad, context = ctx) => names(checkAd(ad, context));
const captionRules = (caption: Caption, context = ctx) => names(checkCaption(caption, context));
const bangla = (): CheckContext => ({ ...ctx, languages: ['bangla'] });
const banglaAdWith = (text: string) => copyOf('bangla', text, 'অফিসের ব্যাগ');

test('a good ad and a good caption have no issues', () => {
  expect(checkAd(adWith('Carry everything to work.', ['price']), ctx)).toEqual([]);
  expect(checkCaption(captionWith(), ctx)).toEqual([]);
});

describe('numbers', () => {
  test.each(['Only 1000 taka', 'মাত্র ১০০০ টাকা', 'Now 1,000', '৳১,০০০', 'Tk1000', '1000tk only',
    '1000.00 taka', '1k taka', '১ হাজার টাকা', '1️⃣0️⃣0️⃣0️⃣ taka', '1000/-'])('allows %s', (t) =>
    expect(rules(adWith(t))).not.toContain('number'));
  test.each(['Only 900 taka', 'মাত্র ৯০০ টাকা', 'Costs us 450', 'Tk900', '৳৯০০', '900-1000 taka',
    '1000–1200 taka', '1000.50 taka', '100000 taka', '10 taka', '1000% better', '20% off', '২০% ছাড়',
    '20 percent', '২০ শতাংশ', '5-10% off', '1 lakh taka', '#1 bag', '#50% off', '½ price'])('catches %s', (t) =>
    expect(rules(adWith(t))).toContain('number'));

  test.each([
    ['1,20,000 taka', '120000'], ['120000 taka', '১,২০,০০০'], ['1.2 lakh', '120,000'],
    ['5-10% off', '5% off'], ['5-10% off', '5 to 10 percent off'], ['Sizes 38,39,40', 'Size 39'],
    ['0.5 litre', '0.50 litre'], ['2-3 thousand sold', '2000 sold'],
    ['1000000 sold', '১ মিলিয়ন'], ['1200 taka', '১২শ টাকা'],
  ])('the fact "%s" allows "%s"', (known, t) =>
    expect(rules(adWith(t), withFacts(fact('extra:2', known)))).not.toContain('number'));

  test.each([
    ['5 pockets', 'Only 5k taka'], ['5 pockets', '5% off'], ['10% off', '10 pieces left'],
    ['1,200 sold', '200 sold'],
  ])('the fact "%s" does not allow "%s"', (known, t) =>
    expect(rules(adWith(t), withFacts(fact('extra:2', known)))).toContain('number'));

  test('"5 শার্ট" is five shirts, not five hundred', () =>
    expect(rules(adWith('৫ শার্ট'), withFacts(fact('extra:2', '5 shirts')))).not.toContain('number'));

  test('reads the value of a money fact, in whole units', () => {
    const only = { ...ctx, facts: [fact('currency', 'BDT'), fact('price', 'see value', { value: 100000 })] };
    expect(rules(adWith('1000 taka'), only)).not.toContain('number');
    expect(rules(adWith('100000 taka'), only)).toContain('number');
  });

  test.each([
    ['a label', fact('extra:2', 'Yes', { label: 'Your supplier takes 777. Is that right?' })],
    ['a private answer', fact('extra:2', '777', { private: true })],
    ['a web page', fact('extra:2', '777', { source: 'web' })],
    ['an estimate', fact('extra:2', '777', { source: 'estimate' })],
  ])('a number in %s is not allowed', (_, known) =>
    expect(rules(adWith('Only 777'), withFacts(known))).toContain('number'));

  test('digits in the product name are fine, also in a hashtag', () => {
    const context = { ...ctx, facts: [fact('product', 'iPhone 15 case')] };
    expect(rules(adWith('A case for your iPhone 15 #iPhone15case'), context)).toEqual([]);
    expect(captionRules(captionWith({ hashtags: ['#iPhone15case'] }), context)).toEqual([]);
  });

  test.each(['#50off', '#900taka', '#50PercentOff', '#৯০০টাকা', '#top10', '#2000taka', '#2000off',
    '#Tk2000', '#save2000', '#2000percent', '#২০০০টাকা', '#ছাড়২০০০', '#1850bag', '#20271bag',
    '#2000_taka', '#eid2000% off', '#only2000',
    '#মূল্য১৯৯৯', '#দামে১৯৯৯', '#ছাড়ে২০০০', '#sale2000', '#cost1999', '#2000dollars', '#since1998',
    '#eid2026', '#eid2029', '#2027k', '#eid2027% off', '#20270'])(
    'catches an unknown number in the hashtag %s', (tag) => {
      expect(rules(adWith(`A bag ${tag}`))).toContain('number');
      expect(captionRules(captionWith({ hashtags: [tag] }))).toContain('number');
    });
  test.each(['#eid2027', '#ঈদ২০২৭', '#2027office', '#2027underarm', '#eid2028', '#১০০০টাকা', '#1000taka'])(
    'allows this year, the next one or a known number in the hashtag %s', (tag) =>
      expect(captionRules(captionWith({ hashtags: [tag] }))).toEqual([]));
  test('a year outside a hashtag needs a fact', () =>
    expect(rules(adWith('New in 2027'))).toContain('number'));

  test.each(['1 000 taka', '1\u00a0000 taka', '১ ০০০ টাকা', 'Only 1 000, free delivery',
    '১ ০০০, এখনই', 'Tk.1 000'])('reads %j as 1000', (t) =>
    expect(rules(adWith(t))).not.toContain('number'));
  test.each([
    ['1200 taka', '১ হাজার ২০০ টাকা'], ['1200 taka', '1 200 taka'], ['120500', '1 lakh 20 thousand 5 hundred'],
    ['১ হাজার ৫০', '1050'], ['iPhone 15 256 GB', 'iPhone 15'], ['2 bags, 100% cotton', '2 100% cotton bags'],
  ])('the fact "%s" allows the spaced number in "%s"', (known, t) =>
    expect(rules(adWith(t), withFacts(fact('extra:2', known)))).not.toContain('number'));
  test.each(['১ হাজার ২০০ টাকা', '1 200 taka', 'Only 1 200, order now'])(
    'does not read "%s" as two numbers that are both known', (t) =>
      expect(rules(adWith(t), withFacts(fact('extra:2', '1 bag, 200 sold')))).toContain('number'));

  test('checks the headline and every part of a caption, but not the scene', () => {
    expect(rules(copyOf('english', 'A bag', 'Now 900'))).toContain('number');
    for (const part of ['opening', 'body', 'callToAction'] as const) {
      expect(captionRules(captionWith({ [part]: 'Now 900' }))).toContain('number');
    }
    expect(captionRules(captionWith({ hashtags: ['#only 900 taka'] }))).toContain('number');
  });
});

describe('claim words', () => {
  test('allows a discount the user gave', () =>
    expect(rules(adWith('10% off this week', ['extra:1']))).toEqual([]));
  test('needs the fact to be listed', () =>
    expect(rules(adWith('10% off this week'))).toEqual(['claim_words']));
  test('catches an invented discount', () =>
    expect(rules(adWith('Big discount, ছাড় চলছে'))).toContain('claim_words'));
  test('never allows a sales promise', () => {
    expect(rules(adWith('you will get orders', ['extra:1']))).toContain('claim_words');
    expect(rules(adWith('you will get orders', ['extra:2']),
      withFacts(fact('extra:2', 'you will get orders')))).toContain('claim_words');
  });

  test.each(['HALF  PRICE', 'half-price', '10%off', 'ছাড়!', '(ছাড়)', '\u09b9\u09be\u0981, \u099b\u09be\u09dc', '#FlashSale', '#limited_stock',
    'Limited\nstock', 'ছাড়\u200c চলছে'])('catches %j', (t) =>
    expect(rules(adWith(t))).toContain('claim_words'));
  test.each(['ঝামেলা ছাড়াই', 'discountenance', '15 star hotel', 'warrantyless'])(
    'does not match inside another word: %s', (t) =>
      expect(rules(adWith(t))).not.toContain('claim_words'));

  test.each(['#flashsale', '#specialoffer', '#limitedstock', '#moneyback', '#বিশেষঅফার', '#50discount',
    '#discount50', '#flashsale2027', '#EidFlashSale', '#50PercentOff', '#৫০ছাড়', '২০০টাকা ছাড়ে'])(
    'catches the joined words in %s', (tag) =>
      expect(rules(adWith(`A bag ${tag}`))).toContain('claim_words'));
  test.each(['#15star', '#limitedstockholm', '#ঝামেলাছাড়াই', 'flashsale'])(
    'does not match %s', (tag) => expect(rules(adWith(`A bag ${tag}`))).not.toContain('claim_words'));

  test.each(['বিশাল ছাড়ে', 'ছাড়টি', 'ছাড়সহ', 'ডিসকাউন্টসহ', 'ঈদ অফার', 'অর্ধেক দাম', 'অর্ধেক মূল্যে',
    'সীমিত সময়ের জন্য', 'for a limited time', 'ওয়ারান্টি', 'গ্যারান্টী', 'warranty', 'big sale',
    'mega sale', 'eid sale', '200 taka off', 'half the price', 'stock is limited'])(
    'the playbook lists "%s"', (t) => expect(rules(adWith(t))).toContain('claim_words'));
  test.each(['Hurry, order now', 'Today only', 'Only today', 'They are selling out', 'The sale ends Friday', 'শুধু আজ', 'শুধু আজই',
    'শুধু আজকে', 'শুধু আজকের অফার'])('time pressure without a fact is found: %s', (t) => {
    const found = checkAd(adWith(t), withFacts()).filter(({ rule }) => rule === 'claim_words');
    expect(found).not.toEqual([]);
  });

  test.each(['বাইরে যাওয়ার আগে ঝামেলা ছাড়ে না?', 'Now on sale', 'Show it off'])(
    'ordinary words are no claim: %s', (t) => expect(rules(adWith(t))).not.toContain('claim_words'));
  test.each(['7 day warranty', '৭ দিনের ওয়ারেন্টি', '৭ দিনের ওয়ারান্টি', '৭ দিনের গ্যারান্টী'])(
    'a warranty of the owner passes in any spelling: %s', (known) => {
      const context = withFacts(fact('extra:2', known));
      for (const t of ['7 day warranty', '৭ দিনের ওয়ারেন্টি', '৭ দিনের ওয়ারান্টি']) {
        expect(rules(adWith(t, ['extra:2']), context).filter((rule) => rule !== 'language')).toEqual([]);
      }
    });

  test.each([
    ['another kind', fact('extra:2', '7 day warranty')],
    ['a private fact', fact('extra:2', 'discount from my supplier', { private: true })],
    ['the photo', fact('extra:2', 'A discount sticker', { source: 'photo' })],
    ['only the question', fact('extra:2', 'No', { label: 'Any discount?' })],
  ])('is not supported by %s', (_, known) =>
    expect(rules(adWith('A discount', ['extra:2']), withFacts(known))).toContain('claim_words'));

  test('checks headlines, captions and hashtags', () => {
    expect(rules(copyOf('english', 'A bag', 'Flash sale'))).toContain('claim_words');
    expect(captionRules(captionWith({ body: 'Selling fast.' }))).toContain('claim_words');
    expect(captionRules(captionWith({ hashtags: ['#discount'] }))).toContain('claim_words');
  });
});

describe('length', () => {
  test('counts what a reader sees as one character', () => {
    const { primaryText, headline } = ctx.playbooks.limits;
    const text = 'কি'.repeat(primaryText);
    expect(text.length).toBeGreaterThan(primaryText);
    expect(checkAd(copyOf('bangla', text, 'কি'.repeat(headline)), bangla())).toEqual([]);
    expect(names(checkAd(copyOf('bangla', `${text}কি`, 'কি'.repeat(headline + 1)), bangla())))
      .toEqual(['length', 'length']);
  });
  test('the limit of a caption covers all its parts together', () => {
    const part = 'a'.repeat(ctx.playbooks.limits.caption / 4);
    expect(captionRules(captionWith({ opening: part, body: part, callToAction: part }))).toEqual([]);
    expect(captionRules(captionWith(
      { opening: part, body: part, callToAction: part, hashtags: [`#${part}`] }))).toEqual(['length']);
  });
});

describe('language', () => {
  test('catches English text in a Bangla copy', () =>
    expect(rules(banglaAdWith('Buy this bag today'))).toContain('language'));
  test.each([
    ['an English headline', copyOf('bangla', 'অফিসের সব জিনিস এক ব্যাগে নিয়ে যান, কোনো ঝামেলা নেই', 'Buy it today')],
    ['mostly English', banglaAdWith('Carry your laptop and papers to work আজই')],
  ])('catches %s in a Bangla ad', (_, ad) => expect(rules(ad, bangla())).toEqual(['language']));
  test('catches Bangla text in an English copy', () =>
    expect(rules(adWith('অফিসের ব্যাগ'))).toEqual(['language']));
  test.each([
    banglaAdWith('WhatsApp-এ অর্ডার করুন'), copyOf('bangla', 'অফিসের ব্যাগ দেখুন', 'Leather bag'),
    copyOf('bangla', 'Aarong-এর ব্যাগ দেখুন', 'Aarong'),
  ])('allows a name in the other script %#', (ad) =>
    expect(rules(ad, { ...bangla(), facts: [...FACTS, fact('extra:2', 'The brand is Aarong')] })).toEqual([]));
  test.each(['❤️', '1️⃣0️⃣0️⃣0️⃣', '👩‍💻', 'ℹ️'])('an emoji is in no language: %s', (emoji) => {
    expect(rules(copyOf('bangla', 'অফিসের ব্যাগ', emoji), bangla())).toEqual([]);
    expect(rules(copyOf('english', 'A bag for work', emoji))).toEqual([]);
  });
  test('catches a missing version and a version nobody asked for', () => {
    expect(rules(adWith('A bag'), { ...ctx, languages: ['bangla', 'english'] })).toEqual(['language']);
    expect(rules(banglaAdWith('অফিসের ব্যাগ'))).toEqual(['language', 'language']);
  });
  test('catches the wrong language in a caption, but allows hashtags', () => {
    const version = { language: 'bangla' as const, opening: 'অফিসে যাচ্ছেন?', body: 'সব জিনিস আঁটে।',
      callToAction: 'ইনবক্সে জানান।', hashtags: ['#leatherbag', '#officestyle', '#handbagsforwork'] };
    expect(captionRules(captionWith(version), bangla())).toEqual([]);
    expect(captionRules(captionWith({ ...version, body: 'It fits all.' }), bangla())).toEqual(['language']);
  });
});

test('catches a button that is not allowed', () =>
  expect(rules(adWith('A bag', [], { callToAction: 'Shop now' }))).toEqual(['call_to_action']));

test('catches unknown and private facts without naming them', () => {
  expect(names(checkCaption(captionWith({}, ['extra:9']), ctx))).toEqual(['unknown_fact']);
  const issues = checkAd(adWith('A bag', ['productCost']), ctx);
  expect(names(issues)).toEqual(['unknown_fact']);
  expect(issues[0]!.detail).not.toMatch(/productCost|cost|450/i);
});

test('details quote the text and never another number', () => {
  const [issue] = checkAd(banglaAdWith('মাত্র ৯০০ টাকা'), bangla());
  expect(issue).toMatchObject({ adId: 'test-1', part: 'ad', rule: 'number' });
  expect(issue!.detail).toContain('"৯০০"');
  expect(issue!.detail).not.toMatch(/450|1,?000/);
});

describe('checkSet', () => {
  const stage = (name: Stage['name'], newAds: number): Stage =>
    ({ name, newAds, budget: 1, days: 1, dailyBudget: 1, winnerSlots: 0 });
  const stages = [stage('test', 2)];
  let next = 0;
  const angle = (text: string, name: Stage['name'] = 'test') =>
    adWith('A bag', [], { id: `${name}-${next += 1}`, stage: name, angle: text });

  test('catches the same angle with different spacing', () =>
    expect(checkSet([angle('Saves time'), angle(' saves  TIME ')], stages)
      .map((i) => i.rule)).toContain('same_angle'));
  test('blames only the later ad, also in another stage', () => {
    const [one, two] = [angle('Saves time'), angle('Saves time', 'scale')];
    const issues = checkSet([one, two], [stage('test', 1), stage('scale', 1)]);
    expect(issues.map(({ adId, rule }) => [adId, rule])).toEqual([[two.id, 'same_angle']]);
  });
  test('catches too few, too many and ads of no stage', () => {
    expect(checkSet([angle('a'), angle('b')], stages)).toEqual([]);
    expect(names(checkSet([angle('a')], stages))).toEqual(['count']);
    expect(names(checkSet([angle('a'), angle('b'), angle('c')], stages))).toEqual(['count']);
    expect(names(checkSet([angle('a'), angle('b'), angle('c', 'warm')], stages))).toEqual(['count']);
  });
});

test('each issue has wording for the owner, which the writer is not given', () => {
  const issues = checkAd(adWith('Only 900 taka', ['extra:9'], { callToAction: 'Shop now' }), ctx);
  expect(issues.map(({ forOwner }) => Boolean(forOwner))).toEqual([true, true, true]);
  const told = problemsBlock(issues);
  for (const { detail, forOwner } of issues) {
    expect(told).toContain(JSON.stringify(detail).slice(1, -1));
    expect(told).not.toContain(JSON.stringify(forOwner).slice(1, -1));
  }
});
