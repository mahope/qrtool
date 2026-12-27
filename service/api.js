'use strict';

const crypto = require('node:crypto');
const { HttpError, headersFor } = require('./http');
const { parseEmail } = require('./logins');
const { MAX, MIN, passwordProblem } = require('./passwords');
const { strings, translator } = require('./strings');
const { dateText, storeName } = require('./views');

const iso = ms => (ms === null ? null : new Date(ms).toISOString());

// The app's API under /api/v1. It reads the token from Authorization and never a
// cookie, so no website can act for a visitor, and it sends no CORS headers.
// The rules are in accounts.js, logins.js and billing.js, shared with the pages.
function createApi({ config, billing, safety, accounts, logins, ways, identities, networks, limiter, links, clientIp, reply, log }) {
    const accountHost = new URL(config.baseUrl).host;
    const redirectHost = new URL(config.redirectUrl).host;

    const json = (res, status, body, headers = {}) =>
        reply(res, status, JSON.stringify(body), { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    const done = res => reply(res, 204);

    // needSubscription -> need_subscription. The app depends on these words: they are
    // listed in docs/dynamic-codes.md, and test/service-api.test.js holds them in place.
    const codeOf = key => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);

    function textOf(lang, key, values) {
        const name = [`${key}Api`, key, `${key}Text`].find(candidate => Object.hasOwn(strings[lang], candidate));
        return translator(lang)(name, values);
    }

    function readJson(req) {
        let body;
        try {
            body = JSON.parse(req.body.toString('utf8'));
        } catch {
            // Refused below.
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'badRequest');
        return body;
    }

    // The fields that were sent, all of them text.
    function texts(body, ...names) {
        const sent = names.filter(name => body[name] !== undefined);
        if (sent.some(name => typeof body[name] !== 'string')) throw new HttpError(400, 'badRequest');
        return Object.fromEntries(sent.map(name => [name, body[name]]));
    }

    function languageIn(body, fallback) {
        if (body.lang === undefined) return fallback;
        if (body.lang !== 'da' && body.lang !== 'en') throw new HttpError(400, 'badRequest');
        return body.lang;
    }

    // -------------------------------------------------------------- answers

    // paying: a payment on the site can be under way, so another purchase could be one too many.
    function accountJson(account, { paying = false } = {}) {
        const t = translator(account.lang);
        const sub = billing.subscriptionOf(account.id) || billing.unfinishedIn(account.id, 'stripe') || billing.unfinishedIn(account.id, 'store');
        const free = billing.isFree(account.id);
        const blocker = billing.deleteBlocker(account.id);
        const lost = blocker ? null : billing.paidPeriodLost(account.id);
        return {
            email: account.email,
            lang: account.lang,
            appUserId: account.app_user_id,
            // Always a number: the app cannot read the account without one.
            maxCodes: free ? Number.MAX_SAFE_INTEGER : config.maxCodes,
            // A real one comes first, because it can still charge and must be managed.
            subscription: sub ? {
                active: billing.hasAccess(account.id),
                source: sub.source,
                store: sub.store,
                status: sub.status,
                plan: sub.plan,
                endsAt: iso(sub.ends_at),
                renews: !sub.cancels,
                manageUrl: sub.source === 'store' ? sub.manage_url : `${config.baseUrl}/konto`
            } : free ? { active: true, source: 'free', store: null, status: 'active', plan: null, endsAt: null, renews: false, manageUrl: null } : null,
            // Also after the subscription has ended: the invoices are still there.
            canManagePayment: Boolean(account.stripe_customer_id),
            logins: logins.waysIn(account.id),
            // False also when a purchase could not be registered here.
            canSubscribe: Boolean(config.revenuecat) && !sub && !free && !paying,
            deletion: {
                allowed: !blocker, code: blocker && codeOf(blocker),
                message: lost ? t('deleteStoreLeft', { store: storeName(lost), date: dateText(lost.ends_at, account.lang) }) : blocker && t(blocker)
            }
        };
    }

    function noticeOf(t, code, open) {
        if (code.state === 'blocked') return t('blockedNotice');
        if (code.state !== 'flagged') return null;
        if (!safety.canClear(code)) return t('flaggedStays');
        return open ? `${t('flaggedNotice')} ${t('flaggedRecheck')}` : t('flaggedEndedApi');
    }

    // Without access the owner does not see numbers, as on the pages.
    function codeJson(account, code, total) {
        const open = billing.hasAccess(account.id);
        return {
            id: code.id,
            url: `${config.redirectUrl}/k/${code.slug}`,
            name: code.name,
            target: code.target,
            state: code.state,
            notice: noticeOf(translator(account.lang), code, open),
            scans: open ? total : null,
            createdAt: iso(code.created_at),
            updatedAt: iso(code.updated_at)
        };
    }

    const oneCode = (account, id) => {
        const code = accounts.ownCode(account, id);
        return codeJson(account, code, accounts.scansOf(code).total);
    };

    // -------------------------------------------------------------- requests

    async function requestLogin(req, res, params, url, lang) {
        const body = readJson(req);
        const { password, ...rest } = texts(body, 'email', 'password', 'link');
        const email = parseEmail(rest.email);
        if (!email) throw new HttpError(400, 'emailInvalid');
        const chosen = languageIn(body, lang);
        if (password !== undefined) {
            // Not ignored: the customer would believe that they had a password.
            if (!ways.mayChoose(config.loginTest && logins.tokenAccount(tokenOf(req)), email)) throw new HttpError(404, 'notFound');
            const problem = passwordProblem(password, email);
            if (problem) throw new HttpError(400, problem, { min: MIN, max: MAX });
        }
        // The same answer whether or not the address has an account.
        return json(res, 202, await logins.sendCode(email, chosen, clientIp(req), { password, link: rest.link }));
    }

    async function passwordLogin(req, res) {
        if (!ways.on('password')) throw new HttpError(404, 'notFound');
        const { email: given, password = '' } = texts(readJson(req), 'email', 'password');
        const email = parseEmail(given);
        if (!email) throw new HttpError(400, 'emailInvalid');
        return json(res, 200, { token: await logins.usePassword(email, password, clientIp(req)) });
    }

    async function verifyLogin(req, res) {
        const body = readJson(req);
        const { loginId = '', code = '' } = texts(body, 'loginId', 'code');
        const { logoutOthers = false } = body;
        if (typeof logoutOthers !== 'boolean') throw new HttpError(400, 'badRequest');
        return json(res, 200, { token: logins.useCode(loginId, code, clientIp(req), { logoutOthers }) });
    }

    // The app has been to Google and back: it trades what it got for a token.
    async function useHandoff(req, res) {
        if (!ways.on('google')) throw new HttpError(404, 'notFound');
        if (!networks.take('handoff', clientIp(req), 100)) throw new HttpError(429, 'tooMany');
        const { code = '', verifier = '' } = texts(readJson(req), 'code', 'verifier');
        return json(res, 200, { token: logins.useHandoff(code, verifier) });
    }

    async function appleLogin(req, res, params, url, lang) {
        if (!ways.on('apple')) throw new HttpError(404, 'notFound');
        if (!networks.take('apple', clientIp(req), 100)) throw new HttpError(429, 'tooMany');
        const body = readJson(req);
        const { authorizationCode = '', identityToken = '', nonce = '' } = texts(body, 'authorizationCode', 'identityToken', 'nonce');
        const chosen = languageIn(body, lang);
        return json(res, 200, { token: logins.enter(await identities.identify('apple', { authorizationCode, identityToken, nonce }), chosen) });
    }

    const tokenOf = req => /^Bearer +([\w-]+)$/i.exec(req.headers.authorization || '')?.[1] || '';

    // For each token, so a stranger who has one cannot use up the owner's.
    function limitLogouts(req) {
        if (!limiter.take(`logout:${crypto.createHash('sha256').update(tokenOf(req)).digest('hex')}`, 10)) throw new HttpError(429, 'tooMany');
    }

    // Wraps a handler that needs a token: handler(account, req, res, params, url).
    const member = handler => (req, res, params, url) => {
        const account = logins.tokenAccount(tokenOf(req));
        if (!account) throw new HttpError(401, 'unauthorized');
        req.accountLang = account.lang;
        return handler(account, req, res, params, url);
    };

    function refuse(error) {
        const status = { needSubscription: 403, blockedNotice: 403, deleteBlocked: 403, maxReached: 409 }[error] || 400;
        throw new HttpError(status, error, { max: config.maxCodes });
    }

    async function createCode(account, req, res) {
        const { id, error } = await accounts.createCode(account, texts(readJson(req), 'name', 'target'));
        return error ? refuse(error) : json(res, 201, oneCode(account, id));
    }

    // A field that is left out keeps its value.
    async function updateCode(account, req, res, { id }) {
        const changes = texts(readJson(req), 'name', 'target');
        const code = accounts.ownCode(account, id);
        const { error } = await accounts.updateCode(account, code, { name: code.name, target: code.target, ...changes });
        return error ? refuse(error) : json(res, 200, oneCode(account, id));
    }

    function deleteCode(account, req, res, { id }, url) {
        const { error } = accounts.deleteCode(accounts.ownCode(account, id), url.searchParams.get('confirm') === '1');
        return error ? refuse(error) : done(res);
    }

    function scans(account, req, res, { id }) {
        const code = accounts.ownCode(account, id);
        if (!billing.hasAccess(account.id)) return refuse('needSubscription');
        return json(res, 200, accounts.scansOf(code));
    }

    async function setLanguage(account, req, res) {
        const lang = languageIn(readJson(req), account.lang);
        accounts.setLanguage(account, lang);
        return json(res, 200, accountJson({ ...account, lang }));
    }

    async function deleteAccount(account, req, res, params, url) {
        const { error, status } = await accounts.deleteAccount(account, url.searchParams.get('confirm') === '1');
        if (error) throw new HttpError(status, error);
        return done(res);
    }

    // Right before a purchase, and right after it, when the webhook can be a minute away.
    // With ?watching=1 the app only looks for a purchase. The answer never says that it may sell, and it has a limit of its own.
    async function refresh(account, req, res, params, url) {
        if (!config.revenuecat) throw new HttpError(404, 'notFound');
        const watching = url.searchParams.get('watching') === '1';
        if (!limiter.take(`${watching ? 'watching' : 'refresh'}:${account.id}`, 30)) throw new HttpError(429, 'tooMany');
        const paying = await billing.refresh(account.id, { watching, started: req.began }) || watching;
        // Deleted while this waited: nothing may be sold to it. Its number can be another account's by now, the token cannot.
        const current = logins.tokenAccount(tokenOf(req));
        if (!current) throw new HttpError(401, 'unauthorized');
        return json(res, 200, accountJson(current, { paying }));
    }

    // For a subscription bought on the site: the app opens the portal without a login
    // there. It returns to a page in dist/app/ (app-pages.js), because /konto also sells.
    async function manage(account, req, res) {
        if (!account.stripe_customer_id) throw new HttpError(409, 'nothingToManage');
        if (!limiter.take(`manage:${account.id}`, 20)) throw new HttpError(429, 'tooMany');
        let url;
        try {
            url = await billing.portalUrl(account, {
                returnUrl: `${config.siteUrl}/app/${account.lang === 'da' ? 'faerdig' : 'en/done'}`,
                configuration: config.stripe.appPortalConfiguration
            });
        } catch (error) {
            log(`customer portal not opened: ${error.message}`);
            throw new HttpError(502, 'portalDown');
        }
        return json(res, 200, { url });
    }

    // Without a login, and nothing says who asks. Always one address, and only our own verdict
    // on it: the limits keep this from being a free Web Risk for others. They leave room for
    // mobile networks, where many customers share one address.
    async function checkLink(req, res) {
        if (!links) throw new HttpError(404, 'notFound');
        // A page elsewhere cannot send this type without asking first, so it cannot use up the limits through its visitors.
        if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] || '')) throw new HttpError(400, 'badRequest');
        const network = clientIp(req);
        if (!links.allow(network)) throw new HttpError(429, 'tooMany');
        const answer = await links.check(texts(readJson(req), 'url').url, network);
        if (!answer) throw new HttpError(400, 'badRequest');
        return json(res, 200, answer);
    }

    const routes = [
        ['POST', /^\/links\/check$/, checkLink],
        ['POST', /^\/login$/, requestLogin],
        ['POST', /^\/login\/verify$/, verifyLogin],
        ['POST', /^\/login\/password$/, passwordLogin],
        ['POST', /^\/login\/handoff$/, useHandoff],
        ['POST', /^\/login\/apple$/, appleLogin],
        // So that the app only shows the buttons that work.
        ['GET', /^\/logins$/, (req, res) => json(res, 200, { password: ways.on('password'), google: ways.on('google'), apple: ways.on('apple') })],
        // Also while it is switched off here: it is the customer's. A code by mail always works.
        ['DELETE', /^\/account\/logins\/(?<way>password|google|apple)$/, member((account, req, res, { way }) => {
            limitLogouts(req);
            logins.removeWay(account, way, tokenOf(req));
            return json(res, 200, accountJson(account));
        })],
        ['POST', /^\/logout$/, member((account, req, res) => {
            logins.endToken(tokenOf(req));
            return done(res);
        })],
        ['POST', /^\/logout\/others$/, member((account, req, res) => {
            limitLogouts(req);
            logins.endOthers(account, tokenOf(req));
            return done(res);
        })],
        ['GET', /^\/account$/, member((account, req, res) => json(res, 200, accountJson(account)))],
        ['PATCH', /^\/account$/, member(setLanguage)],
        ['DELETE', /^\/account$/, member(deleteAccount)],
        ['POST', /^\/account\/refresh$/, member(refresh)],
        ['POST', /^\/account\/manage$/, member(manage)],
        ['GET', /^\/codes$/, member((account, req, res) =>
            json(res, 200, { codes: accounts.listCodes(account).map(code => codeJson(account, code, code.total)) }))],
        ['POST', /^\/codes$/, member(createCode)],
        ['GET', /^\/codes\/(?<id>\d+)$/, member((account, req, res, { id }) => json(res, 200, oneCode(account, id)))],
        ['PATCH', /^\/codes\/(?<id>\d+)$/, member(updateCode)],
        ['DELETE', /^\/codes\/(?<id>\d+)$/, member(deleteCode)],
        ['GET', /^\/codes\/(?<id>\d+)\/scans$/, member(scans)]
    ];

    async function handle(req, res, url, lang, enter) {
        req.began = performance.now(); // the app counts its 15 seconds from here, also while this waits for the database
        try {
            await enter();
            const path = /^\/api\/v1(\/.*)$/.exec(url.pathname)?.[1];
            const wrongHost = redirectHost !== accountHost && req.headers.host === redirectHost;
            for (const [verb, pattern, handler] of path && !wrongHost ? routes : []) {
                const match = verb === req.method && pattern.exec(path);
                if (match) return void await handler(req, res, match.groups || {}, url, lang);
            }
            throw new HttpError(404, 'notFound');
        } catch (error) {
            const known = error instanceof HttpError;
            if (!known) log(`${req.method} /api: ${error.message}`);
            if (res.headersSent) return void res.end();
            const { status, key, values } = known ? error : { status: 500, key: 'error' };
            // With this one the app asks for a code to that address, and sends link along.
            const more = key === 'useMail' ? { email: values.email, link: values.link } : {};
            json(res, status, { error: { code: codeOf(key), message: textOf(req.accountLang || lang, key, values), ...more } },
                { ...(status === 401 && { 'WWW-Authenticate': 'Bearer' }), ...headersFor(key) });
        }
    }

    return { handle };
}

module.exports = { createApi };
