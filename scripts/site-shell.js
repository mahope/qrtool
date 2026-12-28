#!/usr/bin/env node
'use strict';

// The parts every page shares: top menu, footer and the generator tool.
// The HTML files in the repo are complete static pages. This script writes the
// shared parts into the regions between <!-- shell:NAME --> and
// <!-- /shell:NAME -->, so a change is made here once and not in every file.
//
//   node scripts/site-shell.js          write the regions
//   node scripts/site-shell.js --check  fail if a page is out of date

const fs = require('fs');
const path = require('path');
const qrcode = require('../lib/qrcode.js');

const ROOT = path.join(__dirname, '..');

// Danish and English page for each subject, and the menu item it belongs to.
const PAGES = [
    { da: 'index.html', en: 'en/index.html', nav: 'make', tool: 'home' },
    { da: 'tekst-qr-kode.html', en: 'en/text-qr-code.html', nav: 'make', tool: 'text' },
    { da: 'wifi-qr-kode.html', en: 'en/wifi-qr-code.html', nav: 'make', tool: 'wifi' },
    { da: 'vcard-qr-kode.html', en: 'en/vcard-qr-code.html', nav: 'make', tool: 'vcard' },
    { da: 'email-qr-kode.html', en: 'en/email-qr-code.html', nav: 'make', tool: 'email' },
    { da: 'sms-qr-kode.html', en: 'en/sms-qr-code.html', nav: 'make', tool: 'sms' },
    { da: 'kalender-qr-kode.html', en: 'en/calendar-qr-code.html', nav: 'make', tool: 'calendar' },
    { da: 'scan-qr-kode.html', en: 'en/scan-qr-code.html', nav: 'scan' },
    { da: 'priser.html', en: 'en/pricing.html', nav: 'dynamic' },
    { da: 'guides/index.html', en: 'en/guides/index.html', nav: 'guides' },
    { da: 'guides/qr-koder-til-restauranter.html', en: 'en/guides/qr-codes-for-restaurants.html', nav: 'guides', section: true },
    { da: 'guides/qr-koder-til-events.html', en: 'en/guides/qr-codes-for-events.html', nav: 'guides', section: true },
    { da: 'guides/visitkort-med-qr-kode.html', en: 'en/guides/business-cards-with-qr-code.html', nav: 'guides', section: true },
    { da: 'guides/sikre-qr-koder.html', en: 'en/guides/qr-code-safety.html', nav: 'guides', section: true },
    { da: 'guides/kan-en-qr-kode-udloebe.html', en: 'en/guides/do-qr-codes-expire.html', nav: 'guides', section: true },
    { da: 'om-qr-tool.html', en: 'en/about.html' },
    { da: 'privatlivspolitik.html', en: 'en/privacy-policy.html' },
    { da: 'cookiepolitik.html', en: 'en/cookie-policy.html' },
    { da: 'vilkaar.html', en: 'en/terms.html' },
    { da: 'slet-konto.html', en: 'en/delete-account.html' },
    { da: '404.html' }
];

function url(file) {
    return '/' + file.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '');
}

const URLS = {
    da: { home: '/', scan: '/scan-qr-kode', dynamic: '/priser', guides: '/guides/', text: '/tekst-qr-kode', wifi: '/wifi-qr-kode', vcard: '/vcard-qr-kode', email: '/email-qr-kode', sms: '/sms-qr-kode', calendar: '/kalender-qr-kode', login: 'https://konto.qrtool.dk/?lang=da' },
    en: { home: '/en/', scan: '/en/scan-qr-code', dynamic: '/en/pricing', guides: '/en/guides/', text: '/en/text-qr-code', wifi: '/en/wifi-qr-code', vcard: '/en/vcard-qr-code', email: '/en/email-qr-code', sms: '/en/sms-qr-code', calendar: '/en/calendar-qr-code', login: 'https://konto.qrtool.dk/?lang=en' }
};

const MARK = '<svg viewBox="0 0 28 28" aria-hidden="true"><rect width="28" height="28" fill="#ffe14d"/><g fill="#0d0f12"><path d="M4 4h8v8H4zm2 2v4h4V6zM16 4h8v8h-8zm2 2v4h4V6zM4 16h8v8H4zm2 2v4h4v-4z" fill-rule="evenodd"/><path d="M16 16h3v3h-3zM21 16h3v3h-3zM16 21h3v3h-3zM21 21h3v3h-3z"/></g></svg>';

function icon(d) {
    return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
}

function indent(html, spaces) {
    const pad = ' '.repeat(spaces);
    return html.trim().split('\n').map(line => (line.trim() ? pad + line : '')).join('\n');
}

// ---------------------------------------------------------------- top menu

// Saved display choices are applied before the first paint, so the page never
// flashes in the wrong theme. lib/site.js owns the controls.
const DISPLAY_SCRIPT = '<script>(function (d) { try { var t = localStorage.getItem(\'theme\'), s = localStorage.getItem(\'fontSize\'); if (t === \'light\' || t === \'dark\') d.setAttribute(\'data-theme\', t); if (s === \'large\' || s === \'x-large\') d.setAttribute(\'data-font-size\', s); if (localStorage.getItem(\'contrast\') === \'high\') d.setAttribute(\'data-contrast\', \'high\'); } catch (e) { /* storage is blocked: use the defaults */ } })(document.documentElement);</script>';

function header(lang, page) {
    const x = (da, en) => (lang === 'da' ? da : en);
    const u = URLS[lang];
    const items = [
        ['make', u.home, x('Lav en kode', 'Make a code')],
        ['scan', u.scan, x('Scan en kode', 'Scan a code')],
        ['dynamic', u.dynamic, x('Dynamiske koder', 'Dynamic codes')],
        ['guides', u.guides, 'Guides']
    ];
    const isPage = !page.section && !(page.tool && page.tool !== 'home');
    const links = items.map(([key, href, label]) => {
        const current = page.nav === key ? ` aria-current="${isPage ? 'page' : 'true'}"` : '';
        return `<a href="${href}"${current}>${label}</a>`;
    }).join('\n                    ');
    const other = lang === 'da' ? 'en' : 'da';
    const otherHref = page[other] ? url(page[other]) : URLS[other].home;
    const language = lang === 'da'
        ? `<a id="langSwitcher" href="${otherHref}" lang="en" hreflang="en">English</a>`
        : `<a id="langSwitcher" href="${otherHref}" lang="da" hreflang="da">Dansk</a>`;

    return `
    <a href="#main-content" class="skip-link">${x('Spring til indhold', 'Skip to content')}</a>
    ${DISPLAY_SCRIPT}
    <header class="topbar">
        <div class="wrap">
            <div class="logo"><a href="${u.home}" aria-label="${x('QR Tool, forside', 'QR Tool, front page')}">${MARK}QR Tool</a></div>
            <button type="button" id="menuToggle" class="menu-toggle" aria-expanded="false" aria-controls="siteMenu">Menu</button>
            <div class="site-menu" id="siteMenu">
                <nav class="site-nav" aria-label="${x('Hovedmenu', 'Main menu')}">
                    ${links}
                </nav>
                <div class="site-tools">
                    <button type="button" id="themeToggle"><span class="to-dark">${x('Mørk', 'Dark')}</span><span class="to-light">${x('Lys', 'Light')}</span><span class="visually-hidden"> ${x('baggrund', 'background')}</span></button>
                    <details class="view-menu" id="viewMenu">
                        <summary>${x('Visning', 'Display')}</summary>
                        <div class="view-panel">
                            <div class="view-row" role="group" aria-labelledby="viewSizeLabel">
                                <span id="viewSizeLabel">${x('Tekststørrelse', 'Text size')}</span>
                                <div class="segmented">
                                    <button type="button" data-font-size-option="" aria-pressed="true">${x('Normal', 'Normal')}</button>
                                    <button type="button" data-font-size-option="large" aria-pressed="false">${x('Stor', 'Large')}</button>
                                    <button type="button" data-font-size-option="x-large" aria-pressed="false">${x('Størst', 'Largest')}</button>
                                </div>
                            </div>
                            <div class="view-row" role="group" aria-labelledby="viewContrastLabel">
                                <span id="viewContrastLabel">${x('Kontrast', 'Contrast')}</span>
                                <div class="segmented">
                                    <button type="button" data-contrast-option="" aria-pressed="true">${x('Normal', 'Normal')}</button>
                                    <button type="button" data-contrast-option="high" aria-pressed="false">${x('Høj', 'High')}</button>
                                </div>
                            </div>
                        </div>
                    </details>
                    ${language}
                    <a href="${u.login}">${x('Log ind', 'Log in')}</a>
                </div>
            </div>
        </div>
    </header>`;
}

// ------------------------------------------------------------------ footer

function footer(lang) {
    const x = (da, en) => (lang === 'da' ? da : en);
    const u = URLS[lang];
    const g = lang === 'da'
        ? ['/guides/qr-koder-til-restauranter', '/guides/qr-koder-til-events', '/guides/visitkort-med-qr-kode']
        : ['/en/guides/qr-codes-for-restaurants', '/en/guides/qr-codes-for-events', '/en/guides/business-cards-with-qr-code'];
    const columns = [
        [x('Lav en kode', 'Make a code'), [
            [u.text, x('Link og tekst', 'Link and text')], [u.wifi, 'WiFi'], [u.vcard, x('Visitkort', 'Business card')],
            [u.email, x('E-mail', 'Email')], [u.sms, 'SMS'], [u.calendar, x('Kalender', 'Calendar')]
        ]],
        ['Guides', [
            [u.guides, x('Alle guides', 'All guides')], [g[0], x('Restauranter', 'Restaurants')], [g[1], 'Events'], [g[2], x('Visitkort med QR-kode', 'Business cards with a QR code')]
        ]],
        ['QR Tool', [
            [u.scan, x('Scan en kode', 'Scan a code')], [u.dynamic, x('Dynamiske koder og priser', 'Dynamic codes and pricing')],
            [x('/om-qr-tool', '/en/about'), x('Om QR Tool', 'About QR Tool')],
            [x('/vilkaar', '/en/terms'), x('Vilkår', 'Terms')],
            [x('/privatlivspolitik', '/en/privacy-policy'), x('Privatlivspolitik', 'Privacy policy')],
            [x('/cookiepolitik', '/en/cookie-policy'), x('Cookiepolitik', 'Cookie policy')],
            [`https://konto.qrtool.dk/fortryd?lang=${lang}`, x('Fortryd aftale', 'Withdraw from contract here')]
        ]],
        [x('Andre værktøjer', 'Other tools'), [
            ['https://levetidsberegner.dk', 'Levetidsberegner.dk'], ['https://pakkeliste.com', 'Pakkeliste.com']
        ]]
    ];
    const link = ([href, label]) => `<li><a href="${href}"${href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${label}</a></li>`;
    return `
    <footer class="footer">
        <div class="wrap">
            <div class="footer-links">
${columns.map(([title, links]) => `                <div>
                    <p class="footer-title">${title}</p>
                    <ul>
${links.map(item => '                        ' + link(item)).join('\n')}
                    </ul>
                </div>`).join('\n')}
            </div>
            <p class="footer-note">${x('Lavet i Danmark af', 'Made in Denmark by')} <a href="https://mahoje.dk" target="_blank" rel="noopener">Mahoje</a></p>
        </div>
    </footer>`;
}

// -------------------------------------------------------------------- tool

const TYPES = [
    ['text', 'Link', 'Link', 'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1'],
    ['wifi', 'WiFi', 'WiFi', 'M2 9a15 15 0 0 1 20 0M5 13a10 10 0 0 1 14 0M8.5 16.5a5 5 0 0 1 7 0M12 20h.01'],
    ['vcard', 'Visitkort', 'Business card', 'M3 5h18v14H3zM7 10h4M7 14h7'],
    ['email', 'E-mail', 'Email', 'M3 5h18v14H3zM3 6l9 7 9-7'],
    ['sms', 'SMS', 'SMS', 'M4 4h16v12H9l-5 4z'],
    ['calendar', 'Kalender', 'Calendar', 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4'],
    ['geo', 'Sted', 'Place', 'M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 7.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z'],
    ['payment', 'Betaling', 'Payment', 'M3 6h18v12H3zM3 10h18M7 15h3'],
    ['social', 'Sociale medier', 'Social media', 'M6 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 3a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM18 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM8.7 10.7l6.6-3.4M8.7 13.3l6.6 3.4'],
    ['app', 'App', 'App', 'M7 3h10v18H7zM11 18h2'],
    ['phone', 'Opkald', 'Phone call', 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1z'],
    ['review', 'Anmeldelse', 'Review', 'M12 4l2.5 5.2 5.5.7-4 3.9 1 5.7-5-2.8-5 2.8 1-5.7-4-3.9 5.5-.7z']
];
const MAIN_TYPES = 6;

const RAW = 'autocapitalize="none" autocorrect="off" spellcheck="false"';

// One field: [id, label, attributes, options]. `half` puts two on a row.
function field(id, label, attrs, { tag = 'input', half = false, error = false, options, className = '' } = {}) {
    const classes = ['form-group', half ? 'half' : '', className].filter(Boolean).join(' ');
    let control;
    if (tag === 'textarea') control = `<textarea id="${id}" ${attrs}></textarea>`;
    else if (tag === 'select') control = `<select id="${id}"${attrs ? ' ' + attrs : ''}>${options.map(([value, text]) => `<option value="${value}">${text}</option>`).join('')}</select>`;
    else control = `<input id="${id}" ${attrs}>`;
    return `<div class="${classes}">
    <label for="${id}">${label}</label>
    ${control}${error ? `\n    <span class="field-error" id="${id}Error"></span>` : ''}
</div>`;
}

function typeFields(type, lang) {
    const x = (da, en) => (lang === 'da' ? da : en);
    const phone = x('+45 12 34 56 78', '+1 555 123 4567');
    const optional = x(' (valgfrit)', ' (optional)');
    const mail = `type="email" ${RAW} inputmode="email"`;
    switch (type) {
        case 'text': return [
            field('qrText', x('Hvad skal koden åbne?', 'What should the code open?'), `rows="1" placeholder="${x('https://ditsted.dk eller en tekst', 'https://yoursite.com or a text')}" ${RAW}`, { tag: 'textarea', error: true, className: 'big' })
        ];
        case 'wifi': return [
            field('wifiSSID', x('Netværkets navn (SSID)', 'Network name (SSID)'), `type="text" placeholder="${x('Mit netværk', 'My network')}" ${RAW} autocomplete="off" enterkeyhint="next"`, { half: true, error: true }),
            field('wifiPassword', x('Adgangskode', 'Password'), `type="text" ${RAW} autocomplete="off" enterkeyhint="done"`, { half: true }),
            field('wifiEncryption', x('Kryptering', 'Encryption'), '', { tag: 'select', half: true, options: [['WPA', 'WPA/WPA2'], ['WEP', 'WEP'], ['nopass', x('Ingen (åbent netværk)', 'None (open network)')]] }),
            `<div class="form-group half checkbox-group">
    <label><input type="checkbox" id="wifiHidden"> <span>${x('Netværket er skjult', 'The network is hidden')}</span></label>
</div>`
        ];
        case 'vcard': return [
            field('vcardFirstName', x('Fornavn', 'First name'), `type="text" placeholder="${x('Anders', 'John')}" autocomplete="given-name" enterkeyhint="next"`, { half: true, error: true }),
            field('vcardLastName', x('Efternavn', 'Last name'), `type="text" placeholder="${x('Andersen', 'Smith')}" autocomplete="family-name" enterkeyhint="next"`, { half: true }),
            field('vcardOrg', x('Virksomhed', 'Company'), `type="text" placeholder="${x('Firma A/S', 'Company Inc.')}" autocomplete="organization" enterkeyhint="next"`, { half: true }),
            field('vcardTitle', x('Titel', 'Job title'), `type="text" placeholder="${x('Marketingchef', 'Marketing manager')}" autocomplete="organization-title" enterkeyhint="next"`, { half: true }),
            field('vcardPhone', x('Telefon', 'Phone'), `type="tel" placeholder="${phone}" autocomplete="tel" inputmode="tel" enterkeyhint="next"`, { half: true }),
            field('vcardEmail', x('E-mail', 'Email'), `${mail} placeholder="${x('anders@firma.dk', 'john@company.com')}" autocomplete="email" enterkeyhint="next"`, { half: true, error: true }),
            field('vcardWebsite', x('Hjemmeside', 'Website'), `type="url" placeholder="${x('https://firma.dk', 'https://company.com')}" autocomplete="url" ${RAW} inputmode="url" enterkeyhint="next"`, { half: true, error: true }),
            field('vcardAddress', x('Adresse', 'Address'), `type="text" placeholder="${x('Eksempelvej 1, 1234 Byen', '123 Main Street, New York')}" autocomplete="address-line1" enterkeyhint="done"`, { half: true })
        ];
        case 'email': return [
            field('emailTo', x('Modtagerens e-mail', 'Recipient’s email'), `${mail} placeholder="${x('modtager@example.com', 'recipient@example.com')}" enterkeyhint="next"`, { half: true, error: true }),
            field('emailSubject', x('Emne', 'Subject'), `type="text" placeholder="${x('Spørgsmål til jer', 'A question for you')}" enterkeyhint="next"`, { half: true }),
            field('emailBody', x('Besked', 'Message'), `rows="3" placeholder="${x('Skriv beskeden her', 'Write the message here')}"`, { tag: 'textarea' })
        ];
        case 'sms': return [
            field('smsPhone', x('Telefonnummer', 'Phone number'), `type="tel" placeholder="${phone}" inputmode="tel" enterkeyhint="next"`, { error: true }),
            field('smsMessage', x('Besked', 'Message'), `rows="3" placeholder="${x('Skriv beskeden her', 'Write the message here')}"`, { tag: 'textarea' })
        ];
        case 'calendar': return [
            field('calTitle', x('Hvad sker der?', 'What is happening?'), `type="text" placeholder="${x('Sommerfest', 'Summer party')}" enterkeyhint="next"`, { half: true, error: true }),
            field('calLocation', x('Sted', 'Place'), `type="text" placeholder="${x('Rådhuspladsen, København', 'Times Square, New York')}" enterkeyhint="next"`, { half: true }),
            field('calStart', x('Starter', 'Starts'), 'type="datetime-local"', { half: true, error: true }),
            field('calEnd', x('Slutter', 'Ends'), 'type="datetime-local"', { half: true, error: true }),
            field('calDescription', x('Beskrivelse', 'Description'), `rows="2" placeholder="${x('Praktiske oplysninger', 'Practical details')}"`, { tag: 'textarea' })
        ];
        case 'geo': return [
            field('geoLat', x('Breddegrad', 'Latitude'), `type="number" placeholder="${x('55.6761', '40.7128')}" step="any" min="-90" max="90"`, { half: true, error: true }),
            field('geoLng', x('Længdegrad', 'Longitude'), `type="number" placeholder="${x('12.5683', '-74.0060')}" step="any" min="-180" max="180"`, { half: true, error: true }),
            field('geoLabel', x('Navn på stedet', 'Name of the place') + optional, `type="text" placeholder="${x('Rådhuspladsen, København', 'Times Square, New York')}" enterkeyhint="done"`, { half: true }),
            `<div class="form-group half align-end"><button type="button" id="geoLocateBtn" class="btn btn-secondary">${x('Brug min placering', 'Use my location')}</button></div>`
        ];
        case 'payment': return [
            field('paymentType', x('Betal med', 'Pay with'), '', { tag: 'select', options: [['paypal', 'PayPal.me'], ['mobilepay', 'MobilePay']] }),
            `<div id="paypalFields" class="fields">
${indent([
        field('paypalUsername', x('Brugernavn på PayPal.me', 'PayPal.me username'), `type="text" placeholder="${x('ditbrugernavn', 'yourusername')}" ${RAW} enterkeyhint="next"`, { half: true, error: true }),
        field('paypalAmount', x('Beløb', 'Amount') + optional, `type="text" placeholder="${x('99,50', '99.50')}" inputmode="decimal" autocomplete="off" enterkeyhint="next"`, { half: true, error: true })
    ].join('\n'), 4)}
</div>`,
            `<div id="mobilepayFields" class="fields" hidden>
${indent([
        field('mobilepayPhone', x('Virksomhedens MobilePay-nummer', 'MobilePay number of the business'), 'type="tel" placeholder="12345" inputmode="tel" enterkeyhint="next"', { half: true, error: true }),
        field('mobilepayAmount', x('Beløb', 'Amount') + optional, `type="text" placeholder="${x('99,50', '99.50')}" inputmode="decimal" autocomplete="off" enterkeyhint="next"`, { half: true, error: true }),
        field('mobilepayComment', x('Kommentar', 'Comment') + optional, `type="text" placeholder="${x('Kaffe og kage', 'Coffee and cake')}" maxlength="25" enterkeyhint="done"`),
        `<p class="field-hint">${x('Til virksomheder og foreninger med et MobilePay-nummer på 5 eller 6 cifre. Koden skal scannes med telefonens kamera, ikke i MobilePay-appen. Prøv den, før du trykker den. Er du privat, så brug din egen QR-kode i MobilePay-appen.', 'For businesses and associations with a MobilePay number of 5 or 6 digits. The code has to be scanned with the phone’s camera, not in the MobilePay app. Try it before you print it. For private payments, use your own QR code in the MobilePay app.')}</p>`
    ].join('\n'), 4)}
</div>`
        ];
        case 'social': return [
            field('socialPlatform', x('Tjeneste', 'Service'), '', { tag: 'select', half: true, options: [['instagram', 'Instagram'], ['facebook', 'Facebook'], ['whatsapp', 'WhatsApp'], ['linkedin', 'LinkedIn'], ['tiktok', 'TikTok'], ['youtube', 'YouTube'], ['x', 'X (Twitter)'], ['snapchat', 'Snapchat'], ['github', 'GitHub']] }),
            field('socialUsername', x('Brugernavn', 'Username'), `type="text" placeholder="${x('ditbrugernavn', 'yourusername')}" ${RAW} enterkeyhint="done"`, { half: true, error: true }),
            '<p class="field-hint" id="socialPreviewUrl"></p>'
        ];
        case 'app': return [
            field('appPlatform', x('App-butik', 'App store'), '', { tag: 'select', half: true, options: [['ios', 'App Store (iPhone/iPad)'], ['android', 'Google Play (Android)']] }),
            field('appId', x('App-ID eller link', 'App ID or link'), `type="text" placeholder="${x('id123456789 eller com.example.app', 'id123456789 or com.example.app')}" ${RAW} enterkeyhint="done"`, { half: true, error: true }),
            '<p class="field-hint" id="appPreviewUrl"></p>'
        ];
        case 'phone': return [
            field('phoneNumber', x('Telefonnummer', 'Phone number'), `type="tel" placeholder="${phone}" inputmode="tel" enterkeyhint="done"`, { error: true }),
            `<p class="field-hint">${x('Telefonen ringer op, når koden scannes.', 'The phone starts a call when the code is scanned.')} <span id="phonePreview"></span></p>`
        ];
        case 'review': return [
            field('reviewPlaceId', x('Place-ID eller link', 'Place ID or link'), `type="text" placeholder="ChIJN1t_tDeuEmsRUsoyG83frY4" ${RAW} enterkeyhint="done"`, { error: true }),
            `<p class="field-hint">${x('Koden åbner Googles anmeldelsesformular.', 'The code opens the Google review form.')} <span id="reviewPreviewUrl"></span></p>`,
            `<p class="field-hint">${x('Find dit Place-ID i', 'Find your Place ID in')} <a href="https://developers.google.com/maps/documentation/javascript/examples/places-placeid-finder" target="_blank" rel="noopener">${x('Googles Place ID Finder', 'Google’s Place ID Finder')}</a>${x(', eller indsæt anmeldelseslinket fra din Google-virksomhedsprofil.', ', or paste the review link from your Google Business Profile.')}</p>`
        ];
        default: throw new Error(`Unknown type ${type}`);
    }
}

// Tiny code pattern for the three shape buttons.
function shapeIcon(shape) {
    const cells = [0, 1, 2, 3, 5, 8, 10, 11, 12, 14, 17, 18, 20, 22, 23, 24];
    const body = cells.map(i => {
        const cx = i % 5;
        const cy = Math.floor(i / 5);
        if (shape === 'dots') return `<circle cx="${cx + 0.5}" cy="${cy + 0.5}" r=".46"/>`;
        if (shape === 'rounded') return `<rect x="${cx}" y="${cy}" width=".94" height=".94" rx=".32"/>`;
        return `<path d="M${cx} ${cy}h1v1h-1z"/>`;
    }).join('');
    return `<svg viewBox="0 0 5 5" fill="currentColor" aria-hidden="true">${body}</svg>`;
}

const EXAMPLE_TEXT = 'https://qrtool.dk';

// The example code is part of the page, so the spot is never empty, not even
// before app.js has run. Same quiet zone as a downloaded code.
function exampleSvg(ec) {
    const qr = qrcode(0, ec);
    qr.addData(EXAMPLE_TEXT);
    qr.make();
    const cells = qr.getModuleCount();
    let d = '';
    for (let y = 0; y < cells; y++) {
        for (let x = 0; x < cells; x++) {
            if (!qr.isDark(y, x)) continue;
            let run = 1;
            while (x + run < cells && qr.isDark(y, x + run)) run++;
            d += `M${x + 4} ${y + 4}h${run}v1h-${run}z`;
            x += run - 1;
        }
    }
    return `<svg viewBox="0 0 ${cells + 8} ${cells + 8}" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${cells + 8}v${cells + 8}H0z"/><path d="${d}"/></svg>`;
}

const EXAMPLE_HINTS = {
    text: ['Skriv et link, så tegnes din egen kode her', 'Enter a link, and your own code is drawn here'],
    wifi: ['Skriv netværkets navn, så tegnes din egen kode her', 'Enter the network name, and your own code is drawn here'],
    vcard: ['Skriv et navn, så tegnes din egen kode her', 'Enter a name, and your own code is drawn here'],
    email: ['Skriv en e-mailadresse, så tegnes din egen kode her', 'Enter an email address, and your own code is drawn here'],
    sms: ['Skriv et telefonnummer, så tegnes din egen kode her', 'Enter a phone number, and your own code is drawn here'],
    calendar: ['Skriv, hvad der sker og hvornår, så tegnes din egen kode her', 'Enter what happens and when, and your own code is drawn here']
};

function tool(lang, page) {
    const x = (da, en) => (lang === 'da' ? da : en);
    const u = URLS[lang];
    const home = page.tool === 'home';
    const active = home ? 'text' : page.tool;
    const ec = home ? 'M' : 'H';

    const typeButton = ([key, da, en, d]) => {
        const label = `${icon(d)}<span>${x(da, en)}</span>`;
        if (home) return `<button type="button" class="tab-button" data-tab="${key}" aria-pressed="${key === active}">${label}</button>`;
        const href = u[key] || `${u.home}#${key}`;
        return `<a class="tab-button" href="${href}"${key === active ? ' aria-current="page"' : ''}>${label}</a>`;
    };
    const types = `
<div class="qr-type-tabs" role="group" aria-label="${x('Hvad skal koden indeholde?', 'What should the code contain?')}">
    <div class="type-row">
${indent(TYPES.slice(0, MAIN_TYPES).map(typeButton).join('\n'), 8)}
        <button type="button" class="tab-button" id="moreTypesBtn" aria-expanded="false" aria-controls="moreTypes">${icon('M5 12h.01M12 12h.01M19 12h.01')}<span>${x('Flere', 'More')}</span></button>
    </div>
    <div class="type-row" id="moreTypes" hidden>
${indent(TYPES.slice(MAIN_TYPES).map(typeButton).join('\n'), 8)}
    </div>
</div>`;

    const fieldSets = (home ? TYPES.map(type => type[0]) : [active]).map(type => `
<div class="tab-content fields${type === active ? ' active' : ''}" data-content="${type}">
${indent(typeFields(type, lang).join('\n'), 4)}
</div>`).join('');

    const shapes = [['square', x('Firkanter', 'Squares')], ['rounded', x('Afrundet', 'Rounded')], ['dots', x('Prikker', 'Dots')]];
    const colors = [
        ['#000000', '#ffffff', x('Sort', 'Black')], ['#1a365d', '#ffffff', x('Blå', 'Blue')], ['#c53030', '#fff5f5', x('Rød', 'Red')],
        ['#276749', '#f0fff4', x('Grøn', 'Green')], ['#744210', '#fffff0', x('Brun', 'Brown')], ['#553c9a', '#faf5ff', x('Lilla', 'Purple')]
    ];
    const ecLevels = [['L', x('Lav', 'Low')], ['M', x('Medium', 'Medium')], ['Q', x('Høj', 'High')], ['H', x('Meget høj', 'Very high')]];
    const ecHint = { M: x('Medium (ca. 15 %): passer til det meste', 'Medium (about 15%): fine for most uses'), H: x('Meget høj (ca. 30 %): til logo og udendørs brug', 'Very high (about 30%): for a logo or outdoor use') }[ec];
    const templates = [
        ['restaurant-menu', x('Menukort', 'Restaurant menu')], ['wifi-guest', x('WiFi til gæster', 'Guest WiFi')], ['business-card', x('Visitkort', 'Business card')],
        ['event-invite', x('Invitation', 'Event invitation')], ['social-link', x('Sociale medier', 'Social media')], ['feedback', x('Spørgeskema', 'Feedback form')]
    ];
    const select = (id, label, options, chosen) => `<select id="${id}" aria-label="${label}" hidden>${options.map(([value, text]) => `<option value="${value}"${value === chosen ? ' selected' : ''}>${text}</option>`).join('')}</select>`;
    const row = (label, content, extra = '') => `<div class="row"${extra}>
    <span class="row-label">${label}</span>
    <div class="pick">
${indent(content, 8)}
    </div>
</div>`;

    const look = `
<div class="options-section">
${indent([
        row(x('Form', 'Shape'), `${select('qrStyle', x('Form', 'Shape'), shapes, 'square')}
<div class="pick" role="group" aria-label="${x('Vælg form', 'Choose shape')}">
${indent(shapes.map(([key, label]) => `<button type="button" class="style-preview-card" data-style="${key}" aria-pressed="${key === 'square'}" aria-label="${label}" title="${label}">${shapeIcon(key)}</button>`).join('\n'), 4)}
</div>`),
        row(x('Farver', 'Colors'), `<div class="pick" role="group" aria-label="${x('Vælg farver', 'Choose colors')}">
${indent(colors.map(([fg, bg, label], i) => `<button type="button" class="color-preset" data-fg="${fg}" data-bg="${bg}" aria-pressed="${i === 0}" aria-label="${label}" title="${label}"><svg viewBox="0 0 2 2" aria-hidden="true"><path fill="${bg}" d="M0 0h2v2H0z"/><path fill="${fg}" d="M0 0h2L0 2z"/></svg></button>`).join('\n'), 4)}
</div>
<button type="button" class="quiet" id="customColorsBtn" aria-expanded="false" aria-controls="customColors">${x('Egne farver', 'Custom colors')}</button>
<p class="note" id="contrastStatus" role="status" hidden></p>`),
        `<div class="row panel" id="customColors" hidden>
    <span class="row-label">${x('Egne farver', 'Custom colors')}</span>
    <div class="pick" id="colorPreview">
        <label class="color-picker"><input type="color" id="qrColor" value="#000000"><span>${x('Kode', 'Code')}</span> <span class="color-value">#000000</span></label>
        <label class="color-picker"><input type="color" id="bgColor" value="#ffffff"><span>${x('Baggrund', 'Background')}</span> <span class="color-value">#ffffff</span></label>
        <button type="button" class="quiet" id="swapColors">${x('Byt farver', 'Swap colors')}</button>
        <label class="check"><input type="checkbox" id="transparentBg"> <span>${x('Transparent baggrund', 'Transparent background')}</span></label>
    </div>
</div>`,
        `<div class="row">
    <label class="row-label" for="ctaText">${x('Tekst under koden', 'Text below the code')}</label>
    <input type="text" id="ctaText" maxlength="60" placeholder="${x('Scan og se menuen', 'Scan to see the menu')}">
</div>`,
        `<div class="row" id="logoDropzone">
    <span class="row-label" id="logoLabel">Logo</span>
    <div class="pick">
        <div class="pick" id="logoDropzoneContent">
            <button type="button" class="quiet" id="logoBrowseBtn" aria-describedby="logoHint">${x('Vælg fil', 'Choose file')}</button>
            <span class="logo-hint" id="logoHint">${x('PNG, JPG eller SVG, eller træk filen herhen', 'PNG, JPG or SVG, or drag the file here')}</span>
        </div>
        <div class="pick" id="logoPreviewWrap" hidden>
            <img id="logoPreviewImg" alt="${x('Dit logo', 'Your logo')}" width="34" height="34">
            <button type="button" class="quiet" id="logoRemoveBtn">${x('Fjern logo', 'Remove logo')}</button>
            <label class="range" for="logoSize">${x('Størrelse', 'Size')} <input type="range" id="logoSize" min="10" max="35" value="25"> <span><span id="logoSizeValue">25</span> %</span></label>
        </div>
        <input type="file" id="logoFileInput" aria-label="${x('Vælg logofil', 'Choose logo file')}" accept="image/png,image/jpeg,image/svg+xml,image/webp" hidden>
    </div>
</div>`,
        `<div class="row">
    <span class="row-label">${x('Størrelse på tryk', 'Print size')}</span>
    <div class="pick">
        <div class="pick print-presets" role="group" aria-label="${x('Almindelige mål på tryk', 'Common print sizes')}">
            <button type="button" class="quiet print-screen" aria-pressed="true">${x('Kun skærm', 'Screen only')}</button>
            <button type="button" class="quiet print-preset" data-mm="20" aria-pressed="false">2 cm</button>
            <button type="button" class="quiet print-preset" data-mm="30" aria-pressed="false">3 cm</button>
            <button type="button" class="quiet print-preset" data-mm="50" aria-pressed="false">5 cm</button>
        </div>
        <label class="mm-field" for="printSizeMm"><span class="visually-hidden">${x('Andet mål på tryk i', 'Other print size in')} </span><input type="number" id="printSizeMm" min="5" max="300" step="1" placeholder="${x('Andet', 'Other')}" inputmode="numeric" aria-describedby="printSizeHint"> mm</label>
        <p class="note" id="printSizeHint" hidden>${x('Valgfri. Med et mål hentes PNG, JPG og WebP i 300 dpi og PDF i præcis den størrelse.', 'Optional. With a size set, PNG, JPG and WebP are downloaded at 300 dpi and PDF at exactly that size.')}</p>
        <p class="note print-warning" id="printSizeWarning" aria-live="polite"></p>
    </div>
</div>`,
        `<div class="row more-row">
    <button type="button" class="more" id="moreSettingsBtn" aria-expanded="false" aria-controls="moreSettings">${x('Flere indstillinger', 'More settings')}</button>
    ${home
        ? `<button type="button" class="more" id="batchToggle" aria-expanded="false" aria-controls="batchPanel">${x('Lav mange koder på én gang', 'Make many codes at once')}</button>`
        : `<a class="more" href="${u.home}#batch">${x('Lav mange koder på én gang', 'Make many codes at once')}</a>`}
</div>`,
        `<div class="panel" id="moreSettings" hidden>
${indent([
        home ? row(x('Skabeloner', 'Templates'), templates.map(([key, label]) => `<button type="button" class="quiet template-card" data-template="${key}"><span class="template-name">${label}</span></button>`).join('\n')) : '',
        `<div class="row">
    <label class="row-label" for="qrSize">${x('Billedets størrelse', 'Image size')}</label>
    <div class="pick">
        <select id="qrSize">
            <option value="256">256 × 256 px</option>
            <option value="512" selected>512 × 512 px</option>
            <option value="1024">1024 × 1024 px</option>
            <option value="2048">2048 × 2048 px</option>
        </select>
        <span class="logo-hint">${x('Gælder PNG, JPG og WebP uden mål på tryk', 'For PNG, JPG and WebP without a print size')}</span>
    </div>
</div>`,
        row(x('Fejlkorrektion', 'Error correction'), `${select('errorCorrection', x('Fejlkorrektion', 'Error correction'), ecLevels, ec)}
<div class="segmented" role="group" aria-label="${x('Vælg fejlkorrektion', 'Choose error correction')}">
${indent(ecLevels.map(([key, label]) => `<button type="button" class="ec-option" data-ec="${key}" aria-pressed="${key === ec}" title="${label}">${key}</button>`).join('\n'), 4)}
</div>
<p class="note" id="ecHint" aria-live="polite">${ecHint}</p>`),
        row(x('Andet filformat', 'Other file format'), `<button type="button" class="quiet format-option" data-format="webp" aria-pressed="false">WebP</button>
<span class="logo-hint">${x('Mindre filer til hjemmesider', 'Smaller files for websites')}</span>`),
        row(x('Sammenlign', 'Compare'), `<button type="button" class="quiet" id="compareBtn" aria-expanded="false" aria-controls="compareSection">${x('Vis de tre former', 'Show the three shapes')}</button>
<div id="compareSection" hidden>
    <div class="compare-grid" id="compareGrid"></div>
</div>`),
        row(x('Hjælp', 'Help'), `<button type="button" class="quiet" id="tourBtn">${x('Sådan virker det', 'How it works')}</button>
<button type="button" class="quiet" id="shortcutsBtn">${x('Tastaturgenveje', 'Keyboard shortcuts')}</button>`)
    ].filter(Boolean).join('\n'), 4)}
</div>`,
        home ? `<div class="panel batch-section" id="batchPanel" hidden>
    <div class="form-group">
        <label for="batchInput">${x('Et link eller en tekst på hver linje, højst 100', 'One link or text per line, 100 at most')}</label>
        <textarea id="batchInput" rows="5" placeholder="https://example.com/1&#10;https://example.com/2&#10;https://example.com/3"></textarea>
    </div>
    <div class="pick">
        <label class="quiet" for="csvFileInput">${x('Hent linjer fra en CSV-fil', 'Get lines from a CSV file')}</label>
        <input type="file" id="csvFileInput" accept=".csv,.txt,.tsv" class="visually-hidden">
        <span class="logo-hint">${x('Kolonnen med links bruges som indhold', 'The column with links is used as the content')}</span>
    </div>
    <p class="field-hint">${x('Koderne får de farver, den form, den fejlkorrektion og det filformat, du har valgt. Med PDF får de også målet på tryk.', 'The codes get the colors, shape, error correction and file format you have chosen. With PDF they also get the print size.')}</p>
    <div class="pick">
        <button type="button" id="batchGenerateBtn" class="btn btn-secondary">${x('Hent alle som ZIP', 'Download all as ZIP')}</button>
        <button type="button" id="batchSheetBtn" class="btn btn-secondary">${x('Hent A4-ark til print', 'Download A4 sheet for print')}</button>
        <button type="button" id="batchPreviewBtn" class="btn btn-secondary">${x('Vis koderne', 'Show the codes')}</button>
    </div>
    <p class="note print-warning" id="batchPrintWarning" aria-live="polite"></p>
    <div id="batchProgress" class="batch-progress" hidden>
        <div class="batch-progress-bar"><div class="batch-progress-fill" id="batchProgressFill"></div></div>
        <span id="batchProgressText">0/0</span>
    </div>
    <div id="batchPreviewGrid" class="batch-preview-grid"></div>
</div>` : ''
    ].filter(Boolean).join('\n'), 4)}
</div>`;

    const formats = [['png', 'PNG'], ['svg', 'SVG'], ['pdf', 'PDF'], ['jpg', 'JPG']];
    const preview = `
<div class="preview-section">
    <div class="stage">
        <div class="preview-container">
            <div id="qrPreview" class="qr-preview" role="img" aria-label="${x('Eksempel på en QR-kode, der åbner qrtool.dk', 'Example of a QR code that opens qrtool.dk')}">${exampleSvg(ec)}</div>
        </div>
        <div class="state">
            <p id="qrState">${x('Eksempel: åbner qrtool.dk', 'Example: opens qrtool.dk')}</p>
            <p id="qrStateHint">${EXAMPLE_HINTS[active][lang === 'da' ? 0 : 1]}</p>
            <p class="scan-status" id="scanStatus" role="status" hidden></p>
        </div>
        <div id="qrAnnouncement" class="sr-only" aria-live="polite" aria-atomic="true"></div>
        ${select('fileFormat', x('Filformat', 'File format'), [...formats, ['webp', 'WebP']], 'png')}
        <div class="segmented formats" role="group" aria-label="${x('Filformat', 'File format')}">
${indent(formats.map(([key, label]) => `<button type="button" class="format-option" data-format="${key}" aria-pressed="${key === 'png'}">${label}</button>`).join('\n'), 12)}
        </div>
        <div class="button-group preview-actions">
            <button type="button" id="downloadBtn" class="btn btn-primary">${x('Hent PNG', 'Download PNG')}</button>
            <button type="button" id="copyBtn">${x('Kopiér', 'Copy')}</button>
            <button type="button" id="shareBtn">${x('Del', 'Share')}</button>
            <button type="button" id="printBtn">Print</button>
        </div>
    </div>
</div>`;

    const history = home ? `
<details class="history-section" id="history">
    <summary>${x('Tidligere koder', 'Previous codes')}</summary>
    <label class="check" for="historyOptIn"><input type="checkbox" id="historyOptIn" autocomplete="off" aria-describedby="historyPrivacy"> <span>${x('Gem nye koder i historikken under dette besøg', 'Save new codes in the history during this visit')}</span></label>
    <p class="field-hint" id="historyPrivacy">${x('Slået fra som standard, også for WiFi, vCard, e-mail og SMS. Slår du den til, gemmes en kode, når du henter, kopierer, deler eller printer den. Indholdet gemmes i denne browsers localStorage, også adgangskoder og kontaktoplysninger, så undgå det på delte enheder. Valget nulstilles, når du genindlæser eller forlader siden. Gemte koder bliver liggende: Fjern fluebenet for at stoppe, og brug »Ryd historik« for at slette dem.', 'Off by default, also for WiFi, vCard, email and SMS. When you turn it on, a code is saved when you download, copy, share or print it. The content is stored in this browser’s localStorage, including passwords and contact details, so avoid it on shared devices. The choice resets when you reload or leave the page. Saved codes stay: untick the box to stop, and use “Clear history” to delete them.')}</p>
    <div class="history-controls" id="historyControls" hidden>
        <input type="search" id="historySearch" placeholder="${x('Søg', 'Search')}" aria-label="${x('Søg i historikken', 'Search the history')}">
        <select id="historyFilter" aria-label="${x('Vis kun én type', 'Show one type only')}">
            <option value="all">${x('Alle typer', 'All types')}</option>
            <option value="favorites">${x('Favoritter', 'Favorites')}</option>
${indent(TYPES.map(([key, da, en]) => `<option value="${key}">${x(da, en)}</option>`).join('\n'), 12)}
        </select>
    </div>
    <div id="historyList" class="history-list"></div>
    <button type="button" id="clearHistory" class="btn btn-secondary" hidden>${x('Ryd historik', 'Clear history')}</button>
</details>` : '';

    return `
<div class="tool" id="tool" data-tool="${active}">
${indent(types, 4)}
    <div class="main-content">
        <div class="input-section">
${indent(fieldSets, 12)}
        </div>
${indent(preview, 8)}
${indent(look, 8)}
    </div>
</div>${history}`;
}

// Messages, the large view of the code and the shortcut list.
function overlays(lang, page) {
    const x = (da, en) => (lang === 'da' ? da : en);
    const close = `<button type="button" class="dialog-close" data-close>${x('Luk', 'Close')}</button>`;
    const shortcuts = [
        ['?', x('Vis genveje', 'Show shortcuts')], ['G', x('Gå til koden', 'Go to the code')], ['D', x('Hent koden', 'Download the code')],
        ['C', x('Kopiér koden', 'Copy the code')], ['T', x('Skift mellem lys og mørk', 'Switch between light and dark')],
        ...(page.tool === 'home' ? [['1–9', x('Skift type', 'Change type')]] : []), ['Esc', x('Luk vinduet', 'Close the window')]
    ];
    return `
    <div class="toast-container" id="toastContainer" aria-live="polite" aria-atomic="true"></div>
    <dialog id="qrLightbox" class="dialog lightbox" aria-label="${x('QR-kode i stor størrelse', 'Large view of the QR code')}">
        ${close}
        <div class="lightbox-content"></div>
    </dialog>
    <dialog id="shortcutsOverlay" class="dialog" aria-labelledby="shortcutsTitle">
        ${close}
        <p class="shortcuts-title" id="shortcutsTitle">${x('Tastaturgenveje', 'Keyboard shortcuts')}</p>
        <dl class="shortcuts-list">
${shortcuts.map(([key, label]) => `            <div><dt><kbd>${key}</kbd></dt><dd>${label}</dd></div>`).join('\n')}
        </dl>
        <label class="check"><input type="checkbox" id="shortcutsEnabled" autocomplete="off" checked> <span>${x('Brug genveje med én tast', 'Use single-key shortcuts')}</span></label>
    </dialog>`;
}

// ------------------------------------------------------------------- write

function regions(lang, page) {
    const all = { header: header(lang, page), footer: footer(lang) };
    if (page.tool) {
        all.tool = indent(tool(lang, page), 8);
        all.overlays = overlays(lang, page);
    }
    return all;
}

function render(html, lang, page, file) {
    let out = html;
    for (const [name, content] of Object.entries(regions(lang, page))) {
        const start = `<!-- shell:${name} -->`;
        const end = `<!-- /shell:${name} -->`;
        const from = out.indexOf(start);
        const to = out.indexOf(end);
        if (from === -1 || to < from) throw new Error(`${file}: the ${name} region is missing`);
        const lineStart = out.lastIndexOf('\n', to) + 1;
        const endPad = /^\s*$/.test(out.slice(lineStart, to)) ? out.slice(lineStart, to) : '    ';
        out = `${out.slice(0, from + start.length)}\n${content.replace(/^\n+|\s+$/g, '')}\n${endPad}${out.slice(to)}`;
    }
    return out;
}

function files() {
    return PAGES.flatMap(page => ['da', 'en'].filter(lang => page[lang]).map(lang => ({ lang, page, file: page[lang] })));
}

// Pages whose shared regions differ from what this script would write.
function outdated() {
    return files().filter(({ lang, page, file }) => {
        const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
        return render(html, lang, page, file) !== html;
    }).map(({ file }) => file);
}

function write() {
    for (const { lang, page, file } of files()) {
        const full = path.join(ROOT, file);
        const html = fs.readFileSync(full, 'utf8');
        const next = render(html, lang, page, file);
        if (next !== html) fs.writeFileSync(full, next);
    }
}

if (require.main === module) {
    if (process.argv.includes('--check')) {
        const old = outdated();
        if (old.length) {
            console.error(`Run "node scripts/site-shell.js". Out of date: ${old.join(', ')}`);
            process.exitCode = 1;
        }
    } else {
        write();
    }
}

module.exports = { PAGES, TYPES, files, outdated };
