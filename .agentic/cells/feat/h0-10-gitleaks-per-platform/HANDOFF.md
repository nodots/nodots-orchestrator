# HANDOFF: H0.10 — check-secrets pins gitleaks per platform

## Done
- `scripts/check-secrets.sh`: `pin_for` holds one pin per `uname -s`-`uname -m`
  (Linux-x86_64, Darwin-arm64, Darwin-x86_64), version 8.30.1, checksums from #226.
  The Linux entry is the previous pin, byte for byte. The host is looked up first,
  before `GITLEAKS_ARCHIVE` is read, so an unsupported host fails naming itself and
  the supported platforms, and a supplied archive is checked against the host's
  checksum. The checksum is computed with `sha256sum`, else `shasum -a 256`; with
  neither the script fails before any check.
- `bash scripts/check-secrets.sh --pin` prints `<archive> <sha256>` for the host.
  Both suites take the archive name from it, so the tests and the script read the
  same table.
- `scripts/tests/check-secrets.test.sh`: new cases for an unsupported host (stubbed
  `uname`), an archive for another platform (stubbed `uname` reporting a different
  supported platform, handed this host's genuine archive), the `shasum` fallback
  (PATH without `sha256sum`, a logging `shasum` wrapper), and no checksum tool. The
  test's own token fixture no longer needs `sha256sum`.
- `scripts/tests/gate-h-hardening.test.sh`: downloads the host's archive from
  `--pin`; the token fixture uses `shasum` where `sha256sum` is absent.
- Against the pre-change script, the new check-secrets test ran 30 checks with 15
  failed. The other-platform case did not run pre-change: `--pin` did not exist,
  so no archive was downloaded and the scan block was skipped. Pre-change,
  `GITLEAKS_ARCHIVE` skipped the host check (old `check-secrets.sh:60-65`), so the
  genuine host archive matched the single pin and was scanned.

## Next
- The Darwin arm64 acceptance criterion needs a run of `bash scripts/test.sh` on a
  Mac. This worker ran on Linux x86_64 and has no Mac.
- Confirm the CI `Fixture tests` job on Linux x64 at the head sha.

## Plan check

Package issue still matches: yes
