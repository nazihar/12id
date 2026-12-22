# 43 — Deploy to staging from GitHub: findings

Plan: [`42-staging-from-github.md`](42-staging-from-github.md).

## The VM, 2026-12-22 (read only)

- Staging runs `0.15.0-rc.1`; its `release.env` is identical to the release's asset. `compose/`, `scripts/`, `systemd/`, `runbooks/` match the tag; the staging settings and the Demo backend match `master`.
- **`/tmp/deploy-rc.sh` was the only copy of the deploy script.** `infra/ci/install-release.sh` replaces it. The old one ended each stack's deploy with `|| true`, so a stack that failed did not stop it; the new one stops and names the stack.
- **`monitoring.sops.env` on the VM has a key that `master` lacks**, `ALERT_WEBHOOK_SECRET` (since 2026-10-12). Deploys do not touch it, but a rebuild from the repository would miss it: copy the VM's encrypted file into the repository.

## Rehearsal, 2026-12-22

A real SSH server in a container stood in for the VM, with the key restricted as on staging, the real `0.15.0-rc.1` bundle, and stand-ins for `docker`, `sops` and the systemd login manager.

| Case | Result |
|---|---|
| Deploy | order and commands as the old script; only changed files replaced; own secrets and settings kept; the token's directory removed |
| A required secret missing | stops, names it, nothing changed (checksums of the whole tree) |
| Registry refuses the pull | stops, nothing changed |
| One stack fails | stops and names it |
| SSH cut twice in the middle | the deploy finishes, the log continues, exit code 0 |
| A second deploy meanwhile | refused |
| Demo backend | updated, a removed file goes, `.env`, `tenant.json` and `data/` untouched |
| `tenant.json` does not fit the new code | stops before any change |
| The new Demo backend is not healthy | the previous code is put back and healthy |
| Tunnel | opens; refused when the port is taken; another port is refused by the key |
| `setup-deploy-key.sh`, public and private | secrets in the right place, the owner's own key line kept, a second run replaces the key. `gh` was a stand-in |

`actionlint` and `shellcheck` pass on the new files.

## Not proven until the first real run

- That the workflow's token may pull all nine image packages.
- The connection from GitHub's machines to the VM.
- GitHub's own behaviour: the approval, and the environment's secrets.
