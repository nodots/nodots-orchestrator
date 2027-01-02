# BLOCKER: D0.1 — the spec'd stub comment URL breaks an assertion in tests/unblock.test.sh, outside the lane

**Bucket:** on a decision
**Kind:** human-decision
**Class:** forbidden-path
**Reference:** #365; `plugins/fleet/tests/unblock.test.sh:112`, `plugins/fleet/ui/e2e/unblock.spec.js:80`
**Owner:** the coordinator (program D, epic #364)
**Un-blocks when:** both files are added to this package's `allowedPaths` (issue #365 and `SCOPE.json`; `plugins/fleet/ui/**` also has to stop forbidding the spec), or the coordinator picks another option below on #365

## What was needed, and why

#365 asks for two things that together change what the gh stub prints for a new comment:

- `tracker.comment()` returns the new comment's `id`, parsed from the `#issuecomment-<id>` URL gh prints.
- `tests/stubs/gh.js` gives comment ids from a counter, not `Date.now()`.

For `comment()` to return an id under the stub, the stub has to print gh's URL shape,
`https://example.invalid/<n>#issuecomment-<id>`. Until now it printed `https://example.invalid/<n>#c`.
`plugins/fleet/tests/unblock.test.sh:112` asserts that old URL exactly:

```
FAIL  apply: the report carries the comment and REWORK URLs
      expected [https://example.invalid/1#c|https://example.invalid/40#c], got [https://example.invalid/1#issuecomment-1|https://example.invalid/40#issuecomment-2]
--- 155 checks, 1 failed
```

The Playwright spec `plugins/fleet/ui/e2e/unblock.spec.js:80` asserts the same old URL as a link. That file is under
the forbidden path `plugins/fleet/ui/**`:

```
Locator: getByRole('tabpanel', { name: 'N3.4-a' }).getByRole('link', { name: 'https://example.invalid/40#c' })
Expected: visible — element(s) not found
1 failed, 143 passed
```

These are the only two reds in `bash scripts/test.sh --changed` (every other suite, including all 144 e2e
specs but this one, passes). They break the criterion "every existing suite passes unchanged". The fix is
one expected value in each file:
- `unblock.test.sh:112`: `https://example.invalid/1#issuecomment-1|https://example.invalid/40#issuecomment-2`
- `unblock.spec.js:80`: the link name `https://example.invalid/40#issuecomment-<n>`, where `<n>` is the
  counter id in that fixture. It is deterministic, but it has to be read from that spec's run.

Both files are outside `allowedPaths`, and the second is under `forbiddenPaths`.

Everything else in #365 is built and committed on this branch: `src/worker-status.js`, the
`tracker.js` methods, the stub routes, and `tests/worker-status.test.sh` (47 checks, 0 failed; the
first 44 were written before the code, and 41 of those failed then). See HANDOFF.md.

## Alternatives searched

- Keep the stub printing `#c`. — Then `comment()` cannot return an id under the stub. The posters in D0.3 and D0.4 keep that id (D-D2), so they could not test it either. This drops a #365 requirement.
- A stub switch, for example `GH_STUB_COMMENT_URL=issuecomment`, with `#c` as the default. — unblock.test.sh would pass unchanged, but the default stub would no longer print what gh prints, and every later package would have to set the switch. That is a test-only mode #365 does not describe: a design decision for the coordinator, not for the worker.
- `comment()` reads the id by listing comments after it creates one. — An extra call on every post, and it races with other writers. #365 says to parse the URL.
- Edit the two files anyway. — Outside `allowedPaths`, and the spec is under `forbiddenPaths`. The worker contract §1 forbids widening the lane.

## The ask

D0.1-a: How should the stub's comment URL change land? Options: (1) add `plugins/fleet/tests/unblock.test.sh` and `plugins/fleet/ui/e2e/unblock.spec.js` to D0.1's `allowedPaths`, for one expected-value change in each; (2) a stub switch with `#c` as the default; (3) keep `#c` and drop the `comment()` id from D0.1. : recommend (1). It is one line, and it keeps the stub true to gh. : decide-by the next coordinator cycle : cost-of-waiting D0.1's PR, and through it D0.2 to D0.5, which call these methods.

D0.1-b (does not block D0.1's code; it does block any real use of it): `config.js:128` accepts only `mode` under `workers.<id>`, and `rejectUnknown` (`config.js:133-135`) refuses any other key. `hostLabel` is not in `KNOWN_KEYS.top` (`config.js:119-125`) either. So a real config that sets `workers.<id>.login` (D-D4) or `hostLabel` (D-D3) fails to load. The epic's D-D4 says `config.js` "passes other keys through"; at this base it does not. `config.js` is frozen for every package. `worker-status.workerLogins(cfg)` and `hostLabel(cfg, env)` read the cfg object as #365 specifies, and `FLEET_HOST_LABEL` works today. Options: (1) a package allowed to add `login` to `KNOWN_KEYS.worker` and `hostLabel` to `KNOWN_KEYS.top`; (2) read logins from somewhere else. : recommend (1), before D0.3/D1.1 rely on it. : decide-by before D1.1 is made agent-ready : cost-of-waiting D-D4 trust holds for coordinators only, and no worker login can be configured.

D0.1-c (a spec note to record on #365, no decision needed unless you disagree): #365 says the stub's stored `login` defaults to `fleet-bot`. The stub already reads `FLEET_STUB_LOGIN` with the default `coordinator` (`stubs/gh.js:49`), and `api user` answers with it. Stored comments use the same value, so `upsert`'s "my own record" lookup (`tracker.login()` compared with the row's `login`) agrees under the stub. A second default would make them disagree, and other suites depend on `coordinator`. : keep `coordinator`; edit #365 to match : decide-by with D0.1-a : cost-of-waiting none.
