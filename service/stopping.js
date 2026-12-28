'use strict';

// How the service ends when it is told to stop. Docker kills it after 10 seconds, and until it has gone the next one can
// neither sell nor save. Node alone waits for every connection that is open, also one that never asks for anything.

const net = require('node:net');

const LINGER_MS = 100; // when another container takes over: for a request that is sent right now on a connection that was open
const CUT_MS = 500; // for a request that is on its way in
const GIVE_UP_MS = 6 * 1000; // for Stripe, and the others that are asked
const END_MS = 8 * 1000; // for everything, so that 2 seconds are left to save the scans and close the database

function createStopping(server, { log }) {
    const connections = new Map(); // -> its requests that are not answered yet, as { req, res }
    const slow = new AbortController();
    let stopping = false;
    let lingers = false;
    const used = new WeakSet(); // connections that have had a request
    server.on('connection', socket => {
        connections.set(socket, new Set());
        socket.once('close', () => connections.delete(socket));
    });

    // Every request goes through this before it is answered.
    function track(req, res) {
        const under = connections.get(req.socket);
        const one = { req, res };
        under?.add(one);
        used.add(req.socket);
        if (stopping) res.setHeader('Connection', 'close');
        res.once('close', () => {
            under?.delete(one);
            // An answer that had begun before the stop could not say that the connection is over.
            if (stopping && !lingers) setImmediate(() => server.closeIdleConnections());
        });
    }

    // For everybody the service asks. Giving up is the same error as when they do not answer in time, so the customer is told what is
    // told then, and a webhook is not confirmed: Stripe and RevenueCat send it again.
    const fetch = (url, options = {}) => globalThis.fetch(url, {
        ...options, signal: options.signal ? AbortSignal.any([options.signal, slow.signal]) : slow.signal
    });

    // end is called once, when all is answered or the time is up. What is cut off then gets no answer, rather than a wrong one.
    // gently: customers are still sent here, and the door takes those that come from now on. Node cuts off every
    // connection that is between two requests at once. The next one may be on its way, so here they get a moment.
    function stop(end, { gently = false } = {}) {
        stopping = true;
        lingers = gently;
        let ended = false;
        const finish = () => {
            if (ended) return;
            ended = true;
            const cut = [...connections.values()].reduce((sum, under) => sum + under.size, 0);
            if (cut) log(`stopped with ${cut} requests not answered`);
            end();
        };
        if (gently) {
            net.Server.prototype.close.call(server, finish);
            setTimeout(() => { for (const [socket, under] of connections) if (!under.size && used.has(socket)) socket.destroy(); }, LINGER_MS);
            setTimeout(() => { lingers = false; server.closeIdleConnections(); }, CUT_MS);
        } else {
            server.close(finish);
            server.closeIdleConnections();
        }
        for (const under of connections.values()) for (const { res } of under) if (!res.headersSent) res.setHeader('Connection', 'close');
        // Nothing has been done for a request that has not come in full.
        setTimeout(() => {
            for (const [socket, under] of connections) if (![...under].some(({ req }) => req.complete)) socket.destroy();
        }, CUT_MS);
        setTimeout(() => slow.abort(new DOMException('the service is stopping', 'TimeoutError')), GIVE_UP_MS);
        setTimeout(finish, END_MS);
    }

    return { fetch, stop, track };
}

module.exports = { createStopping };
