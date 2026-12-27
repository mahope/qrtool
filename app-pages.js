'use strict';

// The pages the iOS and Android app opens: help, about, privacy, cookies, terms and deleting the account,
// without menu, footer, scripts, prices or links to anything that sells. The stores
// do not let an app lead to a purchase outside them. build.js writes them to
// dist/app/ from the <main> of the ordinary pages, so each text is kept in one place.
//
// - A link to a page in the list goes to the app's edition of it.
// - Any other link becomes plain text, so a new link can never lead to a sale. In a
//   <p class="note sources"> the address is written after it, so the source can be found.
// - What only makes sense on the site is put between <!-- web:only --> and
//   <!-- /web:only --> in the ordinary page and left out here.
// - What only is true of the app is put in the ordinary page as one comment,
//   <!-- app:only ... -->, so browsers do not show it there, and is unfolded here.
//   The app and the site keep different things: do not describe one on the other's page.

const fs = require('fs');
const path = require('path');

const SITE = 'https://qrtool.dk';

const SOURCES = [
    'guides/index.html', 'guides/sikre-qr-koder.html', 'guides/kan-en-qr-kode-udloebe.html', 'guides/qr-koder-til-restauranter.html', 'guides/qr-koder-til-events.html', 'guides/visitkort-med-qr-kode.html',
    'om-qr-tool.html', 'privatlivspolitik.html', 'cookiepolitik.html', 'vilkaar.html', 'slet-konto.html',
    'en/guides/index.html', 'en/guides/qr-code-safety.html', 'en/guides/do-qr-codes-expire.html', 'en/guides/qr-codes-for-restaurants.html', 'en/guides/qr-codes-for-events.html', 'en/guides/business-cards-with-qr-code.html',
    'en/about.html', 'en/privacy-policy.html', 'en/cookie-policy.html', 'en/terms.html', 'en/delete-account.html'
];

// Where Stripe's customer portal sends an app user back to (service/api.js).
const DONE = {
    'faerdig.html': { lang: 'da', title: 'Gå tilbage til appen', text: 'Du kan lukke siden og åbne QR Tool igen. Har du ændret noget, kan der gå et øjeblik, før det står i appen.' },
    'en/done.html': { lang: 'en', title: 'Go back to the app', text: 'You can close this page and open QR Tool again. If you changed something, it can take a moment before the app shows it.' }
};

const urlOf = file => '/' + file.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '');
const KEPT = new Map(SOURCES.map(file => [urlOf(file), `/app${urlOf(file)}`]));
// These forms are on the service, whose pages have the menu with prices.
const REPLACED = { 'https://konto.qrtool.dk/anmeld': 'mailto:kontakt@mahope.dk', 'https://konto.qrtool.dk/fortryd': 'mailto:kontakt@mahope.dk' };

function linkFor(href) {
    if (/^(#|mailto:|tel:)/.test(href)) return href;
    const [, address, rest] = /^([^?#]*)(.*)$/.exec(href);
    if (REPLACED[address]) return REPLACED[address];
    return KEPT.has(address) ? KEPT.get(address) + rest : null;
}

function adaptMain(main, file) {
    const marks = main.match(/<!-- \/?web:only -->/g) || [];
    if (marks.length % 2 || marks.some((mark, i) => mark.includes('/') !== (i % 2 === 1))) throw new Error(`${file}: a web:only region is not closed`);
    return main
        .replace(/<!-- web:only -->[\s\S]*?<!-- \/web:only -->/g, '')
        .replace(/<!-- app:only\s+([\s\S]*?)\s*-->/g, '$1')
        // "Front page / Guides / Events" starts at Guides here, and a trail without links says nothing.
        .replace(/(<nav class="breadcrumb"[^>]*>)<a href="\/(?:en\/)?">[^<]*<\/a> \/ /, '$1')
        .replace(/<nav class="breadcrumb"[^>]*>(?:(?!<a )[\s\S])*?<\/nav>/, '')
        .replace(/<p class="note sources">[\s\S]*?<\/p>/g, sources => sources.replace(/<a href="(https:\/\/[^"]+)">([^<]*)<\/a>/g, '$2 ($1)'))
        .replace(/<a\s([^>]*)>([\s\S]*?)<\/a>/g, (whole, attributes, content) => {
            const href = /(?:^|\s)href="([^"]*)"/.exec(attributes)?.[1] ?? '';
            const target = linkFor(href);
            // Cloudflare hides an address that is not between these (docs/dynamic-codes.md).
            if (target && target !== href && target.startsWith('mailto:')) return `<!--email_off--><a href="${target}">${content}</a><!--/email_off-->`;
            if (target) return `<a href="${target}">${content}</a>`;
            if (/\bbtn\b/.test(attributes)) throw new Error(`${file}: the button to ${href} cannot be in the app, put web:only around it`);
            return content;
        })
        .replace(/\n(?:[ \t]*\n)+/g, '\n\n');
}

function page({ lang, title, canonical, stylesheet, main }) {
    return `<!doctype html>
<html lang="${lang}">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
    <meta name="robots" content="noindex">${canonical ? `\n    <link rel="canonical" href="${canonical}">` : ''}
    <link rel="icon" type="image/svg+xml" href="/icon.svg">
    <meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#0b0d0f" media="(prefers-color-scheme: dark)">
    <link rel="preload" href="/fonts/schibsted-grotesk-latin.woff2" as="font" type="font/woff2" crossorigin>
    <link rel="stylesheet" href="/${stylesheet}">
</head>
<body>
    ${main}
</body>
</html>
`;
}

function render(html, file) {
    const main = /<main[\s>][\s\S]*<\/main>/.exec(html)?.[0];
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1];
    const stylesheet = /<link rel="stylesheet" href="\/?(style\.css[^"]*)"/.exec(html)?.[1];
    if (!main || !title || !stylesheet) throw new Error(`${file}: no <main>, <title> or stylesheet`);
    return page({ lang: file.startsWith('en/') ? 'en' : 'da', title, stylesheet, canonical: SITE + urlOf(file), main: adaptMain(main, file) });
}

function writeAppPages(root, dist) {
    const write = (file, html) => {
        const out = path.join(dist, 'app', file);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, html);
    };
    for (const file of SOURCES) write(file, render(fs.readFileSync(path.join(root, file), 'utf8'), file));
    for (const [file, { lang, title, text }] of Object.entries(DONE)) {
        const main = `<main id="main-content" class="wrap reading">
        <div class="page-head">
            <h1>${title}</h1>
            <p class="lead">${text}</p>
        </div>
    </main>`;
        write(file, page({ lang, title: `${title} | QR Tool`, stylesheet: 'style.css?v=8', main }));
    }
}

module.exports = { DONE, SOURCES, render, urlOf, writeAppPages };
