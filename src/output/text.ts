// Text from the model or the owner may hold Markdown, HTML, newlines or terminal control codes.

/** The text on one line, for the terminal or for a place where structure must not change. */
export function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').replace(/\p{Cc}/gu, '').trim();
}

/** Text from the web on one line, without characters that nobody can see. */
export function visibleLine(text: string): string {
  return text.replace(/\s+/gu, ' ')
    // Bangla spelling needs a joiner (U+200C, U+200D) right after some letters, as in র‍্যাম and উদ্‌যাপন.
    .replace(/(?<!\p{Script=Bengali})[\u200c\u200d]|(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu, '')
    .trim();
}

/** The text as Markdown that shows as it is written. */
export function inline(text: string): string {
  return oneLine(text)
    .replace(/[\\`*_[\]<|~]|&(?=#?\w+;)/g, '\\$&')
    // Signs that start a block when they come first, and a "#" that a heading would swallow.
    .replace(/^(?=[#>+=-])/, '\\')
    .replace(/^(\d{1,9})(?=[.)])/, '$1\\')
    .replace(/(?<= )(?=#+$)/, '\\');
}

/** A block to copy from. Its fence is longer than any run of backticks inside. */
export function fenced(text: string): string {
  const body = text.replace(/\r\n?/g, '\n').replace(/(?![\n\t])\p{Cc}/gu, '');
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}\n${body}\n${fence}`;
}
