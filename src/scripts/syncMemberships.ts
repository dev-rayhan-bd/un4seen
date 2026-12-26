/**
 * One-off: replaces the old, wrong expiry dates with dates based on real Shopify orders.
 *
 *   node dist/scripts/syncMemberships.js           shows the changes, saves nothing
 *   node dist/scripts/syncMemberships.js --apply   saves them
 *
 * Members without an expiry date (access given by hand) are not changed.
 */
import mongoose from 'mongoose';
import config from '../app/config';
import { UserModel } from '../app/modules/User/user.model';
import { MembershipPayment, WebhookClaim } from '../app/modules/Shopify/membership.model';
import { previewMembership, syncMembershipFromShopify } from '../app/modules/Shopify/shopifySubscription.service';

const day = (date?: Date | null) => (date ? new Date(date).toISOString().slice(0, 10) : 'none');

const main = async () => {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(config.database_url as string, { autoIndex: apply, autoCreate: apply });
  if (apply) await Promise.all([MembershipPayment.init(), WebhookClaim.init()]);
  console.log(`Database: ${mongoose.connection.host} | ${apply ? 'APPLYING' : 'preview only'}`);

  const members = await UserModel.find({ role: 'member' });
  for (const user of members) {
    const label = `${user.memberNumber} now: ${day(user.subscriptionExpiresAt)}`;
    if (!user.subscriptionExpiresAt) {
      console.log(`${label} -> unchanged (no expiry date)`);
      continue;
    }
    const state = await previewMembership(user);
    if (!state) {
      console.log(`${label} -> unchanged (no paid membership order found, check by hand)`);
      continue;
    }
    console.log(`${label} -> ${day(state.expiresAt)} ${state.active ? 'member' : 'GUEST'} (${state.planName})`);
    if (apply) await syncMembershipFromShopify(user);
  }
};

main()
  .catch((error) => {
    console.error('Failed:', error?.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
