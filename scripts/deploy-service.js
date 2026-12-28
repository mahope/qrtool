#!/usr/bin/env node
'use strict';

// Deploys the app `dynamisk` in Dokploy, so that nothing is left half done. A person runs it, and no test or agent runs it on the real one.
// docs/dynamic-codes.md, "Deploying it", says why each field is as it is, and DEPLOYMENT.md when to use which.
//
//   node scripts/deploy-service.js check    reads, and says what is in the way of the first change
//   node scripts/deploy-service.js first    the change from the edition without the starter: the old one goes on until the new one is healthy
//   node scripts/deploy-service.js beside   every deployment after that, forwards and back: the new one takes over from the old one, without a gap
//   node scripts/deploy-service.js later    the same, but the old one is stopped first: when beside refuses or fails, or the old one is not well
//   node scripts/deploy-service.js repair   puts the order back after a change that was cut off. Builds nothing
//
// first, beside and later only read unless --go is there too. DOKPLOY_URL, DOKPLOY_API_KEY and DOKPLOY_APP (the id) come from the environment.
//
// It ends with 0 when it is done, 1 when it refused or the deployment failed and the order is as it should be, 2 when it was asked wrongly,
// and 3 when the order or createEnvFile may be wrong: then nobody may touch anything in Dokploy before that is mended.
//
// Two things hold in every way out, also when a request fails, takes too long, or the process is told to stop:
//   - Order is stop-first again, and has been read. With start-first and the old image one press on Reload gives two writers
//   - createEnvFile is off and is never turned on. While it is on, Dokploy writes every secret in a file beside the code before it builds
const BRANCHES = ['release/dynamisk-step1-no-gap', 'release/dynamisk-step1-starter'];
// These have the door (starter/door.js), without which a container cannot give the database to another one.
const WITH_DOOR = ['release/dynamisk-step1-no-gap'];
const DOCKERFILE = 'service/Dockerfile.guarded';
const BRANCH_FIELD = { git: 'customGitBranch', gitea: 'giteaBranch', github: 'branch', gitlab: 'gitlabBranch' };
const orderOf = Order => ({ Parallelism: 1, Order, FailureAction: 'rollback', Monitor: 30_000_000_000, MaxFailureRatio: 0 });
const WAY_BACK = { ...orderOf('stop-first'), FailureAction: 'pause' };

const SCALE = Number(process.env.DEPLOY_SCALE || 1); // shorter in the tests
const ASK_MS = Number(process.env.DEPLOY_ASK_MS || 15_000);
const LISTED_MS = 120_000 * SCALE; // until the deployment is in the list. Another app may be building
const BUILT_MS = 20 * 60_000 * SCALE;
const LOOK_MS = 1000 * SCALE;
const SETTLE_MS = 20_000 * SCALE; // a request nobody answered can still be carried out
const TRIES = 20;

const wait = ms => new Promise(resolve => { setTimeout(resolve, ms); });
const say = line => console.log(line);
const loud = line => console.error(`\n!!! ${line}\n`);
class Refused extends Error {}

let told = null; // the signal
function goOn() {
    if (told) throw new Refused(`stopped by ${told}`);
}

function createDokploy({ url, key, id }) {
    // Never the answer in an error: it can hold every secret of the app.
    async function call(name, { query, body } = {}) {
        let answer;
        try {
            answer = await fetch(`${url}/api/${name}${query ? `?${new URLSearchParams(query)}` : ''}`, {
                method: body ? 'POST' : 'GET', headers: { 'x-api-key': key, ...(body && { 'Content-Type': 'application/json' }) },
                body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(ASK_MS)
            });
        } catch (error) {
            throw Object.assign(new Error(`${name}: no answer (${error.name})`), { unknown: true });
        }
        if (!answer.ok) throw Object.assign(new Error(`${name}: ${answer.status}`), { unknown: answer.status >= 500 });
        return answer.json().catch(() => null);
    }
    return {
        app: async () => {
            const app = await call('application.one', { query: { applicationId: id } });
            if (app?.applicationId !== id) throw new Error('application.one: the answer is not about this app');
            return app;
        },
        update: fields => call('application.update', { body: { applicationId: id, ...fields } }),
        deploy: () => call('application.deploy', { body: { applicationId: id, title: 'deploy-service.js' } }),
        clearQueue: () => call('application.cleanQueues', { body: { applicationId: id } }),
        deployments: async () => {
            const all = await call('deployment.all', { query: { applicationId: id } });
            if (!Array.isArray(all)) throw new Error('deployment.all: the answer is not a list');
            return all.map(({ deploymentId, status }) => ({ id: deploymentId, status }));
        }
    };
}

const same = (wanted, got) => (wanted && typeof wanted === 'object' ? Boolean(got) && Object.entries(wanted).every(([name, value]) => same(value, got[name])) : wanted === got);
const differences = (wanted, app) => Object.keys(wanted).filter(name => !same(wanted[name], app[name]));

// What is in the way. Only names and numbers: never a value of a variable.
function obstacles(app, deployments, now) {
    const found = [];
    const names = [...String(app.env ?? '').matchAll(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/gm)].map(([, name]) => name);
    // The value of a variable that may only be one thing. Never shown.
    const is = (name, wanted) => [...String(app.env ?? '').matchAll(new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=(.*)$`, 'gm'))].every(([, value]) => value.trim().replace(/^(["'])(.*)\1$/, '$2') === wanted);
    const must = (good, why) => { if (!good) found.push(why); };
    must(!app.command && !app.args?.length, 'command and args must be empty: they would go past the starter');
    must(!app.healthCheckSwarm, 'healthCheckSwarm must be empty: the check in the Dockerfile must count');
    must(app.buildType === 'dockerfile', 'buildType must be dockerfile');
    must(BRANCH_FIELD[app.sourceType], 'the source must be a git repository');
    must(app.replicas === 1, 'there must be 1 replica');
    must(!app.modeSwarm || app.modeSwarm.Replicated?.Replicas === 1, 'modeSwarm must be empty or 1 replica');
    must(app.autoDeploy === false, 'autoDeploy must be off');
    must(app.stopGracePeriodSwarm == null || Number(app.stopGracePeriodSwarm) >= 10_000_000_000, 'stopGracePeriodSwarm must be empty or at least 10 seconds');
    must(app.updateConfigSwarm?.Order === 'stop-first', 'Order is not stop-first: run repair first');
    must(typeof app.createEnvFile === 'boolean', 'createEnvFile is not in the answer');
    must(is('PORT', '3000'), 'PORT must be 3000 or not there: the health check asks there');
    must(is('DATABASE_PATH', '/data/qrtool.db'), 'DATABASE_PATH must be /data/qrtool.db or not there: with another one the customers and their codes would seem to be gone');
    must(!app.dockerBuildStage, 'dockerBuildStage must be empty');
    must(/^[./]*$/.test(app.dockerContextPath || 'service') && !app.dockerContextPath.includes('..'), 'dockerContextPath must be . (the root of the repository): without it Dokploy builds in service/');
    must((app.restartPolicySwarm?.Condition ?? 'any') === 'any', 'restartPolicySwarm must be empty or any: Swarm has to start the container again when it ends');
    for (const name of names) must(!/^(STARTER_|EDITION_|LISTEN_FD$|NODE_OPTIONS$)/.test(name), `the variable ${name} must not be there`);
    must(app.applicationStatus !== 'running' && !deployments.some(({ status }) => status === 'running'), 'a deployment is under way');
    // The night job at 03:20 would find two containers.
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Copenhagen' }).format(now));
    must(hour !== 2 && hour !== 3, 'not between 2 and 4 at night, when the backup is made');
    return found;
}

// Until it is so and has been read. Never gives up at the first failure, and does not care about signals.
async function putBack(dokploy, unknown) {
    const wanted = { createEnvFile: false, updateConfigSwarm: orderOf('stop-first') };
    let since = null; // when it was first read as it should be
    for (let tries = 0; tries < TRIES;) {
        try {
            if (since === null) await dokploy.update(wanted);
            const wrong = differences(wanted, await dokploy.app());
            if (!wrong.length) {
                since ??= performance.now();
                // A write that was never answered may come after this one. Then it is read again until that is no longer likely.
                if (!unknown || performance.now() - since >= SETTLE_MS) return true;
                await wait(LOOK_MS);
                continue;
            }
            say(`not yet as it should be: ${wrong.join(', ')}`);
        } catch (error) {
            say(`putting the order back: ${error.message}`);
            unknown ||= error.unknown;
        }
        since = null;
        tries += 1;
        await wait(LOOK_MS);
    }
    return false;
}

async function deploy(dokploy, { first, beside, branch, go, now }) {
    let app = await dokploy.app();
    const before = await dokploy.deployments();
    const found = obstacles(app, before, now);
    const field = BRANCH_FIELD[app.sourceType];
    say(`now: branch ${app[field]}, ${app.dockerfile}, Order ${app.updateConfigSwarm?.Order}, FailureAction ${app.updateConfigSwarm?.FailureAction}, createEnvFile ${app.createEnvFile}`);
    if (go && !first && app.dockerfile !== DOCKERFILE) found.push('this app has never been changed to the edition with the starter: use first');
    // It would do no harm, but the new one would wait in vain, and the deployment fail.
    if (beside) for (const [which, one] of [['the one that runs', app[field]], ['the new one', branch]]) if (!WITH_DOOR.includes(one)) found.push(`${which} is from ${one}, which cannot hand over: use later`);
    // Not refused: a first change that was cut off has set the field too, and then this is what mends it.
    if (first && app.dockerfile === DOCKERFILE) say(`NOTE: ${DOCKERFILE} is already set. If the edition with the starter runs, use beside or later: first does not look whether the one that runs can hand over, and if it cannot the deployment fails`);
    if (found.length) throw new Refused(`nothing is changed:\n  - ${found.join('\n  - ')}`);
    if (!go) return say('nothing is in the way, and nothing is changed. Add --go to do it');
    goOn();

    // All of it in one request, so that no build can come between two of them.
    const wanted = {
        [field]: branch, dockerfile: DOCKERFILE, createEnvFile: false,
        updateConfigSwarm: orderOf(first || beside ? 'start-first' : 'stop-first'), rollbackConfigSwarm: WAY_BACK
    };
    let unknown = false; // a write that may still be carried out
    const write = async what => { try { return await what(); } catch (error) { unknown ||= Boolean(error.unknown); throw error; } };
    let made = null;
    let asking = false; // Dokploy may have been asked to deploy
    let problem = null;
    say(`if this process is killed, run "repair" at once, before anything else is done in Dokploy`);
    try {
        await write(() => dokploy.update(wanted));
        goOn();
        app = await dokploy.app();
        // The build reads createEnvFile when it starts. If that is not known to be off, there is no build.
        if (app.createEnvFile !== false) throw new Refused(`no build: createEnvFile is ${app.createEnvFile === true ? 'still on' : 'not in the answer'}`);
        const wrong = differences(wanted, app);
        if (wrong.length) throw new Refused(`no build: not saved: ${wrong.join(', ')}`);
        goOn();
        let asked = null;
        asking = true;
        await write(dokploy.deploy).catch(error => { asked = error; });
        if (asked && !asked.unknown) {
            asking = false;
            throw asked;
        }
        // The status of the app says "running" before the settings are read. A deployment in the list has read them.
        for (const end = performance.now() + LISTED_MS; !made;) {
            goOn();
            made = (await dokploy.deployments().catch(() => [])).find(({ id }) => !before.some(one => one.id === id));
            if (!made && performance.now() > end) throw new Error(`the deployment did not come in the list${asked ? `: ${asked.message}` : ''}`);
            if (!made) await wait(LOOK_MS);
        }
        say('the deployment has begun');
    } catch (error) {
        problem = error;
        // One that still waits in the queue would begin later, on settings nobody is looking at.
        if (!made) await dokploy.clearQueue().catch(() => say('the queue could not be cleared: a deployment may still begin, with stop-first'));
    }
    if (!await putBack(dokploy, unknown)) {
        loud('ORDER IS PERHAPS STILL start-first, OR createEnvFile IS ON. Do nothing else in Dokploy: no Reload, no Deploy, no Rebuild.\n    Run "repair" until it says that it is done, or set Order to stop-first and createEnvFile to off by hand and read them again.');
        return 3;
    }
    say('Order is stop-first and createEnvFile is off. Both have been read');
    if (problem && asking) throw new Error(`${problem.message}. THE DEPLOYMENT MAY BE UNDER WAY ALL THE SAME: look in Dokploy, and wait for it before anything else is done`);
    if (problem) throw problem;

    let status = made.status;
    for (const end = performance.now() + BUILT_MS; status === 'running' && !told && performance.now() < end;) {
        await wait(LOOK_MS);
        status = (await dokploy.deployments().catch(() => [])).find(({ id }) => id === made.id)?.status ?? status;
    }
    if (told && status === 'running') throw new Error(`stopped by ${told}, but THE DEPLOYMENT GOES ON: look in Dokploy, and wait for it before anything else is done`);
    if (status !== 'done') throw new Error(`the deployment is ${status}. If the build failed, what ran before still runs. See its log in Dokploy`);
    say('the image is built and given to Swarm. That does not mean that it runs: follow the list in DEPLOYMENT.md now');
    return 0;
}

async function main([command, ...options]) {
    const { DOKPLOY_URL: url, DOKPLOY_API_KEY: key, DOKPLOY_APP: id, DEPLOY_NOW: at } = process.env;
    const branch = options.find(one => one !== '--go') ?? BRANCHES[0];
    if (!['check', 'first', 'beside', 'later', 'repair'].includes(command) || options.filter(one => one !== '--go').length > 1) {
        console.error('Use: deploy-service.js check | first [branch] [--go] | beside [branch] [--go] | later [branch] [--go] | repair');
        return 2;
    }
    if (!url || !key || !id) return console.error('DOKPLOY_URL, DOKPLOY_API_KEY and DOKPLOY_APP must be set'), 2;
    if (!/^https:\/\/|^http:\/\/127\.0\.0\.1:/.test(url)) return console.error('DOKPLOY_URL must be https'), 2;
    if (!BRANCHES.includes(branch)) return console.error(`Only these may be deployed: ${BRANCHES.join(', ')}`), 2;
    const dokploy = createDokploy({ url: url.replace(/\/+$/, ''), key, id });
    if (command === 'repair') {
        if (await putBack(dokploy, true)) return say('done: Order is stop-first and createEnvFile is off. Both have been read. See "Når et skift bliver afbrudt" in DEPLOYMENT.md'), 0;
        loud('NOT DONE: Order is perhaps still start-first, or createEnvFile is on. Do nothing else in Dokploy, and run this again');
        return 3;
    }
    try {
        return await deploy(dokploy, { first: ['first', 'check'].includes(command), beside: command === 'beside', branch, go: command !== 'check' && options.includes('--go'), now: at ? new Date(at) : new Date() }) ?? 0;
    } catch (error) {
        console.error(`${error instanceof Refused ? 'REFUSED' : 'FAILED'}: ${error.message}`);
        return 1;
    }
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {
    if (!told) say(`${signal}: it stops when the order is back. Do not kill it`);
    told ??= signal;
});
// The terminal may be gone. That is no reason to leave the order as it is.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
main(process.argv.slice(2)).then(code => { process.exitCode = code; });
