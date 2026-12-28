# The way back

`service/`, `lib/`, `fonts/` and `icon.svg` here are the edition the container runs when the one in `../service/` cannot, see "One image, two editions" in `docs/dynamic-codes.md`. It is
commit `e19d7863fa64a5b4e5e6201389b0e58373477935` (`rollback/dynamisk-44c11656-guard`): what ran in production at `44c11656`, with the lock and the mark.

- `origin.json`: the git hash of every file in that commit.
- `changes.patch`: everything that differs from it. Nothing else may, and `test/reserve.test.js` checks both by undoing the patch.

Nothing is changed here by the way. A bug in production is mended in `../service/`. To change this edition on purpose, change the file, make the patch again with
`node scripts/reserve-patch.js`, and let the review read the patch.

What differs, and why:

1. **It runs behind the starter**: it takes the port it is given, says when it has told Docker ok, and gives the note to `/health/withdrawals`.
2. **It runs on version 9 of the database too.** That version adds a table and a trigger this code does not touch. The files around a migration are cleaned up as in the new
   edition (`database-files.js` is the same file), because the copy from before it holds what customers have deleted. `release` forgets the warning as the new edition does.
3. **It can hand over to another container** (`leaving.js`, the same file as in the new edition, and `server.js`). Then it does not wait for a connection that nobody has used.
4. **`allow-older` is gone.** Without the mark two old containers could write at the same time.
