# Contributing

Pull requests are welcome, from the teams that build on Catalyst first of all. You need no access from us: fork the repository, make the change on a branch and open a pull request against `main`.

For a larger change, open an issue first and describe the problem you ran into. That saves you from building something we would have to turn down.

## Set up

You need Node 24, pnpm 10.29.3 and, for the full check, Docker.

```sh
pnpm install --frozen-lockfile
pnpm check:local   # the whole check with a throwaway Postgres
```

To see a page of your own, start the [frame starter](clients/frame-starter/README.md). To see all of Catalyst, [run the reference client](packages/docs/src/content/docs/getting-started/local-demo.md). Both work from this repository alone.

## What a pull request needs

- One change, with the problem it solves in the description.
- A test when something important would break without the change.
- A change file under `changes/unreleased/` when a user or operator notices it. The [README](README.md#make-a-change) shows the format.
- A migration generated with the repository's script when the database schema changes.
- Interface built from `@work-shape/catalyst-ui`. If a component or variant is missing, add it there.
- No customer names, real data or secrets. This repository is public, and so are its pull requests.

Add chat-ui registry and barrel entries in sorted position; preserve lists whose order controls display or duplicate-key precedence.

## What happens next

A maintainer starts the checks for contributors from outside, reviews the change and merges it. We may ask for changes or decline one that does not fit, and we say why. Merged changes ship with the next release.

## Contribution terms

The [licence](LICENSE) does not allow changes to this software. For contributions, Workshape grants this additional permission:

- **What you may do.** You and your company may copy and change this repository to prepare, test and propose a change to it through a pull request. A public fork on GitHub for that purpose is fine. Running a changed version in production, or distributing it in another way, needs a separate agreement with Workshape.
- **What you give us.** You keep the copyright in your contribution. By opening a pull request you grant Workshape a perpetual, worldwide, non-exclusive, irrevocable and royalty-free licence to use, change, distribute and sublicense your contribution, under any terms and also commercially, including any patent rights you hold in it.
- **What you confirm.** You wrote the contribution or have the right to submit it, and your employer agrees if it has rights in it.
