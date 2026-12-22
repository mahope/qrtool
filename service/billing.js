'use strict';

const { transaction } = require('./db');
const mails = require('./mails');

// past_due still redirects: Stripe is retrying the card, and a printed code
// should not stop because a card expired yesterday.
const LIVE = "('active', 'trialing', 'past_due')";
const FINISHED = "('canceled', 'incomplete_expired')";

function createBilling({ db, stripe, config, send, now }) {
    const live = db.prepare(`SELECT * FROM subscriptions WHERE account_id = ? AND status IN ${LIVE} ORDER BY ends_at DESC LIMIT 1`);
    const unfinished = db.prepare(`SELECT 1 FROM subscriptions WHERE account_id = ? AND status NOT IN ${FINISHED} LIMIT 1`);
    const byCustomer = db.prepare('SELECT * FROM accounts WHERE stripe_customer_id = ?');
    const accountUrl = `${config.baseUrl}/konto`;

    const subscriptionOf = accountId => live.get(accountId) || null;
    const canDelete = accountId => !unfinished.get(accountId);

    async function checkoutUrl(account, plan) {
        let customer = account.stripe_customer_id;
        if (!customer) {
            // The key makes two quick clicks end up with the same customer.
            const created = await stripe.createCustomer({
                email: account.email,
                preferred_locales: [account.lang],
                metadata: { account_id: account.id }
            }, `qrtool-customer-${account.id}-${account.created_at}`);
            customer = created.id;
            db.prepare('UPDATE accounts SET stripe_customer_id = ? WHERE id = ?').run(customer, account.id);
        }
        const session = await stripe.createCheckout({
            mode: 'subscription',
            customer,
            line_items: [{ price: config.stripe.prices[plan], quantity: 1 }],
            automatic_tax: { enabled: true },
            // Stripe Tax needs an address, and a VAT number needs a name; both
            // are typed at Checkout and must be saved on the existing customer.
            customer_update: { address: 'auto', name: 'auto' },
            tax_id_collection: { enabled: true },
            locale: account.lang,
            // The shortest Stripe allows, so an old tab cannot start a second subscription.
            expires_at: Math.floor(now() / 1000) + 31 * 60,
            success_url: `${accountUrl}?betaling=modtaget`,
            cancel_url: accountUrl
        });
        return session.url;
    }

    async function portalUrl(account) {
        const session = await stripe.createPortal({
            customer: account.stripe_customer_id, locale: account.lang, return_url: accountUrl
        });
        return session.url;
    }

    // Events can arrive late or in the wrong order, so the event only says which
    // subscription changed and the current state is read from Stripe.
    async function syncSubscription(id) {
        const sub = await stripe.getSubscription(id);
        const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
        const found = byCustomer.get(customer);
        if (!found) return; // the account was deleted
        const item = sub.items.data[0];
        const plan = Object.keys(config.stripe.prices).find(key => config.stripe.prices[key] === item?.price.id) || null;
        const endsAt = sub.cancel_at || item?.current_period_end || null;
        transaction(db, () => {
            const before = subscriptionOf(found.id);
            db.prepare(`INSERT INTO subscriptions (id, account_id, status, plan, ends_at, cancels) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (id) DO UPDATE SET status = excluded.status, plan = excluded.plan,
                    ends_at = excluded.ends_at, cancels = excluded.cancels`)
                .run(sub.id, found.id, sub.status, plan, endsAt && endsAt * 1000, sub.cancel_at_period_end || sub.cancel_at ? 1 : 0);
            const after = subscriptionOf(found.id);
            if (after) db.prepare('UPDATE accounts SET pause_mail_due = 0 WHERE id = ?').run(found.id);
            else if (before) db.prepare('UPDATE accounts SET pause_mail_due = 1 WHERE id = ?').run(found.id);
        });
        // Kept as a flag so the mail is still sent when Stripe retries after a mail error.
        const account = byCustomer.get(customer);
        const { count } = db.prepare('SELECT count(*) AS count FROM codes WHERE account_id = ?').get(account.id);
        if (account.pause_mail_due) {
            if (count) await send(account.email, mails.paused({ lang: account.lang, count, url: accountUrl, config }));
            db.prepare('UPDATE accounts SET pause_mail_due = 0 WHERE id = ?').run(account.id);
        }
    }

    async function process(event) {
        if (event.livemode !== config.stripe.live) return;
        const object = event.data.object;
        if (event.type.startsWith('customer.subscription.')) {
            await syncSubscription(object.id);
            return;
        }
        const receipt = event.type === 'invoice.paid' && object.amount_paid > 0;
        // Only the first failed renewal: later retries would repeat the same mail,
        // and a declined card at Checkout is already shown there.
        const failed = event.type === 'invoice.payment_failed'
            && object.billing_reason === 'subscription_cycle' && object.attempt_count === 1;
        if (!receipt && !failed) return;
        if (db.prepare('SELECT 1 FROM stripe_events WHERE id = ?').get(event.id)) return;
        const account = byCustomer.get(object.customer);
        if (!account) return;
        const build = receipt ? mails.receipt : mails.paymentFailed;
        await send(account.email, build({ lang: account.lang, invoice: object, url: accountUrl, config }));
        db.prepare('INSERT INTO stripe_events (id, received_at) VALUES (?, ?)').run(event.id, now());
    }

    // One at a time: Stripe can deliver two events, or the same one twice, at once.
    let queue = Promise.resolve();
    function handleEvent(event) {
        const result = queue.then(() => process(event));
        queue = result.catch(() => {});
        return result;
    }

    return { canDelete, checkoutUrl, handleEvent, portalUrl, subscriptionOf };
}

module.exports = { createBilling };
