# HANDOFF: hold-without-lock (#628)

Done
- plugins/fleet/src/unblock.js: isHold(plan) and a lockless branch in apply(): option hold:true and every step record. It reads state (store.load), journals (acknowledged, applied), saves nothing. Every other plan keeps store.lock.
- journal.js unchanged: append is one writeSync on an O_APPEND descriptor (journal.js header and append); the test runs two holds at once and finds four whole lines.
- UnblockWizard.jsx: a chosen hold under a held lock says "A hold is saved without waiting for it."; other options keep "Apply waits for it to end."
- Tests: tests/unblock.test.sh section M; ui/test/unblock-wizard.test.jsx (hold note); ui/e2e/unblock-lock.spec.js now proves a hold under a held lock is applied at once (the wait for an apply the lock refuses stays proved by the unit tests).

Failed first, then passed
- unblock.test.sh section M: hold journal lines, stay latched exit 0 and comment, two holds at once.
- unblock-wizard.test.jsx: the hold note test.
