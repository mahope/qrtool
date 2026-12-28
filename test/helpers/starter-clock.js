'use strict';

// starter/index.js as it is, on a clock of its own: its processes, its connections and its timers are played, so hours take a second. Docker
// is played afterwards, for every half second its first check can come.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const STARTER = path.join(__dirname, '../../starter');

// world.edition(name, nth, now, random) -> { start, lives, end, migrates } in seconds, for the nth start of 'new' or 'back': silent for `start`, answers for
//   `lives`, and then 'die' or 'hang'. With lives 0 it never answers. migrates: when it says so.
//   With pauses [at, takes] it says nothing for so long, that many seconds after its first answer, and then goes on.
// world.codes: seconds before the last resort answers. world.choices: [[second, true or false]], a person chooses the way back or not.
// world.unsure: so many times in a row the question what is chosen gets no answer.
// world.lag: how late each of Dockers checks can be. change: { file: source => source }, a fault that is put in.
async function simulate(world, seconds, { seed = 1, dir = STARTER, change = {} } = {}) {
    let k = seed;
    const random = () => { k = (k * 48271) % 2147483647; return k / 2147483647; };
    let now = 0; // ms
    let ids = 0;
    const timers = new Map();
    const setT = (fn, ms = 0) => { const t = { at: now + Math.max(0, ms || 0), fn, id: ++ids, unref: () => t }; timers.set(t.id, t); return t; };
    const clearT = t => { if (t) timers.delete(t.id); };
    const log = [];
    const answers = []; // { from, to, who }
    const starts = [];
    const counts = { new: 0, back: 0, codes: 0 };
    const waiting = new Set(); // connections in the queue of the port
    let current = null; // the child that has the port
    let two = 0;
    let exited = null;
    let chosen = null;
    let unsure = world.unsure ?? 0;
    for (const [second, wanted] of world.choices || []) setT(() => { chosen = { at: now + 1, wanted }; }, second * 1000);

    const serve = c => { c.answering = true; c.span = { from: now, to: Infinity, who: c.who }; answers.push(c.span); for (const w of [...waiting]) { waiting.delete(w); w.ok(); } };
    const silence = c => { if (c.answering) c.span.to = now; c.answering = false; };
    function spawn(cmd, args) {
        const child = new EventEmitter();
        const what = args.join(' ');
        if (/door\.js/.test(what)) return child; // it only matters when there is another container
        if (/ chosen /.test(what) && chosen && unsure-- > 0) { setT(() => child.emit('exit', null, 'SIGKILL'), 5000); return child; }
        if (/probe\.js/.test(what)) { setT(() => child.emit('exit', / chosen /.test(what) && !chosen?.wanted ? 3 : 0), 60); return child; }
        const who = /codes-only/.test(what) ? 'codes' : /reserve/.test(what) ? 'back' : 'new';
        if (current) two += 1;
        counts[who] += 1;
        const plan = who === 'codes' ? { start: world.codes ?? 0.1, lives: Infinity } : world.edition(who, counts[who], now / 1000, random);
        const c = { who, answering: false, gone: false, hanging: false, held: new Set(), timers: [] };
        current = c;
        starts.push({ at: now / 1000, who });
        const leave = (code, signal) => { if (c.gone) return; silence(c); c.gone = true; current = null; c.timers.forEach(clearT); for (const w of c.held) w.bad(); child.emit('exit', code, signal); };
        const last = () => { if (plan.end === 'die') leave(1, null); else { silence(c); c.hanging = true; } };
        if (plan.migrates !== undefined) c.timers.push(setT(() => child.emit('message', 'migrates'), plan.migrates * 1000));
        if (plan.start !== Infinity) c.timers.push(setT(() => {
            if (plan.lives === 0) return last();
            serve(c);
            if (plan.pauses) {
                const [at, takes] = plan.pauses;
                c.timers.push(setT(() => { silence(c); c.hanging = true; }, at * 1000));
                c.timers.push(setT(() => { c.hanging = false; for (const w of c.held) { c.held.delete(w); w.ok(); } serve(c); }, (at + takes) * 1000));
            }
            if (plan.lives !== Infinity) c.timers.push(setT(last, plan.lives * 1000));
            return undefined;
        }, plan.start * 1000));
        child.kill = signal => {
            if (c.gone || (signal === 'SIGTERM' && c.hanging)) return;
            if (signal === 'SIGKILL') setT(() => leave(null, 'SIGKILL'), 5);
            else setT(() => leave(0, null), who === 'codes' ? (world.codesStop ?? 50) : 50);
        };
        return child;
    }
    const http = { get(options, callback) {
        const asking = new EventEmitter();
        let over = false;
        const once = fn => () => { if (over) return; over = true; fn(); };
        const w = { ok: once(() => { setT(() => callback({ statusCode: 200, resume() {} }), 3); }), bad: once(() => { setT(() => asking.emit('error', new Error('reset')), 1); }) };
        asking.destroy = () => { waiting.delete(w); current?.held.delete(w); over = true; };
        if (current?.answering) w.ok(); else if (current?.hanging) current.held.add(w); else waiting.add(w);
        return asking;
    } };
    const missing = Object.assign(new Error('none'), { code: 'ENOENT' });
    const files = {
        stat: (name, done) => { setT(() => (chosen ? done(null, { mtimeMs: chosen.at }) : done(missing)), 1); },
        statSync() { throw missing; }, writeFileSync() {}, utimesSync() {}
    };
    const own = { 'node:child_process': { spawn }, 'node:http': http, 'node:net': { _createServerHandle: () => ({ fd: 9 }) }, 'node:fs': files, 'node:path': path };
    const context = vm.createContext({
        process: { env: { DATABASE_PATH: '/x/qrtool.db' }, execPath: 'node', execArgv: [], on() {}, exit: code => { exited = { at: now / 1000, code }; } }, performance: { now: () => now },
        console: { error: text => log.push(`${(now / 1000).toFixed(1)} ${text.replace(/^\S+Z /, '')}`) }, setTimeout: setT, clearTimeout: clearT
    });
    // The parts that only decide are read the same way, so that a fault can be put in them too.
    function load(name) {
        const file = path.join(dir, name);
        const source = fs.readFileSync(file, 'utf8').replace(/^#!.*/, '');
        const changed = change[name] ? change[name](source) : source;
        if (change[name] && changed === source) throw new Error(`the fault was not put in ${name}`);
        const module = { exports: {} };
        const need = asked => (['./turns', './doorkeeper'].includes(asked) ? load(`${asked.slice(2)}.js`) : own[asked] || (asked.startsWith('./') ? require(path.join(dir, asked)) : require(asked)));
        vm.runInContext(`(function (require, module, exports, __dirname) {${changed}\n})`, context, { filename: file })(need, module, module.exports, '/app/starter');
        return module.exports;
    }
    load('index.js');
    const settle = () => new Promise(resolve => { setImmediate(resolve); });
    await settle();
    while (timers.size && now < seconds * 1000 && !exited) {
        let next = null;
        for (const t of timers.values()) if (!next || t.at < next.at || (t.at === next.at && t.id < next.id)) next = t;
        timers.delete(next.id);
        now = Math.max(now, next.at);
        next.fn();
        await settle();
    }

    const last = now / 1000;
    const spans = answers.map(({ from, to, who }) => ({ from: from / 1000, to: Math.min(to, now) / 1000, who }));
    const share = kind => spans.filter(kind).reduce((sum, { from, to }) => sum + to - from, 0) / last;
    let closed = 0; // the longest nobody answered
    let from = 0;
    for (const span of [...spans, { from: last, to: last }]) { closed = Math.max(closed, span.from - from); from = span.to; }
    return {
        log, starts, counts, two, exited, closed, killedIn: docker(spans, last, (world.lag || 0), random),
        sale: share(({ who }) => who !== 'codes'), codes: share(() => true), firstSale: spans.find(({ who }) => who !== 'codes')?.from ?? null, last: spans.at(-1)?.who
    };
}

// In how many of the 79 ways its checks can fall Docker would have killed the container. As since Docker 25: every 5 seconds until the
// first good one or the start period is over, then 30 seconds after the last one ended.
function docker(spans, last, lag, random) {
    const took = t => { for (const { from, to } of spans) if (to > t) return from <= t + 5 ? Math.max(0, from - t) : null; return null; };
    let killed = 0;
    for (let first = 0.5; first < 40; first += 0.5) {
        let bad = 0;
        let healthy = false;
        for (let t = first; t < last - 5 && bad < 3;) {
            const answer = took(t);
            if (answer !== null) { bad = 0; healthy = true; } else if (healthy || t >= 10) bad += 1;
            t += (answer ?? 5) + lag * random() + (t < 10 && !healthy ? 5 : 30);
        }
        if (bad === 3) killed += 1;
    }
    return killed;
}

module.exports = { simulate };
