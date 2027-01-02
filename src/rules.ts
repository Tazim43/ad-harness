import type { MeasuringSettings } from './playbooks.js';
import type { Stage, StageName } from './structure.js';

/** When to stop, continue or raise the budget of one stage. Money is in minor units. */
export interface StageRules {
  stage: StageName;
  stopSpend: number;
  stopCostPerOrder: number;
  judgeAfterOrders: number;
  raiseCostPerOrder: number;
  raiseAfterOrders: number;
  raiseByPercent: number;
}

/** No rules without a positive break-even: there is no cost per order that makes money. */
export function measuringRules(
  stages: Stage[], breakEven: number, s: MeasuringSettings,
): StageRules[] {
  if (breakEven <= 0) return [];
  return stages.map((stage) => ({
    stage: stage.name,
    stopSpend: Math.min(stage.budget, s.stopAfterBreakEvens * breakEven),
    stopCostPerOrder: breakEven,
    judgeAfterOrders: s.judgeAfterOrders,
    // Rounded down, so the budget is never raised too early.
    raiseCostPerOrder: Math.floor((breakEven * s.raiseBelowPercent) / 100),
    raiseAfterOrders: s.raiseAfterOrders,
    raiseByPercent: s.raiseByPercent,
  }));
}

/** The daily budget after one raise. Rounded down, so that it is never raised too far. */
export function raisedDailyBudget(dailyBudget: number, percent: number): number {
  return Math.floor((dailyBudget * (100 + percent)) / 100);
}
