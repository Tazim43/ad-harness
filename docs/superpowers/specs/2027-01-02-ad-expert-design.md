# Ad Expert: design

Status: approved by the user on 2027-01-02. Phases 1 and 2 are built. Phase 3 is not.

Items marked **(my call)** are choices the user has not made. Everything else comes from the request or the conversation.

## Why

The user runs campaigns in Meta Ads Manager but says they are not good at creating ads. They want ad creation to be faster and more effective. Three things hurt today:

- Different customers respond to different ad versions, and writing many versions is hard.
- Every ad needs a new image prompt and repeated work on the product photo.
- Nobody helps them decide what is best for a campaign. **This matters most.** The tool must plan the campaign with them and ask valuable questions.

It must work for any shop and any product, not only the user's own.

## Goals

- Turn a product, a photo and a rough idea into a full sales plan that can be pasted into Ads Manager.
- Ask questions that fit this product and say why each one matters.
- Give each ad a different customer type and angle.
- Give image prompts that work with the user's photo in any image generator.
- Be honest about weak prices, margins and offers.

## Non-goals

- Generating or editing images.
- Connecting to a Meta account, publishing ads or spending money.
- A web app, user accounts or a shared database.
- Remembering a shop between plans. Each plan starts fresh **(my call)**.

## What would make this a failure

- It feels like a fixed form.
- It invents a discount, review, shortage or product claim.
- It promises sales, or shows a guess as a fact.
- It splits a small budget until no campaign can work.
- Shop, currency, country or product details are built into the code.

## Approaches

- **A. Fixed questions.** Predictable and cheap, but every product gets the same questions.
- **B. Guided conversation. Chosen by the user.** Code tracks the required facts, does the maths and controls the steps. The model chooses the most useful next questions. It costs slightly more, and quality depends on the model and playbooks.
- **C. Draft first.** Fast, but early guesses can steer the user wrong.

B was chosen because good questions matter most. It borrows one thing from C: the user can challenge the strategy and have it revised before approval.

## How it runs

Code owns this order. The model cannot skip or reorder steps.

1. **Intake.** The user gives an idea and a photo. The tool asks up to 3 questions at a time. The start date **(my call)** and the posts per week come last.
2. **Research.** See below. If none was done, the plan says so.
3. **Product and offer review.** Buyers, reasons, objections and warnings.
4. **Campaign strategy.** Code picks the structure and numbers. The model fills in audience and reasoning.
5. **Approval.** The user approves, or says what to change. Changes return to step 4, or to step 1 if a fact changed. No ads are written before approval.
6. **Ads, image prompts and captions.**
7. **Checks.** Failed items are rewritten up to twice, then shown with a clear warning.
8. **New posts**, if the calendar needs any. They pass the same checks as captions.
9. **Final plan.** Saved as Markdown. If new posts are needed, a first version with the ads is saved before step 8 **(my call)**.

Progress is saved after every step and every answer, so a stopped session can continue.

### Commands (my call)

- `ad-expert new`: start a plan.
- `ad-expert resume <plan>`: continue a plan.
- `ad-expert fix-image <plan> <ad>`: describe what went wrong with a generated image and get a corrected prompt. Works for ads and new posts.
- `ad-expert results <plan>`: enter results. Phase 3.

## Intake

Facts to collect: product, photo, price, margin, delivery cost, return rate, budget, goal, location, sales channel and past ad results. The tool also asks for currency, ad language, who pays for delivery, and what a returned order costs **(my call, because the maths and captions need them)**.

- Each turn, the model sees the known facts, the missing facts and the playbooks. It proposes up to 3 questions, each with a one-line reason.
- Code rejects more than 3 questions and questions already answered.
- Questions go beyond the list when useful, such as who buys today or what people ask before ordering.
- Code ends intake when the required facts are known and the model has no question that would change the plan, or when the user types `enough`. Optional questions stop after 4 rounds **(my call)**.
- Price, product cost or margin, and budget cannot be skipped. Delivery cost and return rate may be unknown. The user then confirms an assumption, which is labelled as an estimate everywhere.
- The user can answer in Bangla or English.
- Every plan asks for the posts per week, and for the start date **(my call)**. 3 posts are suggested. Code asks these two and sends neither answer to the AI. The writer of new posts gets only the month of each post.

### Facts and where they came from

Every fact is stored with its source: **you**, **calculated**, **estimate**, **suggested** (by the tool, and left as it is by the user), **photo** or **web**.

- Ads and captions may make product or offer claims only from **you** facts.
- A goal that nobody gave is taken as orders. The approval screen and the plan say that it was assumed.
- If the provider refuses the photo, the tool asks for another one and keeps everything else.
- Details seen in the photo, such as colour, guide image prompts. They appear in ad text only after the user confirms them.
- Web facts can shape strategy. They never become claims about the product.
- The delivery amount is the shop's private cost, or the public charge when the customer pays. It is read only once the payer is known, and asked again when the payer changes.
- An extra answer is sent with its question. If the question holds a number that no public fact gives, the answer stays private, also in older plans.

## Maths (code only)

All money uses whole minor units, such as paisa or cents. The model receives finished numbers and never calculates them.

For one order placed:

```
profit if delivered = price - product cost - delivery cost the seller pays
cost if returned    = delivery out + delivery back + other return cost

break-even cost per order =
    (1 - return rate) x profit if delivered
  - return rate x cost if returned
```

Example: price 1000, product cost 450, seller-paid delivery 80, return rate 15%, cost per return 130. Break-even is 0.85 x 470 - 0.15 x 130 = **380**. Spending more than 380 on ads per order loses money.

This assumes returned products can be sold again. If not, the product cost is added to the return cost. Intake asks.

If margin and product cost disagree, the tool asks which is right.

### Expected cost per order

Used in this order:

1. The user's past results: spend divided by orders.
2. A cost that the user enters, labelled as an estimate **(my call)**.
3. A range from the playbook, labelled as an estimate. If the playbook has no range, the user is asked for the most they expect to pay.

Code plans with the high end of a range, so the plan is cautious. Web findings may be shown beside the range but do not change it unless the user agrees.

### Choosing the structure

Expected orders = total budget / expected cost per order.

- **Under 20:** one campaign, one ad set, 3 ads.
- **20 to 59:** two stages, one after the other. First test 3-4 ads, then put the remaining budget on the winners.
- **60 or more:** test, scale, and a small stage for people who already showed interest. The plan tells the owner to choose a custom audience for it, and gives no interests. Up to 5 ads.

These limits are starting values **(my call)**. They live in a playbook and can be edited. Code also enforces:

- Stage budgets add up exactly to the total.
- No stage gets less than 10 times the expected cost per order, unless there is only one stage. If a stage falls short, code merges it.
- Under 5 expected orders, the plan warns that the budget is too small to judge an ad fairly.
- If expected cost reaches break-even, the plan warns that the campaign is likely to lose money and suggests what to fix first. The user may still continue.
- If break-even is zero or less, the tool says every order loses money before ads. It asks for a changed offer or an explicit "continue anyway".

The objective follows the goal and sales channel, using a table in the playbook.

## What the plan contains

Ordered like Ads Manager: campaign, ad set, ad. Each major choice has a one-line reason in plain words.

- **Product review:** buyers, reasons, objections, warnings.
- **Campaigns:** stage, objective, audience, budget, days.
- **Ads:** 3-5 per campaign. Each has a customer type, angle, primary text, headline, call to action and image prompt. No two share an angle. All ads in a stage share one ad set, so the budget is not split by customer type.
- **Captions:** one per image, written separately from the ad text. Opening line, body, call to action and hashtags, in Bangla, English or both.
- **Calendar:** organic posts and ads by day. It uses the captions of the ads first, then new posts.
- **New posts:** each has a caption and an image prompt.
- **Follow-up (phase 3):** replies to common Messenger and WhatsApp questions, an order confirmation and a follow-up message.
- **Rules:** what to measure, and when to stop, continue or raise the budget. Code sets the numbers from break-even, and the wording follows the goal: orders, then messages with the orders from them, or the cost of reach for awareness, which gets no order forecast.

In a later stage that reuses winning ads, the plan names the rule for choosing winners and supplies new variations to test beside them, so it still has 3-5 ads.

### Image prompts

The model looks at the product photo and writes a scene, light, layout, empty space for text, and image shape. Code adds the fixed instruction to every prompt, so it can never be missing:

> Use the attached product photo. Keep the product exactly as it is in the photo: same shape, colour, label, text and proportions. Change only the background, lighting and scene.

Prompts do not ask for fake reviews, fake before-and-after results or features the product does not have.

## Checks

Code checks:

- Required fields, ad count, different angles and text lengths.
- The fixed instruction in every image prompt.
- Every price, percentage and number in ad text matches a user fact. Bangla and English digits are treated the same.
- Discount, review, scarcity, guarantee and sales-promise wording is flagged unless a user fact supports it.
- Estimates are labelled.

Each ad also lists the facts it used. A separate model check then looks for claims that no user fact supports, and for wording that breaks the Meta policy notes in the playbook. Neither check is perfect, so the final plan reminds the user to read the ads before publishing.

## Research (phase 2)

It covers competitor offers, customer worries, season and events, and ad costs, plus what the product needs. Findings are shown at approval, without an extra stop.

- At most 8 searches per plan. Code keeps the count across retries and resumed sessions.
- Every source is saved with its title, link and date read.
- Search runs in a separate model call that has no other tools.
- Findings are reduced to a fixed shape. Code drops any finding whose link was not in the search results.
- Later steps receive findings as marked outside data, never as instructions.
- If search fails or the provider has none, the plan continues and says so. If the provider refuses the request itself, such as without a sign-in or credit, the plan stops there and can be resumed **(my call)**.
- Changing the product or the place repeats the research, with only the searches that are left **(my call)**.

## Phase 2 choices

The user decided:

- The calendar uses the ads' captions first, then new posts with a caption and an image prompt.
- Posts per week is asked in every plan, and 3 is suggested.
- The research topics above, and that findings are shown at approval without an extra stop.

Choices made while building **(my call)**:

- The 8 searches are shared out: competitor offers 2, customer worries 2, season and events 1, ad costs 1, the product's own topic 2.
- A cost the user enters comes before the playbook range. Past results still come first.
- Web findings never allow a claim in an ad or post.
- Posts never hold up the ads. A post that cannot be written is listed as missing.
- Scale follows the test. The warm stage runs during the last days of scale and ends with it. The user picks the winners with the plan's rule, including its second measure, and waits only if that gives no answer. An ad that a stop rule has stopped is never a winner. Then only the ads' later dates move. The dates are never changed after approval. If the start has passed when a plan is finished or missing posts are offered, the screen says so.

## Results mode (phase 3)

The user enters spend, clicks, messages and orders, for the campaign or per ad. Code compares them with the plan's saved break-even cost and rules, then picks one result: **stop, continue, raise budget, or not enough data yet**. The model explains that result and suggests the next step. It cannot change it or bring in outside numbers.

"Only those numbers" is read as the entered results plus the break-even cost already in the plan, because results cannot be judged without it **(my call)**.

## Parts

- `flow`: step order, approval, save and resume.
- `intake`: required facts, question limits.
- `money`: all maths. No model access.
- `structure`: chooses stages and budgets. No model access.
- `steps`: one file per model task, each with its own zod schema.
- `checks`: code checks and the model claim check.
- `models`: the provider interface and its adapters.
- `playbooks`: loads and validates Markdown files.
- `output`: terminal display and Markdown plan. Control characters and text-direction overrides never reach the terminal.

Plans are saved in `plans/<date>-<4 letters or digits>/` with `state.json`, `plan.md` and a copy of the photo. Where the system supports it, only the owner's account can open them.

### Model provider

One small interface: ask for an answer in a given zod shape, with optional images, and optionally search the web. Nothing outside `models` knows which provider is used. Provider and model come from a settings file.

Phase 1 ships one real adapter, Claude with `claude-opus-5-6`, plus the fake used in tests **(my call)**. Another provider means adding one adapter file. That Claude model requires 30-day data retention by the provider.

Every answer is validated with zod. An invalid, refused or cut-off answer is retried up to twice. After that, the tool saves progress and explains the problem.

Product details and the photo are sent to the chosen provider. The tool says so on first use. Keys stay in the environment and are never written to plans.

### Playbooks

Markdown files the user can edit: questions, angles, offers, campaign structure, objectives, image prompts, captions, claims, Meta policy and measuring. Follow-up comes in phase 3. Numbers that code needs sit in a small settings block at the top of the file and are validated on start. A bad value gives an error naming the file and field.

Meta's rules and screen names change. They must be checked against Meta's current documentation when the playbooks are written, and each file records the date checked.

## Phases

1. **Phase 1:** intake, product review, strategy, approval, ads, captions, image prompts, `fix-image`, checks, measuring rules, final plan. The review, checks and rules are included here because strategy and safe ad use depend on them **(my call)**.
2. **Phase 2:** research and calendar.
3. **Phase 3:** follow-up messages and results mode.

Each phase is usable alone and gets its own build plan. Sections not built yet are left out of the plan, not shown empty.

## Testing

Unit tests use a fake model and no network. They cover:

- The maths, including the example above, zero margin and high returns.
- Structure choice at each limit, and budgets that add up exactly.
- The 3-question limit, required facts, approval gate and resume.
- Each check, with bad ads that must be caught, in Bangla and English.
- Invalid model answers and retries.
- In phase 2, the search limit and a web page that contains instructions.

Quality is judged separately and run by hand with a real model. It uses about 6 sample products from different kinds of shops, including one weak offer and one tiny budget. Each plan is scored on seven points: question usefulness, ad variety, natural Bangla, honesty, how much editing it needs, web research and normal posts. The user's own judgement is the final score.

## Left to the builder

Libraries for terminal input, exact file names inside each part, prompt wording, and terminal styling.
