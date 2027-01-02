import { z } from 'zod';
import { fieldFor } from '../answers.js';
import type { Deps } from '../deps.js';
import { CORE_KEYS, getFact, isPlanningKey, missingRequired, type CoreKey, type Fact } from '../facts.js';
import { asData, askModel, DATA_RULE } from '../models/ask.js';
import type { PlanState } from '../state.js';

export const MAX_OPTIONAL_ROUNDS = 4;

const questionSchema = z.object({
  field: z.enum([...CORE_KEYS.filter((key) => !isPlanningKey(key)), 'extra']),
  question: z.string(),
  why: z.string().describe('One short line: what the answer will change'),
  canAppearInAds: z.boolean(),
});
export type Question = z.infer<typeof questionSchema>;

/** One bad question must not cost the good ones. If all are bad, they stay, so the model is asked again. */
function dropBadQuestions(questions: unknown): unknown {
  if (!Array.isArray(questions)) return questions;
  const good = questions.filter((question) => questionSchema.safeParse(question).success);
  return good.length > 0 ? good : questions;
}

const schema = z.object({
  questions: z.preprocess(dropBadQuestions, z.array(questionSchema)),
  done: z.boolean().describe('True only if no further answer would change the plan'),
});

function describeField(key: CoreKey, facts: Fact[]): string {
  const { label, hint, choices } = fieldFor(key, facts);
  return `- ${key}: ${label}.${hint ? ` The tool adds: "${hint}"` : ''}`
    + (choices ? ` The tool shows these options: ${Object.values(choices).join(' / ')}.` : '');
}

/** True while the field is unknown, was not skipped, and would add something. */
export function isOpenField(deps: Deps, { facts, skipped, askAgain }: PlanState, key: CoreKey): boolean {
  if (getFact(facts, key) || skipped?.includes(key)) return false;
  // Either one gives the other.
  if (key === 'margin') return !getFact(facts, 'productCost');
  if (key === 'productCost') return !getFact(facts, 'margin');
  // Without spending, there were no ads to bring orders.
  if (key === 'pastOrders') return getFact(facts, 'pastSpend')?.value !== 0;
  // Only needed when neither past results nor the playbook give a cost per order, or when the owner
  // had chosen one in another currency.
  return key !== 'costCeiling' || ((deps.playbooks.structure.costPerOrderPercentOfPrice === null
    || askAgain?.includes(key) === true)
    && !(getFact(facts, 'pastSpend')?.value && getFact(facts, 'pastOrders')?.value));
}

/** Asks the model which questions are worth asking next. Code decides which of them are asked. */
export function proposeQuestions(
  deps: Deps, state: PlanState,
): Promise<{ questions: Question[]; done: boolean }> {
  const { text, structure } = deps.playbooks;
  const missing = missingRequired(state.facts);
  const optional = CORE_KEYS.filter((key) => !missing.includes(key) && !isPlanningKey(key) && isOpenField(deps, state, key));
  const range = structure.costPerOrderPercentOfPrice;
  const known = state.facts.filter(({ key }) => !isPlanningKey(key)).map(({ key, label, text: answer, source }) =>
    ({ key, about: label, answer, source }));

  return askModel(deps.model, {
    label: 'questions',
    system: `You plan Facebook and Instagram ads together with a shop owner. The owner knows the product well but is not used to making ads. You are a friendly expert in conversation, not a form.

Ask the questions whose answers would change this plan: who sees the ads, what the ads say, the offer, or the budget. Fit each question to this product and to what the owner already told you.

${DATA_RULE}

# Playbook: questions
${text.questions}

# Playbook: offers
${text.offers}

# Playbook: angles
${text.angles}`,
    prompt: `${asData('first message', state.idea)}

${asData('known facts', known)}

${asData('questions the owner skipped', state.skipped ?? [])}

Still required. The plan cannot start without these:
${missing.map((key) => describeField(key, state.facts)).join('\n') || '- nothing'}

Useful, but may stay unknown:
${optional.map((key) => describeField(key, state.facts)).join('\n') || '- nothing'}

Figures from the settings. They are starting guesses, not market data:
- Ad cost for one order, without past results: ${range ? `${range.low}% to ${range.high}% of the price` : 'not set, so ask the owner for costCeiling'}.
- Share of orders returned, if the owner does not know: ${structure.assumedReturnRatePercent}%.
- A budget that brings fewer than ${structure.tinyBudgetOrders} orders is too small to judge an ad fairly.
- From ${structure.twoStagesFrom} expected orders the plan uses two stages, and from ${structure.threeStagesFrom} it uses three.

Propose the next 1 to 3 questions, the most useful first.
- Use the field name when a question fills a field above. Use "extra" for anything else, such as who bought last, what people ask before ordering, or what proof a buyer can see.
- Extra and optional questions can appear in ${MAX_OPTIONAL_ROUNDS - state.optionalRounds} more rounds. Use them for what matters most for this product, beside the required ones.
- Ask about one thing in each question. For a field with options, the options must answer your question.
- Do not ask again about a known fact or a skipped question, even in other words.
- Do not ask when the ads should start or how often the shop posts. The tool asks for both at the end.
- Ask what the owner really offers. Never suggest that a discount, review, guarantee or shortage exists.
- If resalable, goal or past results are unknown and would change the sums or the structure, ask for them before you finish.
- "why" is one short, plain line that says what the answer will change.
- "canAppearInAds" is true only if the answer is something the owner would gladly tell customers. It is false if the answer may hold costs, suppliers, profit, sales figures, problems or details of a real person.
- The ad writer also reads the question. So a question for the ads must not name a cost, profit, budget, supplier or anything else the owner would keep private.
- Never write one of the owner's private figures, such as a cost, the budget, a profit or past results, into any question. Numbers that customers may know, such as the price, and numbers from public facts are fine.
- Write "question" and "why" in the language the owner writes in, such as Bangla or English. Keep the words short and warm.
- Set "done" to true, with no questions, when nothing is required and no answer would change the plan.`,
    schema,
  });
}
