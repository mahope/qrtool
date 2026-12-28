'use strict';

const crypto = require('node:crypto');
const { promisify } = require('node:util');

const { HttpError } = require('./http');

const scrypt = promisify(crypto.scrypt);
const MIN = 10;
const MAX = 128;
// One of OWASP's settings: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
const COST = { log2N: 15, r: 8, p: 3 };

// What people choose first when they must use ten characters. Repeats and runs are found by isEasy.
const COMMON = new Set(`password12 password123 password1234 password12345 password123456 password1! password123! passw0rd123 p@ssw0rd123
passwordpassword mypassword1 mypassword123 newpassword newpassword1 changeme123 letmein123 letmein1234 welcome123 welcome1234 welcome2026
qwertyuiop qwertyuiop1 qwertyuiop123 qwerty1234 qwerty12345 qwerty123456 qwertyuiopå qwertyuiopåæø 1q2w3e4r5t 1q2w3e4r5t6y q1w2e3r4t5 q1w2e3r4t5y6
1qaz2wsx3edc zaq12wsxcde3 qazwsxedcrfv asdfghjkl1 asdfghjkl123 asdfghjklæø asdfghjklæ zxcvbnm123 abcd123456 abcde12345 a123456789 a1234567890 aa12345678
abc1234567 abc123456789 1234567890a 123456789a 123456789q 1234567891 12345678910 123456789012 0987654321 9876543210 1029384756 1122334455 5544332211
0123456789 1234567890 12341234 1234554321 0102030405 1357924680 147258369 147258369a 741852963a 789456123a iloveyou12 iloveyou123 iloveyou1234 iloveyou! sunshine123
princess123 football123 baseball123 superman123 batman12345 dragon12345 monkey12345 master12345 shadow12345 michael123 jordan12345 liverpool1
liverpool123 manchester chelsea123 pokemon123 starwars123 whatever123 trustno1234 computer123 internet123 samsung123 secret12345 admin12345
admin123456 administrator administrator1 root123456 test123456 testtest123 user123456 guest12345 default123 google12345 facebook123
adgangskode adgangskode1 adgangskode12 adgangskode123 kodeord123 kodeord1234 kodeord12345 mitkodeord mitkodeord1 mitkodeord123 hemmeligt1 hemmeligt123
velkommen1 velkommen12 velkommen123 velkommen1234 danmark123 danmark1234 danmark1992 københavn1 københavn123 kobenhavn123 fodbold123 fodbold1234 brøndby123
fckøbenhavn fcmidtjylland jegelskerdig jegelskerdig1 sommer2025 sommer2026 vinter2025 vinter2026 december2026 januar2027 qrtool1234 qrtool12345 qrtoolqrtool`.split(/\s+/));
const RUNS = ['01234567890123456789', 'abcdefghijklmnopqrstuvwxyzæøå', 'qwertyuiopåasdfghjklæøzxcvbnm'].flatMap(run => [run, [...run].reverse().join('')]);

const normal = text => text.normalize('NFKC');

function isEasy(password) {
    const text = password.toLowerCase();
    return new Set(text).size <= 3 || /^(.{1,6})\1+$/su.test(text) || COMMON.has(text) || RUNS.some(run => run.includes(text));
}

// The reason a password cannot be chosen, as a key in strings.js, or null.
function passwordProblem(text, email) {
    const password = normal(text);
    const { length } = [...password];
    if (length < MIN) return 'passwordShort';
    if (length > MAX) return 'passwordLong';
    const own = [email, email.split('@')[0]];
    return isEasy(password) || own.includes(password.toLowerCase()) ? 'passwordCommon' : null;
}

// Each calculation takes 32 MB and a large part of a second, so only a few run at once and the rest
// wait. They run beside the thread that opens the printed codes, and leave two of Node's four free.
function createPasswords({ atOnce = 2, maxWaiting = 20 } = {}) {
    const waiting = [];
    let running = 0;

    async function inTurn(work) {
        if (running < atOnce) running += 1;
        else if (waiting.length >= maxWaiting) throw new HttpError(503, 'busy');
        else await new Promise(resolve => { waiting.push(resolve); });
        try {
            return await work();
        } finally {
            const next = waiting.shift(); // takes over this place
            if (next) next();
            else running -= 1;
        }
    }

    const derive = (password, salt, { log2N, r, p }) => inTurn(() =>
        scrypt(normal(password), salt, 32, { N: 2 ** log2N, r, p, maxmem: 256 * 2 ** log2N * r }));

    // The settings are part of the text, so they can be raised later without locking anybody out.
    async function hash(password) {
        const salt = crypto.randomBytes(16);
        const key = await derive(password, salt, COST);
        return ['scrypt', COST.log2N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
    }

    // stored is null for an account without a password or no account, and takes just as long.
    async function verify(password, stored) {
        const [, log2N, r, p, salt, key] = stored ? stored.split('$') : ['', COST.log2N, COST.r, COST.p, 'AAAAAAAAAAAAAAAAAAAAAA', ''];
        const given = await derive(password, Buffer.from(salt, 'base64url'), { log2N: Number(log2N), r: Number(r), p: Number(p) });
        const right = stored ? Buffer.from(key, 'base64url') : crypto.randomBytes(32);
        return crypto.timingSafeEqual(given, right) && Boolean(stored);
    }

    return { hash, verify };
}

module.exports = { MAX, MIN, createPasswords, passwordProblem };
