# HANDOFF: XV1 — external-worker gate (#254)

## Done

- `plugins/fleet/tests/gate-x1-external.test.sh`: the gate, built like
  `gate-c-merge.test.sh`. It uses one fixture fleet with the gh, claude and
  reviewer stubs, `coordinators: ["coordinator"]`, `readyForReview: true`,
  worker `c` external and `maxEscalations: 3`. Steps 1–6 follow the issue's
  verifier restatement. Locally it reports 59 checks, 0 failed.
- `plugins/fleet/tests/fixtures/xv1/seed.js`: seeds the gh stub with P1.1
  (#20). With `--add-q` it adds Q1.1 (#21), whose `worker:c` was applied by `jack`.
- No product code changed. Every assertion passes against `development` at
  12d6dab, which has X1.1–X1.6 merged.

## Learned (for the coordinator)

- After a push to a PR with no VERIFIED stamp at the new head, `sync-cells.sh`
  keeps the PR's last cell label (`derive` returns "no rule matched" at
  `assets/scripts/sync-cells.sh:169`, and `target = to || from` at line 181). So
  a package that was `cell:awaiting-reviewer` stays that way, and the review
  stage (`plugins/fleet/src/review.js:317-327`, which reads `to ===
  'cell:awaiting-reviewer'`) launches a reviewer at the unstamped head. The gate
  works with either behavior: it sets the passing verdict before that cycle
  and allows up to three cycles for the pass. If "review only a verified head"
  is the intent, that is a separate package (sync-cells or review.js).
- `bash scripts/test.sh` cannot end `ALL PASS` on macOS. `check-secrets.test.sh`
  and `gate-h-hardening.test.sh` run the pinned `gitleaks_*_linux_x64` binary
  (`scripts/check-secrets.sh:31`), which exits 126 on darwin. CI runs on ubuntu
  (`.github/workflows/ci.yml:42`).

## Next

- Merge once a reviewer reads it. Then the gate unblocks closing #242 and
  EDI-Automation removing its copies.

## Plan check

Package issue still matches: yes
