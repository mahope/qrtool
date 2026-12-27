'use strict';

const crypto = require('node:crypto');

// Pinned so a change of the account's default version cannot alter responses.
const API_VERSION = '2026-12-16.endive';
const TOLERANCE_SECONDS = 300;
const MAX_PAGES = 10;

// { a: { b: 1 }, c: [{ d: 2 }] } -> a[b]=1&c[0][d]=2
function encodeForm(value, prefix = '', out = new URLSearchParams()) {
    for (const [key, item] of Object.entries(value)) {
        if (item === undefined || item === null) continue;
        const name = prefix ? `${prefix}[${key}]` : key;
        if (typeof item === 'object') encodeForm(item, name, out);
        else out.append(name, String(item));
    }
    return out;
}

function createStripe({ secretKey, fetch = globalThis.fetch }) {
    // The calls Stripe answered 403, a key without the permission, and that have not worked since.
    const forbidden = new Set();
    let rejected = false; // 401, the key itself, and no call has worked since
    // name is what a monitor is told. The calls without one are only for the clean-up after a deletion.
    async function call(method, path, params, { idempotencyKey, signal, name } = {}) {
        const headers = { Authorization: `Bearer ${secretKey}`, 'Stripe-Version': API_VERSION };
        if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
        const timeout = AbortSignal.timeout(15000);
        const response = await fetch(`https://api.stripe.com/v1/${path}`, {
            method, headers, body: params && encodeForm(params), signal: signal ? AbortSignal.any([signal, timeout]) : timeout
        });
        if (name && response.status === 403) forbidden.add(name);
        else if (response.ok) forbidden.delete(name);
        if (response.status === 401) rejected = true;
        else if (response.ok) rejected = false;
        const body = await response.json();
        if (!response.ok) {
            // Stripe's message can repeat what was sent; type and code cannot.
            const text = `Stripe ${method} ${path.split(/[/?]/)[0]}: ${response.status} ${body.error?.type} ${body.error?.code || ''}`;
            throw Object.assign(new Error(text), { status: response.status });
        }
        return body;
    }
    // The whole list or an error, never a part of it: what is missing would be read as not being there.
    async function listAll(path, query, options) {
        const found = [];
        let after;
        for (let page = 0; page < MAX_PAGES; page++) {
            const { data, has_more: more } = await call('GET', `${path}?${new URLSearchParams({ ...query, limit: 100, ...(after && { starting_after: after }) })}`, null, options);
            if (!Array.isArray(data) || (more && !data.length)) throw new Error(`Stripe GET ${path}: unexpected answer`);
            found.push(...data);
            if (!more) return found;
            after = data.at(-1).id;
        }
        throw new Error(`Stripe GET ${path}: too many pages`);
    }
    return {
        createCustomer: (params, idempotencyKey) => call('POST', 'customers', params, { idempotencyKey, name: 'making a customer' }),
        deleteCustomer: id => call('DELETE', `customers/${encodeURIComponent(id)}`),
        // One is enough to know that there are any.
        invoicesOf: customer => call('GET', `invoices?${new URLSearchParams({ customer, limit: 1 })}`),
        paymentsOf: customer => call('GET', `payment_intents?${new URLSearchParams({ customer, limit: 1 })}`),
        createCheckout: params => call('POST', 'checkout/sessions', params, { name: 'making a page' }),
        openCheckouts: (customer, options) => listAll('checkout/sessions', { customer, status: 'open' }, { ...options, name: 'listing open pages' }),
        finishedCheckouts: (customer, since, options) => listAll('checkout/sessions', { customer, status: 'complete', 'created[gte]': since }, { ...options, name: 'listing finished pages' }),
        expireCheckout: (id, options) => call('POST', `checkout/sessions/${encodeURIComponent(id)}/expire`, null, { ...options, name: 'closing pages' }),
        createPortal: params => call('POST', 'billing_portal/sessions', params, { name: 'opening the portal' }),
        subscriptionsOf: (customer, options) => listAll('subscriptions', { customer, status: 'all' }, { ...options, name: 'listing subscriptions' }),
        getSubscription: id => call('GET', `subscriptions/${encodeURIComponent(id)}`, null, { name: 'reading a subscription' }),
        forbidden: () => [...forbidden].sort(),
        rejected: () => rejected
    };
}

// Returns the parsed event, or null when the signature is not valid.
function verifyWebhook(rawBody, header, secret, nowMs = Date.now()) {
    const parts = String(header || '').split(',').map(part => part.split('='));
    const timestamp = parts.find(([key]) => key === 't')?.[1];
    if (!/^\d+$/.test(timestamp || '')) return null;
    if (Math.abs(nowMs / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return null;
    const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest();
    const valid = parts.some(([key, value]) => {
        if (key !== 'v1' || !/^[0-9a-f]{64}$/.test(value || '')) return false;
        return crypto.timingSafeEqual(Buffer.from(value, 'hex'), expected);
    });
    return valid ? JSON.parse(rawBody.toString('utf8')) : null;
}

module.exports = { createStripe, encodeForm, verifyWebhook };
