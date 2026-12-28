'use strict';

// Runs while the image is built, through the starter as in the container. If an edition, the starter or the last resort does not work, there
// is no image, and nothing that runs is replaced. Prototype.
//   1 the new edition makes a database    2 the way back runs on what it left, when the new one cannot    3 the printed codes
//   are opened when neither can           4 the new edition runs again on all that
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qrtool-check-'));
const port = 20000 + Math.floor(Math.random() * 10000);
const file = path.join(dir, 'qrtool.db');
const env = {
    PATH: process.env.PATH, NODE_ENV: 'production', TMPDIR: dir, PORT: String(port), DATABASE_PATH: file, MAIL_DIR: dir, STARTER_PAUSE_MS: '2000',
    BASE_URL: `http://127.0.0.1:${port}`, MAIL_FROM: 'QR Tool <no-reply@example.com>', ABUSE_EMAIL: 'abuse@example.com',
    STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test', STRIPE_PRICE_MONTH: 'price_month', STRIPE_PRICE_YEAR: 'price_year'
};
// An edition that can read the variables and then ends.
const broken = path.join(dir, 'broken');
fs.mkdirSync(broken);
fs.writeFileSync(path.join(broken, 'config.js'), 'exports.loadConfig = () => ({});');
fs.writeFileSync(path.join(broken, 'server.js'), 'process.exit(1);');
// And two that hang: before they answer, the first time, and after.
const [stuck, stops] = [['stuck', "const fs = require('fs'); if (fs.existsSync(__filename + '.once')) process.exit(1); fs.writeFileSync(__filename + '.once', ''); for (;;);"], ['stops', "require('node:http').createServer((req, res) => res.end('ok')).listen({ fd: 3 }); setTimeout(() => { for (;;); }, 700);"]].map(([name, code]) => {
    fs.mkdirSync(path.join(dir, name));
    fs.writeFileSync(path.join(dir, name, 'config.js'), 'exports.loadConfig = () => ({});');
    fs.writeFileSync(path.join(dir, name, 'server.js'), code);
    return path.join(dir, name);
});
// Those of the image, unless the trials say otherwise.
const NEW = process.env.EDITION_NEW || path.join(__dirname, '../service');
const BACK = process.env.EDITION_BACK || path.join(__dirname, '../reserve/service');

const STOPPED_MS = 5000;
const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const ask = url => new Promise(resolve => {
    const asking = http.get({ host: '127.0.0.1', port, path: url, agent: false, timeout: 3000 }, async answer => {
        let text = '';
        try { for await (const chunk of answer) text += chunk; } catch { /* what came is judged */ }
        resolve({ status: answer.statusCode, location: answer.headers.location, text });
    });
    asking.on('timeout', () => asking.destroy());
    asking.on('error', () => resolve({ status: 0, text: '' }));
});

// Runs a container until it is ok, lets look() judge it, and tells it to stop. Throws what is wrong.
async function container(what, editions, mark, look, never = /^$/) {
    const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], { env: { ...env, ...editions }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    // With everything it has started: a child that hangs would go on, and the build with it.
    const all = signal => { try { return process.kill(-child.pid, signal); } catch { return false; } };
    let said = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { said += data; });
    let code = null;
    const gone = new Promise(resolve => { child.once('exit', (number, signal) => { code = signal || number; resolve(); }); });
    try {
        const until = Date.now() + 30000;
        while (!(mark.test(said) && (await ask('/health')).status === 200)) {
            if (code !== null || Date.now() > until) throw new Error(`it is not ok, or this machine is too slow, ended: ${code}`);
            await wait(50);
        }
        await look?.(() => said);
        if (never.test(said)) throw new Error('something else had to take over');
        child.kill('SIGTERM');
        // Nothing is under way. Later than this it was not told on, and ended because the starter kills it after 9 seconds.
        await Promise.race([gone, wait(STOPPED_MS)]);
        if (code !== 0) throw new Error(`told to stop it ended with ${code}`);
        for (let i = 0; all(0) && i < 60; i++) await wait(50); // the rehearsal has a process of its own, which ends right after
        if (all(0)) throw new Error('it left a process');
        console.log(`${what}: good`);
    } catch (error) {
        all('SIGKILL');
        throw new Error(`${what}: ${error.message}\n${said.slice(-2000)}`);
    }
}

const CODES = [['checkaa', 'active', 302], ['checkab', 'blocked', 403], ['checkac', 'flagged', 200], ['checkad', 'deleted', 410], ['checkae', 'unknown', 404]];
const TARGET = 'https://example.com/menu?a=1';
function addCodes() {
    const db = new DatabaseSync(file);
    db.exec("INSERT INTO accounts (id, email, lang, created_at, app_user_id) VALUES (1, 'check@example.com', 'da', 1, 'check')");
    const add = db.prepare("INSERT INTO codes (slug, account_id, name, target, state, state_by, state_reason, created_at, updated_at) VALUES (?, 1, 'x', ?, ?, 'admin', 'x', 1, 1)");
    for (const [slug, state] of CODES.slice(0, 3)) add.run(slug, TARGET, state);
    db.prepare('INSERT INTO retired_slugs (slug, blocked) VALUES (?, 0)').run(CODES[3][0]);
    db.close();
}
async function codes() {
    for (const [slug, state, status] of CODES) {
        const got = await ask(`/k/${slug}`);
        if (got.status !== status || got.location !== (state === 'active' ? TARGET : undefined)) throw new Error(`a code that is ${state} gave ${got.status} ${got.location || ''}`);
    }
}

(async () => {
    try {
        await container('the new edition', { EDITION_NEW: NEW, EDITION_BACK: BACK }, /starter: runs the new edition/, null, /runs the way back/);
        addCodes();
        await container('the way back', { EDITION_NEW: stops, EDITION_BACK: BACK, STARTER_POLL_MS: '300' }, /starter: runs the way back[^]*writes/, codes);
        await container('only the codes', { EDITION_NEW: stuck, EDITION_BACK: broken, STARTER_NEW_MS: '500', STARTER_QUIET_MS: '90000', STARTER_PAUSE_MS: '400' }, /starter: runs codes only[^]*can be read/, async said => {
            await ask('//'); // no request may end it
            await codes();
            const { status, text } = await ask('/health/withdrawals');
            if (status !== 503 || !/only the printed codes work/.test(text)) throw new Error('it does not raise the alarm');
            for (let i = 0; !/runs codes only[^]*runs the (new edition|way back)[^]*runs codes only/.test(said()); i++) {
                if (i > 600) throw new Error('the sale is not tried again');
                await wait(50);
            }
        }, /codes only ended/);
        // On the way there the new one must be what runs, not the way back.
        await container('the new edition again', { EDITION_NEW: NEW, EDITION_BACK: broken }, /starter: runs the new edition/, codes, /runs the way back/);
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    process.exit(); // whatever may still be open
})();
