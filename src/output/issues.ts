import type { Ad, Issue } from '../steps/ads.js';
import { inline } from './text.js';

// Every issue is shown once: beside its ad, at its campaign, or at the top.

const NOT_CHECKED = 'claims_not_checked';

export const issueBlock = ({ rule, detail }: Issue) =>
  `**${rule === NOT_CHECKED ? 'Check: claims not checked' : 'Check'}.** ${inline(detail)}`;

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
