import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FIELDS } from '../src/answers.js';
import type { Deps } from '../src/deps.js';
import type { CoreKey, Fact } from '../src/facts.js';
import { FakeModel } from '../src/models/fake.js';
import type { SearchResult } from '../src/models/types.js';
import { loadPlaybooks } from '../src/playbooks.js';
import { filePlanStore, type PlanState } from '../src/state.js';
import { ScriptedUi, StoppedError } from '../src/ui.js';

export const ID = '2027-01-02-abcd';
/** In the time zone of this computer, so that its date is 2 January everywhere. */
export const NOW = new Date(2027, 0, 2, 13);
export const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
export const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]);
export const playbooks = await loadPlaybooks('playbooks');

const fact = (key: CoreKey, text: string, value?: number): Fact =>
  ({ key, label: FIELDS[key].label, text, source: 'you', ...(value !== undefined && { value }) });
/** Break-even is $380. With a budget of $5,000, the plan has one campaign with 3 ads. */
export const FACTS: Fact[] = [
  fact('product', 'Leather bag'), fact('photo', 'photo.png'), fact('currency', 'USD'),
  fact('price', '$1,000.00', 100000), fact('productCost', '$450.00', 45000),
  fact('budget', '$5,000.00', 500000), fact('deliveryCost', '$80.00', 8000),
  fact('deliveryPaidBy', 'seller'), fact('returnRate', '15%', 1500),
  fact('returnCost', '$130.00', 13000), fact('resalable', 'yes'), fact('location', 'Springfield'),
  fact('channel', 'whatsapp'), fact('adLanguage', 'english'),
  fact('startDate', '2027-01-03'), fact('postsPerWeek', '3', 3),
];
/** The facts with some of them replaced or, with undefined, left out. */
export const factsWith = (changes: Record<string, Partial<Fact> | undefined>): Fact[] =>
  FACTS.flatMap((one) => (!(one.key in changes) ? [one]
    : changes[one.key] ? [{ ...one, ...changes[one.key] }] : []));

export const BUYERS = { buyers: [{ who: 'Office workers', why: 'They carry a laptop' }], objections: [] };
export const REVIEW = { concerns: ['The bag has only one colour.'] };
export const strategyReply = (why = 'They need a bag for work.') => ({
  campaigns: [{ stage: 'single', why,
    audience: { description: 'Adults who go to work', ageMin: 22, ageMax: 50, interests: [] } }],
});
export const adReply = (angle: string, primaryText = 'A bag for work.') => ({
  customerType: 'Office workers', angle, callToAction: 'Send WhatsApp message', factsUsed: ['product'],
  copy: [{ language: 'english', primaryText, headline: 'Leather bag' }],
  scene: `A desk for ${angle}. Upright 4:5.`,
});
const captionReply = (adId: string) => ({
  adId, factsUsed: [], versions: [{ language: 'english', opening: 'Off to work?',
    body: 'It is easy to carry.', callToAction: 'Message us.', hashtags: ['#bag'] }],
});
export const ADS = { ads: ['Work', 'Gift', 'Travel'].map((angle) => adReply(angle)) };
export const CAPTIONS = { captions: ['single-1', 'single-2', 'single-3'].map(captionReply) };
export const CLEAN = { issues: [] };
/** One good reply for every request from the review on. */
export const replies = () => ({
  buyers: [BUYERS], review: [REVIEW], strategy: [strategyReply()], ads: [ADS], captions: [CAPTIONS],
  claims: [CLEAN] as unknown[],
});

/** Presses Ctrl-C when the script has no answer left. */
export class OwnerUi extends ScriptedUi {
  override ask(question: string): Promise<string> {
    return super.ask(question).catch(stop);
  }
  override chooseOr<T extends string>(...args: Parameters<typeof ScriptedUi.prototype.chooseOr<T>>) {
    return super.chooseOr<T>(...args).catch(stop);
  }
  get text(): string {
    return this.said.join('\n');
  }
}
function stop(error: Error): never {
  throw error.message.includes('no answer left') ? new StoppedError() : error;
}

export const APPROVE = 0;
export const CHANGE_STRATEGY = 1;
export const CHANGE_FACT = 2;
export const CHANGE_COST = 3;

/** A plan in a folder of its own, at the step given. */
export async function planAt(more: Partial<PlanState> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'plan-'));
  const plans = join(root, 'plans');
  const store = filePlanStore(plans);
  await mkdir(store.dir(ID), { recursive: true });
  await writeFile(join(store.dir(ID), 'photo.png'), PNG);
  const state: PlanState = {
    version: 1, id: ID, createdAt: '2027-01-02T12:00:00.000Z', step: 'review', idea: 'bags',
    ideaRead: true, photoChecked: true, facts: FACTS, optionalRounds: 0, intakeDone: true,
    acceptedLoss: false, ...more,
  };
  await store.save(state);
  const deps = (
    answers: (string | number)[], given: Record<string, unknown[]> = {},
    found?: Record<string, (Partial<SearchResult> | Error)[]>,
  ) => {
    const model = new FakeModel(given, found);
    const ui = new OwnerUi(answers);
    const all: Deps = { model, ui, playbooks, store, now: () => NOW };
    return { model, ui, deps: all, labels: () => model.calls.map(({ label }) => label) };
  };
  return { root, plans, store, state, deps, saved: () => store.load(ID) };
}
