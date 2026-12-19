# BLOCKER: N3.3 — two of the three red gates need files outside the lane (vk1-gate sites, visual baselines)

**Bucket:** on a decision
**Kind:** human-decision
**Reference:** PR #886 REWORK by nodots at c66df5e6 (run 50013223772); this attempt's head (see `git log`)
**Owner:** coordinator (nodots)
**Un-blocks when:** the coordinator records N3.3-7 and N3.3-8 on PR #886 (or lands the two edits on this branch).

## What was needed, and why

The REWORK comment on PR #886 names the failures. Classified here (§5):

1. **`gates (program-k)` `vk1-gate.pw.ts:456`, en and fr — deterministic, caused by this package, fix is outside the lane.**
   `formatValue` (`packages/web/src/features/compliance/lib/format.ts:10`) now drops `id` keys, which the
   coordinator decided on #875. The insurance-policies input therefore prints
   `[{"kind":"cargo","limit":{"currency":"USD","amountMinor":…` instead of
   `[{"id":"<id>","kind":"cargo",…`. vk1 records every plain-date site verbatim
   (`packages/e2e/tests/program-k/vk1-gate.pw.ts:218-243`); the recorded sites at `:223` (en) and `:234` (fr)
   are `…: [{"id":"<id>","kind":"cargo","limit":{"currency":"USD","amou`, so the new text is an unrecorded site.
   The gate is right: the shape changed. The fix is to replace those two entries with the new shape, which is
   in run 50013223772's log as the `PLAIN DATE SITE en staff /compliance/evaluations/:supplierId: [{"kind":"cargo",…`
   and `PLAIN DATE SITE fr …` lines. Counted by hand it is
   `[{"kind":"cargo","limit":{"currency":"USD","amountMinor":#` plus the next two characters (60 in all); take
   it from the log, not from this count. The list does not grow: two entries are replaced by two.
   `packages/e2e/tests/program-k/**` is not in `allowedPaths`.

2. **`gates (visual)` `visual.pw.ts:281` — deterministic, expected, fix is outside the lane.**
   `/booking/shipments/:shipmentId`, `/compliance/evaluations/:supplierId` and `/accounts/:accountId` change
   with this package (names in place of UUIDs, so rows are shorter: 1373 → 1317 px). The baselines are in
   `packages/e2e/tests/program-u/visual/visual.pw.ts-snapshots/**`, outside the lane (N3.3-6, still open).
   `/threads/:shipmentId` is **not** this diff: no file under `features/threads` imports booking, compliance,
   accounts or suppliers, and this branch changes nothing it renders. It came in with main (merge c66df5e6)
   or is a red of its own; the coordinator should decide it on main, not on this package.

3. **`gates (program-n)` `partners.pw.ts:203` — deterministic, cause not decidable from the artifacts I have.**
   The Offers table names carriers through `<EntityLabel type="supplier">`
   (`packages/web/src/features/booking/components/OffersSection.tsx:42-48`), the same component the Bookings
   table uses (`AcceptancesSection.tsx`), and the Bookings check at `partners.pw.ts:192` passed on the same
   carrier. I read `listOffers` (`packages/api/src/modules/offers/offers.ts:209`), the label registry
   (`packages/api/src/modules/labels/registry.ts:56`, contact resolves), `useLabels`, `EntityLabel` and the
   fixed-layout column widths; none explains it. CI logs are denied in this session (`gh run view --log-failed`
   denied again this attempt), and the stack cannot be run here (needs `E2E_STACK=compose`).
   **Done in lane:** the assertion now reads the offer's own row (`data-testid="offer-<id>"`) and checks its
   Carrier cell with `toHaveText(carrierName)`, so the next run's failure message prints what the cell shows
   (placeholder, unknown/failure text, an id, or "not found" if the table never rendered). Same strictness:
   the exact carrier name in the Carrier cell of that offer.

4. **`gates (program-n)` `uuid-walk.pw.ts:227` (shipment did not reach `delivered` in 420 s) — infrastructure.**
   The wait is on the shipment's lifecycle through the API and workers; this diff changes only web screens
   and e2e checks, none on that path. One re-run: the push of this attempt starts a new run.

## Alternatives searched

- Change `formatValue` so the JSON keeps its old prefix — would mean showing the policy `id` again, against
  the coordinator's decision on #875; a value shaped to match a recorded string is a fallback, not a fix.
- Exempt the compliance evaluation as a raw-JSON view (`RAW_JSON_VIEWS`) — also in vk1-gate.pw.ts (out of
  lane), and it widens what vk1 forgives; replacing two recorded strings does not.
- Copy the visual actuals myself — the PNGs are outside `allowedPaths` and `gh run download` is denied.
- Read the program-n failure from the CI log or run partners.pw.ts locally — both denied in this session
  (`gh run view`, env-prefixed commands). Setting `E2E_STACK` another way would route around the permission layer.

## The ask

N3.3-7: The vk1-gate plain-date sites at `vk1-gate.pw.ts:223` and `:234` change with N3.3 (policy ids left
out). Options: (a) the coordinator replaces the two entries on this branch with the en/fr `PLAIN DATE SITE`
lines of the next run for `/compliance/evaluations/:supplierId` starting `[{"kind":"cargo"`; (b) widen the lane
to `packages/e2e/tests/program-k/vk1-gate.pw.ts` and paste those two lines on PR #886. : (a) : decide-by next
coordinator cycle : cost-of-waiting program-k stays red; no stamp.

N3.3-8: (N3.3-6 restated with the review's list) copy the `gates-visual` actuals of the next run over the
staff baselines of `/booking/shipments/:shipmentId`, `/compliance/evaluations/:supplierId`, `/accounts/:accountId`
on this branch; decide `/threads/:shipmentId` on main, since this diff does not touch it. And paste the
`partners.pw.ts` "names the carrier of each offer" message of the next run on PR #886. : copy, and paste :
decide-by next coordinator cycle : cost-of-waiting visual and program-n stay red; no stamp.
