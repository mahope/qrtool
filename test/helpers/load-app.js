'use strict';

const fs = require('fs');
const path = require('path');
const { createBrowserEnv } = require('./dom-stub');

const APP_FILE = path.join(__dirname, '..', '..', 'app.js');
const QRCODE_LIB = path.join(__dirname, '..', '..', 'lib', 'qrcode.js');
const JSQR_LIB = path.join(__dirname, '..', '..', 'lib', 'jsQR.min.js');

const qrcode = require(QRCODE_LIB);
const jsQR = require(JSQR_LIB);

// The fields start with the values the page gives them, as in a browser: the
// marked (or first) option of a select and the value attribute of an input.
function seedFields(document, page) {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', page), 'utf8');
    for (const [, attrs, body] of html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/g)) {
        const options = [...body.matchAll(/<option\b([^>]*)>/g)].map(m => m[1]);
        const chosen = options.find(o => /\bselected\b/.test(o)) || options[0] || '';
        document.getElementById(/\bid="([^"]+)"/.exec(attrs)[1]).value = (/\bvalue="([^"]*)"/.exec(chosen) || [, ''])[1];
    }
    for (const [tag] of html.matchAll(/<input\b[^>]*>/g)) {
        const id = /\bid="([^"]+)"/.exec(tag);
        const value = /\bvalue="([^"]*)"/.exec(tag);
        if (id && value) document.getElementById(id[1]).value = value[1];
    }
    const tool = /id="tool"[^>]*data-tool="([^"]+)"/.exec(html);
    if (tool) document.getElementById('tool').dataset.tool = tool[1];
}

// app.js is a classic browser script: every declaration lives at the top level.
// Wrapping the source in a function body gives us a scope where those `const`
// and `let` declarations can be reached through closures, without touching a
// single line of the shipped file.
function loadApp(options = {}) {
    const source = fs.readFileSync(APP_FILE, 'utf8');
    const env = createBrowserEnv();
    const document = (options.globals && options.globals.document) || env.document;
    seedFields(document, options.page || 'index.html');

    const injected = Object.assign({}, env.globals, { qrcode, jsQR }, options.globals || {});
    injected.__testApi = {};

    const names = Object.keys(injected);

    const factory = new Function(...names, `${source}
;__testApi.bind = {
    getQRData: () => getQRData(),
    getTab: () => currentTab,
    setTab: tab => { currentTab = tab; },
    saveToHistory: (...args) => saveToHistory(...args),
    getHistory: () => getHistory(),
    setHistorySavingEnabled: value => { historySavingEnabled = value; },
    isHistorySavingEnabled: () => historySavingEnabled,
    validateForm: () => validateForm(),
    translate: (key, vars) => t(key, vars),
    language: () => LANG,
    generateQRCode: () => generateQRCode(),
    updateScanStatus: text => updateScanStatus(text),
    decodeQRCanvas: canvas => decodeQRCanvas(canvas),
    scanStatus: () => scanStatusEl,
    setScanCanvas: canvas => { qrScanCanvas = canvas; },
    drawCanvas: (qr, size, canvas, style) => drawCanvas(qr, size, canvas, style),
    toSvgString: (qr, border, style, extras) => toSvgString(qr, border, style, extras),
    qrSvg: () => currentQRSVG,
    qrCanvas: () => currentQRCanvas,
    mmToPixels: (mm, dpi) => mmToPixels(mm, dpi),
    parsePrintSizeMm: () => parsePrintSizeMm(),
    buildPDF: (jpegBytes, imgW, imgH) => buildPDF(jpegBytes, imgW, imgH),
    buildPrintPDF: (jpegBytes, imgW, imgH, mm) => buildPrintPDF(jpegBytes, imgW, imgH, mm),
    renderPrintCanvas: mm => renderPrintCanvas(mm),
    downloadQRCode: () => downloadQRCode(),
    lastQR: () => lastQR,
    updateContrastDisplay: () => updateContrastDisplay(),
    contrastStatus: () => contrastStatusEl,
    contrastRatio: (fg, bg) => contrastRatio(fg, bg),
    contrastLevel: ratio => contrastLevel(ratio),
    csvToBatchValues: text => csvToBatchValues(text),
    parseCsvRows: (text, delimiter) => parseCsvRows(text, delimiter),
    detectCsvDelimiter: text => detectCsvDelimiter(text),
    batchOutput: format => batchOutput(format),
    canvasToPdfBlob: (canvas, mm) => canvasToPdfBlob(canvas, mm),
    sheetLayout: count => sheetLayout(count),
    sheetPages: lines => sheetPages(lines),
    buildQRVectorPDF: (qr, mm, style, logo) => buildQRVectorPDF(qr, mm, style, logo),
    buildBatchSheetVectorPDF: (lines, style, ecLevel) => buildBatchSheetVectorPDF(lines, style, ecLevel),
    renderQRCanvas: (qr, size) => renderQRCanvas(qr, size),
    codeFile: (format, mm) => codeFile(format, mm),
    formProblems: () => formProblems(),
    buildVCard: values => buildVCard(values),
    vcardExample: () => VCARD_EXAMPLE,
    updatePrintSizeHint: () => updatePrintSizeHint(),
    scheduleScanCheck: text => scheduleScanCheck(text),
    drawCode: () => drawCode(),
    printWarning: (...args) => printWarning(...args),
    printWarningText: (...args) => printWarningText(...args),
    updatePrintWarning: () => updatePrintWarning(),
    schedulePrintWarning: () => schedulePrintWarning()
};`);

    factory(...names.map(name => injected[name]));

    const bind = injected.__testApi.bind;

    const api = {
        env,
        field: id => document.getElementById(id),
        storage: env.localStorage,
        getQRData: () => bind.getQRData(),
        tab: () => bind.getTab(),
        setTab: tab => bind.setTab(tab),
        saveToHistory: (...args) => bind.saveToHistory(...args),
        getHistory: () => bind.getHistory(),
        setHistorySavingEnabled: value => bind.setHistorySavingEnabled(value),
        isHistorySavingEnabled: () => bind.isHistorySavingEnabled(),
        validateForm: () => bind.validateForm(),
        translate: (key, vars) => bind.translate(key, vars),
        language: () => bind.language(),
        generateQRCode: () => bind.generateQRCode(),
        updateScanStatus: text => bind.updateScanStatus(text),
        decodeQRCanvas: canvas => bind.decodeQRCanvas(canvas),
        scanStatus: () => bind.scanStatus(),
        setScanCanvas: canvas => bind.setScanCanvas(canvas),
        drawCanvas: (qr, size, canvas, style) => bind.drawCanvas(qr, size, canvas, style),
        toSvgString: (qr, border, style, extras) => bind.toSvgString(qr, border, style, extras),
        qrSvg: () => bind.qrSvg(),
        qrCanvas: () => bind.qrCanvas(),
        mmToPixels: (mm, dpi) => bind.mmToPixels(mm, dpi),
        parsePrintSizeMm: () => bind.parsePrintSizeMm(),
        buildPDF: (jpegBytes, imgW, imgH) => bind.buildPDF(jpegBytes, imgW, imgH),
        buildPrintPDF: (jpegBytes, imgW, imgH, mm) => bind.buildPrintPDF(jpegBytes, imgW, imgH, mm),
        renderPrintCanvas: mm => bind.renderPrintCanvas(mm),
        downloadQRCode: () => bind.downloadQRCode(),
        lastQR: () => bind.lastQR(),
        updateContrastDisplay: () => bind.updateContrastDisplay(),
        contrastStatus: () => bind.contrastStatus(),
        contrastRatio: (fg, bg) => bind.contrastRatio(fg, bg),
        contrastLevel: ratio => bind.contrastLevel(ratio),
        csvToBatchValues: text => bind.csvToBatchValues(text),
        parseCsvRows: (text, delimiter) => bind.parseCsvRows(text, delimiter),
        detectCsvDelimiter: text => bind.detectCsvDelimiter(text),
        batchOutput: format => bind.batchOutput(format),
        canvasToPdfBlob: (canvas, mm) => bind.canvasToPdfBlob(canvas, mm),
        sheetLayout: count => bind.sheetLayout(count),
        sheetPages: lines => bind.sheetPages(lines),
        buildQRVectorPDF: (qr, mm, style, logo) => bind.buildQRVectorPDF(qr, mm, style, logo),
        buildBatchSheetVectorPDF: (lines, style, ecLevel) => bind.buildBatchSheetVectorPDF(lines, style, ecLevel),
        renderQRCanvas: (qr, size) => bind.renderQRCanvas(qr, size),
        codeFile: (format, mm) => bind.codeFile(format, mm),
        formProblems: () => bind.formProblems(),
        buildVCard: values => bind.buildVCard(values),
        vcardExample: () => bind.vcardExample(),
        updatePrintSizeHint: () => bind.updatePrintSizeHint(),
        scheduleScanCheck: text => bind.scheduleScanCheck(text),
        drawCode: () => bind.drawCode(),
        toastText: () => (document.getElementById('toastContainer').children.at(-1) || {}).textContent || '',
        printWarning: (...args) => bind.printWarning(...args),
        printWarningText: (...args) => bind.printWarningText(...args),
        updatePrintWarning: () => bind.updatePrintWarning(),
        schedulePrintWarning: () => bind.schedulePrintWarning()
    };

    return api;
}

module.exports = { loadApp, APP_FILE, qrcode, jsQR };
