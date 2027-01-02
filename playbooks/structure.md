---
# These numbers are starting guesses, not market data. Change them as you learn from your own results.

# How many orders the budget should bring before the plan uses two or three stages.
twoStagesFrom: 20
threeStagesFrom: 60
# A stage needs enough money for about this many orders.
minOrdersPerStage: 10
# Below this many expected orders, the plan warns that the budget is too small.
tinyBudgetOrders: 5
# How the budget is shared between stages, in percent. Each line must add up to 100.
split2: [40, 60]
split3: [30, 50, 20]
# How many days each stage runs.
days: { single: 7, test: 5, scale: 10, warm: 7 }
# Used only when there are no past results and you have not chosen a cost per order yourself.
# Write null to be asked for a number instead.
costPerOrderPercentOfPrice: { low: 10, high: 30 }   # a starting guess, not market data
assumedReturnRatePercent: 15                        # a starting guess
---
# Campaign structure

The tool chooses the stages and budgets from the settings above this text. Explain them to the owner. Do not change them.

**The numbers are starting guesses, not market data.** This includes the ad cost per order taken from the price, the assumed return rate, and the limits for using two or three stages. Use only the figures the tool gives you, and call them estimates whenever you mention them. The owner's own past results are always better.

## Why there are stages

Each ad needs enough orders before anyone can tell if it works. A small budget cut into many parts teaches nothing. So a small budget gets one campaign, and only a larger one is divided.

- **Single:** one campaign, one ad set. All ads share the budget.
- **Test:** find out which reason to buy works. Keep the audience and offer the same, so the difference comes from the ads.
- **Scale:** put more money behind the ads that won, with new versions beside them.
- **Warm:** a small budget for people who already showed interest, such as those who watched, messaged or visited. Answer their last worry. Do not repeat the first ad. Its audience is a custom audience that the owner chooses in Ads Manager, such as people who messaged the Page, interacted with it or visited the website. Without that, the ads go to strangers. If the group is too small, leave the campaign out and keep its money for scale.

Scale follows the test. Do not start scale until the test has been judged. Warm runs during the last days of scale and ends with it. If warm has more days than scale, both start together. While both run, two daily budgets are spent each day. The total budget stays the same.

## Audience

- Keep it broad. Set the area the shop can deliver to, and a sensible age range. Let the ad itself attract the right person.
- Add interests only when they clearly fit the product, and none for warm. Long lists of interests make the audience narrow and confusing.
- Put all ads of one stage in one ad set. Do not make an ad set for each type of customer.
- Leave out an area only for a real reason, such as no delivery or food that spoils.

## Explaining it

Give one plain reason for each choice. "We test first because we do not yet know whether buyers care more about the size or the price." Say what the plan will learn, not what it will earn.
