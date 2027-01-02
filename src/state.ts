import { randomInt } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { CORE_KEYS } from './facts.js';
import { lockFile } from './lock.js';
import { loadPhoto } from './photo.js';
import type { Finding, Research, Unread } from './research.js';
import type { Ad, Issue, Language } from './steps/ads.js';
import type { Caption } from './steps/captions.js';
import type { Post } from './steps/posts.js';
import type { Numbers, Review } from './steps/review.js';
import type { Strategy } from './steps/strategy.js';
import type { ExpectedCost } from './structure.js';
import { TOPICS } from './topics.js';

const FactSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  text: z.string(),
  source: z.enum(['you', 'calculated', 'estimate', 'suggested', 'photo', 'web']),
  value: z.int().optional(),
  private: z.boolean().optional(),
});

const StepSchema = z.enum(
  ['intake', 'research', 'review', 'strategy', 'approval', 'ads', 'checks', 'posts', 'done']);
export type Step = z.infer<typeof StepSchema>;

/** The youngest and oldest age a saved or new audience may have. */
export const MIN_AGE = 18;
export const MAX_AGE = 65;

const StageNameSchema = z.enum(['single', 'test', 'scale', 'warm']);

const ExpectedCostSchema: z.ZodType<ExpectedCost> = z.strictObject({
  low: z.int(),
  high: z.int(),
  source: z.enum(['calculated', 'estimate']),
  basis: z.enum(['past', 'range', 'ceiling']).optional(),
  note: z.string().optional(),
}).transform(({ basis, ...cost }) => ({
  ...cost,
  // Plans from before this field tell a cost that the owner gave only by its note.
  basis: basis ?? (cost.source === 'calculated' ? 'past'
    : cost.note?.includes('the most you said you expect to pay') ? 'ceiling' : 'range'),
}));

const NumbersSchema: z.ZodType<Numbers> = z.strictObject({
  breakEven: z.int(),
  expected: ExpectedCostSchema,
  expectedOrders: z.int(),
  stages: z.array(z.strictObject({
    name: StageNameSchema,
    budget: z.int(),
    days: z.int(),
    dailyBudget: z.int(),
    newAds: z.int(),
    winnerSlots: z.int(),
  })),
  warnings: z.array(z.enum(['tiny_budget', 'cost_above_break_even', 'loses_before_ads'])),
  rules: z.array(z.strictObject({
    stage: StageNameSchema,
    stopSpend: z.int(),
    stopCostPerOrder: z.int(),
    judgeAfterOrders: z.int(),
    raiseCostPerOrder: z.int(),
    raiseAfterOrders: z.int(),
    raiseByPercent: z.int(),
  })),
});

const BUYERS_FIELDS = {
  buyers: z.array(z.strictObject({ who: z.string(), why: z.string() })),
  objections: z.array(z.strictObject({ objection: z.string(), answer: z.string() })),
};

const ReviewSchema: z.ZodType<Review> = z.strictObject({
  ...BUYERS_FIELDS,
  concerns: z.array(z.string()),
  warnings: z.array(z.string()),
});

const AgeSchema = z.int().min(MIN_AGE).max(MAX_AGE);

const StrategySchema: z.ZodType<Strategy> = z.strictObject({
  numbers: NumbersSchema,
  campaigns: z.array(z.strictObject({
    stage: StageNameSchema,
    choice: z.strictObject({
      objective: z.string(),
      conversionLocation: z.string(),
      callToActions: z.array(z.string()),
    }),
    audience: z.strictObject({
      description: z.string(), ageMin: AgeSchema, ageMax: AgeSchema, interests: z.array(z.string()),
    }),
    why: z.string(),
  })),
  // Empty in a plan from before this field.
  structureWhy: z.string().default(''),
  winnerRule: z.string().nullable(),
});

const LanguageSchema: z.ZodType<Language> = z.enum(['bangla', 'english']);

const AdSchema: z.ZodType<Ad> = z.strictObject({
  id: z.string(),
  stage: StageNameSchema,
  customerType: z.string(),
  angle: z.string(),
  copy: z.array(z.strictObject({
    language: LanguageSchema, primaryText: z.string(), headline: z.string(),
  })),
  callToAction: z.string(),
  scene: z.string(),
  factsUsed: z.array(z.string()),
});

const CaptionSchema: z.ZodType<Caption> = z.strictObject({
  adId: z.string(),
  versions: z.array(z.strictObject({
    language: LanguageSchema,
    opening: z.string(),
    body: z.string(),
    callToAction: z.string(),
    hashtags: z.array(z.string()),
  })),
  factsUsed: z.array(z.string()),
});

const PostSchema: z.ZodType<Post> = z.strictObject({
  id: z.string(),
  purpose: z.string(),
  scene: z.string(),
  caption: CaptionSchema,
});

const IssueSchema: z.ZodType<Issue> = z.strictObject({
  adId: z.string(),
  part: z.enum(['ad', 'caption', 'image']),
  rule: z.string(),
  detail: z.string(),
  forOwner: z.string().optional(),
});

const TopicSchema = z.enum(TOPICS);

const FindingSchema: z.ZodType<Finding> = z.strictObject({
  topic: TopicSchema,
  summary: z.string(),
  url: z.string(),
  title: z.string(),
  readOn: z.iso.date(),
  eventDate: z.iso.date().optional(),
});

const UnreadSchema: z.ZodType<Unread> = z.strictObject({
  topic: TopicSchema,
  question: z.string().optional(),
  readOn: z.iso.date(),
  sources: z.array(z.strictObject({ title: z.string(), url: z.string() })),
  passages: z.array(z.strictObject({ text: z.string(), urls: z.array(z.string()) })),
  complete: z.boolean(),
  problem: z.string().optional(),
});

const ResearchSchema: z.ZodType<Research> = z.strictObject({
  searchesUsed: z.int().min(0),
  doneTopics: z.array(TopicSchema),
  failedTopics: z.array(TopicSchema),
  findings: z.array(FindingSchema),
  problems: z.array(z.string()),
  unread: UnreadSchema.optional(),
});

// Strict, so that a field this version does not know is never dropped without a word.
// A task that stores something new adds its optional field here.
export const PlanStateSchema = z.strictObject({
  version: z.literal(1),
  id: z.string(),
  createdAt: z.iso.datetime(),
  step: StepSchema,
  idea: z.string(),
  facts: z.array(FactSchema),
  optionalRounds: z.int().min(0),
  intakeDone: z.boolean(),
  acceptedLoss: z.boolean(),
  /** The user has confirmed what was understood from the idea. */
  ideaRead: z.boolean().optional(),
  /** Confirmed facts with a number in them, until the user says whether ads may show them. */
  toCheck: z.array(FactSchema).optional(),
  /** The user has been asked about the details seen in the photo. */
  photoChecked: z.boolean().optional(),
  /** Core keys and extra questions the user chose not to answer. */
  skipped: z.array(z.string()).optional(),
  /** Answers to ask for again, because a changed answer made the old ones wrong. */
  askAgain: z.array(z.enum(CORE_KEYS)).optional(),
  /** Keys of answers with a number, until the user says whether they fit the new price or currency. */
  recheck: z.array(z.string()).optional(),
  /** What the web said. Missing in plans that were past the questions before there was research. */
  research: ResearchSchema.optional(),
  /** The first half of the review, until the whole review is there. */
  buyersFound: z.strictObject(BUYERS_FIELDS).optional(),
  review: ReviewSchema.optional(),
  strategy: StrategySchema.optional(),
  /** What the user wants changed in the strategy, until the new strategy is there. */
  strategyChange: z.string().optional(),
  /** The changes that the user asked for and that are in the strategy. */
  strategyRequests: z.array(z.string()).optional(),
  /** Such changes that were lost when the strategy was written from the start. */
  lostRequests: z.array(z.string()).optional(),
  /** When the user approved the strategy. No ad is written before that. */
  approvedAt: z.iso.datetime().optional(),
  ads: z.array(AdSchema).optional(),
  captions: z.array(CaptionSchema).optional(),
  /** New posts for the calendar. Missing when it needs none, and in plans finished before there were any. */
  posts: z.array(PostSchema).optional(),
  /** The only posts to write and check, when the owner asks for the missing ones of a finished plan. */
  postsToWrite: z.array(z.string()).optional(),
  /** Problems that are still there after the rewrites. */
  issues: z.array(IssueSchema).optional(),
  /** plan.md is missing or older than this state, because it has not been written yet. */
  planUnwritten: z.boolean().optional(),
});
export type PlanState = z.infer<typeof PlanStateSchema>;

/** A plan that cannot be opened. The message is shown to the user as it is. */
export class PlanError extends Error {
  override name = 'PlanError';
}

export interface PlanStore {
  create(now: Date): Promise<PlanState>;
  save(s: PlanState): Promise<void>;
  load(id: string): Promise<PlanState>;
  dir(id: string): string;
  /**
   * Keeps other windows out of the plan until the function it gives is called. Throws PlanError if
   * another window has it open.
   */
  lock(id: string): Promise<() => Promise<void>>;
  /** The names of all saved plans, oldest first. */
  list(): Promise<string[]>;
  /** Where the finished plan is, or will be. */
  planFile(id: string): string;
  writePlan(id: string, markdown: string): Promise<void>;
  /** The text of plan.md, or undefined if there is none. */
  readPlan(id: string): Promise<string | undefined>;
  /** Copies plan.md to the next free plan-old-N.md. Gives its path, or undefined if there is such a copy. */
  keepOldPlan(id: string): Promise<string | undefined>;
  /**
   * Copies the photo into the plan folder and gives the name of the copy. `sourcePath` may be what
   * the user typed or the path from loadPhoto. Throws PhotoError or PlanError.
   */
  attachPhoto(id: string, sourcePath: string): Promise<string>;
}

const ID = /^\d{4}-\d{2}-\d{2}-[a-z0-9]{4}$/;
const PHOTO_ENDINGS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const;

function randomPart(): string {
  return randomInt(36 ** 4).toString(36).padStart(4, '0');
}

/** The user's own calendar date, not the date in London. */
export function localDate(now: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** Writes beside the file and then renames, so a stopped program leaves the old file whole. */
// A plan holds private figures and a photo, so other users of the computer may not read it. Where files have
// no such modes, these are ignored.
const PRIVATE_FOLDER = 0o700;
const PRIVATE_FILE = 0o600;

async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
  const temporary = `${file}.${randomPart()}.tmp`;
  try {
    await writeFile(temporary, data, { flush: true, mode: PRIVATE_FILE });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Keeps each plan in its own folder directly under `root`. */
export function filePlanStore(root: string): PlanStore {
  // Every path is built here, so no name can point outside root.
  function dir(id: string): string {
    if (!ID.test(id)) {
      throw new PlanError(`"${id}" is not a plan name. A plan name looks like 2027-01-31-a1b2.`);
    }
    return join(root, id);
  }

  async function save(state: PlanState): Promise<void> {
    const folder = dir(state.id);
    const checked = PlanStateSchema.parse(state);
    await writeAtomic(join(folder, 'state.json'), `${JSON.stringify(checked, null, 2)}\n`);
  }

  async function create(now: Date): Promise<PlanState> {
    // Leaves a folder that is already there as it is.
    await mkdir(root, { recursive: true, mode: PRIVATE_FOLDER });
    for (;;) {
      const id = `${localDate(now)}-${randomPart()}`;
      try {
        await mkdir(dir(id), { mode: PRIVATE_FOLDER });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw error;
      }
      const state: PlanState = {
        version: 1, id, createdAt: now.toISOString(), step: 'intake', idea: '', facts: [],
        optionalRounds: 0, intakeDone: false, acceptedLoss: false,
      };
      await save(state);
      return state;
    }
  }

  async function load(id: string): Promise<PlanState> {
    const file = join(dir(id), 'state.json');
    let content: string;
    try {
      content = await readFile(file, 'utf8');
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      throw new PlanError(missing
        ? `There is no plan called ${id}. There is no file ${file}.`
        : `The saved plan could not be opened: ${file}`,
      { cause: error });
    }
    const damaged = (cause?: unknown) => new PlanError(
      `The saved plan is damaged: ${file}. Restore that file from a copy, or start a new plan.`,
      { cause });
    let state: PlanState;
    try {
      state = PlanStateSchema.parse(JSON.parse(content));
    } catch (error) {
      throw damaged(error);
    }
    // Otherwise the next save would write into another plan's folder.
    if (state.id !== id) throw damaged();
    return state;
  }

  async function lock(id: string): Promise<() => Promise<void>> {
    const file = join(dir(id), 'session.lock');
    let release;
    try {
      release = await lockFile(file);
    } catch (error) {
      throw new PlanError(`The plan could not be opened, because this file could not be written: ${file}`,
        { cause: error });
    }
    if (!release) {
      throw new PlanError('This plan is already open in another window. Continue there, or close that '
        + `window first. If no other window is open, delete this file and try again: ${file}`);
    }
    return release;
  }

  async function attachPhoto(id: string, sourcePath: string): Promise<string> {
    const folder = dir(id);
    const { image } = await loadPhoto(sourcePath);
    const name = `photo.${PHOTO_ENDINGS[image.mediaType]}`;
    try {
      await writeAtomic(join(folder, name), Buffer.from(image.base64, 'base64'));
      // A plan folder may be shared, so a replaced photo must not stay behind.
      for (const ending of Object.values(PHOTO_ENDINGS)) {
        if (`photo.${ending}` !== name) await rm(join(folder, `photo.${ending}`), { force: true });
      }
    } catch (error) {
      throw new PlanError(
        `The photo could not be saved in ${folder}. Check that the folder exists and the disk has space, then try again.`,
        { cause: error });
    }
    return name;
  }

  async function list(): Promise<string[]> {
    try {
      const entries = await readdir(root, { withFileTypes: true });
      // A link could lead out of root, so only real folders count.
      return entries.filter((entry) => entry.isDirectory() && ID.test(entry.name))
        .map(({ name }) => name).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  const planFile = (id: string) => join(dir(id), 'plan.md');

  async function readPlan(id: string): Promise<string | undefined> {
    try {
      return await readFile(planFile(id), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async function keepOldPlan(id: string): Promise<string | undefined> {
    for (let number = 1; ; number += 1) {
      const copy = join(dir(id), `plan-old-${number}.md`);
      try {
        // Not a copy of the file itself, which would take over a mode that others can read.
        await writeFile(copy, await readFile(planFile(id)), { flag: 'wx', mode: PRIVATE_FILE });
        return copy;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        // Kept already, when writing the new file failed right after the copy.
        if ((await readFile(copy)).equals(await readFile(planFile(id)))) return undefined;
      }
    }
  }

  return {
    create, save, load, dir, lock, attachPhoto, list, planFile, readPlan, keepOldPlan,
    writePlan: (id, markdown) => writeAtomic(planFile(id), markdown),
  };
}
