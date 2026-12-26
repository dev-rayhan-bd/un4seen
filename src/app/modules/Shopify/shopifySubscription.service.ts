import mongoose, { ClientSession } from 'mongoose';
import { UserModel } from '../User/user.model';
import { sendNotification } from '../../utils/sendNotification';
import sendEmail from '../../utils/sendEmail';
import { getEmailTemplate } from '../../utils/emailTemplate';
import { generateTempPassword } from '../../utils/generateTempPassword';
import { MembershipPayment, TMembershipPayment } from './membership.model';
import { fetchCustomerOrders, fetchOrderById } from './shopify.service';

/**
 * How membership works
 * --------------------
 * - Every paid membership order is stored once in MembershipPayment.
 * - Access lasts until the end of the latest paid period, plus a short grace
 *   period so a slightly late renewal doesn't interrupt a paying member.
 * - A failed payment or cancellation removes the grace period: the member keeps
 *   what they paid for, then becomes a guest.
 * - The state is always recalculated from the stored payments, so duplicate,
 *   late or out-of-order webhooks all end in the same result.
 *
 * Shopify only sends subscription_contracts/* and subscription_billing_attempts/*
 * to the app that owns the subscription, so nothing here depends on them:
 * without a new paid order, access ends by itself.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const GRACE_DAYS = 2;

type TEndReason = 'cancelled' | 'past_due';

const ACTIVE_TAG = 'syndicate-active';
const CANCELLATION_TAG_KEYWORDS = ['cancelled', 'canceled', 'expired', 'inactive', 'churned', 'unsubscribed'];

const toTagList = (rawTags: string | string[] | undefined | null): string[] =>
  (Array.isArray(rawTags) ? rawTags : (rawTags || '').split(',')).map((t) => t.trim().toLowerCase()).filter(Boolean);

const hasActiveTag = (rawTags: any) => toTagList(rawTags).includes(ACTIVE_TAG);

const hasCancellationTag = (rawTags: any) =>
  toTagList(rawTags).some((tag) => CANCELLATION_TAG_KEYWORDS.some((kw) => tag.includes(kw)));

// ---------------------------------------------------------------------------
// Reading orders
// ---------------------------------------------------------------------------

const lineItemText = (item: any): string =>
  [
    item?.title,
    item?.name,
    item?.variant_title,
    item?.product_type,
    item?.selling_plan_allocation?.selling_plan?.name,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

const isJoiningFee = (item: any) => lineItemText(item).includes('joining fee');

export const isSubscriptionLineItem = (item: any): boolean => {
  if (!item) return false;
  if (item.selling_plan_allocation) return true;
  return /membership|subscription|joining fee/.test(lineItemText(item));
};

/** Length of the paid period in days. */
export const parseSubscriptionDuration = (item: any): number => {
  const text = lineItemText(item);
  if (/year|annual|365/.test(text)) return 365;
  if (/fortnight/.test(text)) return 14;
  if (/week/.test(text)) return 7;
  if (!/month/.test(text)) {
    console.warn(`[Membership] No billing period found in "${item?.title}", using 30 days`);
  }
  return 30;
};

/** The membership in an order. The joining fee is only used if nothing else matches. */
const findMembershipItem = (order: any) => {
  const items = (order?.line_items || []).filter(isSubscriptionLineItem);
  return items.find((item: any) => !isJoiningFee(item)) || items[0];
};

const validDate = (value: any): Date | null => {
  const date = value ? new Date(value) : null;
  return date && !isNaN(date.getTime()) ? date : null;
};

const buildPayment = (order: any, paidAt?: Date | null) => {
  const item = findMembershipItem(order);
  if (!item || !order?.id) return null;

  const start = paidAt || validDate(order.processed_at) || validDate(order.created_at) || new Date();
  const durationDays = parseSubscriptionDuration(item);
  return {
    orderId: order.id.toString(),
    planName: item.title || item.name || 'Syndicate Membership',
    durationDays,
    paidAt: start,
    periodEnd: new Date(start.getTime() + durationDays * DAY_MS),
  };
};

/**
 * Refunded orders still count: staff refund members while keeping their
 * membership running. Cancel the order to remove the access it gave.
 */
const wasPaid = (order: any) =>
  !order?.cancelled_at && ['paid', 'partially_refunded', 'refunded'].includes(order?.financial_status);

// ---------------------------------------------------------------------------
// Calculating the membership state
// ---------------------------------------------------------------------------

export const deriveMembership = (
  payments: Pick<TMembershipPayment, 'paidAt' | 'periodEnd' | 'planName'>[],
  ended: { at?: Date | null; reason?: string | null },
  now = new Date()
) => {
  if (payments.length === 0) return null;

  const longest = payments.reduce((a, b) => (b.periodEnd > a.periodEnd ? b : a));
  const lastPaidAt = Math.max(...payments.map((p) => p.paidAt.getTime()));

  // A failure or cancellation only counts if no payment came after it
  const isEnded = !!ended.at && ended.at.getTime() >= lastPaidAt;
  const paidUntil = longest.periodEnd;
  const expiresAt = isEnded ? paidUntil : new Date(paidUntil.getTime() + GRACE_DAYS * DAY_MS);
  const active = expiresAt > now;
  const endReason = (ended.reason || 'cancelled') as TEndReason;

  return {
    active,
    paidUntil,
    expiresAt,
    planName: longest.planName,
    status: isEnded ? endReason : active ? ('active' as const) : ('expired' as const),
  };
};

type TCriteria = { email?: string; shopifyCustomerId?: string; contractId?: string };

/** One identifier at a time, so two different accounts are never mixed up. */
const findTargetUser = async ({ shopifyCustomerId, contractId, email }: TCriteria) => {
  if (email) {
    const user = await UserModel.findOne({ email });
    if (user) return user;
  }
  if (shopifyCustomerId) {
    const user = await UserModel.findOne({ shopifyCustomerId });
    if (user) return user;
  }
  if (contractId) {
    const user = await UserModel.findOne({ shopifySubscriptionContractId: contractId });
    if (user) return user;
  }
  return null;
};

/** Members without an expiry date were given access by hand. Webhooks leave them alone. */
const isManualMember = (user: any) =>
  user.role === 'member' && !user.subscriptionExpiresAt && !user.subscriptionPaidUntil;

/** Member from before payments were recorded: their expiry date can't be trusted. */
const isLegacyMember = (user: any) => !!user.subscriptionExpiresAt && !user.subscriptionPaidUntil;

/**
 * Runs `change` and recalculates the user in one transaction, so a payment is
 * never saved without the matching access, or the other way round. Concurrent
 * webhooks for the same user conflict on the user document and are retried.
 */
const changeMembership = async (userId: any, change: (session: ClientSession) => Promise<void>) => {
  const run = async () => {
    const session = await mongoose.startSession();
    try {
      let transition: 'activated' | 'ended' | null = null;

      await session.withTransaction(async () => {
        transition = null;
        await change(session);

        const user = await UserModel.findById(userId).session(session);
        if (!user) return;

        const payments = await MembershipPayment.find({ user: userId, voidedAt: null }).session(session).lean();
        const state = deriveMembership(payments, {
          at: user.subscriptionEndedAt,
          reason: user.subscriptionEndReason,
        });

        // No valid payment left. Only act if access came from a recorded payment.
        if (!state && !user.subscriptionPaidUntil) return;

        const active = !!state?.active;
        const wasActive = user.isPremium === true;
        const isElevated = user.role === 'admin' || user.role === 'superAdmin';

        await UserModel.updateOne(
          { _id: userId },
          {
            role: isElevated ? user.role : active ? 'member' : 'guest',
            isPremium: active,
            subscriptionStatus: state ? state.status : 'cancelled',
            subscriptionPaidUntil: state ? state.paidUntil : new Date(),
            subscriptionExpiresAt: state ? state.expiresAt : new Date(),
            ...(state ? { subscriptionPlan: state.planName } : {}),
          },
          { session }
        );

        if (active && !wasActive) transition = 'activated';
        if (!active && wasActive) transition = 'ended';
      });

      return transition as 'activated' | 'ended' | null;
    } finally {
      await session.endSession();
    }
  };

  for (let attempt = 1; ; attempt++) {
    try {
      const transition = await run();
      if (transition) notifyTransition(userId.toString(), transition);
      return;
    } catch (error: any) {
      // Two webhooks inserted the same order at once: the retry sees it as stored
      if (error?.code !== 11000 || attempt >= 3) throw error;
    }
  }
};

/** Sent after the transaction, without making Shopify wait for it. */
const notifyTransition = (userId: string, transition: 'activated' | 'ended') => {
  console.log(`[Membership] ${transition} for user ${userId}`);
  const [title, message] =
    transition === 'activated'
      ? ['Welcome to Syndicate Premium! 🏁', 'Your premium membership is now active. Enjoy exclusive features!']
      : [
          'Membership Status Update ⚠️',
          'Your premium membership has expired or ended. Renew to continue accessing exclusive content.',
        ];
  Promise.resolve(sendNotification(userId, title, message, 'system')).catch((err) =>
    console.error('[Membership] Notification failed:', err)
  );
};

// ---------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------

/**
 * Creates an account, or returns the existing one if another webhook created it
 * first. Also retries when two sign-ups are given the same member number.
 */
export const createAccountOnce = async (data: Record<string, any>) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return { user: await UserModel.create(data as any), created: true };
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      const existing = await UserModel.findOne({ email: data.email });
      if (existing) return { user: existing, created: false };
      if (attempt >= 5) throw error;
    }
  }
};

const createMemberAccount = async (criteria: TCriteria, order: any) => {
  const person = [order?.customer, order?.billing_address, order?.shipping_address].filter(Boolean);
  const tempPassword = generateTempPassword();

  const { user, created } = await createAccountOnce({
    email: criteria.email,
    firstName: person.find((p) => p.first_name)?.first_name || 'Syndicate',
    lastName: person.find((p) => p.last_name)?.last_name || 'Member',
    shopifyCustomerId: criteria.shopifyCustomerId,
    password: tempPassword,
    status: 'active',
    role: 'guest', // the payment itself upgrades the account
  });

  if (created) {
    console.log(`[Membership] Created account for user ${user._id}`);
    sendCredentialsEmail(user.email, user.firstName, tempPassword).catch((err) =>
      console.error(`[Membership] Credentials email failed for user ${user._id}:`, err)
    );
  }
  return user;
};

const sendCredentialsEmail = async (email: string, firstName: string, tempPassword: string) => {
  const html = getEmailTemplate({
    userName: firstName,
    title: 'WELCOME TO THE SYNDICATE',
    body: `
            <p style="color: #f3f4f6 !important; font-size: 15px; line-height: 1.6; margin: 0 0 22px 0;">
              Your Syndicate Membership has been activated! You can now access exclusive Syndicate features in the app using the credentials below:
            </p>
            
            <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width: 440px; margin: 20px auto; background-color: #1a1a1a; border: 1px solid #333333; border-radius: 8px; text-align: left;">
              <tr>
                <td style="padding: 16px 20px; border-bottom: 1px solid #2a2a2a;">
                  <div style="color: #cbd5e1 !important; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 6px;">Email Address</div>
                  <div style="color: #00A3FF !important; font-size: 15px; font-weight: 600; word-break: break-all;">${email}</div>
                </td>
              </tr>
              <tr>
                <td style="padding: 16px 20px;">
                  <div style="color: #cbd5e1 !important; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 6px;">Temporary Password</div>
                  <div>
                    <span style="color: #ffffff !important; font-size: 16px; font-weight: 700; font-family: 'Courier New', Courier, monospace; letter-spacing: 1.5px; background-color: #0a0a0a; border: 1px solid #00A3FF; padding: 6px 14px; border-radius: 4px; display: inline-block; -webkit-user-select: all; user-select: all;">${tempPassword}</span>
                  </div>
                </td>
              </tr>
            </table>

            <p style="color: #cbd5e1 !important; font-size: 13px; font-style: italic; line-height: 1.5; margin: 20px 0 0 0;">
              Note: For security, we recommend changing your password from your profile settings after your first login.
            </p>
          `,
  });
  await sendEmail({ to: email, subject: 'Your Syndicate Membership Credentials', html });
};

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

type TPayment = NonNullable<ReturnType<typeof buildPayment>>;

const storePayments = (userId: any, payments: TPayment[]) => async (session: ClientSession) => {
  for (const payment of payments) {
    await MembershipPayment.updateOne(
      { orderId: payment.orderId },
      { $setOnInsert: { ...payment, user: userId, voidedAt: null } },
      { upsert: true, session }
    );
  }
};

const fetchPaidMemberships = async (user: any): Promise<TPayment[]> => {
  if (!user.shopifyCustomerId || isManualMember(user)) return [];
  const orders = await fetchCustomerOrders(user.shopifyCustomerId);
  return orders.filter(wasPaid).map((o: any) => buildPayment(o)).filter(Boolean) as TPayment[];
};

/** What syncMembershipFromShopify would set, without saving anything. */
export const previewMembership = async (user: any) =>
  deriveMembership(await fetchPaidMemberships(user), {
    at: user.subscriptionEndedAt,
    reason: user.subscriptionEndReason,
  });

/** Copies a member's paid orders from Shopify. Safe to repeat. */
export const syncMembershipFromShopify = async (user: any) => {
  const payments = await fetchPaidMemberships(user);
  if (payments.length > 0) await changeMembership(user._id, storePayments(user._id, payments));
};

const recordPaidOrder = async (criteria: TCriteria, order: any, paidAt?: Date | null) => {
  const payment = buildPayment(order, paidAt);
  if (!payment) return;

  let user = await findTargetUser(criteria);
  if (!user) {
    if (!criteria.email) {
      console.warn(`[Membership] Paid order ${payment.orderId} has no matching account or email`);
      return;
    }
    user = await createMemberAccount(criteria, order);
  }
  if (isManualMember(user)) return;

  if (criteria.shopifyCustomerId && !user.shopifyCustomerId) {
    await UserModel.updateOne({ _id: user._id }, { shopifyCustomerId: criteria.shopifyCustomerId });
    user.shopifyCustomerId = criteria.shopifyCustomerId;
  }

  // Load earlier payments first, so a weekly order can't cut an annual plan short
  if (isLegacyMember(user)) {
    try {
      await syncMembershipFromShopify(user);
    } catch (error) {
      // Still has access: let Shopify retry. No access: don't hold back the payment.
      if (user.isPremium) throw error;
      console.error('[Membership] Could not load earlier orders:', error);
    }
  }

  await changeMembership(user._id, storePayments(user._id, [payment]));
};

const voidOrder = async (criteria: TCriteria, order: any) => {
  const payment = buildPayment(order);
  const user = payment && (await findTargetUser(criteria));
  if (!payment || !user || isManualMember(user)) return;

  if (isLegacyMember(user)) await syncMembershipFromShopify(user);

  // Stored even if the payment hasn't arrived yet, so a late "paid" can't revive it
  await changeMembership(user._id, async (session) => {
    await MembershipPayment.updateOne(
      { orderId: payment.orderId },
      { $set: { voidedAt: new Date() }, $setOnInsert: { ...payment, user: user._id } },
      { upsert: true, session }
    );
  });
};

const endMembership = async (criteria: TCriteria, reason: TEndReason, at: Date) => {
  const user = await findTargetUser(criteria);
  if (!user) {
    console.warn(`[Membership] No account found for a "${reason}" event`);
    return;
  }
  if (isManualMember(user)) return;
  if (isLegacyMember(user)) await syncMembershipFromShopify(user);

  await changeMembership(user._id, async (session) => {
    // $not/$gte: an older event never replaces a newer one
    await UserModel.updateOne(
      { _id: user._id, subscriptionEndedAt: { $not: { $gte: at } } },
      { subscriptionEndedAt: at, subscriptionEndReason: reason },
      { session }
    );
  });
};

/**
 * Turns a member into a guest once their access has run out. The date is checked
 * inside the update, so a renewal arriving at the same moment always wins.
 */
export const expireMembershipIfDue = async (user: any): Promise<boolean> => {
  if (user.role !== 'member' || !user.subscriptionExpiresAt) return false;
  if (new Date(user.subscriptionExpiresAt).getTime() > Date.now()) return false;

  const result = await UserModel.updateOne(
    { _id: user._id, role: 'member', subscriptionExpiresAt: { $ne: null, $lte: new Date() } },
    [
      {
        $set: {
          role: 'guest',
          isPremium: false,
          subscriptionStatus: {
            $cond: [{ $eq: ['$subscriptionStatus', 'active'] }, 'expired', '$subscriptionStatus'],
          },
        },
      },
    ],
    { updatePipeline: true } as any
  );
  if (result.modifiedCount === 0) return false;

  notifyTransition(user._id.toString(), 'ended');
  return true;
};

let isChecking = false;

/**
 * Hourly job. Before anyone loses access, their orders are checked in Shopify,
 * so a missed webhook doesn't lock out a paying member.
 */
export const checkAndDowngradeExpiredUsers = async () => {
  if (isChecking) return;
  isChecking = true;
  try {
    const now = Date.now();
    const users = await UserModel.find({
      $or: [
        { role: 'member', subscriptionExpiresAt: { $ne: null, $lt: new Date(now + DAY_MS) } },
        // Recently ended: pick up a renewal whose webhook never arrived
        {
          role: 'guest',
          subscriptionStatus: { $in: ['expired', 'past_due'] },
          subscriptionExpiresAt: { $gt: new Date(now - 14 * DAY_MS) },
        },
      ],
    });

    for (const user of users) {
      try {
        await syncMembershipFromShopify(user);
      } catch (error: any) {
        console.error(`[Membership] Shopify check failed for user ${user._id}:`, error?.message);
      }
      const latest = await UserModel.findById(user._id);
      if (latest) await expireMembershipIfDue(latest);
    }
  } catch (error) {
    console.error('[Membership] Expiry check failed:', error);
  } finally {
    isChecking = false;
  }
};

// ---------------------------------------------------------------------------
// Webhooks
// ---------------------------------------------------------------------------

/** Reads the customer from a webhook. The top-level id is only a customer in customers/*. */
export const getWebhookCustomer = (topic: string, payload: any) => ({
  email:
    (payload?.email || payload?.customer?.email || payload?.order?.email || payload?.customer_email)
      ?.toLowerCase()
      ?.trim() || undefined,
  shopifyCustomerId:
    (payload?.customer?.id || payload?.customer_id || (topic.startsWith('customers/') ? payload?.id : undefined))
      ?.toString() || undefined,
});

/**
 * Handles every webhook that can affect membership. Errors are thrown on purpose:
 * the controller then answers with an error and Shopify sends the webhook again.
 */
export const processSubscriptionWebhook = async (topic: string, payload: any, triggeredAt?: string) => {
  const criteria: TCriteria = getWebhookCustomer(topic, payload);
  const headerDate = validDate(triggeredAt);
  const eventAt = headerDate && headerDate.getTime() <= Date.now() ? headerDate : new Date();

  switch (topic) {
    case 'orders/create':
      // Unpaid orders give no access. orders/paid follows once the money arrives.
      if (payload?.financial_status === 'paid') await recordPaidOrder(criteria, payload);
      break;

    case 'orders/paid':
      await recordPaidOrder(criteria, payload, headerDate ? eventAt : null);
      break;

    case 'orders/cancelled':
      await voidOrder(criteria, payload);
      break;

    case 'subscription_contracts/create':
    case 'subscription_contracts/update': {
      const contractId = payload?.id?.toString();
      const status = (payload?.status || '').toUpperCase();

      // A contract isn't a payment: only remember its ID
      if (contractId && ['', 'ACTIVE'].includes(status)) {
        const user = await findTargetUser({ ...criteria, contractId });
        if (user) await UserModel.updateOne({ _id: user._id }, { shopifySubscriptionContractId: contractId });
      } else if (['CANCELLED', 'EXPIRED', 'PAUSED'].includes(status)) {
        await endMembership({ ...criteria, contractId }, 'cancelled', eventAt);
      } else if (status === 'FAILED') {
        await endMembership({ ...criteria, contractId }, 'past_due', eventAt);
      }
      break;
    }

    case 'subscription_billing_attempts/success': {
      if (!payload?.order_id) break;
      const order = await fetchOrderById(payload.order_id.toString());
      if (order && wasPaid(order)) await recordPaidOrder(getWebhookCustomer('orders/paid', order), order);
      break;
    }

    case 'subscription_billing_attempts/failure':
      await endMembership(
        { ...criteria, contractId: payload?.subscription_contract_id?.toString() },
        'past_due',
        eventAt
      );
      break;

    case 'customers/update': {
      // Tags never give access by themselves, they only trigger a check of the paid orders
      if (hasActiveTag(payload?.tags)) {
        const user = await findTargetUser(criteria);
        if (user?.isPremium || !criteria.shopifyCustomerId) break;
        const orders = await fetchCustomerOrders(criteria.shopifyCustomerId);
        const current = orders.filter((o: any) => {
          const payment = wasPaid(o) && buildPayment(o);
          return payment && payment.periodEnd > new Date();
        });
        for (const order of current) await recordPaidOrder(criteria, order);
      } else if (hasCancellationTag(payload?.tags)) {
        await endMembership(criteria, 'cancelled', eventAt);
      }
      break;
    }

    default:
      break;
  }
};
