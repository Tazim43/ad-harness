import { missingPosts, pendingPosts } from '../calendar.js';
import { buildImagePrompt } from '../image-prompt.js';
import type { PlanState } from '../state.js';
import type { Issue } from '../steps/ads.js';
import type { Post } from '../steps/posts.js';
import { captionBlocks } from './ads.js';
import { issueBlock } from './issues.js';
import { fenced, inline } from './text.js';

/** One new post, each problem beside the part it is about. */
function postBlocks({ id, purpose, scene, caption }: Post, issues: Issue[]): string[] {
  const about = (part: Issue['part']) =>
    issues.filter((one) => one.adId === id && one.part === part).map(issueBlock);
  return [
    `### New post ${inline(id)}: ${inline(purpose)}`,
    ...about('caption'),
    ...captionBlocks(caption),
    '**Image prompt** (paste it into an image generator and attach your product photo)',
    ...about('image'),
    fenced(buildImagePrompt(scene)),
  ];
}

/** Nothing for a plan that needs no new posts, or that was finished before there were any. */
export function postsSection(state: PlanState): string[] {
  const { posts = [], issues = [] } = state;
  const missing = missingPosts(state);
  const pending = pendingPosts(state).length;
  if (posts.length === 0 && missing.length === 0 && pending === 0) return [];
  return [
    '## New posts',
    'These are normal posts for your page, not ads. They are for the days when the captions of the ads are used up.',
    ...(pending === 0 ? [] : [`**${pending} new ${pending === 1 ? 'post is' : 'posts are'} not written yet.** `
      + `The ads are ready to use without them. To get the posts, type: \`ad-expert resume ${state.id}\``]),
    ...(missing.length === 0 ? []
      : [`**These posts are missing,** because the AI gave no usable answer for them: ${missing.map(inline).join(', ')}. `
        + 'Write them yourself, or post a little less often. The ads do not depend on them.']),
    ...posts.flatMap((post) => postBlocks(post, issues)),
  ];
}
