import { join } from 'node:path';
import {
  commandIn, describeFact, fieldFor, FIELDS, neededBefore, readAnswer, readPicks, type AnswerResult, type Command,
} from './answers.js';
import { addDays, dateInWords } from './dates.js';
import type { Deps } from './deps.js';
import {
  asksWithPrivateNumber, getFact, marginConflict, missingRequired, PLANNING_KEYS, publicFacts, setFact, type CoreKey, type Fact, type Source,
} from './facts.js';
import { BadOutputError, PhotoRefusedError } from './models/types.js';
import { loadPhoto, PhotoError } from './photo.js';
import { researchAgain } from './research.js';
import { localDate, PlanError, type PlanState } from './state.js';
import { chooseOne } from './steps/choose-one.js';
import { readIdea, type IdeaFact } from './steps/idea.js';
import { describePhoto } from './steps/photo.js';
import { isOpenField, MAX_OPTIONAL_ROUNDS, proposeQuestions, type Question } from './steps/questions.js';
import type { Ui } from './ui.js';

const MAX_PER_TURN = 3;
const SKIP_OPTION = 'I am not sure, skip this';
const KEEP_OPTION = 'Keep it as it is';
const SUGGESTED_POSTS = '3';

/** Ends the optional questions, also after a restart. */
const NO_MORE_ROUNDS = { optionalRounds: MAX_OPTIONAL_ROUNDS };

type Outcome = 'answered' | 'skipped' | 'enough';
type Reply = 'yes' | 'no' | Command;

/** The label of every fact that came from the photo. */
export const PHOTO_LABEL = 'Seen in the photo';

/**
 * Talks with the user until every required fact is known. Saves after each answer. Once the intake
 * is done, it only asks for what a changed fact has left open.
 */
export function runIntake(state: PlanState, deps: Deps): Promise<PlanState> {
  return new Intake(state, deps).run();
}

/** Asks for a new or a first answer, without saving it. Undefined if the user leaves it as it is. */
export function askNewAnswer(state: PlanState, deps: Deps, key: string): Promise<Fact | undefined> {
  return new Intake(state, deps).newAnswer(key);
}

/** Asks which cost per order the plan should use. Undefined if the user goes back. */
export function askPlannedCost(state: PlanState, deps: Deps): Promise<Fact | undefined> {
  return new Intake(state, deps).plannedCost();
}

/** Asks for the most the user expects to pay for one order. The plan cannot go on without it. */
export async function askCostCeiling(state: PlanState, deps: Deps): Promise<PlanState> {
  return { ...state, facts: setFact(state.facts, await new Intake(state, deps).costCeiling()) };
}

/** Does work that sends the photo. If the provider refuses the photo, the owner gives another one first. */
export async function withAcceptedPhoto(
  start: PlanState, deps: Deps, work: (state: PlanState) => Promise<PlanState>,
): Promise<PlanState> {
  for (let state = start; ;) {
    try {
      return await work(state);
    } catch (error) {
      if (!(error instanceof PhotoRefusedError)) throw error;
      deps.ui.say(error.message);
      // The work may have saved a part of its results.
      state = await new Intake(await deps.store.load(state.id), deps).otherPhoto();
    }
  }
}

/** What the calendar still needs. A start date that has passed counts as missing. */
export function openPlanning({ facts }: PlanState, { now }: Pick<Deps, 'now'>): CoreKey[] {
  return PLANNING_KEYS.filter((key) => {
    const fact = getFact(facts, key);
    return !fact || (key === 'startDate' && fact.text < localDate(now()));
  });
}

/** Asks for what the calendar needs, and saves each answer. The same state if nothing is open. */
export function askPlanning(state: PlanState, deps: Deps): Promise<PlanState> {
  return new Intake(state, deps).planning();
}

class Intake {
  /** The round of the open turn has not been counted yet. */
  private uncounted = false;

  constructor(private state: PlanState, private readonly deps: Deps) {}

  async run(): Promise<PlanState> {
    await this.hearIdea();
    for (;;) {
      const [again, ...askAgain] = this.state.askAgain ?? [];
      if (again) {
        if (isOpenField(this.deps, this.state, again)) await this.askTurn([this.defaultQuestion(again)], false);
        await this.update({ askAgain });
      } else if (this.state.recheck?.length) {
        await this.recheck(this.state.recheck);
      } else if (marginConflict(this.state.facts)) {
        await this.settleMargin();
      } else if (getFact(this.state.facts, 'photo') && !this.state.photoChecked) {
        await this.confirmPhoto();
      } else if (getFact(this.state.facts, 'returnCost')
        && isOpenField(this.deps, this.state, 'resalable')) {
        // The sums would otherwise assume "yes" without a word, so this comes even after "enough".
        await this.askTurn([this.defaultQuestion('resalable')], false);
      } else {
        const turn = await this.nextTurn();
        if (turn.length === 0) break;
        await this.askTurn(turn);
      }
    }
    await this.update({ intakeDone: true });
    return this.state;
  }

  async newAnswer(name: string): Promise<Fact | undefined> {
    const { ui } = this.deps;
    const old = getFact(this.state.facts, name);
    ui.say(old?.source === 'suggested' ? `I suggested "${describeFact(old)}". Type "skip" to keep it.`
      : old ? `Your answer now is "${describeFact(old)}". Type "skip" to keep it.`
      : 'Type "skip" to leave this open.');
    if (old?.key.startsWith('extra:')) {
      const answer = await this.typedExtra(`${old.label}\nWhat is the right answer?`,
        !old.private && !asksWithPrivateNumber(old.label, this.state.facts));
      return typeof answer === 'string' ? undefined
        : { ...extraFact([], old.label, answer.text, answer.open), key: old.key };
    }
    const key = name as CoreKey;
    const { question, choices } = this.field(key);
    if (choices) {
      const choice = await ui.chooseOr(question, [...Object.values(choices), KEEP_OPTION], commandIn);
      const code = typeof choice === 'number' ? Object.keys(choices)[choice] : undefined;
      return code === undefined ? undefined : this.chosen(key, code);
    }
    let source: Source = 'you';
    if (old?.source === 'estimate') {
      const choice = await ui.chooseOr('That is an estimate. Is the new figure a real one?',
        ['Yes, I know it', 'No, it is still my best guess', KEEP_OPTION], commandIn);
      if (choice !== 0 && choice !== 1) return undefined;
      if (choice === 1) source = 'estimate';
    }
    const answer = await this.typedFact(key, question, source);
    return typeof answer === 'string' ? undefined : answer;
  }

  async plannedCost(): Promise<Fact | undefined> {
    this.deps.ui.say('Type "skip" to go back without a change.');
    const answer = await this.typedFact('costCeiling', 'What cost per order should the plan use?');
    return typeof answer === 'string' ? undefined : answer;
  }

  costCeiling(): Promise<Fact> {
    this.deps.ui.say(FIELDS.costCeiling.why);
    return this.needed('costCeiling');
  }

  /** Another photo of the same product, so its details and everything else stay. */
  async otherPhoto(): Promise<PlanState> {
    await this.update({ facts: setFact(this.state.facts, await this.needed('photo')) });
    return this.state;
  }

  /** Asks until there is an answer, because the plan cannot go on without it. */
  private async needed(key: CoreKey): Promise<Fact> {
    for (;;) {
      const answer = await this.typedFact(key, FIELDS[key].question);
      if (typeof answer !== 'string') return answer;
      this.deps.ui.say(whyNeeded(key));
    }
  }

  /** Both questions come from code, and no answer is needed: the plan can go on with a suggestion. */
  async planning(): Promise<PlanState> {
    const { ui } = this.deps;
    const open = openPlanning(this.state, this.deps);
    const passed = getFact(this.state.facts, 'startDate');
    if (passed && open.includes('startDate')) ui.say(`The start date, ${dateInWords(passed.text)}, has passed.`);
    if (open.length > 0) showTurn(ui, open.map((key) => this.defaultQuestion(key)));
    let enough = false;
    for (const key of open) {
      const suggested = this.suggestion(key);
      const answer: Fact | Command = enough ? 'enough' : await this.typedFact(key, `${FIELDS[key].question}\n`
        + `I suggest ${key === 'startDate' ? `tomorrow, ${dateInWords(suggested.text)}` : suggested.text}. `
        + 'Type "skip" to use that.');
      enough = answer === 'enough';
      if (typeof answer !== 'string') {
        await this.remember(answer);
        continue;
      }
      await this.remember(suggested);
      ui.say(`I will use my suggestion. ${describeFact(suggested)}. You can change it when you see the strategy.`);
    }
    return this.state;
  }

  private field(key: CoreKey) {
    return fieldFor(key, this.state.facts);
  }

  private defaultQuestion(key: CoreKey): Question {
    const { question, why } = this.field(key);
    return { field: key, question, why, canAppearInAds: false };
  }

  private today(): string {
    return localDate(this.deps.now());
  }

  private suggestion(key: CoreKey): Fact {
    const text = key === 'startDate' ? addDays(this.today(), 1) : SUGGESTED_POSTS;
    const read = readAnswer(key, text, [], 'suggested', this.today());
    if (!read.ok) throw new Error(read.reason);
    return read.fact;
  }

  private async update(change: Partial<PlanState>): Promise<void> {
    this.state = { ...this.state, ...change };
    await this.deps.store.save(this.state);
  }

  private endOptional(): Promise<void> {
    return this.update(NO_MORE_ROUNDS);
  }

  /** Counts the round of the turn once. Saved with the first answer, so that no stop can part them. */
  private round(): Partial<PlanState> {
    if (!this.uncounted) return {};
    this.uncounted = false;
    return { optionalRounds: this.state.optionalRounds + 1 };
  }

  private remember(fact: Fact, more: Partial<PlanState> = {}): Promise<void> {
    const { facts, askAgain = [] } = this.state;
    // An amount from before the payer was known may be the cost of the shop or what it charges.
    const unclear = fact.key === 'deliveryPaidBy' && getFact(facts, 'deliveryCost') !== undefined;
    return this.update({
      facts: setFact(unclear ? facts.filter(({ key }) => key !== 'deliveryCost') : facts, fact),
      ...(unclear && { askAgain: [...askAgain, 'deliveryCost'] }), ...this.round(), ...more,
    });
  }

  /** An answer with a number may still hold the old price. */
  private async recheck([key, ...recheck]: string[]): Promise<void> {
    let { facts } = this.state;
    let more: Partial<PlanState> = {};
    const old = getFact(facts, key!);
    if (old) {
      const choice = await chooseOne(this.deps.ui,
        `The price or currency is new, and the ads may use this answer: "${describeFact(old)}".\n`
          + 'Is it still right?',
        ['Yes, it is still right', 'No, I will correct it',
          // The product and the place are needed for every plan.
          ...(old.key.startsWith('extra:') ? ['No, remove it'] : [])],
        'I need one of these, because an ad could show this number.');
      if (choice === 1) {
        const corrected = await this.newAnswer(old.key);
        if (!corrected) return;
        facts = setFact(facts, corrected);
        if (corrected.text !== old.text) more = researchAgain(this.state, old.key, this.deps.ui);
      } else if (choice === 2) {
        facts = facts.filter((fact) => fact !== old);
      }
      const kept = getFact(facts, old.key);
      if (kept && !old.private && !publicFacts(facts).includes(kept)) {
        this.deps.ui.say('That answer now stays out of the ads, because its question holds a number that the ads may not show.');
      }
    }
    await this.update({ facts, recheck, ...more });
  }

  // The first message

  private async hearIdea(): Promise<void> {
    const { ui } = this.deps;
    while (this.state.idea === '') {
      const idea = (await ui.ask('What do you want to sell, and what do you have in mind for the '
        + 'ads?\nA few words are enough. Bangla or English is fine.')).trim();
      if (idea === '' || commandIn(idea)) ui.say('Please tell me at least what the product is.');
      else await this.update({ idea });
    }
    if (!this.state.ideaRead) await this.readFirstMessage();
    await this.checkNumbers();
    if (this.state.intakeDone) return;
    ui.say('I will ask a few short questions to plan this with you. Type "skip" if you do not '
      + 'know an answer, or "enough" when you want to stop the extra questions.');
  }

  private async readFirstMessage(): Promise<void> {
    this.deps.ui.say('Thank you. Let me read that.');
    const found = await readIdea(this.deps, this.state.idea);
    const proposed = await this.factsFrom(found);
    const { facts, more } = proposed.length === 0 ? { facts: [] } : await this.confirmFacts(proposed);
    // Saved before the checks, so that stopping there loses nothing.
    await this.update({
      facts: facts.filter((fact) => !isShownNumber(fact)).reduce(setFact, this.state.facts),
      toCheck: facts.filter(isShownNumber),
      ideaRead: true, ...more,
    });
  }

  /** Asks about each waiting fact. Until then it is not among the facts, so no ad can use it. */
  private async checkNumbers(): Promise<void> {
    for (;;) {
      const [fact, ...toCheck] = this.state.toCheck ?? [];
      if (!fact) return;
      const shown = await this.mayShow(fact.text, 'No, keep it out of the ads');
      let { facts } = this.state;
      if (shown === 'yes') facts = setFact(facts, fact);
      // A product or place cannot be private, so it is asked again instead.
      else if (fact.key.startsWith('extra:')) facts = setFact(facts, { ...fact, private: true });
      await this.update({
        facts, toCheck, ...(shown === 'enough' && NO_MORE_ROUNDS),
      });
    }
  }

  /** Reads what the model found with the same rules as a typed answer. */
  private async factsFrom(found: IdeaFact[]): Promise<Fact[]> {
    const core = found.filter((item) => item.key !== 'extra');
    const namesCurrency = core.some(
      (item) => item.key === 'currency' && readAnswer('currency', item.text, []).ok);
    if (!namesCurrency && !getFact(this.state.facts, 'currency')
      && core.some((item) => FIELDS[item.key as CoreKey].kind === 'money')) {
      await this.askTurn([this.defaultQuestion('currency')]);
    }
    let known = this.state.facts;
    const proposed: Fact[] = [];
    // In field order, because amounts need the currency and the margin needs the price.
    for (const key of Object.keys(FIELDS) as CoreKey[]) {
      const item = core.find((candidate) => candidate.key === key);
      if (!item || getFact(known, key)) continue;
      // Without the payer, nobody can tell what the amount is. It is asked for later.
      if (key === 'deliveryCost' && !getFact(known, 'deliveryPaidBy')) continue;
      // Free text keeps the user's own words, not the model's.
      const read = readAnswer(key, FIELDS[key].kind === 'text' ? item.quote : item.text, known);
      if (!read.ok) continue;
      known = setFact(known, read.fact);
      proposed.push(read.fact);
    }
    for (const item of found.filter(({ key }) => key === 'extra')) {
      const fact = extraFact(known, 'From your message', item.quote, item.canAppearInAds);
      known = setFact(known, fact);
      proposed.push(fact);
    }
    return proposed;
  }

  /** The right facts, and what else to save with them. */
  private async confirmFacts(
    proposed: Fact[],
  ): Promise<{ facts: Fact[]; more?: Partial<PlanState> }> {
    const lines = proposed.map((fact) => describeFact(fact)
      + (isShown(fact) ? ' (may be used in the ads)' : ''));
    const right = await this.confirmList('This is what I understood:', lines);
    if (typeof right === 'string') {
      return { facts: [], ...(right === 'enough' && { more: NO_MORE_ROUNDS }) };
    }
    const confirmed = proposed.filter((_, index) => right.has(index));
    const wrong = (key: CoreKey) =>
      getFact(proposed, key) !== undefined && !getFact(confirmed, key);
    // An amount read with a wrong currency or checked against a wrong price must be asked again.
    return { facts: confirmed.filter((fact) => !(fact.key === 'margin' && wrong('price'))
      && !(fact.key === 'deliveryCost' && wrong('deliveryPaidBy'))
      && !(wrong('currency') && fact.value !== undefined
        && FIELDS[fact.key as CoreKey].kind === 'money')) };
  }

  /** Shows a numbered list and gives the positions the user says are right, or a command. */
  private async confirmList(intro: string, lines: string[]): Promise<Set<number> | Command> {
    const { ui } = this.deps;
    ui.say([intro, ...lines.map((line, index) => `  ${index + 1}. ${line}`)].join('\n'));
    for (;;) {
      const typed = await ui.ask(
        'Which of these are right? Type "all", "none", or the numbers, such as 1, 3.');
      const command = commandIn(typed);
      if (command) return command;
      const picks = readPicks(typed, lines.length);
      if (picks) return new Set(picks);
      ui.say('Please type only "all", "none", or the numbers of the ones that are right.');
    }
  }

  // Things to settle between turns

  private async settleMargin(): Promise<void> {
    const { facts } = this.state;
    const text = (key: CoreKey) => getFact(facts, key)!.text;
    const right = await this.decide(
      `These numbers do not fit together. With a price of ${text('price')}, which one is right?`,
      [`The product costs me ${text('productCost')}`, `I have ${text('margin')} left from each sale`],
      'I need one of these two to work out what you keep from each order.');
    if (right === 'enough') return this.endOptional();
    const wrong: CoreKey = right === 0 ? 'margin' : 'productCost';
    await this.update({ facts: facts.filter((fact) => fact.key !== wrong) });
  }

  private async confirmPhoto(): Promise<void> {
    const { ui, store } = this.deps;
    const seen = () => this.state.facts.filter((fact) => fact.source === 'photo');
    // After a stop, the details may already be saved.
    if (seen().length === 0) {
      ui.say('Looking at your photo.');
      const name = getFact(this.state.facts, 'photo')!.text;
      const { image } = await loadPhoto(join(store.dir(this.state.id), name));
      const found = await describePhoto(this.deps, image).catch((error: unknown) => {
        if (!(error instanceof PhotoRefusedError)) throw error;
        ui.say(error.message);
      });
      if (!found) {
        // Saved, so that a resume asks for another photo and does not send this one again.
        return this.update({ facts: this.state.facts.filter(({ key }) => key !== 'photo'),
          askAgain: ['photo', ...(this.state.askAgain ?? [])] });
      }
      const { details } = found;
      const facts = details.reduce((list, detail) =>
        setFact(list, { key: nextExtraKey(list), label: PHOTO_LABEL, text: detail, source: 'photo' }),
      this.state.facts);
      await this.update({ facts });
    }
    const details = seen();
    let { facts } = this.state;
    let more: Partial<PlanState> = {};
    if (details.length > 0) {
      const right = await this.confirmList(
        'This is what I see in the photo. Details you confirm may be used in the ads:',
        details.map((fact) => fact.text));
      if (right === 'enough') more = NO_MORE_ROUNDS;
      // After a command, nobody has checked the details, so they stay as they are.
      if (typeof right !== 'string') {
        const rejected = details.filter((_, index) => !right.has(index));
        facts = facts.filter((fact) => !rejected.includes(fact))
          .map((fact) => (details.includes(fact) ? { ...fact, source: 'you' } : fact));
      }
    }
    await this.update({ facts, photoChecked: true, ...more });
  }

  // Questions

  /** The next 1 to 3 questions. Empty when the intake is finished. */
  private async nextTurn(): Promise<Question[]> {
    const missing = missingRequired(this.state.facts);
    const defaults = () => this.pick(missing.map((key) => this.defaultQuestion(key)));
    if (this.state.intakeDone || this.state.optionalRounds >= MAX_OPTIONAL_ROUNDS) {
      if (missing.length > 0) {
        this.deps.ui.say(['I still need these to make the plan:',
          ...missing.map((key) => `  - ${this.field(key).label}`)].join('\n'));
      }
      return defaults();
    }
    this.deps.ui.say('Thinking about what to ask next.');
    const proposal = await proposeQuestions(this.deps, this.state).catch((error: unknown) => {
      if (error instanceof BadOutputError && missing.length > 0) return undefined;
      throw error;
    });
    if (!proposal) return defaults();
    const { questions, done } = proposal;
    if (done && missing.length === 0) return [];
    const turn = this.pick(questions);
    return turn.length > 0 ? turn : defaults();
  }

  /** Takes up to 3 open questions, each after the ones it depends on. */
  private pick(proposed: Question[]): Question[] {
    const turn: Question[] = [];
    const inTurn = (question: Question) => turn.some((other) => sameQuestion(other, question));
    for (const question of proposed) {
      if (!this.isOpen(question) || inTurn(question)) continue;
      const first = question.field === 'extra' ? [] : neededBefore(question.field)
        .map((key) => proposed.find((other) => other.field === key && isWorded(other))
          ?? this.defaultQuestion(key))
        .filter((needed) => this.isOpen(needed) && !inTurn(needed));
      if (turn.length + first.length < MAX_PER_TURN) turn.push(...first, question);
    }
    return turn;
  }

  private isOpen(question: Question): boolean {
    if (!isWorded(question)) return false;
    if (question.field !== 'extra') return isOpenField(this.deps, this.state, question.field);
    const { facts, skipped = [] } = this.state;
    return ![...facts.map((fact) => fact.label), ...skipped]
      .some((old) => plainWords(old) === plainWords(question.question));
  }

  /** `counts` is false for a question that code itself needs, which uses up no optional round. */
  private async askTurn(proposed: Question[], counts = true): Promise<void> {
    const payer = getFact(this.state.facts, 'deliveryPaidBy')?.text;
    // What the customer is charged is public, so the question must not leave any doubt about the amount.
    const turn = payer !== 'customer' ? proposed : proposed.map((question) =>
      (question.field === 'deliveryCost' ? this.defaultQuestion('deliveryCost') : question));
    const required: string[] = missingRequired(this.state.facts);
    this.uncounted = counts && turn.some(({ field }) => !required.includes(field));
    showTurn(this.deps.ui, turn);
    for (const question of turn) {
      // An earlier answer in this turn can make a question needless.
      if (!this.isOpen(question)) continue;
      const { field } = question;
      // Worded before the payer was known, so it may ask for the wrong amount.
      const { question: wording } = field === 'deliveryCost' && payer === undefined
        ? this.defaultQuestion(field) : question;
      const outcome = field === 'extra' ? await this.askExtra(question) : await this.askField(field, wording);
      if (outcome === 'enough') {
        // Code would ask this one again, although the user has just declined it.
        if (question.field === 'resalable') await this.skip('resalable', NO_MORE_ROUNDS);
        else if (this.state.optionalRounds < MAX_OPTIONAL_ROUNDS) await this.endOptional();
        return;
      }
    }
  }

  private async skip(what: string, more: Partial<PlanState> = {}): Promise<Outcome> {
    await this.update({
      skipped: [...(this.state.skipped ?? []), what], ...this.round(), ...more,
    });
    if (what === 'resalable') {
      this.deps.ui.say('I will assume that returned products can be sold again. If they cannot, '
        + 'each return costs you more than the plan shows.');
    }
    return 'skipped';
  }

  private async askExtra({ question, canAppearInAds }: Question): Promise<Outcome> {
    const answer = await this.typedExtra(question,
      canAppearInAds && !asksWithPrivateNumber(question, this.state.facts));
    if (answer === 'enough') return 'enough';
    if (answer === 'skip') return this.skip(question);
    await this.remember(extraFact(this.state.facts, question, answer.text, answer.open),
      answer.enough ? NO_MORE_ROUNDS : {});
    return answer.enough ? 'enough' : 'answered';
  }

  /** Asks until there is an answer or a command. `open` is true if the ads may show the answer. */
  private async typedExtra(
    question: string, canAppearInAds: boolean,
  ): Promise<{ text: string; open: boolean; enough: boolean } | Command> {
    const { ui } = this.deps;
    const shown = canAppearInAds ? `${question}\nYour answer may be used in the ads.` : question;
    for (;;) {
      const text = (await ui.ask(shown)).trim();
      if (text === '') {
        ui.say('Please type an answer, or "skip".');
        continue;
      }
      const command = commandIn(text);
      if (command) return command;
      const allowed = canAppearInAds ? await this.mayShow(text) : 'yes';
      if (allowed === 'no') continue;
      // A command at the check is no permission, but the answer itself was given.
      return { text, open: canAppearInAds && allowed === 'yes', enough: allowed === 'enough' };
    }
  }

  private async askField(key: CoreKey, question: string, source: Source = 'you'): Promise<Outcome> {
    const { ui } = this.deps;
    const { choices } = FIELDS[key];
    const required = missingRequired(this.state.facts).includes(key);
    if (choices) return this.askChoice(key, question, choices, required);
    for (;;) {
      const answer = await this.typedFact(key, question, source);
      if (typeof answer !== 'string') {
        await this.remember(answer);
        return 'answered';
      }
      if (answer === 'enough') return 'enough';
      if (!required) return this.skip(key);
      const instead = source === 'you' ? await this.withoutAnswer(key) : undefined;
      if (instead) return instead;
      ui.say(source === 'estimate' ? 'Even a rough number helps. I cannot do the sums without one.'
        : whyNeeded(key));
    }
  }

  /** Asks until there is an answer that can be used, or a command. Saves nothing. */
  private async typedFact(
    key: CoreKey, question: string, source: Source = 'you',
  ): Promise<Fact | Command> {
    const { ui } = this.deps;
    const { hint } = this.field(key);
    for (;;) {
      const typed = await ui.ask(hint ? `${question}\n${hint}` : question);
      const command = commandIn(typed);
      if (command) return command;
      const read = await this.read(key, typed, source);
      if (!read.ok) {
        ui.say(read.reason);
        continue;
      }
      if (read.note) ui.say(read.note);
      const allowed = isShown(read.fact) ? await this.mayShow(read.fact.text) : 'yes';
      if (allowed === 'yes') return read.fact;
      if (allowed !== 'no') return allowed;
    }
  }

  private async askChoice(
    key: CoreKey, question: string, choices: Record<string, string>, required: boolean,
  ): Promise<Outcome> {
    const codes = Object.keys(choices);
    const options = [...Object.values(choices), ...(required ? [] : [SKIP_OPTION])];
    const choice = required ? await this.decide(question, options, whyNeeded(key))
      : await this.deps.ui.chooseOr(question, options, commandIn);
    if (choice === 'enough') return 'enough';
    const code = choice === 'skip' ? undefined : codes[choice];
    if (code === undefined) return this.skip(key);
    await this.remember(this.chosen(key, code));
    return 'answered';
  }

  private chosen(key: CoreKey, code: string): Fact {
    const read = readAnswer(key, code, this.state.facts);
    if (!read.ok) throw new Error(read.reason);
    return read.fact;
  }

  /** A choice that cannot be skipped. A skip gets the reason, and the question again. */
  private async decide(
    question: string, options: string[], needed: string,
  ): Promise<number | 'enough'> {
    for (;;) {
      const choice = await this.deps.ui.chooseOr(question, options, commandIn);
      if (choice !== 'skip') return choice;
      this.deps.ui.say(needed);
    }
  }

  private async read(key: CoreKey, typed: string, source: Source): Promise<AnswerResult> {
    if (key !== 'photo') return readAnswer(key, typed, this.state.facts, source, this.today());
    try {
      const name = await this.deps.store.attachPhoto(this.state.id, typed);
      return { ok: true, fact: { key, label: FIELDS.photo.label, text: name, source: 'you' } };
    } catch (error) {
      if (error instanceof PhotoError || error instanceof PlanError) {
        return { ok: false, reason: error.message };
      }
      throw error;
    }
  }

  /** A public text can hold a harmless number, such as a size, but also a cost. */
  private async mayShow(text: string, no = 'No, I will type it again'): Promise<Reply> {
    if (!hasNumber(text)) return 'yes';
    const choice = await this.deps.ui.chooseOr(
      `The ads may show this exactly as you typed it: "${text}". Is that fine?`, ['Yes', no], commandIn);
    if (typeof choice === 'string') return choice;
    return choice === 0 ? 'yes' : 'no';
  }

  /** Another way to get a required number the user does not know. Undefined if there is none. */
  private async withoutAnswer(key: CoreKey): Promise<Outcome | undefined> {
    const { ui, playbooks } = this.deps;
    const guess = () => this.askField(
      key, `${FIELDS[key].question} Your best guess is fine. I will mark it as an estimate.`, 'estimate');
    if (key === 'deliveryCost' || key === 'returnCost') return guess();
    if (key === 'returnRate') {
      const percent = `${playbooks.structure.assumedReturnRatePercent}%`;
      const choice = await this.decide(
        `I can plan with ${percent}. It is only a starting guess, and I will mark it as an estimate.`,
        [`Use ${percent}`, 'I will give my own guess'],
        'I need one of these, because returned orders cost you money.');
      if (choice === 'enough') return 'enough';
      if (choice === 1) return guess();
      const read = readAnswer(key, percent, this.state.facts, 'estimate');
      if (!read.ok) throw new Error(read.reason);
      await this.remember(read.fact);
      return 'answered';
    }
    if (key === 'productCost') {
      ui.say('That is fine. There is another way to work it out.');
      const outcome = await this.askField('margin', FIELDS.margin.question);
      // One of the two is needed, so skipping both leads back to the product cost.
      return outcome === 'skipped' ? undefined : outcome;
    }
    return undefined;
  }
}

function showTurn(ui: Ui, turn: Question[]): void {
  ui.say(turn.map(({ question, why }, index) =>
    `${index + 1}. ${question}${why.trim() && `\n   Why: ${why.trim()}`}`).join('\n'));
}

function whyNeeded(key: CoreKey): string {
  return `I cannot make the plan without this. ${FIELDS[key].why} If you need time, press Ctrl-C. `
    + 'Your answers are saved.';
}

/** True for free text that ads may show word for word. */
function isShown(fact: Fact): boolean {
  return fact.key === 'product' || fact.key === 'location'
    || (fact.key.startsWith('extra:') && !fact.private);
}

const hasNumber = (text: string) => /\p{Nd}/u.test(text);

/** Free text for the ads that could hold a price, in the answer or in the question that is sent with it. */
export const isShownNumber = (fact: Fact) => isShown(fact) && (hasNumber(fact.text) || hasNumber(fact.label));

const isWorded = ({ question }: Question) => question.trim() !== '';

const plainWords = (text: string) =>
  text.normalize().toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

function sameQuestion(a: Question, b: Question): boolean {
  return a.field === b.field
    && (a.field !== 'extra' || plainWords(a.question) === plainWords(b.question));
}

function nextExtraKey(facts: Fact[]): string {
  const used = facts.map((fact) => Number(/^extra:(\d+)$/.exec(fact.key)?.[1] ?? 0));
  return `extra:${Math.max(0, ...used) + 1}`;
}

/** Private unless there is a clear yes, because an extra answer can hold a cost or a supplier. */
function extraFact(facts: Fact[], label: string, text: string, canAppearInAds: boolean): Fact {
  return {
    key: nextExtraKey(facts), label, text: text.trim(), source: 'you',
    ...(canAppearInAds !== true && { private: true }),
  };
}
