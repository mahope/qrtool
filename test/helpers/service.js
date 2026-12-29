'use strict';

// Runs the dynamic-code service on a random port with an in-memory database (unless
// DATABASE_PATH says otherwise), a clock the test controls, and stand-ins for Stripe,
// Web Risk, the short links' servers and the mail server.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { createApp } = require('../../service/app');
const { createApple } = require('../../service/apple');
const { createBilling } = require('../../service/billing');
const { loadConfig } = require('../../service/config');
const { openDatabase } = require('../../service/db');
const { createGoogle } = require('../../service/google');
const { createIdentities } = require('../../service/identities');
const { createLinks } = require('../../service/links');
const { createRevenueCat } = require('../../service/revenuecat');
const { withoutReviewMail } = require('../../service/review');
const { createSafety, createWebRisk } = require('../../service/safety');
const { createStripe } = require('../../service/stripe');

const ENV = {
    BASE_URL: 'http://localhost', DATABASE_PATH: ':memory:', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test',
    STRIPE_PRICE_MONTH: 'price_month', STRIPE_PRICE_YEAR: 'price_year', MAIL_FROM: 'QR Tool <no-reply@example.com>',
    MAIL_DIR: '/nonexistent', ABUSE_EMAIL: 'abuse@example.com', WEB_RISK_API_KEY: 'key', MAX_CODES: '3'
};

const STORE_ENV = {
    REVENUECAT_WEBHOOK_SECRET: 'Bearer rc-webhook-secret-of-some-length', REVENUECAT_API_KEY: 'sk_rc', REVENUECAT_ENTITLEMENT: 'dynamic', REVENUECAT_PROJECT_ID: 'proj1'
};

// The fields of RevenueCat's Subscription (REST API v2) that the service reads.
const storeSubscription = (time, changes = {}) => ({
    object: 'subscription', id: 'sub1ab2c3d4e5', gives_access: true, status: 'active', auto_renewal_status: 'will_renew',
    current_period_ends_at: time + 30 * 86400000, ends_at: time + 30 * 86400000, environment: 'production', store: 'app_store',
    entitlements: { object: 'list', items: [{ object: 'entitlement', id: 'entl1', lookup_key: 'dynamic' }] },
    management_url: 'https://apps.apple.com/account/subscriptions', ...changes
});

async function startService(t, env = {}, { linkDeadlineMs = 30000, checkMs, answerMs, maxKeys, fetchGoogle, fetchApple } = {}) {
    const server = http.createServer((req, res) => app.handle(req, res));
    // Never close an idle connection: on a busy machine the process can stand still for longer than Node's 5 seconds, and
    // the server then closes the connection that fetch is sending the next request on (ECONNRESET, "fetch failed").
    server.keepAliveTimeout = 0;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
    // Not localhost: that is tried as ::1 first, where another process can have the same port.
    const origin = `http://127.0.0.1:${server.address().port}`;
    const config = loadConfig({ ...ENV, BASE_URL: origin, ...env });

    const s = {
        origin, config, db: openDatabase(config.databasePath), mails: [], logs: [], time: Date.UTC(2027, 0, 15, 12),
        threats: new Map(), webRiskDown: false, stripeDown: false, mailDown: false, refusedAddress: null, mailHang: null, waits: [], subscriptions: new Map(), checkouts: [], stripeCalls: [],
        invoices: [], payments: [], deletedCustomers: [], stripeRefuses: null, // a path that Stripe answers 403, as for a key without the right
        stripeFails: null, // (method, path) => a status to answer, or an error to throw, for that call
        stripePageSize: 100,
        customers: new Map(), revenueCatCalls: [], // app user id -> subscriptions at RevenueCat
        revenueCatDown: false, // or a function that gets the call's number, counted from 1, and says if that call fails
        beforeStripe: null, // async path => {}: lets a test hold back one of Stripe's answers
        beforeWebRisk: null, // async target => {}: the same for Web Risk
        expireTime: undefined, webRiskCalls: [], webRiskAnswer: undefined, // a body in place of the ordinary one
        addresses: new Map(), // host -> list of addresses, or a function that gives one for each lookup
        redirects: new Map(), // short link -> where it leads, or a function that gives it
        visits: [] // what was fetched, and from which address
    };
    const now = () => {
        s.onClock?.();
        return s.time;
    };
    // As at Stripe: a page is open until it is paid, closed or too old, and only an open one can be paid or closed.
    const statusOf = page => {
        if (page.status === 'open' && page.expires_at <= s.time / 1000) page.status = 'expired';
        return page.status;
    };
    // Newest first, and one page of the list at a time.
    function listOf(all, searchParams) {
        const newest = all.filter(item => item.customer === searchParams.get('customer')).reverse();
        const start = newest.findIndex(item => item.id === searchParams.get('starting_after')) + 1;
        const size = Math.min(s.stripePageSize, Number(searchParams.get('limit')) || 10);
        return { data: newest.slice(start, start + size), has_more: newest.length > start + size };
    }
    function stripeAnswer(method, path, params) {
        const { pathname, searchParams } = new URL(path, 'https://api.stripe.com/');
        if (pathname === '/customers') return { id: 'cus_1' };
        if (pathname === '/invoices') return { data: s.invoices, has_more: false };
        if (pathname === '/payment_intents') return { data: s.payments, has_more: false };
        if (method === 'DELETE' && pathname.startsWith('/customers/')) {
            s.deletedCustomers.push(pathname.split('/').at(-1));
            return { deleted: true };
        }
        if (pathname === '/billing_portal/sessions') return { url: 'https://billing.stripe.com/p/test' };
        if (pathname === '/checkout/sessions' && method === 'POST') {
            s.checkouts.push({
                id: `cs_${s.checkouts.length + 1}`, status: 'open', customer: params.customer, success_url: params.success_url, created: Math.floor(s.time / 1000), subscription: null,
                expires_at: Number(params.expires_at), price: params['line_items[0][price]']
            });
            return { url: 'https://checkout.stripe.com/c/test' };
        }
        if (pathname === '/checkout/sessions') {
            const since = Number(searchParams.get('created[gte]'));
            return listOf(s.checkouts.filter(page => statusOf(page) === searchParams.get('status') && !(page.created < since)), searchParams);
        }
        const [, expiring] = /^\/checkout\/sessions\/(\w+)\/expire$/.exec(pathname) || [];
        if (expiring) {
            const page = s.checkouts.find(({ id }) => id === expiring);
            if (!page || statusOf(page) !== 'open' || page.processing) return null;
            // Closing a page also ends an incomplete subscription on it.
            if (page.attempt) page.attempt.status = 'incomplete_expired';
            return Object.assign(page, { status: 'expired' });
        }
        if (pathname === '/subscriptions') {
            return listOf([...s.subscriptions.values()], searchParams);
        }
        return s.subscriptions.get(pathname.replace('/subscriptions/', ''));
    }
    const fetchStripe = async (url, { method, headers, body, signal }) => {
        const path = url.replace('https://api.stripe.com/v1/', '');
        const params = Object.fromEntries(body || []);
        s.stripeCalls.push({ method, path, headers, params });
        // Like fetch, this gives up when the caller does.
        signal.throwIfAborted();
        if (s.beforeStripe) {
            const givenUp = new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
            givenUp.catch(() => {});
            await Promise.race([s.beforeStripe(path, method), givenUp]);
        }
        const failure = s.stripeFails?.(method, path);
        if (failure instanceof Error) throw failure;
        if (failure) return Response.json({ error: { type: 'api_error' } }, { status: failure });
        if (s.stripeDown) return Response.json({}, { status: 503 });
        if (s.stripeRefuses && path.startsWith(s.stripeRefuses)) return Response.json({ error: { type: 'invalid_request_error' } }, { status: 403 });
        const answer = stripeAnswer(method, path, params);
        return Response.json(answer || { error: { type: 'invalid_request_error' } }, { status: answer ? 200 : 404 });
    };
    const fetchWebRisk = async url => {
        const target = new URL(url).searchParams.get('uri');
        s.webRiskCalls.push(target);
        if (s.beforeWebRisk) await s.beforeWebRisk(target);
        await s.duringLookup?.();
        if (s.webRiskDown) return new Response('', { status: 503 });
        if (s.webRiskAnswer !== undefined) return new Response(s.webRiskAnswer);
        const threat = s.threats.get(target);
        return Response.json(threat ? { threat: { threatTypes: [threat], expireTime: s.expireTime } } : {});
    };
    const fetchRevenueCat = async (url, { method = 'GET', headers }) => {
        if (s.revenueCatAnswer) return s.revenueCatAnswer(method);
        s.revenueCatCalls.push({ method, url, headers });
        const down = typeof s.revenueCatDown === 'function' ? s.revenueCatDown(s.revenueCatCalls.length) : s.revenueCatDown;
        if (down) return Response.json({}, { status: 503 });
        const { pathname, searchParams } = new URL(url);
        if (method === 'DELETE') {
            if (headers.Authorization !== 'Bearer sk_delete') return Response.json({ type: 'authorization_error' }, { status: 403 });
            const known = s.customers.delete(pathname.replace('/v2/projects/proj1/customers/', ''));
            return Response.json(known ? { object: 'customer', deleted_at: s.time } : { type: 'resource_missing' }, { status: known ? 200 : 404 });
        }
        const [, project, customer] = /^\/v2\/projects\/([^/]+)\/customers\/([^/]+)\/subscriptions$/.exec(pathname) || [];
        const all = project === 'proj1' && s.customers.get(decodeURIComponent(customer));
        if (!all) return Response.json({ type: 'resource_missing' }, { status: 404 });
        const wanted = all.filter(sub => !searchParams.get('environment') || sub.environment === searchParams.get('environment'));
        const start = wanted.findIndex(sub => sub.id === searchParams.get('starting_after')) + 1;
        const items = wanted.slice(start, start + (s.pageSize || 100));
        const more = start + items.length < wanted.length;
        return Response.json({ object: 'list', items, next_page: more ? `${pathname}?starting_after=${items.at(-1).id}` : null });
    };
    const send = withoutReviewMail(async (to, mail) => {
        await s.mailHang; // a promise here keeps every mail on its way until it settles
        if (s.mailDown) throw new Error('mail server down');
        if (to === s.refusedAddress) throw Object.assign(new Error('SMTP RCPT: 550'), { refused: true });
        s.mails.push({ to, ...mail });
    }, config.review, async ms => { s.waits.push(ms); });
    const log = line => s.logs.push(line);
    const { db } = s;
    const store = config.revenuecat && createRevenueCat({ ...config.revenuecat, now, fetch: fetchRevenueCat });
    const billing = createBilling({ db, config, send, log, now, store, checkMs, answerMs, stripe: createStripe({ secretKey: 'sk_test_x', fetch: fetchStripe }) });
    const webRisk = createWebRisk({ key: config.webRiskKey, fetch: fetchWebRisk });
    const safety = createSafety({ db, log, now, webRisk });
    const answerOf = value => (typeof value === 'function' ? value() : value);
    const links = config.linkCheck && createLinks({
        db, config, safety, webRisk, log, now, deadlineMs: linkDeadlineMs, maxAtOnce: 3, maxKeys,
        resolve: async host => answerOf(s.addresses.get(host)) || ['93.184.215.14'],
        head: async (url, address) => {
            s.visits.push({ url: url.href, address });
            return answerOf(s.redirects.get(url.href)) || null;
        }
    });
    const googleClient = config.google || config.loginTest?.google;
    const identities = createIdentities({ db, google: googleClient && createGoogle({ ...googleClient, now, fetch: fetchGoogle }), apple: config.apple && createApple({ ...config.apple, now, fetch: fetchApple }), log, now });
    const app = createApp({ db, config, billing, safety, links, identities, store, send, log, now, maxKeys });
    Object.assign(s, { app, billing, links, safety, store, send, now });

    s.request = async (path, { method = 'GET', data, cookie, headers = {}, body } = {}) => {
        const response = await fetch(origin + path, {
            method: data ? 'POST' : method, redirect: 'manual',
            headers: { ...(data && { Origin: origin }), ...(cookie && { Cookie: cookie }), 'User-Agent': 'Mozilla/5.0 (iPhone)', 'Accept-Language': 'da-DK', ...headers },
            body: data ? new URLSearchParams(data) : body
        });
        return { status: response.status, headers: response.headers, location: response.headers.get('location'), text: await response.text() };
    };

    s.login = async (email, lang = 'da') => {
        await s.request('/login', { data: { email, lang } });
        const link = /\/login\/[\w-]+/.exec(s.mails.at(-1).text)[0];
        const answer = await s.request(link, { data: {} });
        return answer.headers.get('set-cookie').split(';')[0];
    };

    // Delivers a signed event the way Stripe does.
    s.event = (type, object, { id = `evt_${crypto.randomUUID()}`, livemode = false, secret = 'whsec_test', at = s.time } = {}) => {
        const body = JSON.stringify({ id, type, livemode, data: { object } });
        const timestamp = Math.floor(at / 1000);
        const signature = crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
        return s.request('/stripe/webhook', { method: 'POST', body, headers: { 'Stripe-Signature': `t=${timestamp},v1=${signature}` } });
    };

    // Sets what Stripe answers for the subscription, then announces the change.
    s.setSubscription = (status, extra = {}) => {
        const sub = {
            id: 'sub_1', customer: 'cus_1', status, cancel_at: null, cancel_at_period_end: false,
            items: { data: [{ price: { id: 'price_year' }, current_period_end: s.time / 1000 + 365 * 86400 }] }, ...extra
        };
        s.subscriptions.set(sub.id, sub);
        return s.event('customer.subscription.updated', { id: sub.id });
    };

    // The customer pays on an open payment page: false when Stripe would refuse it. In our API version the
    // subscription is made after that, so there is a moment with a finished page and no subscription.
    s.complete = page => {
        if (!page || statusOf(page) !== 'open') return false;
        page.status = 'complete';
        return true;
    };
    s.makeSubscription = (page, status = 'active') => {
        const sub = page.attempt || {
            id: `sub_of_${page.id}`, customer: page.customer, cancel_at: null, cancel_at_period_end: false,
            items: { data: [{ price: { id: page.price }, current_period_end: s.time / 1000 + 365 * 86400 }] }
        };
        sub.status = status;
        page.subscription = sub.id;
        s.subscriptions.set(sub.id, sub);
        return sub;
    };
    // Both at once. Null when the page cannot be paid. The event is not sent.
    s.pay = page => (s.complete(page) ? s.makeSubscription(page) : null);
    // A refused card leaves nothing at Stripe since API version 2025-03-31. Before that it left this on the open page.
    s.leaveIncomplete = page => {
        page.attempt = s.makeSubscription(page, 'incomplete');
        return page.attempt;
    };

    s.subscriber = async (email = 'owner@example.com') => {
        const cookie = await s.login(email);
        await s.request('/konto/abonnement', { cookie, data: { plan: 'year', start: '1' } });
        await s.setSubscription('active');
        return cookie;
    };

    s.createCode = async (cookie, target = 'https://example.com/menu', name = 'Menu') => {
        const answer = await s.request('/konto/koder', { cookie, data: { name, target } });
        if (answer.status !== 303) return { answer };
        const id = Number(answer.location.split('/').at(-1));
        return { answer, id, slug: s.db.prepare('SELECT slug FROM codes WHERE id = ?').get(id).slug };
    };

    // What `admin.js show` prints for the address the code has now, and flag and release ask for.
    s.markOf = slug => crypto.createHash('sha256').update(s.db.prepare('SELECT target FROM codes WHERE slug = ?').get(slug).target).digest('hex').slice(0, 16);

    // The app: a JSON request with a token.
    s.api = async (method, path, { token, body, headers = {} } = {}) => {
        const answer = await s.request(`/api/v1${path}`, {
            method, body: body && JSON.stringify(body), headers: { ...(token && { Authorization: `Bearer ${token}` }), ...headers }
        });
        return { ...answer, json: answer.text ? JSON.parse(answer.text) : null };
    };

    s.codeIn = mail => /^\d{6}$/m.exec(mail.text)[0];

    s.appLogin = async (email = 'owner@example.com', lang = 'da') => {
        const { json } = await s.api('POST', '/login', { body: { email, lang } });
        return (await s.api('POST', '/login/verify', { body: { loginId: json.loginId, code: s.codeIn(s.mails.at(-1)) } })).json.token;
    };

    s.appUserId = async token => (await s.api('GET', '/account', { token })).json.appUserId;

    s.storeEvent = (event, { secret = STORE_ENV.REVENUECAT_WEBHOOK_SECRET } = {}) => s.request('/revenuecat/webhook', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(secret && { Authorization: secret }) },
        body: JSON.stringify({ api_version: '1.0', event: { id: crypto.randomUUID(), type: 'RENEWAL', environment: 'PRODUCTION', ...event } })
    });

    // Sets what RevenueCat answers for the customer, then announces the change.
    s.setStore = (appUserId, changes = {}) => {
        s.customers.set(appUserId, [storeSubscription(s.time, changes)]);
        return s.storeEvent({ app_user_id: appUserId });
    };

    s.scans = id => s.db.prepare('SELECT coalesce(sum(count), 0) AS n FROM scans WHERE code_id = ?').get(id).n;
    return s;
}

// Waits for something the service does on its own. Without an end, a change that stops it from
// happening would keep the whole run going until its time limit, without a word about why.
async function until(ready, never) {
    const deadline = Date.now() + 10000;
    while (!ready()) {
        assert.ok(Date.now() < deadline, never);
        await new Promise(resolve => { setTimeout(resolve, 5); });
    }
}

module.exports = { ENV, STORE_ENV, startService, storeSubscription, until };
