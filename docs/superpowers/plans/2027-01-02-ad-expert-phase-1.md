# Ad Expert Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A terminal tool that plans a Facebook/Instagram campaign with the user, then writes ads, captions and image prompts ready to paste.

**Architecture:** Code owns the step order, maths, campaign structure and checks. Each model task is one function with its own zod schema, called through a small provider interface. State is saved to disk after every answer and every step.

**Tech Stack:** Node 24, TypeScript (ESM, strict), zod 4, `@anthropic-ai/sdk` 1.x, `yaml`, vitest, tsx. Terminal input uses Node's built-in `readline/promises`, because `@inquirer/prompts` 10 needs a newer Node than the 24.14.1 installed here.

**Spec:** `docs/superpowers/specs/2027-01-02-ad-expert-design.md`

**Not in this phase:** web research, calendar, follow-up messages, results mode.

## Global Constraints

- The tool never generates images. Every image prompt contains this exact text: `Use the attached product photo. Keep the product exactly as it is in the photo: same shape, colour, label, text and proportions. Change only the background, lighting and scene.`
- At most 3 questions per turn. Optional questions stop after 4 rounds.
- All money is integer minor units. Rates are integer basis points (15% = 1500). Only `money.ts`, `structure.ts` and `rules.ts` calculate.
- Product and offer claims in ads come only from facts with source `you`.
- Estimates are labelled wherever shown. Output never promises sales.
- No shop, product, country or currency is built into the code.
- No ads are written before the user approves the strategy.
- Only files in `src/models/` import `@anthropic-ai/sdk`.
- Default model `claude-opus-5-6`. No key is ever written to disk.
- Unit tests use `FakeModel` and no network.
- User-facing text is plain language.
- Relative imports end in `.js`.

## Review Focus

1. **Photo from a phone:** HEIC file, quoted path, `~` or spaces. Expect the path to work, or a plain message naming the accepted formats. (Task 5)
2. **Money typed naturally:** `১,২০০`, `1,20,000`, `৳500`, `1000 taka`, `500-600`. Expect the right number, or the question again, never a wrong guess. (Task 1)
3. **Ctrl-C in the middle of a question:** expect earlier answers to be kept and a resume command to be shown. (Task 11)
4. **Past ads with spend but zero orders:** expect no division by zero and an honest note, then the estimate path. (Task 3)
5. **No API credentials or no credit:** expect a plain explanation with progress saved, not a stack trace. (Tasks 4 and 11)

## Files

```
src/money.ts         parse, format, break-even
src/structure.ts     expected cost, stages, warnings
src/rules.ts         stop / continue / raise numbers
src/playbooks.ts     load and validate playbooks/*.md
src/facts.ts         fact types, required fields, what ads may see
src/photo.ts         find, validate and copy the photo
src/state.ts         plan state schema, save, load
src/models/          types.ts, ask.ts, fake.ts, claude.ts, index.ts
src/steps/           questions.ts, idea.ts, photo.ts, review.ts, strategy.ts,
                     ads.ts, captions.ts, claims.ts, fix-image.ts
src/intake.ts        the guided conversation
src/image-prompt.ts  adds the fixed instruction
src/checks.ts        code checks
src/produce.ts       write, check, rewrite loop
src/output.ts        plan.md
src/flow.ts          step order and approval
src/ui.ts            Ui interface, terminal and scripted versions
src/cli.ts           commands
playbooks/*.md       editable ad knowledge
evals/               quality samples and runner
tests/               mirrors src/
```

---

### Task 1: Project setup and money

**Files:** Create `package.json`, `tsconfig.json`, `.gitignore`, `src/money.ts`. Test `tests/money.test.ts`.

**Interfaces:**
- Produces:
  - `type ParseResult = { ok: true; minor: number } | { ok: false; reason: string }`
  - `parseMoney(text: string, currency: string): ParseResult`
  - `parsePercent(text: string): { ok: true; bp: number } | { ok: false; reason: string }`
  - `toAsciiDigits(text: string): string`
  - `formatMoney(minor: number, currency: string): string`
  - `isCurrency(code: string): boolean`
  - `interface OfferNumbers { price: number; productCost: number; sellerDelivery: number; returnRateBp: number; returnCost: number; resalable: boolean }`
  - `breakEven(o: OfferNumbers): number`

- [ ] **Step 1: Scaffold.** Run `git init`. In `package.json`: `"type": "module"`, `"engines": {"node": ">=24"}`, `"bin": {"ad-expert": "dist/cli.js"}`, scripts `dev` = `tsx src/cli.ts`, `build` = `tsc`, `test` = `vitest run`, `typecheck` = `tsc --noEmit`. In `tsconfig.json`: `strict`, `noUncheckedIndexedAccess`, `module` and `moduleResolution` `NodeNext`, `rootDir` `src`, `outDir` `dist`. `.gitignore`: `node_modules`, `dist`, `plans`, `evals/out`, `.env`. Install the Tech Stack packages plus `typescript` and `@types/node`.

- [ ] **Step 2: Write the failing tests**

```ts
const bag = { price: 100000, productCost: 45000, sellerDelivery: 8000,
  returnRateBp: 1500, returnCost: 13000, resalable: true };

test('matches the spec example', () => expect(breakEven(bag)).toBe(38000));
test('adds product cost when returns cannot be resold', () =>
  expect(breakEven({ ...bag, resalable: false })).toBe(31250));
test('is negative when every order loses money', () =>
  expect(breakEven({ ...bag, productCost: 100000 })).toBeLessThan(0));
test('handles every order returned', () =>
  expect(breakEven({ ...bag, returnRateBp: 10000 })).toBe(-13000));

test.each([['1000', 100000], ['1,200', 120000], ['১,২০০', 120000],
  ['1,20,000', 12000000], ['৳500', 50000], ['1000 taka', 100000],
  ['99.50', 9950]])('parses %s', (text, minor) =>
  expect(parseMoney(text, 'BDT')).toEqual({ ok: true, minor }));
test.each(['500-600', 'about it', '', '-5', '1.000,50', '12.345', '5 or 6'])(
  'refuses %s', (text) => expect(parseMoney(text, 'BDT').ok).toBe(false));
test('uses the currency decimals', () =>
  expect(parseMoney('500', 'JPY')).toEqual({ ok: true, minor: 500 }));
test.each([['15', 1500], ['১৫%', 1500], ['2.5%', 250]])('parses %s percent', (t, bp) =>
  expect(parsePercent(t)).toEqual({ ok: true, bp }));
test('refuses more than 100 percent', () => expect(parsePercent('120').ok).toBe(false));
```

- [ ] **Step 3: Run** `npm test -- money`. Expected: FAIL, module not found.
- [ ] **Step 4: Implement `src/money.ts`.** Get decimals and formatting from `Intl.NumberFormat`. Accept exactly one number with an optional symbol or word before or after. Commas are thousands separators. Break-even, rounded down:

```ts
const profit = price - productCost - sellerDelivery;
const loss = returnCost + (resalable ? 0 : productCost);
Math.floor(((10000 - returnRateBp) * profit - returnRateBp * loss) / 10000);
```

- [ ] **Step 5: Run** `npm test -- money && npm run typecheck`. Expected: PASS, no type errors.
- [ ] **Step 6: Commit** `feat: project setup and money maths`.

---

### Task 2: Playbooks

**Files:** Create `src/playbooks.ts` and `playbooks/{questions,angles,offers,structure,objectives,image-prompts,captions,claims,meta-policy,measuring}.md`. Test `tests/playbooks.test.ts`.

**Interfaces:**
- Produces:
  - `interface StructureSettings { twoStagesFrom: number; threeStagesFrom: number; minOrdersPerStage: number; tinyBudgetOrders: number; split2: [number, number]; split3: [number, number, number]; days: { single: number; test: number; scale: number; warm: number }; costPerOrderPercentOfPrice: { low: number; high: number } | null; assumedReturnRatePercent: number }`
  - `interface MeasuringSettings { stopAfterBreakEvens: number; judgeAfterOrders: number; raiseBelowPercent: number; raiseAfterOrders: number; raiseByPercent: number }`
  - `type Channel = 'messenger' | 'whatsapp' | 'instagram' | 'website' | 'phone'`; `type Goal = 'orders' | 'messages' | 'awareness'`
  - `interface ObjectiveChoice { objective: string; conversionLocation: string; callToActions: string[] }`
  - `type ClaimKind = 'discount' | 'review' | 'scarcity' | 'guarantee' | 'salesPromise'`
  - `interface Playbooks { text: Record<PlaybookName, string>; structure: StructureSettings; measuring: MeasuringSettings; objectives: Record<Goal, Record<Channel, ObjectiveChoice>>; claimWords: Record<ClaimKind, string[]>; limits: { primaryText: number; headline: number; caption: number } }`
  - `type PlaybookName`: the ten file names without `.md`
  - `loadPlaybooks(dir: string): Promise<Playbooks>`; throws `PlaybookError` with a message containing file name and field

- [ ] **Step 1: Write the failing tests:**
  - `loads the shipped playbooks`: `loadPlaybooks('playbooks')` resolves, and every goal/channel pair has at least one call to action.
  - `names the file and field of a bad value`: copy the playbooks to a temp folder, set `twoStagesFrom: many`, expect an error matching `/structure\.md.*twoStagesFrom/`.
  - `names a missing file`: expect an error matching `/angles\.md/`.
  - `splits must total 100`: `split2: [40, 50]` is rejected.
- [ ] **Step 2: Run** `npm test -- playbooks`. Expected: FAIL.
- [ ] **Step 3: Implement the loader.** Settings are YAML between `---` lines at the top of a file, validated by a strict zod schema for that file. The Markdown below is the text given to the model.
- [ ] **Step 4: Check Meta facts.** Read Meta's current help pages for objective names, conversion locations, call-to-action labels, recommended text lengths and ad policies (personal attributes, before-and-after images, misleading claims). Put `checked: <date>` and the source links in `objectives.md`, `captions.md` and `meta-policy.md`. If a page cannot be read, write `checked: not verified` and tell the user.
- [ ] **Step 5: Write the playbooks.** Each is under one page, in plain language, for any shop. Settings:

```yaml
# structure.md
twoStagesFrom: 20
threeStagesFrom: 60
minOrdersPerStage: 10
tinyBudgetOrders: 5
split2: [40, 60]
split3: [30, 50, 20]
days: { single: 7, test: 5, scale: 10, warm: 7 }
costPerOrderPercentOfPrice: { low: 10, high: 30 }   # a starting guess, not market data
assumedReturnRatePercent: 15                        # a starting guess
# measuring.md
stopAfterBreakEvens: 3
judgeAfterOrders: 5
raiseBelowPercent: 70
raiseAfterOrders: 10
raiseByPercent: 20
```

  `claims.md` holds `claimWords`, in English and Bangla, for all five kinds. Examples: discount `% off`, `ছাড়`; review `customers love`, `রিভিউ`; scarcity `only a few left`, `স্টক সীমিত`; guarantee `guaranteed`, `গ্যারান্টি`; salesPromise `you will get orders`. `captions.md` holds `limits`, using the lengths found in Step 4.
- [ ] **Step 6: Run** `npm test -- playbooks`. Expected: PASS.
- [ ] **Step 7: Commit** `feat: editable playbooks`.

---

### Task 3: Campaign structure and measuring rules

**Files:** Create `src/structure.ts`, `src/rules.ts`. Test `tests/structure.test.ts`, `tests/rules.test.ts`.

**Interfaces:**
- Consumes: `StructureSettings`, `MeasuringSettings`.
- Produces:
  - `interface ExpectedCost { low: number; high: number; source: 'calculated' | 'estimate'; note?: string }`
  - `expectedCost(i: { price: number; pastSpend?: number; pastOrders?: number; ceiling?: number; range: StructureSettings['costPerOrderPercentOfPrice'] }): ExpectedCost | null`; `null` means "ask the user for a ceiling"
  - `type StageName = 'single' | 'test' | 'scale' | 'warm'`
  - `interface Stage { name: StageName; budget: number; days: number; dailyBudget: number; newAds: number; winnerSlots: number }`
  - `type Warning = 'tiny_budget' | 'cost_above_break_even' | 'loses_before_ads'`
  - `planStructure(i: { budget: number; expected: ExpectedCost; breakEven: number; settings: StructureSettings }): { expectedOrders: number; stages: Stage[]; warnings: Warning[] }`
  - `interface StageRules { stage: StageName; stopSpend: number; stopCostPerOrder: number; judgeAfterOrders: number; raiseCostPerOrder: number; raiseAfterOrders: number; raiseByPercent: number }`
  - `measuringRules(stages: Stage[], breakEven: number, s: MeasuringSettings): StageRules[]`

- [ ] **Step 1: Write the failing tests** (`plan(budget, cost = 30000, breakEven = 38000)` calls `planStructure` with the Task 2 settings)

```ts
const shape = (b: number) => plan(b).stages.map((s) => [s.name, s.budget]);

test('just under 20 orders stays one campaign', () =>
  expect(shape(599999)).toEqual([['single', 599999]]));
test('20 orders gives two stages with the minimum each', () =>
  expect(shape(600000)).toEqual([['test', 300000], ['scale', 300000]]));
test('60 orders gives three stages', () =>
  expect(shape(1800000)).toEqual([['test', 540000], ['scale', 900000], ['warm', 360000]]));
test('merges a stage that falls short', () => {
  const settings = { ...structureSettings, twoStagesFrom: 12 };
  expect(planStructure({ ...base, budget: 450000, settings }).stages).toHaveLength(1);
});
test('budgets always add up', () => {
  for (let b = 1; b < 5_000_000; b += 7919)
    expect(plan(b).stages.reduce((n, s) => n + s.budget, 0)).toBe(b);
});
test('every stage has 3 to 5 ads', () => {
  for (const b of [1000, 600000, 1800000]) for (const s of plan(b).stages) {
    expect(s.newAds + s.winnerSlots).toBeGreaterThanOrEqual(3);
    expect(s.newAds + s.winnerSlots).toBeLessThanOrEqual(5);
  }
});
test('warns about a tiny budget', () => {
  expect(plan(149999).warnings).toContain('tiny_budget');
  expect(plan(150000).warnings).not.toContain('tiny_budget');
});
test('warns at break-even', () =>
  expect(plan(600000, 38000).warnings).toContain('cost_above_break_even'));
test('warns when orders lose money before ads', () =>
  expect(plan(600000, 30000, 0).warnings).toContain('loses_before_ads'));

test('uses past results first', () =>
  expect(expectedCost({ price: 100000, pastSpend: 50000, pastOrders: 2, range }))
    .toEqual({ low: 25000, high: 25000, source: 'calculated' }));
test('spend with zero orders falls back with a note', () => {
  const r = expectedCost({ price: 100000, pastSpend: 50000, pastOrders: 0, range });
  expect(r).toMatchObject({ low: 10000, high: 30000, source: 'estimate' });
  expect(r?.note).toMatch(/no orders/i);
});
test('asks when there is no range', () =>
  expect(expectedCost({ price: 100000, range: null })).toBeNull());

test('rules come from break-even', () =>
  expect(measuringRules(plan(600000).stages, 38000, measuring)[0]).toMatchObject({
    stopSpend: 114000, stopCostPerOrder: 38000, raiseCostPerOrder: 26600 }));
test('stop spend never exceeds the stage budget', () =>
  expect(measuringRules(plan(60000).stages, 38000, measuring)[0]?.stopSpend).toBe(60000));
test('gives no rules without a positive break-even', () =>
  expect(measuringRules(plan(600000, 30000, 0).stages, 0, measuring)).toEqual([]));
```

- [ ] **Step 2: Run** `npm test -- structure rules`. Expected: FAIL.
- [ ] **Step 3: Implement.** Plan with `expected.high`, and round costs up. Minimum per stage is `minOrdersPerStage * expected.high`.
  - Two stages: `test = max(minimum, split2[0]%)`, `scale = rest`. If `scale` is under the minimum, use one stage.
  - Three stages: `test` and `warm` are each `max(minimum, share)`, `scale = rest`. If `scale` is under the minimum, use the two-stage rule.
  - New ads and winner slots: single 3/0, test 4/0 (5/0 with three stages), scale 2/2, warm 3/0.
  - `dailyBudget` is rounded down.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: campaign structure and measuring rules`.

---

### Task 4: Model provider

**Files:** Create `src/models/{types,ask,fake,claude,index}.ts`, `ad-expert.config.json`. Test `tests/models.test.ts`.

**Interfaces:**
- Produces:
  - `interface ImageInput { mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; base64: string }`
  - `interface ModelRequest<T> { label: string; system: string; prompt: string; schema: z.ZodType<T>; images?: ImageInput[] }`
  - `interface ModelProvider { name: string; generate<T>(req: ModelRequest<T>): Promise<unknown> }`
  - `class BadOutputError extends Error` (can be retried); `class ProviderError extends Error` (plain message, not retried)
  - `askModel<T>(provider: ModelProvider, req: ModelRequest<T>): Promise<T>`
  - `class FakeModel implements ModelProvider`: `constructor(replies: Record<string, unknown[]>)`, `calls: ModelRequest<unknown>[]`; an `Error` in the queue is thrown
  - `createProvider(config: { provider: string; model: string; effort: string }): ModelProvider`

- [ ] **Step 1: Write the failing tests:**
  - `returns a valid answer`.
  - `retries a wrong shape twice, then gives up`: queue `[{}, {}, {}]`, expect `BadOutputError` and `calls.length === 3`.
  - `recovers on the second try`.
  - `tells the model what was wrong on a retry`: the second call's prompt contains the zod issue path.
  - `does not retry a ProviderError`: `calls.length === 1`.
  - `rejects an unknown provider name`: the message lists the known names.
  - For the Claude adapter, pass a stub client: stop reasons `refusal`, `max_tokens` and `schema_enforcement_failed` each throw `BadOutputError`. An authentication error, and an error with `credit balance is too low`, each throw `ProviderError` with a message that says what to do.
- [ ] **Step 2: Run** `npm test -- models`. Expected: FAIL.
- [ ] **Step 3: Implement.** `askModel` always runs `schema.safeParse` itself, for every provider. The Claude adapter calls:

```ts
client.messages.parse({ model, max_tokens: 16000, system, messages,
  output_config: { effort, format: zodOutputFormat(schema) } });
```

  `zodOutputFormat` comes from `@anthropic-ai/sdk/helpers/zod`. Images go before the text as base64 blocks. Use `parsed_output` only when `stop_reason` is `end_turn`. A JSON error from `parse()` becomes `BadOutputError`. Map typed SDK errors, most specific first. Config default: `{"provider": "claude", "model": "claude-opus-5-6", "effort": "medium"}`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: swappable model provider`.

---

### Task 5: Facts, photo and saved state

**Files:** Create `src/facts.ts`, `src/photo.ts`, `src/state.ts`. Test `tests/facts.test.ts`, `tests/photo.test.ts`, `tests/state.test.ts`.

**Interfaces:**
- Produces:
  - `type Source = 'you' | 'calculated' | 'estimate' | 'photo' | 'web'`
  - `CORE_KEYS`: `product, photo, currency, price, productCost, margin, budget, deliveryCost, deliveryPaidBy, returnRate, returnCost, resalable, goal, location, channel, adLanguage, pastSpend, pastOrders, costCeiling`
  - `interface Fact { key: string; label: string; text: string; source: Source; value?: number }`; extra facts use keys `extra:1`, `extra:2`, and so on
  - `setFact(facts: Fact[], fact: Fact): Fact[]`; `getFact(facts, key): Fact | undefined`
  - `missingRequired(facts: Fact[]): CoreKey[]`
  - `offerNumbers(facts: Fact[]): OfferNumbers`
  - `marginConflict(facts: Fact[]): boolean`
  - `publicFacts(facts: Fact[]): Fact[]`: what the ad writer may see
  - `loadPhoto(input: string): Promise<{ path: string; image: ImageInput }>`; throws `PhotoError`
  - `PlanStateSchema`, `type PlanState`; `type Step = 'intake' | 'review' | 'strategy' | 'approval' | 'ads' | 'checks' | 'done'`
  - `interface PlanStore { create(now: Date): Promise<PlanState>; save(s: PlanState): Promise<void>; load(id: string): Promise<PlanState>; dir(id: string): string; attachPhoto(id: string, sourcePath: string): Promise<string> }`; `filePlanStore(root: string): PlanStore`

`PlanState` fields: `version: 1`, `id`, `createdAt`, `step`, `idea`, `facts`, `optionalRounds`, `intakeDone`, `acceptedLoss: boolean`, and optional `review`, `strategy`, `approvedAt`, `ads`, `captions`, `issues`. Their types come from Tasks 7 to 9. Until those tasks exist, leave them out, and each task adds its own.

- [ ] **Step 1: Write the failing tests:**
  - `missingRequired` returns everything except `margin`, `resalable`, `goal`, `pastSpend`, `pastOrders` and `costCeiling` for no facts. `productCost` is satisfied by `margin`.
  - `offerNumbers` gives `productCost = price - margin` when only margin is known, `sellerDelivery = 0` when the customer pays, and `resalable = true` by default.
  - `marginConflict` is true for price 100000, cost 45000, margin 50000, and false for margin 55000.
  - `publicFacts` leaves out `productCost`, `margin`, `budget`, `returnRate`, `returnCost`, `resalable`, `pastSpend`, `pastOrders`, `costCeiling` and `photo`. It leaves out `deliveryCost` when the seller pays. It contains only `source: 'you'`.
  - `loadPhoto` accepts `'/tmp/x/my bag.png'` with quotes, `~/…` and `my\ bag.png`. It rejects HEIC with a message containing `JPG, PNG or WebP`, a `.jpg` file whose content is text, a file over 5 MB with its size in the message, and a missing file.
  - The store round-trips a state. Saving leaves no `.tmp` file. A damaged `state.json` gives an error naming the file. `load('../x')` is refused.
- [ ] **Step 2: Run** `npm test -- facts photo state`. Expected: FAIL.
- [ ] **Step 3: Implement.** Detect the image type from the first bytes, not the extension. Save by writing a temporary file, then renaming it. Ids are `<date>-<4 random characters>`, because the product name is not known yet when a plan starts. The product name is the title of `plan.md`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: facts, photo and saved plans`.

---

### Task 6: Guided intake

**Files:** Create `src/ui.ts`, `src/intake.ts`, `src/steps/{questions,idea,photo}.ts`. Test `tests/intake.test.ts`.

**Interfaces:**
- Consumes: `askModel`, `Fact` helpers, `PlanStore`, `parseMoney`, `parsePercent`, `loadPhoto`.
- Produces:
  - `interface Ui { say(text: string): void; ask(question: string): Promise<string>; choose(question: string, options: string[]): Promise<number> }`
  - `class ScriptedUi implements Ui`: `constructor(answers: (string | number)[])`, `said: string[]`, `asked: string[]`
  - `class TerminalUi implements Ui`; `class StoppedError extends Error` for Ctrl-C
  - `interface Deps { model: ModelProvider; ui: Ui; playbooks: Playbooks; store: PlanStore; now: () => Date }`
  - `proposeQuestions(deps, state): Promise<{ questions: { field: string; question: string; why: string }[]; done: boolean }>` (label `questions`)
  - `readIdea(deps, idea): Promise<{ key: string; text: string; quote: string }[]>` (label `idea`)
  - `describePhoto(deps, image): Promise<{ details: string[] }>` (label `photo`)
  - `runIntake(state: PlanState, deps: Deps): Promise<PlanState>`

Behaviour:
- The first prompt asks for the product and rough idea. `readIdea` proposes facts. Code drops any whose `quote` is not in the idea text. The user confirms the rest in one question before they are stored as `you`.
- Each turn shows at most 3 questions with their reasons, then reads the answers one at a time. State is saved after each answer.
- If the model proposes nothing useful while required facts are missing, code asks for up to 3 of them using default wording.
- Money, percent and choice fields are parsed by code. A bad answer repeats the question with the reason.
- `skip` works for optional questions. For `deliveryCost` and `returnCost` it asks for a best guess, stored as `estimate`. For `returnRate` it offers the playbook figure, stored as `estimate` only after the user agrees.
- `enough` ends optional questions. If required facts are missing, it lists them and asks only for those.
- A margin conflict asks which number is right and removes the other.
- After the photo is added, the user confirms the details seen. Confirmed details become `you`. Others stay `photo`.

- [ ] **Step 1: Write the failing tests,** one per behaviour above, plus:
  - `never asks more than 3`: the model returns 5 questions, and only 3 are asked before the next model call.
  - `never repeats an answered question`.
  - `stops after 4 optional rounds` even when the model never says `done`.
  - `cannot skip the price`: answers `skip`, then `1000`, and `ui.asked` contains the price question twice.
  - `keeps answers when stopped`: the UI throws `StoppedError` on the second question, and the stored state holds the first answer.
- [ ] **Step 2: Run** `npm test -- intake`. Expected: FAIL.
- [ ] **Step 3: Implement.** The question prompt includes known facts, missing fields, and the `questions`, `offers` and `angles` playbooks. It asks for questions whose answers would change the plan. The user may answer in Bangla or English, and questions follow the language they use.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: guided intake conversation`.

---

### Task 7: Product review and strategy

**Files:** Create `src/steps/review.ts`, `src/steps/strategy.ts`. Modify `src/state.ts`. Test `tests/strategy.test.ts`.

**Interfaces:**
- Consumes: `breakEven`, `expectedCost`, `planStructure`, `measuringRules`, `askModel`.
- Produces:
  - `interface Numbers { breakEven: number; expected: ExpectedCost; expectedOrders: number; stages: Stage[]; warnings: Warning[]; rules: StageRules[] }`
  - `calculateNumbers(facts: Fact[], playbooks: Playbooks): Numbers | 'need_cost_ceiling'`
  - `interface Review { buyers: { who: string; why: string }[]; objections: { objection: string; answer: string }[]; warnings: string[] }`
  - `writeReview(deps, state, numbers: Numbers): Promise<Review>` (label `review`)
  - `interface Strategy { numbers: Numbers; campaigns: { stage: StageName; choice: ObjectiveChoice; audience: { description: string; ageMin: number; ageMax: number; interests: string[] }; why: string }[]; winnerRule: string | null }`
  - `writeStrategy(deps, state, numbers: Numbers, change?: string): Promise<Strategy>` (label `strategy`)

- [ ] **Step 1: Write the failing tests:**
  - `code warnings always appear in the review`, even when the model returns none.
  - `the model cannot change numbers`: the schema sent for `strategy` has no budget, days or objective field, and the result's stages equal `planStructure` output.
  - `one campaign per stage, in order`: a reply with a missing or extra stage is retried.
  - `objective follows goal and channel` from the playbook table.
  - `a change request reaches the model`, along with the earlier strategy.
  - `ages stay between 18 and 65`.
  - `asks for a ceiling when there is no range`.
- [ ] **Step 2: Run** `npm test -- strategy`. Expected: FAIL.
- [ ] **Step 3: Implement.** Money passed to the model is already formatted. Code writes the warning text in plain words with the real figures. `winnerRule` is written by code when a `scale` stage exists: lowest cost per order among ads with at least `judgeAfterOrders` orders, or the lowest cost per message if none has that many.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: product review and strategy`.

---

### Task 8: Ads, image prompts and captions

**Files:** Create `src/image-prompt.ts`, `src/steps/ads.ts`, `src/steps/captions.ts`. Modify `src/state.ts`. Test `tests/ads.test.ts`.

**Interfaces:**
- Produces:
  - `FIXED_IMAGE_TEXT: string`; `buildImagePrompt(scene: string): string`
  - `type Language = 'bangla' | 'english'`; `languagesOf(facts: Fact[]): Language[]`
  - `interface Ad { id: string; stage: StageName; customerType: string; angle: string; copy: { language: Language; primaryText: string; headline: string }[]; callToAction: string; scene: string; factsUsed: string[] }`; ids are `test-1`, `test-2`, and so on
  - `interface Caption { adId: string; versions: { language: Language; opening: string; body: string; callToAction: string; hashtags: string[] }[]; factsUsed: string[] }`
  - `interface Issue { adId: string; part: 'ad' | 'caption' | 'image'; rule: string; detail: string }`
  - `writeAds(deps, state, stage: Stage): Promise<Ad[]>` (label `ads`)
  - `rewriteAd(deps, state, ad: Ad, issues: Issue[]): Promise<Ad>` (label `rewrite-ad`)
  - `writeCaptions(deps, state, ads: Ad[]): Promise<Caption[]>` (label `captions`)
  - `rewriteCaption(deps, state, caption: Caption, issues: Issue[]): Promise<Caption>` (label `rewrite-caption`)

- [ ] **Step 1: Write the failing tests:**
  - `every image prompt contains the fixed text exactly once`, including when the scene already repeats it.
  - `private numbers never reach the ad writer`: with product cost 450 and margin 550, neither appears in the `ads` or `captions` prompts.
  - `the photo is sent with the ads request`.
  - `asks for exactly newAds ads`: a reply with the wrong count is retried.
  - `later stages know the angles already used`.
  - `both languages give two copies per ad and two versions per caption`.
  - `a rewrite keeps id and stage`, and its prompt contains the issue details.
- [ ] **Step 2: Run** `npm test -- ads`. Expected: FAIL.
- [ ] **Step 3: Implement.** Captions are a separate request that is told not to repeat the ad text. The scene covers setting, light, layout, empty space for text, and image shape. The prompt forbids added product features, fake reviews and before-and-after images.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: ads, image prompts and captions`.

---

### Task 9: Checks and rewrites

**Files:** Create `src/checks.ts`, `src/steps/claims.ts`, `src/produce.ts`. Modify `src/state.ts`. Test `tests/checks.test.ts`, `tests/produce.test.ts`.

**Interfaces:**
- Produces:
  - `checkAd(ad: Ad, ctx: CheckContext): Issue[]`; `checkCaption(c: Caption, ctx: CheckContext): Issue[]`; `checkSet(ads: Ad[], stages: Stage[]): Issue[]`
  - `interface CheckContext { facts: Fact[]; playbooks: Playbooks; languages: Language[]; callToActions: string[] }`
  - `findUnsupportedClaims(deps, state, ads: Ad[], captions: Caption[]): Promise<Issue[]>` (label `claims`)
  - `produceAds(state: PlanState, deps: Deps): Promise<PlanState>`: writes ads and captions, saving after each stage
  - `checkAndFix(state: PlanState, deps: Deps): Promise<PlanState>`: sets `ads`, `captions`, `issues`

Rules checked by code: `length`, `call_to_action`, `language`, `unknown_fact`, `number`, `claim_words`, `count`, `same_angle`.

- [ ] **Step 1: Write the failing tests** (facts: price 1000, `extra:1` = `10% off this week`, product cost 450)

```ts
test.each(['Only 1000 taka', 'মাত্র ১০০০ টাকা', 'Now 1,000'])('allows %s', (t) =>
  expect(rules(adWith(t))).not.toContain('number'));
test.each(['Only 900 taka', 'মাত্র ৯০০ টাকা', 'Costs us 450'])('catches %s', (t) =>
  expect(rules(adWith(t))).toContain('number'));
test('allows a discount the user gave', () =>
  expect(rules(adWith('10% off this week', ['extra:1']))).toEqual([]));
test('catches an invented discount', () =>
  expect(rules(adWith('Big discount, ছাড় চলছে'))).toContain('claim_words'));
test('never allows a sales promise', () =>
  expect(rules(adWith('you will get orders', ['extra:1']))).toContain('claim_words'));
test('catches English text in a Bangla copy', () =>
  expect(rules(banglaAdWith('Buy this bag today'))).toContain('language'));
test('catches the same angle with different spacing', () =>
  expect(checkSet([angle('Saves time'), angle(' saves  TIME ')], stages)
    .map((i) => i.rule)).toContain('same_angle'));
```

  Also test:
  - `rewrites a failed ad, then passes`.
  - `stops after two rewrites and keeps the issue`.
  - `rewrites only the failed items`.
  - `an unsupported claim found by the model triggers a rewrite`.
  - `a rewritten ad also gets a new caption`.
- [ ] **Step 2: Run** `npm test -- checks produce`. Expected: FAIL.
- [ ] **Step 3: Implement.** Compare numbers after `toAsciiDigits` and comma removal, and compare percentages separately from plain numbers. Allowed numbers come only from `publicFacts`. A claim word is allowed when a fact listed in `factsUsed` has source `you` and contains a word of the same kind. `salesPromise` is never allowed. `same_angle` compares text without case or extra spaces.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: checks and rewrites`.

---

### Task 10: The final plan file

**Files:** Create `src/output.ts`. Test `tests/output.test.ts`.

**Interfaces:**
- Produces: `renderStrategy(state: PlanState): string` for the approval screen; `renderPlan(state: PlanState): string` for `plan.md`

Order of `plan.md`: title; warnings; product review; numbers; campaigns, each with objective, audience, budget, days and reason, then its ads; captions beside their ads; measuring rules; what was not done.

- [ ] **Step 1: Write the failing tests:**
  - `labels estimates`: every line showing an estimated figure contains `estimate`.
  - `uses Ads Manager order`: campaign, ad set and ad headings appear in that order.
  - `every ad has copy-ready blocks` for primary text, headline, image prompt and caption.
  - `shows unresolved issues beside the ad` with the word `Check`.
  - `says no web research was done`.
  - `reminds the user to read ads before publishing`.
  - `says results are not guaranteed`.
  - `leaves out calendar and follow-up headings`.
  - `a caption containing backticks does not break its block`.
- [ ] **Step 2: Run** `npm test -- output`. Expected: FAIL.
- [ ] **Step 3: Implement** both functions as plain string builders.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: final plan file`.

---

### Task 11: Flow and commands

**Files:** Create `src/flow.ts`, `src/steps/fix-image.ts`, `src/cli.ts`. Test `tests/flow.test.ts`, `tests/cli.test.ts`.

**Interfaces:**
- Produces:
  - `runFlow(state: PlanState, deps: Deps): Promise<PlanState>`: continues from `state.step`, saves after every step, writes `plan.md` at the end
  - `fixImage(state: PlanState, deps: Deps, adId: string, problem: string): Promise<PlanState>` (label `fix-image`)
  - `main(argv: string[], deps?: Partial<Deps>): Promise<number>`: returns the exit code

Behaviour:
- When break-even is zero or less, offer: change a fact, or `Continue anyway`, which sets `acceptedLoss`.
- Approval offers: approve, change the strategy in words, or change a fact. Changing a fact clears `review`, `strategy`, `ads` and `captions`, and returns to `review`.
- Commands: `new`, `resume <plan>`, `fix-image <plan> <ad>`, and `help`. `new` says once per machine that details and the photo go to the model provider, which may keep them for 30 days.
- `StoppedError` and `ProviderError` print what happened and `ad-expert resume <id>`. Exit codes are 130 and 1.

- [ ] **Step 1: Write the failing tests:**
  - `runs from idea to plan.md` with `FakeModel` and `ScriptedUi`.
  - `writes no ads before approval`: stop at approval, and no call has the label `ads`.
  - `a strategy change asks for approval again`.
  - `changing the price recalculates break-even and clears old work`.
  - `a losing offer stops until the user accepts it`.
  - `resumes at the saved step` without repeating earlier model calls, for each step.
  - `Ctrl-C shows the resume command` and returns 130.
  - `a provider error is shown without a stack trace` and returns 1.
  - `fix-image changes only that ad`, keeps the fixed text, sends the photo, and updates `plan.md`.
  - `an unknown plan or ad lists the valid ones`.
- [ ] **Step 2: Run** `npm test -- flow cli`. Expected: FAIL.
- [ ] **Step 3: Implement.** The flow is one loop over `state.step`. Plans are saved in `plans/` under the current folder. Playbooks and config are read from the current folder if present, otherwise from the installed package.
- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run build`. Expected: all pass.
- [ ] **Step 5: Commit** `feat: full flow and commands`.

---

### Task 12: Quality samples, README and a real run

**Files:** Create `evals/run.ts`, `evals/samples/*.json`, `evals/scoring.md`, `README.md`. Modify `package.json` (script `eval` = `tsx evals/run.ts`).

- [ ] **Step 1: Write 6 samples** from different kinds of shops: clothing, home food, electronics accessory, handmade gift, a weak offer that loses money, and a tiny budget. Each has an idea, facts, and an optional photo path. Use at least two currencies and all three language choices. These are made-up products, marked as samples.
- [ ] **Step 2: Write the runner.** For each sample it saves the first round of proposed questions, runs the remaining steps with automatic approval, and writes `evals/out/<sample>/plan.md`. It prints the number of model calls and asks before starting, because real calls cost money.
- [ ] **Step 3: Write `scoring.md`.** Score 1 to 5 for question usefulness, ad variety, natural Bangla, honesty and editing needed. The user's score is final.
- [ ] **Step 4: Write `README.md`:** setup, sign-in (`ant auth login   # or set ANTHROPIC_API_KEY`), the three commands, how to edit playbooks, and what the tool does not do.
- [ ] **Step 5: Run everything without a key:** `npm test && npm run build && node dist/cli.js help`. Expected: pass, and help lists the commands.
- [ ] **Step 6: With the user's agreement and credentials,** run `ad-expert new` on one real product, then `npm run eval`. Report what was good and bad. If there are no credentials, say this step was not done.
- [ ] **Step 7: Commit** `feat: quality samples and README`.
