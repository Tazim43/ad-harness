#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { Deps } from './deps.js';
import { missingPosts } from './calendar.js';
import { dateInWords } from './dates.js';
import { getFact } from './facts.js';
import { runFlow } from './flow.js';
import { withAcceptedPhoto } from './intake.js';
import { BadOutputError, ProviderError, type ModelProvider } from './models/types.js';
import { oneLine } from './output/text.js';
import { PhotoError } from './photo.js';
import { needsPlanFile, savePlan, showPlan } from './plan-file.js';
import { PlaybookError } from './playbooks.js';
import { findModel, findPlaybooks, showNoticeOnce } from './setup.js';
import { filePlanStore, localDate, PlanError, type PlanState, type PlanStore } from './state.js';
import { askProblem, fixImage, picturesOf } from './steps/fix-image.js';
import { StoppedError, TerminalUi, type Ui } from './ui.js';

const HELP = `Ad Expert plans Facebook and Instagram ads with you.

  ad-expert new                     Start a plan
  ad-expert resume <plan>           Continue a plan
  ad-expert fix-image <plan> <ad>   Get a better image prompt for one ad or new post
  ad-expert help                    Show this help

Press Ctrl-C to stop at any time. Your answers are saved.
Plans are kept in the folder "plans" inside the folder you are in.`;

/** Errors whose message is written for the owner and repeats nothing from outside. */
const FOR_OWNER = [StoppedError, ProviderError, BadOutputError, PlanError, PhotoError, PlaybookError];

/** Runs one command and gives the exit code. */
export async function main(argv: string[], deps: Partial<Deps> = {}): Promise<number> {
  const ui = deps.ui ?? new TerminalUi();
  const close = () => { if (ui instanceof TerminalUi) ui.close(); };
  const stop = new AbortController();
  // While a question is open, the terminal itself notices Ctrl-C. This is for all other moments.
  const onInterrupt = () => {
    stop.abort(new StoppedError());
    close();
  };
  process.once('SIGINT', onInterrupt);
  const session = new Session(ui, deps, stop.signal);
  try {
    return await session.run(argv);
  } catch (error) {
    return await session.report(error);
  } finally {
    process.off('SIGINT', onInterrupt);
    await session.release();
    close();
  }
}

class Session {
  readonly store: PlanStore;
  /** The plan that is open, for the message after a stop. */
  private plan: string | undefined;
  /** Lets other windows open the plan again. */
  release: () => Promise<void> = async () => {};

  constructor(
    readonly ui: Ui, private readonly given: Partial<Deps>, private readonly signal: AbortSignal,
  ) {
    this.store = given.store ?? filePlanStore(join(process.cwd(), 'plans'));
  }

  async run(argv: string[]): Promise<number> {
    const { ui } = this;
    let positionals: string[];
    try {
      const args = parseArgs({
        args: argv, allowPositionals: true, options: { help: { type: 'boolean', short: 'h' } },
      });
      positionals = args.values.help ? ['help'] : args.positionals;
    } catch {
      ui.say(`I do not know this option: ${oneLine(argv.join(' '))}\n\n${HELP}`);
      return 1;
    }
    const [command = 'help', plan, ad, ...problem] = positionals;
    switch (command) {
      case 'help':
        ui.say(HELP);
        return 0;
      case 'new': return this.start();
      case 'resume': return this.resume(plan);
      case 'fix-image': return this.fixImage(plan, ad, problem.join(' ').trim());
      default:
        ui.say(`There is no command "${oneLine(command)}".\n\n${HELP}`);
        return 1;
    }
  }

  async report(error: unknown): Promise<number> {
    const { ui, plan } = this;
    const known = FOR_OWNER.some((type) => error instanceof type);
    ui.say(`\n${known ? (error as Error).message : 'Something went wrong that this tool did not expect.'}`);
    const state = plan && await this.store.load(plan).catch(() => undefined);
    if (state && state.step === 'posts' && !needsPlanFile(state, this.store)) {
      ui.say(`Your ads are ready: ${this.store.planFile(state.id)}\nThe new posts are not finished. `
        + `To get the posts, type: ad-expert resume ${state.id}`);
    } else if (plan) {
      ui.say(`Your work is saved in ${this.store.dir(plan)}\nTo continue, type: ad-expert resume ${plan}`);
    }
    return error instanceof StoppedError ? 130 : 1;
  }

  private async start(): Promise<number> {
    const deps = await this.deps();
    if (await this.signInMissing(deps.model)) return 1;
    await showNoticeOnce(this.ui);
    const state = await this.store.create(deps.now());
    this.plan = state.id;
    this.release = await this.store.lock(state.id);
    this.sayIfLate(await runFlow(state, this.stoppable(deps)));
    return 0;
  }

  private async resume(id: string | undefined): Promise<number> {
    const state = await this.open(id);
    if (!state) return 1;
    if (state.step === 'done') {
      // Needs no AI, so broken settings or a missing sign-in must not hide a finished plan.
      const shown = await showPlan(state, this);
      const missing = missingPosts(shown);
      if (missing.length > 0) return this.offerPosts(shown, missing);
      return 0;
    }
    const deps = await this.deps();
    if (await this.signInMissing(deps.model)) return 1;
    this.sayIfLate(await runFlow(state, this.stoppable(deps)));
    return 0;
  }

  /** The dates of a plan stay as they were approved, so the owner must know when they no longer fit. */
  private sayIfLate({ facts }: PlanState): void {
    const start = getFact(facts, 'startDate')?.text;
    const today = localDate((this.given.now ?? (() => new Date()))());
    if (start === undefined || start >= today) return;
    this.ui.say(`The planned start, ${dateInWords(start)}, has passed. Start when you are ready, and move the dates of `
      + 'the campaigns by as many days.'
      + (getFact(facts, 'postsPerWeek')?.value === 0 ? '' : ' Publish the posts in the same order, from today.'));
  }

  /** Writes the missing posts of a finished plan, if the owner clearly says yes. The rest stays as it is. */
  private async offerPosts(state: PlanState, missing: string[]): Promise<number> {
    this.sayIfLate(state);
    const typed = await this.ui.ask(`Write the ${missing.length} missing ${missing.length === 1 ? 'post' : 'posts'} now? `
      + 'Type "yes" to write them. Anything else leaves the plan as it is.');
    if (!['yes', 'হ্যাঁ'.normalize()].includes(typed.normalize().trim().toLowerCase())) return 0;
    const deps = await this.deps();
    if (await this.signInMissing(deps.model)) return 1;
    const next = await savePlan({ ...state, step: 'posts', postsToWrite: missing }, state, this);
    await runFlow(next, this.stoppable(deps));
    return 0;
  }

  private async fixImage(id: string | undefined, adId: string | undefined, told: string): Promise<number> {
    const { ui } = this;
    const state = await this.open(id);
    if (!state) return 1;
    const pictures = picturesOf(state);
    const picture = pictures.find((one) => one.id === adId);
    if (!picture) {
      const kinds = (word: string) =>
        (pictures.some(({ kind }) => kind === 'post') ? `ad${word} or new post${word}` : `ad${word}`);
      const wrong = adId === undefined ? `Please name the ${kinds('')}.`
        : `This plan has no ${kinds('')} "${oneLine(adId)}".`;
      ui.say(pictures.length === 0
        ? `This plan has no ads yet. To continue it, type: ad-expert resume ${state.id}`
        : [`${wrong} It has these ${kinds('s').replace(' or ', ' and ')}:`,
          ...pictures.map(({ id: name, about }) => `  ${name}  ${oneLine(about)}`),
          `For example: ad-expert fix-image ${state.id} ${pictures[0]!.id}`].join('\n'));
      return 1;
    }
    const given = await this.deps();
    if (await this.signInMissing(given.model)) return 1;
    const deps = this.stoppable(given);
    const problem = told || await askProblem(deps, picture);
    await withAcceptedPhoto(state, deps, (current) => fixImage(current, deps, picture.id, problem));
    return 0;
  }

  /** Opens a plan from the list, so that no typed path ever reaches the disk. */
  private async open(id: string | undefined): Promise<PlanState | undefined> {
    const { ui, store } = this;
    const ids = await store.list();
    if (id === undefined || !ids.includes(id)) {
      const wrong = id === undefined ? 'Please name the plan.' : `There is no plan "${oneLine(id)}" here.`;
      ui.say(ids.length === 0 ? `${wrong} There are no plans in this folder. To start one, type: ad-expert new`
        : [`${wrong} These are your plans:`, ...await Promise.all(ids.map((one) => this.describe(one)))].join('\n'));
      return undefined;
    }
    // Before reading, so that no other window can change the plan after that.
    this.release = await store.lock(id);
    const state = await store.load(id);
    this.plan = id;
    return state;
  }

  private async describe(id: string): Promise<string> {
    const about = await this.store.load(id).then(
      ({ facts, idea }) => getFact(facts, 'product')?.text || idea || 'nothing in it yet',
      () => 'cannot be opened');
    return `  ${id}  ${oneLine(about).slice(0, 60)}`;
  }

  private async deps(): Promise<Deps> {
    const { given, ui, store } = this;
    return {
      ui, store, now: given.now ?? (() => new Date()),
      playbooks: given.playbooks ?? await findPlaybooks(),
      model: given.model ?? await findModel(),
    };
  }

  /** Says so before the owner has answered anything, if it can be known without the network. */
  private async signInMissing(model: ModelProvider): Promise<boolean> {
    const problem = await model.signInProblem?.();
    if (problem) this.ui.say(problem);
    return problem !== undefined;
  }

  /** With requests that end at once on Ctrl-C, so that the steps stop where their work is saved. */
  private stoppable(deps: Deps): Deps {
    const { signal } = this;
    const { model } = deps;
    async function untilStopped<T>(send: () => Promise<T>): Promise<T> {
      signal.throwIfAborted();
      const stopped = Promise.withResolvers<never>();
      const onStop = () => stopped.reject(signal.reason);
      signal.addEventListener('abort', onStop, { once: true });
      try {
        return await Promise.race([send(), stopped.promise]);
      } finally {
        signal.removeEventListener('abort', onStop);
      }
    }
    return {
      ...deps,
      model: {
        name: model.name,
        generate: (req) => untilStopped(() => model.generate({ ...req, signal })),
        ...(model.search && {
          search: (req) => untilStopped(() => model.search!({ ...req, signal })),
        }),
      },
    };
  }
}

// npm starts the command through a link, so both paths are resolved first.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main(process.argv.slice(2));
}
