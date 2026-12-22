#!/usr/bin/env bash
# On the VM: runs one command detached from the SSH session that started it, and leaves its exit code in
# ./exit for remote.sh. Started by `remote.sh run`, in the uploaded directory.
#
# While it runs, lingering is on for this user. Without it, systemd-logind deletes the user's files in
# /dev/shm when the last SSH session closes (implement/19), and deploy.sh keeps decrypted secrets there.
set -uo pipefail

user="$(id -un)"
lingered="$(loginctl show-user "$user" --property=Linger --value 2>/dev/null || echo no)"
[ "$lingered" = yes ] || sudo loginctl enable-linger "$user"

code=0
"$@" || code=$?

[ "$lingered" = yes ] || sudo loginctl disable-linger "$user"
echo "$code" > exit.tmp
mv exit.tmp exit
