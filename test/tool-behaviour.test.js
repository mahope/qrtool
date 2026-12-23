'use strict';

// The rules of the shared tool: the example is never handed out as the visitor's
// own code, the files hold what the screen shows, and the shared markup is the
// same on every page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadApp, qrcode } = require('./helpers/load-app');
const { outdated } = require('../scripts/site-shell');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function toolWithDownloads(fields = {}) {
    const files = [];
    const api = loadApp({ globals: { URL: { createObjectURL: blob => { files.push(blob); return 'blob:mock'; }, revokeObjectURL() {} } } });
    for (const [id, value] of Object.entries(fields)) api.field(id).value = value;
    api.drawCode();
    return { api, files };
}

test('shared markup: menu, tool and footer are up to date on every page', () => {
    assert.deepEqual(outdated(), [], 'run: node scripts/site-shell.js');
});

test('example: every page with the tool shows a labelled example and no code of its own', () => {
    for (const rel of ['index.html', 'en/index.html', 'wifi-qr-kode.html', 'en/wifi-qr-code.html']) {
        const html = read(rel);
        assert.match(html, /<div id="qrPreview"[^>]*><svg /, `${rel}: the example is in the HTML`);
        assert.match(html, /<p id="qrState">(Eksempel|Example)/, `${rel}: it is marked as an example`);
    }
});

test('example: it follows the look back to the default', () => {
    const api = loadApp();
    const drawn = () => api.field('qrPreview').children.length;
    api.drawCode();
    assert.equal(drawn(), 0, 'the plain example comes with the page');

    api.field('qrColor').value = '#c53030';
    api.drawCode();
    assert.equal(drawn(), 1, 'the example is drawn in the chosen color');

    api.field('qrColor').value = '#000000';
    api.drawCode();
    assert.equal(drawn(), 2, 'and drawn again when the color is reset');
});

test('example: the hint in the HTML is the one app.js shows for the type', () => {
    const pages = [
        'index.html', 'wifi-qr-kode.html', 'vcard-qr-kode.html', 'email-qr-kode.html',
        'sms-qr-kode.html', 'kalender-qr-kode.html', 'tekst-qr-kode.html',
        'en/index.html', 'en/wifi-qr-code.html', 'en/vcard-qr-code.html', 'en/email-qr-code.html',
        'en/sms-qr-code.html', 'en/calendar-qr-code.html', 'en/text-qr-code.html'
    ];
    const source = read('app.js');
    for (const rel of pages) {
        const html = read(rel);
        const [, tool] = /id="tool"[^>]*data-tool="([^"]+)"/.exec(html);
        const [, hint] = /<p id="qrStateHint">([^<]*)</.exec(html);
        const key = `'hint.${tool === 'home' ? 'text' : tool}': '`;
        const [da, en] = source.split(key).slice(1).map(rest => rest.slice(0, rest.indexOf("'")));
        assert.equal(hint, rel.startsWith('en/') ? en : da, rel);
    }
});

test('batch: a line that is too long is explained by all three buttons', async () => {
    for (const button of ['batchPreviewBtn', 'batchGenerateBtn', 'batchSheetBtn']) {
        const api = loadApp({ globals: { JSZip: class { file() {} } } });
        api.field('batchInput').value = `https://qrtool.dk\n${'a'.repeat(4000)}`;
        api.field(button).click();
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.ok(api.toastText().includes(api.translate('batch.error') + api.translate('state.tooLong')), `${button}: ${api.toastText()}`);
        assert.equal(api.field('batchPreviewGrid').children.length, 0);
    }
});

test('example: an empty field cannot be downloaded, and the page says what is missing', async () => {
    const { api, files } = toolWithDownloads();
    await api.downloadQRCode();
    assert.deepEqual(files, []);
    assert.equal(api.field('qrStateHint').textContent, api.formProblems()[0].message);
});

test('example: a link that a template filled in counts as missing until it is changed', async () => {
    const source = read('app.js');
    const [, link] = /'tpl.restaurantUrl': '(https?:\/\/[^']+)'/.exec(source);
    const { api, files } = toolWithDownloads({ qrText: link });
    await api.downloadQRCode();
    assert.deepEqual(files, [], `${link} is an example, not the visitor's link`);

    api.field('qrText').value = 'https://mahoje.dk/menu';
    await api.downloadQRCode();
    assert.equal(files.length, 1);
});

test('SVG: text under the code and logo are part of the file, and the text is escaped', () => {
    const api = loadApp();
    const qr = qrcode(0, 'H');
    qr.addData('https://qrtool.dk');
    qr.make();
    const size = qr.getModuleCount() + 8;
    const svg = api.toSvgString(qr, 4, 'square', { caption: 'Mad & <vin>' });
    assert.match(svg, /Mad &amp; &lt;vin&gt;/);
    const [, width, height] = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
    assert.equal(Number(width), size);
    assert.ok(Number(height) > size, 'there is room for the text');
});

test('calendar: commas, semicolons and line breaks do not split the entry', () => {
    const api = loadApp({ page: 'kalender-qr-kode.html' });
    api.field('calTitle').value = 'Møde; plan, og kaffe';
    api.field('calStart').value = '2026-12-05T19:30';
    api.field('calDescription').value = 'Linje 1\nLinje 2';
    const lines = api.getQRData().split('\n');
    assert.ok(lines.includes('SUMMARY:Møde\\; plan\\, og kaffe'));
    assert.ok(lines.includes('DESCRIPTION:Linje 1\\nLinje 2'));
});

test('calendar: an end before the start is explained and gives no code', () => {
    const api = loadApp({ page: 'kalender-qr-kode.html' });
    api.field('calTitle').value = 'Møde';
    api.field('calStart').value = '2026-12-05T19:30';
    api.field('calEnd').value = '2026-12-05T18:00';
    api.drawCode();
    assert.equal(api.lastQR(), null);
    assert.equal(api.formProblems()[0].field, 'calEnd');
});

test('one yellow button per page at most', () => {
    const pages = ['.', 'en', 'guides', 'en/guides'].flatMap(dir => fs.readdirSync(path.join(ROOT, dir))
        .filter(name => name.endsWith('.html')).map(name => path.posix.join(dir, name)));
    for (const rel of pages) {
        const count = (read(rel).match(/class="[^"]*\bbtn-primary\b/g) || []).length;
        assert.ok(count <= 1, `${rel} has ${count} main buttons`);
    }
});
