# Release notes

What a release changes for the one who runs 12iD. Newest first. How to upgrade: `self-host.md` section 12.

## 0.16.2
**New settings or secrets:** none. **Validators' image:** unchanged. **Way back:** to 0.16.1.
- The two mediators are replaced one after the other, so phones keep a mediator during an upgrade. This takes about a
  minute longer. It works from this release's own script on, so also for the upgrade to 0.16.2.
- `upgrade` shows which images it fetches and names the files it changes. The guide says what is away, and for how long.

## 0.16.1
**New settings or secrets:** none. **Validators' image:** unchanged. **Way back:** to 0.16.0, which has the fault below.
- **Security, upgrade soon:** one faulty WebSocket message from anyone could stop a mediator. It restarted by itself, but all
  its phones were cut off. Now only the sender's connection is closed.
- A revocable card definition without a registry gets one by itself, when agent-service starts and when an offer needs it.
  Before, no new cards of that definition could be issued after a restore until it was published again.
- `dr-rebuild.sh` with `REHEARSAL=1` runs without internet. `init.sh images` fetches all images before a restore.
- `host-setup.sh` no longer restarts Docker on a server that is already set up. The backup machine has its own user,
  `12id-backup`. If you go back to 0.16.0, that user cannot read the backups made there until you upgrade again.

## 0.16.0
**New settings:** `INTERNAL_NETWORKS`, `EDGE_TRUSTED_PROXIES`, `LEDGER_READS`. An installation without them works as before.
- The console and the API's backend part can be closed to everyone outside your own network.
- Apps with the Android SDK 0.7.0 or later can read the ledger over HTTPS, so its ports can stay closed.
- New: `host-setup.sh`, `init.sh configure` and `init.sh upgrade`, `outside-check.sh`, and a restore that includes the ledger.
