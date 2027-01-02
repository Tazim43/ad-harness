import type { StructureSettings } from './playbooks.js';

/** Where the cost comes from: the owner's past ads, the playbook range, or a cost that the owner chose. */
export type CostBasis = 'past' | 'range' | 'ceiling';

/** Ad cost for one order, in minor units. */
export interface ExpectedCost {
  low: number;
  high: number;
  source: 'calculated' | 'estimate';
  basis: CostBasis;
  note?: string;
}

export type StageName = 'single' | 'test' | 'scale' | 'warm';

export interface Stage {
  name: StageName;
  budget: number;
  days: number;
  dailyBudget: number;
  newAds: number;
  winnerSlots: number;
}

export type Warning = 'tiny_budget' | 'cost_above_break_even' | 'loses_before_ads';

const NO_ORDERS_NOTE =
  'Your past spending brought no orders, so it could not be used to work out a cost per order.';
const CEILING_NOTE = 'This is the cost per order you chose. It is an estimate, not a result.';

/**
 * Past results first, then the cost that the owner chose, then the playbook range.
 * `null` means "ask the user for a ceiling".
 */
export function expectedCost(i: {
  price: number;
  pastSpend?: number;
  pastOrders?: number;
  ceiling?: number;
  range: StructureSettings['costPerOrderPercentOfPrice'];
}): ExpectedCost | null {
  const { price, pastSpend = 0, pastOrders, ceiling = 0, range } = i;
  if (pastSpend > 0 && pastOrders !== undefined && pastOrders > 0) {
    const cost = Math.ceil(pastSpend / pastOrders);
    return { low: cost, high: cost, source: 'calculated', basis: 'past' };
  }
  const note = pastSpend > 0 && pastOrders === 0 ? NO_ORDERS_NOTE : undefined;
  if (ceiling > 0) {
    return {
      low: ceiling, high: ceiling, source: 'estimate', basis: 'ceiling',
      note: note ? `${note} ${CEILING_NOTE}` : CEILING_NOTE,
    };
  }
  if (!range) return null;
  const share = (percent: number) => Math.ceil((price * percent) / 100);
  return {
    low: share(range.low), high: share(range.high), source: 'estimate', basis: 'range',
    ...(note && { note }),
  };
}

type Share = [StageName, number];

/** Gives `null` if the last split would leave scale under the minimum. */
function twoStages(budget: number, minimum: number, s: StructureSettings): Share[] | null {
  const test = Math.max(minimum, Math.floor((budget * s.split2[0]) / 100));
  const scale = budget - test;
  return scale < minimum ? null : [['test', test], ['scale', scale]];
}

/** Gives `null` if the last split would leave scale under the minimum. */
function threeStages(budget: number, minimum: number, s: StructureSettings): Share[] | null {
  const test = Math.max(minimum, Math.floor((budget * s.split3[0]) / 100));
  const warm = Math.max(minimum, Math.floor((budget * s.split3[2]) / 100));
  const scale = budget - test - warm;
  return scale < minimum ? null : [['test', test], ['scale', scale], ['warm', warm]];
}

export function planStructure(i: {
  budget: number;
  expected: ExpectedCost;
  breakEven: number;
  settings: StructureSettings;
}): { expectedOrders: number; stages: Stage[]; warnings: Warning[] } {
  const { budget, breakEven, settings } = i;
  // The high end of a range, so the plan is cautious.
  const cost = i.expected.high;
  const minimum = settings.minOrdersPerStage * cost;

  const three = budget >= settings.threeStagesFrom * cost
    ? threeStages(budget, minimum, settings) : null;
  const two = budget >= settings.twoStagesFrom * cost
    ? twoStages(budget, minimum, settings) : null;
  const shares: Share[] = three ?? two ?? [['single', budget]];

  const newAds = { single: 3, test: shares.length === 3 ? 5 : 4, scale: 2, warm: 3 };
  const stages = shares.map(([name, amount]): Stage => ({
    name,
    budget: amount,
    days: settings.days[name],
    dailyBudget: Math.floor(amount / settings.days[name]),
    newAds: newAds[name],
    winnerSlots: name === 'scale' ? 2 : 0,
  }));

  const warnings: Warning[] = [];
  if (budget < settings.tinyBudgetOrders * cost) warnings.push('tiny_budget');
  if (breakEven <= 0) warnings.push('loses_before_ads');
  else if (cost >= breakEven) warnings.push('cost_above_break_even');

  return { expectedOrders: Math.floor(budget / cost), stages, warnings };
}
