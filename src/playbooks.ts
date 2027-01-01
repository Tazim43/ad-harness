import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LineCounter, parseDocument } from 'yaml';
import { z } from 'zod';

const PLAYBOOK_NAMES = ['questions', 'angles', 'offers', 'structure', 'objectives',
  'image-prompts', 'captions', 'claims', 'meta-policy', 'measuring'] as const;
export type PlaybookName = (typeof PLAYBOOK_NAMES)[number];

export type Channel = 'messenger' | 'whatsapp' | 'instagram' | 'website' | 'phone';
export type Goal = 'orders' | 'messages' | 'awareness';
export type ClaimKind = 'discount' | 'review' | 'scarcity' | 'guarantee' | 'salesPromise';

export interface StructureSettings {
  twoStagesFrom: number;
  threeStagesFrom: number;
  minOrdersPerStage: number;
  tinyBudgetOrders: number;
  split2: [number, number];
  split3: [number, number, number];
  days: { single: number; test: number; scale: number; warm: number };
  costPerOrderPercentOfPrice: { low: number; high: number } | null;
  assumedReturnRatePercent: number;
}

export interface MeasuringSettings {
  stopAfterBreakEvens: number;
  judgeAfterOrders: number;
  raiseBelowPercent: number;
  raiseAfterOrders: number;
  raiseByPercent: number;
}

export interface ObjectiveChoice {
  objective: string;
  conversionLocation: string;
  callToActions: string[];
}

export interface Playbooks {
  text: Record<PlaybookName, string>;
  structure: StructureSettings;
  measuring: MeasuringSettings;
  objectives: Record<Goal, Record<Channel, ObjectiveChoice>>;
  /** Whole words and phrases, in Unicode NFC form. */
  claimWords: Record<ClaimKind, string[]>;
  limits: { primaryText: number; headline: number; caption: number };
}

/** A playbook that cannot be used. The message is for the person who edited it. */
export class PlaybookError extends Error {
  override name = 'PlaybookError';
}

// Every `error` below completes the sentence "It must be ...".

const count = z.int({ error: 'a whole number, 1 or more' }).min(1);
const percent = (from: number) =>
  z.int({ error: `a whole number from ${from} to 100, without a % sign` }).min(from).max(100);
const TEXT = 'text, with "quotes" around it if it is only a number';
const words = z.string({ error: TEXT })
  .transform((text) => text.trim().normalize())
  .pipe(z.string().min(1, TEXT));
const wordList = z.array(words, { error: 'a list with at least one entry' }).min(1);

function group<Shape extends z.ZodRawShape>(shape: Shape) {
  const names = Object.keys(shape).join(', ');
  return z.strictObject(shape, { error: `a group with these fields: ${names}` });
}

const SPLIT2 = 'two whole numbers that add up to 100, for example [40, 60]';
const SPLIT3 = 'three whole numbers that add up to 100, for example [30, 50, 20]';
const totals100 = (parts: number[]) => parts.reduce((sum, part) => sum + part, 0) === 100;

const structureSchema: z.ZodType<StructureSettings> = group({
  twoStagesFrom: count,
  threeStagesFrom: count,
  minOrdersPerStage: count,
  tinyBudgetOrders: count,
  split2: z.tuple([percent(1), percent(1)], { error: SPLIT2 }).refine(totals100, SPLIT2),
  split3: z.tuple([percent(1), percent(1), percent(1)], { error: SPLIT3 })
    .refine(totals100, SPLIT3),
  days: group({ single: count, test: count, scale: count, warm: count }),
  costPerOrderPercentOfPrice: group({ low: percent(1), high: percent(1) })
    .refine((range) => range.low <= range.high, 'a range where low is not more than high')
    .nullable(),
  assumedReturnRatePercent: percent(0),
}).refine((s) => s.twoStagesFrom < s.threeStagesFrom, {
  path: ['threeStagesFrom'], error: 'more than twoStagesFrom',
});

const measuringSchema: z.ZodType<MeasuringSettings> = group({
  stopAfterBreakEvens: count,
  judgeAfterOrders: count,
  raiseBelowPercent: percent(1),
  raiseAfterOrders: count,
  raiseByPercent: percent(1),
});

const choice = group({ objective: words, conversionLocation: words, callToActions: wordList });
const byChannel = group({
  messenger: choice, whatsapp: choice, instagram: choice, website: choice, phone: choice,
});

// When the facts from Meta were last compared with Meta's own pages, and which pages.
const metaCheck = {
  checked: z.string({ error: 'a date such as 2027-01-31, or the words: not verified' })
    .regex(/^(\d{4}-\d{2}-\d{2}|not verified)$/),
  sources: z.array(z.url({ protocol: /^https?$/, error: 'a web link that starts with https://' }), { error: 'a list of web links' }),
};

const objectivesSchema = group({
  ...metaCheck,
  objectives: group({ orders: byChannel, messages: byChannel, awareness: byChannel }),
});
const captionsSchema = group({
  ...metaCheck,
  limits: group({ primaryText: count, headline: count, caption: count }),
});
const policySchema = group(metaCheck);
const claimsSchema = group({
  claimWords: group({
    discount: wordList, review: wordList, scarcity: wordList,
    guarantee: wordList, salesPromise: wordList,
  }),
});

interface PlaybookFile {
  file: string;
  settings: unknown;
  text: string;
}

async function readPlaybook(dir: string, name: PlaybookName): Promise<PlaybookFile> {
  const file = `${name}.md`;
  let content: string;
  try {
    content = await readFile(join(dir, file), 'utf8');
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    throw new PlaybookError(
      `${file} ${missing ? 'is missing from' : 'could not be opened in'} the playbooks folder (${dir}).`,
      { cause: error },
    );
  }
  const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
  let settings: unknown;
  if (lines[0]?.trimEnd() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
    if (end < 0) {
      throw new PlaybookError(
        `${file}: the settings at the top must end with a line that holds only ---.`);
    }
    settings = parseSettings(file, lines.slice(1, end).join('\n'));
    lines.splice(0, end + 1);
  }
  const text = lines.join('\n').trim();
  if (text === '') throw new PlaybookError(`${file} has no text. Write the advice for the AI in it.`);
  return { file, settings, text };
}

function parseSettings(file: string, yaml: string): unknown {
  const lineCounter = new LineCounter();
  const document = parseDocument(yaml, { lineCounter, prettyErrors: false });
  const error = document.errors[0];
  if (error) {
    // The settings start on the second line of the file.
    const line = lineCounter.linePos(error.pos[0]).line + 1;
    throw new PlaybookError(`${file}: the settings cannot be read near line ${line}. `
      + 'Check the spaces, brackets and quotes there. '
      + 'Text that starts with a sign such as % needs "quotes" around it.');
  }
  return document.toJS();
}

function check<T>(schema: z.ZodType<T>, { file, settings }: PlaybookFile): T {
  if (settings === undefined || settings === null) {
    throw new PlaybookError(
      `${file} has no settings. They belong at the top of the file, between two lines that hold only ---.`);
  }
  const result = schema.safeParse(settings);
  if (result.success) return result.data;
  const problems = result.error.issues.flatMap((issue) => describeIssue(issue, settings));
  throw new PlaybookError(problems.map((problem) => `${file}: ${problem}`).join('\n'));
}

function describeIssue(issue: z.core.$ZodIssue, settings: unknown): string[] {
  // A list position such as 0 is shown as "entry 1".
  const field = (path: PropertyKey[]) => path.reduce<string>((name, key) =>
    typeof key === 'number' ? `${name}, entry ${key + 1},` : name ? `${name}.${String(key)}` : String(key),
  '') || 'The settings block';
  if (issue.code === 'unrecognized_keys') {
    return issue.keys.map((key) =>
      `${field([...issue.path, key])} is not a setting this file uses. Check the spelling, or remove it.`);
  }
  const value = issue.path.reduce<unknown>(
    (inside, key) => (inside as Record<PropertyKey, unknown> | undefined)?.[key], settings);
  const now = value === undefined ? 'is missing'
    : value === null || value === '' ? 'is empty'
    : `is ${typeof value === 'string' ? `"${value}"` : JSON.stringify(value)}`;
  return [`${field(issue.path)} ${now}. It must be ${issue.message}.`];
}

/** Reads and checks all playbooks. Throws PlaybookError for the first file with a problem. */
export async function loadPlaybooks(dir: string): Promise<Playbooks> {
  const files = {} as Record<PlaybookName, PlaybookFile>;
  for (const name of PLAYBOOK_NAMES) files[name] = await readPlaybook(dir, name);
  check(policySchema, files['meta-policy']);
  return {
    text: Object.fromEntries(
      PLAYBOOK_NAMES.map((name) => [name, files[name].text])) as Record<PlaybookName, string>,
    structure: check(structureSchema, files.structure),
    measuring: check(measuringSchema, files.measuring),
    objectives: check(objectivesSchema, files.objectives).objectives,
    claimWords: check(claimsSchema, files.claims).claimWords,
    limits: check(captionsSchema, files.captions).limits,
  };
}
