'use strict';

const qrcode = require('../lib/qrcode.js');
const { START_REQUEST, contract } = require('./contract');
const { html, raw } = require('./html');
const { createShell } = require('./shell');
const { translator } = require('./strings');

const REASONS = ['reasonPhishing', 'reasonMalware', 'reasonIllegal', 'reasonOther'];
const QUIET_ZONE = 4;

function qrSvg(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const size = count + QUIET_ZONE * 2;
    let path = '';
    for (let y = 0; y < count; y++) {
        for (let x = 0; x < count; x++) {
            if (qr.isDark(y, x)) path += `M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`;
        }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size * 8}" height="${size * 8}" shape-rendering="crispEdges">`
        + `<path fill="#fff" d="M0 0h${size}v${size}H0z"/><path d="${path}"/></svg>`;
}

const ICONS = {
    ok: 'M5 12.5l4.5 4.5L19 7.5',
    info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01',
    warn: 'M12 4L2.5 20h19zM12 10v4.5M12 17.5h.01',
    err: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7.5v5.5M12 16.5h.01'
};
const icon = name => html`<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

const notice = (tone, text, role, id) => html`<p class="notice ${tone}"${role && html` role="${role}"`}${id && html` id="${id}"`}>${icon(tone)}<span>${text}</span></p>`;

// Made once: a code's page formats up to 60 dates and numbers, and making a formatter is slow.
const formats = locale => ({
    date: new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'Europe/Copenhagen' }),
    number: new Intl.NumberFormat(locale)
});
// With seconds: the time a withdrawal was sent must be on its receipt.
const momentText = (ms, lang) => new Intl.DateTimeFormat(lang === 'da' ? 'da-DK' : 'en-GB', { dateStyle: 'long', timeStyle: 'long', timeZone: 'Europe/Copenhagen' }).format(ms);
const FORMATS = { da: formats('da-DK'), en: formats('en-GB') };

const dateText = (ms, lang) => FORMATS[lang === 'da' ? 'da' : 'en'].date.format(ms);
const storeName = item => (item.store === 'play_store' ? 'Google Play' : 'App Store');

function createViews(config) {
    const { page, siteUrl } = createShell(config);

    const number = (n, lang) => FORMATS[lang === 'da' ? 'da' : 'en'].number.format(n);

    const errorText = (t, error) => error && notice('err', t(error), 'alert', 'form-error');

    function field({ name, label, hint, value = '', type = 'text', invalid = false, attrs = '' }) {
        const described = [invalid && 'form-error', hint && `${name}-hint`].filter(Boolean).join(' ');
        return html`<div class="field"><label for="${name}">${label}</label>
<input id="${name}" name="${name}" type="${type}" value="${value}"${described && html` aria-describedby="${described}"`}${invalid && raw(' aria-invalid="true"')} ${raw(attrs)}>
${hint && html`<p class="hint" id="${name}-hint">${hint}</p>`}</div>`;
    }

    // One line in the account's settings: what it is, what it says, what can be done.
    const row = (label, text, action = null) => html`<section class="row"><h2>${label}</h2><div class="row-text">${text}</div>${action && html`<div class="row-action">${action}</div>`}</section>`;

    function message(lang, { title, text, extra = null, tone = '' }) {
        return page({ lang, title, body: html`<div class="sheet ${tone}">${tone && icon(tone)}<h1>${title}</h1><p>${text}</p>${extra}</div>` });
    }

    function login(lang, { error, email = '' } = {}) {
        const t = translator(lang);
        return page({
            lang, title: t('loginTitle'), current: 'login', switchLang: `/?lang=${lang === 'da' ? 'en' : 'da'}`,
            body: html`<div class="sheet"><h1>${t('loginTitle')}</h1><p>${t('loginIntro')}</p>
<form class="stack" method="post" action="/login"><input type="hidden" name="lang" value="${lang}">${errorText(t, error)}
${field({ name: 'email', label: t('email'), type: 'email', value: email, invalid: error, attrs: 'required autocomplete="email" maxlength="254"' })}
<button class="btn btn-primary">${t('sendLink')}</button></form></div>`
        });
    }

    function confirmLogin(lang, token) {
        const t = translator(lang);
        return page({
            lang, title: t('confirmTitle'), current: 'login',
            body: html`<div class="sheet"><h1>${t('confirmTitle')}</h1><p>${t('confirmText')}</p>
<form class="stack" method="post" action="/login/${token}"><button class="btn btn-primary">${t('confirmButton')}</button></form></div>`
        });
    }

    const status = (t, code) => {
        const key = { blocked: 'stateBlocked', flagged: 'stateFlagged' }[code.state] || 'stateActive';
        return html`<span class="status ${key}">${t(key)}</span>`;
    };

    const shortUrl = slug => `${config.redirectUrl}/k/${slug}`;
    const withoutScheme = url => url.replace(/^https?:\/\//, '');

    const manageButton = (t, account) => account.stripe_customer_id
        && html`<form method="post" action="/konto/betaling"><button class="btn btn-secondary">${t('manage')}</button></form>`;

    // Shown above a subscription too: that one still charges, and is managed below.
    const freePanel = (t, account, managed) => row(t('freeTitle'), html`<p>${t('freeText')}</p>`, !managed && manageButton(t, account));

    // A subscription bought in the app. Nothing is sold here while it can still charge.
    function storePanel(t, account, item, open, free) {
        const store = storeName(item);
        const problem = !open ? !free && 'storeStopped' : item.status === 'past_due' && 'storePastDue';
        return row(t('subscription'), html`${problem && notice('warn', t(problem, { store }))}
<p><strong>${store}.</strong> ${open && item.ends_at && t(item.cancels ? 'ends' : 'renews', { date: dateText(item.ends_at, account.lang) })}</p>
<p class="hint">${t('storeManaged', { store })}</p>`,
        html`${item.manage_url && html`<a class="btn btn-secondary" href="${item.manage_url}" rel="noreferrer">${t('storeOpen', { store })}</a>`}${manageButton(t, account)}`);
    }

    // Section 8 of the Consumer Contracts Act: all of this before the purchase (contract.js).
    function contractText(t, lang) {
        return html`<details class="contract"><summary>${t('readContract')}</summary>
${contract({ lang, config }).map(({ heading, rows = [], paragraphs = [] }) => html`<h3>${heading}</h3>
${rows.length > 0 && html`<dl>${rows.map(([label, value]) => html`<dt>${label}</dt><dd>${value}</dd>`)}</dl>`}${paragraphs.map(text => html`<p>${text}</p>`)}`)}</details>`;
    }

    function subscriptionPanel(t, account, subscription, codes, waiting, startMissing) {
        const { lang } = account;
        if (subscription) {
            const plan = { month: 'planMonth', year: 'planYear' }[subscription.plan] || 'planOther';
            return row(t('subscription'), html`${subscription.status === 'past_due' && notice('warn', t('pastDue'))}
<p><strong>${t(plan)}</strong></p>
${subscription.ends_at && html`<p class="hint">${t(subscription.cancels ? 'ends' : 'renews', { date: dateText(subscription.ends_at, lang) })}</p>`}`,
            html`${manageButton(t, account)}<p><a href="/fortryd?lang=${lang}">${t('withdraw')}</a></p>`);
        }
        const ended = !waiting && codes.length > 0;
        return html`<section class="offer${ended && ' ended'}">${waiting && notice('ok', t('waiting'), 'status')}
${ended && html`<div class="offer-text"><h2>${t('endedTitle')}</h2><p>${t('endedNotice')}</p></div>`}
<div class="offer-text"><h2>${t('choosePlan')}</h2><p>${t('chooseText', { max: config.maxCodes })}</p>
${contractText(t, lang)}
<form method="post" action="/konto/abonnement">${startMissing && errorText(t, 'startMissing')}
<label class="check long"><input type="checkbox" name="start" value="1" required>${START_REQUEST[lang]}</label>
<div class="actions"><button class="btn btn-primary" name="plan" value="year">${t('buyYear')}</button>
<button class="btn btn-secondary" name="plan" value="month">${t('buyMonth')}</button></div></form>
<p class="hint">${t('yearNote')}</p>
<p class="hint">${t('withdrawOffer')} <a href="/fortryd?lang=${lang}">${t('withdraw')}</a></p>
${account.stripe_customer_id && html`<form method="post" action="/konto/betaling"><button class="link">${t('manage')}</button></form>`}</div></section>`;
    }

    function codeList(t, lang, codes, open) {
        return html`<ul class="codes">${codes.map(code => html`<li><a class="code" href="/konto/koder/${code.id}">
<img src="/konto/koder/${code.id}/qr.svg" width="40" height="40" alt="" loading="lazy">
<strong title="${code.name}">${code.name}</strong><span class="url" title="${code.target}">${withoutScheme(code.target)}</span>
${status(t, code)}${open && html`<span class="scans">${code.total === 1 ? t('scansOne') : t('scansOf', { n: number(code.total, lang) })}</span>`}</a></li>`)}</ul>`;
    }

    function account(user, { subscription, store, storeOpen, open, free, maxCodes, codes, waiting, deleteBlocker, lost, error, form = {}, deleteError, startMissing }) {
        const { lang } = user;
        const t = translator(lang);
        const create = codes.length >= maxCodes
            ? notice('info', t('maxReached', { max: maxCodes }))
            : html`<details class="new"${(error || codes.length === 0) && raw(' open')}><summary class="btn btn-primary">${t('newCode')}</summary>
<form class="new-form" method="post" action="/konto/koder">${errorText(t, error)}
${field({ name: 'name', label: t('name'), hint: t('nameHint'), value: form.name, invalid: error?.startsWith('name'), attrs: 'required maxlength="80"' })}
${field({ name: 'target', label: t('target'), hint: t('targetHint'), value: form.target, invalid: error?.startsWith('target'), attrs: 'required inputmode="url" maxlength="2000" placeholder="https://"' })}
<button class="btn btn-primary">${t('create')}</button></form></details>`;
        return page({
            lang, title: t('accountTitle'), account: true, current: 'account',
            body: html`<div class="page-head"><h1>${t('accountTitle')}</h1><p class="lead">${user.email}</p></div>
${free && freePanel(t, user, subscription || store)}
${(subscription || (!store && !free)) && subscriptionPanel(t, user, subscription, codes, waiting, startMissing)}
${store && storePanel(t, user, store, storeOpen, free)}
${open && html`<section class="create" aria-label="${t('newCode')}">${create}</section>`}
${codes.length > 0 ? codeList(t, lang, codes, open) : open && html`<p class="empty">${t('noCodes')}</p>`}
<details class="danger"${deleteError && raw(' open')}><summary>${t('deleteAccount')}</summary>
<p>${t('deleteAccountText')}</p>${lost && html`<p>${t('deleteStoreLeft', { store: storeName(lost), date: dateText(lost.ends_at, lang) })}</p>`}
${deleteError !== deleteBlocker && errorText(t, deleteError)}
${!deleteBlocker ? html`<form method="post" action="/konto/slet"><label class="check"><input type="checkbox" name="confirm" value="1" required>${t('deleteAccountConfirm')}</label>
<button class="btn btn-danger">${t('deleteAccount')}</button></form>` : deleteError ? errorText(t, deleteBlocker) : html`<p>${t(deleteBlocker)}</p>`}</details>`
        });
    }

    function scansSection(t, lang, { days, total, recent }) {
        const most = Math.max(...days.map(day => day.count));
        return html`<section class="two"><div><h2>${t('perDay')}</h2><dl class="numbers"><div><dt>${t('scansTotal')}</dt><dd>${number(total, lang)}</dd></div>
<div><dt>${t('scans30')}</dt><dd>${number(recent, lang)}</dd></div></dl><p class="hint">${t('countNote')}</p></div>
${days.length > 0 ? html`<table class="days"><thead><tr><th scope="col">${t('day')}</th><td></td><th scope="col">${t('count')}</th></tr></thead>
<tbody>${days.map(day => html`<tr><th scope="row">${dateText(Date.parse(`${day.day}T12:00:00Z`), lang)}</th><td><progress max="${most}" value="${day.count}" aria-hidden="true"></progress></td><td>${number(day.count, lang)}</td></tr>`)}</tbody></table>`
        : html`<p class="empty">${t('noScans')}</p>`}</section>`;
    }

    function code(user, { code: item, open, canClear, days, total, recent, saved, error, form }) {
        const { lang } = user;
        const t = translator(lang);
        const url = shortUrl(item.slug);
        const values = form || item;
        const opens = html`<div class="fact"><h2>${t('opens')}</h2><p class="url">${item.target}</p></div>`;
        let edit;
        if (item.state === 'blocked') edit = html`${notice('err', t('blockedNotice'))}${opens}`;
        else if (!open) edit = html`${notice('warn', t(item.state !== 'flagged' ? 'endedNotice' : canClear ? 'flaggedEnded' : 'flaggedStays'))}${opens}<p><a class="btn btn-secondary" href="/konto">${t('restart')}</a></p>`;
        else {
            edit = html`${item.state === 'flagged' && notice('warn', canClear ? `${t('flaggedNotice')} ${t('flaggedRecheck')}` : t('flaggedStays'))}
<form class="stack" method="post" action="/konto/koder/${item.id}">
${field({ name: 'target', label: t('target'), hint: t('targetHint'), value: values.target, invalid: error?.startsWith('target'), attrs: 'required inputmode="url" maxlength="2000"' })}
${field({ name: 'name', label: t('name'), value: values.name, invalid: error?.startsWith('name'), attrs: 'required maxlength="80"' })}
<button class="btn btn-secondary">${t('save')}</button></form>`;
        }
        return page({
            lang, title: item.name, account: true,
            body: html`<div class="page-head"><p class="breadcrumb"><a href="/konto">${t('backToCodes')}</a></p><h1>${item.name}</h1>
<p class="lead">${status(t, item)}</p>${saved && notice('ok', t('saved'), 'status')}${errorText(t, error)}</div>
<div class="tool"><section class="stage"><img id="qr" src="/konto/koder/${item.id}/qr.svg" width="280" height="280" alt="${t('qrAlt', { url })}">
<div class="downloads"><a class="btn ${item.state === 'blocked' ? 'btn-secondary' : 'btn-primary'}" href="/konto/koder/${item.id}/qr.svg" download="qr-${item.slug}.svg">${t('downloadSvg')}</a>
<button class="btn btn-secondary" id="png" type="button" data-name="qr-${item.slug}.png" hidden>${t('downloadPng')}</button></div></section>
<section class="edit">${edit}
<div class="fact"><h2>${t('address')}</h2><p class="url">${url}</p><p class="hint">${t('addressHint')} <a href="${siteUrl(lang, 'home')}">${t('openGenerator')}</a></p></div></section></div>
${open && scansSection(t, lang, { days, total, recent })}
<details class="danger"><summary>${t('deleteCode')}</summary>${item.state === 'blocked' ? html`<p>${t('deleteBlocked')}</p>` : html`<p>${t('deleteCodeText')}</p>
<form method="post" action="/konto/koder/${item.id}/slet"><label class="check"><input type="checkbox" name="confirm" value="1" required>${t('deleteCodeConfirm')}</label>
<button class="btn btn-danger">${t('deleteCode')}</button></form>`}</details>
<script src="/static/code.js" defer></script>`
        });
    }

    // Google asks for its name and a page to read more on, and only on warnings that come from Google:
    // https://docs.cloud.google.com/web-risk/docs/user-warnings
    const READ_MORE = {
        SOCIAL_ENGINEERING: 'https://www.antiphishing.org/',
        MALWARE: 'https://developers.google.com/search/docs/monitor-debug/security/malware',
        UNWANTED_SOFTWARE: 'https://www.google.com/about/unwanted-software-policy.html'
    };

    // The one place with a filled color: nobody may miss it.
    // threat is what Google says now, or empty when the warning is ours.
    function scanStop(lang, item, name, threat) {
        const t = translator(lang);
        const readMore = threat && Object.hasOwn(READ_MORE, threat) && READ_MORE[threat];
        return page({
            lang, title: t(`${name}Title`), bleed: true,
            body: html`<div class="alarm"><div class="wrap">${icon('warn')}<h1>${t(`${name}Title`)}</h1><p>${t(`${name}Text`)}</p></div></div>
<div class="wrap after-alarm"><p>${t('warningTarget')}<br><strong class="host">${new URL(item.target).hostname}</strong></p><p>${t('warningAdvice')}</p>
<div class="actions"><a class="btn btn-secondary" href="${config.baseUrl}/anmeld?kode=${item.slug}&amp;lang=${lang}">${t('reportCode')}</a>
<a class="continue" href="${item.target}" rel="noreferrer nofollow">${t('warningContinue')}</a></div>
${readMore && html`<p class="hint"><a href="${readMore}" rel="noreferrer">${t(`readMore_${threat}`)}</a></p>`}
${threat && html`<p class="hint"><a href="https://cloud.google.com/web-risk/docs/advisory" rel="noreferrer">${t('googleAdvisory')}</a></p>`}</div>`
        });
    }

    const scanWarning = (lang, item, threat) => scanStop(lang, item, 'warning', threat);
    // Google's last answer has expired and there is no new one, so nothing is said about the page.
    const scanUnchecked = (lang, item) => scanStop(lang, item, 'unchecked');
    // A person marked the code at another address than the one it has now.
    const scanMoved = (lang, item) => scanStop(lang, item, 'moved');

    function report(lang, { slug = '', error, form = {} } = {}) {
        const t = translator(lang);
        return page({
            lang, title: t('reportTitle'), switchLang: `/anmeld?lang=${lang === 'da' ? 'en' : 'da'}${slug ? `&kode=${encodeURIComponent(slug)}` : ''}`,
            body: html`<div class="sheet"><h1>${t('reportTitle')}</h1><p>${t('reportIntro')}</p>
<form class="stack" method="post" action="/anmeld"><input type="hidden" name="lang" value="${lang}">${errorText(t, error)}
${field({ name: 'code', label: t('reportSlug'), hint: t('reportSlugHint'), value: form.code ?? (slug && shortUrl(slug)), invalid: error?.startsWith('reportSlug'), attrs: 'required maxlength="200"' })}
<fieldset><legend>${t('reportReason')}</legend>${REASONS.map(key => html`<label class="check"><input type="radio" name="reason" value="${key}" required${form.reason === key && raw(' checked')}>${t(key)}</label>`)}</fieldset>
<div class="field"><label for="details">${t('reportDetails')}</label><textarea id="details" name="details" rows="4" maxlength="2000">${form.details}</textarea></div>
${field({ name: 'contact', label: t('reportContact'), type: 'email', value: form.contact, invalid: error === 'emailInvalid', attrs: 'autocomplete="email" maxlength="254"' })}
<button class="btn btn-primary">${t('reportSend')}</button></form></div>`
        });
    }

    function withdraw(lang, { error, field: wrong, form = {} } = {}) {
        const t = translator(lang);
        return page({
            lang, title: t('withdraw'), switchLang: `/fortryd?lang=${lang === 'da' ? 'en' : 'da'}`,
            body: html`<div class="sheet"><h1>${t('withdraw')}</h1><p>${t('withdrawIntro')}</p>
<form class="stack" method="post" action="/fortryd"><input type="hidden" name="lang" value="${lang}">${errorText(t, error)}
${field({ name: 'name', label: t('withdrawName'), value: form.name, invalid: wrong === 'name', attrs: 'required autocomplete="name" maxlength="80"' })}
${field({ name: 'email', label: t('withdrawEmail'), hint: t('withdrawEmailHint'), type: 'email', value: form.email, invalid: wrong === 'email', attrs: 'required autocomplete="email" maxlength="254"' })}
${field({ name: 'receipt', label: t('withdrawReceipt'), type: 'email', value: form.receipt, invalid: wrong === 'receipt', attrs: 'maxlength="254"' })}
<button class="btn btn-primary">${t('withdrawNext')}</button></form>
<div class="fact"><h2>${t('withdrawAppTitle')}</h2><p>${t('withdrawAppText')}</p>
<p class="actions"><a href="https://reportaproblem.apple.com" rel="noreferrer">App Store</a><a href="https://support.google.com/googleplay/answer/2479637" rel="noreferrer">Google Play</a></p></div>
<p class="hint">${t('withdrawPrivacy')} <a href="${siteUrl(lang, 'privacy')}">${t('privacy')}</a></p></div>`
        });
    }

    const withdrawalFacts = (t, { name, email, receiptTo }) => [
        [t('withdrawContract'), t('withdrawContractText')], [t('withdrawName'), name], [t('withdrawEmail'), email], [t('withdrawReceiptTo'), receiptTo]
    ].map(([label, value]) => html`<div class="fact"><h2>${label}</h2><p>${value}</p></div>`);

    function confirmWithdrawal(lang, values) {
        const t = translator(lang);
        const { name, email, receiptTo, key } = values;
        return page({
            lang, title: t('withdrawCheck'),
            body: html`<div class="sheet"><h1>${t('withdrawCheck')}</h1><p>${t('withdrawStatement')}</p>${withdrawalFacts(t, values)}
<form class="actions" method="post" action="/fortryd">${Object.entries({ lang, name, email, receipt: receiptTo === email ? '' : receiptTo, key }).map(([k, value]) => html`<input type="hidden" name="${k}" value="${value}">`)}
<button class="btn btn-primary" name="step" value="confirm">${t('withdrawConfirm')}</button>
<button class="btn btn-secondary" name="step" value="change">${t('withdrawChange')}</button></form></div>`
        });
    }

    function withdrawn(lang, row) {
        const t = translator(lang);
        return page({
            lang, title: t('withdrawnTitle'),
            body: html`<div class="sheet"><h1>${t('withdrawnTitle')}</h1><p>${t('withdrawnText', { time: momentText(row.created_at, lang), email: row.receipt_to })}</p>
<p>${t('withdrawnNext')}</p></div>`
        });
    }

    return { account, code, confirmLogin, confirmWithdrawal, login, message, report, scanMoved, scanUnchecked, scanWarning, withdraw, withdrawn };
}

module.exports = { REASONS, createViews, dateText, qrSvg, storeName };
