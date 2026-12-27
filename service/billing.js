'use strict';

const { transaction } = require('./db');
const { HttpError } = require('./http');
const mails = require('./mails');

// The states in which the owner can make and edit codes and see their scans.
// past_due is one: Stripe is still retrying the card.
const LIVE = "('active', 'trialing', 'past_due')";
const FINISHED = ['canceled', 'incomplete_expired'];
const UNFINISHED = `status NOT IN ('${FINISHED.join("', '")}')`;
// Those that run or can charge. An incomplete one has never been paid: the customer may be trying another card
// on its page right now.
const RUNNING = `${UNFINISHED} AND status <> 'incomplete'`;
// With a store connection the state is the last one read, which also covers a grace
// period after ends_at. Without one, nothing would ever end it, so ends_at does.
const currentAt = (time, store) => (store ? 'TRUE' : `(source = 'stripe' OR ends_at > ${time})`);
const HOUR = 60 * 60 * 1000;
// So many payment pages not opened in a day are more than one customer's bad moment.
const MANY_REFUSALS = 3;
// Whether the error is Stripe's own trouble, or our key's. Anything else is an answer, about one customer.
const isOutage = error => (error.status ? error.status >= 500 || [401, 403, 429].includes(error.status) : error.name !== 'Error');
const STARTED = ['INITIAL_PURCHASE', 'RENEWAL', 'UNCANCELLATION'];

// The first and the last failure since something last worked. An hour between them is no short outage, and with few customers it can
// be days before there are three. More than a week apart they are two outages, not one.
function outage(now) {
    let shut = null;
    const still = () => shut && shut.last > now() - 7 * 24 * HOUR;
    return {
        fail: () => { shut = { first: still() ? shut.first : now(), last: now() }; },
        open: () => { shut = null; },
        lasts: () => Boolean(still() && shut.last - shut.first >= HOUR)
    };
}

// store is the RevenueCat client, or null when purchases in the app are switched off.
// checkMs is for everything Stripe is asked before a new payment page, together: others wait in the queue.
// answerMs is for a refresh, from the request until RevenueCat and Stripe are given up: the app only waits 15 seconds for an answer.
function createBilling({ db, stripe, store = null, config, send, log, now, checkMs = 10 * 1000, answerMs = 12 * 1000 }) {
    const CURRENT = currentAt('?2', store);
    const live = db.prepare(`SELECT * FROM subscriptions WHERE account_id = ?1 AND status IN ${LIVE}
        AND ${CURRENT} AND (?3 IS NULL OR source = ?3) ORDER BY ends_at DESC LIMIT 1`);
    const inSource = which => db.prepare(`SELECT * FROM subscriptions WHERE account_id = ?1 AND source = ?3 AND ${which} AND ${CURRENT}
        ORDER BY status IN ${LIVE} DESC, cancels, ends_at DESC`);
    const unfinished = inSource(UNFINISHED);
    const runs = inSource(RUNNING);
    const byCustomer = db.prepare('SELECT * FROM accounts WHERE stripe_customer_id = ?');
    const byId = db.prepare('SELECT * FROM accounts WHERE id = ?');
    const shut = outage(now); // no payment page can be opened
    // The app is told not to sell. Only what the service has asked for itself counts, so no customer can give an alarm.
    const shutInApp = outage(now);
    // Those who were, and why Stripe has not been asked with success about them since: account -> { customer, left }.
    // left: Stripe answered, but did not close the payment page.
    const kept = new Map();
    const accountUrl = `${config.baseUrl}/konto`;

    const liveIn = (accountId, source) => live.get(accountId, now(), source) || null;
    const subscriptionOf = accountId => liveIn(accountId, null);
    // One that can still charge, or is still running, also when it gives no access.
    const unfinishedIn = (accountId, source) => unfinished.get(accountId, now(), source) || null;

    const running = accountId => ['stripe', 'store'].flatMap(source => runs.all(accountId, now(), source));

    // Set by hand for one account at a time (admin.js free-access). It is not a subscription: nothing is
    // charged or sold, it has no end, and a real subscription on the same account works as ever beside it.
    const free = db.prepare('SELECT 1 FROM free_access WHERE account_id = ?');
    const isFree = accountId => Boolean(free.get(accountId));
    // Whether the owner can make and edit codes and see their scans, and how many codes they can have.
    const hasAccess = accountId => isFree(accountId) || Boolean(subscriptionOf(accountId));
    const maxCodesOf = accountId => (isFree(accountId) ? Infinity : config.maxCodes);

    // No mail about an ended subscription is due while access is free, and none when it is switched off:
    // there may never have been a subscription.
    const setFree = (accountId, on) => transaction(db, () => {
        if (!on) return db.prepare('DELETE FROM free_access WHERE account_id = ?').run(accountId);
        db.prepare('UPDATE accounts SET pause_mail_due = 0 WHERE id = ?').run(accountId);
        return db.prepare('INSERT OR IGNORE INTO free_access (account_id, created_at) VALUES (?, ?)').run(accountId, now());
    });

    // Why the account must be kept, as a key in strings.js, or null. Only the customer can
    // cancel in a store; once that is done nothing is charged, so the account can go.
    function deleteBlocker(accountId) {
        if (unfinishedIn(accountId, 'stripe')) return 'deleteAccountFirst';
        return unfinished.all(accountId, now(), 'store').some(row => !row.cancels) ? 'deleteStoreFirst' : null;
    }

    // The store subscription whose paid period is lost with the account, or null. Only a
    // cancelled one: before that the account cannot be deleted.
    function paidPeriodLost(accountId) {
        const row = unfinishedIn(accountId, 'store');
        return row?.cancels === 1 && row.ends_at > now() ? row : null;
    }

    // One at a time: Stripe can deliver two events, or the same one twice, at
    // once, and a checkout must not start while its account is being deleted.
    let queue = Promise.resolve();
    const asked = new Map(); // refreshes that wait in it
    const background = new Set();
    function inBackground(promise) {
        const work = promise.finally(() => background.delete(work));
        background.add(work);
    }
    function inTurn(work) {
        const result = queue.then(work);
        queue = result.catch(() => {});
        return result;
    }

    // The customers of whom Stripe has shown that nothing was paid or could be: no page of ours was open any more, and none was
    // finished with an unknown end. At Stripe a page that is closed or too old stays so, and nothing on it is processed any
    // more, so this holds until a new page is opened. The value is the account's start_requested_at then, which changes with every
    // page, also one that another process opens. Only in memory: after a restart it is asked again.
    const clear = new Map();
    const isClear = account => clear.has(account.stripe_customer_id) && clear.get(account.stripe_customer_id) === account.start_requested_at;
    function noteClear(customer, start) {
        for (const [key, at] of clear) if (at <= now() - 24 * HOUR) clear.delete(key); // no longer needed, see refresh
        if (start) clear.set(customer, start);
    }

    const isOurs = page => Boolean(page.success_url?.startsWith(accountUrl));

    async function openPages(customer, { every = false, signal, ask }) {
        const pages = (await ask('checkout sessions', () => stripe.openCheckouts(customer, { signal })) || []).filter(page => every || isOurs(page));
        if (pages.length) clear.delete(customer);
        return pages;
    }

    // Closes the customer's open payment pages: ours, or every one. One that fails does not leave the others open.
    async function closeCheckouts(customer, { every = false, signal, ask = (name, call) => call() } = {}) {
        let failure = null;
        for (const page of await openPages(customer, { every, signal, ask })) {
            try {
                await ask('checkout sessions', () => stripe.expireCheckout(page.id, { signal }));
            } catch (error) {
                failure ||= error;
            }
        }
        if (failure) throw failure;
    }

    // When a subscription becomes known, from Stripe or from the app, no page may be left that can start another: one
    // opened before the purchase, or by another process during a deployment. It begins when the queue has done what
    // it holds now, and nobody waits for it. An error only leaves the page open until it is too old.
    const closing = new Set();
    function closeLeftPages(accountId) {
        if (closing.has(accountId)) return;
        closing.add(accountId);
        inBackground(queue.then(async () => {
            closing.delete(accountId);
            const customer = byId.get(accountId)?.stripe_customer_id;
            if (!customer || !running(accountId).length) return;
            await closeCheckouts(customer, { signal: AbortSignal.timeout(checkMs) });
        }).catch(error => log(`payment pages left open beside a running subscription: ${error.message}`)));
    }

    // What Stripe knows about the customer, once no open page can start a subscription. The order matters: a page paid
    // a moment ago cannot be closed, but is then among the finished ones or its subscription is in the list.
    // pending: the id of a finished page of ours whose subscription is not in the list yet, or null (Stripe makes it
    // after the payment). One that has ended is in the list. Only from the last day, so nobody waits for one that never comes.
    // ours: the subscriptions made on our pages. unclosed: the error, if a page could not be closed. Any other error is thrown: it never means that there is nothing.
    // Before a sale (selling) a 403 is passed over, and only that: the key lacks a permission until a person mends
    // it, and that must not close the shop. The other errors pass by themselves, or stop the new page too.
    // shown: whether the answers show that no page is or can be paid without its subscription being in subs or known to have ended.
    // They can do that without the list of subscriptions, but not without the pages.
    // unknown: a page of any age is paid, and the subscription on it is not known to have ended, because the list is missing.
    // With close: false the open pages are left as they are, and then nothing is shown if there are any.
    async function lookUp(customer, { every = false, selling = false, close = true, ms = checkMs } = {}) {
        const signal = AbortSignal.timeout(ms);
        const lacking = new Set();
        const ask = async (name, call) => {
            try {
                return await call();
            } catch (error) {
                if (!selling || error.status !== 403) throw error;
                lacking.add(name);
                return null;
            }
        };
        try {
            let unclosed = null;
            let left = 0;
            if (close) {
                try {
                    await closeCheckouts(customer, { every, signal, ask });
                } catch (error) {
                    unclosed = error;
                }
            } else {
                left = (await openPages(customer, { every, signal, ask })).length;
            }
            const finished = (await ask('checkout sessions', () => stripe.finishedCheckouts(customer, { signal })) || []).filter(isOurs);
            const subs = await ask('subscriptions', () => stripe.subscriptionsOf(customer, { signal }));
            // Without the list, only a page that has no subscription at all is known to wait for one.
            const waits = page => (subs ? !subs.some(sub => sub.id === page.subscription) : !page.subscription);
            const pending = finished.find(page => page.created >= Math.floor((now() - 24 * HOUR) / 1000) && waits(page))?.id || null;
            const shown = !unclosed && !left && !lacking.has('checkout sessions') && !pending
                && (Boolean(subs) || finished.every(page => hasEnded.get(page.subscription)));
            const unknown = !subs && finished.some(page => page.subscription && !hasEnded.get(page.subscription));
            if (finished.length && !shown) clear.delete(customer);
            return { subs: subs || [], ours: new Set(finished.map(page => page.subscription)), pending, unclosed, shown, unknown };
        } finally {
            if (lacking.size) log(`STRIPE KEY LACKS A PERMISSION (${[...lacking].join(', ')}): a second subscription cannot be prevented`);
        }
    }

    const notePending = page => log(`payment page ${page} is finished but its subscription is not there yet: the customer was asked to wait`);

    // found: 'existing' when the customer has a subscription, 'pending' when one is on its way, else null. shown: whether
    // null then means that there is none, and not only that Stripe did not say. unknown: as in lookUp.
    async function purchaseOf(accountId, customer, { close, ms } = {}) {
        const start = byId.get(accountId)?.start_requested_at;
        const { subs, ours, pending, unclosed, shown, unknown } = await lookUp(customer, { selling: true, close, ms });
        let found = false;
        for (const sub of subs) {
            const known = isKnown.get(sub.id, accountId);
            // One we know, or that was bought on a page of ours, counts on any price: ours can have been replaced since then.
            const unfinished = !FINISHED.includes(sub.status) && (known || ours.has(sub.id) || sub.items.data.some(item => planOf(item.price.id)));
            // Also one that we knew and that has ended.
            if (unfinished || known) saveSubscription(accountId, sub);
            found ||= Boolean(unfinished);
        }
        if (found) {
            clear.delete(customer);
            return { found: 'existing', shown: true };
        }
        if (pending) {
            notePending(pending);
            return { found: 'pending', shown: true };
        }
        if (unclosed) throw Object.assign(unclosed, { left: true });
        if (shown) noteClear(customer, start);
        return { found: null, shown, unknown };
    }

    // For the app, before and after a purchase in a store: reads the account anew at RevenueCat and Stripe. Returns
    // whether a payment on the site can be under way, so that nothing may be bought in the store now.
    // watching: the app only looks for something that has been bought, and sells nothing on this answer. So an open page is
    // left alone: the customer may be paying on it. The answer is then never that something may be bought.
    async function refresh(accountId, started, { watching = false } = {}) {
        const ms = () => Math.max(0, Math.ceil(started + answerMs - performance.now()));
        try {
            await syncStore(accountId, { signal: AbortSignal.timeout(ms()) });
        } catch (error) {
            // No answer passes, a refused key does not. The app must not read either as leave to sell.
            if (!isOutage(error) || [401, 403].includes(error.status)) throw error;
            log(`RevenueCat not asked about a purchase in the app: ${error.message}`);
            throw new HttpError(503, 'waitedTooLong');
        }
        const customer = byId.get(accountId)?.stripe_customer_id;
        // With one in a store, or free access, nothing is sold anyway.
        if (!customer || isFree(accountId) || unfinishedIn(accountId, 'store')) return false;
        let paid = false;
        let left = false;
        try {
            if (await runsAtStripe(accountId, ms)) return false;
            const { found, shown, unknown } = await purchaseOf(accountId, customer, { close: !watching, ms: ms() });
            if (shown) {
                kept.delete(accountId);
                shutInApp.open();
                return found === 'pending';
            }
            paid = unknown;
        } catch (error) {
            left = Boolean(error.left);
            log(`Stripe not asked about a payment on the site: ${error.message}`);
        }
        if (watching) return true;
        // Not known now. One with a paid page has to wait, however old it is. Of the others only somebody who has opened a payment
        // page within a day, the same day as in lookUp, and since Stripe last showed that there was nothing, can have a payment that
        // we have not heard of. Everybody else can buy.
        const account = byId.get(accountId);
        const waits = paid || (account?.start_requested_at > now() - 24 * HOUR && !isClear(account));
        if (waits) kept.set(accountId, { customer, left });
        return waits;
    }

    // Maintenance asks Stripe about those who were kept from buying in the app, until it has answered: so an alarm is about Stripe and not
    // about one customer, one customer is enough to find it, and it ends without anybody trying to buy. It only reads.
    async function askAgain() {
        for (const [accountId, { customer }] of [...kept].slice(0, 20)) {
            try {
                const { shown, pending } = await lookUp(customer, { close: false });
                if (shown || pending) kept.delete(accountId);
            } catch (error) {
                if (isOutage(error)) return shutInApp.fail(); // the others would hear the same
                kept.delete(accountId);
            }
            shutInApp.open();
            // Refused while Stripe was away: the page is open because nobody has tried to close it since.
            if (kept.get(accountId)?.left === false) kept.delete(accountId);
        }
        return null;
    }

    // Whether the account has a subscription at Stripe that is not known to have ended. The event about the end can be late too, so
    // Stripe is asked. When it does not answer, what we know stands. The mail about the end is left to the event or to maintenance.
    async function runsAtStripe(accountId, ms) {
        for (const { id } of unfinished.all(accountId, now(), 'stripe')) {
            try {
                saveSubscription(accountId, await stripe.getSubscription(id, { signal: AbortSignal.timeout(ms()) }));
            } catch (error) {
                log(`subscription not read again: ${error.message}`);
            }
        }
        return Boolean(unfinishedIn(accountId, 'stripe'));
    }

    // The url of the new page. Or found, 'existing' or 'pending', and the customer: then there is no new page. Null when the account was deleted or
    // given free access while this waited its turn, or has a store subscription.
    async function startCheckout(accountId, plan) {
        const account = byId.get(accountId);
        if (!account) return null;
        // A purchase in the app can be newer than the last event. When RevenueCat does not
        // answer, only customers who use the app have to wait.
        await syncStore(accountId);
        if (unfinishedIn(accountId, 'store') || isFree(accountId)) return null;
        let customer = account.stripe_customer_id;
        if (customer) {
            const { found } = await purchaseOf(accountId, customer);
            if (found) return { found, customer };
        } else {
            // The key makes two quick clicks end up with the same customer.
            const created = await stripe.createCustomer({
                email: account.email,
                preferred_locales: [account.lang],
                // Other products share the Stripe account, and the yearly clean-up looks for this.
                metadata: { product: 'qrtool', account_id: account.id }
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
            // The shortest Stripe allows. Until then an open page can be paid, so the next one closes it.
            expires_at: Math.floor(now() / 1000) + 31 * 60,
            success_url: `${accountUrl}?betaling=modtaget`,
            cancel_url: accountUrl
        });
        clear.delete(customer); // it can be paid from now on
        shut.open();
        return { url: session.url };
    }

    // Runs remove() only when nothing can be charged afterwards; otherwise returns the
    // reason. Open checkouts are closed first, and Stripe and RevenueCat are asked,
    // because a webhook may still be on its way. An error from either keeps the account.
    // An id is used again when the newest account is deleted, so while this waits it can
    // become somebody else's: only the id and the email together are the account.
    async function closeAccount({ id: accountId, email }, remove) {
        const exists = () => byId.get(accountId)?.email === email;
        if (!exists()) return null;
        const customer = byId.get(accountId).stripe_customer_id;
        let unused = false;
        let pending = null;
        if (customer) {
            const found = await lookUp(customer, { every: true });
            if (found.unclosed) throw found.unclosed;
            ({ pending } = found);
            unused = found.subs.length === 0;
            for (const sub of found.subs.filter(({ status }) => !FINISHED.includes(status))) await syncSubscription(sub.id);
        }
        await syncStore(accountId);
        const blocker = exists() ? deleteBlocker(accountId) || (pending && 'deletePaymentPending') : null;
        if (blocker === 'deletePaymentPending') notePending(pending);
        if (blocker) return blocker;
        const mine = exists();
        remove();
        // After the account: if that fails, it still has a customer it can pay with.
        // Nobody waits for it: the account is gone, and Stripe may be slow.
        if (unused && mine && !byCustomer.get(customer)) inBackground(deleteUnusedCustomer(customer));
        return null;
    }

    // Stripe gets the email when the payment page is opened. Without a subscription, an invoice
    // or a payment there is nothing the bookkeeping law wants kept. Any doubt keeps the customer,
    // and never the account: the yearly clean-up at Stripe finds those that are left.
    // A restart in the middle loses it, so the log says when it begins and ends: begun without an end is one
    // of those. Without the id, because it belongs to somebody who asked to be deleted.
    async function deleteUnusedCustomer(customer) {
        const note = text => log(`customer at Stripe of a deleted account: ${text}`);
        note('clean-up begun');
        try {
            for (const list of [stripe.invoicesOf, stripe.paymentsOf]) {
                if ((await list(customer)).data.length) return note('clean-up ended, kept because of an invoice or a payment');
            }
            await stripe.deleteCustomer(customer);
            note('clean-up ended, deleted');
        } catch (error) {
            log(`${customer} is kept at Stripe although its account is deleted: ${error.message}. Delete it there if it has no invoices or payments`);
        }
    }

    // The portal's link logs whoever opens it in as the customer, so it is never logged.
    async function portalUrl(account, { returnUrl = accountUrl, configuration = config.stripe.portalConfiguration } = {}) {
        const session = await stripe.createPortal({
            customer: account.stripe_customer_id, locale: account.lang, return_url: returnUrl, configuration
        });
        return session.url;
    }

    const planOf = price => Object.keys(config.stripe.prices).find(key => config.stripe.prices[key] === price) || null;

    // What an invoice charged for, or null when the price is not one of ours or has no amount.
    function paidOn(invoice) {
        const pricing = invoice.lines?.data?.at(-1)?.pricing;
        const plan = planOf(pricing?.price_details?.price);
        const amount = Number(pricing?.unit_amount_decimal);
        return plan && amount > 0 ? { plan, amount } : null;
    }

    const isKnown = db.prepare('SELECT 1 FROM subscriptions WHERE id = ? AND account_id = ?');
    const hasEnded = db.prepare(`SELECT 1 FROM subscriptions WHERE id = ? AND status IN ('${FINISHED.join("', '")}')`);

    function saveSubscription(accountId, sub) {
        const item = sub.items.data[0];
        const endsAt = sub.cancel_at || item?.current_period_end || null;
        changeAccess([accountId], () => db.prepare(`INSERT INTO subscriptions (id, account_id, status, plan, ends_at, cancels) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET status = excluded.status, plan = excluded.plan,
                ends_at = excluded.ends_at, cancels = excluded.cancels`)
            .run(sub.id, accountId, sub.status, planOf(item?.price.id), endsAt && endsAt * 1000, sub.cancel_at_period_end || sub.cancel_at ? 1 : 0));
    }

    // Events can arrive late or in the wrong order, so the event only says which
    // subscription changed and the current state is read from Stripe.
    async function syncSubscription(id) {
        const sub = await stripe.getSubscription(id);
        const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
        const found = byCustomer.get(customer);
        if (!found) {
            // Not cancelled here: a person decides. Other products can share the
            // Stripe account, so only our own prices are mentioned.
            if (planOf(sub.items.data[0]?.price.id) && !FINISHED.includes(sub.status)) log(`subscription ${sub.id} is ${sub.status} but has no account: cancel it in Stripe`);
            return;
        }
        saveSubscription(found.id, sub);
        await sendEnded(found.id);
    }

    // pause_mail_due marks the "subscription ended" mail: it is due when the last source
    // of access ends. Kept as a flag so the mail is still sent later when it fails now.
    function changeAccess(accountIds, write) {
        // For each account: a purchase moved from one of them to another is new there.
        const known = accountIds.map(id => running(id).map(row => row.id));
        transaction(db, () => {
            const before = accountIds.map(hasAccess);
            write();
            accountIds.forEach((id, i) => {
                if (hasAccess(id)) db.prepare('UPDATE accounts SET pause_mail_due = 0 WHERE id = ?').run(id);
                else if (before[i]) db.prepare('UPDATE accounts SET pause_mail_due = 1 WHERE id = ?').run(id);
            });
        });
        for (const [i, id] of accountIds.entries()) {
            const rows = running(id);
            if (rows.length) closeLeftPages(id);
            // Said once, when the second one becomes known. A person decides which of them to cancel and refund.
            if (rows.length > 1 && rows.some(row => !known[i].includes(row.id))) {
                log(`one account has ${rows.length} running subscriptions: ${rows.map(row => `${row.id} (${row.status})`).join(', ')}. Cancel and refund all but one by hand`);
            }
        }
    }

    async function sendEnded(accountId) {
        const account = byId.get(accountId);
        if (!account?.pause_mail_due) return;
        const { count } = db.prepare("SELECT count(*) AS count FROM codes WHERE account_id = ? AND state = 'active'").get(accountId);
        if (count) await send(account.email, mails.ended({ lang: account.lang, count, url: accountUrl, config }));
        db.prepare('UPDATE accounts SET pause_mail_due = 0 WHERE id = ?').run(accountId);
    }

    // For work that must go on although one address refuses its mail. It stays due, and
    // maintenance tries again.
    async function trySendEnded(accountId) {
        try {
            await sendEnded(accountId);
        } catch (error) {
            log(`mail about the ended subscription not sent: ${error.message}`);
        }
    }

    // ---------------------------------------------------------------- App Store and Google Play

    const setSyncDue = db.prepare('UPDATE accounts SET store_sync_due = ? WHERE id = ?');
    const storeRows = db.prepare("SELECT * FROM subscriptions WHERE account_id = ? AND source = 'store'");
    const ownerOf = db.prepare('SELECT account_id FROM subscriptions WHERE id = ?');

    // Reads the account's store subscriptions from RevenueCat. An error leaves what we
    // know unchanged and marks the account, so maintenance tries again.
    async function syncStore(accountId, options) {
        const account = byId.get(accountId);
        if (!store || !account?.app_used) return;
        try {
            await readStore(account, options);
            setSyncDue.run(0, accountId);
        } catch (error) {
            setSyncDue.run(1, accountId);
            throw error;
        }
    }

    async function readStore(account, options) {
        const answer = await store.subscriptionsOf(account.app_user_id, options);
        const known = storeRows.all(account.id);
        // An unknown customer who is paying is a wrong project id or key, not an ended subscription.
        if (!answer && known.some(row => !FINISHED.includes(row.status) && row.ends_at > now())) {
            throw new Error('RevenueCat does not know a customer with a running subscription');
        }
        const isKnown = id => known.some(row => row.id === id);
        const subs = (answer || []).filter(sub => sub.entitled || isKnown(sub.id));
        // A purchase that was moved here takes the access from the account it was on.
        const owners = subs.map(sub => ownerOf.get(sub.id)?.account_id).filter(Boolean);
        const affected = [...new Set([account.id, ...owners])];
        changeAccess(affected, () => {
            for (const sub of subs) {
                db.prepare(`INSERT INTO subscriptions (id, account_id, status, ends_at, cancels, source, store, manage_url, synced_at)
                    VALUES (?, ?, ?, ?, ?, 'store', ?, ?, ?)
                    ON CONFLICT (id) DO UPDATE SET account_id = excluded.account_id, status = excluded.status, ends_at = excluded.ends_at,
                        cancels = excluded.cancels, store = excluded.store, manage_url = excluded.manage_url, synced_at = excluded.synced_at`)
                    .run(sub.id, account.id, sub.status, sub.endsAt, Number(sub.cancels), sub.store, sub.manageUrl, now());
            }
            // Moved to somebody else, or a sandbox purchase that no longer counts.
            const gone = known.filter(row => !subs.some(sub => sub.id === row.id));
            for (const row of gone) db.prepare("UPDATE subscriptions SET status = 'canceled', synced_at = ? WHERE id = ?").run(now(), row.id);
        });
        for (const id of affected) await trySendEnded(id);
    }

    // The event only says which accounts changed; a transfer names both sides.
    async function handleStoreEvent(event) {
        const names = [event.app_user_id, event.original_app_user_id, event.aliases, event.transferred_from, event.transferred_to].flat();
        const ids = [...new Set(names.filter(name => typeof name === 'string'))]
            .map(name => db.prepare('SELECT id FROM accounts WHERE app_user_id = ?').get(name)?.id).filter(Boolean);
        if (!ids.length && STARTED.includes(event.type) && event.environment === 'PRODUCTION') {
            log(`RevenueCat: ${event.type} for ${JSON.stringify(event.app_user_id)}, which has no account: only the customer can cancel it, in the store`);
        }
        for (const id of ids) setSyncDue.run(1, id);
        let failure = null;
        for (const id of ids) {
            try {
                await inTurn(() => syncStore(id));
            } catch (error) {
                failure = error;
            }
        }
        if (failure) throw failure;
    }

    // RevenueCat gives up on an event after about 80 minutes. This catches up: accounts
    // whose event failed, periods that ended without news, and every subscription daily.
    async function refreshStores() {
        for (const { id } of db.prepare('SELECT id FROM accounts WHERE pause_mail_due = 1').all()) await inTurn(() => trySendEnded(id));
        if (!store) return;
        const due = db.prepare(`SELECT id FROM accounts WHERE store_sync_due = 1 OR id IN (
                SELECT account_id FROM subscriptions WHERE source = 'store' AND ${UNFINISHED}
                AND (synced_at < ?1 - ${24 * HOUR} OR (ends_at < ?1 AND synced_at < ?1 - ${HOUR})))
            ORDER BY random() LIMIT 200`).all(now());
        let failures = 0;
        for (const { id } of due) {
            try {
                await inTurn(() => syncStore(id));
                failures = 0;
            } catch (error) {
                log(`store subscription not read: ${error.message}`);
                if (++failures === 3) return; // it is down: do not hold up the next round
            }
        }
    }

    // The customers who pressed the button and got the error page in the last day. Each counts once for each hour of the clock:
    // one who presses again and again during a short outage says no more than the first press did, and at most two of the three.
    // Only in memory: the numbers begin again when the service starts.
    const refusals = new Map(); // account and hour -> when
    // portal: the page was the portal, for somebody who has a subscription. That says nothing about whether others can buy.
    function noteRefusal(accountId, { portal = false } = {}) {
        if (!portal) shut.fail();
        for (const [key, at] of refusals) if (at <= now() - 24 * HOUR) refusals.delete(key);
        const key = `${accountId} ${Math.floor(now() / HOUR)}`;
        if (!refusals.has(key)) refusals.set(key, now());
    }

    // What a monitor outside the service needs to hear, or null. Anybody can read it: only what fails and how often.
    function problem() {
        const forbidden = stripe.forbidden();
        const refused = [...refusals.values()].filter(at => at > now() - 24 * HOUR).length;
        return [
            forbidden.length && `payments: Stripe refuses the key (403) for ${forbidden.join(', ')}`,
            stripe.rejected() && 'payments: Stripe does not accept the key (401)',
            shut.lasts() && 'payments: no payment page could be opened for an hour or more',
            refused >= MANY_REFUSALS && `payments: payment pages not opened in the last 24 hours: ${refused}`
        ].filter(Boolean).join('; ') || null;
    }

    // The same for sales in the app. By itself, so that it does not hide a withdrawal that waits.
    function problemInApp() {
        const left = [...kept.values()].filter(one => one.left).length;
        return [
            shutInApp.lasts() && 'payments: the app could not sell for an hour or more, because Stripe did not say if a payment was under way',
            left > 1 && `payments: the app cannot sell to ${left} customers, because Stripe does not close their payment pages`
        ].filter(Boolean).join('; ') || null;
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
        const first = receipt && object.billing_reason === 'subscription_create';
        const paid = first ? paidOn(object) : null;
        // The account holds the plan last asked for. With two tabs open, that can be another than the one paid.
        if (paid && account.start_requested_at) db.prepare('UPDATE accounts SET start_plan = ? WHERE id = ?').run(paid.plan, account.id);
        await send(account.email, build({ lang: account.lang, invoice: object, url: accountUrl, config, bought: first ? account : null, paid }));
        db.prepare('INSERT INTO stripe_events (id, received_at) VALUES (?, ?)').run(event.id, now());
    }

    return {
        settled: () => Promise.all(background), // when customers at Stripe are deleted or kept, and left pages closed
        askAgain, deleteBlocker, handleStoreEvent, hasAccess, isFree, liveIn, maxCodesOf, noteRefusal, paidPeriodLost, portalUrl, problem, problemInApp, refreshStores, setFree, subscriptionOf, unfinishedIn,
        // Many at once share one that has not begun: what it finds is newer than all of their questions.
        refresh: (accountId, { started = performance.now(), ...options } = {}) => {
            const key = `${accountId} ${Boolean(options.watching)}`;
            if (!asked.has(key)) {
                asked.set(key, inTurn(() => {
                    asked.delete(key);
                    return refresh(accountId, started, options);
                }));
            }
            return asked.get(key);
        },
        checkout: (accountId, plan) => inTurn(() => startCheckout(accountId, plan)),
        closeAccount: (account, remove) => inTurn(() => closeAccount(account, remove)),
        handleEvent: event => inTurn(() => process(event))
    };
}

// Writes one number in the log: the accounts that have more than one running subscription, as in changeAccess.
// It has a connection of its own that can only read, and an error is not told, because its text can hold data.
function countDoubles({ db, store, now, log }) {
    let count = 'could not be counted';
    try {
        count = db.prepare(`SELECT COUNT(*) AS accounts FROM (SELECT 1 FROM subscriptions
            WHERE ${RUNNING} AND ${currentAt('?', store)} GROUP BY account_id HAVING COUNT(*) > 1)`).get(...(store ? [] : [now()])).accounts;
    } catch {
        // Said below.
    }
    log(`accounts with more than one running subscription: ${count}`);
}

module.exports = { countDoubles, createBilling };
