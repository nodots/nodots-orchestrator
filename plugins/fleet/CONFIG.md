# fleet config

`fleet.config.json` is validated when each command loads it (`src/config.js`).
This file covers the config layers, worker permissions and refused commands, the
worker environment, the fleet color and the unknown-key rule.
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
  "permissions": { "allow": ["Bash(gh pr view:*)"], "deny": ["Bash(npm publish:*)"] },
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
  targets[0].permissions.allow Bash(gh pr view:*) (user:/home/me/.config/fleet/defaults.json)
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
option. Under `"recommended"`, the cycle's decide stage applies it (below).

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

### The decide stage

Under `decisionPolicy: "recommended"`, every full `fleet cycle` (not
`fleet launch <issue>`) runs a decide stage after it takes the lock and loads
the state, and before it checks the latch. A closed fleet decides nothing.
With `"manual"` the stage does not run, and the cycle's output is what it was.

1. It lists the blocked items as `fleet unblock list` does, from the cycle's
   in-memory state.
2. For each item whose verdict is `apply`, re-judged with the counts so far, it
   applies the recommended option through the same plan `fleet unblock apply`
   runs (`applyPlan` in `src/unblock.js`). The asks, alarms and held packages
   come first, in list order, and the latch last.
3. The latch is resumed only when no item of a parked session (an ask, or an
   unpark) is left undecided after the others. Otherwise it stays latched, and
   the report's **Decision policy** section names each undecided item and why:
   `latched stays: <id> is undecided (<verdict>)`. A resumed latch is recorded
   with the reason `policy recommended`, and the cycle goes on in the same run.

The record step writes one comment on the epic:

```
<id> decided (policy recommended, <date>): <option label>.
```

`fleet unblock` reads it as a decision, like a coordinator's record, so the
item is not listed again.

**The cap.** Each attempt, applied or failed, adds one to
`state.policyDecisions[<package id>]` in `state.json` (the latch counts under
`latched`). A package at `decisionPolicyMaxPerPackage` stays for a person:
`stay (cap <n> reached for <package>)`, and the report notes it. A package's
count is dropped once its PR has merged (its issue carries `cell:merged`).

**A failed step** stops that item's plan, raises `decision-policy-failed`
naming the item, the step, what ran and what did not, and the stage goes on to
the next item.

**What reaches whom.** `decided: [{ id, issue, package, option, label, class }]`
is in the cycle's JSON and its cycle file; the epic report has a
**Decided by policy** section; the epic progress line ends
`; decided <id>=<option>, ...`; and each decision is one notice (`decided <id>`)
on the configured channels.

**Dry run.** `fleet cycle` without `--apply` lists the would-be decisions
(**Would decide by policy**) and applies none: no comment, no commit, and
`state.json` unchanged.

## Worker permissions: `targets[].permissions`

A worker runs `claude -p` under `--permission-prompts none`, so a command that
no rule allows is refused, and the worker stops. Fleet gives each worker a set
of rules, so a target repo does not have to change its own settings.

```json
"targets": [
  {
    "repo": "acme/api", "localPath": "../api",
    "permissions": {
      "allow": ["Bash(gh pr view:*)"],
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

Each rule is a Claude Code permission rule, such as `Bash(gh pr view:*)`. Any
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

### Refused commands

When the rules refuse a worker's command, the reap records it on the session
(`session.refused`: the tool, the command and the narrowest rule that would
allow it, such as `Bash(docker compose *)` for `docker compose up`).

A refusal is **approved** when its command matches a rule in the target's
allow list (shipped, user and target layers, as merged above) or in the
package's own list (`state.packageAllow[<package id>]`, below), and matches no
rule in the target's deny list. A deny still wins.

- **All approved: re-dispatch.** A parked package whose refusals are all
  approved, and whose `BLOCKER.md` has `Class: allow-rule` or no ask, is
  unblocked by the next `fleet cycle --apply`. The epic gets the record
  `<id> refused decided (fleet, <date>): refused commands approved: <rules>.`,
  `BLOCKER.md` is removed and pushed, and the worker is re-dispatched in the same
  cycle. With an open PR, a `REWORK:` line on it sends the worker back. This
  happens once per rule per package (`state.refusalRedispatch`). If the same
  approved rule is refused again, the package stays parked and the cycle raises
  `refusal-repeat`.
- **One not approved: ask.** `fleet unblock list` shows the item
  `refused:<package id>` with class `allow-rule` and the derived rules. Its
  options are:
  - `package` (recommended): add the rules to `state.packageAllow[<package id>]`,
    then unpark. Only this package's launches carry them, after
    `--allowedTools`, in a cycle launch and in a headless `fleet claim`.
  - `target`: append the rules to `targets[i].permissions.allow` in the fleet
    config through the config-save path, which keeps the old file as
    `<file>.bak-<time>`. The next cycle finds the refusal approved and
    re-dispatches the package.
  - `keep`: keep it parked.

  Neither `package-allow` nor `config-allow` is a step the decision policy
  runs, so under `decisionPolicy: "recommended"` a `refused:` item stays for a
  person.

The cycle report has a **Refused commands** section in every cycle that reaps
a refusal. Each row gives the refused command, its rule, the package, and
`approved` or `asked`.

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

## Fleet color: `color`

A fleet's color tells the operator which project a card, worker or notice
belongs to. The top-level `color` key takes one of ten palette names:

`red`, `orange`, `gold`, `green`, `teal`, `blue`, `purple`, `pink`, `brown`,
`slate`

```json
{ "repo": "acme/host", "epic": 7, "color": "teal" }
```

Any other value fails, naming the key and the names. This includes a hex
value, another color name, another case, a number and `null`:

```
fleet config: color [#123456] must be one of red, orange, gold, green, teal, blue, purple, pink, brown, slate
```

**The default.** A fleet file without `color` gets
`defaultColor(repo, epic)` (`src/palette.js`). This is the FNV-1a 32-bit hash
of `<repo>#<epic>` (for example `acme/host#7`), modulo 10, as an index into the
names above, in that order. A fleet keeps its color from one load to the next,
and the CLI and the UI give it the same color. `cfg.sources.color` is
`fleet:<file>` when the file sets the key, else `shipped`.

`color` is a fleet file key only. It is not a user-layer key: the user file
holds settings that are the same in every fleet, and a color names one fleet.
`color` in the user file fails as any other key outside the user-layer set
does.

**In the UI.** Each entry of `GET /api/fleets` carries `color`, a palette
name. A local fleet's is its config's, either set or the default. A peer's is
`defaultColor` of its repo and epic, because its config is on its own
machine. A drop fleet's is `defaultColor` of its snapshot's repo and epic, or
`null` when the snapshot cannot be read, as its repo and epic are then.

**Outside the UI.** With `workerTerminal: "tmux"` each worker window's name
in the tmux status line is in the fleet color, and each ntfy notice carries a
`Tags` header with the color name and, for the seven names that have one, an
ntfy emoji tag such as `green_circle`.

The Config view shows the color in the Program section as a row of ten
swatches with their names. They are read-only until Edit. Choosing one puts it
in the draft, and **Save & run doctor** writes it through the config save path
(`PUT /api/fleets/:id/config`), as any other edit.

Each name has a light-mode and a dark-mode value (`ui/src/palette.js`). Each
value is at least 3:1 against its mode's background. The ten values stay at
least 15 apart (CIE76 delta E) with normal vision and under simulated
protanopia, deuteranopia and tritanopia. `ui/test/palette.test.js` pins all
three properties, and pins the UI's names to the server's.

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
  So is `color` (see [Fleet color](#fleet-color-color)), listed in
  `FLEET_ONLY_KEYS`. Fleet also accepts the keys that validation derives (`forges`, `skillRoot`,
  `scriptsDir`, `contractPath`, `workerIds`, `ownedIds`). Validation overwrites
  them.
- **`targets[i]`:** `repo`, `localPath`, `defaultBranch`, `ci`, `verify`,
  `standards`, `integrationBranch`, `autoMerge`, `forge`, `permissions`, `env`.
- **`workers.<id>`:** `mode`.

`targets[i].workerAllow` was never read. It now fails with a message that names
`targets[i].permissions.allow`, the key that replaces it.
