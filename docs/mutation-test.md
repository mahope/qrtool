# Mutation test of the service

Line coverage of `service/` is close to 99 %, but it only says that a line ran, not that a test
would notice if it were wrong. `scripts/mutate-service.js` measures that: it puts one small fault at
a time into a copy of the code, runs the service tests and counts how many faults make a test fail.

```bash
node scripts/mutate-service.js             # this checkout
node scripts/mutate-service.js <checkout>  # another one, e.g. a worktree of an older commit
```

The other checkout needs `node_modules` (a symlink will do). The script takes two to four minutes, uses
four processes and never changes the checkout. It is a measurement, not a gate: it is not part of
`npm test` or CI.

## Method

- **Files:** `billing.js`, `stripe.js` and `revenuecat.js` (payment), `logins.js` (login) and
  `accounts.js` (codes and account).
- **Faults:** one per match of an operator. Comments and `require` lines are skipped.
  - `&&` and `||` swapped, also `AND` and `OR` in SQL
  - `===` and `!==` swapped
  - `>` and `>=` swapped, `<` and `<=` swapped
  - an `if` condition negated
  - `= 0` and `= 1` swapped in SQL, `DESC` turned into `ASC`
  - `? 1 : 0` turned round, `: true` turned into `: false`
  - a call to `sendEnded`, `syncStore`, `syncSubscription`, `setSyncDue.run`, `remove` or `write`
    left out
- **Tests:** `test/service-{billing,account,api,codes,revenuecat,abuse}.test.js`. They must pass
  without a fault first, or the script stops.
- **Result:** a fault is caught when a test fails (`killed`) or the tests hang for 30 seconds
  (`timeout`). The rest `survived` and are listed with file and line.

A survivor is not always a gap. Most of the ones below are limits hit on the exact millisecond,
second or character.

To compare before and after, use the same operators, files and tests. If the list in the script
changes, measure the old commit again too.

## Results

| Commit | Payment | Login | Codes and account | Total |
|---|---|---|---|---|
| `1e46ad1` (before the new tests in #332) | 126 of 148 | 27 of 31 | 37 of 48 | 190 of 227 (83.7 %) |
| `c7e1785` (#332) | 141 of 148 | 28 of 31 | 47 of 48 | 216 of 227 (95.2 %) |
| `d9923f8` (`master`, 2026-12-23) | 141 of 148 | 28 of 31 | 48 of 49 | 217 of 228 (95.2 %) |
