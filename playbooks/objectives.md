---
# The date these names were last compared with Meta's own pages.
checked: 2027-01-02
sources:
  - https://www.facebook.com/business/ads-guide/update/image/facebook-feed/outcome-sales
  - https://www.facebook.com/business/ads-guide/update/image/facebook-feed/outcome-engagement
  - https://www.facebook.com/business/ads-guide/update/image/facebook-feed/outcome-leads
  - https://www.facebook.com/business/ads-guide/update/image/facebook-feed/outcome-awareness
  - https://www.facebook.com/business/ads/click-to-message-ads/purchases-through-messaging
  - https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/messaging-ads/click-to-instagram
  - https://developers.facebook.com/docs/marketing-api/adset/destination_type/
# What to choose in Ads Manager, by goal and by where people order.
# A shop that wants messages but sells on a website sends people to Messenger.
# Which buttons each location offers was not verified with Meta.
objectives:
  orders:
    messenger: { objective: Sales, conversionLocation: Messenger, callToActions: [Send message] }
    whatsapp: { objective: Sales, conversionLocation: WhatsApp, callToActions: [Send WhatsApp message] }
    instagram: { objective: Engagement, conversionLocation: Messaging apps – Instagram, callToActions: [Send message] }   # checked: not verified
    website: { objective: Sales, conversionLocation: Website, callToActions: [Shop now, Order now, Learn more] }
    phone: { objective: Leads, conversionLocation: Calls, callToActions: [Call now] }
  messages:
    messenger: { objective: Engagement, conversionLocation: Messaging apps – Messenger, callToActions: [Send message] }
    whatsapp: { objective: Engagement, conversionLocation: Messaging apps – WhatsApp, callToActions: [Send WhatsApp message] }
    instagram: { objective: Engagement, conversionLocation: Messaging apps – Instagram, callToActions: [Send message] }   # checked: not verified
    website: { objective: Engagement, conversionLocation: Messaging apps – Messenger, callToActions: [Send message] }
    phone: { objective: Leads, conversionLocation: Calls, callToActions: [Call now] }
  awareness:
    messenger: { objective: Awareness, conversionLocation: On your ad, callToActions: [Send message, Learn more] }
    whatsapp: { objective: Awareness, conversionLocation: On your ad, callToActions: [Send WhatsApp message, Learn more] }
    instagram: { objective: Awareness, conversionLocation: On your ad, callToActions: [Send message, Learn more] }
    website: { objective: Awareness, conversionLocation: On your ad, callToActions: [Learn more, Shop now] }
    phone: { objective: Awareness, conversionLocation: On your ad, callToActions: [Call now] }
---
# Objectives

The objective tells Meta what kind of person to look for. The tool picks it from the table above this text. Explain the choice in one plain line, and do not suggest a different one.

- **Sales:** people likely to buy.
- **Engagement:** people likely to start a chat. It can also bring orders by chat. Meta's own pages disagree on whether Sales works with Instagram messages, so Engagement is the safer choice there.
- **Leads, with Calls:** people likely to phone, to order or to ask. Ads Manager calls a person who contacts you a lead.
- **Awareness:** people likely to remember the ad. It is not built to bring orders. If the owner needs sales now, say so.

## Good to know

- Messages are not orders. When the shop sells by chat, count the orders from those chats.
- Sales through a website needs Meta's tracking on the site, so that Meta can see orders. Tell the owner to check that it is set up before spending money.
- With Sales and Messenger, asking Meta to look for buyers has a condition: the Page must first have sent Meta enough purchases in the last 30 days, about 5 or more, depending on the setup. A new shop may need to choose conversations until then.
- If the chosen location is not where the shop usually takes orders, tell the owner, so someone is there to answer.

## What was checked

Objective names, button names and most locations were read in Meta's Ads Guide. Which **buttons are offered for each location** is **checked: not verified**, because the guide lists buttons by objective only. The exact name on screen for **Instagram messages** is **checked: not verified**. Meta's developer pages confirm that such ads exist for Engagement, but the Ads Guide page does not list the location. Tell the owner to choose messaging apps and then Instagram, if their Ads Manager shows it.

Screens differ between accounts and change often. If a name is missing, choose the closest one. Some buttons may not be offered for every kind of business.
