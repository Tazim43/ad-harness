import { NOT_BACKED, UNKNOWN_FACT } from '../checks.js';
import { CORE_KEYS } from '../facts.js';
import type { Post } from '../steps/posts.js';
import type { Ad, Issue } from '../steps/ads.js';
import { inline } from './text.js';

// Every issue is shown once: beside its ad or new post, at its campaign, or at the top.

const NOT_CHECKED = 'claims_not_checked';

// Only names that no one writes in ordinary text, so that a word such as "iPhone" stays.
const FIELD_NAMES = ['factsUsed', 'primaryText', 'callToActions?', 'adId', 'customerType',
  ...CORE_KEYS.filter((key) => /[A-Z]/.test(key))];
const INTERNAL_NAME = new RegExp(`\\b(?:${FIELD_NAMES.join('|')})\\b|\\bextra:\\d`);

/** For a sentence of the claim checker that the owner should not see. */
const GENERAL: Record<string, string> = {
  unsupported_claim: 'Nothing you told us for ads backs up this claim. Take it out unless it is true.',
  meta_policy: 'This may break Meta\'s ad rules. Check the wording before you publish.',
  untrue_image: 'The picture described here may show something untrue. Check the generated picture '
    + 'with care.',
};

/**
 * What the owner reads. A `detail` without owner wording is shown as it is, except where it speaks
 * to the writer, which plans saved before the owner wording do.
 */
export function ownerText({ rule, detail, forOwner }: Issue): string {
  if (forOwner) return forOwner;
  const general = GENERAL[rule];
  if (general && INTERNAL_NAME.test(detail)) {
    // The quoted words come first, and are the text being checked.
    return `${/^"[\s\S]*?": /.exec(detail)?.[0] ?? ''}${general}`;
  }
  if (rule === 'unknown_fact') return UNKNOWN_FACT;
  if (rule === 'claim_words') return detail.replace(/ No fact listed in "factsUsed".*$/s, ` ${NOT_BACKED}`);
  if (rule === 'number') {
    return detail.replace(/^The facts for ads do not/, 'Your answers for ads do not')
      .replace(/ Take it out, or use the exact number from a fact\.$/, ' Take it out if it is not right.');
  }
  return detail;
}

export const issueBlock = (issue: Issue) =>
  `**${issue.rule === NOT_CHECKED ? 'Check: claims not checked' : 'Check'}.** ${inline(ownerText(issue))}`;

/** True when a note stands beside one of these parts, or when nobody checked the claims. */
export const hasCheck = (issues: Issue[], id: string, parts: Issue['part'][]) =>
  issues.some(({ adId, part, rule }) => adId === id && (parts.includes(part) || rule === NOT_CHECKED));

const ids = (items: string[]) => items.map(inline).join(', ');

/** How many of the ads, or of the new posts, have an issue, and which claims nobody checked. */
function countLines(all: string[], issues: Issue[], [one, many]: [one: string, many: string]): string[] {
  const flagged = all.filter((id) => issues.some(({ adId }) => adId === id));
  const unchecked = all.filter((id) =>
    issues.some(({ adId, rule }) => adId === id && rule === NOT_CHECKED));
  return [
    flagged.length > 0
      ? `**${flagged.length} of ${all.length} ${many} ${flagged.length === 1 ? 'needs' : 'need'} checking before you publish:** `
        + `${ids(flagged)}. Look for the word Check beside them.`
      : `The checks found no problem in any single ${one}. They are not perfect.`,
    ...(unchecked.length > 0
      ? [`**Check: claims were not checked** for ${ids(unchecked)}. Read every claim in them yourself.`]
      : []),
  ];
}

/** The summary for the top of the plan, with the issues that belong to no ad or campaign. */
export function checkSummary(
  ads: Ad[], posts: Post[], campaigns: string[], issues: Issue[] | undefined,
): string[] {
  if (ads.length === 0 && !issues?.length) return ['No ads have been written yet.'];
  if (!issues) {
    return ['**Check.** These ads have not been checked yet. Check every claim and every price.'];
  }
  const known = new Set([...ads, ...posts].map(({ id }) => id));
  const atCampaign = issues.filter(({ adId }) => !known.has(adId) && campaigns.includes(adId));
  const elsewhere = issues.filter(({ adId }) => !known.has(adId) && !campaigns.includes(adId));
  return [
    ...countLines(ads.map(({ id }) => id), issues, ['ad', 'ads']),
    ...(posts.length > 0 ? countLines(posts.map(({ id }) => id), issues, ['new post', 'new posts']) : []),
    ...(atCampaign.length > 0
      ? ['**Check.** There are also notes about a whole campaign, shown under that campaign.'] : []),
    ...elsewhere.map(issueBlock),
  ];
}
