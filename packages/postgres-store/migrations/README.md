# Migrations

Generated with `pnpm db:generate --name <name>` and committed with the schema change. Migrations run in the order of `meta/_journal.json`.

For DDL that takes table locks, set `SET lock_timeout` to a bounded duration before the DDL so a busy table fails the migration rather than blocking other work indefinitely.

## Names

Migrations generated before the switch to timestamps carry a four-digit number and keep it. A new migration's name starts with its UTC creation time to the second, such as `20261210143005_add_widget_order.sql`, with its snapshot `meta/20261210143005_snapshot.json`. Two branches do not take the same name unless they generate in the same second, and nothing is reserved.

## Two lines of work that both add migrations

`pnpm db:generate` compares the schema with the snapshot under `meta/` whose file name sorts last, and appends the new migration to `meta/_journal.json`. A database applies the journal in order and skips every entry older than the last one it applied. So a migration is generated on top of main's last one, and `pnpm check:migrations` refuses one that is not: main's journal must be the start of yours, and your first snapshot must name main's last snapshot as its predecessor.

1. Each line generates its migration on its own branch as usual.
2. The line that lands first changes nothing.
3. The line that lands second rebases onto the new main and generates again, in this order. First delete your own SQL file and your own snapshot under `meta/`. Then take main's version of `meta/_journal.json` and of every file under `meta/`. Keep your schema change and run `pnpm db:generate --name <name>` once more. The new file has a new timestamp, and its snapshot holds both lines' tables. A numbered migration still in flight gets a timestamp name the same way.
4. Read the generated SQL. It must hold only your own change. A statement for the other line's tables means the rebase lost part of the schema.
5. Put any hand edit of the first SQL file, such as a data movement, into the regenerated one.

A migration is never renamed and a journal entry is never edited by hand. A migration that has run on a database outside your machine is never regenerated: add a new one.
