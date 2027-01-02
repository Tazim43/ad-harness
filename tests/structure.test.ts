import { describe, expect, test } from 'vitest';
import type { StructureSettings } from '../src/playbooks.js';
import { expectedCost, planStructure, type ExpectedCost } from '../src/structure.js';

const structureSettings: StructureSettings = {
  twoStagesFrom: 20, threeStagesFrom: 60, minOrdersPerStage: 10, tinyBudgetOrders: 5,
  split2: [40, 60], split3: [30, 50, 20],
  days: { single: 7, test: 5, scale: 10, warm: 7 },
  costPerOrderPercentOfPrice: { low: 10, high: 30 }, assumedReturnRatePercent: 15,
};
const range = structureSettings.costPerOrderPercentOfPrice;
const at = (cost: number): ExpectedCost => ({ low: cost, high: cost, source: 'calculated', basis: 'past' });
const base = { budget: 600000, expected: at(30000), breakEven: 38000, settings: structureSettings };
const plan = (budget: number, cost = 30000, breakEven = 38000) =>
  planStructure({ ...base, budget, expected: at(cost), breakEven });
const shape = (b: number) => plan(b).stages.map((s) => [s.name, s.budget]);

describe('planStructure', () => {
  test('just under 20 orders stays one campaign', () =>
    expect(shape(599999)).toEqual([['single', 599999]]));
  test('20 orders gives two stages with the minimum each', () =>
    expect(shape(600000)).toEqual([['test', 300000], ['scale', 300000]]));
  test('60 orders gives three stages', () =>
    expect(shape(1800000)).toEqual([['test', 540000], ['scale', 900000], ['warm', 360000]]));
  test('merges a stage that falls short', () => {
    const settings = { ...structureSettings, twoStagesFrom: 12 };
    expect(planStructure({ ...base, budget: 450000, settings }).stages).toHaveLength(1);
  });
  test('uses two stages when three would leave scale short', () => {
    const settings = { ...structureSettings, threeStagesFrom: 21 };
    expect(planStructure({ ...base, budget: 630000, settings }).stages
      .map((s) => [s.name, s.budget, s.newAds]))
      .toEqual([['test', 300000, 4], ['scale', 330000, 2]]);
  });
  test('budgets always add up', () => {
    for (let b = 1; b < 5_000_000; b += 7919)
      expect(plan(b).stages.reduce((n, s) => n + s.budget, 0)).toBe(b);
  });
  test('odd settings still add up and never leave a stage short', () => {
    const odd: Partial<StructureSettings>[] = [
      { twoStagesFrom: 1, threeStagesFrom: 2 },
      { split2: [99, 1], split3: [98, 1, 1] },
      { split2: [1, 99], split3: [1, 98, 1] },
      { minOrdersPerStage: 100 },
      { minOrdersPerStage: 1, split3: [33, 34, 33] },
    ];
    for (const change of odd) {
      const settings = { ...structureSettings, ...change };
      for (let b = 1; b < 5_000_000; b += 7919) {
        const { stages } = planStructure({ ...base, budget: b, settings });
        expect(stages.reduce((n, s) => n + s.budget, 0)).toBe(b);
        if (stages.length > 1) for (const s of stages)
          expect(s.budget).toBeGreaterThanOrEqual(settings.minOrdersPerStage * 30000);
      }
    }
  });
  test('compares money, not a rounded order count', () => {
    // 59 orders and most of a sixtieth is still not 60.
    expect(plan(1799999).stages).toHaveLength(2);
    expect(plan(599999).expectedOrders).toBe(19);
  });
  test('plans with the high end of a range', () => {
    const expected: ExpectedCost = { low: 10000, high: 30000, source: 'estimate', basis: 'range' };
    const result = planStructure({ ...base, expected });
    expect(result.expectedOrders).toBe(20);
    expect(result.stages).toHaveLength(2);
  });
  test('sets days, daily budget and ads for each stage', () => {
    expect(plan(599999).stages).toEqual([
      { name: 'single', budget: 599999, days: 7, dailyBudget: 85714, newAds: 3, winnerSlots: 0 },
    ]);
    expect(plan(1800000).stages).toEqual([
      { name: 'test', budget: 540000, days: 5, dailyBudget: 108000, newAds: 5, winnerSlots: 0 },
      { name: 'scale', budget: 900000, days: 10, dailyBudget: 90000, newAds: 2, winnerSlots: 2 },
      { name: 'warm', budget: 360000, days: 7, dailyBudget: 51428, newAds: 3, winnerSlots: 0 },
    ]);
  });
  test('every stage has 3 to 5 ads', () => {
    for (const b of [1000, 600000, 1800000]) for (const s of plan(b).stages) {
      expect(s.newAds + s.winnerSlots).toBeGreaterThanOrEqual(3);
      expect(s.newAds + s.winnerSlots).toBeLessThanOrEqual(5);
    }
  });
  test('warns about a tiny budget', () => {
    expect(plan(149999).warnings).toContain('tiny_budget');
    expect(plan(150000).warnings).not.toContain('tiny_budget');
  });
  test('warns at break-even', () =>
    expect(plan(600000, 38000).warnings).toContain('cost_above_break_even'));
  test('does not warn below break-even', () =>
    expect(plan(600000, 37999).warnings).toEqual([]));
  test('warns when orders lose money before ads', () => {
    expect(plan(600000, 30000, 0).warnings).toContain('loses_before_ads');
    expect(plan(600000, 30000, -1).warnings).toEqual(['loses_before_ads']);
  });
});

describe('expectedCost', () => {
  test('uses past results first', () =>
    expect(expectedCost({ price: 100000, pastSpend: 50000, pastOrders: 2, range }))
      .toEqual({ low: 25000, high: 25000, source: 'calculated', basis: 'past' }));
  test('rounds costs up', () => {
    expect(expectedCost({ price: 100000, pastSpend: 100, pastOrders: 3, range })?.high).toBe(34);
    expect(expectedCost({ price: 101, range })).toMatchObject({ low: 11, high: 31 });
  });
  test('spend with zero orders falls back with a note', () => {
    const r = expectedCost({ price: 100000, pastSpend: 50000, pastOrders: 0, range });
    expect(r).toMatchObject({ low: 10000, high: 30000, source: 'estimate' });
    expect(r?.note).toMatch(/no orders/i);
  });
  test('orders without spend are not past results', () =>
    expect(expectedCost({ price: 100000, pastSpend: 0, pastOrders: 4, range }))
      .toEqual({ low: 10000, high: 30000, source: 'estimate', basis: 'range' }));
  test('asks when there is no range', () =>
    expect(expectedCost({ price: 100000, range: null })).toBeNull());
  test('uses the ceiling of the user when there is no range', () =>
    expect(expectedCost({ price: 100000, ceiling: 20000, range: null }))
      .toMatchObject({ low: 20000, high: 20000, source: 'estimate', basis: 'ceiling' }));
  test('keeps the note when the ceiling replaces results with no orders', () =>
    expect(expectedCost({ price: 100000, pastSpend: 50000, pastOrders: 0, ceiling: 20000, range: null })
      ?.note).toMatch(/no orders/i));
  test('prefers the ceiling to the range, and past results to both', () => {
    expect(expectedCost({ price: 100000, ceiling: 20000, range })).toMatchObject({ high: 20000, basis: 'ceiling' });
    expect(expectedCost({ price: 100000, pastSpend: 50000, pastOrders: 2, ceiling: 20000, range }))
      .toMatchObject({ high: 25000, basis: 'past' });
  });
  test('asks again for a ceiling of zero', () =>
    expect(expectedCost({ price: 100000, ceiling: 0, range: null })).toBeNull());
});
