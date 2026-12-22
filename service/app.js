'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { transaction } = require('./db');
const mails = require('./mails');
const { parseTarget } = require('./safety');
const { verifyWebhook } = require('./stripe');
const { html } = require('./html');
const { translator } = require('./strings');
const { REASONS, createViews, qrSvg } = require('./views');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LOGIN_MS = 15 * 60 * 1000;
const SESSION_MS = 30 * DAY;
const REPORT_KEEP_MS = 365 * DAY;
const SLUG_ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'; // no 0/o, 1/i/l
const SLUG_LENGTH = 7;
const BOTS = /(?<!cu)bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|monitor|curl|wget/i;

const STATIC = {
    'service.css': [path.join(__dirname, 'static/service.css'), 'text/css; charset=utf-8'],
    'code.js': [path.join(__dirname, 'static/code.js'), 'text/javascript; charset=utf-8'],
    'mail-logo.png': [path.join(__dirname, 'static/mail-logo.png'), 'image/png'],
    'icon.svg': [path.join(__dirname, '../icon.svg'), 'image/svg+xml'],
    'schibsted-grotesk-latin.woff2': [path.join(__dirname, '../fonts/schibsted-grotesk-latin.woff2'), 'font/woff2']
};

const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');
const dayOf = ms => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen' }).format(ms);

function parseEmail(input) {
    const email = String(input || '').trim().toLowerCase();
    return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(email) ? email : null;
}

class HttpError extends Error {
    constructor(status, key) {
        super(key);
        this.status = status;
        this.key = key;
    }
}

function readBody(req, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > limit) reject(new HttpError(413, 'error'));
            else chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

function createLimiter(now) {
    const hits = new Map();
    // Returns the counter, so the caller can give the hit back, or null at the limit.
    const take = (key, max, windowMs = HOUR) => {
        let entry = hits.get(key);
        if (!entry || entry.until <= now()) {
            entry = { count: 0, until: now() + windowMs };
            hits.set(key, entry);
        }
        if (entry.count >= max) return null;
        entry.count += 1;
        return entry;
    };
    const clean = () => {
        for (const [key, entry] of hits) if (entry.until <= now()) hits.delete(key);
    };
    return { take, clean };
}

function createApp({ db, config, billing, safety, send, log = console.error, now = Date.now }) {
    const views = createViews(config);
    const limiter = createLimiter(now);
    const sending = new Map(); // address -> login mails the mail server has not answered for
    const secure = config.baseUrl.startsWith('https:');
    const cookieName = secure ? '__Host-qrtool' : 'qrtool';
    const origins = [...new Set([config.baseUrl, config.redirectUrl])];
    const ownHosts = origins.map(url => new URL(url).host);
    // Checkout and the portal are reached by redirect from a form, which
    // browsers check against form-action too.
    const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; "
        + "form-action 'self' https://checkout.stripe.com https://billing.stripe.com; base-uri 'none'; frame-ancestors 'none'";

    const statements = {
        codeBySlug: db.prepare('SELECT * FROM codes WHERE slug = ?'),
        retired: db.prepare('SELECT blocked FROM retired_slugs WHERE slug = ?'),
        countScan: db.prepare('INSERT INTO scans (code_id, day, count) VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET count = count + 1'),
        session: db.prepare(`SELECT accounts.* FROM sessions JOIN accounts ON accounts.id = sessions.account_id
            WHERE sessions.hash = ? AND sessions.expires_at > ?`)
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

    function sessionHash(req) {
        const match = new RegExp(`(?:^|;\\s*)${cookieName}=([\\w-]+)`).exec(req.headers.cookie || '');
        return match && sha256(match[1]);
    }

    function languageOf(req, url) {
        const chosen = url.searchParams.get('lang');
        if (chosen === 'da' || chosen === 'en') return chosen;
        // Danish and its neighbours get Danish; everyone else English.
        const first = (req.headers['accept-language'] || 'da').split(',')[0].trim().toLowerCase();
        return /^(da|nb|nn|no|sv|fo)\b/.test(first) ? 'da' : 'en';
    }

    // The proxy appends the address it saw last, so earlier entries can be forged.
    const clientIp = req => String(req.headers[config.clientIpHeader] || '').split(',').at(-1).trim() || req.socket.remoteAddress;

    async function form(req) {
        const { origin } = req.headers;
        if (!origins.includes(origin)) throw new HttpError(403, 'forbidden');
        return new URLSearchParams((await readBody(req, 32 * 1024)).toString('utf8'));
    }

    // ---------------------------------------------------------------- scanning

    // A code keeps opening its target after the subscription ends: it may be
    // printed on something nobody can change. Only the owner's editing and numbers stop.
    function scan(req, res, { slug }, lang) {
        const code = statements.codeBySlug.get(slug);
        const t = translator(lang);
        const refuse = (status, key) => reply(res, status, views.message(lang, { title: t(`${key}Title`), text: t(`${key}Text`) }));
        const retired = !code && statements.retired.get(slug);
        if (code ? code.state === 'blocked' : retired?.blocked) return refuse(403, 'blocked');
        if (!code) return retired ? refuse(410, 'deleted') : refuse(404, 'unknown');

        const prefetch = /prefetch|preview/i.test(req.headers['sec-purpose'] || req.headers.purpose || '');
        if (req.method === 'GET' && !prefetch && !BOTS.test(req.headers['user-agent'] || '')) {
            try {
                statements.countScan.run(code.id, dayOf(now()));
            } catch (error) {
                log(`scan not counted: ${error.message}`); // the visitor still gets through
            }
        }
        if (code.state === 'flagged') return reply(res, 200, views.scanWarning(lang, code));
        return reply(res, 302, '', { Location: code.target, 'Referrer-Policy': 'no-referrer' });
    }

    // ---------------------------------------------------------------- login

    function home(req, res, params, lang) {
        if (statements.session.get(sessionHash(req) || '', now())) return redirect(res, '/konto');
        return reply(res, 200, views.login(lang));
    }

    async function requestLogin(req, res) {
        const data = await form(req);
        const lang = data.get('lang') === 'en' ? 'en' : 'da';
        const t = translator(lang);
        const email = parseEmail(data.get('email'));
        if (!email) return reply(res, 400, views.login(lang, { error: 'emailInvalid', email: data.get('email') }));
        if (!limiter.take(`login-ip:${clientIp(req)}`, 20)) throw new HttpError(429, 'tooMany');
        // Anyone can ask for links to someone else's address. The window is as long
        // as a link lives, so an owner who is refused still has working links in the
        // inbox. The slot is taken before sending, or parallel requests would pass
        // the limit, and given back if the mail fails. Until then nothing may have
        // arrived, so the refusal must not say that links were sent.
        const slot = limiter.take(`login:${email}`, 5, LOGIN_MS);
        if (!slot) {
            const key = sending.has(email) ? 'stillSending' : 'alreadySent';
            return reply(res, 429, views.message(lang, { title: t(`${key}Title`), text: t(`${key}Text`, { email }) }));
        }
        const token = randomToken();
        db.prepare('INSERT INTO login_tokens (hash, email, lang, expires_at) VALUES (?, ?, ?, ?)').run(sha256(token), email, lang, now() + LOGIN_MS);
        sending.set(email, (sending.get(email) || 0) + 1);
        try {
            await send(email, mails.login({ lang, url: `${config.baseUrl}/login/${token}`, config }));
        } catch (error) {
            slot.count -= 1;
            throw error;
        } finally {
            const left = sending.get(email) - 1;
            if (left) sending.set(email, left);
            else sending.delete(email);
        }
        // The same answer whether or not the address has an account.
        return reply(res, 200, views.message(lang, { title: t('sentTitle'), text: t('sentText', { email }) }));
    }

    function expired(res, lang) {
        const t = translator(lang);
        return reply(res, 410, views.message(lang, {
            title: t('expiredTitle'), text: t('expiredText'), extra: html`<p><a class="btn" href="/?lang=${lang}">${t('newLink')}</a></p>`
        }));
    }

    // Mail scanners open links, so opening one only shows a button; pressing it
    // uses the link up.
    function showLogin(req, res, { token }, lang) {
        const row = db.prepare('SELECT lang FROM login_tokens WHERE hash = ? AND expires_at > ?').get(sha256(token), now());
        return row ? reply(res, 200, views.confirmLogin(row.lang, token)) : expired(res, lang);
    }

    async function useLogin(req, res, { token }, lang) {
        await form(req);
        const session = randomToken();
        const done = transaction(db, () => {
            const row = db.prepare('DELETE FROM login_tokens WHERE hash = ? AND expires_at > ? RETURNING email, lang').get(sha256(token), now());
            if (!row) return false;
            db.prepare('INSERT INTO accounts (email, lang, created_at) VALUES (?, ?, ?) ON CONFLICT (email) DO NOTHING').run(row.email, row.lang, now());
            db.prepare('INSERT INTO sessions (hash, account_id, expires_at) SELECT ?, id, ? FROM accounts WHERE email = ?')
                .run(sha256(session), now() + SESSION_MS, row.email);
            return true;
        });
        return done ? redirect(res, '/konto', { 'Set-Cookie': cookie(session, SESSION_MS) }) : expired(res, lang);
    }

    async function logout(req, res) {
        await form(req);
        db.prepare('DELETE FROM sessions WHERE hash = ?').run(sessionHash(req) || '');
        return redirect(res, '/', { 'Set-Cookie': cookie('', 0) });
    }

    // ---------------------------------------------------------------- account

    // Wraps a handler that needs a login: handler(account, data, res, params, url).
    const member = handler => async (req, res, params, lang, url) => {
        const data = req.method === 'POST' ? await form(req) : null;
        const account = statements.session.get(sessionHash(req) || '', now());
        if (!account) return redirect(res, '/');
        return handler(account, data, res, params, url);
    };

    function accountPage(res, account, extra = {}, status = 200) {
        const codes = db.prepare(`SELECT codes.*, coalesce((SELECT sum(count) FROM scans WHERE code_id = codes.id), 0) AS total
            FROM codes WHERE account_id = ? ORDER BY created_at DESC, id DESC`).all(account.id);
        return reply(res, status, views.account(account, {
            subscription: billing.subscriptionOf(account.id), codes, canDelete: billing.canDelete(account.id), ...extra
        }));
    }

    function ownCode(account, id) {
        const code = db.prepare('SELECT * FROM codes WHERE id = ? AND account_id = ?').get(Number(id), account.id);
        if (!code) throw new HttpError(404, 'notFound');
        return code;
    }

    function codePage(res, account, code, extra = {}, status = 200) {
        const subscription = billing.subscriptionOf(account.id);
        if (!subscription) return reply(res, status, views.code(account, { code, subscription, ...extra }));
        const since = dayOf(now() - 29 * DAY);
        const days = db.prepare('SELECT day, count FROM scans WHERE code_id = ? AND day >= ? ORDER BY day DESC').all(code.id, since);
        const { total } = db.prepare('SELECT coalesce(sum(count), 0) AS total FROM scans WHERE code_id = ?').get(code.id);
        return reply(res, status, views.code(account, {
            code, days, total, recent: days.reduce((sum, row) => sum + row.count, 0),
            subscription, ...extra
        }));
    }

    // { name, target, result } or { error }
    async function readCode(data) {
        const name = String(data.get('name') || '').trim();
        if (!name || name.length > 80) return { error: 'nameMissing' };
        const parsed = parseTarget(data.get('target'), ownHosts);
        if (parsed.error) return parsed;
        return { name, target: parsed.url, result: await safety.check(parsed.url) };
    }

    // { checkedAt } or { error }. Call it in the transaction that saves the target:
    // block-domain may have refused the domain and ended the release since the lookup.
    function judge({ target, result }, id = null) {
        const { threat, checked } = safety.recheck(target, result);
        const released = db.prepare('SELECT released_target FROM codes WHERE id = ?').get(id)?.released_target;
        const blocked = db.prepare("SELECT 1 FROM codes WHERE target = ? AND state = 'blocked'").get(target);
        if (target !== released && (threat || blocked)) return { error: 'targetThreat' };
        return { checkedAt: checked ? now() : null };
    }

    function newSlug() {
        for (;;) {
            const slug = Array.from({ length: SLUG_LENGTH }, () => SLUG_ALPHABET[crypto.randomInt(SLUG_ALPHABET.length)]).join('');
            if (!statements.codeBySlug.get(slug) && !statements.retired.get(slug)) return slug;
        }
    }

    async function createCode(account, data, res) {
        const values = Object.fromEntries(data);
        const fail = error => accountPage(res, account, { error, form: values }, 400);
        if (!billing.subscriptionOf(account.id)) throw new HttpError(403, 'needSubscription');
        const read = await readCode(data);
        if (read.error) return fail(read.error);
        const { id, error } = transaction(db, () => {
            const verdict = judge(read);
            if (verdict.error) return verdict;
            const { count } = db.prepare('SELECT count(*) AS count FROM codes WHERE account_id = ?').get(account.id);
            if (count >= config.maxCodes) return { id: null };
            const { lastInsertRowid } = db.prepare('INSERT INTO codes (slug, account_id, name, target, checked_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
                .run(newSlug(), account.id, read.name, read.target, verdict.checkedAt, now(), now());
            return { id: lastInsertRowid };
        });
        if (error) return fail(error);
        return id === null ? accountPage(res, account, {}, 400) : redirect(res, `/konto/koder/${id}`);
    }

    async function updateCode(account, data, res, { id }) {
        const code = ownCode(account, id);
        const fail = (error, status = 400) => codePage(res, account, code, { error, form: Object.fromEntries(data) }, status);
        if (!billing.subscriptionOf(account.id)) return fail('needSubscription', 403);
        if (code.state === 'blocked') return codePage(res, account, code, {}, 403);
        const read = await readCode(data);
        if (read.error) return fail(read.error);
        const { error } = transaction(db, () => {
            const verdict = judge(read, code.id);
            if (verdict.error) return verdict;
            // A destination that was checked and is clean, new or not, lifts an automatic warning;
            // unchecked, the warning waits for the sweep. One set by a person stays until
            // a person lifts it, and so does a block made meanwhile, or a warning set
            // meanwhile on the same target, or one from Web Risk when it cannot be asked.
            db.prepare(`UPDATE codes SET name = ?1, target = ?2, checked_at = ?3, updated_at = ?4,
                    state_reason = CASE WHEN state = 'flagged' AND state_by = 'auto' AND ?3 IS NOT NULL AND (?6 OR target <> ?2) THEN NULL ELSE state_reason END,
                    state_by = CASE WHEN state = 'flagged' AND state_by = 'auto' AND ?3 IS NOT NULL AND (?6 OR target <> ?2) THEN NULL ELSE state_by END,
                    state = CASE WHEN state = 'flagged' AND state_by = 'auto' AND ?3 IS NOT NULL AND (?6 OR target <> ?2) THEN 'active' ELSE state END
                WHERE id = ?5 AND state <> 'blocked'`).run(read.name, read.target, verdict.checkedAt, now(), code.id,
                Number(code.state === 'flagged' && safety.canClear(code.state_reason)));
            return verdict;
        });
        if (error) return fail(error);
        return redirect(res, `/konto/koder/${code.id}?gemt=1`);
    }

    // Slugs are never handed out again: a printed code must not open a
    // stranger's page after its owner deletes it. A blocked one stays blocked.
    const RETIRE = "INSERT OR IGNORE INTO retired_slugs (slug, blocked) SELECT slug, state = 'blocked' FROM codes WHERE";

    function deleteCode(account, data, res, { id }) {
        const code = ownCode(account, id);
        // Deleting it would hide the case from the operator.
        if (code.state === 'blocked') return codePage(res, account, code, {}, 403);
        if (data.get('confirm') !== '1') return codePage(res, account, code, { error: 'confirmMissing' }, 400);
        transaction(db, () => {
            db.prepare(`${RETIRE} id = ?`).run(code.id);
            db.prepare('DELETE FROM codes WHERE id = ?').run(code.id);
        });
        return redirect(res, '/konto');
    }

    async function deleteAccount(account, data, res) {
        const refuse = () => accountPage(res, account, { deleteError: 'deleteAccountFirst' }, 409);
        if (!billing.canDelete(account.id)) return refuse();
        if (data.get('confirm') !== '1') return accountPage(res, account, { deleteError: 'confirmMissing' }, 400);
        const removed = await billing.closeAccount(account.id, () => transaction(db, () => {
            db.prepare(`${RETIRE} account_id = ?`).run(account.id);
            db.prepare('DELETE FROM login_tokens WHERE email = ?').run(account.email);
            db.prepare('DELETE FROM accounts WHERE id = ?').run(account.id);
        }));
        if (!removed) return refuse();
        return redirect(res, '/', { 'Set-Cookie': cookie('', 0) });
    }

    async function subscribe(account, data, res) {
        // A second subscription would charge twice, so an active one goes to the portal.
        if (!billing.canDelete(account.id)) return redirect(res, await billing.portalUrl(account));
        const plan = data.get('plan');
        if (plan !== 'month' && plan !== 'year') throw new HttpError(400, 'error');
        return redirect(res, await billing.checkoutUrl(account.id, plan) || '/');
    }

    async function managePayment(account, data, res) {
        return redirect(res, account.stripe_customer_id ? await billing.portalUrl(account) : '/konto');
    }

    // ---------------------------------------------------------------- reports

    async function sendReport(req, res) {
        const data = await form(req);
        const lang = data.get('lang') === 'en' ? 'en' : 'da';
        const t = translator(lang);
        const values = Object.fromEntries(data);
        const fail = error => reply(res, 400, views.report(lang, { error, form: values }));
        const slug = /(?:^|\/k\/)([a-z0-9]{7})\/?$/.exec(String(values.code || '').trim().toLowerCase())?.[1];
        if (!slug) return fail('reportSlugInvalid');
        if (!REASONS.includes(values.reason)) return fail('reportReasonMissing');
        const contact = values.contact ? parseEmail(values.contact) : null;
        if (values.contact && !contact) return fail('emailInvalid');
        if (!limiter.take(`report:${clientIp(req)}`, 10)) throw new HttpError(429, 'tooMany');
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

    // ---------------------------------------------------------------- the rest

    async function webhook(req, res) {
        const event = verifyWebhook(await readBody(req, 1024 * 1024), req.headers['stripe-signature'], config.stripe.webhookSecret, now());
        if (!event) return reply(res, 400, 'invalid signature', { 'Content-Type': 'text/plain' });
        await billing.handleEvent(event); // an error gives 500, and Stripe tries again
        return reply(res, 200, 'ok', { 'Content-Type': 'text/plain' });
    }

    function health(req, res) {
        db.prepare('SELECT 1 FROM accounts LIMIT 1').get();
        return reply(res, 200, 'ok', { 'Content-Type': 'text/plain' });
    }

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
        ['GET', /^\/konto$/, member((account, data, res, params, url) =>
            accountPage(res, account, { waiting: url.searchParams.get('betaling') === 'modtaget' }))],
        ['POST', /^\/konto\/sprog$/, member((account, data, res) => {
            db.prepare('UPDATE accounts SET lang = ? WHERE id = ?').run(data.get('lang') === 'en' ? 'en' : 'da', account.id);
            return redirect(res, '/konto');
        })],
        ['POST', /^\/konto\/koder$/, member(createCode)],
        ['GET', /^\/konto\/koder\/(?<id>\d+)$/, member((account, data, res, { id }, url) =>
            codePage(res, account, ownCode(account, id), { saved: url.searchParams.has('gemt') }))],
        ['POST', /^\/konto\/koder\/(?<id>\d+)$/, member(updateCode)],
        ['POST', /^\/konto\/koder\/(?<id>\d+)\/slet$/, member(deleteCode)],
        ['GET', /^\/konto\/koder\/(?<id>\d+)\/qr\.svg$/, member((account, data, res, { id }) =>
            reply(res, 200, qrSvg(`${config.redirectUrl}/k/${ownCode(account, id).slug}`), { 'Content-Type': 'image/svg+xml' }))],
        ['POST', /^\/konto\/abonnement$/, member(subscribe)],
        ['POST', /^\/konto\/betaling$/, member(managePayment)],
        ['POST', /^\/konto\/slet$/, member(deleteAccount)],
        ['GET', /^\/anmeld$/, (req, res, params, lang, url) =>
            reply(res, 200, views.report(lang, { slug: (url.searchParams.get('kode') || '').replace(/[^a-z0-9]/g, '').slice(0, 7) }))],
        ['POST', /^\/anmeld$/, sendReport],
        ['POST', /^\/stripe\/webhook$/, webhook],
        ['GET', /^\/health$/, health],
        ['GET', /^\/robots\.txt$/, (req, res) => reply(res, 200, 'User-agent: *\nDisallow: /\n', { 'Content-Type': 'text/plain' })],
        ['GET', /^\/static\/(?<file>[\w.-]+)$/, staticFile]
    ];

    async function handle(req, res) {
        let lang = 'da';
        try {
            const url = new URL(req.url, config.baseUrl);
            lang = languageOf(req, url);
            const method = req.method === 'HEAD' ? 'GET' : req.method;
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
            reply(res, known ? error.status : 500, views.message(lang, text));
        }
    }

    async function maintain() {
        db.prepare('DELETE FROM login_tokens WHERE expires_at <= ?').run(now());
        db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
        db.prepare('DELETE FROM reports WHERE handled_at <= ?').run(now() - REPORT_KEEP_MS);
        db.prepare('DELETE FROM stripe_events WHERE received_at <= ?').run(now() - 90 * DAY);
        limiter.clean();
        for (const slug of await safety.sweep()) {
            const code = statements.codeBySlug.get(slug);
            // The owner may have deleted or corrected it while later codes were looked up.
            if (code?.state !== 'flagged') continue;
            await notifyAbuse('En dynamisk QR-kode viser nu en advarsel', [
                ['Kode', slug], ['Årsag', code.state_reason], ['Destination', new URL(code.target).hostname]
            ]);
        }
    }

    return { handle, maintain };
}

module.exports = { createApp };
