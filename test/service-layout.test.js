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

// How far the text of each matching element runs past its content edge (px), and
// how far the page scrolls sideways. Text inside a box's padding is too wide as
// well, and the page's scroll width alone does not show that.
const measure = ([selector, longText]) => {
    const boxes = [...document.querySelectorAll(selector)].filter(el => el.textContent.includes(longText)).map(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const style = getComputedStyle(el);
        const edge = el.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth);
        return Math.max(0, ...[...range.getClientRects()].map(rect => rect.right - edge));
    });
    return { boxes, sideways: document.documentElement.scrollWidth - window.innerWidth };
};

async function assertWraps(page, selector, longText) {
    await page.evaluate(() => document.fonts.ready);
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 740 });
        const { boxes, sideways } = await page.evaluate(measure, [selector, longText]);
        assert.ok(boxes.length > 0, `the long text is shown in ${selector}`);
        for (const past of boxes) assert.ok(past <= 1, `${width}px: ${selector} is ${Math.round(past)}px too wide`);
        assert.ok(sideways <= 0, `${width}px: the page scrolls ${sideways}px sideways`);
    }
}

test('long addresses wrap on a phone', async t => {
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
        await assertWraps(login, '.sheet > p', LONG_EMAIL);
    });

    await t.test('the host in the warning before a flagged code', async () => {
        setState('flagged');
        await page.goto(`${s.origin}/k/${slug}`);
        await assertWraps(page, '.after-alarm > p', LONG_HOST);
    });

    await t.test('the destination of a blocked code', async () => {
        setState('blocked');
        await page.goto(`${s.origin}/konto/koder/${id}`);
        await assertWraps(page, '.fact > .url', LONG_URL);
    });

    await t.test('the destination of a code without a subscription', async () => {
        setState('active');
        await s.setSubscription('canceled');
        await page.goto(`${s.origin}/konto/koder/${id}`);
        await assertWraps(page, '.fact > .url', LONG_URL);
    });
});
