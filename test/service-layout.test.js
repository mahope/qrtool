'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { launchForTest } = require('./helpers/browser');
const { startService } = require('./helpers/service');

const WIDTHS = [320, 390];
const LABEL = 'a'.repeat(60);
const LONG_HOST = `${LABEL}.${LABEL}.example.com`;
const LONG_URL = `https://${LONG_HOST}/${'b'.repeat(120)}`;
const LONG_EMAIL = `${LABEL}@${LONG_HOST}`;

// How far text runs past the content edge of its paragraph (px), and how far the
// page scrolls sideways. Text inside the box's padding is too wide as well, and
// the page's scroll width alone does not show that.
const measure = () => {
    const paragraphs = [...document.querySelectorAll('.sheet > p')].map(p => {
        const range = document.createRange();
        range.selectNodeContents(p);
        const edge = p.getBoundingClientRect().right - parseFloat(getComputedStyle(p).paddingRight) - parseFloat(getComputedStyle(p).borderRightWidth);
        return { text: p.textContent, past: Math.max(0, ...[...range.getClientRects()].map(rect => rect.right - edge)) };
    });
    return { paragraphs, sideways: document.documentElement.scrollWidth - window.innerWidth };
};

async function assertWraps(page, longText) {
    await page.evaluate(() => document.fonts.ready);
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 740 });
        const { paragraphs, sideways } = await page.evaluate(measure);
        assert.ok(paragraphs.some(({ text }) => text.includes(longText)), 'the long text is in a paragraph of the box');
        for (const { text, past } of paragraphs) assert.ok(past <= 1, `${width}px: ${Math.round(past)}px too wide: ${text.slice(0, 60)}`);
        assert.ok(sideways <= 0, `${width}px: the page scrolls ${sideways}px sideways`);
    }
}

test('long addresses wrap inside the box on a phone', async t => {
    const browser = await launchForTest(t);
    if (!browser) return;
    t.after(() => browser.close());
    const s = await startService(t);
    const cookie = await s.subscriber();
    const { id, slug } = await s.createCode(cookie, LONG_URL);
    const setState = state => s.db.prepare("UPDATE codes SET state = ?, state_by = 'admin' WHERE id = ?").run(state, id);

    const context = await browser.newContext({ locale: 'da-DK' });
    const [name, value] = cookie.split('=');
    await context.addCookies([{ name, value, url: s.origin }]);
    const page = await context.newPage();

    await t.test('the email address after a login request', async () => {
        const visitor = await browser.newContext({ locale: 'da-DK' });
        const login = await visitor.newPage();
        await login.goto(s.origin);
        await login.fill('#email', LONG_EMAIL);
        await login.click('main .btn');
        await login.waitForURL('**/login');
        await assertWraps(login, LONG_EMAIL);
    });

    await t.test('the host in the warning before a flagged code', async () => {
        setState('flagged');
        await page.goto(`${s.origin}/k/${slug}`);
        await assertWraps(page, LONG_HOST);
    });

    await t.test('the destination of a blocked code', async () => {
        setState('blocked');
        await page.goto(`${s.origin}/konto/koder/${id}`);
        await assertWraps(page, LONG_URL);
    });

    await t.test('the destination of a code without a subscription', async () => {
        setState('active');
        await s.setSubscription('canceled');
        await page.goto(`${s.origin}/konto/koder/${id}`);
        await assertWraps(page, LONG_URL);
    });
});
