# UN4SEEN SYNDICATE – Backend API

The backend for **UN4SEEN SYNDICATE**, a community app for motorcycle, ATV and UTV riders by [Un4seen Decals](https://un4seendecals.com), New Zealand. It serves the iOS and Android apps and the admin dashboard, and connects them to the Un4seen Shopify store.

Riders share their bikes, rate each other's rides, chat, enter giveaways and competitions, and earn **Shred Points** they can redeem for store discounts. A Syndicate membership bought on Shopify unlocks member features in the app automatically.

## Highlights

- 🏆 **Bike and gear giveaways:** weekly and major prize draws with countdowns and recent winners
- 🔥 **Rate My Ride:** riders upload their machine each week, the community scores it out of 10, and the best becomes **Bike of the Week**
- ⚡ **Shred Points:** riders earn points for taking part and turn them into real Shopify discount codes
- 💎 **Automatic membership:** buying a Syndicate membership on Shopify unlocks member access in the app, with no manual work
- 💬 **Real-time chat:** private messages, group channels and live support
- 🏍️ **Virtual garage:** a profile for every bike, with photos, upgrades, running hours and cost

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

## All features

### Giveaways and competitions
- Weekly and major giveaways with prize value, countdown, upcoming draws and winners
- Date checks that stop two giveaways of the same type, or two competitions, from overlapping
- Design competitions with one entry per rider, hearts, a gallery and a top 10 leaderboard
- Winners chosen by admins, with bonus points for competition winners
- Crew Choice polls with live percentages and past results

### Rate My Ride and garage
- One ride upload per week, 0–10 ratings and a leaderboard
- Bike of the Week winner with bonus points and a notification
- Active and retired bikes, photo galleries and upgrade lists
- Save other riders' bikes

### Shred Points and rewards
- Points for daily check-ins, social shares, Google reviews, referrals, birthdays and completing a profile
- Admin review of submitted proof before points are awarded
- Personal milestones based on points, and community milestones based on member numbers
- Points redeemed for Shopify discount codes, with a history of every transaction
- Personal referral codes and referral statistics
- Point values that admins can change without a deployment

### Community
- Rider profiles with member numbers, followers and following
- Image and video stories with music, hearts, saves and automatic expiry
- Member-only stories and announcements
- Channel feeds with posts, likes and comments
- Idea board where approved ideas can be upvoted
- Test rider applications with admin review
- Un4seen World: featured offers with discount codes and links

### Chat and support
- Private chat and group channels with file sharing
- Typing indicators and online status
- Channel search, join requests, member management and admin approval
- Message reporting and moderation
- Live support chat between users and admins, with session status

### Store and membership
- Shopify products chosen by admins for the in-app store
- Order history, and notifications when orders are confirmed, shipped or cancelled
- Membership activated, renewed and ended by Shopify webhooks
- Accounts created automatically for new store customers, with login details sent by email

### Accounts and notifications
- JWT login with refresh tokens and four user roles
- Password reset by email OTP, and in-app account deletion
- Push notifications and an in-app notification list

### Admin and content
- Dashboard with user totals, monthly growth and premium members
- User search, status changes, timed blocks and point adjustments
- Music library with categories and favourites
- Daily motivational quotes with bulk upload
- FAQ, contact form, About, Privacy, Terms, Syndicate Terms and Giveaway Terms pages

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

### 1. Time zones and daylight saving
- **Problem:** daily claims, weekly rides and giveaways follow local time in Auckland, where the clocks change twice a year. Server time gave the wrong day or week.
- **Solution:** shared date helpers calculate day and week boundaries in the `Pacific/Auckland` time zone.

### 2. Points claimed or spent twice
- **Problem:** tapping a button repeatedly could trigger the same reward more than once.
- **Solution:** daily claims and redemptions check and update the user in one atomic database operation. If Shopify can't create the discount code, the points are returned.

### 3. Keeping memberships in sync with Shopify
- **Problem:** orders, renewals, cancellations and failed payments arrive as separate webhooks, sometimes for people who don't have an app account yet.
- **Solution:** one handler processes every event, matches the customer by email or Shopify ID, and creates an account if needed. An hourly job and a check at each authenticated request catch expired memberships.

### 4. Verifying Shopify webhooks
- **Problem:** Shopify signs the exact bytes it sends, so checking the signature against parsed JSON fails.
- **Solution:** the raw request body is kept and used to verify the signature.

### 5. Expiring Shopify access tokens
- **Problem:** Shopify access tokens expire, which would break store requests.
- **Solution:** the token is stored in the database and refreshed shortly before it expires.

### 6. Real-time features alongside a REST API
- **Problem:** messages can be sent through sockets or REST, and the rules must be the same for both.
- **Solution:** both use the same service functions, so the logic is written only once.

## Author

**MD Rayhan Shorker** – [@dev-rayhan-bd](https://github.com/dev-rayhan-bd)
