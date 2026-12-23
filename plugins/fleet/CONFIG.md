# fleet config

`fleet.config.json` is validated when each command loads it (`src/config.js`).
This file covers worker permissions and the unknown-key rule.
`fleet.config.example.json` shows every key.

## Worker permissions: `targets[].permissions`

A worker runs `claude -p` under `--permission-prompts none`, so a command that
no rule allows is refused, and the worker stops. Fleet gives each worker a set
of rules, so a target repo does not have to change its own settings.

```json
"targets": [
  {
    "repo": "acme/api", "localPath": "../api",
    "permissions": {
      "allow": ["Bash(npm test:*)"],
      "deny": ["Bash(npm publish:*)"],
      "defaults": true
    }
  }
]
```

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `allow` | array of non-empty strings | `[]` | Rules added to the shipped allow list. |
| `deny` | array of non-empty strings | `[]` | Rules added to the shipped deny list. |
| `defaults` | boolean | `true` | `false` drops the shipped allow list. The shipped deny list stays. |

Each rule is a Claude Code permission rule, such as `Bash(npm test:*)`. Any
other key in `permissions` fails validation and names that key.

The validated target carries the merged lists:

- allow: the shipped allow list (unless `defaults` is `false`), then the target's `allow`.
- deny: the shipped deny list, then the target's `deny`.

The order is kept, and a rule listed twice is kept once.

### How fleet passes the rules

Fleet passes the lists to the worker's `claude` as `--allowedTools <rule>...`
and `--disallowedTools <rule>...`, with each rule its own argument. This holds
for a cycle launch under both values of `workerTerminal` (`detached` and `tmux`)
and for a headless `fleet claim`. An interactive `fleet claim --interactive`
passes no flags.

### How the rules combine with the repo's settings

The flags add to the target repo's own `.claude/settings.json` and
`.claude/settings.local.json`. They replace nothing. Fleet does not change
`--setting-sources`, so the repo's hooks still load.

- **Allow:** the union of fleet's rules and the repo's rules. A command that
  either source allows runs.
- **Deny:** a deny from any source wins. A command that fleet or the repo
  denies is refused, even when another rule allows it.

### Shipped allow list (`DEFAULT_WORKER_ALLOW`)

```
Bash(git status:*)      Bash(gh pr view:*)
Bash(git diff:*)        Bash(gh pr list:*)
Bash(git log:*)         Bash(gh pr checks:*)
Bash(git show:*)        Bash(gh pr create:*)
Bash(git add:*)         Bash(gh pr edit:*)
Bash(git commit:*)      Bash(gh pr comment:*)
Bash(git fetch:*)       Bash(gh run view:*)
Bash(git rm:*)          Bash(gh run list:*)
Bash(git mv:*)          Bash(gh run download:*)
Bash(git rev-parse:*)   Bash(gh issue view:*)
Bash(git merge:*)
Bash(git push:*)
```

### Shipped deny list (`DEFAULT_WORKER_DENY`)

```
Bash(git push --force*)
Bash(git push -f*)
Bash(git push * --force*)
Bash(git push * -f*)
Bash(git push * +*)
Bash(gh pr merge:*)
```

`git push` is allowed, but a forced push is denied. This covers `--force`,
`--force-with-lease`, `-f`, and a `+` refspec. A worker never merges its own PR.

## Unknown keys are refused

Validation fails on a key that fleet does not read, so a misspelled key is
never ignored without notice:

```
fleet config: wipcap is not a fleet config key
fleet config: targets[0].defaultbranch is not a fleet config key
fleet config: workers.a.model is not a fleet config key
```

The rule covers top-level keys, `targets[i]` keys and `workers.<id>` keys. The
known sets are `KNOWN_KEYS` in `src/config.js`, and
`tests/worker-permissions.test.sh` pins them:

- **Top level:** `repo`, `epic`, `programLabel`, `protectedBranches`, `targets`,
  `workers`, `coordinators`, `reviewers`, `notify`, `wipCap`, `permissionMode`,
  `permissionPrompts`, `maxBudgetUsd`, `sessionTimeoutMinutes`,
  `killGraceSeconds`, `maxEscalations`, `noMovementLimit`, `maxCycleMinutes`,
  `externalStartTimeoutMinutes`, `ciMaxAgeDays`, `approvalEnforcement`,
  `isolateWorkers`, `readyForReview`, `workerTerminal`, `models`,
  `daemonIntervalMinutes`, `worktreesDir`, `stateDir`, `pluginRoot`, `bins`,
  `forge`.
  Fleet also accepts the keys that validation derives (`forges`, `skillRoot`,
  `scriptsDir`, `contractPath`, `workerIds`, `ownedIds`). Validation overwrites
  them.
- **`targets[i]`:** `repo`, `localPath`, `defaultBranch`, `ci`, `verify`,
  `standards`, `integrationBranch`, `autoMerge`, `forge`, `permissions`.
- **`workers.<id>`:** `mode`.

`targets[i].workerAllow` was never read. It now fails with a message that names
`targets[i].permissions.allow`, the key that replaces it.
