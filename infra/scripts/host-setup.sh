#!/usr/bin/env bash
# Prepares a fresh server for 12iD: Red Hat Enterprise Linux 9 (or Rocky, AlmaLinux) or Ubuntu 24.04, x86-64.
# Optional: a server that your own standards already prepare needs only what `init.sh check` asks for.
#
#   sudo bash infra/scripts/host-setup.sh [--user NAME] [--kit DIR] [--ssh-keys-only]
#
# Can be run again; it changes only what is missing:
#   - Docker Engine with the Compose plugin from Docker's repository, held at its version (a Docker that is already
#     installed stays as it is), started now and at boot;
#   - sops, age and minisign, the versions 12iD is tested with, from the offline kit (--kit) or their releases;
#   - the deploy user (default 12id): member of the docker group, sudo without a password, owner of /opt/12id. If it is
#     new it may sign in with the same SSH keys as you;
#   - the firewall, when one is there or can be installed: SSH, 80 and 443 stay open, everything else is closed (Red Hat
#     also keeps DHCP for IPv6). SSH is open to every address; narrowing it is yours (self-host.md section 3);
#   - --ssh-keys-only: no sign-in over SSH with a password. Only if the deploy user has a key.
# Docker restarts only when a firewall rule really changed; on a running installation that restarts all of 12iD.
# It does not update the system, and does not touch SELinux: 12iD runs with it enforcing.
set -euo pipefail
# sudo on Red Hat looks only in the system's own directories; sops, age and minisign go into this one.
export PATH="$PATH:/usr/local/bin"

DEPLOY_USER=12id
KIT=""
SSH_KEYS_ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --user) DEPLOY_USER="${2:?--user NAME}"; shift 2 ;;
    --kit) KIT="${2:?--kit DIR}"; shift 2 ;;
    --ssh-keys-only) SSH_KEYS_ONLY=1; shift ;;
    *) echo "usage: sudo bash host-setup.sh [--user NAME] [--kit DIR] [--ssh-keys-only]" >&2; exit 2 ;;
  esac
done
HERE="$(cd "$(dirname "$0")" && pwd)"
SKIPPED=()

say() { printf '%s\n' "$*"; }
die() { printf 'host-setup: %s\n' "$*" >&2; exit 1; }
skipped() { SKIPPED+=("$*"); say "  SKIP  $*"; }
has() { command -v "$1" > /dev/null; }
systemd_runs() { [ -d /run/systemd/system ]; }

[ "$(id -u)" -eq 0 ] || die "run it with sudo"
[ "$(uname -m)" = x86_64 ] || die "12iD's images are for x86-64; this is $(uname -m)"
[[ "$DEPLOY_USER" =~ ^[a-z0-9_][a-z0-9_-]*$ ]] && [ "$DEPLOY_USER" != root ] || die "--user: a user name, not root"
[ -z "$KIT" ] || [ -x "$KIT/bin/sops" ] || die "--kit: $KIT/bin/sops is not there; is this the offline kit?"
# shellcheck source=/dev/null
. /etc/os-release
case " ${ID:-} ${ID_LIKE:-} " in
  *" rhel "*) family=redhat; [ "${VERSION_ID%%.*}" = 9 ] || say "note: tested on version 9; this is $PRETTY_NAME" ;;
  *" ubuntu "*) family=ubuntu; [ "$VERSION_ID" = 24.04 ] || say "note: tested on 24.04; this is $PRETTY_NAME" ;;
  *) die "$PRETTY_NAME is neither Red Hat nor Ubuntu: prepare the host by the list in infra/self-host.md" ;;
esac
say "== $PRETTY_NAME"

# --- packages ----------------------------------------------------------------------------------------------
install_packages() {
  if [ "$family" = redhat ]; then dnf -y -q install "$@" > /dev/null; else DEBIAN_FRONTEND=noninteractive apt-get -y -q install "$@" > /dev/null; fi
}
say "== tools"
[ "$family" = redhat ] || apt-get -q update > /dev/null || say "note: apt-get update failed; going on with what is there"
if [ "$family" = redhat ]; then needed=(curl openssl python3 tar gzip sudo iproute util-linux gawk ca-certificates tmux)
else needed=(curl openssl python3 tar gzip sudo iproute2 util-linux gawk ca-certificates tmux); fi
missing=()
for package in "${needed[@]}"; do
  if [ "$family" = redhat ]; then rpm -q --whatprovides "$package" > /dev/null 2>&1 || missing+=("$package")
  else dpkg-query -W -f '${Status}' "$package" 2> /dev/null | grep -q 'ok installed' || missing+=("$package"); fi
done
[ ${#missing[@]} -eq 0 ] || install_packages "${missing[@]}"
say "  ok    ${needed[*]}"

say "== Docker"
if has docker; then
  say "  ok    already installed, left as it is: $(docker --version)"
  docker compose version > /dev/null 2>&1 || die "this Docker has no Compose plugin (docker compose): install docker-compose-plugin"
else
  docker_packages=(docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin)
  if [ "$family" = redhat ]; then
    # Red Hat's own podman-docker answers to `docker` but is not Docker; 12iD is not tested with it.
    distribution=centos; [ "$ID" != rhel ] || distribution=rhel
    curl -fsS -o /etc/yum.repos.d/docker-ce.repo "https://download.docker.com/linux/$distribution/docker-ce.repo" \
      || die "download.docker.com does not answer. Without internet, install ${docker_packages[*]} from your own mirror first"
    install_packages "${docker_packages[@]}"
    install_packages 'dnf-command(versionlock)'
    dnf -q versionlock add "${docker_packages[@]}" > /dev/null
  else
    install -m 0755 -d /etc/apt/keyrings
    curl -fsS -o /etc/apt/keyrings/docker.asc https://download.docker.com/linux/ubuntu/gpg \
      || die "download.docker.com does not answer. Without internet, install ${docker_packages[*]} from your own mirror first"
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME:?} stable" > /etc/apt/sources.list.d/docker.list
    apt-get -q update > /dev/null
    install_packages "${docker_packages[@]}"
    apt-mark hold "${docker_packages[@]}" > /dev/null
  fi
  say "  ok    $(docker --version), held at this version"
fi
if systemd_runs; then systemctl enable --now docker > /dev/null 2>&1; say "  ok    runs, also after a restart"
else skipped "starting Docker: systemd does not run here"; fi

# --- sops, age, minisign: the versions and checksums of the offline kit -------------------------------------
say "== sops, age, minisign"
if [ -n "$KIT" ]; then
  for tool in sops age age-keygen minisign; do has "$tool" || install -m 0755 "$KIT/bin/$tool" /usr/local/bin/; done
elif ! has sops || ! has age || ! has age-keygen || ! has minisign; then
  # shellcheck source=/dev/null
  . <(grep -E '^(SOPS|AGE|MINISIGN)_(URL|SHA256)=' "$HERE/offline-kit.sh")
  work="$(mktemp -d)"
  fetch() { # file url sha256
    curl -fsSL -o "$work/$1" "$2" || die "$2 does not answer. Without internet: --kit <the offline kit>"
    [ "$(sha256sum < "$work/$1" | cut -c1-64)" = "$3" ] || die "$2: not the file we expect (checksum)"
  }
  if ! has sops; then fetch sops "$SOPS_URL" "$SOPS_SHA256"; install -m 0755 "$work/sops" /usr/local/bin/sops; fi
  if ! has age || ! has age-keygen; then
    fetch age.tgz "$AGE_URL" "$AGE_SHA256"; tar -xzf "$work/age.tgz" -C "$work"
    install -m 0755 "$work/age/age" "$work/age/age-keygen" /usr/local/bin/
  fi
  if ! has minisign; then
    fetch minisign.tgz "$MINISIGN_URL" "$MINISIGN_SHA256"; tar -xzf "$work/minisign.tgz" -C "$work"
    install -m 0755 "$work/minisign-linux/x86_64/minisign" /usr/local/bin/minisign
  fi
fi
say "  ok    $(sops --version 2> /dev/null | head -1), age $(age --version), $(minisign -v)"
# `sudo -iu` on Red Hat starts without /usr/local/bin.
printf 'case ":$PATH:" in *:/usr/local/bin:*) ;; *) PATH="$PATH:/usr/local/bin" ;; esac\n' > /etc/profile.d/12id.sh

# --- the deploy user ---------------------------------------------------------------------------------------
say "== user $DEPLOY_USER"
if ! id "$DEPLOY_USER" > /dev/null 2>&1; then
  useradd --create-home --shell /bin/bash "$DEPLOY_USER"
  caller_home="$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)"
  if [ -s "$caller_home/.ssh/authorized_keys" ]; then
    home="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
    install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" -m 0700 "$home/.ssh"
    install -o "$DEPLOY_USER" -g "$DEPLOY_USER" -m 0600 "$caller_home/.ssh/authorized_keys" "$home/.ssh/authorized_keys"
    ! has restorecon || restorecon -R "$home/.ssh"
    say "  ok    new, with the SSH keys of ${SUDO_USER:-root}"
  else say "  ok    new, without an SSH key: sudo -iu $DEPLOY_USER"; fi
fi
usermod -aG docker "$DEPLOY_USER"
printf '# 12iD: deploy.sh writes root-only secret files (infra/scripts/host-setup.sh).\n%s ALL=(ALL) NOPASSWD: ALL\n' "$DEPLOY_USER" > /etc/sudoers.d/12id
chmod 0440 /etc/sudoers.d/12id
visudo -cqf /etc/sudoers.d/12id || die "/etc/sudoers.d/12id is not valid"
[ -d /opt/12id ] || install -d -o "$DEPLOY_USER" -g "$DEPLOY_USER" /opt/12id
# The bundle was unpacked before this user existed: it becomes theirs. An installation that runs is left alone.
if [ ! -e /opt/12id/secrets/age.key ] && [ ! -e /opt/12id/init.state ]; then
  chown "$DEPLOY_USER:$DEPLOY_USER" /opt/12id
  [ ! -d /opt/12id/infra ] || chown -R "$DEPLOY_USER:$DEPLOY_USER" /opt/12id/infra
fi
owner="$(stat -c %U /opt/12id)"
[ "$owner" = "$DEPLOY_USER" ] || say "note: /opt/12id belongs to $owner, not to $DEPLOY_USER"
say "  ok    in the docker group, sudo without a password, /opt/12id"

# --- firewall ----------------------------------------------------------------------------------------------
say "== firewall"
if ! systemd_runs; then skipped "the firewall: systemd does not run here"
elif [ "$family" = redhat ]; then
  has firewall-cmd || install_packages firewalld
  changed=""
  systemctl is-active -q firewalld || changed=1
  systemctl enable --now firewalld > /dev/null 2>&1 || true
  firewall-cmd -q --state || die "firewalld does not stay running: journalctl -u firewalld"
  for service in ssh http https; do
    firewall-cmd -q --permanent --query-service="$service" || { firewall-cmd -q --permanent --add-service="$service"; changed=1; }
    firewall-cmd -q --query-service="$service" || changed=1 # there, but not in the running firewall: the reload puts it back
  done
  # Red Hat opens its web console (9090) in advance. It is no part of 12iD, and Prometheus uses that port here.
  if firewall-cmd -q --permanent --query-service=cockpit; then firewall-cmd -q --permanent --remove-service=cockpit; changed=1; fi
  # A reload removes the rules Docker made; it writes them again when it starts.
  if [ -n "$changed" ]; then firewall-cmd -q --reload; systemctl restart docker; fi
  say "  ok    firewalld: $(firewall-cmd --list-services)"
else
  has ufw || install_packages ufw
  ufw allow OpenSSH > /dev/null; ufw allow 80/tcp > /dev/null; ufw allow 443/tcp > /dev/null
  ufw --force enable > /dev/null
  say "  ok    ufw: SSH, 80, 443"
fi
say "        SSH is open to every address. Your management network only: self-host.md section 3."
say "        Ports that Docker publishes pass both firewalls. 12iD publishes its internal ones on this host only."

# --- SSH ---------------------------------------------------------------------------------------------------
# Ubuntu starts sshd with the first connection; until then this directory is missing and sshd answers no question.
[ "$family" = redhat ] || ! has sshd || install -d -m 0755 /run/sshd
if [ -n "$SSH_KEYS_ONLY" ]; then
  say "== SSH"
  home="$(getent passwd "$DEPLOY_USER" | cut -d: -f6)"
  if [ ! -s "$home/.ssh/authorized_keys" ]; then skipped "keys only: $DEPLOY_USER has no key, and you could lock yourself out"
  else
    # sshd takes the first value it reads, and the distributions' own files in this directory start with 50-.
    # Root shut out altogether stays that way.
    root_login=prohibit-password
    [ "$(sshd -T 2> /dev/null | awk '$1 == "permitrootlogin" { print $2 }')" != no ] || root_login=no
    printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin %s\n' "$root_login" > /etc/ssh/sshd_config.d/00-12id.conf
    sshd -t || die "sshd does not accept its settings (above); look at /etc/ssh/sshd_config.d/00-12id.conf, which is not in use yet"
    if systemd_runs; then systemctl try-reload-or-restart sshd 2> /dev/null || systemctl try-reload-or-restart ssh; fi
    say "  ok    keys only"
  fi
elif [ "$(sshd -T 2> /dev/null | awk '$1 == "passwordauthentication" { print $2 }')" = yes ]; then
  say "== SSH"
  say "  note  passwords are accepted. Strangers try them within minutes: run this again with --ssh-keys-only"
fi

say ""
[ ${#SKIPPED[@]} -eq 0 ] || say "Skipped: ${#SKIPPED[@]} (above)."
say "Ready. Next, as $DEPLOY_USER (sudo -iu $DEPLOY_USER), in /opt/12id: the images, infra/self-host.md section 4."
