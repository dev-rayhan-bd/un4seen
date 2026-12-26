import { Schema, model, Types } from 'mongoose';

/**
 * One document per paid membership order. The unique orderId is what makes
 * payments idempotent: however many webhooks Shopify sends for an order, it
 * only ever counts once. A member's expiry date is always derived from these.
 */
export type TMembershipPayment = {
  orderId: string;
  user: Types.ObjectId;
  planName: string;
  durationDays: number;
  paidAt: Date;
  periodEnd: Date;
  voidedAt?: Date | null; // set when the order is cancelled
};

const membershipPaymentSchema = new Schema<TMembershipPayment>(
  {
    orderId: { type: String, required: true, unique: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    planName: { type: String, required: true },
    durationDays: { type: Number, required: true },
    paidAt: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    voidedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export const MembershipPayment = model<TMembershipPayment>('MembershipPayment', membershipPaymentSchema);

/** One-time claims, so repeated webhooks don't repeat a push notification. */
const webhookClaimSchema = new Schema({
  key: { type: String, required: true, unique: true },
  createdAt: { type: Date, default: Date.now, expires: 90 * 24 * 60 * 60 },
});

export const WebhookClaim = model('WebhookClaim', webhookClaimSchema);

/** Returns true only for the first caller with this key. */
export const claimOnce = async (key: string): Promise<boolean> => {
  try {
    await WebhookClaim.create({ key });
    return true;
  } catch (error: any) {
    if (error?.code === 11000) return false;
    throw error;
  }
};
