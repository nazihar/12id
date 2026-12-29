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
