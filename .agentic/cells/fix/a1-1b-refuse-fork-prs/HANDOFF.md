# HANDOFF: A1.1b (#612)

## Done
- `plugins/fleet/src/ui/routes/pr-actions.js`: `refuseFork` reads `gh pr view <n> --repo <repo> --json isCrossRepository,headRefOid` fresh, in both routes, after the Gitea refusal. 409 naming the fork unless `isCrossRepository === false`; 409 when `headRefOid` is not the body's `head`; 502 when the read fails or is not a JSON object.
- `tests/stubs/gh.js`: `pr view` answers those fields when asked (`isCrossRepository` defaults to `false`; PR fields `isCrossRepository`, `viewFail`, `viewRaw`, `freshHeadRefOid` drive the negatives). No other test changes.
- `tests/ui-pr-actions.test.sh`: section E, written first and failing before the change: a fork, a failed read, a non-JSON read, no `isCrossRepository`, a moved head, each for merge and rerun-checks, with no write. Existing merge and rerun cases still pass (206 checks, 0 failed).

## Next
Coordinator security review before merge; #596 waits on this.

## Plan check

Package issue still matches: yes
