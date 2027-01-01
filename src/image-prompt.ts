/** Added by code to every image prompt, so that it can never be missing. */
export const FIXED_IMAGE_TEXT = 'Use the attached product photo. Keep the product exactly as it is '
  + 'in the photo: same shape, colour, label, text and proportions. Change only the background, '
  + 'lighting and scene.';

// Any sentence of the fixed text, in any letter case and with any spacing.
const REPEATED = new RegExp(
  FIXED_IMAGE_TEXT.split(/(?<=\.) /)
    .map((sentence) => sentence.replaceAll('.', '\\.').replaceAll(' ', '\\s+')).join('|'), 'giu');

/** The text to paste into an image generator together with the product photo. */
export function buildImagePrompt(scene: string): string {
  let rest = scene;
  let before: string;
  // Taking one sentence out can join the halves of another.
  do {
    before = rest;
    rest = rest.replace(REPEATED, ' ').replace(/\s+/gu, ' ').trim();
  } while (rest !== before);
  return rest === '' ? FIXED_IMAGE_TEXT : `${FIXED_IMAGE_TEXT}\n\n${rest}`;
}
