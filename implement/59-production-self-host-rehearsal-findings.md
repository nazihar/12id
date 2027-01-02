# Production as a rehearsal of a client's install: findings and evidence

Plan: [`58-production-self-host-rehearsal.md`](58-production-self-host-rehearsal.md).

## The VM, prepared (2026-12-29)
A new VM from the provider's Rocky Linux 9 template: 4 vCPU, 7.5 GB memory, 100 GB disk, a private address behind the
provider's NAT. Its address and login are not in this file: the repository can be public.

| | Before | After |
|---|---|---|
| System | Rocky Linux 9.3, packages of about April 2024 | 9.9, no updates left |
| Usable disk | 8.9 GB | 98 GB |
| SSH | passwords accepted, 9 failed attempts by strangers in the first 32 minutes | key only, no root |
| SELinux | enforcing | enforcing |
| Failed services after a restart | | none |
| VM firewall (firewalld) | SSH, Cockpit, DHCPv6 | unchanged |
| Provider's firewall | every port open to everyone | unchanged, the owner's step in the portal |

Outgoing internet works (GHCR, Docker's repository, Let's Encrypt), and the VM reaches its own public address on port 22.

### For the client guide and `host-setup.sh`
1. **`dnf upgrade` cut SSH off for about 5 minutes.** Once OpenSSL was replaced, the old sshd refused connections
   (`OpenSSL version mismatch`) until it was updated too. Run the upgrade detached, and do not restart meanwhile.
2. **The disk may not have grown.** This template tries to grow `/dev/sda2`; the disk is `/dev/vda`. `init.sh check` warns
   below 40 GB free, but the guide does not say what to do.
3. **SSH passwords can be on by default**, here in `50-cloud-init.conf`. sshd keeps the first value it reads, so our file
   must sort before it (`00-`).
4. **Keep one SSH session open** until a new sign-in with the key has worked.
5. **Podman is preinstalled**, Docker is not.

Commands, as root (the volume name is this template's):
```sh
growpart /dev/vda 2 && pvresize /dev/vda2
lvextend -l +100%FREE /dev/mapper/<root volume> && xfs_growfs /

printf '%s\n' 'PasswordAuthentication no' 'KbdInteractiveAuthentication no' 'PermitRootLogin no' \
  > /etc/ssh/sshd_config.d/00-12id.conf
chmod 600 /etc/ssh/sshd_config.d/00-12id.conf && restorecon /etc/ssh/sshd_config.d/00-12id.conf
sshd -t && systemctl reload sshd

hostnamectl set-hostname 12id && timedatectl set-timezone UTC
printf '%s\n' '#cloud-config' 'preserve_hostname: true' 'ssh_pwauth: false' > /etc/cloud/cloud.cfg.d/zz_12id.cfg

systemd-run --unit=12id-upgrade dnf -y upgrade --refresh      # then: systemctl show 12id-upgrade -p Result
systemctl reboot
```

## S1: the practice install (2026-12-29)
**0.15.2 runs on Rocky Linux 9.9, without internet, and `init.sh verify` passes, also after a restart.** The guide alone
was not enough: it took four workarounds (1, 2, 4, 5) and one key made another way (3).

Setup: SELinux enforcing, firewalld on, the offline kit (signed with a throwaway key), outgoing traffic blocked for the
host and the containers except mail submission, DNS and time, own certificate files, own ledger on the private address.

### Would stop a closed Red Hat bank
1. **A private ledger address is refused.** `ledger new` creates the ledger, then stops: "genesis advertises a private
   client address - phones could not reach the ledger" (`snapshot-genesis.sh`). Workaround: `ALLOW_PRIVATE_CLIENT_IP=1`,
   documented only in a code comment.
2. **firewalld does not close the ledger ports.** Docker publishes 9702 to 9708 on 0.0.0.0 past it. Workaround: a DROP rule
   in the `DOCKER-USER` chain and a systemd unit that restores it at boot. `LEDGER_CLIENT_BIND` exists in
   `compose.ledger-nodes.yml`, is not in the template, and was not tried.
3. **Keys from a current `age` are rejected.** 1.4 makes post-quantum `age1pq1…` keys by default; `init.sh keys` accepts
   only the classic ones and the kit carries 1.2.1. Workaround: `age-keygen -pq=false`.
4. **`deploy` stops at "unhealthy: monitoring-cadvisor-1".** The image's health check asks `localhost`, which Red Hat's
   `/etc/hosts` also maps to `::1`; cAdvisor listens on 127.0.0.1 only. Workaround: a health check on 127.0.0.1 in the
   environment's overlay.
5. **The mail password blocks unrelated steps.** `secrets` stops at `SMTP_URL` before it creates the monitoring secrets, so
   running `postgres` meanwhile fails with "missing …/monitoring.sops.env". A client who follows `init.sh all` only waits.

### The guide and the settings
6. Host commands are Ubuntu's only. Red Hat needs Docker's rhel repository, `dnf versionlock`,
   `systemctl enable --now docker`, the docker group with a new sign-in, and `firewall-cmd`.
7. The order of §3, §4 and §7 is unclear: `check` fails on sops, age and minisign until the kit is loaded.
8. `BIOMETRIC_AWS_REGION` is required even without AWS; `ENDORSER_ALIAS` has no hint.
9. `LEDGER_CLIENT_TARGETS` is described as "an existing network only", but a closed ledger of your own needs it, together
   with `LEDGER_CLIENT_IPS`.
10. `EDGE_RATE_LIMIT_EXEMPT` needs the gateway address of hairpinned traffic; the guide does not say how to find it.
11. The mail hint says to encode the password; the `@` in the user name needs it too (`%40`).
12. Without `ENV`, `set-secret.sh`, `deploy.sh` and `backup-postgres.sh` assume staging, `init.sh` production.
13. Containers run unconfined by SELinux (`spc_t`), Docker's default. The guide says nothing; an auditor may ask.

### Public today, internal by the plan
14. The console's sign-in page and the whole `/v1` API answer from the internet (401 without a key). `/admin` and
    `/internal` on the API, and `/metrics` on the API and the agent, give 404.

### Building the kit (our side)
15. On an Apple Silicon Mac skopeo crashes under x86 emulation; run natively, the kit's tool images would be arm64 and
    useless to the client. It needed a wrapper. 16 minutes, 4.8 GB.

### What worked

| Test | Result |
|---|---|
| Kit | `verify` 14 s, `load` 55 s, digests unchanged, all without internet |
| Ceremony, custody hand-over, the seed through the pipe | as the guide says |
| Second `init.sh all` | 12 s, nothing changed |
| Restart | SSH after 33 s, API after 58 s, `verify` passes; the internet block and the closed ledger ports came back |
| Backup | 8 s, 18 files; each decrypts with the offline key alone. Not restored into a database |
| SELinux | no denial from 12iD |
| Ports from outside | 22, 80 and 443 only |
| Monitoring | 21 of 21 targets; only the constant Watchdog alert |

**At rest, no users:** memory 2.4 to 2.9 GB of 7.5; CPU about 19% of 4 vCPU, the four validators about 10% of a core each;
disk 26 to 28 GB, 4.8 of it the unpacked kit, which can go after loading. Grafana is closest to its limit, 209 to 230 of
256 MB.

**Not tested:** real mail (only the sign-in to the mail server), phones, a restore, an upgrade, load, the operator account.

## S2: the fixes, tested (2026-12-29)
On staging as `v0.16.0-rc.1` since the same day (PR 33). Tested on throwaway servers (containers with their own
systemd and Docker: Rocky Linux 9 and Ubuntu 24.04) with images built from the branch, a certificate of our own CA and a
stand-in mail server that checks passwords. They have no SELinux and no real network between them; S3 covers both.

| Test | Result |
|---|---|
| `host-setup.sh` | Rocky 9 and Ubuntu 24.04 from nothing, 25 s on Ubuntu; a second run changes nothing |
| `configure`, `check`, `all` on Rocky 9 | passes, with the console and API internal and the ledger ports inside the server |
| The quick start, step by step on Ubuntu 24.04 with the bundle as a client gets it | passes; it stops three times for a person, each time saying what to do; 85 s from the endorser to the end |
| `outside-check.sh` from another machine, on both | phones' addresses answer; console and backend API 404; no ledger or internal port open |
| Card issued, proved, suspended, reinstated, revoked, erased (`smoke/revocation-credo.ts`) | 15 of 15 |
| The patched ledger reader against the ledger itself | same accumulators and deltas for 4 times and 3 periods; a time that is no number gives 400 |
| `init.sh upgrade` to a next version, then back | 77 s and 72 s, `verify` passes after each |
| `dr-rebuild.sh all` on a fresh server, from one backup and the offline key | 2 min 13 s, own ledger included; same counts; a new ledger write reaches consensus |
| `infra/ci/edge-access.sh` (runs in CI now) | who gets in, forged `X-Forwarded-For`, behind a balancer, limits per phone |
| Android SDK | unit tests and public API check pass; on a phone: below |
| iOS SDK | the same change with its tests; compiled and tested by CI on PR 33 only, not on a phone |

**Found by these tests and fixed:**
1. The first organisation could fail with "NYM not found on the ledger": the agent read it back 8 ms after writing, from a
   validator that was a moment behind. A second try worked. It now waits up to 5 s.
2. `check` said "not found by name" when Docker could not run a container at all. It now says so.
3. Red Hat's `sudo` leaves out `/usr/local/bin`, where sops, age and minisign are: the scripts and the sign-in now add it.
4. With 4 GB of free disk `check` only warned. The disk filled while the new ledger started, and the validators never
   agreed again, also after a restart: the install had to begin anew. Below 15 GB `check` now fails.
5. `endorser` without a seed printed a program error; it now says what the trustee must do.

**Answers to the findings of S1:** 6 to 14 are fixed in the scripts or answered in the guide; 15 (the kit on an Apple Silicon
Mac) is fixed for the tool images, the rest of `offline-kit.sh build` still needs GNU tools there.

**Not tested:** a real load balancer, Let's Encrypt through `check`, the offline kit with this version,
`LEDGER_READS=ports` on a new install (staging ran it until the phone test).

## The Android SDK 0.7.0 on a phone (2026-12-29)
Xiaomi 11 Lite NE, Android 14, on Wi-Fi, against staging with `v0.16.0-rc.1` and `LEDGER_READS=https`.

| Test | Result |
|---|---|
| `smoke/sdk-android.ts` | all steps: cards, proofs, app closed and pushed, suspended and reinstated, restart, recovery after a wipe |
| How the ledger was read | the SDK's log says "Reading the ledger over HTTPS" at every start, 50 reads answered, no pool opened. 1,615 samples of the phone's connections, about 1.5 per second: none to 9702, 9704, 9706 or 9708. With SDK 0.6.x the same sampling showed all four |
| `smoke/sdk-android-dropped.ts` | steps 3 to 12, steps 4, 5 and 11 after the change to the test below |
| Ledger away when a card arrives (step 11) | the card is kept aside, not stored, and stored after the ledger is back and the app is reopened |
| Staging's full checks (`smoke-staging`, all) after the switch | all seven pass |

**The test tool was wrong in two places, not the SDK:**
1. "Connection breaks after sending" hung up 50 ms after writing. The Wi-Fi took up to 0.5 s that day, so the message
   never arrived and step 4 failed. It now waits for the agent's answer and loses that.
2. "Ledger away" only replaced the pool, so with HTTPS the ledger stayed reachable. It now replaces whichever way the
   app reads.

**Not run:** `smoke/sdk-android-refused.ts`, which needs a staging deploy with a low request limit. That a refused or
failed ledger read (429, 5xx) counts as "ledger unreachable" is covered by unit tests only. Also not run: a card type from
before revocation existed, and a network that really blocks the ledger's ports.

## S3: the real install (2026-12-30)
**Production runs 0.16.0 on `12id.com`**, installed by the guide, one explained step at a time with Nazihar. Every step of
`init.sh` passed without a repair. Fresh Rocky Linux 9.9, 4 vCPU, 7.5 GB, own ledger `onetwoid`, Let's Encrypt, a pull token,
mail through Gmail.

| Check | Result |
|---|---|
| `init.sh verify` | all ok, a ledger write included |
| `outside-check.sh` from a phone's hotspot | all as it should be: wallets reach what they need; console, backend API, ledger and internal ports closed |
| The console from outside with forged addresses (`X-Forwarded-For` and two more headers) | 404 each time |
| Services | 27 containers healthy, 21 of 21 monitoring targets up, only `Watchdog` fires |
| Resources, all running | 2.9 of 7.5 GB memory, 19 of 98 GB disk |
| First operator | signed in, second factor on |
| Backup | 19 files, 0.6 MB, 7 s |
| Off-site copy | staging pulls twice a day; its key was refused a shell, a command, sftp, a tunnel, writing, deleting and every other path |
| Restore drill | 10 of 10 databases, row counts equal to the running system except for what came after the backup |

| Step | Time |
|---|---|
| Updates and restart of the fresh system | 16 min |
| `host-setup.sh` | 66 s |
| 21 images, 10 GB | about 4.5 min |
| Ledger, certificates, databases | about 2 min |
| All services, timers, `verify` | 2 min |
| From the first change to the end of `init.sh all`, with all waiting for answers | 3 h 28 min |

**Not done:** opening the restored endorser store (the runbook's command wants the trustee seed on such a ledger), a rebuild
with the offline key alone (S5), sending a test alert and an invitation by mail, `check` with port 443 blocked. The rehearsal
"without internet, with three exceptions" was not repeated: this server had open outgoing internet.

### What the install showed
37 places in the guide and the scripts, all found with 0.16.0; these are the ones that matter:

| Found | Now |
|---|---|
| `backup-pull.sh` copied nothing from Red Hat 9: its `rrsync` refuses the path `/` | `.` instead; tested on staging against production |
| `check` lets in the gateway through which the server reaches itself, and with it the machines behind it: staging sees production's sign-in page | `check` and the guide say so. Still open on our production, on purpose: S6 makes the console public |
| Password sign-in stays on, and strangers try within 30 seconds | `--ssh-keys-only` is in the quick start; without it the script warns. It no longer loosens "no root" |
| A second `host-setup.sh` restarts Docker, and all of 12iD | only if a firewall rule changed |
| The copies' key sat on the deploy user, who is in the docker group; an upgrade took a separate user's permission away | own user `12id-backup`, permission renewed by every backup and upgrade |
| The trustee's key had to be mounted on the server | the seed is piped over SSH from the holder's computer |
| Nothing on how many copies of the keys, or on keeping keys and seed files apart | in the guide and at the custody stop, with a check for all files |
| The bundle had no checksum | the release has `12id-X.Y.Z.sha256` |
| Grafana fetched plugin updates from the internet at every start | switched off |
| Optional AWS questions came before the mail password; "No" was remembered without a word | required first, and it says so |
| Disk, updates, clock, token expiry, a changing office address, what "healthy" looks like | in the guide |

Tested on throwaway Rocky 9.9 and Ubuntu 24.04 machines before the merge: `host-setup.sh` twice and with a rule removed, the
off-site copies by the runbook in both directions, `configure`, `secrets`, the custody check, Grafana without plugin installs. Not
tested there: SELinux, a reboot, a real mail sign-in.

The rest were single sentences in the guide or in a script's output. Not changed: the pull still tells nobody when it fails
unless the client's monitoring watches it; the runbook says how. Our own staging does not watch it yet.

## S6: the console made public (2026-12-31)
`INTERNAL_NETWORKS` emptied, the edge restarted, `init.sh verify` passes. From the internet: the console's sign-in page 200, the
backend API 401 without a key, the operator and service APIs 404, ledger and internal ports closed. Sign-up is refused, one
operator exists, with its second factor. The night before, the first unattended backup reached staging and matched production's.

## S4: the demo on production (2026-12-31)

Demo Corp was made in the console as any client's organisation, with the same schema, card and proof templates as on
staging. The website says Demo Corp; the Demo app keeps Jubilee, on purpose.

- **Website:** `https://demo.12id.com`, 8 pages, 14 of 14 webhooks answered 200. `reference-credo.ts` passes from inside:
  card in 16 s, transfer in 5 s.
- **Face check:** its own AWS user that can only open Demo Corp's role. AWS refuses the role without the external ID. The
  console's connection test passes; the settings and the four rules are the same as on staging.
- **Demo app 21**, a signed build of `ed2e2b0`, installed over version 20 as an update: it opened at sign-in, deleted the
  staging wallet and made a new one. Staging saw no request from it.

| On the phone | Result | Face check |
|---|---|---|
| Card | issued | passed on attempt 1 |
| Transfer of 1,000 | approved in 2.6 s | not asked |
| Transfer of 5,000 | approved in 13 s, mostly the face check | passed on attempt 1 |

All 17 webhooks of that test were answered 200 the first time, and no service logged an error.

Not tested on production: the website's sign-in, `/staff`, `/atm` and `/shop` with the app.

## S5: the restore, on a throwaway machine (2026-12-31)

A Rocky Linux 9.9 machine (a container with its own Docker on the Windows laptop), bundle 0.16.0, all images fetched
beforehand, then no network at all. Only one encrypted backup from staging and the offline key, which Nazihar put in.

| Run | Backup | Time | Result |
|---|---|---|---|
| 1, 0.16.0's script by hand | last night's, before Demo Corp | just under 4 min | 10 databases, 4 validators, a ledger write, the same endorser DID and genesis |
| 2, the same | an extra one with Demo Corp | about 4 min | 28 row counts equal production's, ledger 116 entries, tails file complete |
| 3, the fixed script, `REHEARSAL=1` | the same | about 90 s | the same; `init.sh verify` passes, only the mail sign-in warns |

**Demo Corp's keys work on the copy:** a restored card was suspended and reinstated; a new Credo wallet got a card, answered
two proof requests, and the card was revoked.

**Found and fixed on the branch:**
1. **After a restore no revocable card could be issued.** The restore retires the active registries, and nothing made new ones
   until the definition was published again. agent-service now does it at its start (active 17 s after the start) and when
   an offer is refused (accepted 9 s later). While it generates one it answers nothing for up to 4.6 s.
2. `REHEARSAL=1` needed the internet: containers did not know the names or trust the certificate. It now also refuses to run
   where the real host answers.
3. An `EDGE_CA_FILE` that only root can read passed `check`, and the first service that needs it failed.
4. A failed job's reason was only in `docker logs`; `dr-rebuild.sh` shows it now.
5. The pull token was only on the server that is lost. The guide says to keep it with the offline key, and `init.sh images`
   fetches everything beforehand.
6. The write probe measured with the wall clock, and once reported a negative duration.

**Not tested:** `all` in one go with the fixed script (its steps were run one by one), `init.sh images`, the fixes in a built
image (the sources were mounted), a console sign-in on the copy, and what needs the outside: the face check, webhooks, mail,
a real phone.

## S5: the upgrade, back and forward (2027-01-02)
Production from 0.16.0 to 0.16.1 by section 12 of the guide, then back to 0.16.0 and forward again, each asked for by Nazihar.
Every 2 s the mediator, the API and the demo were asked from outside.

| | Upgrade | Back to 0.16.0 | Forward again |
|---|---|---|---|
| Time | 3 min 13 s (69 s of it fetching images) | 2 min 12 s | 2 min |
| Mediator away | 15 s | 15 s | 21 s, then 2 s |
| API health failing | 16 s, then 8 s | 16 s, then 10 s | 16 s, 8 s, 2 s |
| Demo website away | no failure seen | no failure seen | 2 s |

After each: `verify` passes, every service runs that release's digests, none restarted by itself, all row counts unchanged. Only
the ledger grew, by the 5 write tests. It ended on 0.16.1. Neither direction moved a file away.

**Before it, on staging (0.16.1-rc.1):** the seven checks pass. 8 messages that are too large or faulty, sent through the public
address, each closed only their own connection; both mediators kept running. Production was not sent any.

**Found:**
1. **Both mediators were away at once.** Compose stops every container it will replace before it starts the first new one, so the
   start order does not help. `deploy.sh` now replaces one, waits until the edge uses it again, then the other. Tried with
   stand-in services behind the same Caddy settings: 1 of 9 requests failed the old way (5 s), none of 204 the new. It adds 35 s.
2. The release had no notes, though the guide says to read them: `infra/release-notes.md`, in the bundle and on the release.
   A release without a section there is refused.
3. The guide did not say what is away or for how long, nor that a lost SSH connection ends the upgrade: a table, and `tmux`.
4. On 0.16.0 the backup user can read none of the backups, also those made before. Upgrading again repairs it. Only
   this way back has it; the release notes say so.
5. `upgrade` shows each fetched stack and the names of the changed files.


## 0.16.2 on staging and production (2027-01-02)
The one-by-one replacement with the real mediators. All seven staging checks pass on 0.16.2-rc.1; production's upgrade took
4 min 2 s, `verify` passes, all row counts are unchanged. Asked once a second from outside:

| | Staging | Production |
|---|---|---|
| Mediator | 1 of 3,444 requests failed | 1 of 261 |
| An open WebSocket | cut twice, back in 0.3 s and 0.8 s | cut three times, back in 0.3 s, 0.6 s and 1.1 s |
| API health | not measured | failing 17 s, then 9 s, then 1 s |
| Demo website | not measured | 1 of 261 |

The single failures are the edge's own restart. The WebSocket was a test program's, not a phone's.

**Open, small:** a mediator does not react to the stop signal (Node is process 1, without an init process), so Docker kills it
after 10 s. That makes an upgrade about 20 s longer and cuts connections instead of closing them. `init: true` in
`compose.mediator.yml` would probably shorten it; not tried.
