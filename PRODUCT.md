# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One family, roughly ten people across every age group (the project folder is `app-for-ten`; exact headcount not confirmed):

- **Grandparents / older relatives**: may be less confident with apps or need larger text.
- **Parents / adults**: start and organise most plans.
- **Teens**: join in, comment and vote.
- **Young kids**: need it very simple, possibly with a parent's help.

They use it **mostly on phones**, for quick checks and replies on the go. The phone layout is the primary layout; desktop is secondary.

## Product Purpose

A private place for the family to plan things together, from a summer holiday to what to order for Friday takeaway. Someone proposes a plan, everyone weighs in with comments, photos, videos and files, and votes and reactions show where the family is leaning. When the family agrees, the plan's creator marks it Decided.

Success means a plan gets from idea to a decision without the back-and-forth getting lost in a group chat, and every generation can take part.

## Positioning

Unlike a group chat, each plan is its own thread with its own media, votes and status (Open or Decided), so a decision is easy to find and see at a glance. Unlike a public forum or social network, it is private to one family: joining takes a family code, and all uploads are visible only to logged-in members.

## Operating Context

- People log in with a username and password; new members join with the family code.
- Typical plans: holidays (destinations, dates, budgets, price spreadsheets), meals and takeaways, birthdays and family events, gift and game ideas.
- People react quickly from phones: tapping ▲/▼, adding an emoji, or posting a photo or short video.

## Capabilities and Constraints

- **Plans**: title, description (links become clickable), up to 10 attachments. Status is Open or Decided; only the creator can change it or delete the plan.
- **Comments**: text and/or up to 10 attachments; people delete only their own.
- **Reactions**: one up/down vote per person per plan or comment, plus five emoji reactions (❤️ 😂 😮 👀 🎉). Hovering the arrows shows who voted.
- **Media**: photos, videos and audio show inline; every other file type is download-only. Max 200 MB per file by default.
- **Home**: Open plans by default (filters: Open, Decided, All), most recent activity first.
- **Stack**: Node.js (22.13+), Express, built-in SQLite (`node:sqlite`), Multer for uploads; plain HTML/CSS/JS front end with no build step (`public/`). Data and uploads live in `data/`.
- **Security**: random family code if none is set; failed-login and wrong-code attempts limited; uploads served with safe headers.
- **Hosting**: will run on a hosting service so it's always on. Which service is not decided yet.
- **Embedded browsers**: some (including the Claude app's built-in browser) suppress `alert()`/`confirm()`, so confirmations and errors must be built into the page.
- **Not built yet / undecided**: notifications, editing a plan's text after posting, account management (password change, removing members), moderation by anyone other than the author.

## Brand Commitments

- Name: **Family Plans**, with the 🏡 house emoji beside it.
- Tagline in the app: "Plan holidays, dinners and everything in between — together."
- Voice: warm, plain and family-friendly; short sentences anyone in the family can follow.

## Evidence on Hand

- Demo animation using made-up family content: https://claude.ai/artifact/KNGJ9NyDpnCba6wFcitGQv
- No real testimonials, usage numbers or reviews exist. Do not invent any.

## Product Principles

1. **Every generation can take part.** If a grandparent or a young child can't follow it on a phone, it isn't done.
2. **Decisions, not just discussion.** Votes, reactions and the Open/Decided status exist to move a plan to an answer.
3. **Private by default.** Family content is visible only to signed-in family members; nothing is public.
4. **Phone first.** The quick check-and-reply on a phone is the main use; desktop must still work well.
5. **Nothing silently fails.** Errors and confirmations show on the page itself, not in browser pop-ups.

## Accessibility & Inclusion

Users range from young children to grandparents. Text must be comfortably readable on phones, tap targets large enough for less steady hands, and wording plain. No formal standard has been set; WCAG 2.2 AA is a sensible target but not confirmed.
