# Production as a rehearsal of a client's install: plan

**Status (2026-12-27):** plan, nothing installed. Nazihar agreed to the idea on 2026-12-27; the choices in "Open" are
theirs. Evidence goes in `59-production-self-host-rehearsal-findings.md`. This replaces W5 and the go-live gate of
[`18-phase-9-production.md`](18-phase-9-production.md).

## Why
Most clients will host 12iD themselves, and we serve no customer from our own production for now. So production's job is:
1. **Rehearse the client's install** on a fresh server, with our client guide (`infra/self-host.md`) and nothing else.
2. **Make that install as easy as we can**, by fixing what the rehearsal shows.
3. **Serve our demo**, so a staging deploy or test never interrupts one.

Staging stays where we test and break things.

**What was rehearsed before:** one full install, on 2026-10-27, version 0.11.0-rc.1, on our own PC, without internet and
with made-up addresses (`29-on-prem-delivery-findings.md`). Never tried: a server with a public address, public DNS,
Let's Encrypt, the pull token for all nine images, real mail, an upgrade by the guide.

## Order

| Step | What | Result |
|---|---|---|
| **S1** | Practice install with today's guide, unchanged | A list of every unclear step, manual edit and error |
| **S2** | Fix the scripts and the guide | A new platform release |
| **S3** | Wipe the VM, real install under `12id.com` | Our production |
| **S4** | Move the demo to it | Demo app and demo pages on production |
| **S5** | Upgrade once and restore once, by the guide | Proof that a client can do both |

S1 comes before S3 because three things are permanent once a wallet has used them: the agent and mediator addresses, the
genesis address with its signing key, and the ledger itself (which also has the VM's public IP written into it).

### S1: practice install
- **Release:** `v0.15.2`, from its GitHub release files, as a client gets it.
- **Addresses:** throwaway names under `try.12id.com`. Nothing permanent is spent on them, and Let's Encrypt allows only
  5 certificates a week for the same name, which repeated installs under the real names would use up.
- **Ledger:** `LEDGER_NETWORK_NAME` and `INDY_NAMESPACE` = `rehearsal`. Its keys are throwaway too, made on the Mac.
- **Images:** a client's kind of pull token (`runbooks/customer-access.md`), read access to the nine packages only. The
  October test proved this with one package.
- **Rule:** follow only `self-host.md`. Any step that needs the repo, our memory or a guess is a finding.
- **At the end:** reboot the VM and check that everything comes back by itself; record memory, CPU and disk in use. The
  sizing table was measured with staging's validators, not with the ones a client runs.

### S2: make it easier
Reading the scripts and the guide already shows these. S1 confirms, reorders or drops them; whatever else S1 finds joins
the list.

| # | Change | Why it's needed | Cost |
|---|---|---|---|
| 1 | **`host-setup.sh`**: prepares a fresh Ubuntu 24.04 (deploy user, Docker at a held version, sops, age, minisign, firewall, SSH keys only) | Guide §3 lists what the host must have but gives almost no commands, so each client works it out alone | One script to keep current. Optional: a client with its own server standards follows the list |
| 2 | **`init.sh configure`**: asks for the domain, public IP, mail and alert address, and writes the environment file | Today the client copies a template of about 25 settings and edits it by hand. Six of them are hostnames that follow from one domain | One more step in `init.sh`; editing the file still works |
| 3 | **`check` tests the network before anything permanent**: the six addresses as seen from inside a container, a test certificate from Let's Encrypt's test service, the server reaching its own public IP, and a one-line command to test the ledger ports from another machine | Today the first certificate is requested after the ledger is created and its keys handed over. A closed port or a wrong public IP shows up when the IP is already in the ledger | More time in `check`; the outside test needs a second machine |
| 4 | **`check` tests the size and the mail**: CPU, memory, Docker version, and a login to the mail server | None is tested today. A wrong mail password shows only when the first invitation doesn't arrive | Small |
| 5 | **`init.sh upgrade`**: backup, pull, the seven stacks in order, roles, verify, and the way back | Guide §12 is a loop typed by hand for seven stacks, at every release | The largest item with 6. Pays back at every release, for us too |
| 6 | **`dr-rebuild.sh` restores the validators** | It rebuilds everything except your own ledger (its header says so). A client who loses the server would do that part by hand | A restore step and a test (S5) |
| 7 | **The bundle carries client documents only** | It ships our staging and demo runbooks, with staging's address in four of them | A list of files in `release-images.yml`, and three runbooks reworded |
| 8 | **A one-page quick start** at the top of the guide, with the mail advice below | The guide is 14 sections, and the order of work is spread over §3 to §8 | Text only |

**Not proposed:** an installer with a web page, Kubernetes or Ansible. Each is one more thing for the client to run and for
us to maintain, and the scripts already do the work.

Released as the next platform version: release candidate on staging, staging's checks, then the release. The tag and the
staging deploy each need Nazihar's word.

### S3: the real install
- **Reinstall the VM's Ubuntu**, keeping the IP address, and install the S2 release with the improved guide.
- **Who:** best is someone who has never installed 12iD, while we only watch and write down where they stop.
- **Addresses:** `api`, `console`, `agent`, `mediator`, `genesis`, `vdr` and `demo` under `12id.com`. `api` to `vdr` are
  already in `infra/env/production.env`. None of the seven exists in DNS today, so nothing has to move.
- **Ledger:** network and namespace `twelveid`, as decided in 18.
- **Keys:** the offline age key, the backup genesis signing key and the custody key are made offline by Nazihar. One
  person may hold all of them here; the guide still advises clients to use three.
- **Afterwards:** `infra/env/production.env` and `infra/env/production/` (secrets encrypted) are committed.
- **Backups:** the staging VM pulls them every night. It costs nothing, the files are encrypted, and its key can only
  read them. If both VMs are at the same provider and site this is not truly off-site: fine for a demo, not for a client.

### S4: the demo
1. **The demo bank** as any client's organisation, made in the console, with the same schema, card and proof templates as
   on staging (`runbooks/reference-demo.md`).
2. **The demo backend** on the same VM: its own folder, plus one site file, `infra/env/production/caddy/demo.caddy`. Its
   memory limit is 256 MB, so it needs no larger VM.
3. **The face check** with AWS: a new AWS key for production, and the demo bank's external ID in the AWS role.
4. **The Demo app:** a new version that points to production, with production's genesis key. The addresses are build
   settings, so staging keeps a test build. **To check first:** what the app does when it is updated while it still holds a
   staging card. It must start clean, not fail.
5. **No SDK release is needed:** the app passes the genesis key itself, as a client's app does.

Everyone who has the demo today needs the new app and a new card. Staging's demo keeps running until production's has
passed the checks below.

### S5: upgrade and restore
- **Upgrade** production to the next release with `init.sh upgrade`, then go back and forward once.
- **Restore** last night's backup on a throwaway machine with the offline key only, the ledger included.
- From then on every release goes to production after staging. That second install rehearses each client's upgrade.

## Done when
- Someone completes S3 with the guide alone, without a question we had to answer from memory.
- `init.sh verify` passes, also after a reboot. No secret is visible in `docker inspect`.
- `smoke/reference-credo.ts` passes against `demo.12id.com`, and the Demo app passes sign-in, a transfer with a face
  check and the website sign-in on a phone.
- An invitation and a test alert arrive by mail.
- The upgrade and the restore of S5 passed.

iOS, the load target and the legal documents are not part of this. They come back when a customer is to be served from our
own production.

## The VM

| | |
|---|---|
| System | Ubuntu 24.04 LTS, 64-bit Intel/AMD, fresh |
| Size | 4 vCPU, 8 GB memory, 100 GB disk. Enough for the demo too |
| Network | a fixed public IP; outgoing internet; open: 22, 80, 443, 9702, 9704, 9706, 9708 |
| Access | SSH key for a user with sudo |
| Also | can be reinstalled with the same IP |

It is the minimum our guide gives a client, on purpose.

## Mail
The console can't run without a mail server. `12id.com`'s mail is at Microsoft 365. Microsoft turns password sign-in for
sending programs off by default at the end of December 2026 (an administrator can turn it back on) and will name the final
date in the second half of 2027
([Microsoft](https://techcommunity.microsoft.com/blog/exchange/updated-exchange-online-smtp-auth-basic-authentication-deprecation-timeline/4489835)).
Many clients use Microsoft 365, so the guide must say this and recommend a mail relay.
- **S1:** staging's mail account.
- **S3:** a sender on `12id.com`, through a mail relay service (recommended) or a Microsoft 365 mailbox with that sign-in
  turned back on.

## Needed from Nazihar

| When | What |
|---|---|
| S1 | The VM: its IP address, and the Mac's SSH key allowed on it |
| S1 | One DNS record: `*.try.12id.com` to that IP |
| S1 | The read-only pull token and the mail password, typed on the VM by them, never in chat |
| S2 | A yes for the release tag and for the staging deploy |
| S3 | The seven DNS records; the offline keys; the mail account; the VM reinstalled |
| S4 | The AWS key; a yes for the new Demo app; their phone |

## Open
1. **Do most clients' servers have internet?** Assumed yes. If not, S1 and S3 stay as they are and S3 is repeated with the
   offline kit on a machine without internet.
2. **Who does S3?** Recommended: someone new to 12iD.
3. **The mail sender for S3** (above).
