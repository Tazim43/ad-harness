import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { FIELDS, readAnswer } from '../src/answers.js';
import {
  CORE_KEYS, getFact, marginConflict, missingRequired, PLANNING_KEYS, type CoreKey, type Fact,
} from '../src/facts.js';
import { localDate, PlanStateSchema, type PlanState } from '../src/state.js';

export const SAMPLES_DIR = fileURLToPath(new URL('./samples/', import.meta.url));

const word = z.string().trim().min(1);
const coreKey = z.enum(CORE_KEYS);

const sampleSchema = z.strictObject({
  /** Every sample is made up, and its file says so. */
  sample: z.literal(true),
  note: word,
  idea: word,
  /** The answers that the idea already gives, so the first questions do not ask for them. */
  toldAtStart: z.array(coreKey),
  /** A photo file beside the sample. Without one, no picture is sent to the model. */
  photo: word.optional(),
  acceptedLoss: z.boolean().optional(),
  /** Answers as the owner would type them. Choices use their codes, such as "both". */
  facts: z.partialRecord(coreKey, word),
  /** Answers to extra questions. `ads` says whether an ad may show the answer. */
  details: z.array(z.strictObject({ about: word, text: word, ads: z.boolean() })).optional(),
});

export type Sample = z.infer<typeof sampleSchema> & { name: string; dir: string };

/** Stands in for the photo file of a sample that has none. */
export const NO_PHOTO = 'no-photo.png';

/** Reads the answers with the same rules as the tool uses for typed ones, on the day given. */
function factsOf(sample: z.infer<typeof sampleSchema>, now: Date): Fact[] {
  let facts: Fact[] = [];
  // In field order, because amounts need the currency first.
  for (const key of Object.keys(FIELDS) as CoreKey[]) {
    const typed = sample.facts[key];
    if (typed === undefined) continue;
    const read = readAnswer(key, typed, facts, 'you', localDate(now));
    if (!read.ok) throw new Error(`${key}: ${read.reason}`);
    facts = [...facts, read.fact];
  }
  const extra = (sample.details ?? []).map(({ about, text, ads }, index): Fact => ({
    key: `extra:${index + 1}`, label: about, text, source: 'you', ...(!ads && { private: true }),
  }));
  const photo: Fact = { key: 'photo', label: FIELDS.photo.label, text: NO_PHOTO, source: 'you' };
  return [...facts, photo, ...extra];
}

/** The sample as a plan whose questions are all answered, ready for the research. */
export function buildState(sample: Sample, base: PlanState): PlanState {
  return PlanStateSchema.parse({
    ...base, step: 'research', idea: sample.idea, facts: factsOf(sample, new Date(base.createdAt)), ideaRead: true,
    photoChecked: true, intakeDone: true, acceptedLoss: sample.acceptedLoss ?? false,
  });
}

function check(sample: z.infer<typeof sampleSchema>): void {
  const facts = factsOf(sample, new Date());
  const missing = missingRequired(facts);
  // The tool asks for these in every plan, although it can go on without them.
  for (const key of ['resalable', ...PLANNING_KEYS] as const) if (!getFact(facts, key)) missing.push(key);
  if (missing.length > 0) throw new Error(`facts are missing: ${missing.join(', ')}`);
  if (marginConflict(facts)) throw new Error('price, productCost and margin do not add up');
  const untold = sample.toldAtStart.filter((key) => !getFact(facts, key) || key === 'photo');
  if (untold.length > 0) throw new Error(`toldAtStart has no answer for: ${untold.join(', ')}`);
}

/** All samples in a folder, in the order of their names. An error names the file. */
export async function loadSamples(dir: string): Promise<Sample[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith('.json')).sort();
  return Promise.all(files.map(async (file) => {
    try {
      const sample = sampleSchema.parse(JSON.parse(await readFile(join(dir, file), 'utf8')));
      check(sample);
      return { ...sample, name: file.slice(0, -'.json'.length), dir };
    } catch (error) {
      throw new Error(`The sample ${file} cannot be used: ${(error as Error).message}`, { cause: error });
    }
  }));
}
