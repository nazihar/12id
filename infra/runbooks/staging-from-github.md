# Staging from GitHub

Plan and reasons: [`implement/42-staging-from-github.md`](../../implement/42-staging-from-github.md).

## Once: the key

On a machine with SSH access to staging, in a clone of this repository:

```bash
bash infra/ci/setup-deploy-key.sh
```

It needs the GitHub CLI signed in (`brew install gh && gh auth login`) and `infra/smoke/.biometric-smoke.env`. It makes a key, puts the public half on the VM and the private half into GitHub, and prints nothing secret. Run it again to replace the key, and whenever the repository changes between public and private.

**To take the access away:** delete the line ending in `github-actions-staging` from `~/.ssh/authorized_keys` on the VM.

## Deploy

1. Tag `vX.Y.Z-rc.N` and wait for `release-images`.
2. Actions → **deploy-staging** → Run workflow, on `master`, with the version (`0.16.0-rc.1`). While the repository is public, GitHub then asks for your approval.
3. Tick "Update the Demo backend" to update it from `master` afterwards. With the version left empty, only the Demo backend is updated.

- **Settings.** The log lists what differs between the VM's `infra/env/staging` and `master`. Choose `install` to put `master`'s version there. Secrets are never copied: change them on the VM with `infra/scripts/set-secret.sh`.
- **Rollback.** Run it again with the previous version. The previous files are also in `/opt/12id/infra.prev-<time>` on the VM.

## Test

Actions → **smoke-staging** → Run workflow: all seven checks, or one. The results are a table on the run's page. They write to the biometric smoke tenant, as they did from the Mac. The phone tests stay on the Mac.

## When something is wrong

| Message | Meaning |
|---|---|
| `STAGING_DEPLOY_SSH_KEY is not set` | the key step was not done, or the repository changed between public and private since |
| `missing: <stack> <KEY>` | the release needs a new secret; the line has the command. Nothing was changed |
| `GHCR refused` or `could not pull` | the package does not allow this repository (GitHub → the package → Package settings → Manage Actions access). Nothing was changed |
| `FAILED at: <stack>` | the files are installed and the stacks before this one are deployed. Look at `infra/scripts/deploy.sh <stack> logs` on the VM; deploy again or roll back |
| `Port 3200 on staging is taken` | a phone test is running from the Mac, or an earlier tunnel was cut and its `sshd` still holds the port |
| `No result yet` | the deploy goes on without the workflow; its log is on the VM at the path shown |
