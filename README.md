# UN4SEEN SYNDICATE – Backend API

The backend for **UN4SEEN SYNDICATE**, a community app for motorcycle, ATV and UTV riders by [Un4seen Decals](https://un4seendecals.com), New Zealand. It serves the iOS and Android apps and the admin dashboard, and connects them to the Un4seen Shopify store.

Riders share their bikes, rate each other's rides, chat, enter giveaways and competitions, and earn **Shred Points** they can redeem for store discounts. A Syndicate membership bought on Shopify unlocks member features in the app automatically.

## Links

| | |
|---|---|
| Android app | [Google Play](https://play.google.com/store/apps/details?id=com.jam.un4seen.app) |
| iOS app | [App Store](https://apps.apple.com/in/app/un4seen-syndicate/id6787839969) |
| Admin dashboard | [dashboard.un4seenworld.com](https://dashboard.un4seenworld.com) |
| API | [api.un4seenworld.com](https://api.un4seenworld.com) |

## Who uses it

| Role | Access |
|---|---|
| `guest` | Free account: browse the community, claim daily points, react to and save content |
| `member` | Paid Syndicate member: upload and rate rides, add bikes, message riders, apply as a test rider |
| `admin` | Runs giveaways, competitions, content, users and support from the dashboard |
| `superAdmin` | The owner account, created on first startup |

## Features

**Community**
- Rate My Ride: weekly ride uploads, 0–10 ratings, a leaderboard and Bike of the Week
- Virtual garage with active and retired bikes and photo galleries
- Stories, announcements, channel posts, likes, comments and follows
- Private and group chat with typing indicators, online status, join requests and message reporting

**Rewards**
- Shred Points for daily check-ins, social shares, Google reviews, referrals, birthdays and completed profiles
- Personal and community milestones
- Points redeemed for Shopify discount codes
- Point values that admins can change without a deployment

**Events**
- Weekly and major giveaways, with checks that prevent overlapping dates
- Photo competitions with entries, voting and winners
- Crew Choice polls, an idea board and test rider applications

**Store**
- Shopify products selected by admins for the in-app store
- Order history and order status notifications
- Membership activated, renewed and ended by Shopify webhooks

**Platform**
- JWT login with refresh tokens, and password reset by email OTP
- Push and in-app notifications
- Live support chat between users and admins
- Music library, daily motivational quotes, FAQ and legal pages

## Tech stack

| Area | Technology |
|---|---|
| Runtime | Node.js, TypeScript, Express 5 |
| Database | MongoDB Atlas, Mongoose 9 |
| Real-time | Socket.IO |
| Validation | Zod |
| Auth and security | JWT, bcrypt, Helmet, express-rate-limit, mongo-sanitize |
| Store | Shopify Admin API and webhooks |
| Media | Multer, Cloudinary |
| Push notifications | Firebase Cloud Messaging |
| Email | Nodemailer (Gmail) |
| Dates | Moment Timezone |

## Architecture

```
src/
├── server.ts          # Startup: database, admin seed, sockets, hourly membership check
├── app.ts             # Express app and global middleware
└── app/
    ├── modules/       # One folder per feature
    ├── routes/        # Mounts every module under /api/v1
    ├── middleware/    # Auth, validation, uploads, error handling
    ├── builder/       # QueryBuilder: search, filter, sort, paginate
    ├── utils/         # Sockets, notifications, email, NZ time helpers
    └── config/        # Environment variables
```

Each feature follows the same path: **route → validation → controller → service → model**.

## Getting started

**You need:** Node.js 24.12 or later, Yarn, a MongoDB database, and Cloudinary, Firebase, Gmail and Shopify credentials.

```bash
git clone https://github.com/dev-rayhan-bd/un4seen.git
cd un4seen
yarn install
cp .env.example .env
```

1. Fill in `.env`. Use a separate development database, because startup resets online statuses and downgrades expired members.
2. Save your Firebase service account key as `firebase-admin-config.json` in the project root. The server won't start without it.
3. Start the server:

```bash
yarn dev
```

The API runs at `http://localhost:5000/api/v1`.

**Production build**

```bash
yarn build
node dist/server.js
```

## Deployment

The production API is served at `api.un4seenworld.com`. An earlier deployment ran on Vercel, and its `vercel.json` is still in the repository. Socket.IO and the hourly membership check need a server that stays running, so host the API on a long-running Node.js server rather than serverless functions.

## Challenges and solutions

**Keeping dates correct in New Zealand.**
Daily claims, weekly rides and giveaways all depend on local dates, and New Zealand has daylight saving. Shared helpers now calculate every day and week boundary in `Pacific/Auckland` time.

**Preventing points from being claimed or spent twice.**
Repeated taps could trigger the same reward more than once. Daily claims and redemptions check and update the user in a single atomic database operation. If Shopify fails to create the discount code, the points are returned.

**Keeping memberships in sync with Shopify.**
Orders, renewals, cancellations and failed payments arrive as separate webhooks. One handler processes them all, matches the customer by email or Shopify ID, and creates an account if needed. An hourly job and a check on each authenticated request catch expired memberships, and admin roles are never changed.

**Verifying Shopify webhooks.**
Shopify signs the exact bytes it sends, so checking the parsed JSON fails. The raw request body is kept and used to verify the signature.

**Handling expiring Shopify tokens.**
Access tokens are stored in the database and refreshed shortly before they expire, so requests don't fail partway through.

**Adding real-time features to a REST API.**
Chat, support and live updates reuse the same service functions as the REST endpoints, so the rules stay the same whichever way a message is sent.

## Author

**MD Rayhan Shorker** – [@dev-rayhan-bd](https://github.com/dev-rayhan-bd)
