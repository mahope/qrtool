'use strict';

// The door of a container. Most of the time it only tells the other containers on the volume who it is. When another one takes over the
// database, it holds and passes on what customers ask for, until Swarm stops this container. docs/dynamic-codes.md, 'Taking over without a gap',
// has the whole story, and what each container may count on when the other one is of another version.
//
// It never opens the database: the lock alone decides who writes. If this process breaks, only the taking over is lost.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { answerFrom } = require('./codes-only');

const V = 1;
const SCALE = Number(process.env.STARTER_SCALE || 1);
const [LOOK_MS, WATCH_MS, SCAN_MS, HOLD_MS, LOST_MS, AGAIN_MS, FINISH_MS, OLD_MS] = [50, 500, 1000, 10_000, 1500, 1000, 8000, 120_000].map(ms => ms * SCALE);
const ASK_MS = 1000;
const LINGER_MS = 500;
const ANSWER_MS = 30_000; // a purchase takes 15 seconds when Stripe is silent
const BODY_MS = 8000; // as in service/http.js
const BODY = 1024 * 1024; // the most any page of the service takes
const MOST_HELD = 500;
const MOST_BYTES = 32 * 1024 * 1024;
const LINE = 4096;
const CODES_LINE = 256 * 1024 * 1024;
// May be asked for once more when it is not known whether the first one came through: these only show something. Not the answer from a login at
// Google, say, which works once.
const SHOWS = /^\/(k\/|static\/|konto(\?|\/koder\/|$))/;
const mayRepeat = ({ req }) => ['GET', 'HEAD'].includes(req.method) && SHOWS.test(req.url);
const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'expect']);

const port = Number(process.env.PORT || 3000);
const file = process.env.DATABASE_PATH;
const id = crypto.randomBytes(4).toString('hex');
const own = `${file}.${id}.door`;
const log = message => console.error(`${new Date().toISOString()} door: ${message}`);
const tell = what => { if (process.connected) process.send(what); };
// What it said is not logged: it can hold what somebody sent.
process.on('uncaughtException', error => log(`went on after ${error.code || error.name}`));

let version = null; // of the database, when the edition here has it
let runsOn = null;
let isOpen = false; // it has the port
let isShut = false; // it had, and only finishes what it holds
let ending = false;
let codes = null; // { code, retired, at }, as the last resort reads them, from the edition that left
let target = null; // where to connect to for whoever has the database now
let left = 0; // when there was last somebody who had it
const held = new Set();
const sent = new Map(); // one that is with the other container -> what cuts it off
let bytes = 0;
let under = 0; // requests that are not answered, and connections that are passed on

// ---------------------------------------------------------------- between containers

const doors = () => {
    const start = `${path.basename(file)}.`;
    let all = [];
    try { all = fs.readdirSync(path.dirname(file)); } catch (error) { log(`the volume cannot be read: ${error.code}`); }
    return all.filter(name => name.startsWith(start) && /\.[0-9a-f]{8}\.door$/.test(name)).map(name => path.join(path.dirname(file), name)).filter(name => name !== own);
};

// The first line, and what came after it. Null when it does not come.
function firstLine(socket, most, ms) {
    return new Promise(resolve => {
        const parts = [];
        let size = 0;
        const done = result => { clearTimeout(limit); socket.off('data', more).off('close', none).off('end', none); resolve(result); };
        const none = () => done(null);
        const limit = setTimeout(none, ms);
        const more = data => {
            size += data.length;
            parts.push(data);
            const at = data.indexOf(10);
            if (at < 0) return size > most() ? none() : undefined;
            socket.pause();
            const all = Buffer.concat(parts);
            const end = size - data.length + at;
            try { done({ said: JSON.parse(all.subarray(0, end)), rest: all.subarray(end + 1) }); } catch { none(); }
            return undefined;
        };
        socket.on('data', more).on('close', none).on('end', none);
    });
}

// Asks one door. keep: the connection stays, and is in the answer.
async function ask(door, what, { keep = false } = {}) {
    const socket = net.connect(door);
    socket.on('error', error => {
        // Nobody listens: its container has gone.
        if (error.code === 'ECONNREFUSED') fs.rm(door, { force: true }, () => {});
    });
    socket.write(`${JSON.stringify({ v: V, id, ...what })}\n`);
    const answer = await firstLine(socket, () => LINE, ASK_MS);
    if (!keep || !answer) socket.destroy();
    return answer && { ...answer.said, socket };
}

// 'ready': it answers the customers. 'waiting': the edition is there, but not the database.
const stateHere = () => (isOpen ? Promise.resolve('away') : new Promise(resolve => {
    const asking = http.get({ host: '127.0.0.1', port, path: '/health', agent: false, timeout: ASK_MS, headers: { 'x-starter': '1' } }, answer => {
        answer.resume();
        resolve({ 200: 'ready', 202: 'waiting' }[answer.statusCode] || 'silent');
    });
    asking.on('timeout', () => asking.destroy()).on('error', () => resolve('silent'));
}));

// Those that answer the customers now: { door, version }.
const ready = async () => (await Promise.all(doors().map(async door => ({ door, ...await ask(door, { ask: 'who' }) })))).filter(({ state }) => state === 'ready');

const askers = new Set(); // sockets of those who want the database
const inside = net.createServer(async socket => {
    socket.on('error', () => {});
    const first = await firstLine(socket, () => (isOpen ? CODES_LINE : LINE), 5000);
    if (!first) return socket.destroy();
    const { said: { ask: what, ...more }, rest } = first;
    const say = answer => socket.write(`${JSON.stringify({ v: V, id, ...answer })}\n`);
    if (what === 'who') {
        say({ state: await stateHere(), version });
        return socket.resume().end();
    }
    if (what === 'pass') return pass(socket, rest);
    if (what === 'give') {
        askers.add(socket);
        socket.say = say;
        socket.resume().once('close', () => askers.delete(socket));
        return tell({ wants: true });
    }
    if (what === 'codes' && isOpen) {
        const [now, old] = [new Map(more.codes.map(([slug, where, state]) => [slug, { target: where, state }])), new Map(more.retired.map(([slug, blocked]) => [slug, { blocked }]))];
        codes = { code: now, retired: old, at: performance.now() };
        left = codes.at; // until now the edition here had the database
        tell({ told: true });
        return socket.resume().end();
    }
    say({ unknown: true });
    return socket.resume().end();
});

// Bytes, as they are, to the port of this container.
function pass(socket, rest) {
    const onward = net.connect(port, '127.0.0.1');
    under += 1;
    const over = () => { socket.destroy(); onward.destroy(); };
    let counted = true;
    for (const one of [socket, onward]) one.on('error', over).on('close', () => { if (counted) finished(); counted = false; });
    if (rest.length) onward.write(rest);
    socket.pipe(onward).pipe(socket);
}

// ---------------------------------------------------------------- to get the database

let wanting = false;
async function want() {
    if (wanting) return;
    wanting = true;
    let said = '';
    const once = text => { if (said !== text) log(text); said = text; };
    while (!ending && !isOpen && await stateHere() !== 'ready') {
        let asked = false;
        // Without a door here the other one would give the database away and not find the way for its customers.
        const found = fs.existsSync(own) ? await ready() : null;
        // One from before is migrated.
        for (const { door, version: theirs } of found || []) {
            asked = true;
            if (Number.isInteger(theirs) && runsOn && theirs > Math.max(...runsOn)) return tell({ cannot: `the database is at version ${theirs}, and this edition runs on ${Math.max(...runsOn)} at most` });
            const answer = await ask(door, { ask: 'give' }, { keep: true });
            if (answer?.give) {
                tell({ given: true });
                await new Promise(resolve => { answer.socket.resume().once('close', resolve); }); // the other one watches it: when this container dies it hears at once
            } else {
                answer?.socket.destroy();
                once(`the one that has the database does not give it: ${answer?.why || 'no answer'}`);
            }
        }
        if (!found) once('this container has no door of its own, so it does not ask for the database. It waits for the other one to end');
        else if (!asked) once('the one that has the database has no door, or does not answer. This container waits for it to end');
        await new Promise(resolve => { setTimeout(resolve, asked ? AGAIN_MS : LOOK_MS); });
    }
    wanting = false;
}

// ---------------------------------------------------------------- the customers, while it has the port

let looking = false;
async function find() {
    if (looking || !(isOpen || isShut) || ending === 'over') return;
    looking = true;
    const found = isShut ? 'home' : (await ready())[0]?.door;
    const now = performance.now();
    if (found) {
        if (found !== target) log(found === 'home' ? 'gives back what it holds' : 'another container has the database, and gets what comes here');
        target = found;
        left = now;
        for (const one of Array.from(held)) release(one, () => forward(one));
    } else {
        target = null;
        // It may be frozen, and would keep them for as long as it is.
        for (const [one, cut] of sent) if (mayRepeat(one) && !one.res.headersSent) cut();
        if (now - left > LOST_MS) tell({ lost: true });
    }
    looking = false;
    setTimeout(find, target ? WATCH_MS : LOOK_MS);
}

// Only while nobody has the database, and not for long: the owner may have changed a code at the other container before it was lost.
const known = () => (!target && codes && performance.now() - codes.at < OLD_MS ? codes : null);

const isApi = url => url.startsWith('/api/');
// uncertain: it was passed on, and no answer came, so it may have been done. `waited_too_long` and Retry-After promise that it has not: the app
// sends such a request again by itself, and a code would be made twice.
function refuse({ req, res }, uncertain) {
    if (res.headersSent) return res.destroy();
    const english = /^\s*en/i.test(req.headers['accept-language'] || '');
    const [da, en] = uncertain
        ? ['Forbindelsen blev afbrudt, og vi ved ikke, om det nåede at ske. Se efter, før du prøver igen. Har du lige betalt, går betalingen ikke tabt.', 'The connection was cut off, and we do not know whether it was done. Have a look before you try again. If you have just paid, the payment is not lost.']
        : ['Vi er optaget et øjeblik. Det, du bad om, er ikke sket. Har du lige betalt, går betalingen ikke tabt. Prøv igen om lidt.', 'We are busy for a moment. What you asked for has not been done. If you have just paid, the payment is not lost. Try again in a moment.'];
    const again = uncertain ? {} : { 'Retry-After': '5' };
    if (isApi(req.url)) return send(res, 503, 'application/json; charset=utf-8', JSON.stringify({ error: { code: uncertain ? 'outcome_unknown' : 'waited_too_long', message: english ? en : da } }), again);
    return send(res, 503, 'text/html; charset=utf-8', `<!doctype html><html lang="da"><meta charset='utf-8'><meta name='viewport' content='width=device-width'><meta name='robots' content='noindex'><title>QR Tool</title><p>${da}</p><p lang='en'>${en}</p></html>`, again);
}
function send(res, status, type, text, headers = {}) {
    if (res.destroyed) return;
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': 'default-src \'none\'; base-uri \'none\'; form-action \'none\'; frame-ancestors \'none\'', Connection: 'close', ...headers }).end(text);
}

function release(one, then) {
    for (const timer of one.timers) clearTimeout(timer);
    if (held.delete(one)) bytes -= one.body.length;
    then();
}
function hold(one) {
    const { req, res, body, came } = one;
    const scans = req.url.startsWith('/k/');
    if (held.size >= MOST_HELD || bytes + body.length > MOST_BYTES) return scans && known() ? answerFrom(codes)(req, res) : refuse(one);
    held.add(one);
    bytes += body.length;
    const after = (ms, then) => setTimeout(() => { if (held.has(one)) then(); }, Math.max(0, came + ms - performance.now()));
    one.timers = [after(HOLD_MS, () => release(one, () => refuse(one)))];
    if (scans) {
        // Not counted. That is why it waits a little first: mostly the other one is there before that.
        const open = () => { if (known()) release(one, () => answerFrom(codes)(req, res)); else one.timers.push(setTimeout(() => { if (held.has(one)) open(); }, 100)); };
        one.timers.push(after(SCAN_MS, open));
    }
    return undefined;
}

const passedOn = raw => {
    const kept = [];
    for (let i = 0; i < raw.length; i += 2) if (!HOP.has(raw[i].toLowerCase())) kept.push(raw[i], raw[i + 1]);
    return kept;
};

function forward(one) {
    const { req, res, body } = one;
    if (res.destroyed) return;
    const to = target;
    const socket = to === 'home' ? net.connect(port, '127.0.0.1') : net.connect(to);
    let gone = false; // on its way, so it may have been done
    let over = false;
    sent.set(one, () => { socket.destroy(); failed(); });
    const failed = () => {
        if (over) return;
        over = true;
        sent.delete(one);
        if (res.destroyed) return; // the customer has gone
        if (target === to && to !== 'home') target = null;
        if (res.headersSent) return res.destroy(); // the customer hears that it was cut off
        if (gone && !mayRepeat(one)) return refuse(one, true);
        return hold(one);
    };
    socket.once('error', failed);
    socket.once('connect', () => {
        if (over) return;
        gone = true;
        if (to !== 'home') socket.write(`${JSON.stringify({ v: V, id, ask: 'pass' })}\n`);
        const headers = passedOn(req.rawHeaders).filter((text, i, all) => all[i - i % 2].toLowerCase() !== 'content-length');
        if (body.length || !['GET', 'HEAD'].includes(req.method)) headers.push('Content-Length', String(body.length));
        const onward = http.request({ createConnection: () => socket, method: req.method, path: req.url, headers: [...headers, 'Connection', 'close'], timeout: ANSWER_MS }, answer => {
            res.writeHead(answer.statusCode, answer.statusMessage, [...passedOn(answer.rawHeaders), 'Connection', 'close']);
            answer.on('error', failed).on('aborted', failed).on('end', () => { over = true; sent.delete(one); }).pipe(res);
        });
        onward.on('error', failed).on('timeout', () => onward.destroy());
        res.once('close', () => onward.destroy());
        onward.end(body);
    });
}

const server = http.createServer((req, res) => {
    under += 1;
    res.once('close', finished);
    // Docker asks here too. As long as the codes can be opened this container is not to be killed.
    if (/^\/health\/?$/.test(req.url)) {
        const well = target || known() || performance.now() - left < HOLD_MS;
        return send(res, well ? 200 : 503, 'text/plain', well ? 'ok' : 'nobody has the database');
    }
    const one = { req, res, body: null, came: performance.now(), timers: [] };
    const parts = [];
    let size = 0;
    const end = status => { clearTimeout(limit); req.removeAllListeners('data').resume(); send(res, status, 'text/plain', status === 413 ? 'too large' : 'too slow'); };
    const limit = setTimeout(() => end(408), BODY_MS);
    if (Number(req.headers['content-length']) > BODY) return end(413);
    req.on('error', () => {});
    req.on('data', data => {
        size += data.length;
        if (size > BODY) return end(413);
        return parts.push(data);
    });
    req.on('end', () => {
        clearTimeout(limit);
        if (res.headersSent || res.destroyed) return;
        one.body = Buffer.concat(parts);
        res.once('close', () => release(one, () => {}));
        if (target) forward(one);
        else hold(one);
    });
    return undefined;
});
server.on('clientError', (error, socket) => socket.destroy());

// ---------------------------------------------------------------- what the starter says

function finished() {
    under -= 1;
    if ((ending || isShut) && under === 0) end();
}
function end() {
    if (ending === 'over') return;
    ending = 'over';
    fs.rmSync(own, { force: true });
    process.exit(0);
}

process.on('message', ({ edition, open, give, why, wait, shut, finish }) => {
    if (edition?.version) ({ version } = edition);
    if (edition?.runsOn) ({ runsOn } = edition);
    if (wait) want();
    if (open && !isOpen) {
        isOpen = true;
        left = performance.now();
        server.listen({ fd: 3 }, () => {
            tell({ open: own });
            for (const socket of askers) socket.say({ give: true });
            find();
        });
    }
    if (give === false) for (const socket of askers) { socket.say({ give: false, why }); socket.end(); }
    if (shut || finish) {
        if (shut) { isShut = true; isOpen = false; target = 'home'; }
        if (finish) ending = true;
        setTimeout(end, shut ? HOLD_MS + FINISH_MS : FINISH_MS);
        inside.close();
        if (shut) {
            // Customers are still sent here. Node cuts off every connection that is between two requests at once. The next one may be on its way.
            net.Server.prototype.close.call(server);
            under += 1;
            setTimeout(() => { server.closeIdleConnections(); finished(); }, LINGER_MS);
        } else {
            server.close();
            server.closeIdleConnections();
        }
        for (const socket of askers) socket.destroy();
        if (shut) {
            tell({ shut: true });
            for (const one of Array.from(held)) release(one, () => forward(one));
        }
        if (!under) end();
    }
});
process.once('disconnect', end);

inside.on('error', error => log(`this container cannot be asked to give the database away: ${error.code || error.name}`));
inside.listen(own);
