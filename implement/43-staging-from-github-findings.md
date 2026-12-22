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

## First real runs, 2026-12-22

GitHub held each run until the owner approved it.

**Deploy** ([run 51027776399](https://github.com/nazihar/12id/actions/runs/51027776399)), `0.15.0-rc.1` over itself: 98 s in all, 86 s for the deploy step. The registry accepted the workflow's token for every image. Every container healthy, 0 of 33 secret values in `docker inspect`, the public addresses answer as expected. The images were already on the VM, so a full download with this token has not been seen yet. The Demo backend was not updated in this run.

**Checks** ([run 51030034296](https://github.com/nazihar/12id/actions/runs/51030034296)), 17 min 42 s:

| Check | Result |
|---|---|
| `console-feedback-check` | 36/36 |
| `conditional-gate-check` | 7/7 |
| `approvals-check` | 19/19 |
| `platform-credo` | passed |
| `revocation-credo` | 15/15 |
| `biometric-credo` | 30/30 |
| `issuance-approval-check` | **17/18**: "every signature was valid" failed, 1 bad signature |

**The bad signature was not the platform's.** The event was about connection `bd3c33e6…`, which belongs to the phone tests' tenant and dates from 09:52. All smoke tenants use the same webhook address. That tenant's delivery had failed when the phone test closed its tunnel, was retried, and reached this run at 10:33, signed with its own tenant's secret. `startReceiver` now ignores events of another tenant; a bad signature on the run's own tenant still fails. Run again with the fix ([run 51044919691](https://github.com/nazihar/12id/actions/runs/51044919691)): **18/18**, with seven late events of another tenant ignored, in under 3 minutes.

## Not tried yet

- Updating the Demo backend from GitHub on the real server.
- A deploy whose images are not on the VM yet.
