'use strict';

// Keyboard, focus and announcements in a real browser (WCAG 2.2 A/AA), which axe
// cannot see: where Tab goes, whether focus is visible, and where it lands when
// something opens, closes or updates. KEYBOARD_DIST points the tests at another
// build. Without a browser they are skipped locally; under CI they fail.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const qrcode = require('../lib/qrcode.js');

const ROOT = path.join(__dirname, '..');
const DIST = process.env.KEYBOARD_DIST || path.join(ROOT, 'dist');
const quality = file => import(pathToFileURL(path.join(ROOT, 'scripts', 'quality', file)));
const HOMES = ['/', '/en/'];
const SCANNERS = ['/scan-qr-kode', '/en/scan-qr-code'];

function qrSvg(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 8 });
}

let browser;
let server;
let noBrowser;

function check(name, url, run, { width = 1280 } = {}) {
    test(`${url}: ${name}`, async t => {
        if (noBrowser) return t.skip(noBrowser);
        const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
        t.after(() => context.close());
        const page = await context.newPage();
        page.setDefaultTimeout(10000);
        await page.goto(server.origin + url, { waitUntil: 'load' });
        await run(page);
    });
}

const focusIs = (page, selector) => page.evaluate(s => document.activeElement.matches(s), selector);
const waitForFocus = (page, selector) => page.waitForFunction(s => document.activeElement.matches(s), selector, { timeout: 3000 })
    .catch(async () => assert.fail(`focus is on ${await page.evaluate(() => document.activeElement.id || document.activeElement.tagName)}, not ${selector}`));
const typeCode = async page => {
    await page.fill('#qrText', 'https://example.com');
    await page.waitForSelector('#qrPreview[data-ready]');
};

// Tabs through the whole page and returns the stops a sighted keyboard user cannot see.
async function hiddenStops(page) {
    await page.evaluate(() => {
        document.querySelectorAll('main details').forEach(el => { el.open = true; });
        document.querySelectorAll('main [aria-expanded="false"]').forEach(el => el.click());
        document.body.tabIndex = -1;
        document.body.focus();
    });
    const problems = [];
    let count = 0;
    for (; count < 250; count++) {
        await page.keyboard.press('Tab');
        const stop = await page.evaluate(() => {
            const el = document.activeElement;
            if (el === document.body || el.dataset.seen) return null;
            el.dataset.seen = '1';
            const name = el.id || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 30);
            // A clipped file input shows its focus on the label the visitor sees.
            const shown = el.type === 'file' ? [el.nextElementSibling, el.previousElementSibling].find(other => other && getComputedStyle(other).outlineStyle !== 'none') || el : el;
            const box = shown.getBoundingClientRect();
            const style = getComputedStyle(shown);
            const inView = box.width > 1 && box.height > 1 && box.right > 0 && box.left < innerWidth && box.bottom > 0 && box.top < innerHeight;
            return { name, ok: inView && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1 };
        });
        if (!stop) break;
        if (!stop.ok) problems.push(stop.name);
    }
    assert.ok(count > 10, 'Tab moved through the page');
    return problems;
}

describe('keyboard and focus', { concurrency: 4 }, () => {
    before(async () => {
        try {
            browser = await (await quality('browser.mjs')).launchBrowser();
        } catch (err) {
            if (process.env.CI) throw err;
            noBrowser = `no usable browser: ${err.message.split('\n')[0]}`;
            return;
        }
        server = await (await quality('server.mjs')).startServer(DIST);
    });

    after(async () => {
        await browser?.close();
        await server?.close();
    });

    for (const url of ['/', '/scan-qr-kode', '/guides/']) {
        for (const width of [390, 1280]) {
            check(`every Tab stop is visible and has a focus ring at ${width} px`, url, async page => {
                assert.deepEqual(await hiddenStops(page), []);
            }, { width });
        }
    }

    for (const url of HOMES) {
        check('Escape closes the menu and returns focus', url, async page => {
            await page.focus('#menuToggle');
            await page.keyboard.press('Enter');
            assert.ok(await page.isVisible('#themeToggle'), 'the menu is open');
            await page.keyboard.press('Tab');
            await page.keyboard.press('Escape');
            await waitForFocus(page, '#menuToggle');
        }, { width: 390 });

        check('the large view opens and closes from the keyboard', url, async page => {
            await typeCode(page);
            await page.focus('#qrPreview');
            await page.keyboard.press('Enter');
            await waitForFocus(page, '#qrLightbox *');
            await page.keyboard.press('Escape');
            await waitForFocus(page, '#qrPreview');
        });

        check('typing keeps focus in the field, and a missing value takes focus to it', url, async page => {
            await page.click('#downloadBtn');
            await waitForFocus(page, '#qrText[aria-invalid="true"][aria-describedby="qrTextError"]');
            await page.keyboard.type('https://example.com');
            await page.waitForSelector('#qrPreview[data-ready]');
            await waitForFocus(page, '#qrText:not([aria-invalid])');
        });

        // 2.1.4: speech input and stray keys must not trigger single-letter shortcuts for good.
        check('single-key shortcuts can be turned off and on again', url, async page => {
            const theme = () => page.evaluate(() => localStorage.getItem('theme'));
            const openDialog = async () => {
                if (!await page.isVisible('#shortcutsBtn')) await page.click('#moreSettingsBtn');
                await page.click('#shortcutsBtn');
            };
            await openDialog();
            await page.uncheck('#shortcutsEnabled');
            await page.keyboard.press('Escape');
            await page.focus('#downloadBtn');
            await page.keyboard.press('t');
            await page.keyboard.press('?');
            assert.equal(await theme(), null, 'T does nothing when off');
            assert.equal(await page.isVisible('#shortcutsOverlay'), false, '? does nothing when off');
            await openDialog();
            await page.check('#shortcutsEnabled');
            await page.keyboard.press('Escape');
            await page.focus('#downloadBtn');
            await page.keyboard.press('t');
            assert.notEqual(await theme(), null, 'T works again');
            assert.equal(await page.evaluate(() => localStorage.getItem('shortcuts')), null, 'nothing is stored that the cookie policy does not list');
        });

        check('history actions keep the keyboard position', url, async page => {
            await page.click('#history > summary');
            await page.check('#historyOptIn');
            await typeCode(page);
            await page.click('#downloadBtn');
            page.on('dialog', dialog => dialog.accept('Name'));
            const button = n => `.history-item-actions button:nth-child(${n})`;
            for (const n of [1, 2]) {
                await page.focus(button(n));
                await page.keyboard.press('Enter');
                await waitForFocus(page, button(n));
            }
            await page.focus(button(4));
            await page.keyboard.press('Enter');
            await waitForFocus(page, '#historyOptIn');
        });

        check('deleting from a longer history moves focus to the row that takes its place', url, async page => {
            // Entries 0, 2 and 4 are links and 1 and 3 are WiFi, so a row's place in the list and in storage differ.
            await page.evaluate(() => localStorage.setItem('qr-history', JSON.stringify([0, 1, 2, 3, 4].map(n => (
                { text: `entry ${n}`, type: n % 2 ? 'wifi' : 'text', timestamp: 1, favorite: n === 1 })))));
            await page.reload({ waitUntil: 'load' });
            await page.click('#history > summary');
            const press = async (row, n) => {
                await page.focus(`.history-item:nth-child(${row}) button:nth-child(${n})`);
                await page.keyboard.press('Enter');
            };
            const focused = () => page.evaluate(() => {
                const button = document.activeElement;
                const row = button.closest('.history-item');
                return row ? [row.querySelector('.history-item-text').firstChild.data, [...button.parentNode.children].indexOf(button) + 1] : button.id;
            });

            await page.selectOption('#historyFilter', 'text');
            await press(2, 4);
            assert.deepEqual(await focused(), ['entry 4', 4], 'the next shown row');
            await press(2, 4);
            assert.deepEqual(await focused(), ['entry 0', 4], 'the last shown row');

            await page.selectOption('#historyFilter', 'favorites');
            await press(1, 1);
            assert.equal(await focused(), 'historyFilter', 'the filter that hides the rest');

            await page.selectOption('#historyFilter', 'all');
            await press(3, 4);
            assert.deepEqual(await focused(), ['entry 1', 4], 'the last row without a filter');
        });

        check('focus follows the logo controls when a logo is chosen', url, async page => {
            await page.focus('#logoBrowseBtn');
            await page.setInputFiles('#logoFileInput', { name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(qrSvg('x')) });
            await page.waitForSelector('#logoRemoveBtn');
            await waitForFocus(page, '#logoRemoveBtn');
        });

        check('the guided tour describes each step', url, async page => {
            await page.click('#moreSettingsBtn');
            await page.focus('#tourBtn');
            await page.keyboard.press('Enter');
            for (const step of ['1', '2', '3']) {
                await waitForFocus(page, '.onboarding-btn-next');
                const said = await page.evaluate(() => document.getElementById(document.activeElement.getAttribute('aria-describedby'))?.textContent.trim());
                assert.ok(said, `step ${step} is read with the focused button`);
                await page.keyboard.press('Enter');
            }
            await waitForFocus(page, '#tourBtn');
        });

        // 4.1.3: focus has moved on when the message appears, so it must be announced.
        check('a mistake in a field left behind is announced', url, async page => {
            await page.click('[data-tab="email"]');
            await page.fill('#emailTo', 'not-an-address');
            await page.keyboard.press('Tab');
            const message = await page.textContent('#emailToError');
            assert.ok(message, 'the message is at the field');
            assert.equal(await page.textContent('#qrAnnouncement'), message);
        });

        // The example is drawn 150 ms after the last key, by then with the mistake already announced.
        check('the example does not talk over a mistake in a field left quickly', url, async page => {
            await page.click('[data-tab="email"]');
            await page.fill('#emailTo', 'name@example.com');
            await page.waitForSelector('#qrPreview[data-ready]');
            // Edit and leave in one go, so a slow machine cannot draw in between.
            await page.evaluate(() => {
                const field = document.getElementById('emailTo');
                field.select();
                document.execCommand('insertText', false, 'name@');
                field.blur();
            });
            await page.waitForSelector('#qrPreview:not([data-ready])');
            const message = await page.textContent('#emailToError');
            assert.ok(message, 'the message is at the field');
            assert.equal(await page.textContent('#qrAnnouncement'), message);
        });
    }

    for (const url of SCANNERS) {
        check('a scanned code takes focus to the result', url, async page => {
            await page.setInputFiles('#scanFileInput', { name: 'code.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(qrSvg('Hello')) });
            await page.waitForSelector('#scanResult', { state: 'visible' });
            await waitForFocus(page, '#scanResult');
            assert.equal(await page.getByRole('group', { description: 'Hello' }).count(), 1);
        });

        check('starting and stopping the camera moves focus between the two buttons', url, async page => {
            await page.evaluate(() => {
                navigator.mediaDevices.getUserMedia = async () => {
                    const canvas = document.createElement('canvas');
                    canvas.getContext('2d').fillRect(0, 0, 1, 1);
                    return canvas.captureStream();
                };
            });
            await page.focus('#startScanBtn');
            await page.keyboard.press('Enter');
            await waitForFocus(page, '#stopScanBtn');
            await page.keyboard.press('Enter');
            await waitForFocus(page, '#startScanBtn');
        });

        check('focus returns to the start button when the camera picture cannot play', url, async page => {
            await page.evaluate(() => {
                navigator.mediaDevices.getUserMedia = async () => document.createElement('canvas').captureStream();
                HTMLMediaElement.prototype.play = () => Promise.reject(new Error('no picture'));
                document.getElementById('stopScanBtn').addEventListener('focus', () => { window.stopHadFocus = true; });
            });
            await page.focus('#startScanBtn');
            await page.keyboard.press('Enter');
            await page.waitForFunction(() => window.stopHadFocus);
            await waitForFocus(page, '#startScanBtn');
        });
    }

    // 1.3.5: the business card asks for the visitor's own details.
    check('the business card fields can be filled in by the browser', '/vcard-qr-kode', async page => {
        const tokens = await page.$$eval('[data-content="vcard"] input', all => all.map(el => el.autocomplete));
        assert.deepEqual(tokens, ['given-name', 'family-name', 'organization', 'organization-title', 'tel', 'email', 'url', 'address-line1']);
    });
});
