# Running 12iD on your own servers

This guide is for the team that installs and runs a 12iD release on its organisation's own servers. It
ships in the release bundle next to the scripts it names. Paths are relative to `/opt/12id`.

What you receive from 12iD:
- **the release bundle** `12id-bundle-X.Y.Z.tar.gz`: the compose files, the scripts, the runbooks and this guide;
- **`release-X.Y.Z.env`**: which images the release runs, each pinned by digest;
- **`12id-X.Y.Z.sha256`**: the checksums of those two files;
- **the images**, either through a **pull token** for 12iD's registry, or as a signed **offline kit** for a
  host without internet;
- **12iD's release public key**, separately from the kit, to check the kit.

## Quick start

One server. Every step can be run again. The numbers in brackets are the
sections below.

**Have ready:**
- a server: Red Hat Enterprise Linux 9 (or Rocky, AlmaLinux) or Ubuntu 24.04, x86-64, 4 vCPU, 8 GB memory, 100 GB disk [2, 3];
- six names under one domain, for example `id.example.com`: `console`, `api`, `agent`, `mediator`, `genesis` and `vdr`,
  all leading to the server, or to the firewall or load balancer in front of it [5];
- a certificate for the six names, or port 80 open to the internet for Let's Encrypt [5];
- a mail server that takes the console's mail [13];
- **an offline age key**, made on a computer that stays offline: `age-keygen -o offline.key` (age 1.3 or newer:
  add `-pq=false`). Only its public half, `age1…`, goes to the server [6].

**1. Prepare the server.** It has all its updates and uses its whole disk, its clock is right, and you sign in with an SSH
key [3]. Copy the bundle, `release-X.Y.Z.env` and `12id-X.Y.Z.sha256` to it, sign in with a user that has sudo, then:
```sh
sha256sum -c 12id-X.Y.Z.sha256                         # and compare the file with the checksums 12iD told you
sudo mkdir -p /opt/12id && sudo tar xzf 12id-bundle-X.Y.Z.tar.gz -C /opt/12id
sudo cp release-X.Y.Z.env /opt/12id/infra/compose/release.env
sudo bash /opt/12id/infra/scripts/host-setup.sh --ssh-keys-only   # with the offline kit also: --kit /path/to/kit
sudo -iu 12id                                          # the user it made; the rest runs as this user
cd /opt/12id
```
**2. Get the images** (21, about 10 GB on disk) [4]: `docker login ghcr.io -u <account>` with the pull token, or
`infra/scripts/offline-kit.sh load /path/to/kit`.

**3. Your own certificate**, if you use one: `fullchain.pem` and `privkey.pem` into `/opt/12id/tls` [5].

**4. Answer the questions, then check.** `ENV` is your name for this installation:
```sh
ENV=prod infra/scripts/init.sh configure
infra/scripts/init.sh check                            # repeat until nothing says FAIL
```
**5. Install.** It stops where a person must act, and says what to do and how to continue [7]:
```sh
infra/scripts/init.sh all --ledger new --offline-recipient age1…
```
**6. Look at it from outside.** At the end it prints a command for a computer outside your network. It shows that phones
reach what they need and that the console, the ledger's ports and the rest are closed.

**7. The first operator** [8]:
```sh
infra/scripts/init.sh operator --email you@example.com --name 'Your Name'
```
**8. Before real users:** a second machine that fetches the backups, and one restore from them [11]; the offline keys and
the custody files in two places, none of them this server [6].

**How long it takes** (measured, 4 vCPU): updating a fresh system 15 minutes, the images 5, everything else about 10, plus
the time you need for the answers, the custody files and the first sign-in.

## 1. What runs

One host runs everything, in Docker Compose stacks:

| Stack | Services | Reached from |
|---|---|---|
| `edge` | Caddy (TLS for every hostname, per-address limits, who may reach what), `indy-vdr-proxy` | the internet: 443 (80 for Let's Encrypt and the redirect) |
| `mediator` | the DIDComm mediator (two replicas), its Postgres and Valkey | phones, through the edge |
| `agent` | agent-service (the organisations' issuing and verifying agents), endorser-service, the agents' Postgres | phones and the mediator, through the edge |
| `platform` | platform-api | phones (their part) and your backends (`INTERNAL_NETWORKS`), through the edge |
| `biometric` | biometric-service (the optional face check) | platform-api only |
| `console` | the operator console and the organisations' portal | staff browsers (`INTERNAL_NETWORKS`), through the edge |
| `monitoring` | Prometheus, Alertmanager, Grafana, exporters | an SSH tunnel only |
| `ledger-nodes` | four Indy validators (only with your own ledger network) | the edge and the agents, inside the host |

Six hostnames, each with a DNS record to the host:

| Setting | Serves | Who needs it |
|---|---|---|
| `API_HOST` | platform-api | phones: `/v1/ledger`, `/v1/wallet/*`, `/v1/health`. Everything else: your backends |
| `CONSOLE_HOST` | the console | staff only |
| `AGENT_HOST` | the agents' DIDComm endpoint | phones. Written into every wallet: choose it once |
| `MEDIATOR_HOST` | the mediator | phones. Written into every wallet: choose it once |
| `GENESIS_HOST` | the signed ledger genesis files | phones; every app fetches from it: choose it once |
| `VDR_HOST` | ledger reads over HTTPS | phones |

**What is public and what is not.** The wallet lives on the phone, so "on premises" still means that phones reach
`MEDIATOR_HOST`, `AGENT_HOST`, `API_HOST`, `GENESIS_HOST` and `VDR_HOST` on 443, from the internet or from your VPN.
Nothing else has to be reachable from outside:

- **`INTERNAL_NETWORKS`** names your own networks (`10.20.0.0/16 192.0.2.7/32`). Only they get the console and the part of
  the API that your backends use; everyone else gets 404, as if it did not exist. Put the backends that call the API in it.
  Empty, the console and the whole API answer everyone, protected by sign-in and API keys only.
  `init.sh check` adds the address from which the server's own requests to `PUBLIC_IP` arrive, because monitoring needs the
  console. **If that is a gateway**, other machines behind it reach the console's sign-in page as well: `check` says so.
  **If an address in it changes** (an office line without a fixed address), the console answers 404 from there. Over SSH:
  change `INTERNAL_NETWORKS` in `infra/env/<env>.env`, then `infra/scripts/deploy.sh edge up -d --force-recreate caddy`.
- **Behind a load balancer or a web application firewall that ends TLS**, name its addresses in `EDGE_TRUSTED_PROXIES`.
  It must send HTTPS to the server and put the visitor's address into `X-Forwarded-For`. Otherwise all visitors seem to
  come from it: it would open the console to all or to nobody, and all phones would share one address's limits. One that
  only passes connections on must keep their source address.
- **The ledger's ports** stay inside the server with `LEDGER_READS=https`, the default of `init.sh configure`: phones read
  the ledger through `VDR_HOST`. This needs the Android SDK 0.7.0 or the iOS SDK 0.1.0, or newer. `LEDGER_READS=ports` is
  the older way, with 9702, 9704, 9706 and 9708 open to the internet. **Decide before the first start:** the choice is
  written into the ledger. Changing later means a new genesis version (`genesis-rotation.md`).
  Over HTTPS a phone trusts your server for these answers, as it does for everything else it fetches there. Whoever checks
  a proof reads the ledger itself, so a wrong answer can make a phone's proof fail, never make a false one pass.

## 2. Sizing

Measured on 12iD's staging (`implement/19`, "Production sizing"):

| Peak load | Host |
|---|---|
| up to about 1 credential issued a second (3,600 an hour) | 4 vCPU, 8 GB RAM |
| up to about 3 a second (the agent's ceiling, about 200 a minute) | 8 vCPU, 16 GB RAM |
| more | not a bigger host: talk to 12iD |

Both rows include the four validators and monitoring. Disk: 100 GB to start; each exchange kept (90 days by
default) takes about 30 KB, and backups are kept 7 days on the host.

## 3. The host

**`host-setup.sh` prepares a fresh server**, as in the quick start: Red Hat Enterprise Linux 9 (or Rocky, AlmaLinux) or
Ubuntu 24.04. It changes only what is missing, does not update the system, and leaves SELinux as it is. If your own
standards prepare the server instead, it needs:

| | Red Hat 9 | Ubuntu 24.04 |
|---|---|---|
| Docker Engine 28 or newer with the Compose plugin, from Docker's repository or your mirror (not Podman) | `dnf install docker-ce docker-ce-cli containerd.io docker-compose-plugin`, then `systemctl enable --now docker` | `apt install` the same packages |
| Docker held at its version, upgraded deliberately | `dnf versionlock add docker-ce docker-ce-cli containerd.io docker-compose-plugin` | `apt-mark hold` the same packages |
| `openssl`, `curl`, `python3`, `tar` | in the base system | in the base system |
| sops 3.9.4, age 1.2.1, minisign 0.11 | `offline-kit.sh load` installs them, or `host-setup.sh` fetches them | the same |
| Firewall: 443, 80 for Let's Encrypt, SSH from your management network only | `firewall-cmd --permanent --add-service=https --add-service=http`, then `--reload` | `ufw allow 443/tcp`, `ufw allow 80/tcp`, `ufw allow OpenSSH` |

- **Update the system first, then restart it** for the new kernel. During `dnf upgrade` SSH can refuse new connections for some
  minutes. Run it so that it goes on if your session drops, and do not restart before it has finished:
  ```sh
  sudo systemd-run --unit=system-update dnf -y upgrade       # Ubuntu: … apt-get -y dist-upgrade, after apt-get update
  journalctl -fu system-update                               # until it says "Deactivated successfully"; then: sudo reboot
  ```
- **The whole disk.** Some templates leave the system at 10 GB: compare `lsblk` with `df -h /`. For a disk `sda` whose third
  partition holds LVM with an XFS root (yours may differ; take a snapshot first):
  ```sh
  sudo dnf -y install cloud-utils-growpart
  sudo growpart /dev/sda 3 && sudo pvresize /dev/sda3
  sudo lvextend -l +100%FREE -r "$(findmnt -no SOURCE /)"    # -r also grows the file system
  ```
- **Clock and name.** `timedatectl` must say "System clock synchronized: yes" (chrony or your own time server): sign-in codes,
  certificates and the ledger need the right time. `sudo hostnamectl set-hostname <name>`. On a template with cloud-init, a
  restart can put the old name and password sign-in back; look at both once after the restart.
- **SSH.** Strangers try passwords within a minute of the first start. `--ssh-keys-only` switches password sign-in off, once the
  deploy user has a key. SSH stays open to every address. If you have a management network, and a second way in such as the
  provider's console:
  ```sh
  sudo firewall-cmd --permanent --add-rich-rule='rule family=ipv4 source address=10.20.0.0/16 service name=ssh accept'
  sudo firewall-cmd --permanent --remove-service=ssh        # Ubuntu: ufw allow from 10.20.0.0/16 to any port 22 proto tcp; ufw delete allow OpenSSH
  ```
  Then restart firewalld and Docker together (`sudo systemctl restart firewalld docker`), which restarts 12iD, or restart the
  server. `host-setup.sh` opens SSH to every address again: do not run it afterwards.
- **`host-setup.sh` can be run again.** It restarts Docker, and all of 12iD with it, only if a firewall rule had to change. On
  Rocky and AlmaLinux it takes Docker's packages for CentOS; Docker has none of their own. firewalld also keeps
  `dhcpv6-client` open, the system's default for IPv6 addresses; nothing of 12iD listens there.
- **A deploy user** (not root) in the `docker` group, with sudo without a password: the scripts write the root-only secret
  files with it. `/opt/12id` belongs to this user. Red Hat has no such group until Docker is installed.
- **Docker publishes past the firewall.** Ports that Docker opens skip firewalld and ufw. That is why 12iD publishes only 80
  and 443, and everything else on addresses inside the server. With `LEDGER_READS=ports` the four ledger ports are open
  whatever the server's firewall says; close them in the network's firewall if you must.
- **DNS inside:** the containers ask the server's DNS servers for the six names, not `/etc/hosts`. Your DNS must answer them
  on the server too, and the server must reach the address it gets. `init.sh check` tests both.
- **SELinux stays enforcing.** Docker runs containers unconfined by SELinux (`spc_t`) unless its own support for it is
  turned on, which 12iD is not tested with. An auditor may ask: what separates the containers is Docker's own isolation.
- **Without internet** the server needs only your DNS, your mail server and, for a private registry, that. Install Docker's
  packages from your mirror first; the kit does not carry them.

## 4. Getting the images

**With internet: the pull token.** 12iD gives you a read-only token for its registry. On the host, as the
deploy user:
```sh
docker login ghcr.io -u <the account name 12iD gave you>      # the token at the password prompt
```
- **It expires** on the date 12iD gave you with it. What is installed keeps running, but an upgrade needs a new token: ask for
  it in time, then `docker login` again.
- Docker keeps it readable in `~/.docker/config.json` (this user only). It can only read these packages. To leave none on the
  server between upgrades: `docker logout ghcr.io`.
- **Keep the token off the server too**, with the offline key: a new server after a disaster needs both.
- The images are 21, about 10 GB on disk; fetching them took 5 minutes on our server. `infra/scripts/init.sh images` fetches them
  all beforehand; for a rehearsal without network that is needed.

**Without internet: the offline kit.** Bring the kit to the host, then, before `init.sh check`:
```sh
infra/scripts/offline-kit.sh verify /path/to/12id-offline-X.Y.Z --pub /path/to/12id-release.pub
infra/scripts/offline-kit.sh load /path/to/12id-offline-X.Y.Z
```
- `verify` checks 12iD's signature and every file. Do not use a kit that fails it.
- `load` installs sops, age and minisign if the host has none, starts a local registry on 127.0.0.1:5000
  (container `12id-registry`, restarted with Docker), puts every image into it, and rewrites
  `infra/compose/release.env` to pull from there. **The digests do not change**: what runs is exactly what
  12iD released.
- With a registry of your own (Harbor, Nexus): `load … --registry harbor.example/12id` pushes the images
  there instead, after `docker login` to it.

`infra/scripts/init.sh check` pulls one image by digest and tells you whether either way works.

## 5. DNS and certificates

Set `EDGE_TLS` in your environment file:

| `EDGE_TLS` | Certificates | Needs |
|---|---|---|
| `acme` (default) | Let's Encrypt, renewed automatically | public DNS for all six hostnames, port 80 reachable from the internet, `ACME_EMAIL` |
| `files` | your own | one certificate covering the six hostnames (SANs or a wildcard), full chain first, as `/opt/12id/tls/fullchain.pem` and `privkey.pem` (root-only directory; `EDGE_TLS_DIR` to move it) |

**A certificate from your own CA** (not a public one):
- set `EDGE_CA_FILE` to your CA's certificate (PEM) on the host, readable by everyone (`chmod 644`): the services that call these hostnames
  themselves (the agents, monitoring, webhooks to your own backends, mail) trust it;
- **every app must trust it too**: its network security config names the CA (the SDK guide, "Genesis
  trust"). An app without it cannot connect at all;
- a renewed certificate: replace the two files, then
  `infra/scripts/deploy.sh edge up -d --force-recreate caddy`.

**The agent's hostname is permanent.** Phones download revocation tails files from
`https://<AGENT_HOST>/tails/<hash>`, and every revocation registry names that URL on the ledger, where it can
never change. The first deploy records it in `/opt/12id/tails/.base-url`; `deploy.sh` then refuses an
environment file with another `AGENT_HOST`. Choose the agent's hostname as you would a name you can never move
(it is also in every connection's DIDComm endpoint).

## 6. Keys and who holds them

| Key | Where | Who | Needed for |
|---|---|---|---|
| The offline age key | offline (a password manager, a safe) | your security officer | reading the secrets and every backup when the host is lost. Its public half (`age1…`) goes to `init.sh keys` |
| The host age key | `/opt/12id/secrets/age.key` | the host | deploying (decrypting the secrets files) |
| Trustee seeds (3), steward seeds (4) | offline media, each encrypted to its holder's age key | named people, ideally three different trustees | writing the endorser, adding or moving a validator. Never on the host |
| The genesis signing key | `/opt/12id/secrets/minisign.key`, and in the secrets files | the host | signing a new genesis version. **Its public key goes into every app** |
| A backup genesis signing key (advised) | offline | your security officer | signing at once if the host's key is lost, without an app update: give its public key to the app teams too |
| The registry pull token | `docker login` on the host | the host | pulling a release |

**Two copies of everything offline**, in two places. **Keep a key and what it opens apart**: the trustees' age keys not on the
media that hold the seed files. Without the trustee seeds the ledger runs on, but nobody can ever add a validator or replace
the endorser; without the offline key a lost server cannot be rebuilt.

The secrets themselves (database passwords, tokens, store keys) are generated by `init.sh` into
`infra/env/<env>/secrets/*.sops.env`, encrypted to the host key and the offline key. Change one with
`infra/scripts/set-secret.sh`; never edit the files by hand. `infra/runbooks/key-rotation.md` has every key's
rotation.

## 7. First-time setup: `init.sh`

Everything below runs as the deploy user, in `/opt/12id`. `ENV` is your name for the installation. `configure` remembers it
in `/etc/default/12id`, and from then on every script knows it. Each step can be run again: it keeps what exists.
`init.sh all` runs them in order and stops where a person must act, printing the exact command that continues. Progress is
in `/opt/12id/init.state`, command output in `/opt/12id/init.log`.

1. **The settings.** `ENV=prod infra/scripts/init.sh configure` asks for the names, the addresses, the certificate and the
   mail server, and writes `infra/env/prod.env`. Run it again to change an answer. Every other setting has its default and
   is explained in that file; edit it there. Then `init.sh check` until nothing fails: tools, Docker, size, settings,
   certificate, one image pull, the sign-in to the mail server, and what the containers will see of your network, before
   anything permanent is written.
2. **Choose the ledger.**
   - **Your own network** (`--ledger new`): four validators on this host, created by a ceremony.
     `LEDGER_NETWORK_NAME`, `LEDGER_READS` and `LEDGER_SUBNET_PREFIX` (a private /24 your networks do not use),
     and with `LEDGER_READS=ports` also `PUBLIC_IP`, are written into the genesis, so check them first.
   - **A network you already have** (`--ledger existing --genesis pool_transactions_genesis`): its genesis
     and one of its trustee seeds. Networks with a transaction author agreement are not supported, nor
     networks where you only hold an endorser.
3. **Run it:**
   ```sh
   infra/scripts/init.sh all --ledger new --offline-recipient age1… [--backup-pub backup.pub]
   ```
   It stops, each time with the command that continues:
   - **secrets that need a person:** the mail password, asked for once and hidden, and tried at once; optional:
     12iD's AWS keys for face checks;
   - **the custody holders' keys** (own network): each holder makes an age key on an offline machine; their
     public keys go into `/opt/12id/ceremony/recipients/default.txt`;
   - **after the ceremony:** copy each `/opt/12id/ceremony/out/custody/*.seed.age` to its holder's offline
     media, have them check that every one opens (the script prints the commands), then delete it from the host;
   - **the endorser:** a trustee holder pipes their seed in from their own computer. Their key never touches the server, and
     the seed no disk (no `ssh -t`: the script wants a pipe):
     ```sh
     age -d -i trustee.key trustee-1.seed.age | ssh 12id@<server> 'cd /opt/12id && infra/scripts/init.sh endorser'
     ```
     On the server itself, with the media mounted: `… | infra/scripts/init.sh endorser`.
   Then run `init.sh all` again: it continues with the deploy, the timers and the checks.
4. **What it did, step by step:** `keys` (host age key, `.sops.yaml`, backup recipients, the genesis signing
   key and its public key in `GENESIS_SIGNING_PUBLIC_KEY`), `secrets`, `ledger` (ceremony, validators,
   genesis `v1` signed and published, the edge started), `postgres` (instances and one role per service),
   `endorser` (`ENDORSER_DID`), `deploy` (every stack of the release, then `check-inspect-clean.sh`: no
   secret is visible in `docker inspect`), `timers` (nightly backup, ledger write probe every 15 minutes),
   `verify` (health, the public endpoints, a ledger write).
   **A healthy installation** has 27 running containers with your own ledger, and 7 helpers that ended with `Exited (0)`. In
   Prometheus every target is up and one alert fires, `Watchdog`: it always does, to show that alerting works. At the first
   start Grafana complains about missing provisioning folders and node-exporter about `/run/udev`; both mean nothing.
5. **What only an outsider can see:** `verify` ends with a command for `infra/scripts/outside-check.sh`. Run it on any
   computer outside your internal networks, for example on a phone's hotspot. It needs bash and curl, and changes nothing.
6. **The settings are in every backup**, encrypted: `infra/env/<env>.env`, `infra/env/<env>/` (secrets, the ledger's public
   files, the genesis public keys) and `/opt/12id/.sops.yaml`. You may also keep them in your own version control; the
   secrets files in them are encrypted, and the offline key opens them.

## 8. The first operator and the first organisation

```sh
infra/scripts/init.sh operator --email you@example.com --name 'Your Name'
```
It prints a one-time password once. Sign in at `https://<CONSOLE_HOST>`: the console makes you enrol an
authenticator app first. Further operators are invited from **Operators**.

An organisation (a tenant) is created from **Tenants** in the console. When it is ready, its Overview has
"Create organization", which invites its first owner by mail; the owner invites the rest and creates the API
key their backend uses. `infra/runbooks/console.md` has the details.

## 9. The SDK in your apps

- `com.12id:holder-sdk-android` **0.7.0 or newer** (0.3.0 with `LEDGER_READS=ports`), from `https://maven.12id.com`. Without internet for
  builds, the offline kit's `maven/` holds 12iD's artifacts and `DEPENDENCIES.md`, the public libraries they
  need, for your Maven proxy.
- Every app passes **your genesis public key** (and the backup one) as `genesisPublicKeys`: `GENESIS_SIGNING_PUBLIC_KEY`
  in your environment file, or `infra/env/<env>/genesis-signing.pub`. With a private CA, the app also trusts
  that CA. Both are in the SDK guide, "Genesis trust".
- `apiBaseUrl` is `https://<API_HOST>`. How to read the ledger, the app learns from there; it has no setting for it.

## 10. The face check

The optional face check (liveness and match) has two providers:

- **Prism face verification**, which runs on your own premises next to 12iD, so faces never leave them. Set
  `BIOMETRIC_ENABLE_PRISM=true`; each organisation then enters its Prism server URL and OAuth2 client in the
  console. biometric-service reaches Prism at its internal address; **phones reach it too** (they send the
  scan to Prism directly), so expose Prism's capture endpoints (`/api/v1/verify/session/join`,
  `/api/v1/verify/liveness`, `/api/v1/verify/step-up`) at a public address, as you expose 12iD's API, and
  enter that address as "Prism URL for phones". A Prism behind your own certificate authority is trusted
  through `EDGE_CA_FILE`. Installing Prism itself is Prism's own guide.
- **AWS Rekognition Face Liveness**: each organisation brings its own AWS account, and the platform reaches
  it through 12iD's AWS principal (`BIOMETRIC_AWS_*` secrets). It needs outbound HTTPS to AWS.

Both in `infra/runbooks/biometric-service.md`. Leave `BIOMETRIC_ENABLE_MOCK=false`: the mock passes anyone
and is for tests only.

## 11. Backups

- **Nightly** (02:30 UTC, `12id-backup.timer`): every database, the validators' data, the settings and secrets, the
  published genesis and the revocation tails files (`/opt/12id/tails`), encrypted before they touch disk to the host key
  and your offline key, into `/opt/12id/backups/`. The host keeps 7 days. Now: `infra/scripts/backup-postgres.sh`.
- **Not in it:** your own TLS certificate and key (`/opt/12id/tls`).
- **Off site:** a machine elsewhere pulls `/opt/12id/backups` over SSH with a read-only key
  (`infra/scripts/backup-pull.sh`, `infra/runbooks/backup-restore.md` "Off-site copies") and keeps 30 daily
  and 12 monthly copies. A compromised host cannot delete them. **Let your monitoring watch that machine's pull**: the runbook
  says how, and otherwise nobody notices when it stops.
- **The server is lost:** prepare a new one as in the quick start, steps 1 to 3, with the same release. Then, instead of
  `configure`, with the backup copied to it and the offline key on removable media:
  ```sh
  OFFLINE_KEY=/media/offline/offline.key BACKUP=/path/to/<backup> infra/scripts/dr-rebuild.sh all
  ```
  It brings back everything, your own ledger included. Add `PUBLIC_IP=<address>` if the new server is reached on another
  one, then point the names there. **The lost server must never come back** next to the new one: each would write a
  ledger of its own, and they no longer agree. What happened after the backup is lost; `infra/runbooks/disaster-recovery.md` says what that means.
- **Rehearse it** once before real users, on a machine without any network: `infra/runbooks/disaster-recovery.md`,
  "Rehearsing the whole host".

## 12. Upgrades

**What is away during an upgrade** (measured on our own server; 3 to 5 minutes in all, a backup included):

| Part | Away | What people notice |
|---|---|---|
| Mediators | not at all: one is replaced after the other | an open app loses its connection up to three times and connects again |
| agent-service, and the API that depends on it | about 15 seconds | a card or a proof has to be tried again |
| API | about 10 seconds more | your backend gets an error and must repeat the request; webhooks arrive late, not never |
| Console, edge | a few seconds | reload the page |

If the release brings a new Postgres image, the databases restart too, and everything is away for about a minute.

1. Unpack the new release beside the running one, as the deploy user:
   ```sh
   sha256sum -c 12id-X.Y.Z.sha256
   mkdir -p /opt/12id/releases/X.Y.Z
   tar xzf 12id-bundle-X.Y.Z.tar.gz -C /opt/12id/releases/X.Y.Z
   cp release-X.Y.Z.env /opt/12id/releases/X.Y.Z/release.env
   ```
   With the offline kit, `verify` it, then instead of the last line:
   `infra/scripts/offline-kit.sh load <kit> --release-env-out /opt/12id/releases/X.Y.Z/release.env`
2. Read `/opt/12id/releases/X.Y.Z/infra/release-notes.md`: what changes, and if there are new settings or secrets.
3. Run the new release's own script, inside `tmux`, so that a lost SSH connection does not stop it half-way:
   ```sh
   tmux new -s upgrade        # after a lost connection: tmux attach -t upgrade
   /opt/12id/releases/X.Y.Z/infra/scripts/init.sh upgrade
   ```
   It fetches the images before it changes anything, makes a backup, asks for new secrets if the release has any, restarts
   the services in order and runs `verify`. If it stops, run it again once the cause is fixed: what is done stays done.
4. **The way back** is the command it prints at the end, and also if it fails: `… init.sh upgrade --to
   /opt/12id/releases/<the previous version>`. Database changes stay compatible with the release before, so no restore is
   needed. It interrupts as much as an upgrade, and makes a backup too.

A release that changes the validators' image says so; `upgrade` then prints how to replace them one at a time.

## 13. Monitoring and alerts

- Prometheus, Alertmanager and Grafana listen on 127.0.0.1 only:
  `ssh -L 3300:127.0.0.1:3300 -L 9093:127.0.0.1:9093 <host>`, then Grafana at `http://127.0.0.1:3300` (user
  `admin`, password `GRAFANA_ADMIN_PASSWORD` in `monitoring.sops.env`).
- **Mail:** one mail server sends the console's mail (invitations, password resets) and the alerts. The console cannot run
  without it. `init.sh check` signs in to it, so a wrong password shows at once; send yourself an invitation to see that mail
  arrives. **Use a mail relay** if you have one, also one that takes mail from this server without a password. Microsoft 365
  is turning password sign-in for sending programs off by default at the end of December 2026, so a mailbox there may
  need it turned on by its administrator, and will stop later. Gmail takes an app password, not the account's own.
- To change the password: `infra/scripts/set-secret.sh console SMTP_URL` and `… monitoring GMAIL_APP_PASSWORD` (the name is
  historical; any provider works), then `infra/scripts/deploy.sh console` and `… monitoring`. In `SMTP_URL`
  (`smtp://user:password@host:587`) the characters `@`, `/` and `:` in the user and the password are written `%40`, `%2F`, `%3A`.
- The console's **System health** page (operators) shows the readiness checks and the firing alerts.
- The ledger write probe proves the validators still agree; reachable ports alone do not.
- **Revocation alerts:** `RevocationChangesStuck` (critical: a revoke, suspend or reinstate not on the ledger
  after 5 minutes, so verifiers still accept a credential the organisation revoked), `RevocationRegistryFailing`
  and `RevocableDefinitionCannotIssue` (an organisation's offers are refused until a registry with room is
  active. agent-service starts one by itself; if that failed, the next offer or publishing its credential
  definition again resumes it). `infra/runbooks/platform-api.md` has the
  checks.

## 14. Runbooks in the bundle

| Runbook | For |
|---|---|
| `backup-restore.md` | backups, the off-site pull, restoring one database |
| `disaster-recovery.md` | losing a key, a database, the mediator's queue, a validator, the whole host |
| `key-rotation.md` | every secret and key, one procedure each |
| `genesis-rotation.md` | a new genesis version, moving a validator to its own host |
| `ledger-ceremony.md` | what the ceremony creates (`init.sh ledger new` runs it) |
| `postgres-roles.md` | the per-service database roles |
| `console.md` | operators, organisations, sign-in rules |
| `biometric-service.md` | the face check provider |
| `platform-api.md` | the API service |
