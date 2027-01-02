import { z } from 'zod';
import { planCalendar } from '../calendar.js';
import { monthOf } from '../dates.js';
import type { Deps } from '../deps.js';
import { asData, askModel } from '../models/ask.js';
import type { Playbooks } from '../playbooks.js';
import type { PlanState } from '../state.js';
import { languagesOf, photoDetails, photoOf, SCENE_FIELD, type Issue, type Language } from './ads.js';
import { captionFields, versionsRule, type Caption } from './captions.js';
import {
  buyersBlock, problemsBlock, publicFactsBlock, sceneRules, text, writerSystem,
} from './prompt-parts.js';

/** What a post is for. None of them is to sell. */
export const PURPOSES = ['Show the product in use', 'Answer a worry', 'Explain a detail',
  'Help to choose or care', 'Ask people a question'] as const;

/** A normal post for a day of the calendar that no ad caption fills. */
export interface Post {
  /** Given by the calendar, such as `post-1`. */
  id: string;
  /** One of PURPOSES when it is written. */
  purpose: string;
  /** Only what goes around the product. buildImagePrompt makes the full image prompt. */
  scene: string;
  /** Its `adId` is the id of the post. */
  caption: Caption;
}

/** The most posts that one request writes. */
export const POSTS_AT_ONCE = 5;

const postFields = (languages: Language[]) => ({
  purpose: z.enum(PURPOSES),
  scene: SCENE_FIELD,
  ...captionFields(languages, 'One small step for the reader that fits this post'),
});

function toPost(id: string, { purpose, scene, versions, factsUsed }: Omit<Post, 'id' | 'caption'> & Omit<Caption, 'adId'>): Post {
  return { id, purpose, scene, caption: { adId: id, versions, factsUsed } };
}

const ROLE = 'You write normal posts for the page of the shop: a caption, and a scene for its picture. '
  + 'They are not ads. They are for people who follow the page or come across it, so most of them do not sell.';

const postSystem = (languages: Language[], playbooks: Playbooks) => writerSystem(ROLE, languages,
  ['captions', 'image-prompts', 'claims', 'meta-policy'], playbooks);

/** Who the campaigns are for. Without the interests, which are only settings. */
const audienceBlock = ({ strategy }: PlanState) => `Who the shop wants to reach:
${asData('audience', (strategy?.campaigns ?? []).map(({ audience: { description, ageMin, ageMax } }) =>
    ({ description, ageMin, ageMax })))}`;

const openingsOf = (caption: Caption | undefined) => caption?.versions.map(({ opening }) => opening) ?? [];

/** What the owner will already post, apart from the posts named. */
function alreadyThere({ ads = [], captions = [], posts = [] }: PlanState, without: string[]): string {
  const others = posts.filter(({ id }) => !without.includes(id));
  return `${ads.length === 0 ? '' : `

The pictures of these ads are posted too, each with its own caption. Do not use their openings or scenes again, even in other words:
${asData('ads', ads.map(({ id, angle, scene }) =>
    ({ angle, openings: openingsOf(captions.find(({ adId }) => adId === id)), scene })))}`}${others.length === 0 ? '' : `

These other posts are written already. A purpose may come back, but only with a new idea, a new opening and a new scene:
${asData('other posts', others.map(({ purpose, caption, scene }) =>
    ({ purpose, openings: openingsOf(caption), scene })))}`}`;
}

/** One post in three, so that the owner's page does not only sell. */
const mayAskForOrder = (id: string) => Number(id.replace('post-', '')) % 3 === 0;

function orderRule(ids: string[]): string {
  const selling = ids.filter(mayAskForOrder);
  return selling.length === 0
    ? 'None of these posts asks for an order.'
    : `Only these may ask for an order: ${selling.join(', ')}. That is allowed, not required.`;
}

/** The month of each post. The calendar holds more than this, such as events from the web. */
function monthsLine(state: PlanState, ids: string[]): string {
  const days = planCalendar(state) ?? [];
  const months = ids.flatMap((id) => {
    const day = days.find(({ post }) => post?.id === id);
    return day ? [`${id} in ${monthOf(day.date)}`] : [];
  });
  return months.length === 0 ? '' : `
- When they are posted: ${months.join(', ')}. Use this only to fit the light, clothes and weather of the season where the buyers live. Name no holiday or event, because nobody has confirmed one.`;
}

const postRules = (state: PlanState, ids: string[], languages: Language[], playbooks: Playbooks) => `Each post:
- ${versionsRule(languages, playbooks)}
- "purpose" says what the post is for:
  - "Show the product in use": an everyday moment with it.
  - "Answer a worry": only a worry that a fact answers.
  - "Explain a detail": one thing that the facts say, told plainly.
  - "Help to choose or care": only advice that the facts support.
  - "Ask people a question": something that is easy and pleasant to answer in a comment.
- ${orderRule(ids)} In every other post, the call to action is a lighter step that fits the purpose, such as answering a question, saving the post or asking the shop something. This goes before what the playbook says about the call to action.
- If the facts are few, an honest and simple post is better than invented content. Never invent a customer story, a review, something from behind the scenes of the shop, or a tip that claims something about the product which no fact supports.${monthsLine(state, ids)}
${sceneRules('this post')}`;

/** Writes these posts of the calendar, at most POSTS_AT_ONCE, in one request. */
export async function writePosts(deps: Deps, state: PlanState, ids: string[]): Promise<Post[]> {
  if (ids.length === 0) return [];
  if (ids.length > POSTS_AT_ONCE) throw new RangeError(`One request writes at most ${POSTS_AT_ONCE} posts.`);
  const languages = languagesOf(state.facts);
  const { posts } = await askModel(deps.model, {
    label: 'posts',
    system: postSystem(languages, deps.playbooks),
    prompt: `${publicFactsBlock(state.facts)}

${buyersBlock(state)}

${audienceBlock(state)}${photoDetails(state)}${alreadyThere(state, ids)}

Write exactly one post for each of these, with its "id": ${ids.join(', ')}. Vary the purpose from post to post, as far as the facts allow. Give each post its own idea, its own opening and a clearly different scene.

${postRules(state, ids, languages, deps.playbooks)}`,
    schema: z.object({
      posts: z.array(z.object({ id: z.enum(ids), ...postFields(languages) })).refine(
        (list) => list.length === ids.length && ids.every((id) => list.some((one) => one.id === id)),
        `There must be exactly one post for each of these: ${ids.join(', ')}.`),
    }),
    images: [await photoOf(deps, state)],
  });
  return ids.map((id) => toPost(id, posts.find((one) => one.id === id)!));
}

/** Fixes one post. Its id, and so its day, stays the same. */
export async function rewritePost(
  deps: Deps, state: PlanState, post: Post, issues: Issue[],
): Promise<Post> {
  const languages = languagesOf(state.facts);
  const { id, purpose, scene, caption: { versions, factsUsed } } = post;
  const fixed = await askModel(deps.model, {
    label: 'rewrite-post',
    system: postSystem(languages, deps.playbooks),
    prompt: `${publicFactsBlock(state.facts)}

${buyersBlock(state)}

${audienceBlock(state)}${photoDetails(state)}${alreadyThere(state, [id])}

This post, ${id}, was checked and has problems:
${asData('post', { purpose, scene, versions, factsUsed })}

${problemsBlock(issues)}

${postRules(state, [id], languages, deps.playbooks)}`,
    schema: z.object(postFields(languages)),
    images: [await photoOf(deps, state)],
  });
  return toPost(id, fixed);
}
