#!/usr/bin/env node
const { buildSync } = require('esbuild');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');

// Clean dist
if (fs.existsSync(DIST)) fs.rmSync(DIST, { recursive: true });
fs.mkdirSync(DIST, { recursive: true });

// Files/dirs to copy to dist
const copyItems = [
    'index.html', 'offline.html', 'wifi-qr-kode.html', 'om-qr-tool.html', 'privatlivspolitik.html',
    'cookiepolitik.html', '404.html', 'vcard-qr-kode.html', 'email-qr-kode.html',
    'sms-qr-kode.html', 'kalender-qr-kode.html', 'tekst-qr-kode.html',
    'scan-qr-kode.html', 'priser.html', 'vilkaar.html', 'slet-konto.html',
    'style.css', 'app.js', 'sw.js',
    'sitemap.xml', 'robots.txt', 'manifest.json', 'icon.svg', 'icon-maskable.svg', 'ads.txt',
    '.htaccess',
    'og-image.png', 'og-image-en.png',
    'og-image-wifi.png', 'og-image-wifi-en.png',
    'og-image-vcard.png', 'og-image-vcard-en.png',
    'og-image-kalender.png', 'og-image-kalender-en.png',
    'og-image-sms.png', 'og-image-sms-en.png',
    'og-image-email.png', 'og-image-email-en.png',
    'og-image-tekst.png', 'og-image-tekst-en.png',
    'lib', 'guides', 'en', 'fonts'
];

function copyRecursive(src, dest) {
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true });
        for (const item of fs.readdirSync(src)) {
            copyRecursive(path.join(src, item), path.join(dest, item));
        }
    } else {
        fs.copyFileSync(src, dest);
    }
}

// Copy all items
for (const item of copyItems) {
    const src = path.join(ROOT, item);
    if (fs.existsSync(src)) {
        copyRecursive(src, path.join(DIST, item));
    }
}

// Written before the stamping below, so these pages get the cache-busting token too.
require('./app-pages').writeAppPages(ROOT, DIST);

// Minify the first-party CSS/JS in place (jszip and jsQR are already minified).
// One in-process esbuild call: starting `npx esbuild` per file took most of the build.
const minifyItems = ['style.css', 'app.js', 'sw.js', 'lib/qrcode.js', 'lib/site.js', 'lib/qr-scan.js', 'lib/qr-check.js'];
console.log(`Minifying ${minifyItems.join(', ')}...`);
buildSync({
    entryPoints: minifyItems.map((item) => path.join(DIST, item)),
    outdir: DIST,
    outbase: DIST,
    minify: true,
    allowOverwrite: true,
    logLevel: 'info'
});

// Cache-busting: derive a token from the built asset contents and stamp it on
// every reference. Cloudflare caches .js/.css per URL for 7 days, so without a
// new token a deploy keeps serving the previous file.
const { computeVersion, applyVersion } = require('./build-version');
const VERSION = computeVersion(DIST);
console.log(`Stamping cache-busting token ?v=${VERSION}...`);

function stampHtml(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            stampHtml(full);
        } else if (entry.name.endsWith('.html')) {
            fs.writeFileSync(full, applyVersion(fs.readFileSync(full, 'utf8'), VERSION));
        }
    }
}
stampHtml(DIST);

const swPath = path.join(DIST, 'sw.js');
let sw = applyVersion(fs.readFileSync(swPath, 'utf8'), VERSION);
sw = sw.replace(/CACHE_NAME\s*=\s*["'][^"']*["']/, `CACHE_NAME="qrtool-${VERSION}"`);
fs.writeFileSync(swPath, sw);

console.log('Build complete! Output in dist/');
