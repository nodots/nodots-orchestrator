# BLOCKER: U0.1 — worker session cannot run npm, so no lockfile and no verified UI run

**Bucket:** on a missing capability
**Kind:** human-decision
**Reference:** issue #271; worker d session on 2026-11-28, which denied `npm` automatically (no approval surface)
**Owner:** coordinator
**Un-blocks when:** a session that may run `npm` (with registry access) runs `npm --prefix plugins/fleet/ui install`, commits `plugins/fleet/ui/package-lock.json`, and `bash scripts/test.sh` ends `ALL PASS`

## What was needed, and why

The package needs `plugins/fleet/ui/package-lock.json` (scope of work, bullet 1) and acceptance criteria 1, 2, 3 and 5 need real `npm ci`, `vitest`, `vite build` and Playwright runs. This session's permission mode denies any `npm` command, and it has no prompt a person could approve. The denial covers the whole session.

`bash scripts/test.sh` is the `test` check in `.claude/standards.json`. With this change it calls `npm` in its `ui` section. Running it to get npm through a wrapper would get around the denial, so I did not run it. Without the lockfile, `npm ci` fails in any case.

Everything else in the package is written and committed. See `HANDOFF.md`.

## Alternatives searched

- Write `package-lock.json` by hand. It fails because the lockfile needs resolved versions and `integrity` hashes from the registry. A made-up lockfile is a plausible wrong answer.
- Run npm through `bash scripts/test.sh` or another wrapper script. It fails because that routes around a permission the session denied, which the contract (§1) treats as worse than the block.
- Use `npm install` instead of `npm ci` in `scripts/test.sh` so no lockfile is needed. It fails because it goes against the package issue (it names `npm ci`), leaves CI without a pinned install, and still needs npm to verify.
- Open the `[READY]` PR without a stamp. It fails because §6 requires a current `VERIFIED:` stamp for the head sha, and I have none for `bash scripts/test.sh`.

## The ask

U0.1-npm: How does the lockfile get produced and the UI verified? (a) re-dispatch U0.1 to a worker whose session allows `npm` and network; (b) a person runs `npm --prefix plugins/fleet/ui install` on this branch, commits the lockfile, and a worker stamps : (a), since the next worker only installs, fixes whatever the first real run turns up, stamps and opens the PR : decide-by the next coordinator cycle : cost-of-waiting U0.3 and every later UI package, which need `plugins/fleet/ui` and its test wiring
