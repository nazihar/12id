# 42 — Deploy to staging and run its tests from GitHub

**Status (2026-12-22):** in use. The first deploy from GitHub succeeded and six of the seven checks passed; the seventh failed on a flaw in the test itself, fixed, to be run again. Evidence: [`43-staging-from-github-findings.md`](43-staging-from-github-findings.md). How to use it: [`infra/runbooks/staging-from-github.md`](../infra/runbooks/staging-from-github.md).

## Goal

Deploying to staging, updating the Demo backend and running the SSH-based staging tests no longer need the owner's Mac. Out of scope: production, the phone tests (adb), signed builds, `offline-keys/`.

## What is built

| Part | Why it is needed | Cost |
|---|---|---|
| `.github/workflows/deploy-staging.yml` | Deploys went over SSH from the Mac, with a script that existed only in `/tmp` on the VM | One workflow, one SSH key |
| The Demo backend, in the same workflow | Same reason; a checkbox | One script |
| `.github/workflows/smoke-staging.yml` | Seven checks need SSH: a tunnel for webhooks, and calls inside the platform container | One workflow, two test-tenant secrets |
| `infra/ci/` | The scripts both workflows use | Not part of the release bundle customers get |

## Decisions

- **Started by hand only.** Never on a push, tag or schedule, and only from `master`.
- **A deploy installs a published release** (`vX.Y.Z-rc.N`, the bundle and digests `release-images.yml` attached). Nothing is built. Rolling back is deploying the previous version.
- **Check and pull first, change after.** The images of every stack are pulled and the required secrets checked before the VM's files change, so a missing secret or a refused pull leaves staging as it was. Twice (2026-11-08 and 2026-12-12) an expired registry login stopped a deploy after the files had been replaced.
- **Images are pulled with the workflow's own token**, which expires with the run. The VM's `docker login`, which keeps expiring, is not used.
- **Secrets are never copied.** The VM's `*.sops.env` stay. Other staging settings are compared with `master` on each deploy, and installed only when asked (`settings: install`).
- **The deploy does not depend on the SSH connection.** Links to the VM have dropped mid-run (19), so the command runs detached on the VM and the workflow reads its log.
- **One deploy or test run at a time**, and a test run refuses to start while the smoke tunnel is in use from the Mac.

## The key

GitHub gets its own key, not the owner's. It cannot open a terminal, and the only port it can open on the VM is the smoke tunnel's. It can still run any command there, which is what a deploy is, so **whoever holds it controls staging**. A narrower key was considered and left out: a deploy brings its own scripts, so limiting the commands would add work and stop nobody.

## Public or private repository

The same files work in both. `infra/ci/setup-deploy-key.sh` looks at the repository and puts the secrets in the right place; run it again after a change.

| | Public | Private, free plan |
|---|---|---|
| Who can read the code, workflows and logs | anyone | the owner |
| Actions minutes | free | 2,000 a month included; the last month used about 260 |
| Approval | GitHub holds each run until the owner approves it | none (GitHub offers it for private repositories on Enterprise only): starting a run by hand is the approval |
| Where the secrets are | the `staging` environment, released only to an approved run from `master` | repository secrets, which a workflow on any branch could read |
| Outside pull requests | get no secrets | not possible |

The logs are written for the public case: names, versions and results, never the value of a setting or the Demo backend's log.
