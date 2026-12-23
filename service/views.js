'use strict';

const qrcode = require('../lib/qrcode.js');
const { html, raw } = require('./html');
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

function createViews(config) {
    const site = lang => (lang === 'da'
        ? { home: `${config.siteUrl}/`, pricing: `${config.siteUrl}/priser`, privacy: `${config.siteUrl}/privatlivspolitik` }
        : { home: `${config.siteUrl}/en/`, pricing: `${config.siteUrl}/en/pricing`, privacy: `${config.siteUrl}/en/privacy-policy` });

    const dateText = (ms, lang) => new Intl.DateTimeFormat(lang === 'da' ? 'da-DK' : 'en-GB',
        { dateStyle: 'long', timeZone: 'Europe/Copenhagen' }).format(ms);
    const number = (n, lang) => new Intl.NumberFormat(lang === 'da' ? 'da-DK' : 'en-GB').format(n);

    function page({ lang, title, body, account = false, narrow = true, switchLang = null }) {
        const t = translator(lang);
        const links = site(lang);
        return html`<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | QR Tool</title>
<meta name="robots" content="noindex">
<meta name="theme-color" content="#eef0f2" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0e1013" media="(prefers-color-scheme: dark)">
<link rel="icon" type="image/svg+xml" href="/static/icon.svg">
<link rel="preload" href="/static/schibsted-grotesk-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/static/service.css">
</head>
<body>
<header class="top">
<a class="brand" href="${links.home}"><img src="/static/icon.svg" width="40" height="40" alt="">QR Tool</a>
<div class="top-actions">
${switchLang && html`<a href="${switchLang}" lang="${lang === 'da' ? 'en' : 'da'}">${t('otherLang')}</a>`}
${account && html`<form method="post" action="/konto/sprog"><button class="link" name="lang" value="${lang === 'da' ? 'en' : 'da'}" lang="${lang === 'da' ? 'en' : 'da'}">${t('otherLang')}</button></form>
<form method="post" action="/logud"><button class="link">${t('logout')}</button></form>`}
</div>
</header>
<main class="${narrow ? 'narrow' : 'wide'}">
${body}
</main>
<footer class="bottom">
<a href="${links.home}">${t('site')}</a>
<a href="${links.pricing}">${t('pricing')}</a>
<a href="${links.privacy}">${t('privacy')}</a>
<a href="${config.baseUrl}/anmeld?lang=${lang}">${t('report')}</a>
</footer>
</body>
</html>`.toString();
    }

    const errorText = (t, error) => error && html`<p class="notice err" role="alert">${t(error)}</p>`;

    function field({ name, label, hint, value = '', type = 'text', attrs = '' }) {
        return html`<div class="field"><label for="${name}">${label}</label>
${hint && html`<p class="hint" id="${name}-hint">${hint}</p>`}
<input id="${name}" name="${name}" type="${type}" value="${value}"${hint && html` aria-describedby="${name}-hint"`} ${raw(attrs)}></div>`;
    }

    function message(lang, { title, text, extra = null, tone = '' }) {
        return page({ lang, title, body: html`<div class="sheet ${tone}"><h1>${title}</h1><p>${text}</p>${extra}</div>` });
    }

    function login(lang, { error, email = '' } = {}) {
        const t = translator(lang);
        return page({
            lang, title: t('loginTitle'), switchLang: `/?lang=${lang === 'da' ? 'en' : 'da'}`,
            body: html`<div class="sheet"><h1>${t('loginTitle')}</h1><p>${t('loginIntro')}</p>${errorText(t, error)}
<form method="post" action="/login"><input type="hidden" name="lang" value="${lang}">
${field({ name: 'email', label: t('email'), type: 'email', value: email, attrs: 'required autocomplete="email" maxlength="254"' })}
<button class="btn">${t('sendLink')}</button></form></div>`
        });
    }

    function confirmLogin(lang, token) {
        const t = translator(lang);
        return page({
            lang, title: t('confirmTitle'),
            body: html`<div class="sheet"><h1>${t('confirmTitle')}</h1><p>${t('confirmText')}</p>
<form method="post" action="/login/${token}"><button class="btn">${t('confirmButton')}</button></form></div>`
        });
    }

    const status = (t, code) => {
        const key = { blocked: 'stateBlocked', flagged: 'stateFlagged' }[code.state] || 'stateActive';
        return html`<span class="status ${key}">${t(key)}</span>`;
    };

    const shortUrl = slug => `${config.redirectUrl}/k/${slug}`;
    const withoutScheme = url => url.replace(/^https?:\/\//, '');

    const storeName = item => (item.store === 'play_store' ? 'Google Play' : 'App Store');

    // A subscription bought in the app. Nothing is sold here while it can still charge.
    function storePanel(t, account, item, open) {
        const store = storeName(item);
        const notice = !open ? 'storeStopped' : item.status === 'past_due' && 'storePastDue';
        return html`<section class="sheet"><h2>${t('subscription')}</h2><p><strong>${store}.</strong>
${open && item.ends_at && t(item.cancels ? 'ends' : 'renews', { date: dateText(item.ends_at, account.lang) })}</p>
${notice && html`<p class="notice warn">${t(notice, { store })}</p>`}
<p>${t('storeManaged', { store })}</p>
${item.manage_url && html`<p><a class="btn secondary" href="${item.manage_url}" rel="noreferrer">${t('storeOpen', { store })}</a></p>`}
${account.stripe_customer_id && html`<form method="post" action="/konto/betaling"><button class="link">${t('manage')}</button></form>`}</section>`;
    }

    function subscriptionPanel(t, account, subscription, codes, waiting) {
        const { lang } = account;
        if (subscription) {
            const plan = { month: 'planMonth', year: 'planYear' }[subscription.plan] || 'planOther';
            return html`<section class="sheet"><h2>${t('subscription')}</h2><p><strong>${t(plan)}</strong>
${subscription.ends_at && t(subscription.cancels ? 'ends' : 'renews', { date: dateText(subscription.ends_at, lang) })}</p>
${subscription.status === 'past_due' && html`<p class="notice warn">${t('pastDue')}</p>`}
<form method="post" action="/konto/betaling"><button class="btn secondary">${t('manage')}</button></form></section>`;
        }
        return html`<section class="sheet">${waiting ? html`<p class="notice" role="status">${t('waiting')}</p>`
            : codes.length > 0 && html`<p class="notice warn">${t('endedNotice')}</p>`}
<h2>${t('choosePlan')}</h2><p>${t('chooseText', { max: config.maxCodes })}</p>
<form method="post" action="/konto/abonnement" class="plans">
<button class="btn" name="plan" value="year">${t('buyYear')}</button>
<button class="btn secondary" name="plan" value="month">${t('buyMonth')}</button></form>
<p class="hint">${t('yearNote')}</p>
${account.stripe_customer_id && html`<form method="post" action="/konto/betaling"><button class="link">${t('manage')}</button></form>`}</section>`;
    }

    function account(user, { subscription, store, storeOpen, open, codes, waiting, deleteBlocker, error, form = {}, deleteError }) {
        const { lang } = user;
        const t = translator(lang);
        const create = codes.length >= config.maxCodes
            ? html`<p class="notice">${t('maxReached', { max: config.maxCodes })}</p>`
            : html`<form method="post" action="/konto/koder">${errorText(t, error)}
${field({ name: 'name', label: t('name'), hint: t('nameHint'), value: form.name, attrs: 'required maxlength="80"' })}
${field({ name: 'target', label: t('target'), hint: t('targetHint'), value: form.target, attrs: 'required inputmode="url" maxlength="2000" placeholder="https://"' })}
<button class="btn">${t('create')}</button></form>`;
        return page({
            lang, title: t('accountTitle'), account: true, narrow: false,
            body: html`<h1>${t('accountTitle')}</h1><p class="lead">${user.email}</p>
${(subscription || !store) && subscriptionPanel(t, user, subscription, codes, waiting)}
${store && storePanel(t, user, store, storeOpen)}
${open && html`<section class="sheet"><h2>${t('newCode')}</h2>${create}</section>`}
${codes.length > 0 ? html`<ul class="codes">${codes.map(code => html`<li><a class="code" href="/konto/koder/${code.id}">
<img src="/konto/koder/${code.id}/qr.svg" width="88" height="88" alt="" loading="lazy">
<span class="code-text"><strong>${code.name}</strong><span class="url">${withoutScheme(code.target)}</span>
<span class="meta">${status(t, code)}${open && html`<span>${code.total === 1 ? t('scansOne') : t('scansOf', { n: number(code.total, lang) })}</span>`}</span></span></a></li>`)}</ul>`
        : open && html`<p class="empty">${t('noCodes')}</p>`}
<details class="danger"${deleteError && raw(' open')}><summary>${t('deleteAccount')}</summary>
<p>${t('deleteAccountText')}</p>${store?.cancels === 1 && store.ends_at && html`<p>${t('deleteStoreLeft', { store: storeName(store), date: dateText(store.ends_at, lang) })}</p>`}
${deleteError !== deleteBlocker && errorText(t, deleteError)}
${!deleteBlocker ? html`<form method="post" action="/konto/slet"><label class="check"><input type="checkbox" name="confirm" value="1" required>${t('deleteAccountConfirm')}</label>
<button class="btn danger-btn">${t('deleteAccount')}</button></form>` : html`<p${deleteError && raw(' class="notice err" role="alert"')}>${t(deleteBlocker)}</p>`}</details>`
        });
    }

    function code(user, { code: item, subscription, days, total, recent, saved, error, form }) {
        const { lang } = user;
        const t = translator(lang);
        const url = shortUrl(item.slug);
        const values = form || item;
        const edit = item.state === 'blocked' ? html`<p class="notice err">${t('blockedNotice')}</p>
<p class="url">${item.target}</p>`
            : html`${subscription && item.state === 'flagged' && html`<p class="notice warn">${t('flaggedNotice')}${item.state_by === 'auto' && ` ${t('flaggedRecheck')}`}</p>`}
${!subscription ? html`<p class="notice warn">${t(item.state === 'flagged' ? 'flaggedEnded' : 'endedNotice')}</p>
<p>${t('opens')}<br><span class="url">${item.target}</span></p><p><a class="btn" href="/konto">${t('restart')}</a></p>`
        : html`<form method="post" action="/konto/koder/${item.id}">
${field({ name: 'target', label: t('target'), hint: t('targetHint'), value: values.target, attrs: 'required inputmode="url" maxlength="2000"' })}
${field({ name: 'name', label: t('name'), value: values.name, attrs: 'required maxlength="80"' })}
<button class="btn">${t('save')}</button></form>`}`;
        return page({
            lang, title: item.name, account: true, narrow: false,
            body: html`<p><a href="/konto">${t('backToCodes')}</a></p><h1>${item.name}</h1>
<p>${status(t, item)}</p>${saved && html`<p class="notice ok" role="status">${t('saved')}</p>`}${errorText(t, error)}
<div class="split"><section class="paper"><img id="qr" src="/konto/koder/${item.id}/qr.svg" width="280" height="280" alt="${t('qrAlt', { url })}">
<div class="paper-actions"><a class="btn" href="/konto/koder/${item.id}/qr.svg" download="qr-${item.slug}.svg">${t('downloadSvg')}</a>
<button class="btn secondary" id="png" type="button" data-name="qr-${item.slug}.png" hidden>${t('downloadPng')}</button></div></section>
<section class="sheet">${edit}</section></div>
<section class="sheet"><h2>${t('address')}</h2><p class="url"><strong>${url}</strong></p><p>${t('addressHint')} <a href="${site(lang).home}">${t('openGenerator')}</a></p></section>
${subscription && html`<section class="sheet"><h2>${t('perDay')}</h2><dl class="numbers"><div><dt>${t('scansTotal')}</dt><dd>${number(total, lang)}</dd></div>
<div><dt>${t('scans30')}</dt><dd>${number(recent, lang)}</dd></div></dl>
${days.length > 0 ? html`<table><thead><tr><th scope="col">${t('day')}</th><th scope="col">${t('count')}</th></tr></thead>
<tbody>${days.map(row => html`<tr><td>${dateText(Date.parse(`${row.day}T12:00:00Z`), lang)}</td><td>${number(row.count, lang)}</td></tr>`)}</tbody></table>`
        : html`<p>${t('noScans')}</p>`}<p class="hint">${t('countNote')}</p></section>`}
<details class="danger"><summary>${t('deleteCode')}</summary>${item.state === 'blocked' ? html`<p>${t('deleteBlocked')}</p>` : html`<p>${t('deleteCodeText')}</p>
<form method="post" action="/konto/koder/${item.id}/slet"><label class="check"><input type="checkbox" name="confirm" value="1" required>${t('deleteCodeConfirm')}</label>
<button class="btn danger-btn">${t('deleteCode')}</button></form>`}</details>
<script src="/static/code.js" defer></script>`
        });
    }

    function scanWarning(lang, item) {
        const t = translator(lang);
        return page({
            lang, title: t('warningTitle'),
            body: html`<div class="sheet alarm"><h1>${t('warningTitle')}</h1><p>${t('warningText')}</p>
<p>${t('warningTarget')}<br><strong class="host">${new URL(item.target).hostname}</strong></p><p>${t('warningAdvice')}</p>
<div class="paper-actions"><a class="btn" href="${config.baseUrl}/anmeld?kode=${item.slug}&amp;lang=${lang}">${t('reportCode')}</a>
<a class="continue" href="${item.target}" rel="noreferrer nofollow">${t('warningContinue')}</a></div>
${item.state_by === 'auto' && item.state_reason !== 'BLOCKLIST' && html`<p class="hint"><a href="https://cloud.google.com/web-risk/docs/advisory" rel="noreferrer">${t('googleAdvisory')}</a></p>`}</div>`
        });
    }

    function report(lang, { slug = '', error, form = {} } = {}) {
        const t = translator(lang);
        return page({
            lang, title: t('reportTitle'), switchLang: `/anmeld?lang=${lang === 'da' ? 'en' : 'da'}${slug ? `&kode=${encodeURIComponent(slug)}` : ''}`,
            body: html`<div class="sheet"><h1>${t('reportTitle')}</h1><p>${t('reportIntro')}</p>${errorText(t, error)}
<form method="post" action="/anmeld"><input type="hidden" name="lang" value="${lang}">
${field({ name: 'code', label: t('reportSlug'), hint: t('reportSlugHint'), value: form.code ?? (slug && shortUrl(slug)), attrs: 'required maxlength="200"' })}
<fieldset><legend>${t('reportReason')}</legend>${REASONS.map(key => html`<label class="check"><input type="radio" name="reason" value="${key}" required${form.reason === key && raw(' checked')}>${t(key)}</label>`)}</fieldset>
<div class="field"><label for="details">${t('reportDetails')}</label><textarea id="details" name="details" rows="4" maxlength="2000">${form.details}</textarea></div>
${field({ name: 'contact', label: t('reportContact'), type: 'email', value: form.contact, attrs: 'autocomplete="email" maxlength="254"' })}
<button class="btn">${t('reportSend')}</button></form></div>`
        });
    }

    return { account, code, confirmLogin, login, message, report, scanWarning };
}

module.exports = { REASONS, createViews, qrSvg };
