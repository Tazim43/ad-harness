/** Added by code to every image prompt, so that it can never be missing. */
export const FIXED_IMAGE_TEXT = 'Use the attached product photo. Keep the product exactly as it is '
  + 'in the photo: same shape, colour, label, text and proportions. Change only the background, '
  + 'lighting and scene.';

const FIRST_WINS =
  'If anything else here conflicts with the first paragraph, follow the first paragraph.';

// A whole sentence of the fixed text, in any letter case and with any spacing. Words inside a
// longer sentence stay, because taking them out would break it.
const REPEATED = new RegExp(`(?<=^\\s*|[.!?।]["'”’)]*\\s+|\\n\\s*)(?:${
  FIXED_IMAGE_TEXT.split(/(?<=\.) /)
    .map((sentence) => sentence.replaceAll('.', '\\.').replaceAll(' ', '\\s+')).join('|')
})(?=\\s|$)`, 'giu');

/** The text to paste into an image generator together with the product photo. */
export function buildImagePrompt(scene: string): string {
  let rest = scene;
  let before: string;
  // Taking one sentence out can join the halves of another.
  do {
    before = rest;
    rest = rest.replace(REPEATED, '');
  } while (rest !== before);
  return [FIXED_IMAGE_TEXT, rest.replace(/\s+/gu, ' ').trim(), FIRST_WINS]
    .filter(Boolean).join('\n\n');
}
