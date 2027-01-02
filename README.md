# Ad Expert

Ad Expert is a tool you run in a terminal. It plans a Facebook and Instagram ad campaign together with you, for any shop and any product.

You tell it what you sell and give it a product photo. It asks a few questions at a time, works out your figures, and shows you a strategy. Nothing is written until you approve it. Then it writes the ads, post captions and image prompts, checks them, and saves everything as one file that you can copy from into Meta Ads Manager.

## What you need

- A computer with [Node.js](https://nodejs.org) version 24 or newer. It includes `npm`.
- [Git](https://git-scm.com), to download the tool.
- A Claude account that can use the API. Real AI calls cost money.
- A photo of your product: JPG, PNG or WebP, at most 5 MB.

## Install

```sh
git clone https://github.com/Tazim43/ad-harness.git
cd ad-harness
npm ci
npm run build
npm link
ad-expert help
```

`npm link` makes the `ad-expert` command work in any folder. If your computer does not allow it, leave that line out and type `node dist/cli.js` instead of `ad-expert`, while you are in the `ad-harness` folder.

## Sign in

Do one of these:

```sh
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

- `ant auth login` needs the `ant` command line tool from the link above.
- Or set `ANTHROPIC_API_KEY` to your API key. On macOS or Linux: `export ANTHROPIC_API_KEY=your-key`. In Windows PowerShell: `$env:ANTHROPIC_API_KEY="your-key"`. `ANTHROPIC_AUTH_TOKEN` is accepted too.

The tool never writes your key to disk. Do not put a key in any file of this project.

## An example

This is a made-up example. The lines marked `>` are what the owner types. Your questions will differ, because the AI chooses them for your product.

```text
What do you want to sell, and what do you have in mind for the ads?
A few words are enough. Bangla or English is fine.
> I sell hand block printed cotton kurtis for 1450 taka. I want more orders.

Thank you. Let me read that.
This is what I understood:
  1. Product: hand block printed cotton kurtis (may be used in the ads)
  2. Currency: Bangladeshi Taka (BDT)
  3. Price: BDT 1,450.00

Which of these are right? Type "all", "none", or the numbers, such as 1, 3.
> all

I will ask a few short questions to plan this with you. Type "skip" if you do not know an answer, or "enough" when you want to stop the extra questions.
Thinking about what to ask next.
1. What does the product cost you, to buy or to make?
   Why: This shows what is left to pay for ads. It is never shown in an ad.

What does the product cost you, to buy or to make?
For one order, without delivery.
> 700
```

After the questions, it shows the numbers and the campaigns, and asks:

```text
Do you approve this strategy?
  1. Yes, write the ads
  2. Change who the ads are for
  3. Change one of my answers, such as the price or the budget
  4. Use a different cost per order
```

When it has finished, it says `Your plan is ready:` and where the file is.

You can answer in Bangla or English. To add your photo, drag the file into the window when it asks, or type where it is.

## Commands

| Command | What it does |
|---|---|
| `ad-expert new` | Start a plan. |
| `ad-expert resume <plan>` | Continue a plan that you stopped. For a finished plan, it says where the file is. |
| `ad-expert fix-image <plan> <ad>` | Get a better image prompt when a generated picture came out wrong. |
| `ad-expert help` | Show the commands. |

`<plan>` is a name such as `2027-01-31-a1b2`, and `<ad>` is a name such as `test-1` for an ad or `post-1` for a new post. Both are written in your plan file. Type `ad-expert resume` alone to see your plans. You can say what is wrong with a picture right away, for example `ad-expert fix-image 2027-01-31-a1b2 test-1 "the strap is missing"`.

Press Ctrl-C to stop at any time. Your answers are saved.

## Where your plans are saved

In a folder called `plans`, inside the folder you are in when you run the command. Run `resume` and `fix-image` from that same folder. A plan can be open in only one window at a time.

Each plan has its own folder with:

- `plan.md`: your plan. It is a plain text file that any text editor can open.
- `state.json`: your saved answers and the work so far.
- a copy of your photo.
- `plan-old-1.md` and so on, if the tool had to replace a plan file that you may have changed.

**These folders hold private figures, such as what your product costs you. Do not share them.** To share an ad, copy only that ad's text.

## The figures are estimates

The tool does the sums itself; the AI does not. **Break-even** is the most you can spend on ads for one order without losing money, worked out from your own figures. Where a figure is missing, it starts from these guesses and marks them as estimates:

- One order costs 10% to 30% of the price in ads, when you have no past results. The plan uses the high end.
- 15% of orders are returned or refused. The tool asks you before using this.
- The rules for stopping an ad or raising the budget are measured against break-even, for example stopping an ad that has spent 3 times break-even without an order.

These are starting guesses, not market data. Your own results are a better guide.

## Changing the advice and the settings

The folder `playbooks` holds the advice the tool follows, as plain text files: questions, angles, offers, campaign structure, objectives, image prompts, captions, claims, Meta policy and measuring. Edit them in any text editor.

Some files start with settings between two `---` lines, such as the guesses above in `structure.md` and `measuring.md`. If a setting is wrong, the tool tells you the file and the field.

The AI is set in `ad-expert.config.json`:

```json
{"provider": "claude", "model": "claude-opus-5-6", "effort": "medium"}
```

`provider` must be `claude`. `effort` can be `low`, `medium`, `high`, `xhigh` or `max`.

If the folder you run the tool in has its own `playbooks` folder or `ad-expert.config.json`, the tool uses those. Otherwise it uses the ones in `ad-harness`. To keep your own copy, copy the whole `playbooks` folder.

Meta changes its rules and screen names. Check them in Meta's own help pages before you rely on them.

## Privacy

Your answers, including costs and budget, and your product photo are sent to the AI provider that writes the plan. The provider may keep them for up to 30 days. Check your provider's terms, and do not type anything you would not want to send, such as a customer's name or phone number.

The tool also asks the provider to search the web, for example for competitor offers. Those requests hold only the answers that your ads may show, such as the product, the price and the places you sell to. They never hold your costs, budget, past results or photo.

The tool does not publish anything and does not connect to your Meta account.

## Costs

Every real AI call and web search costs money, charged to your Claude account. One plan takes several calls, and more when ads have to be rewritten or you change your answers. `fix-image` also makes calls. Check the prices and set a spending limit with your provider. This is separate from the money you spend on ads.

## What it does not do

- It publishes nothing and spends no ad money. You create the campaign in Ads Manager yourself.
- It generates no images. It writes image prompts that you paste into an image generator of your choice, with your photo.
- It promises no sales. Every forecast may be wrong.
- Its web research is small: at most 8 searches for each plan. What it finds is never used as a claim in your ads.
- It remembers nothing from one plan to the next.

The checks can miss things. Read every ad yourself before you publish it.

## For people who change the code

```sh
npm test
npm run typecheck
npm run eval
```

The first two use no AI and cost nothing. `npm run eval` runs six made-up samples with the real AI, **which costs money**. It asks for a `yes` first. See [evals/scoring.md](evals/scoring.md).
