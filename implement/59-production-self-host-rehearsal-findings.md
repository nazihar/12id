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

## S1: the practice install
Not started.
