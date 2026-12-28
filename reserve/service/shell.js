'use strict';

// Top menu and footer. They follow the site's own, so a visitor sees one product.
// The service's image does not hold the site's files, so the addresses are repeated here.
const { html, raw } = require('./html');
const { translator } = require('./strings');

const MARK = raw('<svg viewBox="0 0 28 28" width="22" height="22" aria-hidden="true"><rect width="28" height="28" fill="#ffe14d"/><g fill="#0d0f12"><path d="M4 4h8v8H4zm2 2v4h4V6zM16 4h8v8h-8zm2 2v4h4V6zM4 16h8v8H4zm2 2v4h4v-4z" fill-rule="evenodd"/><path d="M16 16h3v3h-3zM21 16h3v3h-3zM16 21h3v3h-3zM21 21h3v3h-3z"/></g></svg>');

const PATHS = {
    da: {
        home: '/', scan: '/scan-qr-kode', pricing: '/priser', guides: '/guides/', text: '/tekst-qr-kode', wifi: '/wifi-qr-kode', vcard: '/vcard-qr-kode',
        email: '/email-qr-kode', sms: '/sms-qr-kode', calendar: '/kalender-qr-kode', restaurants: '/guides/qr-koder-til-restauranter', events: '/guides/qr-koder-til-events',
        cards: '/guides/visitkort-med-qr-kode', about: '/om-qr-tool', terms: '/vilkaar', privacy: '/privatlivspolitik', cookies: '/cookiepolitik'
    },
    en: {
        home: '/en/', scan: '/en/scan-qr-code', pricing: '/en/pricing', guides: '/en/guides/', text: '/en/text-qr-code', wifi: '/en/wifi-qr-code', vcard: '/en/vcard-qr-code',
        email: '/en/email-qr-code', sms: '/en/sms-qr-code', calendar: '/en/calendar-qr-code', restaurants: '/en/guides/qr-codes-for-restaurants', events: '/en/guides/qr-codes-for-events',
        cards: '/en/guides/business-cards-with-qr-code', about: '/en/about', terms: '/en/terms', privacy: '/en/privacy-policy', cookies: '/en/cookie-policy'
    }
};

function createShell(config) {
    const siteUrl = (lang, page) => config.siteUrl + PATHS[lang][page];

    // On small screens the menu is a popover, which needs no script.
    function header(lang, { account, current, switchLang }) {
        const t = translator(lang);
        const other = lang === 'da' ? 'en' : 'da';
        const here = name => current === name && raw(' aria-current="page"');
        return html`<header class="topbar"><div class="wrap">
<a class="logo" href="${siteUrl(lang, 'home')}" aria-label="${t('home')}">${MARK}QR Tool</a>
<button type="button" class="menu-toggle" popovertarget="siteMenu">${t('menu')}</button>
<div class="site-menu" id="siteMenu" popover>
<nav class="site-nav" aria-label="${t('navMain')}">
<a href="${siteUrl(lang, 'home')}">${t('navMake')}</a>
<a href="${siteUrl(lang, 'scan')}">${t('navScan')}</a>
<a href="${siteUrl(lang, 'pricing')}">${t('navDynamic')}</a>
<a href="${siteUrl(lang, 'guides')}">${t('navGuides')}</a>
</nav>
<div class="site-tools">
${switchLang && html`<a href="${switchLang}" lang="${other}">${t('otherLang')}</a>`}
${account ? html`<form method="post" action="/konto/sprog"><button name="lang" value="${other}" lang="${other}">${t('otherLang')}</button></form>
<a href="/konto"${here('account')}>${t('account')}</a>
<form method="post" action="/logud"><button>${t('logout')}</button></form>`
        : html`<a href="${config.baseUrl}/?lang=${lang}"${here('login')}>${t('login')}</a>`}
</div>
</div>
</div></header>`;
    }

    function footer(lang) {
        const t = translator(lang);
        const columns = [
            [t('navMake'), [['text', t('footText')], ['wifi', 'WiFi'], ['vcard', t('footVcard')], ['email', t('footEmail')], ['sms', 'SMS'], ['calendar', t('footCalendar')]]],
            [t('navGuides'), [['guides', t('footAllGuides')], ['restaurants', t('footRestaurants')], ['events', 'Events'], ['cards', t('footCards')]]],
            ['QR Tool', [['scan', t('navScan')], ['pricing', t('footPricing')], ['about', t('footAbout')], ['terms', t('footTerms')], ['privacy', t('privacy')], ['cookies', t('footCookies')],
                [`${config.baseUrl}/fortryd?lang=${lang}`, t('withdraw')], [`${config.baseUrl}/anmeld?lang=${lang}`, t('report')]]],
            [t('footTools'), [['https://levetidsberegner.dk', 'Levetidsberegner.dk'], ['https://pakkeliste.com', 'Pakkeliste.com']]]
        ];
        const link = ([to, label]) => html`<li><a href="${PATHS[lang][to] ? siteUrl(lang, to) : to}">${label}</a></li>`;
        return html`<footer class="footer"><div class="wrap">
<div class="footer-links">${columns.map(([title, links]) => html`<div><p class="footer-title">${title}</p><ul>${links.map(link)}</ul></div>`)}</div>
<p class="footer-note">${t('footMade')} <a href="https://mahoje.dk">Mahoje</a></p>
</div></footer>`;
    }

    function page({ lang, title, body, account = false, current = null, bleed = false, switchLang = null }) {
        const t = translator(lang);
        return html`<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | QR Tool</title>
<meta name="robots" content="noindex">
<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0b0d0f" media="(prefers-color-scheme: dark)">
<link rel="icon" type="image/svg+xml" href="/static/icon.svg">
<link rel="preload" href="/static/schibsted-grotesk-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/static/service.css">
</head>
<body>
<!--email_off-->
<a class="skip-link" href="#main">${t('skip')}</a>
${header(lang, { account, current, switchLang })}
<main id="main" tabindex="-1"${!bleed && raw(' class="wrap"')}>
${body}
</main>
${footer(lang)}
<!--/email_off-->
</body>
</html>`.toString();
    }

    return { page, siteUrl };
}

module.exports = { PATHS, createShell };
