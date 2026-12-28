'use strict';

// Loaded with -r by check.js: answers for Stripe in the service, and lets nothing else out. Never loaded in the container that runs.
// A purchase is only let through as Stripe would do it: a customer first, then a page for that customer with one of our prices. It remembers
// nothing, because every edition is a process of its own: the names of a customer and a subscription are made from the email.
const { nameOf } = require('./check-customer');
const params = body => Object.fromEntries(body || []);
const day = 86400;
const no = () => Response.json({ error: { type: 'invalid_request_error' } }, { status: 400 });

const ANSWERS = {
    'POST /v1/customers': sent => sent.email && { id: `cus_${nameOf(sent.email)}` },
    'POST /v1/checkout/sessions': sent => /^cus_\w+$/.test(sent.customer) && sent.mode === 'subscription' && sent['line_items[0][price]'] === process.env.STRIPE_PRICE_YEAR
        && sent.success_url?.startsWith(process.env.BASE_URL) && { id: 'cs_check', url: 'https://checkout.stripe.com/c/check' },
    'GET /v1/checkout/sessions': () => ({ data: [], has_more: false }),
    'GET /v1/subscriptions': () => ({ data: [], has_more: false }),
    'GET /v1/subscriptions/': (sent, name) => {
        const now = Math.floor(Date.now() / 1000);
        return { id: `sub_${name}`, customer: `cus_${name}`, status: 'active', cancel_at: null, cancel_at_period_end: false, start_date: now,
            items: { data: [{ price: { id: process.env.STRIPE_PRICE_YEAR }, current_period_end: now + 365 * day }] } };
    }
};

globalThis.fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
    const { host, pathname } = new URL(url);
    if (host !== 'api.stripe.com') throw new Error(`the check does not reach ${host}`);
    if (headers.Authorization !== `Bearer ${process.env.STRIPE_SECRET_KEY}`) return no();
    const [, path, name] = /^(.*?)(?:sub_(\w+))?$/.exec(pathname);
    const answer = ANSWERS[`${method} ${path}`]?.(params(body), name);
    return answer ? Response.json(answer) : no();
};
