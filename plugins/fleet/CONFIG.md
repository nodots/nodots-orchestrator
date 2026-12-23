# fleet config

`fleet.config.json` is validated when each command loads it (`src/config.js`).
This file covers worker permissions, the worker environment and the
unknown-key rule.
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

## Worker environment: `targets[].env`

A worker inherits the environment of the process that launched it. A target
that needs more (a larger Node heap for its lint, or ports other than the
defaults that another stack holds) names the variables here:

```json
"targets": [
  {
    "repo": "acme/api", "localPath": "../api",
    "env": { "NODE_OPTIONS": "--max-old-space-size=8192", "API_PORT": "4100" }
  }
]
```

`env` is an object of name to string value. A package sets its own in its
`SCOPE.json` as `execution.env`, which has the same shape and overrides the
target's value for the same name.

The worker's environment is built in this order:

1. a copy of the environment fleet runs in;
2. the target's `env`, then the package's `execution.env`;
3. the shipped default (below), only for a name that neither step 1 nor step 2 sets;
4. the `FLEET_WORKER_ID`, `FLEET_ISSUE` and `FLEET_PACKAGE` ids.

`CLAUDECODE` and the variable that `notify.ntfy.tokenEnv` names are removed,
whatever config sets. A value of `""` removes the variable, inherited or
shipped.

This holds for a cycle launch under both values of `workerTerminal` and for
`fleet claim`, headless and interactive.

When the target's `env` or the package's `execution.env` sets at least one
variable, the prompt names each one with its value, so the worker runs
commands without prefixing them:

```
Set in your environment: NODE_OPTIONS=--max-old-space-size=8192, API_PORT=4100; run commands without prefixing them.
```

The shipped default alone adds no line.

### Shipped default (`DEFAULT_WORKER_ENV`)

```
NODE_OPTIONS=--max-old-space-size=6144
```

It applies only when neither the inherited environment nor config sets
`NODE_OPTIONS`. An inherited `NODE_OPTIONS` is kept. A target `"NODE_OPTIONS": ""`
removes it.

### Refusals

Validation fails and names the key, such as `targets[0].env.GH_TOKEN`, for:

- a name that does not match `[A-Z_][A-Z0-9_]*`;
- a `FLEET_*` name or `CLAUDECODE`, which are fleet's own;
- a name that matches `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD`, `API_KEY`,
  `APIKEY`, `CREDENTIAL`, `PRIVATE_KEY` or `PRIVATEKEY`, in any case. A secret
  does not go in the config. A worker inherits one from fleet's environment;
- a value that is not a string, or that holds a newline or a NUL.

The same names in a package's `execution.env` make the package unlaunchable,
with the key named as `execution.env.<NAME>`.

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
  `standards`, `integrationBranch`, `autoMerge`, `forge`, `permissions`, `env`.
- **`workers.<id>`:** `mode`.

`targets[i].workerAllow` was never read. It now fails with a message that names
`targets[i].permissions.allow`, the key that replaces it.
