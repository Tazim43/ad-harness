import { NOT_BACKED, UNKNOWN_FACT } from '../checks.js';
import type { Ad, Issue } from '../steps/ads.js';
import { inline } from './text.js';

// Every issue is shown once: beside its ad, at its campaign, or at the top.

const NOT_CHECKED = 'claims_not_checked';

/**
 * What the owner reads. A `detail` without owner wording is shown as it is, except where it speaks
 * to the writer, which plans saved before the owner wording do.
 */
export function ownerText({ rule, detail, forOwner }: Issue): string {
  if (forOwner) return forOwner;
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

const ids = (items: string[]) => items.map(inline).join(', ');

/** The summary for the top of the plan, with the issues that belong to no ad or campaign. */
export function checkSummary(
  ads: Ad[], campaigns: string[], issues: Issue[] | undefined,
): string[] {
  if (ads.length === 0 && !issues?.length) return ['No ads have been written yet.'];
  if (!issues) {
    return ['**Check.** These ads have not been checked yet. Check every claim and every price.'];
  }
  const adIds = new Set(ads.map(({ id }) => id));
  const flagged = ads.filter(({ id }) => issues.some(({ adId }) => adId === id));
  const unchecked = ads.filter(({ id }) =>
    issues.some(({ adId, rule }) => adId === id && rule === NOT_CHECKED));
  const atCampaign = issues.filter(({ adId }) => !adIds.has(adId) && campaigns.includes(adId));
  const elsewhere = issues.filter(({ adId }) => !adIds.has(adId) && !campaigns.includes(adId));
  const verb = flagged.length === 1 ? 'needs' : 'need';
  return [
    flagged.length > 0
      ? `**${flagged.length} of ${ads.length} ads ${verb} checking before you publish:** `
        + `${ids(flagged.map(({ id }) => id))}. Look for the word Check beside them.`
      : 'The checks found no problem in any single ad. They are not perfect.',
    ...(unchecked.length > 0
      ? [`**Check: claims were not checked** for ${ids(unchecked.map(({ id }) => id))}. `
        + 'Read every claim in them yourself.']
      : []),
    ...(atCampaign.length > 0
      ? ['**Check.** There are also notes about a whole campaign, shown under that campaign.'] : []),
    ...elsewhere.map(issueBlock),
  ];
}
