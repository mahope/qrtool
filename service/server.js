'use strict';

const http = require('node:http');

const { serve } = require('./admin');
const { createApp } = require('./app');
const { createApple } = require('./apple');
const { countDoubles, createBilling } = require('./billing');
const { loadConfig } = require('./config');
const { claimDatabase, listFiles, versionOf } = require('./database-files');
const { RUNS_ON, openDatabase } = require('./db');
const { createGoogle } = require('./google');
const { createIdentities } = require('./identities');
const { tellCodes } = require('./leaving');
const { createLinks } = require('./links');
const { createMailer } = require('./mailer');
const { rehearseNext } = require('./next-migration');
const { createWriter, lockOut } = require('./one-writer');
const { createRevenueCat } = require('./revenuecat');
const { withoutReviewMail } = require('./review');
const { createSafety, createWebRisk } = require('./safety');
const { createStopping } = require('./stopping');
const { createStripe } = require('./stripe');

const MAINTENANCE_MS = 10 * 60 * 1000;
const REHEARSAL_ENDS_MS = 500; // for its process to be gone and its copy deleted; the next edition waits for this one

const config = loadConfig(process.env);
const now = Date.now;
const log = message => console.error(`${new Date().toISOString()} ${message}`);

// Printed codes come first, so this answers /health as soon as it can open them: before the older edition beside it has
// stopped. See one-writer.js.
let app = null;
let stop = () => process.exit(0);
let leave = () => stop();
// While another container has the database the starter hears that this process is alive, and Docker that it is not to send anybody.
const wait = (req, res) => res.writeHead(req.headers['x-starter'] ? 202 : 503, { 'Content-Type': 'text/plain', 'Retry-After': '5' }).end('starting');
// The starter keeps the port open while one edition takes over from another. When it ends, so does everything it runs.
if (process.env.LISTEN_FD) {
    process.once('disconnect', () => process.exit(1));
    process.on('message', what => { if (what?.leave) leave(what.leave); });
}
const tellStarter = what => { if (process.connected) process.send(what); };
const server = http.createServer((req, res) => {
    stopping.track(req, res);
    return app ? app.handle(req, res) : wait(req, res);
});
const stopping = createStopping(server, { log });
const { fetch } = stopping;
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop());

function start(lock) {
    const claim = claimDatabase(config.databasePath, { restore: config.restoreCopy, runsOn: RUNS_ON, log });
    // The starter would otherwise stop a process that answers nobody. See starter/index.js.
    const db = openDatabase(config.databasePath, { log, onMigrate: () => tellStarter('migrates') });
    tellStarter({ version: versionOf(db) });
    log(`database: version ${versionOf(db)}, this edition runs on ${RUNS_ON.join(' and ')}`);
    for (const line of listFiles(config.databasePath, RUNS_ON)) log(line);
    const writer = createWriter({ db, log, onTake });
    const send = withoutReviewMail(createMailer({ smtpUrl: config.mail.smtpUrl, dir: config.mail.dir, from: config.mail.from }), config.review);
    const store = config.revenuecat && createRevenueCat({ ...config.revenuecat, fetch });
    const billing = createBilling({ db, config, send, log, now, store, stripe: createStripe({ ...config.stripe, fetch }) });
    const webRisk = createWebRisk({ key: config.webRiskKey, fetch });
    const safety = createSafety({ db, log, now, webRisk });
    const links = config.linkCheck && createLinks({ db, config, safety, webRisk, log, now });
    const googleClient = config.google || config.loginTest?.google;
    const identities = createIdentities({
        db, google: googleClient && createGoogle({ ...googleClient, now, fetch }), apple: config.apple && createApple({ ...config.apple, now, fetch }), log, now
    });
    app = createApp({ writer, db, config, billing, safety, links, identities, store, send, log, now });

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

    const maintain = () => writer.work(app.maintain).catch(error => log(`maintenance failed: ${error.message}`));

    let begun = false;
    let rehearsal = null;
    const enough = new AbortController();
    // Every time this process gets the database to itself: at the start, and again when the nightly backup has read it.
    function onTake() {
        if (!begun) {
            begun = true;
            // Once the service answers, so that nothing waits for it.
            setImmediate(() => {
                countDoubles({ db, store: Boolean(store), now, log });
                if (!enough.signal.aborted) rehearsal = rehearseNext({ db, log, now, signal: enough.signal });
            });
        }
        setImmediate(maintain);
    }

    const timer = setInterval(maintain, MAINTENANCE_MS);
    const admin = serve({ db, config, writer, log });
    // door: another container takes over, so nobody is refused: what has begun can write until the end. Without it only the printed codes are opened from now on.
    const finish = door => {
        clearInterval(timer);
        if (door) tellCodes(db, door, log);
        else writer.stop();
        admin.close();
        enough.abort();
        const rehearsed = Promise.race([rehearsal, new Promise(resolve => { setTimeout(resolve, REHEARSAL_ENDS_MS); })]);
        stopping.stop(async () => {
            if (door) writer.stop();
            writer.end();
            await rehearsed;
            if (door) await tellCodes(db, door, log); // with what was changed meanwhile
            db.close();
            claim?.close();
            lock.close();
            process.exit(0);
        }, { gently: Boolean(door) });
    };
    stop = () => finish();
    leave = finish;
    writer.start();
    listen(`Stripe ${config.stripe.live ? 'live' : 'test'} mode, purchases in the app ${store ? `on${config.revenuecat.sandbox ? ' with sandbox' : ''}` : 'off'}`);
}

function listen(about) {
    const said = () => log(`listening on ${config.port}, ${about}`);
    if (server.listening) said();
    else server.listen(process.env.LISTEN_FD ? { fd: Number(process.env.LISTEN_FD) } : config.port, said);
}

const LOOK_MS = 50; // the customers of the one before this wait meanwhile
function begin() {
    const lock = lockOut(config.databasePath);
    if (lock) return start(lock);
    if (!server.listening) {
        log('database: another process of this edition has it, so this one is not healthy until that has gone');
        listen('waiting for the database');
        tellStarter({ runsOn: RUNS_ON });
    }
    setTimeout(begin, LOOK_MS);
}
begin();
