# Production as a rehearsal of a client's install: plan

**Status (2026-12-30):** S3 is done: production runs 0.16.0 on `12id.com`. The 37 places where the guide or the scripts fell short are fixed on the branch for the next release. Next: S4.
S1 is done and S2 is built and tested on throwaway servers (`59-production-self-host-rehearsal-findings.md`), `v0.16.0-rc.1` on staging since 2026-12-29. The Android SDK 0.7.0 passed on a phone, reading the ledger over HTTPS, the same day. Both were released on 2026-12-29: platform `v0.16.0` and SDK `sdk-android-v0.7.0`. The iOS SDK is not released yet. Nazihar agreed to the idea on 2026-12-27; the choices in "Open" are
theirs. Evidence goes in `59-production-self-host-rehearsal-findings.md`. This replaces W5 and the go-live gate of
[`18-phase-9-production.md`](18-phase-9-production.md).

## Why
Most clients will host 12iD themselves, and we serve no customer from our own production for now. So production's job is:
1. **Rehearse the client's install** on a fresh server, with our client guide (`infra/self-host.md`) and nothing else.
2. **Make that install as easy as we can**, by fixing what the rehearsal shows.
3. **Serve our demo**, so a staging deploy or test never interrupts one.

Staging stays where we test and break things.

**What the banks ask for (Nazihar, 2026-12-27)**, and `business/rfp-requirements-bank.md` says the same:
- Red Hat instead of Ubuntu;
- the console and everything internal closed to the outside; only what a customer's phone needs is public (ADM-02, ARC-10);
- possibly servers without internet (DEP-02, DEP-03). Not known yet, so we rehearse this stricter case.

**What was rehearsed before:** one full install, on 2026-10-27, version 0.11.0-rc.1, on our own PC, without internet and
with made-up addresses, on Ubuntu (`29-on-prem-delivery-findings.md`). Never tried: Red Hat, a server with a public
address, a closed console, phones without the ledger ports, real mail, an upgrade by the guide.

## Order

| Step | What | Result |
|---|---|---|
| **S1** | Practice install with today's guide, unchanged | A list of every unclear step, manual edit and error |
| **S2** | Fix the scripts and the guide; close the internal parts; phones read the ledger over HTTPS | A new platform release and a new Android SDK |
| **S3** | Wipe the VM, real install under `12id.com` | Our production |
| **S4** | Move the demo to it | Demo app and demo pages on production |
| **S5** | Upgrade once and restore once, by the guide | Proof that a client can do both |
| **S6** | Open our own console to the internet | The console can be shown anywhere |

S1 comes before S3 because three things are permanent once a wallet has used them: the agent and mediator addresses, the
genesis address with its signing key, and the ledger itself. The validators' addresses are written into the ledger too, so
whether the ledger is private must be settled before S3, not after.

## What is public and what is not

| | Public | Internal only |
|---|---|---|
| **Message relay** (`mediator`) | all of what is served today | |
| **Agent** (`agent`) | messages from phones, revocation files | |
| **Ledger files and reads** (`genesis`, `vdr`) | read only | |
| **API** (`api`) | `/v1/ledger` and `/v1/wallet/*`, all that the SDK calls | everything else: the bank's backend uses it |
| **Console** | | all of it |
| **Ledger ports** (9702 to 9708) | | all four |
| **SSH, Grafana, databases** | | already internal, SSH by the firewall |

**What today's build does instead** (read in the code, 2026-12-27):
1. **The console and the whole `/v1` API are public.** The edge serves both to anyone; sign-in and API keys protect them.
2. **Phones need the ledger ports.** Both SDKs open the ledger directly (`LedgerService.kt`, `IndyLedgerService.swift`). The
   platform tells them the HTTPS address (`vdrProxyUrl`), but neither SDK uses it. With the ports closed a phone cannot
   read a card's definition, so it cannot take a card or prove anything.
3. **Behind a bank's load balancer every phone has one address.** The edge's per-address limits count the address that
   connects (`remote_host`), so all customers together would share one phone's allowance.

## The steps

### S1: practice install
- **Release:** `v0.15.2`, from its GitHub release files, as a client gets it.
- **System:** RHEL 9 with SELinux enforcing and firewalld on, as a bank runs it.
- **Without internet:** the offline kit, with outgoing connections blocked. Docker's own packages are installed before the
  block, as from a bank's mirror; the kit does not carry them. Mail stays allowed: it stands in for the bank's own mail
  server.
- **Addresses and certificate:** throwaway names under `try.12id.com`, with a certificate made elsewhere and copied in
  (`EDGE_TLS=files`). Let's Encrypt on the server needs internet.
- **Closed:** firewall open on 80 and 443 only, SSH for us. The ledger is told to use the server's internal address.
- **Ledger:** `LEDGER_NETWORK_NAME` and `INDY_NAMESPACE` = `rehearsal`. Its keys are throwaway too, made on the Mac.
- **Phones are not tested here:** with the ledger ports closed they cannot work before S2. The server checks are.
- **Rule:** follow only `self-host.md`. Any step that needs the repo, our memory or a guess is a finding.
- **At the end:** reboot the VM and check that everything comes back by itself; record memory, CPU and disk in use. The
  sizing table was measured with staging's validators, not with the ones a client runs.

### S2: make it easier
Reading the scripts and the guide already shows these. S1 confirms, reorders or drops them; whatever else S1 finds joins
the list. A, B and C are what the banks ask for; without them an install does not meet their rules.

| # | Change | Why it's needed | Cost |
|---|---|---|---|
| A | **Red Hat support:** tested on RHEL 9; the guide gives its commands next to Ubuntu's | The guide's package names and tools are Ubuntu's. Nothing in `infra/` mentions SELinux or firewalld; what they break shows in S1 | Two systems to test at each larger change. One set of scripts, not two |
| B | **`INTERNAL_NETWORKS`**, one setting: the console and the internal part of the API answer only to these networks | See 1 above. The bank's firewall alone cannot do it for the API, where public and internal paths share one hostname | A few lines in the edge's configuration and a check in `verify`. Unset, it works as today, so staging does not change |
| B2 | **The real phone address behind a load balancer:** the edge trusts the balancer's header, for named balancers only | See 3 above | One more setting |
| C | **The SDK reads the ledger over HTTPS** when the platform says so; Android now, iOS with its first release | See 2 above. The other way is to open four unusual ports to the internet through the bank's DMZ, which ARC-10 rules out | One method in each SDK and a release; apps in use need the update. Studied in `6-phase-1-findings.md` W10 |

**How C is built:**
- **`LEDGER_READS`**: `https` for new installs, `ports` when it is missing, so staging and older SDKs keep working. The
  platform tells the phone (`reads` in `/v1/ledger`). The validators then listen on an address that only exists inside the
  server.
- **Trust:** over the ports the phone checks the validators' signatures on each answer. Over HTTPS it trusts the bank's
  server, as it does for the rest. The verifier always reads the ledger itself, so a false answer can make a phone fail
  but cannot make a false proof pass.
- **Revocation:** a proof asks about a given time and the ledger reader answered for "now" only. It has a small patch
  (`infra/build/vdr-proxy/patch/`), to be kept when we take a newer version of it.

**Making it easier:**

| # | Change | Why it's needed | Cost |
|---|---|---|---|
| 1 | **`host-setup.sh`**: prepares a fresh RHEL 9 or Ubuntu 24.04 (deploy user, Docker at a held version, sops, age, minisign, firewall, SSH keys only) | Guide §3 lists what the host must have but gives almost no commands, so each client works it out alone | One script to keep current. Optional: a client with its own server standards follows the list |
| 2 | **`init.sh configure`**: asks for the domain, public IP, mail and alert address, and writes the environment file | Today the client copies a template of about 25 settings and edits it by hand. Six of them are hostnames that follow from one domain | One more step in `init.sh`; editing the file still works |
| 3 | **`check` tests the network before anything permanent**: the six addresses as seen from inside a container, the server reaching its own address, a test certificate where Let's Encrypt is used, and commands to run from outside that show what is open and what is closed | Today the edge first starts after the ledger is created and its keys handed over. A wrong address shows up when it is already in the ledger | More time in `check`; the outside test needs a second machine |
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
- **Reinstall the VM**, keeping the IP address, and install the S2 release with the improved guide.
- **Who:** Claude, by the guide alone, one step at a time (Nazihar, 2026-12-30). Before each step it says in plain words
  what the step does and why, and waits for Nazihar's yes, so that they learn what the guide does. Every place where the
  guide is unclear is written down. Someone new to 12iD would find more; that is left to the first client.
- **Without internet, with three exceptions** in the firewall: mail, as in S1, and two because it also serves the demo,
  Let's Encrypt for the certificates and AWS for the face check. A closed-off bank brings its own certificate and uses Prism.
- **Console:** reachable only from the office Wi-Fi's public address, in `INTERNAL_NETWORKS` (Nazihar, 2026-12-30: so that
  their phone can use it too). It needs no VPN. If the internet provider changes the address, the console stops answering
  until the new one is set over SSH. The address stays out of the repository.
- **Addresses:** `api`, `console`, `agent`, `mediator`, `genesis`, `vdr` and `demo` under `12id.com`. `api` to `vdr` are
  already in `infra/env/production.env`.
- **Ledger:** network and namespace `onetwoid`, as the product is called (Nazihar, 2026-12-30). Staging keeps `twelveid:staging`.
- **Keys:** the offline age key, the backup genesis signing key and the custody key are made offline by Nazihar. One
  person may hold all of them here; the guide still advises clients to use three.
- **Afterwards:** `infra/env/production.env` is committed without the server's address, `INTERNAL_NETWORKS` and the mail accounts. The
  encrypted secrets are not: the repository is public, and every backup holds them.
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
5. **It needs the new Android SDK** (C), and passes production's genesis key itself, as a client's app does.

Everyone who has the demo today needs the new app and a new card. Staging's demo keeps running until production's has
passed the checks below.

### S5: upgrade and restore
- **Upgrade** production to the next release with `init.sh upgrade`, then go back and forward once.
- **Restore** last night's backup on a throwaway machine with the offline key only, the ledger included.
- From then on every release goes to production after staging. That second install rehearses each client's upgrade.

### S6: open the console, for demonstrations
After S5 our own console becomes public (Nazihar, 2026-12-30), so that it can be shown anywhere. A client's install keeps
it closed; the guide does not change.
- **How:** `INTERNAL_NETWORKS` empty, then `outside-check.sh --console-open`. No new code. It opens the backend part of
  the API as well, which then relies on its API keys, as on staging today.
- **What protects it then:** no sign-up, a password and a second factor, a lock after wrong tries.
- **Before opening:** S5 has passed with the console closed; only accounts that are needed exist, each with its second
  factor set; demonstrations use an account of the demo bank, never an operator's.
- **Back:** put the office address in again; one setting and a restart of the edge.

## Done when
- S3 is completed with the guide alone, without a step that had to come from memory.
- `init.sh verify` passes, also after a reboot. No secret is visible in `docker inspect`.
- From outside, the console, the internal API and the ledger ports do not answer; from inside they do (checked before S6).
- `smoke/reference-credo.ts` passes against `demo.12id.com`, run from inside (its test wallet uses the ledger ports), and the Demo app passes sign-in, a transfer with a face
  check and the website sign-in on a phone.
- An invitation and a test alert arrive by mail.
- The upgrade and the restore of S5 passed.

iOS, the load target and the legal documents are not part of this. They come back when a customer is to be served from our
own production.

## The VM

| | |
|---|---|
| System | RHEL 9, 64-bit Intel/AMD, fresh. Rocky Linux 9 if the Red Hat licence is a problem: it is built to match RHEL |
| Size | 4 vCPU, 8 GB memory, 100 GB disk. Enough for the demo too |
| Network | a fixed public IP. Open from outside: 80 and 443; 22 for us only. **The ledger ports stay closed** |
| Outgoing | allowed while preparing the server, then blocked as in S1 and S3 |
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
- **S3:** a Gmail account with an app password of its own, not staging's (Nazihar, 2026-12-30). Invitations therefore come
  from a Gmail address. The sender can be changed later with one setting and one secret.

## Needed from Nazihar

| When | What |
|---|---|
| S1 | The VM: its IP address, and the Mac's SSH key allowed on it |
| S1 | One DNS record: `*.try.12id.com` to that IP, and one for its certificate |
| S1 | The mail password, typed on the VM by them, never in chat |
| S2 | A yes for the platform tag, the staging deploy and the Android SDK release; their phone for its test |
| S3 | The offline kit signed with their release key |
| S3 | The seven DNS records; the offline keys; the mail account; the VM reinstalled |
| S4 | The AWS key; a yes for the new Demo app; their phone |

## Open
1. **Docker or Podman?** Our scripts need Docker, and its maker supports RHEL 9. Red Hat ships Podman instead, and a bank
   may allow only that. Worth asking the banks now: Podman would be separate work and is not in this plan.
2. **Do the banks' servers have internet?** Not known. The plan covers the case without; with internet the pull token
   replaces the kit, and that way is then tested once before the first such client.
