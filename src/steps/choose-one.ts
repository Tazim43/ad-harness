import { commandIn } from '../answers.js';
import type { Ui } from '../ui.js';

/** A choice that "skip" and "enough" cannot make. They get the reason, and the question again. */
export async function chooseOne(
  ui: Ui, question: string, options: string[], needed: string,
): Promise<number> {
  for (;;) {
    const choice = await ui.chooseOr(question, options, commandIn);
    if (typeof choice === 'number') return choice;
    ui.say(needed);
  }
}
