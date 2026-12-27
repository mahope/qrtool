'use strict';

const http = require('node:http');

const { createApp } = require('./app');
const { createApple } = require('./apple');
const { countDoubles, createBilling } = require('./billing');
const { loadConfig } = require('./config');
const { claimDatabase, listFiles, versionOf } = require('./database-files');
const { RUNS_ON, openDatabase } = require('./db');
const { createGoogle } = require('./google');
const { createIdentities } = require('./identities');
const { createLinks } = require('./links');
const { createMailer } = require('./mailer');
const { rehearseNext } = require('./next-migration');
const { createRevenueCat } = require('./revenuecat');
const { withoutReviewMail } = require('./review');
const { createSafety, createWebRisk } = require('./safety');
const { createStripe } = require('./stripe');

const MAINTENANCE_MS = 10 * 60 * 1000;

const config = loadConfig(process.env);
const now = Date.now;
const log = message => console.error(`${new Date().toISOString()} ${message}`);
const claim = claimDatabase(config.databasePath, { restore: config.restoreCopy, runsOn: RUNS_ON, log });
const db = openDatabase(config.databasePath, { log });
log(`database: version ${versionOf(db)}, this edition runs on ${RUNS_ON.join(' and ')}`);
for (const line of listFiles(config.databasePath, RUNS_ON)) log(line);
const send = withoutReviewMail(createMailer({ smtpUrl: config.mail.smtpUrl, dir: config.mail.dir, from: config.mail.from }), config.review);
const store = config.revenuecat && createRevenueCat(config.revenuecat);
const billing = createBilling({ db, config, send, log, now, store, stripe: createStripe(config.stripe) });
const webRisk = createWebRisk({ key: config.webRiskKey });
const safety = createSafety({ db, log, now, webRisk });
const links = config.linkCheck && createLinks({ db, config, safety, webRisk, log, now });
const googleClient = config.google || config.loginTest?.google;
const identities = createIdentities({
    db, google: googleClient && createGoogle({ ...googleClient, now }), apple: config.apple && createApple({ ...config.apple, now }), log, now
});
const app = createApp({ db, config, billing, safety, links, identities, store, send, log, now });

if (!config.webRiskKey) log('WEB_RISK_API_KEY is not set: targets are only checked against the local blocklist');

log(links ? `the app's link check is on, at most ${config.linkCheck.daily} lookups a day`
    : `the app's link check is off${process.env.LINK_CHECK === '1' ? ': WEB_RISK_API_KEY is not set' : ''}`);

for (const line of config.off) log(line);
const ways = [config.passwordLogin && 'password', config.google && 'Google', config.apple && 'Apple'].filter(Boolean);
log(`login in the app: mailed code${ways.map(way => `, ${way}`).join('')}`);

// So that a deployment can be checked without buying anything.
log('one subscription per account: open payment pages are closed and Stripe is asked before a new page is opened');

if (store && !store.canDelete) log('REVENUECAT_DELETE_KEY is not set: customers of deleted accounts stay at RevenueCat until it is');

// A reminder: this is meant to be off again when the stores have approved the app.
if (config.revenuecat?.sandboxUsers.length) log(`sandbox purchases give access to ${config.revenuecat.sandboxUsers.length} named account(s)`);
if (config.review) log('the login for the stores\' reviewers is on');

let maintaining = false;
async function maintain() {
    if (maintaining) return;
    maintaining = true;
    try {
        await app.maintain();
    } catch (error) {
        log(`maintenance failed: ${error.message}`);
    } finally {
        maintaining = false;
    }
}

const server = http.createServer(app.handle);
server.listen(config.port, () => {
    log(`listening on ${config.port}, Stripe ${config.stripe.live ? 'live' : 'test'} mode, purchases in the app ${store ? `on${config.revenuecat.sandbox ? ' with sandbox' : ''}` : 'off'}`);
    // Once the service answers, so that nothing waits for it.
    setImmediate(() => countDoubles({ file: config.databasePath, store: Boolean(store), now, log }));
    rehearseNext({ db, log, now });
});
const timer = setInterval(maintain, MAINTENANCE_MS);
maintain();

for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
        clearInterval(timer);
        server.close(() => {
            db.close();
            claim?.close();
            process.exit(0);
        });
        server.closeIdleConnections();
    });
}
