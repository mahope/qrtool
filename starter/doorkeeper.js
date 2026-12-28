'use strict';

// What the starter knows about the door of its container (door.js): a process of its own, so that no request, no other container and no fault
// there comes near process 1. Without a door everything is as it would be without this file.
//
//   shut    the edition has the port
//   open    the door has it. The edition is told to leave, and ends
//   shut    again: nobody has the database any more, so the edition of this container comes back
const path = require('node:path');

// may: null when the database can be given away now, or why not. leave: tells the edition to end, with the address of the door. told: it has
// told the door the codes.
// isFree: whether nobody has the database. given: this container has been promised it. cannot: it never can have it.
function createDoorkeeper({ spawn, fd, clock, log, refuseMs, finishMs, may, leave, told, isFree, given, cannot }) {
    let door = null;
    let open = false;
    let left = false; // the edition has ended after that
    let asking = false;
    let refusals = 0;
    let refusesUntil = 0;
    let deaths = 0;
    let known = {}; // what the edition has said about itself
    let ending = false;
    let back = () => {};
    let over = () => {};

    const send = (one, what) => { if (one?.connected) one.send(what, () => {}); }; // it may have ended this moment

    function start() {
        const one = spawn(process.execPath, [path.join(__dirname, 'door.js')], { stdio: ['ignore', 'inherit', 'inherit', fd, 'ipc'] });
        let gone = false;
        door = one;
        one.on('message', what => hear(one, what));
        const ended = how => {
            if (gone) return;
            gone = true;
            if (door !== one) return; // it has been relieved
            door = null;
            if (ending) return over();
            log(`the door ended with ${how}`);
            deaths += 1;
            // While it has the port, customers are waiting there.
            setTimeout(start, open ? 100 : Math.min(1000 * 2 ** deaths, 60_000));
        };
        one.once('exit', (code, signal) => ended(signal || code));
        one.once('error', error => ended(error.code));
        send(one, { edition: known, open });
        return undefined;
    }

    async function hear(one, what) {
        if (one !== door) return;
        if (what.given) given();
        if (what.cannot) cannot(what.cannot);
        if (what.wants && !open) {
            const why = clock() < refusesUntil ? `it was given away not long ago, and nobody took it. Ask again in ${Math.ceil((refusesUntil - clock()) / 1000)} seconds` : may();
            if (why) return send(one, { give: false, why });
            log('another container takes over the database');
            open = true;
            left = false;
            send(one, { open });
        }
        // The door listens now, so nobody is refused when the edition does not any more.
        if (what.open && !left) leave(what.open);
        if (what.told) told();
        if (what.lost && open && left && !asking && !ending) {
            asking = true;
            const free = await isFree();
            asking = false;
            if (free && door === one && !ending) send(one, { shut: true });
        }
        if (what.shut) {
            refusesUntil = clock() + refuseMs[Math.min(refusals, refuseMs.length - 1)];
            refusals += 1;
            open = false;
            log('nobody took over the database, so this container goes on');
            start(); // the one from before finishes what it holds
            back();
        }
        return undefined;
    }

    start();
    return {
        isOpen: () => open,
        edition: what => { known = { ...known, ...what }; send(door, { edition: what }); },
        wait: () => send(door, { wait: true }),
        restart: () => door?.kill('SIGKILL'),
        // The edition has ended because of it. Resolves when it is to run again.
        home: () => new Promise(resolve => { back = resolve; left = true; }),
        // Resolves when the door has finished what it was passing on.
        finish: () => new Promise(resolve => {
            ending = true;
            if (!door) return resolve();
            over = resolve;
            setTimeout(() => door?.kill('SIGKILL'), open ? finishMs : 500);
            return send(door, { finish: true });
        })
    };
}

module.exports = { createDoorkeeper };
