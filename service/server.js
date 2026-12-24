'use strict';

const http = require('node:http');

const { createApp } = require('./app');
const { createBilling } = require('./billing');
const { loadConfig } = require('./config');
const { openDatabase } = require('./db');
const { createMailer } = require('./mailer');
const { createRevenueCat } = require('./revenuecat');
const { withoutReviewMail } = require('./review');
const { createSafety, createWebRisk } = require('./safety');
const { createStripe } = require('./stripe');

const MAINTENANCE_MS = 10 * 60 * 1000;

const config = loadConfig(process.env);
const db = openDatabase(config.databasePath);
const now = Date.now;
const log = message => console.error(`${new Date().toISOString()} ${message}`);
const send = withoutReviewMail(createMailer({ smtpUrl: config.mail.smtpUrl, dir: config.mail.dir, from: config.mail.from }), config.review);
const store = config.revenuecat && createRevenueCat(config.revenuecat);
const billing = createBilling({ db, config, send, log, now, store, stripe: createStripe(config.stripe) });
const safety = createSafety({ db, log, now, webRisk: createWebRisk({ key: config.webRiskKey }) });
const app = createApp({ db, config, billing, safety, store, send, log, now });

if (!config.webRiskKey) log('WEB_RISK_API_KEY is not set: targets are only checked against the local blocklist');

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
server.listen(config.port, () => log(`listening on ${config.port}, Stripe ${config.stripe.live ? 'live' : 'test'} mode, purchases in the app ${store ? `on${config.revenuecat.sandbox ? ' with sandbox' : ''}` : 'off'}`));
const timer = setInterval(maintain, MAINTENANCE_MS);
maintain();

for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
        clearInterval(timer);
        server.close(() => {
            db.close();
            process.exit(0);
        });
        server.closeIdleConnections();
    });
}
