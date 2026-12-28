'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { createAccounts, dayOf } = require('./accounts');
const { createApi } = require('./api');
const { createClientIp } = require('./client-ip');
const { START_REQUEST } = require('./contract');
const { cleanFiles } = require('./database-files');
const { emptyLog, withoutSync } = require('./db');
const { html } = require('./html');
const { createIdentities } = require('./identities');
const { HttpError, createLimiter, createNetworkLimiter, headersFor, readBody } = require('./http');
const { createLoginWays } = require('./login-ways');
const { SESSION_MS, createLogins, parseEmail } = require('./logins');
const mails = require('./mails');
const { alone } = require('./one-writer');
const { sameSecret } = require('./revenuecat');
const { checkReviewAccount } = require('./review');
const { verifyWebhook } = require('./stripe');
const { createStoreDeletions } = require('./store-deletions');
const { translator } = require('./strings');
const { REASONS, createViews, qrSvg } = require('./views');
const { createWithdrawals } = require('./withdrawals');

const DAY = 24 * 60 * 60 * 1000;
const REPORT_KEEP_MS = 365 * DAY;
const GOOGLE_MS = 10 * 60 * 1000; // to finish at Google
const APP_LINK = 'dk.mahoje.qrtool:/login'; // opens the app
// These are answered while another process has the database. Everything else waits for it.
// The only ones that send more than a form.
const WEBHOOKS = ['/stripe/webhook', '/revenuecat/webhook'];
const READS = /^\/(k\/|health(\/|$)|static\/|robots\.txt$)/;
const BOTS = /(?<!cu)bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|monitor|curl|wget/i;

const STATIC = {
    'service.css': [path.join(__dirname, 'static/service.css'), 'text/css; charset=utf-8'],
    'code.js': [path.join(__dirname, 'static/code.js'), 'text/javascript; charset=utf-8'],
    'mail-logo.png': [path.join(__dirname, 'static/mail-logo.png'), 'image/png'],
    'icon.svg': [path.join(__dirname, '../icon.svg'), 'image/svg+xml'],
    'schibsted-grotesk-latin.woff2': [path.join(__dirname, '../fonts/schibsted-grotesk-latin.woff2'), 'font/woff2']
};

function createApp({ db, config, billing, safety, links = null, store = null, send, log = console.error, now = Date.now, maxKeys, writer = alone, identities = createIdentities({ db, log, now }) }) {
    checkReviewAccount(db, config.review);
    const views = createViews(config);
    // Login has its own, and networks are apart from addresses, so nobody can fill one from another.
    const memory = name => ({ name, log, ...(maxKeys && { maxKeys }) });
    const limits = {
        loginNetworks: createNetworkLimiter(now, memory('networks at login')),
        loginEmails: createLimiter(now, memory('email addresses at login')),
        loginGuesses: createLimiter(now, { ...memory('wrong guesses at login codes'), sliding: true }),
        passwords: createLimiter(now, { ...memory('email addresses at login with a password'), sliding: true }),
        formNetworks: createNetworkLimiter(now, memory('networks at the forms')),
        receipts: createLimiter(now, memory('email addresses for receipts')),
        accounts: createLimiter(now, memory('accounts in the app'))
    };
    const ways = createLoginWays({ db, config, identities, isFree: billing.isFree });
    if (config.loginTest) log(ways.note());
    const logins = createLogins({ db, config, ways, send, networks: limits.loginNetworks, emails: limits.loginEmails, codeGuesses: limits.loginGuesses, passwordGuesses: limits.passwords, identities, log, now });
    const storeDeletions = createStoreDeletions({ db, config, store, log, now });
    const accounts = createAccounts({ db, config, billing, safety, storeDeletions, identities, now });
    const withdrawals = createWithdrawals({ db, config, send, log, now });
    const secure = config.baseUrl.startsWith('https:');
    const cookieName = secure ? '__Host-qrtool' : 'qrtool';
    const origins = [...new Set([config.baseUrl, config.redirectUrl])];
    // Checkout and the portal are reached by redirect from a form, which
    // browsers check against form-action too.
    const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; "
        + "form-action 'self' https://checkout.stripe.com https://billing.stripe.com; base-uri 'none'; frame-ancestors 'none'";

    const statements = {
        codeBySlug: db.prepare('SELECT * FROM codes WHERE slug = ?'),
        retired: db.prepare('SELECT blocked FROM retired_slugs WHERE slug = ?'),
        countScan: db.prepare('INSERT INTO scans (code_id, day, count) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET count = count + 1')
    };

    function reply(res, status, body, headers = {}) {
        res.writeHead(status, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Content-Security-Policy': csp,
            'X-Content-Type-Options': 'nosniff',
            'X-Robots-Tag': 'noindex',
            // same-origin, not no-referrer: the latter makes browsers send
            // "Origin: null" with forms, and the origin check below needs it.
            'Referrer-Policy': 'same-origin',
            ...(secure && { 'Strict-Transport-Security': 'max-age=31536000' }),
            ...headers
        });
        res.end(body);
    }
    const redirect = (res, location, headers) => reply(res, 303, '', { Location: location, ...headers });

    function cookie(value, maxAgeMs) {
        return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeMs / 1000)}${secure ? '; Secure' : ''}`;
    }

    const sessionValue = req => new RegExp(`(?:^|;\\s*)${cookieName}=([\\w-]+)`).exec(req.headers.cookie || '')?.[1] || '';

    function languageOf(req, url) {
        const chosen = url.searchParams.get('lang');
        if (chosen === 'da' || chosen === 'en') return chosen;
        // Danish and its neighbours get Danish; everyone else English.
        const first = (req.headers['accept-language'] || 'da').split(',')[0].trim().toLowerCase();
        return /^(da|nb|nn|no|sv|fo)\b/.test(first) ? 'da' : 'en';
    }

    const clientIp = createClientIp({ header: config.clientIpHeader, log, now });
    const api = createApi({ config, billing, safety, accounts, logins, ways, identities, networks: limits.loginNetworks, limiter: limits.accounts, links, clientIp, reply, log });

    function form(req) {
        const { origin } = req.headers;
        if (!origins.includes(origin)) throw new HttpError(403, 'forbidden');
        return new URLSearchParams(req.body.toString('utf8'));
    }

    // ---------------------------------------------------------------- scanning

    // A code keeps opening its target after the subscription ends: it may be
    // printed on something nobody can change. Only the owner's editing and numbers stop.
    async function scan(req, res, { slug }, lang) {
        const code = statements.codeBySlug.get(slug);
        const t = translator(lang);
        const refuse = (status, key) => reply(res, status, views.message(lang, { title: t(`${key}Title`), text: t(`${key}Text`), tone: key === 'blocked' && 'err' }));
        const retired = !code && statements.retired.get(slug);
        if (code ? code.state === 'blocked' : retired?.blocked) return refuse(403, 'blocked');
        if (!code) return retired ? refuse(410, 'deleted') : refuse(404, 'unknown');

        const prefetch = /prefetch|preview/i.test(req.headers['sec-purpose'] || req.headers.purpose || '');
        if (req.method === 'GET' && !prefetch && !BOTS.test(req.headers['user-agent'] || '')) {
            try {
                if (writer.writes()) withoutSync(db, () => statements.countScan.run(code.id, dayOf(now())));
                else writer.count(slug, dayOf(now()));
            } catch (error) {
                log(`scan not counted: ${error.message}`); // the visitor still gets through
            }
        }
        const go = target => reply(res, 302, '', { Location: target, 'Referrer-Policy': 'no-referrer' });
        if (code.state !== 'flagged') return go(code.target);
        if (code.state_by === 'admin' || code.state_reason === 'BLOCKLIST') return reply(res, 200, views.scanWarning(lang, code));

        let verdict = {};
        try {
            verdict = await safety.renew(code);
        } catch (error) {
            log(`warning not renewed: ${error.message}`);
        }
        if (verdict.ours || verdict.threat) return reply(res, 200, views.scanWarning(lang, code, verdict.threat));
        const current = verdict.clean && statements.codeBySlug.get(slug);
        if (current?.state === 'active') return go(current.target);
        return reply(res, 200, views.scanUnchecked(lang, code));
    }

    // ---------------------------------------------------------------- login

    function home(req, res, params, lang) {
        if (logins.sessionAccount(sessionValue(req))) return redirect(res, '/konto');
        return reply(res, 200, views.login(lang));
    }

    async function requestLogin(req, res) {
        const data = form(req);
        const lang = data.get('lang') === 'en' ? 'en' : 'da';
        const t = translator(lang);
        const email = parseEmail(data.get('email'));
        if (!email) return reply(res, 400, views.login(lang, { error: 'emailInvalid', email: data.get('email') }));
        try {
            await logins.sendLink(email, lang, clientIp(req));
        } catch (error) {
            if (!['alreadySent', 'stillSending'].includes(error.key)) throw error;
            return reply(res, 429, views.message(lang, { title: t(`${error.key}Title`), text: t(`${error.key}Text`, error.values) }));
        }
        // The same answer whether or not the address has an account.
        return reply(res, 200, views.message(lang, { title: t('sentTitle'), text: t('sentText', { email }) }));
    }

    function expired(res, lang) {
        const t = translator(lang);
        return reply(res, 410, views.message(lang, {
            title: t('expiredTitle'), text: t('expiredText'), extra: html`<p><a class="btn btn-primary" href="/?lang=${lang}">${t('newLink')}</a></p>`
        }));
    }

    // Mail scanners open links, so opening one only shows a button; pressing it
    // uses the link up.
    function showLogin(req, res, { token }, lang) {
        const chosen = logins.linkLanguage(token);
        return chosen ? reply(res, 200, views.confirmLogin(chosen, token)) : expired(res, lang);
    }

    async function useLogin(req, res, { token }, lang) {
        form(req);
        const session = logins.useLink(token);
        return session ? redirect(res, '/konto', { 'Set-Cookie': cookie(session, SESSION_MS) }) : expired(res, lang);
    }

    async function logout(req, res) {
        form(req);
        logins.endSession(sessionValue(req));
        return redirect(res, '/', { 'Set-Cookie': cookie('', 0) });
    }

    // ---------------------------------------------------------------- Google, for the app

    // The app opens this in the phone's login window. What must be there when Google sends the visitor back is
    // in a cookie: then nobody can finish a login that began in another browser, and nothing is stored here.
    const googleCookie = `${secure ? '__Host-' : ''}qrtool-google`;
    const googleCookieIs = (value, ms) => `${googleCookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ms / 1000}${secure ? '; Secure' : ''}`;
    const sha256 = text => crypto.createHash('sha256').update(text).digest('base64url');

    function checkGoogle(req) {
        const redirectHost = new URL(config.redirectUrl).host;
        const wrongHost = redirectHost !== new URL(config.baseUrl).host && req.headers.host === redirectHost;
        if (!ways.on('google') || wrongHost) throw new HttpError(404, 'notFound');
        if (!limits.loginNetworks.take('google', clientIp(req), 100)) throw new HttpError(429, 'tooMany');
    }

    function startGoogle(req, res, params, lang, url) {
        checkGoogle(req);
        const appChallenge = url.searchParams.get('challenge') || '';
        if (!/^[\w-]{43}$/.test(appChallenge)) throw new HttpError(400, 'error');
        const [state, nonce, verifier] = [1, 2, 3].map(() => crypto.randomBytes(32).toString('base64url'));
        return redirect(res, identities.googleUrl({ state, nonce, challenge: sha256(verifier), lang }), {
            'Set-Cookie': googleCookieIs([state, nonce, verifier, appChallenge, lang].join('.'), GOOGLE_MS)
        });
    }

    async function finishGoogle(req, res, params, _, url) {
        checkGoogle(req);
        const back = query => redirect(res, `${APP_LINK}?${new URLSearchParams(query)}`, { 'Set-Cookie': googleCookieIs('', 0) });
        const kept = new RegExp(`(?:^|;\\s*)${googleCookie}=([\\w.-]+)`).exec(req.headers.cookie || '')?.[1].split('.') || [];
        const [state, nonce, verifier, appChallenge, lang] = kept;
        if (kept.length !== 5 || !sameSecret(url.searchParams.get('state'), state)) return back({ error: 'failed' });
        const code = url.searchParams.get('code');
        if (!code) return back({ error: url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed' });
        try {
            const identity = await identities.identify('google', { code, verifier, nonce });
            // Nothing is kept about somebody who may not go on.
            if (!ways.admits(identity)) return back({ error: 'failed' });
            return back({ code: logins.handOff(identity, appChallenge, lang === 'en' ? 'en' : 'da') });
        } catch (error) {
            if (!(error instanceof HttpError)) log(`login with Google not finished: ${error.message}`);
            return back({ error: 'failed' });
        }
    }

    // ---------------------------------------------------------------- account

    // Wraps a handler that needs a login: handler(account, data, res, params, url).
    const member = handler => async (req, res, params, lang, url) => {
        const data = req.method === 'POST' ? form(req) : null;
        const account = logins.sessionAccount(sessionValue(req));
        if (!account) return redirect(res, '/');
        return handler(account, data, res, params, url);
    };

    function accountPage(res, account, extra = {}, status = 200) {
        return reply(res, status, views.account(account, {
            codes: accounts.listCodes(account), subscription: billing.liveIn(account.id, 'stripe'), store: billing.unfinishedIn(account.id, 'store'),
            storeOpen: Boolean(billing.liveIn(account.id, 'store')), open: billing.hasAccess(account.id), free: billing.isFree(account.id), maxCodes: billing.maxCodesOf(account.id), deleteBlocker: billing.deleteBlocker(account.id), lost: billing.paidPeriodLost(account.id), ...extra
        }));
    }

    function codePage(res, account, code, extra = {}, status = 200) {
        const open = billing.hasAccess(account.id);
        const canClear = safety.canClear(code);
        if (!open) return reply(res, status, views.code(account, { code, open, canClear, ...extra }));
        return reply(res, status, views.code(account, { code, open, canClear, ...accounts.scansOf(code), ...extra }));
    }

    async function createCode(account, data, res) {
        const form = Object.fromEntries(data);
        const { id, error } = await accounts.createCode(account, form);
        // At the maximum the page itself says so instead of showing the form.
        if (error) return accountPage(res, account, { error, form }, 400);
        return redirect(res, `/konto/koder/${id}`);
    }

    async function updateCode(account, data, res, { id }) {
        const code = accounts.ownCode(account, id);
        const form = Object.fromEntries(data);
        const { error } = await accounts.updateCode(account, code, form);
        if (error === 'blockedNotice') return codePage(res, account, code, {}, 403);
        if (error) return codePage(res, account, code, { error, form }, error === 'needSubscription' ? 403 : 400);
        return redirect(res, `/konto/koder/${code.id}?gemt=1`);
    }

    function deleteCode(account, data, res, { id }) {
        const code = accounts.ownCode(account, id);
        const { error } = accounts.deleteCode(code, data.get('confirm') === '1');
        if (error === 'deleteBlocked') return codePage(res, account, code, {}, 403);
        if (error) return codePage(res, account, code, { error }, 400);
        return redirect(res, '/konto');
    }

    async function deleteAccount(account, data, res) {
        const { error, status } = await accounts.deleteAccount(account, data.get('confirm') === '1');
        if (error) return accountPage(res, account, { deleteError: error }, status);
        return redirect(res, '/', { 'Set-Cookie': cookie('', 0) });
    }

    async function subscribe(account, data, res) {
        // A second subscription would charge twice, so an active one goes to the portal,
        // and one bought in the app goes to the page that says where it is managed. An incomplete one was
        // never paid: the portal cannot mend that, but closing its page and opening a new one can.
        const known = billing.unfinishedIn(account.id, 'stripe');
        if (known && known.status !== 'incomplete') return toPortal(account, res);
        if (billing.unfinishedIn(account.id, 'store') || billing.isFree(account.id)) return redirect(res, '/konto');
        const plan = data.get('plan');
        if (plan !== 'month' && plan !== 'year') throw new HttpError(400, 'error');
        // Section 13, part 3: the customer must ask for it to begin within the 14 days.
        if (data.get('start') !== '1') return accountPage(res, account, { startMissing: true }, 400);
        let checkout;
        try {
            checkout = await billing.checkout(account.id, plan);
        } catch (error) {
            return checkoutDown(account, res, error);
        }
        if (!checkout) return redirect(res, '/');
        if (checkout.found === 'existing') return toPortal({ ...account, stripe_customer_id: checkout.customer }, res);
        if (checkout.found === 'pending') return paymentPage(account, res, 409, 'paymentPending');
        // Only now: without a page there is no purchase that this request belongs to.
        db.prepare('UPDATE accounts SET start_requested_at = ?, start_request = ?, start_plan = ? WHERE id = ?').run(now(), START_REQUEST[account.lang], plan, account.id);
        return redirect(res, checkout.url);
    }

    async function toPortal(account, res) {
        let url;
        try {
            url = await billing.portalUrl(account);
        } catch (error) {
            return checkoutDown(account, res, error, { portal: true });
        }
        return redirect(res, url);
    }

    // Says what happened, not only that something failed: the customer must know if a payment was begun.
    // 503 and not 502, because Cloudflare can put its own page in place of a 502.
    function checkoutDown(account, res, error, page) {
        log(`payment page not opened: ${error.message}`);
        billing.noteRefusal(account.id, page);
        return paymentPage(account, res, 503, 'checkoutDown');
    }

    function paymentPage(account, res, status, key) {
        const t = translator(account.lang);
        return reply(res, status, views.message(account.lang, {
            title: t(`${key}Title`), text: t(`${key}Text`), extra: html`<p><a class="btn btn-primary" href="/konto">${t('seeAccount')}</a></p>`
        }));
    }

    async function managePayment(account, data, res) {
        return redirect(res, account.stripe_customer_id ? await billing.portalUrl(account) : '/konto');
    }

    // ---------------------------------------------------------------- reports

    async function sendReport(req, res) {
        const data = form(req);
        const lang = data.get('lang') === 'en' ? 'en' : 'da';
        const t = translator(lang);
        const values = Object.fromEntries(data);
        const fail = error => reply(res, 400, views.report(lang, { error, form: values }));
        const slug = /(?:^|\/k\/)([a-z0-9]{7})\/?$/.exec(String(values.code || '').trim().toLowerCase())?.[1];
        if (!slug) return fail('reportSlugInvalid');
        if (!REASONS.includes(values.reason)) return fail('reportReasonMissing');
        const contact = values.contact ? parseEmail(values.contact) : null;
        if (values.contact && !contact) return fail('emailInvalid');
        if (!limits.formNetworks.take('report', clientIp(req), 10)) throw new HttpError(429, 'tooMany');
        const code = statements.codeBySlug.get(slug);
        if (!code && !statements.retired.get(slug)) return fail('reportSlugUnknown');
        const details = String(values.details || '').slice(0, 2000);
        const { lastInsertRowid } = db.prepare('INSERT INTO reports (slug, reason, details, contact, created_at) VALUES (?, ?, ?, ?, ?)')
            .run(slug, values.reason.replace('reason', '').toLowerCase(), details, contact, now());
        await notifyAbuse(`Anmeldelse nr. ${lastInsertRowid} af en dynamisk QR-kode`, [
            ['Kode', slug], ['Årsag', translator('da')(values.reason)],
            ...(code ? [['Destination', new URL(code.target).hostname], ['Status', code.state]] : [['Status', 'slettet']])
        ]);
        return reply(res, 200, views.message(lang, { title: t('reportThanksTitle'), text: t('reportThanksText') }));
    }

    // The report is already stored, so a mail error is logged and not shown.
    async function notifyAbuse(heading, rows) {
        try {
            await send(config.mail.abuse, mails.abuseNotice({ heading, rows, config }));
        } catch (error) {
            log(`abuse notice not sent: ${error.message}`);
        }
    }

    // ---------------------------------------------------------------- withdrawal

    // Open without a login, and filled in for a customer who has one.
    function showWithdrawal(req, res, params, lang) {
        const email = logins.sessionAccount(sessionValue(req))?.email;
        return reply(res, 200, views.withdraw(lang, { form: { email } }));
    }

    // Three buttons lead here: on to the confirmation, back to the form, and the confirmation itself.
    async function withdraw(req, res) {
        const data = form(req);
        const lang = data.get('lang') === 'en' ? 'en' : 'da';
        const typed = Object.fromEntries(data);
        const { values, error, field } = withdrawals.read(typed);
        if (error) return reply(res, 400, views.withdraw(lang, { error, field, form: typed }));
        const step = data.get('step');
        if (step === 'change') return reply(res, 200, views.withdraw(lang, { form: typed }));
        const key = data.get('key');
        if (step !== 'confirm' || !withdrawals.isKey(key)) return reply(res, 200, views.confirmWithdrawal(lang, { ...values, key: crypto.randomUUID() }));
        const sent = withdrawals.find(key);
        if (sent) return reply(res, 200, views.withdrawn(lang, sent));
        // The receipt goes to an address nobody has proved is theirs, so both have a limit, except
        // the address of somebody who is logged in: a stranger may have used up its receipts.
        // The refusal says how to withdraw anyway: the right does not wait.
        const own = logins.sessionAccount(sessionValue(req))?.email === values.receiptTo;
        const allowed = limits.formNetworks.take('withdraw', clientIp(req), 10) && (own || limits.receipts.take(values.receiptTo, 5, DAY));
        if (!allowed) {
            log('withdrawal refused: limit reached, the visitor was asked to write a mail');
            const t = translator(lang);
            return reply(res, 429, views.message(lang, { title: t('tooManyTitle'), text: t('withdrawTooMany') }));
        }
        return reply(res, 200, views.withdrawn(lang, await withdrawals.submit(values, lang, key)));
    }

    // ---------------------------------------------------------------- the rest

    async function webhook(req, res) {
        const event = verifyWebhook(req.body, req.headers['stripe-signature'], config.stripe.webhookSecret, now());
        if (!event) return reply(res, 400, 'invalid signature', { 'Content-Type': 'text/plain' });
        await billing.handleEvent(event); // an error gives 500, and Stripe tries again
        return reply(res, 200, 'ok', { 'Content-Type': 'text/plain' });
    }

    async function storeWebhook(req, res) {
        if (!config.revenuecat) throw new HttpError(404, 'notFound');
        const plain = (status, text) => reply(res, status, text, { 'Content-Type': 'text/plain' });
        if (!sameSecret(req.headers.authorization, config.revenuecat.webhookSecret)) return plain(401, 'unauthorized');
        const body = req.body.toString('utf8');
        let event;
        try {
            ({ event } = JSON.parse(body));
        } catch {
            return plain(400, 'invalid event');
        }
        if (!event || typeof event !== 'object') return plain(400, 'invalid event');
        await billing.handleStoreEvent(event); // an error gives 500, and RevenueCat tries again
        return plain(200, 'ok');
    }

    function health(req, res) {
        db.prepare('SELECT 1 FROM accounts LIMIT 1').get();
        // The starter only looks. The mark is for when Docker is told ok, and the starter has to know that it was.
        if (!req.headers['x-starter']) {
            writer.mark();
            if (process.connected) process.send('ok');
        }
        return reply(res, 200, 'ok', { 'Content-Type': 'text/plain' });
    }

    // Apart from /health, which restarts the container when it fails: these are for a person to look at.
    const healthOf = part => (req, res) => {
        const problem = part.problem();
        return reply(res, problem ? 503 : 200, problem || 'ok', { 'Content-Type': 'text/plain' });
    };

    function staticFile(req, res, { file }) {
        if (!Object.hasOwn(STATIC, file)) throw new HttpError(404, 'notFound');
        const [source, type] = STATIC[file];
        return reply(res, 200, fs.readFileSync(source), { 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' });
    }

    const routes = [
        ['GET', /^\/k\/(?<slug>[a-z0-9]+)\/?$/, scan],
        ['GET', /^\/$/, home],
        ['POST', /^\/login$/, requestLogin],
        ['GET', /^\/login\/(?<token>[\w-]{43})$/, showLogin],
        ['POST', /^\/login\/(?<token>[\w-]{43})$/, useLogin],
        ['POST', /^\/logud$/, logout],
        ['GET', /^\/app\/login\/google$/, startGoogle],
        ['GET', /^\/app\/login\/google\/callback$/, finishGoogle],
        ['GET', /^\/konto$/, member((account, data, res, params, url) =>
            accountPage(res, account, { waiting: url.searchParams.get('betaling') === 'modtaget' }))],
        ['POST', /^\/konto\/sprog$/, member((account, data, res) => {
            accounts.setLanguage(account, data.get('lang') === 'en' ? 'en' : 'da');
            return redirect(res, '/konto');
        })],
        ['POST', /^\/konto\/koder$/, member(createCode)],
        ['GET', /^\/konto\/koder\/(?<id>\d+)$/, member((account, data, res, { id }, url) =>
            codePage(res, account, accounts.ownCode(account, id), { saved: url.searchParams.has('gemt') }))],
        ['POST', /^\/konto\/koder\/(?<id>\d+)$/, member(updateCode)],
        ['POST', /^\/konto\/koder\/(?<id>\d+)\/slet$/, member(deleteCode)],
        ['GET', /^\/konto\/koder\/(?<id>\d+)\/qr\.svg$/, member((account, data, res, { id }) =>
            reply(res, 200, qrSvg(`${config.redirectUrl}/k/${accounts.ownCode(account, id).slug}`), { 'Content-Type': 'image/svg+xml' }))],
        ['POST', /^\/konto\/abonnement$/, member(subscribe)],
        ['POST', /^\/konto\/betaling$/, member(managePayment)],
        ['POST', /^\/konto\/slet$/, member(deleteAccount)],
        ['GET', /^\/anmeld$/, (req, res, params, lang, url) =>
            reply(res, 200, views.report(lang, { slug: (url.searchParams.get('kode') || '').replace(/[^a-z0-9]/g, '').slice(0, 7) }))],
        ['POST', /^\/anmeld$/, sendReport],
        ['GET', /^\/fortryd$/, showWithdrawal],
        ['POST', /^\/fortryd$/, withdraw],
        ['POST', /^\/stripe\/webhook$/, webhook],
        ['POST', /^\/revenuecat\/webhook$/, storeWebhook],
        ['GET', /^\/health$/, health],
        // The shop's problems are here too, because this one is watched. Only what lies with sales in the app has its own address.
        ['GET', /^\/health\/withdrawals$/, healthOf({ problem: () => [process.env.STARTER_NOTE, writer.problem(), withdrawals.problem(), billing.problem()].filter(Boolean).join('; ') || null })],
        ['GET', /^\/health\/app-sales$/, healthOf({ problem: billing.problemInApp })],
        ['GET', /^\/health\/store-deletions$/, healthOf(storeDeletions)],
        ['GET', /^\/health\/limits$/, healthOf({ problem: () => Object.values(limits).map(limiter => limiter.problem()).find(Boolean) || null })],
        ['GET', /^\/health\/logins$/, healthOf({ problem: () => identities.problem() || logins.problem() })],
        ['GET', /^\/health\/link-check$/, healthOf(links || { problem: () => null })],
        ['GET', /^\/robots\.txt$/, (req, res) => reply(res, 200, 'User-agent: *\nDisallow: /\n', { 'Content-Type': 'text/plain' })],
        ['GET', /^\/static\/(?<file>[\w.-]+)$/, staticFile]
    ];

    async function handle(req, res) {
        let lang = 'da';
        let leave = () => {};
        let url;
        // The whole body first: a request counts as under way from here, and the backup waits for those.
        const enter = async () => {
            if (!['GET', 'HEAD'].includes(req.method)) req.body = await readBody(req, WEBHOOKS.includes(url.pathname) ? 1024 * 1024 : 32 * 1024);
            leave = await writer.enter({ res });
        };
        try {
            url = new URL(req.url, config.baseUrl);
            lang = languageOf(req, url);
            if (url.pathname.startsWith('/api/')) return void await api.handle(req, res, url, lang, enter);
            const method = req.method === 'HEAD' ? 'GET' : req.method;
            if (method !== 'GET' || !READS.test(url.pathname)) await enter();
            for (const [verb, pattern, handler] of routes) {
                const match = verb === method && pattern.exec(url.pathname);
                if (match) return void await handler(req, res, match.groups || {}, lang, url);
            }
            throw new HttpError(404, 'notFound');
        } catch (error) {
            const known = error instanceof HttpError;
            // The path can hold a login token, so only its first part is logged.
            if (!known) log(`${req.method} /${req.url.split('/')[1].split('?')[0]}: ${error.message}`);
            if (res.headersSent) return void res.end();
            const t = translator(lang);
            const key = known ? error.key : 'error';
            const text = key === 'needSubscription' ? { title: t('choosePlan'), text: t(key) } : { title: t(`${key}Title`), text: t(`${key}Text`) };
            // The period may end today, so a visitor who cannot use the function is told the other way.
            if (/^\/fortryd\b/.test(req.url)) text.text += ` ${t('withdrawByMail')}`;
            reply(res, known ? error.status : 500, views.message(lang, text), headersFor(key));
        } finally {
            leave();
        }
    }

    async function maintain() {
        writer.writeCounts?.();
        logins.logMails();
        logins.clean();
        db.prepare('DELETE FROM reports WHERE handled_at <= ?').run(now() - REPORT_KEEP_MS);
        db.prepare('DELETE FROM stripe_events WHERE received_at <= ?').run(now() - 90 * DAY);
        for (const limiter of Object.values(limits)) limiter.clean();
        links?.forget();
        safety.forget();
        cleanFiles(db, { now: now() });
        emptyLog(db); // what was deleted since the last round
        await withdrawals.maintain();
        await billing.askAgain();
        for (const slug of await safety.sweep()) {
            const code = statements.codeBySlug.get(slug);
            // The owner may have deleted or corrected it while later codes were looked up.
            if (code?.state !== 'flagged') continue;
            await notifyAbuse('En dynamisk QR-kode viser nu en advarsel', [
                ['Kode', slug], ['Årsag', code.state_reason], ['Destination', new URL(code.target).hostname]
            ]);
        }
        await billing.refreshStores();
        await storeDeletions.maintain();
        await identities.maintain();
    }

    return { handle, maintain };
}

module.exports = { createApp };
