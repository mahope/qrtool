'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadApp, qrcode, jsQR } = require('./helpers/load-app');
const { createBrowserEnv } = require('./helpers/dom-stub');

// The six type pages run the same app.js as the front page (lib/qr-page.js is
// gone), so the functions are tested there, started as a type page.
const load = (options = {}) => loadApp({ page: 'wifi-qr-kode.html', ...options });

const PAYLOAD = 'WIFI:T:WPA;S:Gæster;P:hemmelig-æøå;;';

// En canvas med rigtige pixels, så jsQR kan læse den færdige kode tilbage
function pixelCanvas(width, height) {
    const data = new Uint8ClampedArray(width * height * 4).fill(255);
    let fillStyle = '#ffffff';

    const paint = (x, y) => {
        if (x < 0 || y < 0 || x >= width || y >= height) return;
        const i = (Math.floor(y) * width + Math.floor(x)) * 4;
        data[i] = 0;
        data[i + 1] = 0;
        data[i + 2] = 0;
        data[i + 3] = 255;
    };

    const fillRectShape = (x, y, w, h) => {
        const dark = fillStyle !== '#ffffff' && fillStyle !== 'white';
        for (let py = Math.floor(y); py < Math.ceil(y + h); py++) {
            for (let px = Math.floor(x); px < Math.ceil(x + w); px++) {
                if (dark) paint(px, py);
            }
        }
    };

    const ctx = {
        get fillStyle() { return fillStyle; },
        set fillStyle(value) { fillStyle = value; },
        fillRect: fillRectShape,
        beginPath() {},
        arc() {},
        rect() {},
        roundRect() {},
        fill() {},
        drawImage() {},
        getImageData: (x, y, w, h) => ({ data, width: w, height: h })
    };

    const canvas = {
        width,
        height,
        data,
        getContext: () => ctx,
        toBlob: cb => cb(new Blob([new Uint8Array([0xde, 0xad])], { type: 'image/png' }))
    };
    return canvas;
}

// Fang de blobs biblioteket downloader, så testen kan se formatet
function captureDownloads() {
    const captured = [];
    const URLStub = {
        createObjectURL: blob => { captured.push(blob); return 'blob:mock'; },
        revokeObjectURL: () => {}
    };
    return { captured, URLStub };
}

function qrFor(payload) {
    const qr = qrcode(0, 'H');
    qr.addData(payload);
    qr.make();
    return qr;
}

// xref-offsets er byte-positioner, og PDF-headerens binære kommentar er
// multi-byte UTF-8 efter TextEncoder — så tjekket sker på rå bytes
function bytesIndexOf(haystack, needle, from = 0) {
    const n = new TextEncoder().encode(needle);
    outer: for (let i = from; i <= haystack.length - n.length; i++) {
        for (let j = 0; j < n.length; j++) {
            if (haystack[i + j] !== n[j]) continue outer;
        }
        return i;
    }
    return -1;
}

function xrefOffsets(bytes) {
    const xref = bytesIndexOf(bytes, 'xref\n');
    const trailer = bytesIndexOf(bytes, 'trailer');
    const slice = new TextDecoder().decode(bytes.slice(xref, trailer));
    return [...slice.matchAll(/(\d{10}) 00000 n/g)].map(m => Number(m[1]));
}

test('mmToPixels: mm omregnes korrekt til pixels ved 300 dpi', () => {
    const api = load();
    assert.equal(api.mmToPixels(25.4), 300);
    assert.equal(api.mmToPixels(30), 354);
    assert.equal(api.mmToPixels(50), 591);
    assert.equal(api.mmToPixels(30, 150), 177);
});

test('parsePrintSizeMm: tom, ugyldig og uden for område håndteres', () => {
    const api = load();
    const { field } = api;
    assert.equal(api.parsePrintSizeMm(), null, 'tomt felt giver null');

    field('printSizeMm').value = '30';
    assert.equal(api.parsePrintSizeMm(), 30);

    for (const bad of ['abc', '0', '-5', '']) {
        field('printSizeMm').value = bad;
        assert.equal(api.parsePrintSizeMm(), null, `"${bad}" skal ikke accepteres`);
    }

    field('printSizeMm').value = '5000';
    assert.equal(api.parsePrintSizeMm(), 300, 'større værdier klampes til 300 mm');
    field('printSizeMm').value = '1';
    assert.equal(api.parsePrintSizeMm(), 5, 'mindre værdier klampes til 5 mm');
});

test('updatePrintSizeHint: viser pixelstørrelsen eller standardteksten', () => {
    const api = load();
    const { field } = api;
    field('printSizeMm').value = '';
    api.updatePrintSizeHint();
    assert.equal(field('printSizeHint').hidden, true, 'uden mål er der ikke noget at regne om');

    field('printSizeMm').value = '30';
    api.updatePrintSizeHint();
    assert.equal(field('printSizeHint').textContent, '30 mm = 354 × 354 px ved 300 dpi');
});

test('buildPrintPDF: side i præcis mm og koden fylder den', async () => {
    const api = load();
    const jpeg = new Uint8Array([1, 2, 3, 4]);
    const blob = api.buildPrintPDF(jpeg, 354, 354, 30);
    const buf = new Uint8Array(await blob.arrayBuffer());
    const text = new TextDecoder().decode(buf);

    assert.ok(text.startsWith('%PDF-1.4'), 'PDF\'en skal starte med headeren');
    assert.ok(text.includes('%%EOF'), 'PDF\'en skal slutte med EOF');
    assert.ok(text.includes('/MediaBox [0 0 85.04 85.04]'), 'siden skal være 30 mm i point');
    assert.ok(text.includes('q 85 0 0 85 0 0 cm /Im0 Do Q'), 'billedet skal fylde hele siden');
    assert.ok(text.includes('5 0 obj\n<< /Type /XObject /Subtype /Image /Width 354 /Height 354'));

    const offsets = xrefOffsets(buf);
    assert.equal(offsets.length, 5);
    for (let i = 0; i < offsets.length; i++) {
        assert.equal(bytesIndexOf(buf, `${i + 1} 0 obj`, offsets[i]), offsets[i], `xref offset ${i + 1} skal pege på objektet`);
    }
});

test('buildPDF: A4-varianten centrerer koden', async () => {
    const api = load();
    const jpeg = new Uint8Array([9]);

    const square = new TextDecoder().decode(new Uint8Array(await api.buildPDF(jpeg, 512, 512).arrayBuffer()));
    assert.ok(square.includes('/MediaBox [0 0 595.28 841.89]'), 'A4-side');
    assert.ok(square.includes('q 400 0 0 400 98 221 cm /Im0 Do Q'), 'kvadratisk kode centreret på A4');
});

// Fylder siden ud som en gæst ville gøre det, og tegner koden
function wifiPage(options = {}) {
    const { captured, URLStub } = captureDownloads();
    const api = load({ globals: { URL: URLStub, ...options.globals } });
    api.field('wifiSSID').value = 'Gæster';
    api.field('wifiPassword').value = 'hemmelig-æøå';
    api.field('wifiEncryption').value = 'WPA';
    for (const [id, value] of Object.entries(options.fields || {})) api.field(id).value = value;
    api.drawCode();
    return { api, captured, payload: api.getQRData() };
}

test('drawCanvas: fire modulers hvid kant og koden kan stadig scannes', () => {
    const api = load();
    const canvas = pixelCanvas(354, 354);
    api.drawCanvas(qrFor(PAYLOAD), 354, canvas, 'square');

    const decoded = jsQR(canvas.data, 354, 354);
    assert.ok(decoded, 'koden skal kunne læses igen');
    assert.equal(decoded.data, PAYLOAD);
});

test('toSvgString: viewBox tæller kanten med, og første modul starter efter den', () => {
    const api = load();
    const qr = qrFor(PAYLOAD);
    const svg = api.toSvgString(qr, 4, 'square', { fg: '#123456', bg: '#ffffff' });

    const cells = qr.getModuleCount();
    assert.ok(svg.includes(`viewBox="0 0 ${cells + 8} ${cells + 8}"`), 'kanten er 4 moduler på hver side');
    assert.ok(svg.includes('<rect width="100%" height="100%" fill="#ffffff"/>'), 'hvid baggrund');
    assert.ok(!/stroke="(?!none)/.test(svg), 'ingen streger om modulerne');
    // QR-koden starter øverst til venstre med et mørkt modul
    assert.match(svg, /M4[, ]4h/, `første modul skal ligge efter kanten: ${svg.slice(0, 400)}`);
});

test('renderPrintCanvas: printstørrelsen giver en canvas i 300 dpi', () => {
    const { api } = wifiPage();
    const canvas = api.renderPrintCanvas(30);
    assert.equal(canvas.width, 354);
    assert.equal(canvas.height, 354);
});

test('download: PDF med printstørrelse laver en side i præcis mm', async () => {
    const { api, captured } = wifiPage({ fields: { fileFormat: 'pdf', printSizeMm: '30' } });
    await api.downloadQRCode();

    assert.equal(captured.length, 1, 'der downloaderes én PDF');
    assert.equal(captured[0].type, 'application/pdf');
    const text = new TextDecoder().decode(new Uint8Array(await captured[0].arrayBuffer()));
    const [, width] = /\/MediaBox \[0 0 ([\d.]+)/.exec(text);
    assert.ok(Math.abs(Number(width) * 25.4 / 72 - 30) < 0.01, `siden er 30 mm, ikke ${width} pt`);
});

test('download: PDF uden printstørrelse falder tilbage på A4', async () => {
    const { api, captured } = wifiPage({ fields: { fileFormat: 'pdf' } });
    await api.downloadQRCode();

    assert.equal(captured.length, 1);
    const text = new TextDecoder().decode(new Uint8Array(await captured[0].arrayBuffer()));
    assert.ok(text.includes('/MediaBox [0 0 595.28 841.89]'), 'A4 uden printstørrelse');
});

test('download: PNG med printstørrelse nævner størrelsen', async () => {
    const { api, captured } = wifiPage({ fields: { fileFormat: 'png', printSizeMm: '30' } });
    await api.downloadQRCode();

    assert.equal(captured.length, 1, 'én PNG downloades');
    assert.match(api.toastText(), /30 mm/, 'beskeden nævner størrelsen');
});

test('download: SVG bygges fra koden, når formatet skiftes, efter den er tegnet', async () => {
    const { api, captured } = wifiPage();
    api.field('fileFormat').value = 'svg';
    await api.downloadQRCode();

    assert.equal(captured.length, 1);
    assert.match(captured[0].type, /^image\/svg\+xml/);
    assert.match(await captured[0].text(), /M4[, ]4h/, 'SVG\'en har quiet zone');
});

test('download: et tomt felt giver en forklaring og ingen fil', async () => {
    const { api, captured } = wifiPage({ fields: { wifiSSID: '' } });
    for (const format of ['png', 'svg', 'pdf', 'jpg', 'webp']) {
        api.field('fileFormat').value = format;
        await api.downloadQRCode();
    }
    assert.equal(captured.length, 0, 'eksemplet må ikke kunne hentes');
    assert.equal(api.lastQR(), null);
    assert.equal(api.field('qrStateHint').textContent, api.formProblems()[0].message, 'siden siger, hvad der mangler');
});

test('scan-kontrol: godkender en kode der kan læses, og advarer når indholdet ikke stemmer', () => {
    const { api, payload } = wifiPage();
    const canvas = pixelCanvas(354, 354);
    api.drawCanvas(api.lastQR(), 354, canvas, 'square');
    api.setScanCanvas(canvas);

    api.updateScanStatus(payload);
    assert.equal(api.scanStatus().hidden, false);
    assert.equal(api.scanStatus().dataset.state, 'ok');
    assert.match(api.scanStatus().textContent, /læs|scan/i);

    api.updateScanStatus('WIFI:T:WPA;S:Andet;;');
    assert.equal(api.scanStatus().dataset.state, 'warn');
    assert.match(api.scanStatus().textContent, /forkert/);
});

test('scan-kontrol: uden kode eller uden jsQR er der ingen status', () => {
    const { api, payload } = wifiPage();
    api.setScanCanvas(null);
    api.updateScanStatus(payload);
    assert.equal(api.scanStatus().hidden, true, 'intet at kontrollere');

    const without = wifiPage({ globals: { jsQR: undefined } }).api;
    without.updateScanStatus(payload);
    assert.equal(without.scanStatus().hidden, true, 'jsQR mangler, så der er ingen kontrol');
});

test('tekster følger sidens sprog', () => {
    const { api } = wifiPage({ fields: { wifiSSID: '' } });
    const env = createBrowserEnv();
    env.document.documentElement.lang = 'en';
    const english = loadApp({ page: 'en/wifi-qr-code.html', globals: { document: env.document } });
    assert.equal(api.language(), 'da');
    assert.equal(english.language(), 'en');
    assert.notEqual(api.translate('state.notReady'), english.translate('state.notReady'));
});
