import { createInterface, type Interface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { toAsciiDigits } from './money.js';

export interface Ui {
  say(text: string): void;
  ask(question: string): Promise<string>;
  /** Gives the position of the chosen option, counted from 0. */
  choose(question: string, options: string[]): Promise<number>;
}

/** The user pressed Ctrl-C or Ctrl-D, or the input ended. */
export class StoppedError extends Error {
  override name = 'StoppedError';
  constructor() {
    super('Stopped. The answers you gave are saved.');
  }
}

/** A stand-in for tests: a string answers `ask`, a number answers `choose`. */
export class ScriptedUi implements Ui {
  readonly said: string[] = [];
  readonly asked: string[] = [];
  private readonly answers: (string | number)[];

  constructor(answers: (string | number)[]) {
    this.answers = [...answers];
  }

  say(text: string): void {
    this.said.push(text);
  }

  async ask(question: string): Promise<string> {
    const answer = this.next(question);
    if (typeof answer !== 'string') throw new Error(`Needs a typed answer, not ${answer}: ${question}`);
    return answer;
  }

  async choose(question: string, options: string[]): Promise<number> {
    const answer = this.next(question);
    if (typeof answer !== 'number' || options[answer] === undefined) {
      throw new Error(`Needs an option from 0 to ${options.length - 1}, not ${answer}: ${question}`);
    }
    return answer;
  }

  private next(question: string): string | number {
    this.asked.push(question);
    const answer = this.answers.shift();
    if (answer === undefined) throw new Error(`ScriptedUi has no answer left for: ${question}`);
    return answer;
  }
}

// Lines of one paste arrive together; typed lines do not.
const PASTE_MS = 50;

/** Talks to the user in the terminal. Call `close` at the end, or the program keeps waiting. */
export class TerminalUi implements Ui {
  private readonly terminal: Interface;
  private readonly lines: string[] = [];
  private closed = false;
  /** Wakes the question that is waiting for a line. */
  private wake: (() => void) | undefined;

  constructor(
    private readonly input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
    private readonly output: NodeJS.WritableStream = process.stdout,
  ) {
    this.terminal = createInterface({ input, output, prompt: '> ' });
    this.terminal.on('line', (line) => {
      this.lines.push(line);
      this.wake?.();
    });
    this.terminal.on('close', () => {
      this.closed = true;
      this.wake?.();
    });
    this.terminal.on('SIGINT', () => {
      const waiting = this.wake !== undefined;
      this.terminal.close();
      // With no question open, nobody would notice. Pass it on, so that Ctrl-C still works.
      if (!waiting) process.kill(process.pid, 'SIGINT');
    });
  }

  say(text: string): void {
    this.output.write(`${text}\n`);
  }

  async ask(question: string): Promise<string> {
    // Keys pressed before the question was shown are not an answer to it.
    if (this.input.isTTY) this.lines.length = 0;
    this.say(`\n${question}`);
    if (!this.closed) this.terminal.prompt();
    if (this.lines.length === 0 && !this.closed) {
      await new Promise<void>((resolve) => { this.wake = resolve; });
      this.wake = undefined;
    }
    const first = this.lines.shift();
    if (first === undefined) throw new StoppedError();
    if (!this.input.isTTY) return first;
    await sleep(PASTE_MS);
    return [first, ...this.lines.splice(0)].join('\n');
  }

  async choose(question: string, options: string[]): Promise<number> {
    const list = options.map((option, index) => `  ${index + 1}. ${option}`).join('\n');
    for (;;) {
      const typed = toAsciiDigits(await this.ask(`${question}\n${list}`)).trim();
      if (/^\d+$/.test(typed) && options[Number(typed) - 1] !== undefined) return Number(typed) - 1;
      this.say(`Please type a number from 1 to ${options.length}.`);
    }
  }

  close(): void {
    this.terminal.close();
  }
}
