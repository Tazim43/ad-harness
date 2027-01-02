import { buildImagePrompt } from '../image-prompt.js';
import type { Ad, Issue, Language } from '../steps/ads.js';
import type { Caption } from '../steps/captions.js';
import { issueBlock } from './issues.js';
import { fenced, inline, oneLine } from './text.js';

const LANGUAGE_NAMES: Record<Language, string> = { bangla: 'Bangla', english: 'English' };

const copyBlock = (label: string, text: string) => [`**${label}**`, fenced(text)];

export function captionBlocks(caption: Caption | undefined): string[] {
  if (!caption) return ['No caption has been written for this ad.'];
  return caption.versions.flatMap(({ language, opening, body, callToAction, hashtags }) =>
    copyBlock(`Caption (${LANGUAGE_NAMES[language]})`,
      // As it is posted, with an empty line between the parts.
      [opening, body, callToAction, hashtags.join(' ')].filter(Boolean).join('\n\n')));
}

/** One ad with its caption, each problem beside the part it is about. */
export function adBlocks(ad: Ad, caption: Caption | undefined, issues: Issue[]): string[] {
  const about = (part: Issue['part']) =>
    issues.filter((one) => one.adId === ad.id && one.part === part).map(issueBlock);
  const wrongButton = issues.some(({ adId, rule }) => adId === ad.id && rule === 'call_to_action');
  return [
    `#### Ad ${inline(ad.id)}: ${inline(ad.angle)}`,
    ...about('ad'),
    `For: ${inline(ad.customerType)}`,
    ...copyBlock('Ad name', oneLine(`${ad.id} ${ad.angle}`)),
    ...ad.copy.flatMap(({ language, primaryText, headline }) => [
      ...copyBlock(`Primary text (${LANGUAGE_NAMES[language]})`, primaryText),
      ...copyBlock(`Headline (${LANGUAGE_NAMES[language]})`, headline),
    ]),
    wrongButton ? '**Call to action:** see the note above'
      : `**Call to action** (choose this button): ${inline(ad.callToAction)}`,
    '**Image prompt** (paste it into an image generator and attach your product photo)',
    ...about('image'),
    fenced(buildImagePrompt(ad.scene)),
    '##### Caption for a normal post with this picture',
    ...about('caption'),
    ...captionBlocks(caption),
  ];
}
