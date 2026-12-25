# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

UN4SEEN SYNDICATE API: an Express 5 / TypeScript / Mongoose 9 backend for a rider community app and its admin dashboard, integrated with a Shopify store.

## Commands

```bash
yarn install       # needs Node >= 24.12 (firebase-admin dependency)
npm run dev        # ts-node-dev on src/server.ts, --transpile-only (does NOT type-check)
npx tsc --noEmit   # type-check
npm run build      # tsc -> dist/
node dist/server.js
```

- `npm start` is broken: it runs `dist/server.ts`, but the build emits `dist/server.js`.
- There is no test runner or linter. The Jest/Vitest/SST entries in `.vscode/` are leftovers from another project.

### Required to boot

- `.env` in the package root; run commands from there. Most variables are mapped in `src/app/config/index.ts`, but the `SHOPIFY_*` variables and `CONTACT_RECEIVER_EMAIL` are read directly from `process.env`. Some names are irregular and must match exactly: `APP_PASSWARD` (Gmail app password), `CLOUDINARY_API_KEYS`, `CLOUDINARY_SECRET_KEYS`.
- `firebase-admin-config.json` in the package root (gitignored). `utils/sendNotification.ts` `require`s it at import time, so the server crashes without it.

## Architecture

**Startup** (`src/server.ts`): sets `TZ` to `Pacific/Auckland`, connects to Mongo, resets every user's `isOnline`, seeds a superAdmin if none exists, loads point values from the DB, starts Socket.IO, then runs the expired-subscription check immediately and hourly. The sockets, `setInterval` and in-memory state assume one long-lived process, even though a `vercel.json` exists.

**Modules** (`src/app/modules/<Name>/`): routes → controller → services → model, plus interface and Zod validation files. File naming and casing vary between modules (`about`, `ride`, `Giveway`, `*.route.ts` vs `*.routes.ts`), so check before importing. New routers must be added to `moduleRoutes` in `src/app/routes/index.ts`, mounted under `/api/v1`. The `Product` module exists but is not mounted; store products come from Shopify.

**Request conventions**
- Wrap controllers in `catchAsync`, throw `AppError(status, message)`, and reply with `sendResponse`. `globalErrorHandler` normalises Zod, Mongoose and duplicate-key errors.
- `auth(...roles)` has no role hierarchy: list every allowed role, including `superAdmin`. `auth()` with no arguments rejects everyone. It reloads the user on each request, so `req.user.role` is the current DB role, not the token's; the ID is `req.user.userId`.
- `validateRequest(schema)` takes a flat schema of the body (not `{ body: ... }`) and replaces `req.body` with the parsed result, dropping undeclared keys.
- Uploads: `upload` from `middleware/multer.ts` (memory storage, 10MB), then `uploadImage(req, file?)` from `middleware/upload.ts`, which sends to Cloudinary and returns the URL. Multipart endpoints commonly carry their other fields as a JSON string in `req.body.data`.
- List endpoints chain `QueryBuilder` (`search/filter/sort/paginate/fields`, then `countTotal()`). `filter()` passes every unreserved query parameter into the Mongo filter.
- Many models are soft-deleted with `isDeleted`. Nothing filters this globally, so each query must do it.

**Dates**: "today", week boundaries and claim limits are defined in New Zealand time. Use `utils/nzTime.ts`, and `computeDateBasedStatus` for upcoming/active/ended.

**Membership** (`Shopify/shopifySubscription.service.ts`): `member` vs `guest` is driven by Shopify subscriptions. Webhooks reach `POST /shopify/webhook/order-update`, which passes them to `processSubscriptionWebhook` and then sends order notifications. Upgrades auto-create an account and email a temporary password if the user doesn't exist. Expiry is enforced both by the hourly check and inside `auth`. Upgrade and downgrade must never change the role of `admin` or `superAdmin`. Signature verification relies on `req.rawBody`, captured by the `express.json` `verify` hook in `app.ts`.

**Shred points** (`ShredPoints/`): the balance is `User.shredPoints` and the history is `PointTransaction`; change them together, normally through `addPoints`. `POINT_VALUES` is a mutable in-memory object overwritten from the `PointSettings` document at boot and on every settings update, so read it at call time rather than copying values. Claims and redemptions use conditional `findOneAndUpdate` calls to prevent double-spending. Redeeming creates a Shopify discount code and refunds the points if that fails.

**Realtime** (`utils/socket.ts`): clients authenticate with a JWT in `handshake.query.token`. Each user joins a room named by their user ID, and channels and support sessions use their document IDs as rooms. Socket handlers persist through the same services as the REST routes; controllers emit through `getIO()`.

**Notifications**: `sendNotification` stores a `Notification` document and sends an FCM push if the user has an `fcmToken`. It swallows its own errors.

## Gotchas

- Mongoose 9 middleware does not receive a `next` callback; use async hooks that return.
- `User` hashes passwords in `pre('save')`, so setting `password` through `findByIdAndUpdate` stores plaintext. The same hook generates `memberNumber` and `referralCode`.
- `mongoSanitizeMiddleware` only protects `req.body`. In Express 5 `req.query` is a getter that re-parses on each access, so sanitising it has no effect, and `req.params` is not populated at app level.
