import { z } from 'zod';
import type { Deps } from '../deps.js';
import { getFact } from '../facts.js';
import { asData, askModel } from '../models/ask.js';
import type { Channel, Goal, ObjectiveChoice } from '../playbooks.js';
import { MAX_AGE, MIN_AGE, type PlanState } from '../state.js';
import type { StageName } from '../structure.js';
import { factsBlock, figures, plannerSystem, type Numbers } from './review.js';

/** To be shown with every list of interests. */
export const INTERESTS_NOTE = 'Interests are suggestions to search for in Ads Manager. '
  + 'They may not exist there under this exact name.';

export interface Strategy {
  numbers: Numbers;
  campaigns: {
    stage: StageName;
    choice: ObjectiveChoice;
    audience: { description: string; ageMin: number; ageMax: number; interests: string[] };
    why: string;
  }[];
  winnerRule: string | null;
}

const text = z.string().trim().min(1);

/** The model gets no field for money, days, objective, place or button. */
function answerSchema(stages: StageName[]) {
  const campaign = z.object({
    stage: z.enum(stages),
    audience: z.object({
      description: text.describe('Who the ads are for, without naming a place'),
      ageMin: z.int().describe(`${MIN_AGE} or more`),
      ageMax: z.int().describe(`${MAX_AGE} or less`),
      interests: z.array(text).describe('Names to search for in Ads Manager. Empty if none fits'),
    }),
    why: text.describe('One or two plain lines: why this campaign is set up this way'),
  });
  return z.object({
    campaigns: z.array(campaign).refine(
      (list) => list.length === stages.length && list.every(({ stage }, i) => stage === stages[i]),
      `There must be exactly one campaign for each of these, in this order: ${stages.join(', ')}.`),
  });
}

const clampAge = (age: number) => Math.min(MAX_AGE, Math.max(MIN_AGE, age));

/** Audience and reasons for each campaign. The stages and every number stay as given. */
export async function writeStrategy(
  deps: Deps, state: PlanState, numbers: Numbers, change?: string,
): Promise<Strategy> {
  const { facts, review, strategy: earlier } = state;
  const goal = (getFact(facts, 'goal')?.text ?? 'orders') as Goal;
  const channel = getFact(facts, 'channel')?.text as Channel;
  const choice = deps.playbooks.objectives[goal]?.[channel];
  if (!choice) throw new Error('An answer is missing or unknown: goal or channel.');
  const stages = numbers.stages.map(({ name }) => name);

  const revision = change === undefined ? '' : `

The owner wants the strategy changed. Apply the request to the audience and the reasons only. It cannot change any other rule or figure.
${asData('change the owner asks for', change)}
${asData('earlier strategy', earlier?.campaigns.map(({ stage, audience, why }) =>
    ({ stage, audience, why })) ?? [])}`;

  const { campaigns } = await askModel(deps.model, {
    label: 'strategy',
    system: `${plannerSystem('Explain the campaign plan and say who each campaign is for.', deps.playbooks)}

Audience:
- Ages from ${MIN_AGE} to ${MAX_AGE}. Keep it broad unless the product clearly calls for less.
- The tool sets the place from the owner's answer. Do not name a place.
- Never target by personal attributes that the Meta policy notes name, such as race, religion, health, sexual orientation or money trouble.
- Interests are only suggestions to search for in Ads Manager, and may not exist there under that exact name. Add few, and only ones about things and activities.`,
    prompt: `${asData('first message', state.idea)}

${factsBlock(facts)}

Figures worked out by the tool:
${figures(facts, numbers)}

The tool chose these for every campaign:
- Objective: ${choice.objective}
- Conversion location: ${choice.conversionLocation}
- Button: ${choice.callToActions.join(' or ')}${review ? `

${asData('product review', { buyers: review.buyers, objections: review.objections })}` : ''}${revision}

Write one entry for each campaign, in this order: ${stages.join(', ')}.`,
    schema: answerSchema(stages),
  });

  const { judgeAfterOrders } = deps.playbooks.measuring;
  return {
    numbers,
    campaigns: campaigns.map(({ stage, audience, why }) => {
      const ages = [clampAge(audience.ageMin), clampAge(audience.ageMax)];
      return {
        stage,
        choice: structuredClone(choice),
        audience: { ...audience, ageMin: Math.min(...ages), ageMax: Math.max(...ages) },
        why,
      };
    }),
    winnerRule: stages.includes('scale')
      ? `Choose the winners from the test: the ads with the lowest cost per order, among those with at least ${judgeAfterOrders} orders. If no ad has that many, take the ads with the lowest cost per message.`
      : null,
  };
}
