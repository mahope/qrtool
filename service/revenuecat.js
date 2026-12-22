'use strict';

const crypto = require('node:crypto');

const ORIGIN = 'https://api.revenuecat.com';
const STORES = ['app_store', 'mac_app_store', 'play_store'];
const MAX_PAGES = 10;

// Our word for the state, in the terms Stripe uses. gives_access decides, as
// RevenueCat advises: it stays true in a grace period and goes false on a refund.
function statusOf(sub, renews) {
    if (sub.gives_access) return { in_grace_period: 'past_due', trialing: 'trialing' }[sub.status] || 'active';
    if (sub.status === 'incomplete' || sub.status === 'paused') return sub.status;
    // A refund does not switch renewal off, so a refunded subscription can charge again.
    return renews ? 'unpaid' : 'canceled';
}

function read(sub, entitlement) {
    const renews = sub.auto_renewal_status !== 'will_not_renew';
    return {
        id: `rc:${sub.id}`,
        status: statusOf(sub, renews),
        endsAt: sub.ends_at ?? sub.current_period_ends_at ?? null,
        cancels: !renews && sub.status !== 'incomplete',
        store: sub.store === 'mac_app_store' ? 'app_store' : sub.store,
        manageUrl: sub.management_url?.startsWith('https://') ? sub.management_url : null,
        entitled: (sub.entitlements?.items || []).some(item => item.lookup_key === entitlement)
    };
}

// RevenueCat's REST API v2. It is asked with the account's random app user id, never an email.
function createRevenueCat({ apiKey, projectId, entitlement, sandbox, fetch = globalThis.fetch }) {
    async function get(path) {
        const response = await fetch(`${ORIGIN}${path}`, {
            headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000)
        });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`RevenueCat: ${response.status}`);
        const body = await response.json();
        if (!Array.isArray(body?.items)) throw new Error('RevenueCat: unexpected answer');
        return body;
    }

    // All the customer's store subscriptions, or null when RevenueCat does not know the customer.
    async function subscriptionsOf(appUserId) {
        const query = new URLSearchParams({ limit: 100, ...(!sandbox && { environment: 'production' }) });
        const base = `/v2/projects/${encodeURIComponent(projectId)}/customers/${encodeURIComponent(appUserId)}/subscriptions`;
        const found = [];
        let path = `${base}?${query}`;
        for (let page = 0; path; page++) {
            if (page === MAX_PAGES) throw new Error('RevenueCat: too many pages');
            const body = await get(path);
            if (!body) return null;
            found.push(...body.items);
            path = body.next_page || null;
            // The key must only ever be sent to RevenueCat.
            if (path && !path.startsWith('/v2/')) throw new Error('RevenueCat: unexpected next page');
        }
        return found
            .filter(sub => (sandbox || sub.environment === 'production') && (STORES.includes(sub.store) || (sandbox && sub.store === 'test_store')))
            .map(sub => read(sub, entitlement));
    }

    return { subscriptionsOf };
}

const digest = text => crypto.createHash('sha256').update(String(text || '')).digest();

// Hashing first gives both sides the same length, so the time says nothing about the secret.
const sameSecret = (given, secret) => crypto.timingSafeEqual(digest(given), digest(secret));

module.exports = { createRevenueCat, sameSecret };
