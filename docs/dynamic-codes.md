# Dynamic QR codes

A dynamic code holds a short address (`https://go.qrtool.dk/k/<slug>`) instead of the real link.
The service in `service/` sends the visitor on, so the owner can change the link after printing and
see how many times the code was scanned. DKK 29 per month, or DKK 199 per year (about 17 per month).
Setup and deployment are described in [DEPLOYMENT.md](../DEPLOYMENT.md).
The subscription terms are in `vilkaar.html` and `en/terms.html`; the app links to them, and they hold no prices.
The pricing pages repeat the seller, renewal, cancellation and withdrawal points, so change both. The terms say when
they were last changed: move the date in both languages when the meaning changes.

## Why a separate small service

- **The site stays static.** The service has its own subdomains and Dokploy app, so `nginx.conf`, the
  site's CSP and its promise that typed content stays in the browser are unchanged. Analytics and the
  site's service worker do not run on the account pages.
- **Node and SQLite rather than Cloudflare Workers and D1.** It needs no new npm packages, runs under
  `node --test` like the rest of the repo, fits the existing hosting and monitoring, and keeps customer
  data on our own server in the EU.
- **The cost of that choice:** one server. When it is down, printed codes do not work. The redirect is
  one route and one database lookup, so it can be moved to an edge network later without changing a
  printed code, as long as the domain is kept.

## Files

| File | Role |
|---|---|
| `server.js` | Starts everything; maintenance every 10 minutes |
| `app.js` | The pages: scan, login, account, reports, webhooks |
| `api.js` | The app's JSON API under `/api/v1` |
| `client-ip.js` | Whose address a limit counts, and Cloudflare's address ranges |
| `accounts.js`, `logins.js` | The rules for codes, accounts and login, shared by the pages and the API |
| `passwords.js`, `identities.js` | Passwords in the app; who an account is at Google and Apple, and the end of Apple's access |
| `google.js`, `apple.js`, `identity-token.js` | Plain calls to Google and Apple, and the checks of what they answer |
| `billing.js` | Subscriptions from both sources, checkout, portal, webhooks |
| `login-ways.js` | Which of a password, Google and Apple is on, and for whom; the closed login test |
| `review.js` | Access for the stores' reviewers; off without its settings |
| `stripe.js`, `revenuecat.js` | Plain calls to Stripe's and RevenueCat's API |
| `store-deletions.js` | Deletes the customer at RevenueCat after the account is deleted |
| `withdrawals.js` | The withdrawal function on `/fortryd` |
| `safety.js` | Which targets are allowed; Web Risk and the blocklist |
| `next-migration.js` | Only in this edition, the step before version 9: at the start it rehearses that migration on a copy and logs `PASSED` or `NOT PASSED`. `PASSED` also needs the line with `all checks passed` above it. `NOT HELD` says nothing about the migration: it was night, or the service was told to stop |
| `stopping.js` | What happens to connections and requests when the service is told to stop |
| `leaving.js` | Tells the door where the printed codes go when another container takes over |
| `one-writer.js` | At most one process writes in the database, also while one edition takes over from another, and older editions cannot start |
| `links.js` | The app's check of scanned links; off without `LINK_CHECK=1` |
| `mails.js`, `mailer.js` | Mail templates on one shared layout; SMTP |
| `views.js`, `strings.js`, `static/` | Pages, texts in Danish and English, styles |
| `shell.js` | Top menu and footer, the same as the site's. Change both when the site's menu changes |
| `db.js` | Schema. Append to `MIGRATIONS`, never edit an entry |
| `Dockerfile.guarded` | The image in production, with `starter/` and `reserve/`: see [One image, two editions](#one-image-two-editions). `Dockerfile` is this edition alone |
| `admin.js` | Command line tool for abuse, withdrawals, deleting an account for a customer and giving one free access |

## What a scan does

| Situation | Answer |
|---|---|
| Active code, with or without a subscription | 302 to the target, counted |
| Marked as suspicious | Warning page with the target's domain, counted |
| Blocked for abuse | "The code is blocked", 403, also after the owner deletes the account |
| Deleted by its owner | "The code is deleted", 410; the slug is never reused |

A printed code never stops because of payment (decided 2026-12-23). Without a subscription that is
`active`, `trialing` or `past_due`, the owner can still see, download and delete the codes, but not
change them, see scans or make new ones. Scans are still counted, and targets are still checked. Only a count per code and day is
stored: no IP address, device or referrer. Link previews and bots are not counted.

A count does not wait for the disk (`withoutSync` in `db.js`), because that wait was most of the time a scan
took. If the whole server stops without shutting down cleanly, the last few counts can be lost: a power
failure, a kernel crash, or a hard reset of the virtual server at the hosting provider. A crash or restart of
the service alone loses nothing, and everything else, such as codes, logins and subscriptions, still waits for
the disk.

## One process writes

SQLite allows several processes to write in turn. The service does not: its limits, its queue per customer and its clean-up are in one
process. With the order `start-first` two containers run at the same time while one takes over from the other, and the older edition may
not know that. So the database itself keeps others out:

| This process | Printed codes | Everything else | The database |
|---|---|---|---|
| **Writes**: the usual state | Answered and counted | Answered | SQLite's exclusive lock. No other process can write or even read, and `44c11656` stops with `database is locked` |
| **Reads**: another process has the database open | Answered, and counted in memory | Waits up to 8 seconds, then 503 `waited_too_long` and `Retry-After` | Open with `query_only`, so SQLite refuses every write from here |
| **Waits**: another process of this edition has it | 503 | 503 | Not open. `qrtool.db.writer` says who may open it |

- It tries to get the database 10 times a second. When it does, it first saves the scans it has counted, and then answers whoever waits.
  Nothing has happened to a request that was refused, so it can be sent again: Stripe and RevenueCat do that by themselves. A request
  whose sender has left is not carried out. At most 500 can wait.
- **The body comes first.** A request counts as under way when all of its body is here, on every path, and only then. The sender decides how fast it comes and
  whether it ever ends, so a stranger could otherwise keep the nightly backup out with half a request. A body that has not come within 8
  seconds in all gets 408 `too_slow`, and nothing has happened.
- `/health` is 200 when the printed codes can be opened, also in the state **reads**. Otherwise Swarm would never stop the old container.
  If that lasts for more than a minute, `/health/withdrawals` answers 503 `database: another process has it, …`: nobody can log in or buy.
- The system lets go of the locks when a process ends, however it ends. **But they are also gone if the process opens and closes the
  database file with `fs`**, so nothing in `service/` may do that while the database is open. `test/service-one-writer.test.js` looks for it.
- `admin.js` sends its command to the service over a socket in the container's folder for temporary files, and the service carries it out.
  With no service running it needs the database to itself.
- After `compact` the service lets the nightly backup read, until the shell that runs both has ended, for at most 20 seconds. Without a shell, as
  in `docker exec <container> node service/admin.js compact`, no backup follows, and it lets nobody in. Maintenance and requests
  under way end first. Meanwhile it is in the state **reads**. A backup taken by hand without `compact` before it fails with `database is locked`.
- The rehearsal of the next migration gets a copy that the service has made itself.
- A process that has been told to stop keeps the lock and saves scans until its last request has ended. If it never got the database, it tries once more
  at the end. The scans in memory are lost if it is still not free, which the log says, or if the process is killed.
- Docker kills a process 10 seconds after telling it to stop, so `stopping.js` has it end within 8. Idle connections are closed at once, and those whose request
  has not come in full after half a second. Requests under way are finished. After 6 seconds the calls to Stripe, RevenueCat and the others are
  given up: the customer then sees the same as when those do not answer, and a webhook is not confirmed, so it is sent again. A request that is still
  not answered after 8 seconds is cut off without an answer, for example one that waits for a slow mail server, and the log says how many.
- A code that Google warns about shows the warning also in the state **reads**, although the new answer cannot be saved yet.

**The mark.** The lock only keeps others out while this process lives, and two containers of `44c11656` know nothing of each other. So
right before this edition says `ok` on `/health` for the first time, it adds 1000 to `user_version` (`mark` in
`one-writer.js`): 1008 is version 8. An older edition refuses a version above its own when it starts, and one that already runs does not look
again. Swarm tells the old container to stop only when the new one is healthy, so by then no other old one can start, neither beside it nor
after it, and not when Swarm goes back by itself. **An edition without the mark must never be deployed on `dynamisk` again**; `DEPLOYMENT.md` has the list.

- **Why not at the start, or when it gets the database alone:** if this edition dies before it is healthy, an old one that still runs is left
  as it was, and nothing is in the way of an older edition. Swarm does not start the old one by itself: both images have the name
  `<app>:latest`, so it starts the one that was built last (read in its source, not tried). Until the mark is there the lock keeps everybody else out.
- **When nobody asks for `/health`** it marks by itself after 3 minutes with the database (`MARK_MS`). That has to be longer than Docker can take to
  call a container unhealthy, at most 115 seconds with the checks in `Dockerfile`, or the database would be marked before it is known that this edition works. It
  does not replace the health check: without one Swarm stops the old container at once. The mark is also set before the backup is let in.
  Why this one does not take the mark off when it stops: after the first `ok` the old one may be on its way out for 10 seconds, and another old one
  could then start beside it. What is left is the moment between the `ok` and Swarm's order to stop. An edition with the
  lock is then deployed at once; `DEPLOYMENT.md` has the steps. Nobody takes the mark off by hand.
- It is one number in the head of the file, written once in a transaction of its own, while the older edition may still run. No table or row is changed.
  When it cannot be written, `/health` does not say `ok`, and the older one stays.
- `versionOf` and `setVersion` in `database-files.js` are the only ones that know of it. Migrations, copies and the rehearsal keep it. An edition that does not use them cannot start.
- The way back is `44c11656` with this lock and the same mark (`rollback/dynamisk-44c11656-guard`). It is in the same image, see [One image, two editions](#one-image-two-editions).
- A backup has the mark too. One from before gets it when the service starts on it.

Two limits. A database older than version 8, or a new one, is migrated before the exclusive lock is taken, under the ordinary write lock. And
**two containers of `44c11656` that were both started before the mark** can still write beside each other until one of them stops: they do not look at the version again.

## One image, two editions

If the new edition cannot run, somebody else has to sell and open the printed codes without waiting for a person. So the image that `Dockerfile.guarded`
builds holds three things, and `starter/index.js` is process 1 and runs one of them at a time:

| What | Where | Can do |
|---|---|---|
| **The new edition** | `service/` | Everything |
| **The way back** | `reserve/service/` | Everything it could in production: `44c11656` with the lock and the mark |
| **Only the codes** | `starter/codes-only.js` | Sends scans on. Shares no code with the others, never writes, counts and stores nothing |

| File in `starter/` | Role |
|---|---|
| `index.js` | Keeps the port, starts and stops one child, asks it for `/health`. Never opens the database, never sees a request |
| `turns.js` | Which edition is tried next when both have been given up, and for how long. Only decides |
| `times.js` | Every limit, with the reason. `test/starter-times.test.js` holds them to the health check in `Dockerfile.guarded` and to the migration |
| `door.js` | Passes customers on while another container takes over: see [Taking over without a gap](#taking-over-without-a-gap) |
| `doorkeeper.js` | What `index.js` knows about the door |
| `choose.js`, `choice.js` | A person chooses the way back, without a deployment |
| `probe.js` | Short questions in a process of their own: can an edition read the variables, is the database free, what is chosen |
| `living.js` | Which processes in a group still run, for `check.js`. One that has ended without anybody waiting for it is not counted |
| `check.js`, `check-customer.js`, `check-stripe.js` | Run while the image is built. When they fail there is no image, and what runs goes on |

**The port.** The starter binds it and hands it to the child as file descriptor 3 (`LISTEN_FD`), so while one child takes over from another nobody is refused: new
connections wait in the kernel. It uses `net._createServerHandle`, which Node does not document. If a new Node drops it, the build fails.

**When an edition is given up**

- It dies: it is started again. After two deaths within 10 minutes, or five in a day, the way back runs, and stays until it breaks or the container is replaced.
- It does not answer: 30 seconds at the start, about 15 to 20 later, and the way back runs. One that has run well for over 10 minutes gets one more try, once a day.
- Both are given up: 48 seconds after somebody last had an answer the codes are opened, and the two are tried in turn. Docker kills the container
  after 60 seconds without a good answer, and all three have to have had their turn before that.
- Nobody else has the database, and no edition can read the variables: the container ends once, so that Swarm can go back to the variables from
  before. If it happens again within 15 minutes, the codes are opened instead.
- `/health` has never said `ok`, and another container has the database: the starter ends. The deployment fails, and the other one goes on.

**Whose turn it is.** Every try closes the codes and the sale while it lasts, so one that never answers must not be tried as often as one that does. For each edition by
itself, the limit grows when it does not answer in time (8, 15, 30, 45 seconds), and it is then left alone for longer (0, 1, 2, 5, 15, 60 minutes), as long as the other one can
run: one that ended without ever answering does not count, or what had hung would wait up to an hour after its cause was gone. Both start again from the beginning after a good run of 10 minutes. When neither has answered they share the longest limit, for then it is
more likely the machine that is slow. One that ran well for over 10 minutes and breaks is tried once more before it is the turn of the other one.
Played for 4 hours on a clock of its own (`test/helpers/starter-clock.js`), where one edition never answers and the other dies again and again, the sale is open:

| The other one dies | One limit for both, taking turns | Now | Now, the other way round |
|---|---|---|---|
| every 20 seconds | 18 % | 83 % | 82 % |
| every minute | 40 % | 91 % | 90 % |
| every 5 minutes | 79 % | 95 % | 94 % |

`test/starter-turns.test.js` plays these and puts mistakes in the code to see that they are found. `test/starter.test.js` runs a few of the same courses with real processes.

**The way back** is locked to its commit: `reserve/origin.json` has the hash of every file there, and `reserve/changes.patch` every difference. `test/reserve.test.js` undoes the
patch and compares. The commit is written in the test too, and in CI the test fails when the commit is gone, so `rollback/dynamisk-44c11656-guard` must not be deleted. [reserve/README.md](../reserve/README.md) says what differs. Lint leaves it alone: it is not to be tidied. It does not ask Stripe before a purchase in the app, so
there the risk of paying twice is as it was in production.

**Version 9 of the database.** The way back runs on 8 and 9. It never migrates. Migration 9 adds a table and a trigger which its code does not touch, so it was enough to let it
start, delete the copy from before the migration, and have `release` forget the warning. That is a smaller change than putting another edition in as the way back, and nothing has to be
restored: a restore would lose what customers have bought since. `check.js` refuses to build an edition that runs on a version the way back does not, and tries both on the highest one.
So migration 9 cannot be deployed without a way back. One thing is left: when Google takes a link off its list while the way back runs, the old warning stays in `warnings`. The owner then gets one warning too many.

**A migration takes its time.** It holds up its whole process for at most 25 seconds. So `db.js` says so before it begins (the message `migrates` to the starter), and gets 28 seconds, also at a
later try, where an edition otherwise has 8 or 15. Is there not so much time left before Docker loses patience, it is stopped before it has changed anything, the codes are opened, and the next try gets it all.

**The process of the rehearsal** only ever opens the trial copy, never the database. An edition that is told to stop ends it and deletes the copy before it ends itself. When the edition
is killed, the process sees within 0.2 seconds that it has lost its parent, and ends too. The copy is then deleted by the next rehearsal, or by the clean-up before the backup at night,
which the way back does too. The starter is process 1 and inherits the ended process, and Node does not wait for one it has not started. So it stays in the list of processes until the
container is replaced: one entry for each time an edition is killed during its rehearsal, without memory, files or a lock.

**A person chooses.** `node starter/choose.js way-back` writes `<database>.way-back` with a hash of the new edition. The starter looks for it every 5 seconds. The choice holds after a
restart, and ends by itself when another edition is deployed. It is refused when the way back cannot read the variables. `choose.js new` writes `new` in the same file, so that the
starter sees that somebody asked: the new edition is then tried again also when the way back had taken over by itself. When the starter cannot find out what the file says within 5 seconds it asks
again, so a choice is not lost on a slow machine.

**The alarm.** `/health/withdrawals` answers 503 with the reason from the second death in a day, and as long as something else than the new edition runs, also when it is chosen.

### Taking over without a gap

A new container starts beside the old one. The old one is the one customers are sent to until the new one **has** the database and **has** answered. Only then does the new one say `ok` to Docker, and only then does
Swarm stop the old one. Every container has a door for this, `starter/door.js`: a process of its own that never opens the database and sees no request until it is needed. The lock alone decides who
writes, as before. The door only asks for it to be let go of. If the door breaks, the handover is lost and nothing else.

| Step | Has the database | Printed codes | Everything else |
|---|---|---|---|
| 1. The new edition is loaded, cannot get the lock, and its door asks the old one | old | old | old |
| 2. The old door listens on the port. The old edition gets `leave`: it takes no more, finishes what has begun, and tells the door where the codes go | old | wait up to 1 second, then opened from that list, not counted | wait |
| 3. The old edition has ended | nobody | as in 2 | wait |
| 4. The new edition takes the lock, and migrates if it has to | new | as in 2 | wait up to 10 seconds, then 503 with `Retry-After` |
| 5. The new one answers. The old door passes on what waited and all that comes | new | new | new |
| 6. Docker hears `ok`, and Swarm stops the old one, whose door first finishes what it has passed on | new | new | new |

**When something breaks**

- The new one ends before Docker has heard `ok`: its starter tries nothing else, because the old container is still there. The old one starts its own edition again when there is nobody to pass on to and the lock
  has been free for 1.5 seconds, counted from when the old edition had told its door the codes. Then it refuses the next one for 1, 5, 15 and 60 minutes, so that a container that is started again and again does not make customers wait each time.
- The new edition hangs with the lock: its starter ends the container 19 seconds after the promise at the latest, or 28 after a migration has begun.
- The whole new container is frozen with the lock: nobody may take it from it, for that could give two writers. Codes are opened from the list for up to two minutes, and the sale is closed until Docker kills it. That is about 2 minutes, worked out from the times of the check and not measured, so the codes can be closed too in the last seconds.
- The old edition does not tell the door the codes within 2 seconds: it hangs, and is killed. It has 9 seconds to end after that.
- The new container has no door of its own, because its socket cannot be made: it does not ask, and waits for the old one to end. The deployment fails, and the old one goes on.
- The old edition ends by itself while the new one waits: the new one takes the lock, but customers are still sent to the old one, which answers 503 until it has asked for the database and has it again. Measured to 1 to 2 seconds, and up to 6 is likely.
- The old door dies while it has the port: what is in it is cut off, and a new one takes its place.

**What is asked for again.** The door reads a request in full first (8 seconds, 1 MB). One that has not been sent on can always wait. One that was sent and got no answer is only asked for again when it does nothing but
show something: `/k/`, `/static/`, `/konto` and the page of a code. Everything else gets 503 without `Retry-After` and is told that it may have been done (`outcome_unknown` for the app), also the answer from a login at Google, which works once. `waited_too_long` is only said about what was never sent on. At most 500 wait.

**Two images that are not the same.** The doors meet on the volume: `qrtool.db.<id>.door`, a socket for each container. The first line is JSON with `v` and `ask`. `who`, `give` and `pass` have to go on working as they do
in version 1. Unknown fields are ignored, and an unknown `ask` is answered with `unknown`, so what is new gets a new name. `test/starter-handover.test.js` has those lines written out. The new one is told the
version of the database first, and does not ask for it when that is newer than it knows. `pass` cannot be reached over HTTP.

**Several in a row, and back again.** There is no special case. Whoever wants the database asks the door that answers `ready`. A door that has given it away looks for the one that is `ready` now, not for the one
it gave it to, so they cannot send in a ring. Going back to an older image is one more container that asks.

`test/starter-handover.test.js` runs two and three containers on one database with customers all the time. Nothing here has been tried on a real Swarm or behind Traefik.

### Deploying it

`scripts/deploy-service.js` does it; [DEPLOYMENT.md](../DEPLOYMENT.md) has the steps. Read in the source of Dokploy v0.32.0 and Docker v28.5, not tried on a real Swarm:

| Field in Dokploy | Value | Why |
|---|---|---|
| Dockerfile | `service/Dockerfile.guarded` | No edition without the lock has that file, so its build fails and nothing that runs is touched |
| `createEnvFile` | off, **before every build, also on the way back** | While it is on, Dokploy writes every variable of the app in `service/.env` before it builds. `Dockerfile.guarded.dockerignore` keeps that out of the image too. The script turns it off, reads it again, does not build when it is still on, missing from the answer or cannot be read, and never turns it on, whatever happens. Images from before can still hold the keys |
| `Order` | `start-first` for seconds during the first change, otherwise `stop-first` | The first time the old one has to go on until the new one is healthy. `beside` does the same for a later one, which takes over through the door. With an older image that has no door the new one waits for the database and never says `ok`, so the deployment fails and the old one goes on |
| `FailureAction` | `rollback` | `pause` would leave wrong variables. The image is `<app>:latest` also after it, but that has the way back in it |
| `rollbackConfigSwarm` | `stop-first`, `pause` | When it is empty Dokploy uses `start-first` |
| `command`, `healthCheckSwarm` | empty | They would go past the starter or its times |

- The deployment has read its settings when it is in the list of deployments, not when the app says "running". Then the script puts `Order` back and reads it, also after an error, a request nobody
  answered, or a signal. After `SIGKILL` nobody does: `repair` is for that. **Until then `<app>:latest` is still `44c11656`, and one press on Reload gives two writers.**
- `test/deploy-service.test.js` cuts it off at every request, before and after it is carried out, against a Dokploy that is only a file. Never run it against the real one to try it.
- `later` stops the old one first, and so does `Reload`. **That closes the codes and the sale** while the container is replaced, by estimate 8 to 12 seconds. 0.7 seconds of that is this code; the rest is Docker, and not measured.

### What is left

- A build that hangs is stopped after 120 seconds. The shell stays as process 1 for that, because nobody inside a container can kill process 1. Not tried in a real build yet.
- The same mistake in both editions, a full disk or a damaged database: no sale. The codes are open as long as the database can be read.
- An edition that answers `/health` but does its work wrongly is not seen after the build. A person chooses the way back.
- While the new edition migrates the database, purchases wait for 10 seconds and are then told to come back. A migration can take 25 seconds.
- A scan that is opened from the list of the door is not counted.
- A silence is seen after 15 to 20 seconds. While both are broken, a scan can wait up to 45 seconds during a try.
- Docker can still kill the container during such a try. In 400 random courses of 90 minutes where both go on breaking it never happened, in 800 others 5 times.
- When the other edition is well, a slow try may be given up too early: with one that hangs five times and is well after that, beside one that hangs every minute, the sale is open 87 % of the time and not 90 %.

## Login limits

An email address can get 5 login links per 15 minutes, at most 3 of them asked for by one network, and one IP address can ask for 20 per hour. The first
window is as long as a link lives, and mails that could not be sent do not count. Someone who asks for links
to a customer's address therefore cannot lock the customer out: whenever a new link is refused, the ones
already in the inbox still work, unless they have been used, or the customer has just logged everybody else out, chosen a new password with a
code or deleted the account. That ends them, so the refusal does not promise that they work. The places are not given back then: the limit is on mails sent. The price is deliberate: an address can get 20 login mails an hour and 480 a day,
where a one-hour window would allow 5 per window but could keep the customer out. From one network it is 12 an hour and 288 a day. Windows are fixed and start
with the first request, so 60 minutes that begin late in one window can hold a few more than 20, and with a
one-hour window nearly twice 5. A mail counts from the moment sending starts and is given back if it fails, so
while the mail server hangs, a request can be refused although nothing has arrived yet.

**Networks.** For IPv6, "one IP address" is a /64 network, which one subscriber has. The /48 around it, which one rented server can have,
gets ten times as much for login, reports and withdrawals, no more than one /64 for mails to one address and wrong codes at it, and twice as much for the link check. A /64 at its own limit uses up nothing of its /48.

**When the memory is full.** The counters are in memory: at most 50,000 networks and 100,000 addresses or accounts of each kind. A stranger with many networks can fill that, and must
then neither keep new customers out nor lift a limit:

- Nothing that is refused or given back takes any room, and the limit on a network is counted before the one on an address. So one network cannot fill the memory: every counter costs it one of its own 10 to 100 tries an hour.
- Wrong guesses at codes and passwords have a memory each, apart from the mails.
- Login, the forms (reports and withdrawals) and the link check each have their own memory, and networks are never in the same one as email addresses and accounts.
- When there is no room, the oldest network is forgotten. That stranger has plenty of others anyway.
- Of email addresses and accounts the least used is forgotten, never one that has reached its limit. New ones are only refused if every one of the 100,000 has reached its limit.
- The log says so once a day for each kind, without addresses, and `GET /health/limits` answers 503 with the kind for an hour after it last happened.

The refusal page says so: while any mail to the address is still on its way, it asks the visitor to check the
inbox in a moment and try again, and only afterwards does it point to the links already sent.

## Subscriptions

Only a signed webhook gives or removes the owner's access; returning from Checkout does not. An event only tells
which subscription changed, and the current state is then read from Stripe, so late or repeated events
do no harm. If a mail cannot be sent, the webhook answers 500 and Stripe's retry sends it.

The mail about an ended subscription is sent when the last source of access ends. If it fails, maintenance
sends it within 10 minutes.

**One subscription per account.** The database only learns of a purchase from the webhook, and a payment page can be
paid for 31 minutes. So before a new page is opened for a customer Stripe already has, the service closes the open
pages whose `success_url` is on our account page, and then asks Stripe for the finished pages and for the
customer's subscriptions, in that order: a page paid a moment ago cannot be closed, but is then found in one of the two lists. An
unfinished subscription on our two prices, or one we know, is stored, and the customer goes to the portal. Another product's pages and prices are left alone and stop nothing. A first purchase
has nothing to ask about.

- An error, a timeout or a page that cannot be closed never counts as "no subscription". No page is opened, the
  customer is told that no new subscription was started, and the log says `payment page not opened: ...`. Pressing again later is safe.
- One error is passed over: 403, which is a key without the permission. It lasts until a person mends the key, so it must not
  close the shop. Only that question is skipped, the other answers still count, and each time the log says
  `STRIPE KEY LACKS A PERMISSION (checkout sessions): a second subscription cannot be prevented`. The key needs Checkout Sessions: write and
  Subscriptions: read. A 403 when the customer or the page is made is still an error, and one while an account is deleted keeps the account.
- Stripe makes the subscription [after the payment](https://docs.stripe.com/changelog/basil/2025-03-31/checkout-legacy-subscription-upgrade).
  A finished page of ours whose subscription is not in the list is a payment on its way: no page is opened, the customer is told not to pay again,
  the account is not deleted, and the log says `payment page cs_... is finished but its subscription is not there yet`. It counts for a day, so nobody waits longer for one that never comes.
- All these questions together have 10 seconds, because other purchases and events wait in the same queue.
- A refused card leaves nothing behind in our API version. Should there be an `incomplete` subscription on an open page anyway, closing the page
  [ends it](https://docs.stripe.com/billing/subscriptions/overview), so the customer gets a new page. One that is still there sends the customer to the portal.
- When a subscription becomes known, from Stripe or from the app, pages left open are closed in the background. If that fails, the log
  says `payment pages left open beside a running subscription`; they can be paid until they are 31 minutes old.
- If two run anyway, the log says `one account has 2 running subscriptions: sub_..., sub_...` once, when the second one becomes
  known here. The account page
  shows only one of them. One of the two can be another product's (look its price up first: at Stripe for `sub_...`, at RevenueCat or in the store for `rc:...`). Nothing is cancelled or refunded by itself: do it by hand, for all but one.
- At every start the log says `one subscription per account: open payment pages are closed ...`, and just after
  `listening on ...` one number: `accounts with more than one running subscription: 0`.
  - Running means the same as in the line about 2 running subscriptions: from Stripe or from the app, in any state but `canceled`,
    `incomplete_expired` and `incomplete`. So one whose card was refused (`past_due`, `unpaid`) counts. While purchases in
    the app are switched off, one from the app only counts until its end date.
  - The number is only what our database knows. It does not prove that anybody has paid twice, and 0 does not prove that nobody has: a
    subscription we have not been told about is not in it. When it is not 0, look the accounts up and compare with Stripe
    and RevenueCat before anything is cancelled or refunded.
  - It is one `SELECT` on a connection that can only read, after the service has begun to answer. If it fails, the line ends
    with `could not be counted`, and nothing else happens. It is in the log only, at no health address.

Before an account is deleted, its open Checkout sessions are closed and Stripe is asked for
subscriptions; if one can still charge, or Stripe does not answer, the account is kept. If an active
subscription on our prices has no account anyway, the log says `subscription sub_... is active but has
no account`. Cancel and refund it in Stripe; the service does not do it by itself.

The code accepts test keys only, unless `STRIPE_LIVE_MODE=1` is set together with a live key.

#### When the shop has a problem

`GET /health/withdrawals` answers 503 for these too. It is the address that is already watched, and they all need a person because
of a purchase or a subscription. Reasons that begin with `payments:` are about the shop, the others about withdrawals, and several are
separated by `;`. A monitor that is already down says nothing new when one more reason comes, so read the whole answer
again when one is mended. Anybody can read it, so it holds only what fails and a number.

- `payments: Stripe refuses the key (403) for closing pages, listing subscriptions`: the key lacks a permission. It counts wherever it
  happens: before a sale, in the background, at a deletion or for an event from Stripe. It stands until the same call has
  worked again, however long that takes. `making a customer` or `making a page` means that nobody new, or nobody at all, can
  buy, `reading a subscription` that a purchase gives no access, `opening the portal` that nobody can cancel or change the card
  there. The others mean that a customer can come to pay twice. The permissions that only the clean-up after a deletion uses are
  not in it. When the key is mended, restart the service: some calls are rare (`closing pages` needs a page left open), so
  the reason can stand for weeks after that and hide a new one, also about a withdrawal. It is not ended by another call that
  works, because that does not prove this permission.
- `payments: Stripe does not accept the key (401)`: the key is wrong, revoked or expired. Nobody can buy, and purchases give no
  access. It comes at the first call, also for an event from Stripe, and ends when any call has worked.
- `payments: no payment page could be opened for an hour or more`: at least two attempts have failed, with an hour or more from the first to
  the last, and none has worked in between, whatever the error is, for example a price that has been closed. It is for
  few customers, where a lasting error does not give three in a day. It ends when a payment page is opened,
  or a week after the last failure, so that it does not hide a new reason for good. Failures more than a week apart are not counted
  together. One failure alone is never an alarm, and the portal is not in it. One customer whose own old page cannot be closed
  can give it too, while others can buy.
- `payments: payment pages not opened in the last 24 hours: 3`: customers pressed the button to buy and got the error page. Those
  who already had a subscription, and were to be sent to the portal instead, are in the number too; the account page's own button to the portal is not. It begins at three
  (`MANY_REFUSALS`), and each customer counts once for each hour of the clock. So one customer in an outage of up to an hour is
  never more than two, while three customers, or one who is refused in three different hours, is an alarm. It stands until
  fewer than three are from the last 24 hours, also after a sale that worked: customers Stripe knows can be refused while new ones can buy.

`GET /health/app-sales` is for sales in the app alone, so that it neither hides a withdrawal that waits nor is hidden by one. **It needs a monitor of
its own.** The two above about the key are only told at `/health/withdrawals`:

- `payments: the app could not sell for an hour or more, because Stripe did not say if a payment was under way`: when `POST /account/refresh`
  has answered `canSubscribe: false` because Stripe did not, maintenance asks Stripe the same about that customer every 10 minutes. The alarm is about
  those questions and not about customers: one who is refused is enough to find a lasting error, and none can give an alarm while Stripe
  works. It ends when Stripe answers, at most 10 minutes later. A short outage is never an alarm.
- `payments: the app cannot sell to 2 customers, because Stripe does not close their payment pages`: Stripe answers everything else. It begins at two
  customers, because one can be a payment under way, and ends when their pages are too old, after about half an hour.

An app that only watches is in neither.

All of them are only in memory. A restart or a deployment ends the alarm without mending anything: a missing permission or a dead key is told again
at the next call that needs it, and the refusals begin at zero, also for the hour. `admin.js` is a process of its own, so what fails there is not counted.

### Free access for one account

One account can have lasting access without a subscription: a row in `free_access`, set by hand. There is no list of
addresses in the code or the environment. `billing.hasAccess` answers for both kinds, so the pages, the API, the scan
numbers and maintenance treat it like a running subscription. It has no end and no maximum of codes, and nothing is sold to
it. It gives no rights over other accounts, and login, limits, checks of targets and blocks are the same as for everybody.

```bash
docker exec -i <container> node service/admin.js free-access            # is the account there, and is it on
docker exec -i <container> node service/admin.js free-access --on       # an account that is there
docker exec -i <container> node service/admin.js free-access --create   # the same, and makes the account first if there is none
docker exec -i <container> node service/admin.js free-access --off
```

Type the address on the next line, as with `delete-account`. It is never shown. DEPLOYMENT.md says how to do it from Dokploy
without a shell on the server.

- An account made with `--create` has no way in. It opens when somebody logs in with a mail to the address, like any other, so
  check the address first: whoever has that mailbox gets the access. An account whose address nobody has proven (made with
  Google or Apple) is refused until its owner logs in by mail.
- A real subscription on the same account goes on and **still charges**. The command says so, and the pages and the app show it
  as ever, so it can be cancelled. When it ends, no mail is sent, because access has not ended. A payment page that was open
  when the access was given can still be paid for up to 31 minutes.
- Switched off, the printed codes still work, also those above the maximum, but they cannot be edited without a subscription.
  No mail is sent: tell the owner.
- It is deleted with the account. A new account with the same address does not have it.

## What the customer is told before and after a purchase

The Danish Consumer Contracts Act ([Consolidated Act no. 1184 of 28 September 2025](https://www.retsinformation.dk/eli/lta/2025/1184),
read together with [Act no. 723 of 20 June 2025](https://www.retsinformation.dk/eli/lta/2025/723), which changed it from 19 June 2026)
decides it: section 8 says what to tell before the purchase, section 13 that it must come again in writing, section 19 that
the 14 days only start then, and section 25 that a customer who withdraws only pays for the days used if they asked for an
early start and were told about it.

- `contract.js` holds the text. The account page shows it before the payment, and the first receipt repeats it with the price
  that was bought. The part on withdrawal is annex 1 and 3 of the act word for word, with the
  paragraph on withdrawing online that Act no. 723 put in annex 1 (in English annex I of Directive 2011/83/EU as amended by
  Directive (EU) 2023/2673), because section 9 accepts exactly that as enough. Do not rewrite it.
- The customer ticks a box, never ticked in advance, that asks for the subscription to begin at once. Without it there is no
  checkout. The words and the time are stored on the account and repeated in the receipt; with several requests, the last.
- The period and the price in the receipt come from the paid invoice, not from what was asked for: two tabs can hold two
  checkouts. `start_plan` holds the plan last asked for until the first payment, and the plan that was paid after it.
- The act also wants the seller's address and telephone number in both places. They are written in `contract.js` and not in
  the environment, so the service cannot sell without them. Change them on the two terms pages too.
- Change the prices in `contract.js` when you change them in `strings.js`.

## Withdrawing from the contract

Since 19 June 2026 anyone who sells to consumers online must have a withdrawal function: section 20 a of the Danish
Consumer Contracts Act ([Act no. 723 of 20 June 2025](https://www.retsinformation.dk/eli/lta/2025/723), article 11a of
Directive 2011/83/EU). It is at `/fortryd` on `BASE_URL`. The words on the links and on the last button ("Fortryd aftale" and
"Bekræft fortrydelse", "Withdraw from contract here" and "Confirm withdrawal") are the law's own, so do not change them.

- The customer gives a name, the email on the account and, if they want, another address for the receipt. The law allows
  no more than that. A login is not needed, because the link must work for somebody who no longer has it.
- The second step sends the statement. It is stored first; then a receipt with its content and time goes to the customer, and
  a notice without name or address to `ABUSE_EMAIL`. A mail that fails is tried again every 10 minutes for a day and then
  once an hour, until it is sent or the case is closed. A receipt address the mail server refuses for good (5xx
  to `RCPT TO`) is not tried again and gives no alarm; `admin.js` shows it, and the customer must be answered another way. After a day every attempt writes `withdrawal <id>: has waited …` in
  the log.
- `GET /health/withdrawals` answers 503 when a mail has waited for over an hour or a case has been open for over 10 days, and
  says which of the two. The same address tells about the shop, in reasons that begin with `payments:`, see
  [When the shop has a problem](#when-the-shop-has-a-problem). Let a monitor watch it: when the mail is down, a mail cannot tell you. It holds no personal data
  and is not the container's health check, so it never restarts the service. `/health` still answers 200.
- The receipt goes to an address nobody has proved is theirs, so it must not be of use for spam. The name cannot hold a link, more
  than 4 digits or more than 80 characters, the addresses cannot hold `/ ? = & % #`, and an address that is not the
  recipient's own gets an invisible space (U+200B) after each dot and @, so mail programs make no link of it. At most 50
  receipts an hour go to addresses without an account. The rest wait; the withdrawal counts and the notice is sent at once.
- **Nothing is cancelled or refunded by the service**, and nothing tells the visitor whether the address is a customer's. A
  person checks the deadline, cancels and refunds in Stripe and answers the customer. The law gives 14 days for the refund.
- One IP address (see [Login limits](#login-limits) for IPv6) can send 10 an hour, and one address gets 5 receipts a day unless its owner is
  logged in. The refusal says to write a mail instead, and so does every error on the page. The log says that it happened.
- A statement is deleted after 12 months, handled or not; the backups hold it up to 30 days more. It is not tied to the account, so it survives when the account is deleted.
- Purchases in the app are withdrawn from at Apple or Google.

```bash
docker exec <container> node service/admin.js withdrawals
docker exec <container> node service/admin.js withdrawal <id>           # name, addresses and the customer at Stripe
docker exec <container> node service/admin.js withdrawal-handled <id>
```

How to handle one:

1. `withdrawal <id>` shows the customer at Stripe and whether they asked for the subscription to begin at once.
2. Check the deadline: 14 days from the purchase, or from the day the first receipt with the contract reached the customer if
   that was later. Never refuse only because 14 days have gone: if the customer never got that receipt, the period is up to 12
   months longer (section 19, subsections 3 and 4).
3. Cancel the subscription in Stripe **immediately**, not at the end of the period. When Stripe says `canceled`, access ends,
   the printed codes keep working, and the customer can delete the account at once, although the paid period is not over.
4. Refund the payment to the same card within 14 days of the withdrawal. You may keep the share for the days between the
   purchase and the withdrawal only when the customer asked for the early start and got the receipt with the contract.
5. Answer the customer, and run `withdrawal-handled <id>`.

Handle it before the account is deleted. Afterwards `withdrawal <id>` cannot say who the customer at Stripe is, or whether they asked
for the early start: look the address up in Stripe, and look at the first receipt.

## Deleting an account for a customer

For a customer who writes that they cannot log in and want the account deleted. If they can read mail sent to the account's
address, they can also log in and delete it themselves, so offer that first.

1. **Make sure that the writer owns the address.** The sender of a mail can be forged, so the mail itself proves nothing. Write a
   new mail to the address of the account, typed by hand. Do not press reply, because the answer can go somewhere else.
   Say that all printed codes stop working for good, and ask them to send a code back: make a new one each time with
   `openssl rand -hex 8`, take it only once, and only within 7 days. Go on when it comes back.
2. **If they no longer have that mailbox**, do not delete on their word. Whoever deletes an account stops somebody's printed codes
   for good, and an invoice is also known to a bookkeeper, a former employee or anybody it was forwarded to. So all of this is needed:
   - At least **two** things that fit, and never two from the same invoice: an invoice (number, date and amount), the last four digits and expiry of the card,
     or the destinations of several of the codes.
     Bought in the app, there is no invoice from us: ask for the order number and date on the store's receipt, which you can look up in
     RevenueCat or the store's console, and for the destinations of several of the codes.
     Without a subscription and without codes there is nothing to compare, so the account stays.
   - A mail to the account's address about the request, how to object, and that it will be deleted in 14 days. **Wait the 14 days.** Any objection stops it.

   Give the same answer whether the address has an account or not, also when you refuse: "If the address has an account,
   we need the following to delete it", and never "the account" or what did not fit.
3. See what will happen. Type the address on the next line and press Enter. Never write it in the command itself: then it
   ends up in the shell's history and in the list of processes. Nothing is changed:

   ```bash
   docker exec -i <container> node service/admin.js delete-account
   ```

4. Delete it with the account id from step 3, and type the address again:

   ```bash
   docker exec -i <container> node service/admin.js delete-account --delete <id>
   ```

5. Answer the customer. The page about deleting says what is kept.

The command follows the same rules as the page and the app: a running subscription at Stripe, or one in a store that still
renews, must be cancelled first, and the command says so. Stripe and RevenueCat are asked before anything is deleted, and
when one of them does not answer, nothing is. The customer must cancel in a store themselves. The output only holds ids, numbers and
states. If a subscription has just ended, the customer may get the usual mail about that.

It runs beside the service, which does not know about it. If the customer opens the payment page in the same second, a checkout
can be left open for up to 31 minutes. If it is then paid, the log says `subscription … has no account: cancel it in Stripe`.

### What is left in the files

- SQLite leaves deleted rows in the file until their place is used again, and a backup copies them too. So every connection from `openDatabase` has
  `secure_delete`, which writes zeros over them, and the service empties the log beside the database (`-wal`) every 10 minutes.
- That misses a few copies which SQLite leaves when it moves rows between pages (6 of 2,654 deleted accounts in a test with random writes).
  `node service/admin.js compact` rewrites the file without them. Run it every night before the backup: the promise of 30 days counts on it.
  A scan waits while it runs. That is milliseconds as long as the file is small.
- Copies somebody makes by hand are not in any clean-up. Delete them within 30 days.

### Customers at Stripe

Stripe gets the email when the payment page is opened. When an account is deleted, its customer at Stripe is deleted too if there is no
subscription, invoice or payment there, whatever its state. That happens in the background, so the customer does not wait for Stripe. Otherwise it stays, because the Danish Bookkeeping Act wants the invoices kept for five years **from the
end of the financial year they belong to** (section 12).

The key needs `Customers: write`, `Invoices: read` and `PaymentIntents: read` for this. Without them, or when Stripe does not answer, the account is
deleted and the customer stays, and the log says `cus_… is kept at Stripe although its account is deleted`. It is not tried again.

A restart in the middle loses the clean-up, and the customer stays. So the log says `customer at Stripe of a deleted account: clean-up begun`, and then either `clean-up ended` or the line above. Begun
without an end is one that was lost. The line has no id, and there is no queue as for RevenueCat, whose table only holds app user ids; one for Stripe needs a migration. The yearly clean-up finds
these customers: they have an email but no subscription, invoice or payment.

So somebody has to clean up by hand, once a year after the financial year has ended:

1. In Stripe, take the customers with `product` = `qrtool` in their metadata: other products share the Stripe account, and one of them can also
   write an `account_id`. Keep those with a running subscription.
   Customers from before `product` was added at the end of December 2026 only have an `account_id`. Look at each by hand: the request that made it, in the log in Stripe's
   Dashboard, has an idempotency key that begins with `qrtool-customer-`. If you cannot see that it is ours, leave it.
2. Skip those who still have an account here. The id is the one in the metadata, and the last line this prints is 1 for an account that exists. `compact` comes
   first because the service has the database alone (see [One process writes](#one-process-writes)):
   `docker exec <container> sh -c "node service/admin.js compact && node -e \"console.log(new (require('node:sqlite').DatabaseSync)('/data/qrtool.db',{readOnly:true}).prepare('SELECT count(*) AS n FROM accounts WHERE id = ? AND stripe_customer_id = ?').get(process.argv[1],process.argv[2]).n)\" \"\$@\"" sh <account id> <cus_...>`
3. **Without any invoice or payment:** delete them now.
4. **With invoices or payments:** wait until the last one belongs to a financial year that ended more than five years ago.
5. [Deleting the customer](https://docs.stripe.com/api/customers/delete) removes the card, but Stripe
   can still show the customer's history. [A redaction job](https://docs.stripe.com/privacy/redaction) also removes the name and address from
   what belongs to the customer. It cannot be undone, and in December 2026 it was a preview one has to ask Stripe for.

## Purchases in the app (RevenueCat)

The app sells the subscription through the App Store and Google Play, and RevenueCat keeps track of it. The
app must log in to RevenueCat with the account's `appUserId` before it shows a price. That id is a random
UUID, and the only thing RevenueCat gets from this service; never set the email as an attribute.

RevenueCat's restore behavior is "Transfer if there are no active subscriptions": an active subscription stays with the
account that bought it, and only one that has ended moves when it is restored on another account. Apple's and Google's
server notifications are on, but "Track new purchases from server-to-server notifications" is off, because with this
behavior it can tie a purchase to the wrong id for good. `DEPLOYMENT.md` has the settings.

`POST /revenuecat/webhook` follows the same rule as Stripe: the event only says which accounts changed (a
`TRANSFER` names both sides), and the state is read from
`GET /v2/projects/{project}/customers/{appUserId}/subscriptions`. The purchase must have the entitlement in
`REVENUECAT_ENTITLEMENT` and come from the App Store or Google Play. Access granted by hand in RevenueCat
("promotional") does not count here.

| RevenueCat says | Status here | Access | Can the account be deleted |
|---|---|---|---|
| gives access, `trialing` / `active` | `trialing` / `active` | yes | only when it no longer renews |
| gives access, `in_grace_period` | `past_due` | yes | only when it no longer renews |
| no access, billing is being retried | `unpaid` | no | only when it no longer renews |
| no access, `expired` before its period is over and still set to renew (refunded but not cancelled) | `unpaid` | no | when the period is over, or it no longer renews |
| no access, `paused` / `incomplete` | the same | no | only a paused one that no longer renews |
| no access, no longer renews, or `expired` with its period over | `canceled` | no | yes |
| not listed any more (moved to another account) | `canceled` | no | yes |

- **One subscription at a time.** While a store subscription can still charge, the site sells nothing and says
  where it is managed. RevenueCat is asked right before Checkout opens, because a purchase in the app can be
  newer than the last event. Only accounts that have used the app are asked about, so an outage at RevenueCat
  does not stop other customers from buying. Purchases and Stripe's events wait in the same queue though, so
  when RevenueCat does not answer at all, each question can delay them by up to 15 seconds. In the
  other direction, the API answers `canSubscribe: false`, but the service cannot stop a purchase in a store. The app
  must therefore call `POST /account/refresh` right before it opens the store's purchase, and only go on when that answers `canSubscribe: true`,
  and call it again right after the purchase: that closes a payment page left open on the site.
- **What the refresh asks Stripe.** The webhook about a payment on the site can be late, and so can the one about a subscription that has
  ended. So a subscription at Stripe that is known here is read again, and when Stripe does not answer, what we know stands. When the account has a
  customer at Stripe, and no subscription that runs or free access, the refresh asks Stripe the same as before a new payment page
  (see [One subscription per account](#subscriptions)): it closes our open pages, so none of them can be paid afterwards, and looks for a
  finished page and a subscription.
  - A subscription that runs is stored and gives access at once. The webhook then changes nothing, and still sends the receipt.
  - A finished page without a subscription: `canSubscribe: false` with `subscription: null`. The app must not sell, and can ask again.
  - Stripe does not answer: `canSubscribe` is false only for an account that opened a payment page within the last 24 hours, and after
    Stripe last gave a clear answer, because only that one can have a payment we have not heard of. Everybody else can buy. The log says
    `Stripe not asked about a payment on the site: ...`, and [the monitor](#when-the-shop-has-a-problem) hears it when it lasts.
  - A clear answer: no page of ours was open any more, and none was finished without its subscription being listed or known to have ended. It
    holds until a new page is opened, because [a page at Stripe](https://docs.stripe.com/api/checkout/sessions/object.md) that is `expired`
    is never processed any further, and one whose payment takes days is `complete` from the beginning. An open or unexplained finished
    page seen later ends it. It is kept in memory: after a restart the 24 hours count again until Stripe has answered.
  - The key lacks a permission (403): the lists of pages can give a clear answer without the list of subscriptions. A finished page whose
    subscription is not known here to have ended means `canSubscribe: false`, however old the page is: the same missing permission keeps us
    from hearing that it was paid. When the permission for the pages themselves is missing, it is as if Stripe did not answer.
  - `POST /account/refresh?watching=1` is for an app that only looks for something that has been bought. It leaves an open page alone, because the
    customer may be paying on it. `canSubscribe` is always false in that answer, so nothing can be sold on it. It has a limit of its own.
    Without it, as in every app up to 0.1.6, the page is closed.
  - Many at once from one account share one round of questions, but only one that has not begun, so no answer is older than the request.
  - The account was deleted while the refresh waited: 401.
  - RevenueCat and Stripe together get 12 seconds from the request until Stripe is given up, the wait in the queue included,
    because the app stops waiting after 15. If RevenueCat itself is slower, or the queue is, the app gets no answer in time and does not sell.
  - `GET /account` asks nobody. An app that only calls that before a purchase, as 0.1.5 did, can still sell in the gap.
- **Lost events.** RevenueCat stops trying after about 80 minutes. Every 10 minutes the service therefore reads
  accounts whose event failed and subscriptions whose period has ended, and every running subscription once a
  day. A mail about an ended subscription that could not be sent is logged and tried again then too. During an
  outage customers keep the access they had.
- **Deleting the account.** Only the customer can cancel in a store, so the account is kept until the
  subscription no longer renews. Unlike with Stripe, the rest of a cancelled period does not have to pass. It is
  lost then, and both the page and the API's `deletion.message` say so first. If the customer switches renewal on again afterwards, the log says `which has no account`; the customer must
  cancel it in the store.
- **Deleting the customer at RevenueCat.** The account is deleted at once. Its random app user id waits in the table
  `store_deletions`, and maintenance calls `DELETE /v2/projects/{project}/customers/{appUserId}` until the answer is
  404 with the type `resource_missing`: RevenueCat answers 200 when it has [accepted the request](https://www.revenuecat.com/docs/dashboard-and-metrics/customer-profile#delete-customer)
  and deletes later. The pauses grow from about 10 minutes to 6 hours, and it never gives up. This only covers accounts that have
  used the app, and not the store reviewers' account, which gets the same id again. It does not cancel a subscription in
  the App Store or Google Play, which is why the customer has to do that first.
  It needs `REVENUECAT_DELETE_KEY`. Without it, or when the key is refused, the ids wait and the service runs on.
  `GET /health/store-deletions` answers 503 with the reason: `REVENUECAT_DELETE_KEY is not set` (somebody is waiting),
  `REVENUECAT_DELETE_KEY was refused`, or `waiting for over a day`. The log has no ids in it.
  A key that belongs to another project than `REVENUECAT_PROJECT_ID` gets an
  [`authorization_error`](https://www.revenuecat.com/docs/api-v2#tag/Error-Handling/Error-Types), so it counts as refused. That `resource_missing` can never
  mean the project is not documented, so `DEPLOYMENT.md` has a check of the key and the id.
- **The public page about deleting.** `https://qrtool.dk/slet-konto` and `https://qrtool.dk/en/delete-account` say how
  to delete the account without the app, what is deleted, and what is kept for how long.
  [Google Play requires it](https://support.google.com/googleplay/android-developer/answer/13327111), and the address
  goes in the Data safety form in Play Console. The page names the developer as in the store listing. Change it when the
  service, how long something is kept, or the words on the buttons change. A customer who cannot log in is told to write
  a mail: see [Deleting an account for a customer](#deleting-an-account-for-a-customer).
- **Buying again after that.** With the restore behavior above, an active purchase stays with the app user id that made
  it. Once that customer is deleted, RevenueCat should have nothing that ties the purchase to the old id, so a purchase or a restore
  should belong to the new account. RevenueCat does not document this case: try it in the sandbox before the app sells. For the
  first minutes after the deletion the old customer still exists, and a restore on a new account fails; it can be tried again later.
- **An unknown customer with a running subscription** is treated as an error (a wrong project id looks the same),
  not as an ended subscription.
- **Switched off again** after use: known store subscriptions keep their access until the paid period ends. Until then
  the site sells nothing to the customer, and the account can only be deleted when the subscription was
  already cancelled. After that they are ignored, because nothing can bring news of them. The store may still be
  charging, so tell those customers to cancel there.

## The app's API

JSON under `BASE_URL/api/v1`. The token goes in `Authorization: Bearer <token>`. Cookies are never read here,
and the token does not open the pages. There are no CORS headers, so websites cannot use it. It works without
the RevenueCat settings, but then `canSubscribe` is false and `/account/refresh` answers 404.

| Method and path | Body or query | Answer |
|---|---|---|
| `GET /logins` | | `{password, google, apple}`: which ways are switched on, without a token. Show no button for the others |
| `POST /login` | `{email, lang?, password?, link?}` | 202 `{loginId, expiresIn}`; mails a 6-digit code. `password` is the account's from when the code is used, and `link` is from a `use_mail` answer |
| `POST /login/verify` | `{loginId, code, logoutOthers?}` | `{token}`. With `logoutOthers: true` everybody else is logged out, and Google, Apple and the password are removed, except what this code adds |
| `POST /login/password` | `{email, password}` | `{token}` |
| `POST /login/handoff` | `{code, verifier}` | `{token}`, after Google |
| `POST /login/apple` | `{authorizationCode, identityToken, nonce, lang?}` | `{token}` |
| `POST /logout` | | 204 |
| `POST /logout/others` | | 204; logs out every other phone and browser. 10 an hour for each token, together with the one below |
| `GET /account` | | `{email, lang, appUserId, maxCodes, subscription, canManagePayment, canSubscribe, deletion, logins}` |
| `DELETE /account/logins/{password\|google\|apple}` | | the account, without that way to log in; logs out every other phone and browser |
| `PATCH /account` | `{lang}` | the account |
| `POST /account/refresh` | `?watching=1` | the account, read again from RevenueCat, and from Stripe when a payment on the site can be under way; call it right before a purchase, and after a purchase or restore. 30 an hour, and 30 more with `?watching=1` |
| `POST /account/manage` | | `{url}`: a short-lived link to the account's own customer portal at Stripe |
| `DELETE /account?confirm=1` | | 204 |
| `GET /codes` | | `{codes: [code]}` |
| `POST /codes` | `{name, target}` | 201 code |
| `GET /codes/{id}` | | `{id, url, name, target, state, notice, scans, createdAt, updatedAt}` |
| `PATCH /codes/{id}` | `{name?, target?}` | the code |
| `DELETE /codes/{id}?confirm=1` | | 204 |
| `GET /codes/{id}/scans` | | `{total, recent, days: [{day, count}]}`; the last 30 days that had scans |
| `POST /links/check` | `{url}` | `{result, warning, redirect}`, without a token; see [Checking scanned links](#checking-scanned-links) |

`subscription` is null or `{active, source, store, status, plan, endsAt, renews, manageUrl}`: `source` is `stripe`
`store` or `free`, `store` is `app_store`, `play_store` or null, and `plan` is only known for Stripe. `free` is [lasting access
without a subscription](#free-access-for-one-account): always active, with `plan`, `endsAt` and `manageUrl` null and `renews` false, and
`maxCodes` is 9007199254740991, which means no maximum. Say nothing about payment for it. A real subscription on such an account is
shown instead, with `active: true` also while it is paused. The subscription is also shown
with `active: false` while it gives no access but can still charge. Sell only when `canSubscribe` is true.
`logins` is `{password, google, apple}`: what this account has.
For Stripe, `manageUrl` is the account page, which also sells and needs a login in the browser; it is kept for
older apps. Use `POST /account/manage` instead when `canManagePayment` is true; that is
every account that has been to Checkout on the site, also after its subscription has ended. `deletion` is `{allowed, code, message}`. With `allowed: true`, `message` is null, or says that the rest
of a paid period from the store is lost: show it before the customer confirms. `scans` is null without a subscription.

An error is `{error: {code, message}}` with a real status. `message` is in the account's language, or the phone's
before login. The codes:

| Status | `code` |
|---|---|
| 400 | `bad_request`, `email_invalid`, `code_wrong`, `name_missing`, `target_missing`, `target_invalid`, `target_protocol`, `target_too_long`, `target_loop`, `target_shortener`, `target_threat`, `confirm_missing`, `login_wrong`, `login_failed`, `password_short`, `password_long`, `password_common` |
| 401 | `unauthorized`: the token is missing, expired or logged out |
| 403 | `need_subscription`, `blocked_notice`, `delete_blocked` |
| 404 | `not_found`, also for another account's code, and for `/links/check` or a way to log in when it is off |
| 409 | `use_mail`: the error also has `email` and `link`, see [Password, Google and Apple](#password-google-and-apple); `max_reached`, `delete_account_first`, `delete_store_first`, `delete_payment_pending`, `nothing_to_manage` |
| 408 | `too_slow`: the body did not come within 8 seconds. Nothing has happened, and the same request can be sent again |
| 410 | `code_expired`, `handoff_expired` |
| 413, 500 | `error` |
| 429 | `too_many`, `too_many_codes`, `too_many_passwords`, `already_sent`, `still_sending` |
| 502 | `portal_down`: Stripe did not answer, or refused. `login_down`: Google or Apple did not |
| 503 | `busy`: too many passwords are being checked at once. `waited_too_long`: another process has the database, or RevenueCat did not answer `/account/refresh` in time, [nothing has happened](#one-process-writes), nothing may be sold on it, and the same request can be sent again after `Retry-After` seconds. `outcome_unknown`: the connection was cut off while [another container took over](#taking-over-without-a-gap), and **it may have been done**. There is no `Retry-After`. Never send it again by itself: get the account or the codes anew, show what is there, and let the customer decide. A `GET` can always be sent again |

**No sales outside the stores.** The App Store and Google Play do not let an app lead to a purchase elsewhere, so no text
from the API asks for one (`flaggedEndedApi` in `strings.js` is the app's edition of a text on the pages), and
`test/service-api.test.js` checks it.

**Managing a subscription from the site.** `POST /account/manage` opens the same portal as the button on the account page,
for the Stripe customer of the account the token belongs to. Whoever has the link is logged in at Stripe as that
customer, so ask for it when the customer presses the button, open it at once in the browser and never store or log it. An
account can ask 20 times an hour, and one that has never been to Checkout on the site gets `nothing_to_manage`. The portal returns to
`/app/faerdig` or `/app/en/done` on `SITE_URL`, which says to go back to the app. Those pages are on the site, so
deploy `web` right after `dynamisk` the first time (done 2026-12-24). The ordinary portal
lets the customer switch between month and year and shows both prices, which the stores do not allow an app to lead to. So
the app has a configuration of its own, `STRIPE_PORTAL_CONFIGURATION_APP`; `DEPLOYMENT.md` says how to make it.

**Mail addresses on the site** are between `<!--email_off-->` and `<!--/email_off-->`, and so is everything in the body of the service's pages. Otherwise Cloudflare replaces them with a
script, and the seller's address is gone for anyone without JavaScript.

**Pages for the app.** Help, about, privacy, cookies, terms and deleting the account are at `https://qrtool.dk/app/...` without menu, footer,
prices or links to a sale. `app-pages.js` makes them from the ordinary pages when the site is built. The app and the site keep different things
(the app's history is on from the start), so what is true of only one of them is marked `web:only` or `app:only` in the ordinary page. Change the app's
text there when the app changes what it keeps:

| | Danish | English |
|---|---|---|
| Help | `/app/guides/` | `/app/en/guides/` |
| QR codes and safety | `/app/guides/sikre-qr-koder` | `/app/en/guides/qr-code-safety` |
| Do QR codes expire? | `/app/guides/kan-en-qr-kode-udloebe` | `/app/en/guides/do-qr-codes-expire` |
| About and contact | `/app/om-qr-tool` | `/app/en/about` |
| Privacy policy | `/app/privatlivspolitik` | `/app/en/privacy-policy` |
| Terms | `/app/vilkaar` | `/app/en/terms` |
| Deleting the account | `/app/slet-konto` | `/app/en/delete-account` |

The safety page has six articles that stand alone, and the app can show one of them: `<article id>` is `virus`, `fake-code`, `address`, `login`, `help` or
`checks` in both languages. Do not change the ids. `checks` says one thing on the site and another in the app. The phone numbers in `help` have the date they were
looked up; look them up again on the official pages when the page is changed (`test/safety-guide.test.js` holds the two languages together).

**Guessing the code.** A code lasts 15 minutes, works once and allows 5 wrong guesses, and only together with the
`loginId` from the same request, so a stranger's guesses do not use up the owner's code. One IP address gets 30
wrong guesses per hour, and 10 in any 24 hours at one email address. For this a whole IPv6 /48 counts as one. So a stranger who uses up
their share does not close for the owner, who comes from another network.

All networks together get 40 wrong guesses in any 24 hours at one address. Each guess counts for its own 24 hours, so nobody gets more by waiting for a new day.
A guess is right 1 time in 1,000,000:

| A stranger with | Guesses in 24 hours | Chance | Every day for a year |
|---|---|---|---|
| one network | 10 | 1 in 100,000 | 0.4 % |
| four or more | 40 | 1 in 25,000 | 1.4 % |

That takes at least 8 mails a day to the owner. Without the 40 it would be up to 2,400 guesses a day, five for each code we mail, or 1 in 417.
The two numbers belong together: 10 and 40 mean that it takes four networks to close for the owner. 20 and 60 would take three and be 1.5 times as risky, and 20 and 40 only two.

The sum is for one address. Somebody who tries 1,000 addresses every day hits one of them on 3.9 % of the days, with 8,000 mails a day. No limit on one address or one
network sees that, so the monitor counts the mails: `GET /health/logins` answers 503 with the number from 1,000 in the last 24 hours, where the chance is about 0.5 % a day.
Somebody who stays just below that every day has a chance of about 84 % of hitting one of the many addresses within a year. The answer is otherwise `ok`, because anybody can read it. Nothing is
closed by it, or a stranger could close the login for everybody. The number is in memory and starts over with the service. It is
written to the log once a day, just after midnight in Denmark, so it can be seen what is normal before the alarm. Only the number, and for how many hours it was counted when the service started less than a day ago.

Two things are left. Somebody with at least four networks can use up all 40 and keep the owner from logging in to the app with a code for as long as they go on. And
somebody with at least two networks can use up the 5 mails per 15 minutes. Those have a link that logs in on the site, but the app needs a code of its own.
Phones that are already logged in, login on the site and a password still work. Google and Apple only do for a customer who has connected them already, or whose
address is in a mailbox they run; anybody else gets `use_mail`, which needs a mail. The counters are in memory and start over when the service restarts.

The mails share the login limits above. Each also has a link for the browser, so a mail that a stranger asked for
still lets the owner in on the site. A token expires 90 days after the app was last used.

## Password, Google and Apple

Three more ways to log in to the app. Each is off until its settings are there, and then its addresses answer 404. The pages on `BASE_URL` are not
affected: everybody logs in there with a link by mail. A wrong setting switches off that one login and says so in the log. It never stops the service,
because the printed codes matter more.

**A password** is chosen together with a mailed code, whether the account is new, the old password is forgotten or it is only to be changed: `POST /login` with
`password`, and then `/login/verify`. So nobody can choose one for an address they cannot read. A new password logs everybody out, also the one who chose it: the app must keep the token it gets.

- 10 to 128 characters. The most used ones, repeats, runs and the address itself are refused.
- Kept as scrypt with N=2^15, r=8, p=3 and a salt of its own, with the settings in the text so they can be raised later. A check takes about a quarter
  of a second and 32 MB, so two run at a time, 20 wait and the rest get `busy`.
- A wrong password, an account without one and an address without an account get the same answer and take equally long.
- 20 wrong ones per address in any 24 hours, 30 per network an hour. They have a counter of their own, so guessing never closes the login with a code.

**Google.** The app opens `BASE_URL/app/login/google?challenge=<S256>&lang=da` in the phone's login window, where `challenge` is the SHA-256 in base64url of
32 random bytes in base64url (`verifier`). Google returns to `BASE_URL/app/login/google/callback`, and the service opens `dk.mahoje.qrtool:/login?code=…`, or
`?error=cancelled` or `?error=failed`. The app trades `code` and `verifier` for a token within 2 minutes. Only that app can, so another app that
catches the link has nothing. What the service needs when Google returns is in a cookie for 10 minutes, which also ties the answer to the browser that began. The only scope is `openid email`, and no token from Google is kept.

The token's signature, sender, receiver, age and nonce are checked, although it comes straight from Google.

**Apple.** The app uses Apple's own button. It gives Apple the SHA-256 in hex of a random `nonce` of at least 32 characters, and sends `nonce` itself with what Apple answers. The
service checks the token's signature, sender, receiver, age and nonce, then exchanges the code, which works once, and compares the person in the two answers.

**Which account.** The provider's own id for the person decides, also after they change address. For somebody new the address does, and there
"verified" is not enough: it says that the address was theirs once, and it may have another owner today.

| The address | There is an account already | There is none |
|---|---|---|
| In a mailbox the provider runs: `@gmail.com` or the Workspace's own domain (`hd`) for Google; `icloud.com`, `me.com`, `mac.com` and Apple's relays for Apple | That one is opened, and the owner gets a mail | New account |
| Another one, verified | `use_mail` | New account, marked as not shown to be theirs |
| Not verified | `use_mail` | `use_mail` |

- **`use_mail`:** the app asks for a code with `POST /login` and the `email` and `link` from the error (15 minutes). When the code is used, the two are connected. The mail says that the code does that.
- **An account made in advance.** Somebody could make an account with an address they had once and wait for its owner. So when the owner shows that the address is theirs, by a mail or
  through the one who runs the mailbox, whoever made the account is logged out and loses that way in. A customer with such an address who also logs in on the pages is therefore logged
  out of the app once.
- **The reviewers' address** never gets a password or a connection.
- **A way in can be removed** in the app, also while it is switched off here. That logs out every other phone and browser, because a stranger may have used it. `POST /logout/others` does
  the same and removes nothing. Neither ends the codes and links on their way to the inbox: a stranger with a token could go on doing that and keep the owner out.
- **Getting a stranger out** is one step: a mailed code with `logoutOthers: true`. In the same transaction it ends every token and session and removes Google, Apple and the password. What
  the code itself adds, such as a new password, is kept. The mail about a new way in asks for that. In two steps, a stranger who keeps calling could log the owner out in between.
  A new password alone logs everybody out too, but leaves the stranger's Google or Apple connected.
- **A hidden address at Apple** gets no code when the relay is off, so warn a customer who removes Apple. It ends in `@privaterelay.appleid.com` or `@private.icloud.com`, but can
  also end in `@icloud.com`. Only `is_private_email` in Apple's token says it for certain, and the app can read it there.

**Ending Apple's access.** Apple requires it when the account is deleted. So Apple's refresh token is kept with the account. At deletion it moves to `apple_revocations`, which says nothing about whose it was,
in the same transaction. Apple is called right after and every 10 minutes, with growing pauses, for up to 30 days. The deletion never waits for it. Apple may then ask the customer to
approve again if they come back.

**`GET /health/logins`** answers 503 when at least 1,000 login mails were sent in 24 hours (see "Guessing the code"), when Google or Apple has failed three times in a row within the hour, and when a deleted account has waited over a day for Apple. What a visitor can cause, such as a used code, a
forged token or a real one for another app, does not count. A wrong `APPLE_LOGIN_BUNDLE_ID` looks like the last one, so it only gives a line in the log, once an hour: log in once after switching on.

**Known limits.** On Android another app can claim `dk.mahoje.qrtool:` and begin a login itself, and the customer would see our name at Google. A link that only our app can open (App Links) would end that. The
notices Apple can send when somebody withdraws their approval are not received; the account then stays until the customer deletes it.

Read on 25 December 2026:
[Google's flow](https://developers.google.com/identity/openid-connect/openid-connect),
[when Google vouches for an address](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token),
[Google's policies](https://developers.google.com/identity/protocols/oauth2/policies),
[what Google verifies about an app](https://support.google.com/cloud/answer/13463073) and [its home page](https://support.google.com/cloud/answer/13464321),
[verifying a user at Apple](https://developer.apple.com/documentation/signinwithapple/verifying-a-user),
[tokens](https://developer.apple.com/documentation/signinwithapplerestapi/generate-and-validate-tokens),
[revoking them](https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens),
[deleting accounts](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple),
[the mail relay](https://developer.apple.com/documentation/signinwithapple/communicating-using-the-private-email-relay-service),
[App Store 4.8 and 5.1.1(v)](https://developer.apple.com/app-store/review/guidelines/) and
[OWASP on passwords](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).

### The closed login test

Lets one named account try a password and Google in production while both are off for everybody else (`service/login-ways.js`). It has settings of its own,
`LOGIN_TEST_ACCOUNT`, `LOGIN_TEST_EMAIL_SHA256` and `LOGIN_TEST_GOOGLE_…`. An empty one, a forgotten one or an older version of the service therefore closes the test, and never opens the login for everybody.

- **One account**, and three things must be true of it at the same time: it has the number in `LOGIN_TEST_ACCOUNT`, the SHA-256 of its address as the service keeps it (trimmed, small letters) is
  `LOGIN_TEST_EMAIL_SHA256`, and it has [free access](#free-access-for-one-account) now. A subscription is not enough. They are looked up again at every request, so the test closes for everybody in the middle of a login when one of them ends.
  The number alone is not the account: SQLite uses it again when the newest account is deleted. Somebody who gets it has another address, so the test stays closed, also if they are given free access. Only the same
  address on the same number with free access given again would open it, and that is the same mailbox.
- **Closed, and the log says why** in fixed words at the start, never with the address, the hash or the value of a setting: a setting that is missing, empty, more than one or not in the right form (a hash with capital letters
  is refused too), `no such account`, `not the original account` or `no free access`. So does `LOGIN_TEST_USERS`, the setting from before, when it is there at all. The stores' reviewers cannot be the one.
- **The public settings win.** Is any of `PASSWORD_LOGIN`, `GOOGLE_CLIENT_…` or `APPLE_LOGIN_…` set, also to something wrong, the test is closed and they do what they do without it. Only `PASSWORD_LOGIN=0` counts as not set.
- **Google** needs both `LOGIN_TEST_GOOGLE_…`. Without them only the password is in the test. Apple never is.
- **Asked at every step**, also about what began earlier and waits in the database: the start, the return from Google, `/login/handoff`, `/login` with `password` or `link`, `/login/verify` and
  `/login/password`. After the test is closed, a code in the inbox still logs in, but adds no password and no Google.
- **Google's person** must have `email_verified`, and either be on the account already or have its address while no Google is on it. Everybody else gets `?error=failed`, and nothing is stored about them. A code that waits connects nobody when another Google has been connected meanwhile. The code by mail
  (`use_mail`) is only for a verified address in a mailbox that Google does not run. An address that is not verified never gets that far, not the tester's either.
- **A password is chosen by the tester only, logged in:** `POST /login` with `password` needs `Authorization: Bearer` with a token for the account, and its own `email`. Everybody else, also somebody who
  writes the tester's address, gets the 404 of a service with everything off: no mail, no row, no calculation and nothing that counts against the codes by mail. So nothing is done for an address alone that could be seen or measured. The
  token only gives leave to ask. The password is still the account's only when the mailed code is used.
- **A forgotten password** cannot be replaced while logged out: it is not part of the test. Log in with a code by mail and choose a new one in the app.
- **`POST /login/password`** makes the same calculation and asks the database the same for every address. Its 20 wrong ones in 24 hours count for each address, whoever has it. So somebody who gets fewer tries knows that others have tried that address,
  and not whether it has a password.
- **A new password ends the account's other codes** as always, but in the test they answer `code_wrong` and not `code_expired`, or somebody who had asked for one would see that it happened.

A stranger can see that a test is open, but not whose it is. This is what differs from a service with everything off:

| Request | Everything off | Test open, everybody else |
|---|---|---|
| `GET /logins` | all `false` | `password` and, with a client, `google` are `true`, for everybody |
| `POST /login` with `password` | 404, no mail | The same |
| `POST /login` with a `link` | 410 | 410 |
| `POST /login/password` | 404 | 400 `login_wrong`, 429 or 503 `busy` |
| `GET /app/login/google` and its return | 404 | To Google, and back to the app with `error=failed` |
| `POST /login/handoff` | 404 | 410 `handoff_expired` |

An app that asks `/logins` therefore shows the buttons to everybody who has it, so it must only be out in internal testing. Version 0.1.3 does not ask, and the pages have no such buttons.

**What is left** when the test is closed: the account's row in `passwords` and in `identities`, which open nothing while the logins are off, but work again if they are switched on for everybody. A phone that logged in stays logged in for
up to 90 days, like after a mailed code. Half-finished logins (`login_codes`, `login_additions`, `login_handoffs`) last at most
15 minutes and are deleted at the next maintenance. Nothing about anybody else is in the database. Deleted rows leave the file at night and the backups after 30 days. Counters with the address and the network are in memory for up to 24 hours or until the service restarts, as they are for codes by mail.
The tester removes the password and Google in the app under the account, also after the test is closed: `DELETE /account/logins/{way}` does not ask whether the way is on.

## Access for the stores' reviewers

The people at Apple and Google who review the app buy in the store's sandbox, which gives no access here, and cannot
read a code we mail. Two settings, both off when they are missing, let them in while the app is under review:

- `REVENUECAT_SANDBOX_USERS` names the accounts whose sandbox purchases count. Everybody else's still do not.
- The three `REVIEW_LOGIN_` settings let one address log in to the app with a fixed code of six digits, which is what the
  app's field takes. Only its hash is in the environment. The mailed code is never sent, so only the fixed one works.

```bash
node service/review.js qrtool.dk    # prints an address and a code for the review forms, and the settings
```

The address does not need a mailbox, and no mail is ever sent to it, whatever happens to the account. The service does not
start when a setting is missing or wrong, when the code is one people guess first (a run, or at most three different digits), when the id is not in
`REVENUECAT_SANDBOX_USERS`, or when the address or the id belongs to another account.

- **Nothing tells the address apart.** Asking for a login answers the same and takes as long as the last real mail did, and
  the limits for mails and wrong guesses are the same. The one difference: while the mail server is down, others get an
  error. On the site the address is told that a link was sent, but there is none, so the pages stay closed.
- **What the code opens** is one ordinary account with its own codes. Its targets go through the same checks as others',
  and `block` works on them. Whoever has the code can make dynamic codes without paying, so give it to the stores only.
- **The hash does not protect a weak secret.** Six digits can be tried in a second by somebody who has read the environment,
  who then also has the keys to Stripe and the mail server. It keeps the code out of sight, nothing more.
- **Twenty wrong guesses a day** lock the address out like any other. That is why it is random: do not publish it.
- A reviewer may delete the account to test that. It gets the same id at the next login, so purchases still work.
- The webhook in RevenueCat sends sandbox events too, so a renewal or an end in the sandbox is seen at once. They give
  nobody else access: the state is always read from RevenueCat, where only the named accounts' sandbox purchases count.

To let a tester buy in the sandbox with their own account, add the id from `node service/admin.js app-user <email>`.

**Switching it off again.** Delete the account in the app first, so that no phone stays logged in, then remove the four
settings and restart. Make new settings with `review.js` every time it is switched on. The old id may be on its way out at
RevenueCat, and the service does not start with one that is. Without the settings the fixed code works no longer, sandbox purchases stop counting the next time the
subscription is read (within a day, or at `/account/refresh`), and a phone that is still logged in only sees an account
without a subscription. The log says at every start whether either of them is on.

## Checking scanned links

The app asks `POST /links/check` about the link in a code somebody has scanned. Off unless `LINK_CHECK=1` and `WEB_RISK_API_KEY` are
set; the answer is then 404, and the app says "could not be checked". `links.js` has the rules.

**The answer.** `result` is `none` (no known warnings), `warning` or `unknown` (could not be checked). Anything that goes wrong is
`unknown`, never `none`. `warning` is null or `{type, source, expiresAt}`. With `source: "google"` the `type` is `social_engineering`,
`malware` or `unwanted_software`; with `source: "qrtool"` it is `blocked`: a domain we refuse, or a code we have stopped. `redirect` is null, or
`{pointsTo}` for a short link; `pointsTo` is null when we could not see where it leads, and then `result` is not `none`.

**Privacy.** Nothing says who asks. The address never reaches the database, the log or an error, and a test holds that. In memory there
are only warnings until they expire, the counts for the hour and the day, and a count per network for a day. A login in the address and what comes after `#` are
removed before Google is asked.

**Short links.** Only the hosts in `REDIRECTORS` are followed: headers only, no cookies, at most five steps. The first address that is not on the
list is checked and not visited. Each step is looked up in DNS once, every address found must be public, and the connection goes to that address
and not to the name. We ask with `HEAD`, from our server and with our own `User-Agent`, so a link that treats phones differently can show us another
address than the phone gets: never promise more than "points to". A code on `REDIRECT_BASE_URL` is read in the database, so it does not count as a scan.

**Money.** Web Risk's `uris:search` is [free up to 100,000 lookups a month](https://cloud.google.com/web-risk/pricing), then $0.50 per 1,000 (read
24 December 2026). `LINK_CHECK_DAILY` is the most the app may use in a day; the default 2,500 is 77,500 a month, and leaves room for the daily check of
about 700 dynamic codes. With more codes, or a higher limit, there will be a bill. A short link costs two lookups. An hour gets at most 12 % of the day (300), so a
burst cannot use the day up. Over a limit the app gets `unknown`, the log says so once, and the dynamic codes are still checked. The counts start over
when the service restarts, so many restarts in a day can cost money; a budget alert at Google tells.

> **Never call `threatLists.computeDiff` on this Google account**, from here or from another project on the same billing account. It moves
> `uris:search` to $50 per 1,000, for the dynamic codes too.

**Limits.** One network gets 100 checks in ten minutes and 800 a day, because mobile networks let many customers share one address. For IPv6 a network is a /64, and the /48
around it gets 200 and 1,600, because one rented server can have a whole /48. One network, or one /48, can cause at most half of an hour's lookups, so it cannot switch the check off for everybody.
At most 50,000 networks are counted at a time; when it is full, the oldest is forgotten. The limits for the hour and the day are kept apart, so they still hold. 20 checks run at once, and only `application/json` is taken, so a page elsewhere cannot spend its visitors' limits. An answer is about one address and only holds our own
verdict, never Google's answer or a list. That keeps it from being a free lookup service for others.

**Watch it.** `/health/link-check` is 503 when a limit is reached, when Web Risk has failed three times in a row within the last hour, or when there was no room for more networks within the last hour. It says which, and never an
address. It is `ok` when the check is off.

**Google's terms.** The [Service Specific Terms](https://cloud.google.com/terms/service-terms), section "Web Risk", let us show a warning about a particular site when
the answer from Google is used before it expires, or within 30 minutes when it does not say, and with attribution and a conspicuous notice that the protection cannot be guaranteed. So `expiresAt` is
always set for Google's warnings, and the app takes the warning down when it passes. The app must also follow [Google's rules for warnings](https://docs.cloud.google.com/web-risk/docs/user-warnings):
"may be" and never "is", "Advisory provided by Google" with a link, a link to read more, and the notice before the check is switched on. A warning from
us (`source: "qrtool"`) must not name Google.
[Web Risk's overview](https://docs.cloud.google.com/web-risk/docs/overview) also says that "the information returned by the Web Risk must not be redistributed". The terms do not repeat it.
We read it as a ban on sharing the list or the answers as data; the app and this service are together our "Customer Application", and it shows one warning about
one address. That is our own reading (24 December 2026) and not an answer from Google.

**On and off.** `DEPLOYMENT.md` has the steps. Test with [Google's own test addresses](https://testsafebrowsing.appspot.com/), never with a real scam.

## Abuse

- Targets must be public http(s) addresses: no IP addresses, no link shorteners, no other dynamic codes.
- Each target is checked with Google Web Risk and the local blocklist when it is saved, and again daily.
  (Google's Safe Browsing API is for non-commercial use only; Web Risk is the paid counterpart.)
- A target that turns bad gets the warning page, and `ABUSE_EMAIL` is notified when the round
  ends, unless the owner has deleted or corrected the code by then. The warning is
  lifted when the owner saves the code and its target, new or unchanged, was checked and is clean, or when
  the daily check finds the same target clean again. If Web Risk does not answer, the warning stays.
  If its key is missing, a warning from Web Risk stays, also when the owner changes the target. Otherwise the owner
  could change it and change it back. A code moved to a harmless target therefore keeps the warning until the key is
  back and the daily check finds the target clean, or until you run `release`. Without the key, nothing stops the
  owner from making a new code with the bad target, unless its domain is refused with `block-domain`.
  Without the key, `release` on a moved code forgets the warning about the original target, and the owner can then
  change back to it. Only run `release` if you are sure that the mail to `ABUSE_EMAIL` names the only bad host, and that
  host is not one that many people share; otherwise leave the warning until the key is back. The mail only names the
  host that first gave the warning. If the owner then saved another address while Web Risk did not answer or its key
  was missing, and a later daily check found that one bad too, no mail was sent about it, and after `release` the
  owner can change back to it. A reason in `show` other than the one in the mail can be a sign of this, but the reason
  can also be the same. If both conditions hold, refuse the original host with `block-domain` first, and then run
  `release`. The host's address is in the mail, because `show` only prints the current target.
  A warning set with `flag` needs `release`. The owner is only told that a save can lift the warning when it can.
- The warning page only shows Google's answer while it may be shown: until its expiry, or 30 minutes when it has none. Then the next scan asks Google again
  about the current target. Clean lifts the warning at once, as the daily check does. When there is no answer, or no key, the visitor sees "We cannot check the address
  right now" with the address, no mention of Google and a link to continue, and is not sent on. That is also shown first after a restart if Google does not answer.
- If Web Risk gives another reason for a target that already has an automatic warning, the reason is updated
  without a new mail, also when the owner has changed the target since the warning was set. The blocklist never
  replaces a reason from Web Risk.
- `release` is remembered for the current target, so the daily check does not undo it. It ends when Web Risk
  has found the target clean once, or when its domain is refused with `block-domain`.
- `block-domain` also covers a save or a daily check that is in progress at that moment. The blocklist is read again
  in the transaction that writes the result, so the command either comes first and is seen, or comes after and has
  the code checked again within 10 minutes.
- A blocked code cannot be deleted by its owner, and its exact target cannot be used in another code.
  This covers only the identical address, and only while the account exists: the address with `?1` added
  is accepted.
- For fraud on the fraudster's own domain, run `block-domain` as well as `block`. It refuses the domain and
  its subdomains in new and changed codes, also after the account is deleted, and existing codes get the
  warning page at the next check. `block-domain` alone does not stop the code. Where each site has its own
  subdomain, give the full host name (`shop.example.com`), because every site under the domain is refused.
- Use only `block` where many people's pages share one host name and differ in the path
  (`docs.google.com/forms/...`, `sites.google.com/...`, `facebook.com/...`). There, `block-domain` would put
  the warning page on other customers' printed codes and refuse every new code to that host. New attempts
  are handled one by one instead: if Web Risk knows the address when the code is saved, the code is refused.
  If the daily check finds it later, visitors get the warning page. A reported code stops only when a person
  runs `block`.
- Reports from `/anmeld` are mailed to `ABUSE_EMAIL`. A report never stops a code by itself, because
  anyone could then shut down a competitor's code. A person decides:

```bash
docker exec <container> node service/admin.js reports
docker exec <container> node service/admin.js show <slug>             # also the reporter's email, if given
docker exec <container> node service/admin.js block <slug> <reason>   # the owner is mailed the reason
docker exec <container> node service/admin.js release <slug>
docker exec <container> node service/admin.js block-domain example.com   # together with block, never for a host many people share
```

## Environment

| Variable | Purpose |
|---|---|
| `BASE_URL` | Account pages, e.g. `https://konto.qrtool.dk` |
| `REDIRECT_BASE_URL` | Address in printed codes, e.g. `https://go.qrtool.dk` (default: `BASE_URL`). Never change it after launch |
| `DATABASE_PATH` | SQLite file (`/data/qrtool.db` in the image) |
| `RESTORE_DATABASE_COPY` | Only in an emergency: `<name of the copy from before a migration>@<until when it may be tried>`, such as `….copy@2026-12-28T10:30Z`, in UTC and at most 2 hours ahead. Works once, and a value that was refused is not tried again |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Test keys unless `STRIPE_LIVE_MODE=1` |
| `STRIPE_PRICE_MONTH`, `STRIPE_PRICE_YEAR` | Price ids. The amounts on the pages are written in `strings.js` and the two pricing pages. The terms promise that a customer keeps the price they bought at, so a new price is only for new purchases: never move a running subscription to it. Only a customer who switches between month and year gets the price of that day |
| `STRIPE_PORTAL_CONFIGURATION` | Optional `bpc_...` for the customer portal. Set it when the Stripe account's default portal belongs to other products |
| `STRIPE_PORTAL_CONFIGURATION_APP` | Optional `bpc_...` for the portal opened from the app: no switching of plans. Without it the app opens the same portal as the site |
| `REVENUECAT_WEBHOOK_SECRET` | The exact value of the webhook's Authorization header in RevenueCat, at least 32 characters. Set all four of these or none; without them purchases in the app are off |
| `REVENUECAT_API_KEY` | Secret v2 key (`sk_...`) with `customer_information:subscriptions:read` |
| `REVENUECAT_DELETE_KEY` | Optional, but needed before the app sells: a second secret v2 key (`sk_...`) from the same project with only `customer_information:customers:read_write`. It deletes the customers of deleted accounts |
| `REVENUECAT_PROJECT_ID` | The project's id in RevenueCat, used in the API's addresses |
| `REVENUECAT_ENTITLEMENT` | Identifier (lookup key) of the entitlement that gives access |
| `REVENUECAT_SANDBOX` | `1` lets everybody's sandbox purchases give access. Leave it out in production |
| `REVENUECAT_SANDBOX_USERS` | App user ids with commas between them: only their sandbox purchases give access. Not together with `REVENUECAT_SANDBOX` |
| `REVIEW_LOGIN_EMAIL`, `REVIEW_LOGIN_CODE_HASH`, `REVIEW_LOGIN_APP_USER_ID` | The one account that logs in to the app with a fixed code. All three or none; made by `service/review.js` |
| `PASSWORD_LOGIN` | `1` lets the app log in with a password. Anything else is off, and the log says so |
| `LOGIN_TEST_ACCOUNT`, `LOGIN_TEST_EMAIL_SHA256` | The number of the one account in [the closed login test](#the-closed-login-test), and the SHA-256 of its address. Both, and free access. Closed when anything is wrong, and the log says why |
| `LOGIN_TEST_GOOGLE_CLIENT_ID`, `LOGIN_TEST_GOOGLE_CLIENT_SECRET` | Google in that test. Both, or it is the password only |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | A client of the type "Web application". Both, or login with Google is off |
| `APPLE_LOGIN_TEAM_ID`, `APPLE_LOGIN_KEY_ID`, `APPLE_LOGIN_BUNDLE_ID`, `APPLE_LOGIN_PRIVATE_KEY` | The team, the key for Sign in with Apple, the app's bundle id and the contents of the `.p8` file (as it is, with `\n` for the line breaks, or in base64). All four, or login with Apple is off |
| `SMTP_URL` | `smtps://user:password@host:465`, URL-encoded |
| `MAIL_FROM` | e.g. `QR Tool <no-reply@qrtool.dk>` |
| `ABUSE_EMAIL` | Receives reports, warnings and notices of withdrawals |
| `WEB_RISK_API_KEY` | Optional, but needed before launch: without it only the local blocklist is used |
| `LINK_CHECK` | `1` lets the app check scanned links. Without it, or without `WEB_RISK_API_KEY`, the address answers 404 |
| `LINK_CHECK_DAILY` | The most lookups at Google the app may cause in a day (default 2500) |
| `CLIENT_IP_HEADER` | Header with the visitor's address for rate limits (default `x-forwarded-for`, last entry). Behind Cloudflare: `cf-connecting-ip`. Any other header than the default only counts when the last entry of `x-forwarded-for` is one of Cloudflare's addresses (`client-ip.js`); otherwise that entry is used |
| `MAX_CODES` | Codes per account (default 50; also written on the pricing pages) |
| `SITE_URL`, `PORT` | Defaults `https://qrtool.dk` and 3000 |
| `LISTEN_FD`, `STARTER_NOTE` | Only from the starter: the port it has opened, and what `/health/withdrawals` is to say. Never set these, or anything that begins with `STARTER_` or `EDITION_`, in Dokploy |
| `MAIL_DIR` | Development instead of `SMTP_URL`: mails are written there as files |

## Run it locally

```bash
mkdir -p /tmp/qrtool-mail
BASE_URL=http://localhost:3000 DATABASE_PATH=/tmp/qrtool.db MAIL_DIR=/tmp/qrtool-mail \
MAIL_FROM=no-reply@example.com ABUSE_EMAIL=abuse@example.com STRIPE_SECRET_KEY=sk_test_... \
STRIPE_WEBHOOK_SECRET=whsec_... STRIPE_PRICE_MONTH=price_... STRIPE_PRICE_YEAR=price_... \
node service/server.js
```

Log in with any address and open the link from the newest file in the mail folder. Use
`stripe listen --forward-to localhost:3000/stripe/webhook` to receive test events.
