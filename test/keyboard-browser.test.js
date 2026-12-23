'use strict';

// Keyboard and focus behaviour in a real browser (WCAG 2.2 A/AA), which axe
// cannot see: where Tab goes, whether focus is visible, and where it lands when
// something opens, closes or updates. KEYBOARD_DIST points the tests at another
// build. Without a browser they are skipped locally; under CI they fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { qrSvg } = require('../service/views');

const ROOT = path.join(__dirname, '..');
const DIST = process.env.KEYBOARD_DIST || path.join(ROOT, 'dist');
const quality = file => import(pathToFileURL(path.join(ROOT, 'scripts', 'quality', file)));
const HOMES = ['/', '/en/'];

let browser;
let server;
let noBrowser;

test.before(async () => {
    try {
        browser = await (await quality('browser.mjs')).launchBrowser();
    } catch (err) {
        if (process.env.CI) throw err;
        noBrowser = `no usable browser: ${err.message.split('\n')[0]}`;
        return;
    }
    server = await (await quality('server.mjs')).startServer(DIST);
});

test.after(async () => {
    await browser?.close();
    await server?.close();
});

function check(name, url, run, { width = 1280, reducedMotion = 'reduce' } = {}) {
    test(`${url}: ${name}`, async t => {
        if (noBrowser) return t.skip(noBrowser);
        const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion, serviceWorkers: 'block' });
        t.after(() => context.close());
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        await page.goto(server.origin + url, { waitUntil: 'load' });
        await run(page);
    });
}

const focusIs = (page, selector) => page.evaluate(s => document.activeElement.matches(s), selector);
const generate = async page => {
    await page.fill('#qrText', 'https://example.com');
    await page.click('#generateBtn');
    await page.waitForSelector('#qrPreview canvas');
};

// Tabs through the whole page and returns the stops a sighted keyboard user cannot see.
async function hiddenStops(page) {
    await page.evaluate(() => {
        document.querySelectorAll('details').forEach(el => { el.open = true; });
        document.body.tabIndex = -1;
        document.body.focus();
    });
    const problems = [];
    for (let i = 0; i < 250; i++) {
        await page.keyboard.press('Tab');
        const stop = await page.evaluate(() => {
            const el = document.activeElement;
            if (el === document.body || el.dataset.seen) return null;
            el.dataset.seen = '1';
            const name = el.id || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 30);
            // A clipped file input shows its focus on the label or drop zone the user sees.
            const shown = el.classList.contains('visually-hidden') && el.type === 'file'
                ? el.closest('.logo-dropzone') || document.querySelector(`label[for="${el.id}"]`) : el;
            const box = shown.getBoundingClientRect();
            const style = getComputedStyle(shown);
            const visible = box.width > 1 && box.height > 1 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
            const outlined = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1;
            return { name, ok: visible && outlined };
        });
        if (!stop) break;
        if (!stop.ok) problems.push(stop.name);
    }
    return problems;
}

for (const url of [...HOMES, '/wifi-qr-kode', '/scan-qr-kode', '/priser', '/guides/']) {
    for (const width of [390, 1280]) {
        check(`every Tab stop is visible and has a focus ring at ${width} px`, url, async page => {
            assert.deepEqual(await hiddenStops(page), []);
        }, { width });
    }
}

async function staysInside(page, container) {
    for (const key of ['Tab', 'Shift+Tab']) {
        for (let i = 0; i < 20; i++) {
            await page.keyboard.press(key);
            if (!await focusIs(page, `${container} *`)) return false;
        }
    }
    return true;
}

for (const url of HOMES) {
    check('the open menu keeps focus, and Escape returns it', url, async page => {
        await page.focus('#menuToggle');
        await page.keyboard.press('Enter');
        assert.ok(await staysInside(page, '#mobileNav'), 'Tab stays in the menu');
        await page.keyboard.press('Escape');
        assert.ok(await focusIs(page, '#menuToggle'), 'focus is back on the menu button');
    }, { width: 390 });

    check('choosing a type in the menu puts focus in its first field', url, async page => {
        await page.click('#menuToggle');
        await page.focus('[data-nav-tab="geo"]');
        await page.keyboard.press('Enter');
        assert.ok(await focusIs(page, '#geoLat'));
    }, { width: 390 });

    check('the full-size view opens and closes from the keyboard', url, async page => {
        await generate(page);
        await page.focus('#qrPreview');
        await page.keyboard.press('Enter');
        assert.ok(await page.isVisible('#qrLightbox'), 'Enter on the code opens it');
        assert.ok(await staysInside(page, '#qrLightbox'), 'Tab stays in the dialog');
        await page.keyboard.press('Escape');
        assert.ok(await focusIs(page, '#qrPreview'), 'focus is back on the code');
    });

    check('the shortcuts dialog takes focus and gives it back', url, async page => {
        await page.focus('#generateBtn');
        await page.keyboard.press('?');
        assert.ok(await focusIs(page, '#shortcutsOverlay *'), 'focus moves into the dialog');
        assert.ok(await staysInside(page, '#shortcutsOverlay'), 'Tab stays in the dialog');
        await page.keyboard.press('Escape');
        assert.ok(await focusIs(page, '#generateBtn'), 'focus is back where it was');
    });

    // 2.1.4: speech input and stray keys must not trigger single-letter shortcuts for good.
    check('single-key shortcuts can be turned off and on again', url, async page => {
        const theme = () => page.evaluate(() => localStorage.getItem('theme'));
        await page.click('#shortcutsOpen');
        await page.uncheck('#shortcutsEnabled');
        await page.reload({ waitUntil: 'load' });
        await page.focus('#generateBtn');
        await page.keyboard.press('t');
        await page.keyboard.press('?');
        assert.equal(await theme(), null, 'T does nothing when off');
        assert.equal(await page.isVisible('#shortcutsOverlay'), false, '? does nothing when off');
        await page.click('#shortcutsOpen');
        await page.check('#shortcutsEnabled');
        await page.keyboard.press('Escape');
        await page.focus('#generateBtn');
        await page.keyboard.press('t');
        assert.notEqual(await theme(), null, 'T works again');
    });

    check('the live preview does not take focus from the field or the setting', url, async page => {
        await page.focus('#qrText');
        await page.keyboard.type('https://example.com');
        await page.waitForSelector('#qrPreview canvas');
        assert.ok(await focusIs(page, '#qrText'), 'typing goes on in the field');
        await page.focus('.color-preset:nth-child(2)');
        await page.keyboard.press('Enter');
        assert.ok(await focusIs(page, '.color-preset:nth-child(2)'), 'the colour button keeps focus');
    });

    check('an error takes focus to the field and is cleared again', url, async page => {
        await page.click('#generateBtn');
        assert.ok(await focusIs(page, '#qrText'), 'focus is on the field with the error');
        assert.equal(await page.getAttribute('#qrText', 'aria-invalid'), 'true');
        await generate(page);
        assert.equal(await page.getAttribute('#qrText', 'aria-invalid'), null);
        assert.equal(await page.getAttribute('#qrText', 'aria-describedby'), null);
    });

    check('the chosen type and the contrast mode are exposed as pressed', url, async page => {
        await page.click('[data-tab="wifi"]');
        const pressed = await page.$$eval('.tab-button', all => all.filter(el => el.getAttribute('aria-pressed') === 'true').map(el => el.dataset.tab));
        assert.deepEqual(pressed, ['wifi']);
        assert.equal(await page.getAttribute('#contrastToggle', 'aria-pressed'), 'false');
        await page.click('#contrastToggle');
        assert.equal(await page.getAttribute('#contrastToggle', 'aria-pressed'), 'true');
    });

    check('history actions keep the keyboard position', url, async page => {
        await page.check('#historyOptIn');
        await generate(page);
        const buttons = '.history-item-actions button';
        await page.focus(`${buttons}:nth-child(1)`);
        await page.keyboard.press('Enter');
        assert.ok(await focusIs(page, `${buttons}:nth-child(1)`), 'the favourite button keeps focus');
        await page.focus(`${buttons}:nth-child(4)`);
        await page.keyboard.press('Enter');
        assert.equal(await focusIs(page, 'body'), false, 'focus is not lost when the entry is deleted');
    });

    check('the guided tour keeps focus and describes each step', url, async page => {
        await page.click('.onboarding-trigger');
        await page.waitForFunction(() => document.activeElement.matches('.onboarding-btn-next'));
        const description = await page.evaluate(() => document.getElementById(document.activeElement.getAttribute('aria-describedby'))?.textContent.trim());
        assert.ok(description, 'the focused button is described by the step text');
        assert.ok(await staysInside(page, '.onboarding-tooltip'), 'Tab stays in the tour');
    });

    check('scrolling is instant with reduced motion', url, async page => {
        await page.evaluate(() => {
            window.behaviors = [];
            Element.prototype.scrollIntoView = options => { window.behaviors.push(options?.behavior); };
            window.scrollTo = options => { window.behaviors.push(options?.behavior); };
        });
        await generate(page);
        await page.click('#compareBtn');
        await page.evaluate(() => document.getElementById('scrollToTop').click());
        const behaviors = await page.evaluate(() => window.behaviors);
        assert.ok(behaviors.length > 0, 'something scrolled');
        assert.ok(!behaviors.includes('smooth'), behaviors.join(', '));
    }, { width: 390 });
}

for (const url of ['/wifi-qr-kode', '/en/wifi-qr-code']) {
    check('the finished code has a text alternative', url, async page => {
        await page.fill('#wifiSSID', 'Gæster');
        await page.click('#generateBtn');
        await page.waitForSelector('#qrPreview canvas');
        assert.equal(await page.getByRole('img', { name: /QR/ }).and(page.locator('#qrPreview')).count(), 1);
    });
}

for (const url of ['/scan-qr-kode', '/en/scan-qr-code']) {
    check('a scanned code takes focus to the result', url, async page => {
        await page.setInputFiles('#scanFileInput', { name: 'code.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(qrSvg('Hello')) });
        await page.waitForSelector('#scanResult', { state: 'visible' });
        assert.ok(await focusIs(page, '#scanResult'));
        assert.equal(await page.getByRole('group', { description: 'Hello' }).count(), 1);
    });
}
