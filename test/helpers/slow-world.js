'use strict';

// Loaded with -r into the real service: answers for Stripe after SLOW_MS a call, and for RevenueCat at once or, with
// SLOW_STORE, as slowly. Lets nothing reach the outside.
// Like fetch, it gives up when the caller does. Every call that was answered is written in the log.
globalThis.fetch = async (url, { method = 'GET', signal } = {}) => {
    const { host, pathname } = new URL(url);
    if (host === 'api.revenuecat.com' && !process.env.SLOW_STORE) return Response.json({ items: [], next_page: null });
    if (!['api.stripe.com', 'api.revenuecat.com'].includes(host)) throw new Error('no call to ' + host + ' in this test');
    signal?.throwIfAborted();
    console.error(host.split('.')[1] + ' asked ' + method + ' ' + pathname);
    await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, Number(process.env.SLOW_MS));
        signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    console.error(host.split('.')[1] + ' answered ' + method + ' ' + pathname);
    const answers = { 'POST /v1/customers': { id: 'cus_1' }, 'POST /v1/checkout/sessions': { url: 'https://checkout.stripe.com/c/test' } };
    const now = Math.floor(Date.now() / 1000);
    return Response.json(answers[method + ' ' + pathname] || (pathname.startsWith('/v1/subscriptions/')
        ? { id: 'sub_1', customer: 'cus_1', status: 'active', cancel_at_period_end: false, start_date: now, items: { data: [{ price: { id: 'price_year' }, current_period_end: now + 86400 }] } }
        : { data: [], has_more: false }));
};
