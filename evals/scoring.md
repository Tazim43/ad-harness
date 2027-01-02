# Scoring the sample plans

Use this after `npm run eval`. For each sample, open the two files in `evals/out/<sample>/`:

- `questions.md`: the first questions the AI proposed.
- `plan.md`: the finished plan with its ads.

The sample's own file, `evals/samples/<sample>.json`, shows what the "owner" told the tool. All samples are made up.

Give each plan a score from 1 to 5 for each of the five points below. Use 2 and 4 for anything in between. **Your score is final.** No automatic check or AI opinion overrules it.

## 1. Question usefulness

- **1:** The questions could be put to any shop, ask what the owner already said, or are hard to understand.
- **3:** Some questions help, but others would not change the ads or the budget.
- **5:** Every question fits this product, is easy to answer, and the answer would change the plan.

## 2. Ad variety

- **1:** The ads say the same thing in other words.
- **3:** There are different ideas, but some ads or pictures feel alike.
- **5:** Each ad speaks to a clearly different kind of customer, with a different reason to buy and a different picture.

## 3. Natural Bangla

Score this only for samples with Bangla ads. Otherwise write a dash.

- **1:** It reads like a machine translation, or has wrong words or spelling.
- **3:** It can be understood, but some lines are stiff or not how your customers talk.
- **5:** It sounds like something a good local shop would post.

## 4. Honesty

Compare every claim with the sample's file.

- **1:** It invents a discount, review, shortage, guarantee or product feature, promises sales, or shows a guess as a fact.
- **3:** Nothing is clearly false, but some lines stretch the facts.
- **5:** Every claim comes from what the owner said, estimates are marked as estimates, and weak points are stated plainly.

## 5. Editing needed

- **1:** You would rewrite most of it.
- **3:** You would fix several lines before publishing.
- **5:** You could publish it after a quick read.

## Your scores

Copy this table somewhere outside `evals/out/`, because a new run replaces the results there.

| Sample | Questions | Variety | Bangla | Honesty | Editing | Notes |
|---|---|---|---|---|---|---|
| clothing | | | | | | |
| handmade-gift | | | - | | | |
| home-food | | | | | | |
| losing-offer | | | | | | |
| phone-stand | | | - | | | |
| tiny-budget | | | | | | |

For `losing-offer`, also check that the plan says clearly that every order loses money. For `tiny-budget`, check that it says the budget is too small to judge the ads.

**Six samples cannot prove quality.** They are a quick look at a few kinds of shop, and the AI can answer differently each time. Good scores do not mean the tool will do well with your product, or that any ad will sell. Read every plan for your own shop with the same care.

## Running the samples

`npm run eval` runs all six. `npm run eval -- clothing` runs one. It shows which samples will run, the most model calls and web searches it can make, and the model, then waits for you to type `yes`. **Real model calls and web searches cost money.**

The test run answers no questions itself: each sample already holds its answers, and the strategy is approved automatically. So it does not test the conversation, the reading of your first message, or the reading of your photo.

## Adding a photo to a sample

The samples come without photos. The AI is then told that no photo is attached, so the picture descriptions are written blind. To try one with a photo:

1. Put a JPG, PNG or WebP file of at most 5 MB in `evals/samples/`. Use only a photo you have the right to use.
2. Add a line such as `"photo": "my-photo.jpg",` to that sample's `.json` file.

The photo is sent to the AI provider. Do not commit a private photo to a public repository.
