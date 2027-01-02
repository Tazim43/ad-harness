import { expect, test } from 'vitest';
import type { MeasuringSettings, StructureSettings } from '../src/playbooks.js';
import { evenShare, measuringRules, raisedDailyBudget } from '../src/rules.js';
import { planStructure } from '../src/structure.js';

const settings: StructureSettings = {
  twoStagesFrom: 20, threeStagesFrom: 60, minOrdersPerStage: 10, tinyBudgetOrders: 5,
  split2: [40, 60], split3: [30, 50, 20],
  days: { single: 7, test: 5, scale: 10, warm: 7 },
  costPerOrderPercentOfPrice: { low: 10, high: 30 }, assumedReturnRatePercent: 15,
};
const measuring: MeasuringSettings = { stopAfterBreakEvens: 3, judgeAfterOrders: 5,
  raiseBelowPercent: 70, raiseAfterOrders: 10, raiseByPercent: 20 };
const plan = (budget: number, cost = 30000, breakEven = 38000) => planStructure({
  budget, breakEven, settings, expected: { low: cost, high: cost, source: 'calculated', basis: 'past' },
});

test('rules come from break-even', () =>
  expect(measuringRules(plan(600000).stages, 38000, measuring)[0]).toMatchObject({
    stopSpend: 114000, stopCostPerOrder: 38000, raiseCostPerOrder: 26600 }));
test('gives one full rule for each stage', () =>
  expect(measuringRules(plan(600000).stages, 38000, measuring)).toEqual(
    (['test', 'scale'] as const).map((stage) => ({
      stage, stopSpend: 114000, stopCostPerOrder: 38000, judgeAfterOrders: 5,
      raiseCostPerOrder: 26600, raiseAfterOrders: 10, raiseByPercent: 20,
    }))));
test('rounds the raise limit down', () =>
  expect(measuringRules(plan(600000).stages, 38001, measuring)[0]?.raiseCostPerOrder).toBe(26600));
test('stop spend never exceeds the stage budget', () =>
  expect(measuringRules(plan(60000).stages, 38000, measuring)[0]?.stopSpend).toBe(60000));
test('gives no rules without a positive break-even', () => {
  expect(measuringRules(plan(600000, 30000, 0).stages, 0, measuring)).toEqual([]);
  expect(measuringRules(plan(600000).stages, -500, measuring)).toEqual([]);
});

test('raisedDailyBudget rounds down', () => {
  expect(raisedDailyBudget(1428, 20)).toBe(1713);
});

test('evenShare gives what one of several ads gets, and the orders that could bring', () => {
  expect(evenShare({ budget: 360000, ads: 4, costPerOrder: 36000, judgeAfterOrders: 5 }))
    .toEqual({ ads: 4, adBudget: 90000, orders: 2, enoughToJudge: false });
  expect(evenShare({ budget: 100, ads: 3, costPerOrder: 2, judgeAfterOrders: 16 }))
    .toEqual({ ads: 3, adBudget: 33, orders: 16, enoughToJudge: true });
  expect(evenShare({ budget: 100, ads: 1, costPerOrder: 2, judgeAfterOrders: 5 })).toBeNull();
});
