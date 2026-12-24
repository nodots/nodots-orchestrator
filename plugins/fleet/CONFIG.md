# fleet config

`fleet.config.json` is validated when each command loads it (`src/config.js`).
This file covers the config layers, worker permissions, the worker environment
and the unknown-key rule.
`fleet.config.example.json` shows every key.

## Layers

A setting can come from several layers. From lowest to highest:

1. **shipped:** the defaults in `src/config.js` (`DEFAULTS`,
   `DEFAULT_WORKER_ALLOW`, `DEFAULT_WORKER_DENY`, `DEFAULT_WORKER_ENV`);
2. **user:** the operator's own file, read by every fleet (below);
3. **fleet:** the fleet's `fleet.config.json`;
4. **target:** a `targets[i]` entry in the fleet file;
5. **repo files:** the target repo's `.claude/settings.json`, which the worker's
   `claude` reads itself;
6. **package:** the package's `SCOPE.json` (`execution.env`).

### The user file

Fleet reads `FLEET_USER_CONFIG` if it is set, else
`~/.config/fleet/defaults.json`. A file that is not there is not an error. A
file that cannot be read, or is not JSON, fails every command and names the
file.

It holds the settings an operator keeps the same in every fleet:

```json
{
  "workerTerminal": "tmux",
  "notify": { "desktop": true },
  "models": { "strongest": "opus" },
  "permissions": { "allow": ["Bash(make check:*)"], "deny": ["Bash(npm publish:*)"] },
  "env": { "NODE_OPTIONS": "--max-old-space-size=8192" }
}
```

The keys it may hold are `notify`, `workerTerminal`, `models`, `permissions`
(`allow` and `deny` only), `env`, `decisionPolicy`, `decisionPolicyAllow` and
`decisionPolicyMaxPerPackage`. Any other key, such as `repo` or `targets`,
fails and names the file and the key. Each value is checked as the same key in
the fleet file is, and a bad one fails naming the file, among them the three
decision-policy keys (see [Decision policy](#decision-policy-and-decision-classes)).

The fixture tests (`tests/lib.sh`) and the UI end-to-end tests
(`ui/playwright.config.js`) set `FLEET_USER_CONFIG` to a file that cannot
exist, so no test reads the operator's own file.

### How each key merges

| Key | Rule |
| --- | --- |
| `workerTerminal`, the decision-policy keys, and every other scalar | The highest layer that sets it wins: fleet over user over shipped. |
| `notify` | Replaced whole: a fleet `notify` replaces the user `notify`. |
| `models` | Key by key: `models.strongest` from the user file and `models.cheapest` from the fleet file both apply. |
| `permissions.allow`, `permissions.deny` | Union, shipped then user then target, each rule once. A deny from any layer wins at launch; it removes nothing from the allow list. `targets[i].permissions.defaults: false` drops the shipped allow list only. |
| `env` | Key by key: shipped, then user, then target, then the package's `execution.env`. |

A UI save (`checkConfigChange`) validates the fleet file alone, without the
user layer, so a save never writes a user value into the fleet file.

### Where a value came from: `cfg.sources` and `fleet doctor`

The validated config carries `sources`, a map from each setting path to its
layer: `shipped`, `user:<file>`, `fleet:<file>` or `target`. Paths include
`wipCap`, `workerTerminal`, `models.strongest`, `notify`,
`targets[0].env.NODE_OPTIONS`, and the rule lists
`targets[0].permissions.allow` and `targets[0].permissions.deny`, each of which
maps to `[{ rule, layer }]`.

`fleet doctor` prints the section `effective config` first, one line per
setting (one per rule for a rule list):

```
effective config:
  wipCap 3 (fleet:/home/me/fleets/api/fleet.config.json)
  workerTerminal tmux (user:/home/me/.config/fleet/defaults.json)
  targets[0].permissions.allow Bash(make check:*) (user:/home/me/.config/fleet/defaults.json)
```

A shipped `targets[i].env` value applies only when fleet's own environment does
not set the name (see [Worker environment](#worker-environment-targetsenv)).

`fleet doctor --json` prints one object instead of lines:
`{ "checks": [{ "level", "label", "detail" }], "effectiveConfig": [{ "path", "value", "layer" }] }`.

The broad-rule warning covers the config layers too. A rule such as
`Bash(docker *)` in the user file, or in a target's `permissions.allow`, draws a
`WARN` naming the rule and its layer, as one in the target repo's
`.claude/settings.json` does.

## Decision policy and decision classes

Every item of `fleet unblock list` (a parked ask, the latch, a decision alarm,
a held package) has a decision class and a policy verdict. The policy says
which items fleet may decide on a person's behalf by applying the recommended
option. This release only reports the verdict; nothing applies it yet.

| Key | Default | Meaning |
| --- | --- | --- |
| `decisionPolicy` | `"manual"` | `"manual"`: every item stays for a person. `"recommended"`: an eligible item's recommended option may be applied. Any other value fails. |
| `decisionPolicyAllow` | `["resume", "redispatch", "ci-rerun", "lane-test", "baseline"]` | The classes the policy applies. A class outside the known set fails, naming its index. |
| `decisionPolicyMaxPerPackage` | `3` | A positive integer: the policy decisions on one package before its items stay for a person. |

All three may be set in the user file or the fleet file; the fleet file wins.

### Classes

The known set: `resume`, `redispatch`, `ci-rerun`, `lane-test`, `baseline`,
`allow-rule`, `scope`, `forbidden-path`, `target-repo`, `budget`, `epic`. The
worker contract says what each one means.

| Item | Class |
| --- | --- |
| a parked ask (and the unpark item of a BLOCKER.md whose asks are all decided) | the `**Class:**` header field of its `BLOCKER.md`; backticks and a trailing period are dropped. No field, or a value outside the set: not eligible |
| the latch | `resume` |
| `escalation-cap` alarm | `budget` |
| `no-progress`, `label-foreign-actor`, `blocker-overdue` alarms | `epic` |
| a held package | `scope` |

### The verdict

`policyVerdict(cfg, item, counts)` in `src/unblock.js` returns `apply` when all
of these hold, and otherwise `stay (<why>)` naming the first that does not:

1. `decisionPolicy` is `recommended` (`stay (policy manual)`);
2. the item has a class (`stay (no class)`) in the known set
   (`stay (unknown class <c>)`) and in `decisionPolicyAllow`
   (`stay (class <c> not allowed)`);
3. its options were parsed (`stay (options not parsed)`) and one is
   recommended (`stay (no recommended option)`), and that option is not a hold
   (`stay (recommended option is a hold)`);
4. the package has fewer than `decisionPolicyMaxPerPackage` policy decisions
   (`stay (cap <n> reached for <package>)`);
5. every step of the recommended option's plan is one of the step whitelist:
   `record`, `unpark`, `rework`, `label`, `resume` (`stay (step <kind>)`).
   A `manual` or `config` step, or any step kind added later, stays.

`fleet unblock list` prints `class <c> · policy: <verdict>` under each item;
`--json` carries `class` and `policy` on each item. `fleet doctor` prints one
line: `decision policy: <policy>; classes <allow list>; at most <n> per package`.

## Worker permissions: `targets[].permissions`

A worker runs `claude -p` under `--permission-prompts none`, so a command that
no rule allows is refused, and the worker stops. Fleet gives each worker a set
of rules, so a target repo does not have to change its own settings.

```json
"targets": [
  {
    "repo": "acme/api", "localPath": "../api",
    "permissions": {
      "allow": ["Bash(make check:*)"],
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

Each rule is a Claude Code permission rule, such as `Bash(make check:*)`. Any
other key in `permissions` fails validation and names that key.

The validated target carries the merged lists:

- allow: the shipped allow list (unless `defaults` is `false`), then the user file's `allow`, then the target's `allow`.
- deny: the shipped deny list, then the user file's `deny`, then the target's `deny`.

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
  `forge`. The three decision-policy keys (`decisionPolicy`,
  `decisionPolicyAllow`, `decisionPolicyMaxPerPackage`) are known as well; they
  are listed in `DECISION_POLICY_KEYS`, not in the pinned `KNOWN_KEYS.top`.
  Fleet also accepts the keys that validation derives (`forges`, `skillRoot`,
  `scriptsDir`, `contractPath`, `workerIds`, `ownedIds`). Validation overwrites
  them.
- **`targets[i]`:** `repo`, `localPath`, `defaultBranch`, `ci`, `verify`,
  `standards`, `integrationBranch`, `autoMerge`, `forge`, `permissions`, `env`.
- **`workers.<id>`:** `mode`.

`targets[i].workerAllow` was never read. It now fails with a message that names
`targets[i].permissions.allow`, the key that replaces it.
