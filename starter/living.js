'use strict';

const fs = require('node:fs');

const read = what => { try { return what(); } catch { return null; } }; // null: it has ended meanwhile
// The state, and the group it is in. The name before them can hold spaces and brackets itself.
const stateOf = file => read(() => fs.readFileSync(file, 'utf8'))?.replace(/^[^]*\) /, '').split(' ');
const runs = ([state]) => state !== 'Z' && state !== 'X';

// The processes in a group that still run. A signal cannot tell: it also reaches one that has ended while nobody has waited for it. Process 1 in
// a container is asked to wait for the processes it inherits, and neither Node nor a shell does it, so there they stay for good.
function living(group) {
    try {
        process.kill(-group, 0);
    } catch (error) {
        if (error.code === 'ESRCH') return [];
    }
    if (!fs.existsSync('/proc/self/stat')) return [group]; // not Linux
    return fs.readdirSync('/proc').filter(name => {
        const one = /^\d+$/.test(name) && stateOf(`/proc/${name}/stat`);
        if (!one || Number(one[2]) !== group) return false;
        // By thread: the first one can have ended while others go on.
        return (read(() => fs.readdirSync(`/proc/${name}/task`)) ?? []).some(thread => { const state = stateOf(`/proc/${name}/task/${thread}/stat`); return state && runs(state); });
    }).map(Number);
}

module.exports = { living };
