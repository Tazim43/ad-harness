// Runs the samples with the real model, so that the owner can judge the answers. See scoring.md.
import { realpathSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calendarFor, newPostIds } from '../src/calendar.js';
import type { Deps } from '../src/deps.js';
import { runFlow } from '../src/flow.js';
import type { ModelProvider } from '../src/models/types.js';
import { inline } from '../src/output/text.js';
import type { Playbooks } from '../src/playbooks.js';
import { MAX_SEARCHES, TOPICS } from '../src/research.js';
import { findModel, findPlaybooks } from '../src/setup.js';
import { filePlanStore } from '../src/state.js';
import { calculateNumbers } from '../src/steps/review.js';
import { proposeQuestions } from '../src/steps/questions.js';
import { POSTS_AT_ONCE } from '../src/steps/posts.js';
import type { Stage } from '../src/structure.js';
import { StoppedError, TerminalUi, type Ui } from '../src/ui.js';
import { buildState, loadSamples, NO_PHOTO, SAMPLES_DIR, type Sample } from './samples.js';

const OUT_DIR = fileURLToPath(new URL('./out/', import.meta.url));
const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const NO_PHOTO_NOTE = '\n\nThis is a test run, and no photo is attached. Do not rely on one.';
// askModel tries each request this often.
const TRIES = 3;

type Log = (line: string) => void;

export function chooseSamples(all: Sample[], args: string[]): Sample[] {
  if (args.length === 0) return all;
  const names = all.map(({ name }) => name).join(', ');
  if (args.length > 1) throw new Error(`Name one sample, or none to run all of them: ${names}`);
  const found = all.filter(({ name }) => name === args[0]);
  if (found.length === 0) throw new Error(`There is no sample "${args[0]}". The samples are: ${names}`);
  return found;
}

export const saidYes = (typed: string) => typed.trim().toLowerCase() === 'yes';

/** The research asks for one question, and reads the answer of each search. */
const RESEARCH_CALLS = 1 + TOPICS.length;

/** What one sample has to write. */
interface Work { stages: Stage[]; newPosts: number }

/** The requests that write the new posts, or that check all of them once. */
const postCalls = (newPosts: number) => Math.ceil(newPosts / POSTS_AT_ONCE);

/** The requests of one sample when nothing needs to be rewritten. */
export const usualCalls = ({ stages, newPosts }: Work) => 4 + RESEARCH_CALLS + TOPICS.length + 2 * stages.length + 1
  + 2 * postCalls(newPosts);

/**
 * The most calls one sample can make: the first questions, the research, buyers, review and strategy; ads and
 * captions for each campaign; then each ad and caption rewritten twice, with a new caption and a new
 * claim check each time; and every one of these tried three times. A search is never tried again.
 * The buyers and the strategy may each be asked once more without the web findings.
 * The new posts are written and checked in groups, and each is rewritten twice. At worst, they are rewritten
 * one at a time while no check gives an answer, so every group is checked again after each rewrite.
 */
export function mostCalls({ stages, newPosts }: Work): number {
  const ads = stages.reduce((sum, stage) => sum + stage.newAds, 0);
  const rewrites = 4 * ads;
  const newCaptions = 2 * ads;
  const claimChecks = rewrites + 1;
  const postRewrites = 2 * newPosts;
  const forPosts = postCalls(newPosts) + postRewrites + postCalls(newPosts) * (postRewrites + 1);
  return (4 + RESEARCH_CALLS + 2 * stages.length + rewrites + newCaptions + claimChecks + forPosts) * TRIES
    + 2 + TOPICS.length;
}

/** Counts the calls, searches included, and refuses to make more than the owner has agreed to. */
export function countingModel(model: ModelProvider, limit: number) {
  let calls = 0;
  const count = () => {
    if (calls >= limit) throw new Error(`Stopped at the limit of ${limit} model calls.`);
    calls += 1;
  };
  const counted: ModelProvider = {
    name: model.name,
    generate: async (req) => {
      count();
      return model.generate(req);
    },
    ...(model.search && {
      search: async (req) => {
        count();
        return model.search!(req);
      },
    }),
  };
  return { model: counted, calls: () => calls };
}

/** Leaves out the stand-in file of a sample that has no photo. */
function withoutPhoto(model: ModelProvider): ModelProvider {
  return {
    name: model.name,
    generate: ({ images, ...req }) =>
      model.generate(images ? { ...req, prompt: req.prompt + NO_PHOTO_NOTE } : req),
    ...(model.search && { search: (req) => model.search!(req) }),
  };
}

/** Approves the strategy, and nothing else. */
const approving: Ui = {
  say: () => {},
  ask: async (question) => { throw new Error(`The sample needs an answer to: ${question}`); },
  choose: async (question) => { throw new Error(`The sample needs an answer to: ${question}`); },
  chooseOr: async (question) => {
    if (question !== 'Do you approve this strategy?') {
      throw new Error(`The sample needs an answer to: ${question}`);
    }
    return 0;
  },
};

interface RunOptions {
  model: ModelProvider;
  playbooks: Playbooks;
  outDir: string;
  log: Log;
}

/** Exported for the tests. */
export function workOf(sample: Sample, playbooks: Playbooks): Work {
  const base = {
    version: 1 as const, id: '2000-01-01-aaaa', createdAt: new Date(0).toISOString(), step: 'intake' as const,
    idea: '', facts: [], optionalRounds: 0, intakeDone: false, acceptedLoss: false,
  };
  const { facts } = buildState(sample, base);
  const numbers = calculateNumbers(facts, playbooks);
  if (numbers === 'need_cost_ceiling') {
    throw new Error('The samples need costPerOrderPercentOfPrice in playbooks/structure.md.');
  }
  const { stages } = numbers;
  return { stages, newPosts: newPostIds(calendarFor(facts, stages)).length };
}

/** Writes questions.md and plan.md for one sample, in a folder with its name. */
export async function runSample(
  sample: Sample, { model, playbooks, outDir, log }: RunOptions,
): Promise<{ calls: number }> {
  const folder = join(outDir, sample.name);
  // Old results must not pass for new ones when a run fails.
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });

  const counted = countingModel(model, mostCalls(workOf(sample, playbooks)));
  const logged: ModelProvider = {
    name: model.name,
    generate: (req) => {
      log(`  request: ${req.label}`);
      return counted.model.generate(req);
    },
    ...(counted.model.search && {
      search: (req) => {
        log(`  request: ${req.label}`);
        return counted.model.search!(req);
      },
    }),
  };
  const store = filePlanStore(join(folder, 'work'));
  const deps: Deps = {
    model: sample.photo ? logged : withoutPhoto(logged),
    ui: approving, playbooks, store, now: () => new Date(),
  };
  const state = buildState(sample, await store.create(deps.now()));
  const photo = join(store.dir(state.id), NO_PHOTO);
  if (sample.photo) {
    const name = await store.attachPhoto(state.id, resolve(sample.dir, sample.photo));
    state.facts = state.facts.map((fact) => (fact.key === 'photo' ? { ...fact, text: name } : fact));
  } else {
    // Only the first bytes of a picture, so that the steps find a file. It is never sent.
    await writeFile(photo, PNG_START);
  }
  await store.save(state);

  // The first round: what the model asks when it knows only what the idea tells.
  const { questions } = await proposeQuestions(deps, {
    ...state, intakeDone: false,
    facts: state.facts.filter(({ key }) => (sample.toldAtStart as string[]).includes(key)),
  });
  await writeFile(join(folder, 'questions.md'), `${[
    `# First questions: ${sample.name}`,
    'What the model proposed, knowing only the idea. The tool asks at most 3 at a time.',
    questions.map(({ field, question, why }, index) =>
      `${index + 1}. ${inline(question)} (${field})\n   Why: ${inline(why)}`).join('\n') || 'No questions.',
  ].join('\n\n')}\n`);

  await runFlow(state, deps);
  await copyFile(store.planFile(state.id), join(folder, 'plan.md'));
  return { calls: counted.calls() };
}

export interface MainDeps {
  model?: ModelProvider;
  ui?: Ui;
  isTerminal?: boolean;
  samplesDir?: string;
  outDir?: string;
  log?: Log;
}

async function ask(given: Ui | undefined, question: string): Promise<string> {
  const ui = given ?? new TerminalUi();
  try {
    return await ui.ask(question);
  } catch (error) {
    if (error instanceof StoppedError) return '';
    throw error;
  } finally {
    // Closed before the run, so that Ctrl-C stops it.
    if (ui instanceof TerminalUi) ui.close();
  }
}

/** The model named in the settings file, which `findModel` has already checked. */
async function modelName(): Promise<string> {
  const settings = await readFile('ad-expert.config.json', 'utf8')
    .catch(() => readFile(new URL('../ad-expert.config.json', import.meta.url), 'utf8'));
  return (JSON.parse(settings) as { model: string }).model;
}

/** Gives the exit code. */
export async function main(args: string[], deps: MainDeps = {}): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const outDir = deps.outDir ?? OUT_DIR;
  const chosen = chooseSamples(await loadSamples(deps.samplesDir ?? SAMPLES_DIR), args);
  const playbooks = await findPlaybooks();
  const model = deps.model ?? await findModel();
  const work = chosen.map((sample) => workOf(sample, playbooks));
  const total = (count: (of: Work) => number) => work.reduce((sum, of) => sum + count(of), 0);

  log(`Samples to run: ${chosen.map(({ name }) => name).join(', ')}`);
  log(`Model: ${await modelName()}`);
  log(`Model calls: ${total(usualCalls)} if nothing needs a rewrite or a retry, and never more than ${total(mostCalls)}.`);
  log(`Web searches: never more than ${MAX_SEARCHES * chosen.length}.`);
  log('Real model calls and web searches cost money. Results already in evals/out for these samples will be replaced.');

  if (!(deps.isTerminal ?? process.stdin.isTTY)) {
    log('Nothing was sent. Run this in a terminal, so that you can say yes.');
    return 1;
  }
  const problem = await model.signInProblem?.();
  if (problem) {
    log(problem);
    return 1;
  }
  if (!saidYes(await ask(deps.ui, 'Type "yes" to start. Anything else stops here.'))) {
    log('Nothing was sent.');
    return 1;
  }

  let calls = 0;
  const failed: string[] = [];
  for (const sample of chosen) {
    log(`\n${sample.name}`);
    const counted = countingModel(model, Number.POSITIVE_INFINITY);
    try {
      await runSample(sample, { model: counted.model, playbooks, outDir, log });
      log(`  plan: ${relative(process.cwd(), join(outDir, sample.name, 'plan.md'))}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`  failed: ${message}`);
      failed.push(`${sample.name}: ${message}`);
    }
    log(`  model calls: ${counted.calls()}`);
    calls += counted.calls();
  }
  log(`\nModel calls made: ${calls}`);
  log(failed.length === 0 ? 'Every sample finished. Now score the plans with evals/scoring.md.'
    : `These samples failed:\n${failed.map((line) => `  ${line}`).join('\n')}`);
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
