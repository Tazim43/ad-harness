import { describe, expect, test } from 'vitest';
import {
  CORE_KEYS, getFact, marginConflict, missingRequired, offerNumbers, publicFacts, setFact,
  type Fact, type Source,
} from '../src/facts.js';

function fact(key: string, value?: number, text = String(value ?? 'x'), source: Source = 'you'): Fact {
  return { key, label: key.replace(/:\d+$/, ''), text, source, ...(value !== undefined && { value }) };
}

const offer = [
  fact('price', 100000), fact('productCost', 45000), fact('deliveryPaidBy', undefined, 'seller'),
  fact('deliveryCost', 8000), fact('returnRate', 1500), fact('returnCost', 13000),
];
const without = (...keys: string[]) => offer.filter((f) => !keys.includes(f.key));

describe('setFact and getFact', () => {
  test('adds a fact, then replaces it in place without changing the old list', () => {
    const first = setFact(setFact([], fact('price', 1)), fact('budget', 2));
    const second = setFact(first, fact('price', 3));
    expect(second.map((f) => f.key)).toEqual(['price', 'budget']);
    expect(getFact(second, 'price')?.value).toBe(3);
    expect(getFact(first, 'price')?.value).toBe(1);
    expect(getFact(second, 'extra:1')).toBeUndefined();
  });
});

describe('missingRequired', () => {
  const optional = ['margin', 'resalable', 'goal', 'pastSpend', 'pastOrders', 'costCeiling',
    'startDate', 'postsPerWeek'];

  test('asks for everything required when there are no facts', () => {
    expect(missingRequired([])).toEqual(CORE_KEYS.filter((key) => !optional.includes(key)));
  });

  test('lets a margin stand in for the product cost', () => {
    expect(missingRequired([fact('margin', 1)])).not.toContain('productCost');
  });

  test('needs no delivery cost when the customer pays it', () => {
    const paidBy = (who: string) => missingRequired([fact('deliveryPaidBy', undefined, who)]);
    expect(paidBy('customer')).not.toContain('deliveryCost');
    expect(paidBy('seller')).toContain('deliveryCost');
  });

  test('drops the facts that are known', () => {
    expect(missingRequired([fact('price', 1)])).not.toContain('price');
  });
});

describe('offerNumbers', () => {
  test('collects the numbers, with returns resalable by default', () => {
    expect(offerNumbers(offer)).toEqual({
      price: 100000, productCost: 45000, sellerDelivery: 8000, returnRateBp: 1500,
      returnCost: 13000, resalable: true,
    });
  });

  test('works out the product cost from the margin', () => {
    expect(offerNumbers([...without('productCost'), fact('margin', 55000)]).productCost).toBe(45000);
  });

  test('prefers the product cost over the margin', () => {
    expect(offerNumbers([...offer, fact('margin', 10)]).productCost).toBe(45000);
  });

  test('has no seller delivery when the customer pays', () => {
    const facts = setFact(without('deliveryCost'), fact('deliveryPaidBy', undefined, 'customer'));
    expect(offerNumbers(facts).sellerDelivery).toBe(0);
  });

  test('reads that returns cannot be sold again', () => {
    expect(offerNumbers([...offer, fact('resalable', undefined, 'no')]).resalable).toBe(false);
  });

  test.each(['price', 'productCost', 'deliveryPaidBy', 'deliveryCost', 'returnRate', 'returnCost'])(
    'says so when %s is missing', (key) => {
      expect(() => offerNumbers(without(key))).toThrow(new RegExp(`missing.*${key}`));
    });

  test('refuses a margin larger than the price', () => {
    expect(() => offerNumbers([...without('productCost'), fact('margin', 100001)]))
      .toThrow(/margin.*more than the price/);
  });
});

describe('marginConflict', () => {
  const facts = (margin: number) =>
    [fact('price', 100000), fact('productCost', 45000), fact('margin', margin)];

  test('finds a margin that does not match', () => {
    expect(marginConflict(facts(50000))).toBe(true);
    expect(marginConflict(facts(55000))).toBe(false);
  });

  test('is quiet when a number is missing', () => {
    expect(marginConflict([fact('price', 100000), fact('margin', 50000)])).toBe(false);
  });
});

describe('publicFacts', () => {
  const all = [...CORE_KEYS.map((key) => fact(key)), fact('extra:1')];
  const keys = (facts: Fact[]) => publicFacts(facts).map((f) => f.key);
  const paidBy = (who: string) => setFact(all, fact('deliveryPaidBy', undefined, who));

  test('leaves out private facts', () => {
    const shown = keys(paidBy('customer'));
    for (const key of ['productCost', 'margin', 'budget', 'returnRate', 'returnCost', 'resalable',
      'pastSpend', 'pastOrders', 'costCeiling', 'photo']) {
      expect(shown).not.toContain(key);
    }
    expect(shown).toEqual(expect.arrayContaining(['product', 'price', 'deliveryCost', 'extra:1']));
  });

  test('leaves out the delivery cost unless the customer pays it', () => {
    expect(keys(paidBy('seller'))).not.toContain('deliveryCost');
    expect(keys([fact('deliveryCost', 1)])).toEqual([]);
  });

  test('trusts a payer only when the user said it', () => {
    const guessed = setFact(all, fact('deliveryPaidBy', undefined, 'customer', 'estimate'));
    expect(keys(guessed)).not.toContain('deliveryCost');
  });

  test('leaves out an extra answer marked private', () => {
    expect(keys([{ ...fact('extra:1'), private: true }, fact('extra:2')])).toEqual(['extra:2']);
  });

  test('keeps an unknown or misspelled key private', () => {
    expect(keys([fact('productcost'), fact('supplier'), fact('extra:1')])).toEqual(['extra:1']);
  });

  test('keeps only what the user said', () => {
    const others = (['calculated', 'estimate', 'photo', 'web'] as const)
      .map((source, i) => fact(`extra:${i + 2}`, undefined, 'x', source));
    expect(keys([...others, fact('product')])).toEqual(['product']);
  });

  test('leave out an answer whose question holds a number that no other public fact gives', () => {
    const asked = (label: string) => ({ ...fact('extra:1'), label, text: 'Yes, 450' });
    const price = { ...fact('price'), text: '$1,000.00' };
    expect(keys([price, asked('You pay 450 for each. Right?')])).toEqual(['price']);
    expect(keys([price, asked('You pay ৪৫০ for each. Right?')])).toEqual(['price']);
    expect(keys([price, asked('Is 1000 a fair price?')])).toEqual(['price', 'extra:1']);
  });
});
