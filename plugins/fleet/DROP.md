# A fleet on a machine that takes no inbound connection

The fleet UI shows a fleet that runs on another machine when that machine
accepts no inbound connection but can open ssh connections out. The remote
machine pushes; the UI host never connects to it (L-D1):

1. On the remote machine, `fleet export` writes one snapshot of the fleet
   (`fleet-snapshot/1`), with local paths, pids and tokens removed.
2. `fleet-ship-snapshot` uploads it by sftp to a drop directory on the UI host,
   as `snapshot.json.tmp`, then renames it to `snapshot.json`. A reader never
   sees a partial file (L-D6).
3. On the UI host, `fleet ui --drop <dir>[#<label>]` reads `<dir>/snapshot.json`
   and shows that fleet read-only, beside local fleets and GitHub peers.

A systemd user timer on the remote machine runs steps 1 and 2 every 5 minutes.
The transport is one-way: the UI host runs no command on the remote machine,
and every action route on a drop fleet answers 403.

The templates are in `drop/`:

| File | Where | What |
|---|---|---|
| `drop/sshd-fleet-drop.conf` | UI host, `/etc/ssh/fleet-drop.conf` | the `Match User` block: chroot, `internal-sftp` only, no forwarding, no tty |
| `drop/authorized_keys.example` | UI host, `~fleet-drop/.ssh/authorized_keys` | the remote machine's key, with `restrict` |
| `drop/fleet-ship.service` | remote machine, `~/.config/systemd/user/` | `fleet export --out`, then `fleet-ship-snapshot` |
| `drop/fleet-ship.timer` | remote machine, `~/.config/systemd/user/` | runs the service every 5 minutes |

The names below are the templates' defaults: the account `fleet-drop`, the
chroot `/srv/fleet-drop`, the drop directory `/drop` inside it
(`/srv/fleet-drop/drop` on disk), and the group `fleet-ui` that the fleet UI
runs in. Change them in the templates and the commands together.

## On the UI host

1. **The account.** A user that can log in by key only, with no shell:

   ```bash
   sudo useradd --system --shell /usr/sbin/nologin --create-home fleet-drop
   sudo install -d -o fleet-drop -g fleet-drop -m 0700 ~fleet-drop/.ssh
   ```

2. **The chroot.** sshd refuses a chroot that is not owned by root or that
   group or others can write, at every level of the path:

   ```bash
   sudo install -d -o root -g root -m 0755 /srv/fleet-drop
   ```

3. **The drop directory**, owned by `fleet-drop`, which writes and renames in
   it, and group-owned by the group fleet-ui runs in, so fleet-ui can read
   what lands there (L-D7). The setgid bit gives each new file that group:

   ```bash
   sudo install -d -o fleet-drop -g fleet-ui -m 2750 /srv/fleet-drop/drop
   ```

   sftp `put` keeps the local file's mode, and `fleet export` writes 0600. The
   sshd block forces 0640 with `internal-sftp -m 0640`; without it fleet-ui,
   running as another user, cannot read the file.

4. **sshd.** Copy `drop/sshd-fleet-drop.conf` to `/etc/ssh/fleet-drop.conf`
   and add `Include /etc/ssh/fleet-drop.conf` as the last line of
   `/etc/ssh/sshd_config`: a `Match` block runs to the end of the file, so it
   must come after every global setting. Then check and reload:

   ```bash
   sudo sshd -t
   sudo sshd -T -C user=fleet-drop,host=remote,addr=192.0.2.1 | grep -Ei 'forcecommand|chrootdirectory|permittty|allowtcpforwarding'
   sudo systemctl reload ssh      # sshd on some systems
   ```

   The block forces `internal-sftp -m 0640 -d /drop` in the chroot
   `/srv/fleet-drop`, and turns off TCP, agent and stream-local forwarding,
   tunnels, X11 and the tty. The key can write files in the drop directory
   and do nothing else; it is not a shell on the UI host.

5. **The key.** Put the remote machine's public key in
   `~fleet-drop/.ssh/authorized_keys` as in `drop/authorized_keys.example`,
   with the `restrict` option, mode 0600.

6. **The UI.** Start the fleet UI with the drop directory:

   ```bash
   node "$PLUGIN/bin/fleet.js" ui --drop /srv/fleet-drop/drop#remote
   node "$PLUGIN/bin/fleet.js" ui --config fleet.config.json --drop /srv/fleet-drop/drop#remote
   ```

   `--drop <dir>[#<label>]` is repeatable, one per remote fleet. Each needs its
   own drop directory, and so its own `Match` block or account. With only
   `--drop`, no `fleet.config.json` is read. The fleet is listed as
   `drop-<label>` (the directory's name when no label is given). A missing,
   partial, unparseable or wrong-schema `snapshot.json` is a 502 naming the
   file and the fault.

   The UI shows the snapshot's host and age, and marks it stale when it is
   older than `FLEET_DROP_STALE_MINUTES` (default 30). A stale snapshot is
   still shown. With the timer at 5 minutes, a snapshot past 30 minutes means
   about six uploads in a row failed: read the timer's journal on the remote
   machine.

## On the remote machine

1. **The key**, used for this upload only:

   ```bash
   ssh-keygen -t ed25519 -N '' -C "fleet-ship@$(hostname)" -f ~/.ssh/fleet_drop
   ```

   Send `~/.ssh/fleet_drop.pub` to the UI host's owner (step 5 above). Then
   accept the UI host's host key once, so `BatchMode` does not refuse it:

   ```bash
   ssh-keyscan ui-host.example >> ~/.ssh/known_hosts   # compare the fingerprint out of band
   ```

2. **The review.** Before the first upload, the security owner reads what
   leaves the machine:

   ```bash
   node "$PLUGIN/bin/fleet.js" export --config ~/fleet/fleet.config.json --dry-run
   ```

   `--dry-run` prints the snapshot to stdout and writes nothing. `fleet
   export` removes local paths, pids, session ids, logs and tokens, and fails
   (exit 70, naming the JSON path) when any absolute path or the home
   directory is left in it.

3. **One upload by hand:**

   ```bash
   node "$PLUGIN/bin/fleet.js" export --config ~/fleet/fleet.config.json --out ~/.cache/fleet-ship/snapshot.json
   "$PLUGIN/bin/fleet-ship-snapshot" --file ~/.cache/fleet-ship/snapshot.json \
     --dest fleet-drop@ui-host.example --identity ~/.ssh/fleet_drop
   ```

   `fleet-ship-snapshot --file <snapshot> --dest <user@host> [--dir <remote
   dir>] [--identity <key>] [--port <n>]` runs `sftp -b - -o BatchMode=yes`
   with `put <snapshot> snapshot.json.tmp` and `rename snapshot.json.tmp
   snapshot.json`, after `cd <remote dir>` when `--dir` is given. The sshd
   block starts the session in the drop directory, so `--dir` is not needed
   with the templates. It exits 64, before sftp runs, on a missing `--file`
   or `--dest` or a file that is not JSON; on an sftp failure it exits 1 with
   sftp's stderr, and `snapshot.json` on the UI host is left as it was. It
   does not run `fleet export`.

4. **The timer.** Copy `drop/fleet-ship.service` and `drop/fleet-ship.timer`
   to `~/.config/systemd/user/`, edit the service's `PLUGIN`, `CONFIG` and
   `DEST` lines, then:

   ```bash
   systemctl --user daemon-reload
   systemctl --user enable --now fleet-ship.timer
   loginctl enable-linger "$USER"        # keep it running without a login
   journalctl --user -u fleet-ship.service -n 20
   ```

## Not covered

- No signature on a snapshot. The key that may write to the drop directory is
  the only authentication.
- No command from the UI host to the remote machine: no stop, cycle, launch or
  resume.
