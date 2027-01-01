import type { ModelProvider } from './models/types.js';
import type { Playbooks } from './playbooks.js';
import type { PlanStore } from './state.js';
import type { Ui } from './ui.js';

/** What the steps need from outside. Tests pass stand-ins. */
export interface Deps {
  model: ModelProvider;
  ui: Ui;
  playbooks: Playbooks;
  store: PlanStore;
  now: () => Date;
}
