'use strict';

// The last resort, when no edition can run: opens the printed codes, only by reading. It needs nothing but the database and the port: no
// other variables, no other file of ours, and no request may end it. Nothing is saved or logged about the one who scans, and these
// scans are not counted.
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');

const log = message => console.error(`${new Date().toISOString()} codes only: ${message}`);

let read = null; // { code, retired }
let lock = null;
let said = '';

function open() {
    const file = process.env.DATABASE_PATH;
    let db = null;
    try {
        // The same lock as the editions, so that a container that can run waits for its turn instead of failing.
        if (!lock) {
            const own = new DatabaseSync(`${file}.writer`);
            try { own.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE'); lock = own; } catch (error) { own.close(); throw error; }
        }
        // Alone, SQLite keeps its index of the log in memory, so this also reads when the disk is full. `readOnly` and `immutable`
        // do not do: the first fails then, and the second does not see what is only in the log, as a code blocked just now.
        db = new DatabaseSync(file);
        db.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE; PRAGMA query_only = ON');
        const found = { code: db.prepare('SELECT target, state FROM codes WHERE slug = ?'), retired: db.prepare('SELECT blocked FROM retired_slugs WHERE slug = ?') };
        found.code.get('-');
        read = found;
        log('the printed codes can be read');
    } catch (error) {
        db?.close();
        if (said !== error.message) log(`the database cannot be read: ${error.message}`);
        said = error.message;
        setTimeout(open, 250);
    }
}

const page = text => `<!doctype html><html lang="da"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>QR Tool</title><p>${text}</p></html>`;
const SAFE = {
    'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};

// read: { code, retired }, each with get(slug). Also used by door.js, which has them from the edition that has just left.
function answer(req, res, read) {
    const send = (status, text, headers) => res.writeHead(status, { ...SAFE, ...headers }).end(req.method === 'HEAD' ? '' : text);
    const plain = (status, text) => send(status, text, { 'Content-Type': 'text/plain' });
    const say = (status, text, headers = {}) => send(status, page(text), { 'Content-Type': 'text/html; charset=utf-8', ...headers });
    const later = () => say(503, 'Prøv igen om lidt. Der er ikke trukket penge.<br>Try again shortly. Nothing has been charged.', { 'Retry-After': '5' });
    const { pathname } = URL.parse(req.url, 'http://x') || {};
    if (pathname === '/health') {
        if (read && !req.headers['x-starter'] && process.connected) process.send('ok');
        return plain(read || req.headers['x-starter'] ? 200 : 503, read ? 'ok' : 'no database');
    }
    if (pathname?.startsWith('/health/')) return plain(503, `only the printed codes work: ${process.env.STARTER_NOTE || ''}`);
    if (pathname === '/robots.txt') return plain(200, 'User-agent: *\nDisallow: /\n');
    const slug = ['GET', 'HEAD'].includes(req.method) && /^\/k\/([a-z0-9]+)\/?$/.exec(pathname)?.[1];
    if (!slug || !read) return later();
    let code;
    let old;
    try {
        code = read.code.get(slug);
        old = !code && read.retired.get(slug);
    } catch (error) {
        log(`not read: ${error.message}`);
        return later();
    }
    if (code ? code.state === 'blocked' : old?.blocked) return say(403, 'Koden er spærret.<br>This code is blocked.');
    if (!code) return old ? say(410, 'Koden er slettet.<br>This code is deleted.') : say(404, 'Koden findes ikke.<br>There is no such code.');
    // Only what is known to be good is opened: a warning cannot be renewed here.
    if (code.state !== 'active') return say(200, 'Pas på: vi har fået en advarsel om denne kode, så vi åbner den ikke lige nu.<br>Be careful: we have a warning about this code, so we do not open it right now.');
    return send(302, '', { Location: code.target });
}

module.exports = { answerFrom: read => (req, res) => answer(req, res, read) };

function main() {
    // Whatever goes wrong with one request, the next one is answered. What it said is not logged: it can hold what somebody sent.
    process.on('uncaughtException', error => log(`went on after ${error.code || error.name}`));
    process.once('disconnect', () => process.exit(1));
    const server = http.createServer((req, res) => {
        try {
            answer(req, res, read);
        } catch (error) {
            log(`went on after ${error.code || error.name}`);
            if (!res.headersSent) res.writeHead(503);
            res.end();
        }
    });
    process.once('SIGTERM', () => { server.close(() => process.exit(0)); server.closeIdleConnections(); setTimeout(() => process.exit(0), 1000); });
    open();
    server.listen(process.env.LISTEN_FD ? { fd: Number(process.env.LISTEN_FD) } : Number(process.env.PORT), () => log(`listening on ${process.env.PORT}`));
}
if (require.main === module) main();
