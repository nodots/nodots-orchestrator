'use strict';

/*
 * The alarm catalog: one entry per alarm code fleet raises.
 *
 *   entryOf(code) -> { code, kind, meaning, action, queue, scope, recommended, known }
 *   CODES         -> every code with an entry
 *
 * kind, meaning, action  the same kinds (halt, decision, fix) and the same text
 *                        as ui/src/alarm-codes.js, for every code that table
 *                        has. The UI bundle cannot be required from here, so
 *                        the text is copied; tests/alarm-catalog.test.sh reads
 *                        both and fails when they differ. launch-tmux and
 *                        launch-contract-unreadable are not in the UI table and
 *                        are described from src/launch.js, which raises them.
 * queue                  false for a code that is not the operator's to answer
 *                        (NOT_QUEUED); true for every other code.
 * scope                  package when the alarm() call passes an issue, fleet
 *                        when it does not, either when the code is raised both
 *                        ways.
 * recommended            the option the queue recommends: hold for a
 *                        package-scoped code whose cause is outside the package
 *                        and that the next cycle would only raise again (HOLD);
 *                        null for the decision codes, whose recommendation
 *                        src/unblock.js names (NO_RECOMMENDATION); ack for
 *                        every other code.
 * known                  true for a code in the table. A code with no entry
 *                        answers a generic fix entry with known: false.
 */

const HALT = new Set(['latched', 'verify-not-reverted', 'worker-auth', 'config-invalid', 'fleet-closed']);
const DECISION = new Set(['escalation-cap', 'blocker-overdue', 'label-foreign-actor']);

// Not the operator's to answer: NOT_NOTICED in src/notify.js without latched.
const NOT_QUEUED = new Set(['locked', 'wip-cap', 'no-movement', 'notice-failed']);

// DECISION_CODES in src/unblock.js, which names what each of them recommends.
const NO_RECOMMENDATION = new Set(['escalation-cap', 'no-progress', 'label-foreign-actor', 'blocker-overdue', 'latched']);

// The cause is outside the package, and the next cycle would raise it again.
const HOLD = new Set([
  'launch-trust',
  'launch-ci-disabled', 'launch-ci-stale', 'launch-ci-check-failed',
  'launch-identity-missing', 'launch-identity-unreadable',
  'launch-standards-missing', 'launch-standards-unreadable', 'launch-standards-invalid',
  'launch-hooks-missing', 'launch-plugin-missing',
  'launch-claim', 'launch-push',
  'unlaunchable', 'worker-vanished-repeat',
]);

// Raised with no issue: the alarm is about the fleet or a target, not a package.
const FLEET_SCOPED = new Set([
  'latched', 'fleet-closed', 'config-invalid', 'worker-auth', 'locked', 'login-failed', 'no-movement',
  'sync-failed', 'sync-label-write-failed', 'assign-failed', 'assign-label-write-failed',
  'issues-failed', 'pulls-failed', 'ready-list-failed', 'ready-label-write-failed',
  'epic-edit-failed', 'report-post-failed',
]);
// Raised both ways: with the package's issue where one is at hand, without otherwise.
const EITHER_SCOPED = new Set(['notice-failed', 'decision-policy-failed']);

const fix = (meaning, action) => ({ meaning, action });

// The launch-<stage> codes: cycle.js raises `launch-${stage}` for the stage a
// launch stopped at (launch.js, install.js).
const LAUNCH = {
  'launch-claim': fix(
    'The branch already exists on origin with no local worktree. Another worker (or account) owns it.',
    'Do not take it over; find out who.'),
  'launch-push': fix(
    'The plain push was rejected. Same meaning as launch-claim.',
    'Do not take it over; find out who.'),
  'launch-ci-disabled': fix(
    'The target repo has no enabled CI workflow; nothing was launched for that target.',
    'Enable one.'),
  'launch-ci-stale': fix(
    'The target\'s default branch has no workflow run inside ciMaxAgeDays (default 14).',
    'Get CI running again, or raise the window. If the target is verified outside GitHub Actions, set its ci: { "gate": "external", "verifiedBy": "<what verifies it>" } in fleet.config.json instead.'),
  'launch-ci-check-failed': fix(
    'The CI state could not be read (auth, network, API error). The launch is refused, never assumed healthy.',
    'Fix the cause in the detail.'),
  'launch-identity-missing': fix(
    'The target clone has no user.name or no user.email configured; the detail names the clone and the missing value. Nothing was launched.',
    'Run git -C <localPath> config user.name "<name>" and git -C <localPath> config user.email "<email>" with the person whose commits these are.'),
  'launch-identity-unreadable': fix(
    'git could not read the clone\'s config at all; the detail says why.',
    'Fix the clone\'s git config.'),
  'launch-integration-branch-missing': fix(
    'The target names an integrationBranch its local clone has no origin/ ref for. Nothing was launched for that target.',
    'Create it from the default branch in the clone (git push origin <defaultBranch>:<integrationBranch>), or remove the key.'),
  'launch-standards-missing': fix(
    'The target\'s base ref has no standards manifest at targets[].standards.manifest (default .claude/standards.json). Nothing was launched for that target.',
    'Publish one on that branch, or set "standards": "off" on the target to launch without one.'),
  'launch-standards-unreadable': fix(
    'git could not list or read the default branch in the local clone; the detail says which command failed and why.',
    'Fix the clone or defaultBranch.'),
  'launch-standards-invalid': fix(
    'The manifest fails check-standards.js, or the worktree\'s copy differs from the one read on the default branch; the detail lists every defect.',
    'Fix the manifest on the default branch.'),
  'launch-hooks-missing': fix(
    'With isolateWorkers on, the target\'s .claude/settings.json on its base ref does not provide enforce-scope or require-handoff. Nothing was launched for that target.',
    'Wire each hook by path in a hooks command, or enable agentic-work-packages in enabledPlugins in that file.'),
  'launch-plugin-missing': fix(
    'With isolateWorkers on, the standards manifest declares a plugin the target\'s settings file does not enable; the detail names it.',
    'Enable it there as enabledPlugins["<name>@<marketplace>"]: true.'),
  'launch-instructions-leak': fix(
    'With isolateWorkers on, an ancestor of the worktree path holds CLAUDE.md, CLAUDE.local.md or .claude/CLAUDE.md; the detail names each file. Nothing was launched.',
    'Set worktreesDir to a directory with no such file in it or any ancestor, outside $HOME.'),

  // Not in the UI table; from src/launch.js.
  'launch-tmux': fix(
    'With workerTerminal "tmux", the worker\'s tmux window could not be started; the detail carries the error, and the worker\'s log has it too. The session record is left launching with no process, and the next cycle reaps it as a crashed launch.',
    'Fix the cause in the detail (fleet doctor checks tmux), or set workerTerminal to another value in fleet.config.json; the next cycle tries the launch again.'),
  'launch-contract-unreadable': fix(
    'The plugin\'s worker contract is missing, empty or cannot be read, so the worker\'s prompt cannot carry it; the detail names the file and why. Nothing was launched for the package.',
    'Restore the file the detail names (reinstall the agentic-work-packages plugin if it is gone); the next cycle tries the launch again.'),
};
for (const stage of ['base-ref', 'branch-exists', 'clone', 'commit', 'fetch', 'ls-remote', 'mode', 'scope-base-mismatch', 'target', 'trust', 'worktree']) {
  LAUNCH[`launch-${stage}`] = fix(
    `The launch stopped at its ${stage} step; nothing was launched for the package. The detail says why.`,
    'Fix the cause in the detail; the next cycle tries the launch again.');
}

const ENTRIES = {
  'latched': fix(
    'Consecutive cycles without movement reached the limit (three by default), a verifier run left the lab unreverted, or a worker could not authenticate. The runtime stops starting cycles.',
    'Read the last reports, then fleet resume --reason "<what you concluded>".'),
  'fleet-closed': fix(
    'The fleet is closed: fleet close ran, or its epic issue is closed. The cycle ran nothing and exits 80; a daemon stops cycling the config.',
    'If the fleet has more work, fleet reopen --reason "<why>", then restart its daemon.'),
  'verify-not-reverted': fix(
    'A verifier run finished without reverting the lab, so the lab may still hold that PR\'s change. The fleet is latched: nothing launches or verifies.',
    'Restore the lab, then fleet resume --reason "<what you restored>".'),
  'worker-auth': fix(
    'A worker\'s claude CLI could not authenticate on the host the detail names, so no launch there can work. The fleet is latched: nothing launches. The package keeps its tier and its maxEscalations budget.',
    'Log the CLI back in on that host (claude auth login), then fleet resume --reason "<what you did>"; the package is relaunched.'),
  'config-invalid': fix(
    'A target\'s .claude/standards.json has a review policy and fleet.config.json has no reviewers, or fleet\'s own login is not in coordinators. Nothing ran after the sync, and the cycle exits 64.',
    'Add a reviewer to fleet.config.json, or add fleet\'s login to coordinators (or run fleet as a coordinator account), as the detail names.'),

  'escalation-cap': fix(
    'A package failed maxEscalations times. The runtime holds it until you act.',
    'Read its log under <stateDir>/logs/, then decide whether to split it, widen the plan, or re-cut it as a new package.'),
  'blocker-overdue': fix(
    'A parked BLOCKER.md carries a date that has passed.',
    'Resolve the blocker per coordination.md §BLOCKER.md: record the decision on the epic, re-cut the lane in the issue if needed, and remove BLOCKER.md from the branch.'),
  'label-foreign-actor': fix(
    'With coordinators set, a package\'s agent-ready, cell:* or worker:* label was applied by an account not in that list (or by no known account). Fleet holds the package.',
    'Read the issue timeline. A worker that labeled its own package self-promoted: remove the label and tell its operator. If the label is right, remove it and apply it again from a coordinator account.'),

  'sync-failed': fix(
    'The tracker read failed or was truncated; nothing was launched.',
    'Fix the cause (page limit, auth) and run again.'),
  'assign-failed': fix(
    'The tracker read failed or was truncated; nothing was launched.',
    'Fix the cause (page limit, auth) and run again.'),
  'issues-failed': fix(
    'The tracker read failed or was truncated; nothing was launched.',
    'Fix the cause (page limit, auth) and run again.'),
  'pulls-failed': fix(
    'A target\'s PR list could not be read; that target\'s PRs are skipped this cycle.',
    'Fix the cause in the detail (auth, network); the next cycle reads it again.'),
  'sync-label-write-failed': fix(
    'The sync could not write one or more labels, and the cycle exits 1.',
    'Check fleet\'s account can label issues; the next cycle retries.'),
  'promote-write-failed': fix(
    'Promoting a package\'s label failed, and the cycle exits 1.',
    'Fix the cause in the detail; the next cycle retries.'),
  'assign-label-write-failed': fix(
    'One or more worker: labels failed to write, and the cycle exits 1.',
    'Check fleet\'s account can label issues; the next cycle retries.'),
  'unlaunchable': fix(
    'The issue\'s ### SCOPE.json block is missing, invalid, or names an empty lane. A cheapest package with no execution.verifiedBy is refused the same way.',
    'Fix the issue body; the runtime never edits it.'),
  'wip-cap': fix(
    'The package waits: live sessions already fill the WIP cap.',
    'Nothing, unless the cap is wrong; the package launches when a slot frees.'),
  'worker-vanished': fix(
    'A worker\'s process is gone with no exit file; it is relaunched.',
    'Read its log under <stateDir>/logs/ if it keeps happening.'),
  'worker-vanished-repeat': fix(
    'A worker vanished again after a relaunch; it is held, not relaunched.',
    'Read its log under <stateDir>/logs/ and find why the process dies.'),
  'no-movement': fix(
    'Packages were dispatchable and none launched.',
    'Read the report\'s counts and the launch rows to see why nothing started.'),
  'report-post-failed': fix(
    'The cycle report could not be posted to the tracker.',
    'Fix the cause in the detail (auth, network).'),
  'epic-edit-failed': fix(
    'The epic body could not be brought up to date: its read, its re-read before the edit, its render or the edit failed, or the new body is over 65,536 characters. The detail names which. Nothing was written to the epic, the pending progress lines are kept for the next cycle, and the exit code is unchanged.',
    'Fix the cause in the detail (auth, network, a body that is too long); the next cycle tries again.'),
  'locked': fix(
    'Another cycle is running.',
    'Wait.'),
  'login-failed': fix(
    'With coordinators set, gh api user failed, so fleet cannot tell its own label writes from another account\'s. Nothing ran after the sync.',
    'Fix gh auth.'),
  'label-actors-failed': fix(
    'The package\'s timeline could not be read, so it is held as if flagged.',
    'Fix the cause in the detail (auth, rate limit); the next cycle reads it again.'),
  'ready-label-write-failed': fix(
    'Adding or removing ready-for-review on a PR failed, and the cycle exits 1.',
    'Check that the label exists (fleet doctor) and that fleet\'s account can label PRs; the next cycle retries.'),
  'ready-list-failed': fix(
    'A target\'s open PRs could not be listed, and no label changed there this cycle.',
    'Fix the cause in the detail; the next cycle lists them again.'),

  'verify-unreachable': fix(
    'The verifier did not answer. The in-flight record is kept and read again next cycle.',
    'Start the runner on its configured port.'),
  'verify-refused': fix(
    'The verifier answered 409 for a reason other than a run already going. The reason is commented on the PR, and the PR is skipped until its head changes.',
    'Read the reason on the PR and fix it.'),
  'verify-bad-sha': fix(
    'The run record\'s verify.headSha is not a full 40-character lowercase sha, so it was not stamped.',
    'Fix the runner.'),
  'verify-pr-missing': fix(
    'A run finished for a PR that is not in the target\'s PR list (past the page limit). The record is kept.',
    'Raise FLEET_PAGE_LIMIT.'),
  'verify-post-failed': fix(
    'The POST to the verifier got an unexpected answer. The detail names which.',
    'Fix the cause in the detail.'),
  'verify-write-failed': fix(
    'A PR comment or title edit failed. The detail names which.',
    'Fix the cause in the detail.'),
  'verify-redispatch-failed': fix(
    'A failed PR\'s worker could not be re-dispatched (no closed session on this machine). The detail names which.',
    'Fix the cause in the detail.'),
  'verify-stale': fix(
    'Reported, not a fault: the PR head moved during the run (or the PR closed), the result was discarded, and the PR is posted again.',
    'Nothing.'),

  'review-wrote': fix(
    'A reviewer moved its worktree\'s HEAD or changed a file in it; its verdict was discarded and nothing was stamped.',
    'Fix the reviewer\'s command or permissions, and check that the reviewer cannot push or write to the tracker.'),
  'review-invalid': fix(
    'The reviewer left no verdict at {out}, or one that is not {"verdict":"pass"|"fail","findings":[...]}.',
    'Read its log under <stateDir>/review/.'),
  'review-timeout': fix(
    'The reviewer ran past its timeoutMinutes and was killed. Nothing was stamped.',
    'Raise timeoutMinutes or find why the reviewer hangs.'),
  'review-base-mismatch': fix(
    'The PR linked to the package targets a branch other than the target\'s base branch, so it is mislinked. No reviewer was launched.',
    'Retarget the PR to the base branch, or unlink it from the package.'),
  'review-launch-failed': fix(
    'The reviewer\'s worktree, diff or manifest read failed. The detail names which.',
    'Fix the cause in the detail.'),
  'review-write-failed': fix(
    'A PR comment failed; the verdict is read again next cycle. The detail names which.',
    'Fix the cause in the detail.'),
  'review-redispatch-failed': fix(
    'A failed PR\'s worker could not be re-dispatched (no session record on this machine). The detail names which.',
    'Fix the cause in the detail.'),
  'ci-redispatch-failed': fix(
    'A required check failed on a [READY] PR, and there is no session record on this machine, so no worker was sent back. Raised once per head.',
    'Fix the check on the PR, or tell the worker that owns it.'),
  'review-pr-missing': fix(
    'The PR is past the page limit.',
    'Raise FLEET_PAGE_LIMIT.'),
  'review-stale': fix(
    'Reported, not a fault: the PR head moved during the review, or the PR closed; the verdict was discarded.',
    'Nothing.'),

  'merge-protected-refused': fix(
    'An autoMerge target has a package PR whose base is a protected branch. It was not merged, and no condition was checked.',
    'Retarget the PR to the integration branch, or merge it by hand if a person means to.'),
  'merge-failed': fix(
    'gh pr merge refused a PR that met the condition; the detail carries gh\'s message. It is not retried this cycle.',
    '"Head branch was modified" means a push landed after the checks: the next cycle judges the new head. Anything else is often a branch-protection rule fleet cannot see.'),
  'merge-view-failed': fix(
    'The PR could not be read before the merge; nothing merged.',
    'Fix the cause in the detail.'),
  'merge-sha-unread': fix(
    'The PR merged and its merge commit could not be read afterwards.',
    'Fix the cause in the detail.'),

  'no-progress': fix(
    'The progress check held a review-failed package whose reworks stopped converging (needs-decision, repeat or not-converging). agent-ready was removed, so nothing re-dispatches it.',
    'Read the hold comment and the reviews, settle the cause, then add agent-ready back.'),
  'progress-check-failed': fix(
    'The package issue\'s comments could not be read; the package is not re-dispatched this cycle.',
    'Fix the cause; the next cycle checks again.'),
  'progress-write-failed': fix(
    'Removing agent-ready failed (the next cycle tries again), or the hold comment failed after the label came off.',
    'In the second case read the reviews yourself; adding agent-ready back runs the check again.'),

  'notice-failed': fix(
    'A notice (notify in fleet.config.json) was not sent on one channel: the ntfy POST failed, its token was refused or unset, the desktop notifier failed, or notified.json could not be read. The detail names the event and the channel. The cycle\'s outcome and exit code are unchanged, and this alarm is never itself a notice.',
    'Fix the cause in the detail; the next cycle sends that channel again, and only that channel.'),
  'decision-policy-failed': fix(
    'Under decisionPolicy "recommended", the cycle\'s decide stage could not apply the recommended option of a blocked item: a step of its plan failed (the detail names the item, the step, what ran and what did not), or the blocked items could not be read. The stage went on to the next item. The attempt counts toward decisionPolicyMaxPerPackage.',
    'Fix the cause in the detail, then decide the item with fleet unblock apply, or let a later cycle try it again while the package is under the cap.'),
  'refusal-repeat': fix(
    'A parked worker was refused a command again on an allow rule the cycle had already re-dispatched it on. Fleet re-dispatches once per rule per package, so it stays parked.',
    'Read the worker\'s log under <stateDir>/logs/ for why the rule did not let the command run, then decide its BLOCKER.md with fleet unblock.'),
  'refusal-redispatch-failed': fix(
    'The cycle could not re-dispatch a parked worker whose refused commands are all approved: a step of the plan (record, unpark, rework) failed. The detail names the step, what ran and what did not.',
    'Fix the cause in the detail; the next cycle tries again, or decide its BLOCKER.md with fleet unblock.'),

  ...LAUNCH,
};

function kindOf(code) {
  if (HALT.has(code)) return 'halt';
  if (DECISION.has(code)) return 'decision';
  return 'fix';
}

function scopeOf(code) {
  if (FLEET_SCOPED.has(code)) return 'fleet';
  if (EITHER_SCOPED.has(code)) return 'either';
  return 'package';
}

function recommendedOf(code) {
  if (NO_RECOMMENDATION.has(code)) return null;
  return HOLD.has(code) ? 'hold' : 'ack';
}

// A name in one of the sets above with no entry is a typo here, and it would
// change nothing silently: refuse to load.
for (const [name, set] of Object.entries({ HALT, DECISION, NOT_QUEUED, NO_RECOMMENDATION, HOLD, FLEET_SCOPED, EITHER_SCOPED })) {
  for (const code of set) {
    if (!Object.hasOwn(ENTRIES, code)) throw new Error(`alarm-catalog: ${name} names ${code}, which has no entry`);
  }
}

const CATALOG = Object.freeze(Object.fromEntries(Object.entries(ENTRIES).map(([code, e]) => [code, Object.freeze({
  code,
  kind: kindOf(code),
  meaning: e.meaning,
  action: e.action,
  queue: !NOT_QUEUED.has(code),
  scope: scopeOf(code),
  recommended: recommendedOf(code),
  known: true,
})])));

const CODES = Object.freeze(Object.keys(CATALOG));

// The entry for a code. A code with no entry (a code added to fleet and not
// here, or one a newer fleet wrote to the state) answers a generic fix entry
// with known: false: the queue still shows it, and the caller can tell.
function entryOf(code) {
  if (typeof code === 'string' && Object.hasOwn(CATALOG, code)) return CATALOG[code];
  return Object.freeze({
    code,
    kind: 'fix',
    meaning: 'Fleet raised an alarm this catalog has no entry for. The detail is all that is known about it.',
    action: 'Read the detail and fix the cause it names.',
    queue: true,
    scope: 'either',
    recommended: 'ack',
    known: false,
  });
}

module.exports = { entryOf, CODES };
