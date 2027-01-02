# HANDOFF: cycles-compact (#629)

Done. `plugins/fleet/ui/src/views/Cycles.jsx`: `SeriesChart` is a stat card (label, newest count, change, line behind, hover and keyboard readout); `CountsChart` grid is 1/2/3/5 columns at 0/600/900/1200 px; `sumOverFleets` is unchanged.

Rules chosen where the issue was silent:
- Newest count is the newest record that has the count; the change compares with the record 10 back, or the first counted record after it. Cycles in the text are the records between the two.
- A lone value between gaps is drawn as a round dot; a gap is never a point.
- Keyboard: card has tabIndex 0; focus shows the newest record; Left, Right, Home, End step; blur clears.
- Each record keeps a `point` group with a `<title>` (other views' tests count them).

Tests rewritten in cycles.test.jsx and cycles.spec.js (old size, axis and marker checks replaced). Other tests that count figures and points pass unchanged.
