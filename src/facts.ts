import type { OfferNumbers } from './money.js';

/**
 * Where a fact came from. This decides what ads may say. "suggested" is a choice of the tool that the
 * owner let stand.
 */
export type Source = 'you' | 'calculated' | 'estimate' | 'suggested' | 'photo' | 'web';

export const CORE_KEYS = [
  'product', 'photo', 'currency', 'price', 'productCost', 'margin', 'budget', 'deliveryCost',
  'deliveryPaidBy', 'returnRate', 'returnCost', 'resalable', 'goal', 'location', 'channel',
  'adLanguage', 'pastSpend', 'pastOrders', 'costCeiling', 'startDate', 'postsPerWeek',
] as const;
export type CoreKey = (typeof CORE_KEYS)[number];

/** Facts for the calendar only. Code asks for them, and no request to the model holds them. */
export const PLANNING_KEYS = ['startDate', 'postsPerWeek'] as const satisfies CoreKey[];
export const isPlanningKey = (key: string) => (PLANNING_KEYS as readonly string[]).includes(key);

/** Extra facts use the keys `extra:1`, `extra:2` and so on. */
export interface Fact {
  key: string;
  label: string;
  /** What the user sees. Choice facts hold a fixed English code here. */
  text: string;
  source: Source;
  /** Money in minor units, a rate in basis points, or a count. */
  value?: number;
  /** True for an extra answer that ads must never show, such as what a supplier charges. */
  private?: boolean;
}

const OPTIONAL: ReadonlySet<CoreKey> =
  new Set(['margin', 'resalable', 'goal', 'pastSpend', 'pastOrders', 'costCeiling', ...PLANNING_KEYS]);

// An allow list, so that an unknown or misspelled key stays private.
// deliveryCost depends on who pays it.
const PUBLIC: ReadonlySet<string> = new Set<CoreKey>([
  'product', 'currency', 'price', 'deliveryPaidBy', 'goal', 'location', 'channel', 'adLanguage',
]);

/** Gives a new list with the fact added, or put in place of the one with the same key. */
export function setFact(facts: Fact[], fact: Fact): Fact[] {
  return getFact(facts, fact.key)
    ? facts.map((old) => (old.key === fact.key ? fact : old))
    : [...facts, fact];
}

export function getFact(facts: Fact[], key: string): Fact | undefined {
  return facts.find((fact) => fact.key === key);
}

export function missingRequired(facts: Fact[]): CoreKey[] {
  // The sums leave out a delivery cost that the customer pays.
  const customerPays = getFact(facts, 'deliveryPaidBy')?.text === 'customer';
  return CORE_KEYS.filter((key) => !OPTIONAL.has(key) && !getFact(facts, key)
    && !(key === 'productCost' && getFact(facts, 'margin'))
    && !(key === 'deliveryCost' && customerPays));
}

function numberOf(facts: Fact[], key: CoreKey): number {
  const value = getFact(facts, key)?.value;
  if (value === undefined) throw new Error(`A number is missing: ${key}.`);
  return value;
}

function productCostOf(facts: Fact[], price: number): number {
  if (getFact(facts, 'productCost')) return numberOf(facts, 'productCost');
  const margin = getFact(facts, 'margin')?.value;
  if (margin === undefined) throw new Error('A number is missing: productCost or margin.');
  // A negative cost would make the offer look far better than it is.
  if (margin > price) throw new Error('The margin is more than the price. Please check both.');
  return price - margin;
}

export function offerNumbers(facts: Fact[]): OfferNumbers {
  const price = numberOf(facts, 'price');
  const paidBy = getFact(facts, 'deliveryPaidBy')?.text;
  if (paidBy !== 'customer' && paidBy !== 'seller') {
    throw new Error('An answer is missing: deliveryPaidBy (customer or seller).');
  }
  return {
    price,
    productCost: productCostOf(facts, price),
    sellerDelivery: paidBy === 'seller' ? numberOf(facts, 'deliveryCost') : 0,
    returnRateBp: numberOf(facts, 'returnRate'),
    returnCost: numberOf(facts, 'returnCost'),
    resalable: getFact(facts, 'resalable')?.text !== 'no',
  };
}

/** True when price, product cost and margin are all known and do not add up. */
export function marginConflict(facts: Fact[]): boolean {
  const price = getFact(facts, 'price')?.value;
  const cost = getFact(facts, 'productCost')?.value;
  const margin = getFact(facts, 'margin')?.value;
  if (price === undefined || cost === undefined || margin === undefined) return false;
  return price - cost !== margin;
}

/** What the ad writer may see: what the user said, under a public key or an extra one. */
export function publicFacts(facts: Fact[]): Fact[] {
  const paidBy = getFact(facts, 'deliveryPaidBy');
  const customerPays = paidBy?.source === 'you' && paidBy.text === 'customer';
  return facts.filter((fact) => fact.source === 'you' && !fact.private
    && (PUBLIC.has(fact.key) || fact.key.startsWith('extra:')
      || (fact.key === 'deliveryCost' && customerPays)));
}
