# Runbook: backup and restore (every environment)

**Phase 9 W2 (2026-09-29), review M13:** backups are encrypted to the VM's key **and** an offline key,
pulled nightly by a backup machine at another site, and restorable with the offline key alone
("Off-site copies" below). Production also backs up the validators' volumes and the published genesis.

## What is backed up
`infra/scripts/backup-postgres.sh`, run nightly at 02:30 UTC by `12id-backup.timer`, dumps every database in the mediator stack's Postgres:

| Database | Contents | Loss means |
|---|---|---|
| `drizzle` | Mediator DIDComm storage: connections, mediation records | Every holder must re-register for mediation |
| `message_pickup` | Queued, still-encrypted messages for holders | Undelivered messages are lost |
| `mediator` | Mediator Askar KMS store | Mediator keys lost: routing keys in every holder's DID documents stop working |
| globals | Postgres roles (`mediator`, `platform_ro`, `monitoring_ro` since Phase 7) | Re-created by `infra/scripts/pg-roles.sh mediator`; kept for completeness |

The endorser store (`endorser`) was on this instance until Phase 7 H3; it is now backed up with the agent databases below.

Phase 2 adds the agent stack's own Postgres (`agent-postgres`), dumped to `agent-<db>.dump.age` when that stack is running:

| Database | Contents | Loss means |
|---|---|---|
| `agent_root` | agent-service root Askar store: every tenant's keys, DIDs, connections, cred def private keys, exchange records | Tenants cannot issue against their published cred defs (private keys gone); all holder connections dead |
| `agent_service` | tenants, catalogue (both id forms), outbox | Platform loses the mapping from catalogue ids to ledger objects |
| `endorser` (moved here in Phase 7) | Platform endorser Askar store: the endorser DID key | The endorser DID becomes unusable; a new endorser NYM is needed |
| `endorser_service` | tenant→DID bindings, endorsement audit | The endorser refuses every tenant until bindings are restored; audit trail lost |
| `biometric` (Phase 6) | tenants' biometric vendor config and reference images, both AES-GCM with per-tenant keys wrapped by `BIOMETRIC_MASTER_KEY`; sessions, scores, decisions | Tenants re-enter their provider; pending face checks fail and their exchanges are re-offered. Scores stay in platform-api's biometric log |
| `agent-globals.sql.age` | Postgres roles on agent-postgres (Phase 7) | Re-created by `infra/scripts/pg-roles.sh agent` |

**The settings** (`settings.tar.gz.age`, since platform 0.16): the environment file, `infra/env/<env>/` with the secrets files (encrypted a second time here), `.sops.yaml`, `release.env` and `init.sh`'s progress file. With the offline key, one backup is enough to rebuild the host (`dr-rebuild.sh`). Your own TLS certificate and key (`/opt/12id/tls`) are not in it.

**Revocation tails files** (`tails.tar.age`, implement/32): the tails files of every revocation registry, from `/opt/12id/tails` (without `.incoming`), and `.base-url`, the public URL the registries name. They are public data, but **without them nothing more can be issued or revoked on their registries**, and phones that have not downloaded one cannot prove with its credentials. The registries' private keys are in `agent_root`, so restore both from the same backup. Restore: `age -d … tails.tar.age | tar -x -C /opt/12id/tails`, then `chown -R 1000:1000 /opt/12id/tails` (agent-service's user). The archive is not compressed (tails files are random): about 2.4 MiB per 10,000-slot registry, copied whole every night. Backups made before platform 0.12 have no `tails.tar.age`.

Restore of `agent_root` needs `AGENT_ASKAR_STORE_KEY` from `secrets/agent.sops.env`. Reading anything encrypted in `biometric` needs `BIOMETRIC_MASTER_KEY` from `secrets/biometric.sops.env`, which is not in the dump: a restored dump alone exposes no face image. Reference images live only about 30 minutes (until the decision or the check's expiry), so most dumps hold none.

Each dump is `pg_dump --format=custom`, piped straight into `age` with the VM's age recipient, so no plaintext dump touches disk. Output goes to `/opt/12id/backups/<UTC timestamp>/` with a `SHA256SUMS` file. Directories older than 7 days are deleted.

**The Askar stores are encrypted twice:** by Askar with their store keys (in `infra/env/<env>/secrets/*.sops.env`), and by age. A restore needs the age key and the matching sops secrets.

**Roles after a restore (Phase 7 H3):** after restoring into a running stack, run `infra/scripts/pg-roles.sh <agent|mediator>` so each database and its objects belong to the service role again (`postgres-roles.md`).

**Scope decision (2026-09-13), replaced in Phase 9 W2:** backups were VM-local, so losing the VM lost the backups and the only key. Now every file is encrypted to two recipients (`infra/env/<env>/backup-recipients.txt` holds the offline public key; the SOPS files use the same key, `.sops.yaml`), a backup is written to `.incomplete-<stamp>` and renamed when complete, and a backup machine pulls the directory with a read-only key.

## Install / check the timer
```sh
infra/scripts/init.sh timers                          # installs and starts it
systemctl list-timers 12id-backup.timer
sudo systemctl start 12id-backup.service && journalctl -u 12id-backup.service -n 20 --no-pager
```

## Restore drill (scratch Postgres, no impact on the running stack)
Run on the host as the deploy user. This is the drill required by the Phase 1 plan (W9).

1. **Pick a backup and verify its checksums:**
   ```sh
   B=/opt/12id/backups/$(ls /opt/12id/backups | tail -1)
   (cd "$B" && sha256sum -c SHA256SUMS)
   ```
2. **Start a scratch Postgres** on an isolated network, with the same major version (15) as the stack:
   ```sh
   docker network create 12id-restore-drill
   docker run -d --name restore-pg --network 12id-restore-drill -e POSTGRES_PASSWORD=drill postgres:15-alpine
   until docker exec restore-pg pg_isready -U postgres; do sleep 2; done
   ```
3. **Decrypt each dump into the scratch container and restore it:**
   ```sh
   for db in drizzle message_pickup mediator; do
     age -d -i /opt/12id/secrets/age.key "$B/$db.dump.age" \
       | docker exec -i restore-pg pg_restore -U postgres --create --dbname=postgres
   done
   docker exec restore-pg psql -U postgres -tAc "select datname from pg_database where not datistemplate order by 1"
   ```
4. **Check the content:**
   ```sh
   docker exec restore-pg psql -U postgres -d drizzle -tAc 'select count(*) from "StorageVersion"'
   docker exec restore-pg psql -U postgres -d message_pickup -tAc "select state, count(*) from queued_message group by 1"
   ```
5. **Prove the restored endorser store opens with the real key.**
   - **Not on an installation with its own ledger (`init.sh ledger new`).** There this command wants the trustee's seed and could
     write to the ledger. Skip it: a rehearsal of `dr-rebuild.sh all` on a machine that cannot reach the running server proves
     that every store opens.
   - Since Phase 7 the store comes from the agent dump (`agent-endorser.dump.age`). Backups taken before the move hold it as `endorser.dump.age`.
   - Restore it into the same scratch Postgres, and give the scratch database a name on the endorser network.
   - Run the endorser bootstrap against it **as a role named `endorser_service`**. It must report `result: existing` with the `ENDORSER_DID` of the environment file.
   - Why that role name: Askar keeps its tables in a schema named after its user and finds them through `search_path` (`"$user"`). Since Phase 7 the schema is `endorser_service`, so a restore opened as `postgres` looks empty. The same applies to `agent_root` (schema `agent_service`) and the mediator's store (schema `mediator`). The scratch role may be a superuser; it only has to carry the name.
   ```sh
   docker exec restore-pg psql -U postgres -c "CREATE ROLE endorser_service LOGIN SUPERUSER PASSWORD 'drill'"
   age -d -i /opt/12id/secrets/age.key "$B/agent-endorser.dump.age" \
     | docker exec -i restore-pg pg_restore -U postgres --create --no-owner --dbname=postgres
   docker network connect --alias restore-pg 12id-endorser restore-pg
   # Since Phase 9 the password is a file (POSTGRES_PASSWORD_FILE); empty it to use the drill value.
   /opt/12id/infra/scripts/deploy.sh ledger run --rm \
     -e POSTGRES_HOST=restore-pg:5432 -e POSTGRES_USER=endorser_service \
     -e POSTGRES_PASSWORD_FILE= -e POSTGRES_PASSWORD=drill bootstrap-endorser
   ```
6. **Clean up:**
   ```sh
   docker network disconnect 12id-endorser restore-pg
   docker rm -f restore-pg && docker network rm 12id-restore-drill
   ```
7. **Record the drill** (date, backup used, results) in the Phase 1 findings.

## Console restore drill (`agent-console.dump.age`)
Proves the console backup restores **and that accounts can still sign in**: password hashes live in the
dump, TOTP secrets are encrypted with `BETTER_AUTH_SECRET` (in `console.sops.env`, not in the dump).
Last run: 2026-09-15, backup `20260915T023447Z`, passed.

1. Checksum as above, then a scratch Postgres on its own network and restore:
   ```sh
   docker network create 12id-console-restore-drill
   docker run -d --name console-restore-pg --network 12id-console-restore-drill -e POSTGRES_PASSWORD=drill postgres:15-alpine
   age -d -i /opt/12id/secrets/age.key "$B/agent-console.dump.age" \
     | docker exec -i console-restore-pg pg_restore -U postgres --create --dbname=postgres
   docker exec console-restore-pg psql -U postgres -d console -tAc 'select email, role, two_factor_enabled from "user"'
   ```
2. A throwaway console on the restored copy, on `127.0.0.1:3690`, with the real `BETTER_AUTH_SECRET` from
   sops written to an env file in `/dev/shm` (deleted right after `docker run`), `DATABASE_URL` pointing at
   `console-restore-pg`, `BETTER_AUTH_URL=https://<CONSOLE_HOST>`, and dummy
   `PLATFORM_API_URL`/`CONSOLE_TOKEN`/`SMTP_URL` (no route to platform-api, no mail).
3. Sign in with a known account through `curl` on the VM (`Origin: https://<CONSOLE_HOST>`):
   `POST /api/auth/sign-in/email` → 200 `twoFactorRedirect`; `POST /api/auth/two-factor/verify-totp` with a
   wrong code → 401, with a current code → 200. Confirm the session row appeared in the **restored**
   database (`select … from session where created_at > now() - interval '15 minutes'`). Send the code on
   stdin, never on the command line.
4. Clean up: `docker rm -f console-restore-app console-restore-pg && docker network rm 12id-console-restore-drill`.

A restore under a different `BETTER_AUTH_SECRET` keeps passwords working but every TOTP enrollment fails
to decrypt: keep the secret with the backups' key material.

## Real restore (replacing the running databases)
1. Stop the consumers: `deploy.sh mediator stop mediator-1 mediator-2`.
2. Drop and recreate the affected databases in `mediator-postgres-1`, then `pg_restore` as in the drill, into the stack's own Postgres.
3. Run `infra/scripts/pg-roles.sh mediator` (or `agent`) so the restored objects belong to the service role again.
4. Start the replicas and run `check-mediator-tables.sh --after-start`, then `smoke:credo`.

Which databases must be restored together, what users see, and the commands for each stack and for a
whole VM: [disaster-recovery.md](disaster-recovery.md) (Phase 9 W4).

## Off-site copies (the backup machine, Phase 9 W2)
A machine at another site pulls `/opt/12id/backups` nightly. The VM cannot reach it, and the key it
uses can only read that one directory, so a compromised VM can neither delete the copies nor use the key.

**On the backup machine** (any Linux with `rsync` and `ssh`; it never needs `age` or any 12id key). The user is `12id-backup`
on both machines; Debian and Ubuntu already have a `backup`.
```sh
sudo useradd --system --create-home --shell /bin/bash 12id-backup
sudo -u 12id-backup install -d -m 0700 /home/12id-backup/.ssh
sudo -u 12id-backup ssh-keygen -t ed25519 -N '' -f /home/12id-backup/.ssh/12id-backup-pull -C 12id-backup-pull
sudo install -m 0755 infra/scripts/backup-pull.sh /usr/local/bin/12id-backup-pull.sh
sudo tee /etc/12id-backup-pull.env <<'EOF'
SOURCE=12id-backup@<host address>
DEST=/srv/12id-backups
SSH_KEY=/home/12id-backup/.ssh/12id-backup-pull
EOF
sudo install -d -o 12id-backup -g 12id-backup -m 0700 /srv/12id-backups
sudo cp infra/systemd/backup-machine/12id-backup-pull.{service,timer} /etc/systemd/system/
```
**On the VM**, a user that can read the backups and nothing else of 12iD (not the deploy user, who is in the docker group).
`rrsync` comes with `rsync` on Ubuntu; on Red Hat it is a package of its own. `<public key>` is the content of
`12id-backup-pull.pub`:
```sh
sudo dnf -y install rsync-rrsync acl          # Ubuntu: sudo apt install rsync acl
sudo useradd --create-home --shell /bin/bash 12id-backup
sudo install -d -m 0755 /home/12id-backup/.ssh
echo 'from="<backup machine address>",command="/usr/bin/rrsync -ro /opt/12id/backups",restrict <public key>' \
  | sudo tee /home/12id-backup/.ssh/authorized_keys
sudo chmod 0644 /home/12id-backup/.ssh/authorized_keys         # root's, so that the user cannot loosen its own limits
infra/scripts/backup-postgres.sh --readable   # once; every backup and every upgrade renews it
```
Leave out `from=` if the backup machine's address can change. On Red Hat also `sudo restorecon -R /home/12id-backup/.ssh`.

**The first pull**, on the backup machine. It asks no questions, so it must know the VM's key first. Compare the fingerprint
with the VM's own (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` there):
```sh
ssh-keyscan -t ed25519 <host address> | sudo -u 12id-backup tee /home/12id-backup/.ssh/known_hosts | ssh-keygen -lf -
sudo systemctl daemon-reload && sudo systemctl enable --now 12id-backup-pull.timer
sudo systemctl start 12id-backup-pull.service && sudo journalctl -u 12id-backup-pull.service -n 5 --no-pager
```
`backup-pull.sh` copies complete backups only, never overwrites or deletes what it already holds when the
VM rotates, verifies each `SHA256SUMS` once, keeps every backup of the last 30 days plus the first of each
of the last 12 months, and exits 2 when its newest copy is older than 26 hours.

**Somebody must notice when it stops.** Either your monitoring watches the unit (`systemctl is-failed 12id-backup-pull.service`),
or a Prometheus that reads `/srv/12id-backups/last-pull.prom` (node-exporter's textfile collector) alerts on
`backup_pull_success == 0 or backup_pull_newest_age_hours > 26 or time() - node_textfile_mtime_seconds{file=~".*last-pull.prom"} > 50000`.
The last part is for a pull that no longer runs at all.

### Drill: restore from the pulled copy with the offline key only
Neither the VM nor its age key is involved.
1. On a machine that is **not** the VM, with the offline private key on removable media:
   ```sh
   B=/srv/12id-backups/daily/$(ls /srv/12id-backups/daily | tail -1)
   (cd "$B" && sha256sum -c SHA256SUMS)
   docker run -d --name drill-pg -e POSTGRES_PASSWORD=drill postgres:15-alpine
   age -d -i /media/offline/<env>-offline-age.key "$B/agent-platform_api.dump.age" \
     | docker exec -i drill-pg pg_restore -U postgres --create --dbname=postgres
   docker exec drill-pg psql -U postgres -d platform_api -tAc 'select count(*) from tenants'
   ```
2. The same key decrypts the SOPS files (`SOPS_AGE_KEY_FILE=/media/offline/… sops -d …`), so the Askar
   store keys that open `agent_root` and `endorser` are recoverable too.
3. Record the date, the backup and the counts in the environment's findings. Last run: `19-phase-9-production-findings.md` W2.
