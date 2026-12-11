# Releasing (maintainers)

Build from a clean checkout at the commit you intend to tag. The Linux and Windows packages share the version in `desktop/package.json`. Set `BZ_RECIPE_PUBLISHER_FILE` to the production publisher pin file outside the checkout. The Linux release tool checks the pins and commit packaged in both tarballs.

```sh
node linux/dist.mjs all
node scripts/test-linux-dist.mjs --no-build
node scripts/test-linux-publish.mjs
node linux/release.mjs --dry-run
node linux/release.mjs
```

Use `--notes FILE` to append release notes. For a fork, use `--repo OWNER/NAME` and set `BZ_LINUX_FEED_URL=https://github.com/OWNER/NAME/releases/download/linux-channel` for build, tests and release. Run one publish at a time and advance the channel version on each new release. A dry run reports a dirty checkout and prints the planned writes. Use `--move-tag` only for an intentional tag correction. The release notes record the old and new commits.

RPM and DEB signing belongs after packaging and before verification and upload. When signing is enabled, sign with an RSA-4096 OpenPGP key using SHA-256, then regenerate `SHA256SUMS` and the package sizes and hashes in `linux.json` from the signed files. Keep the signing key outside the repository. RHEL 9 rejects SHA-1 package signatures.

After publishing, fetch the installer manifest and confirm the new version is visible.

```sh
feed=https://github.com/GumbyEnder/agent-relay/releases/download/linux-channel
curl -fsSL "$feed/linux.json"
```

On clean AlmaLinux and Debian VMs, use the manifest's installer command and check that the selected package verifies and the service starts. Also test a pinned install with `--version` after the channel has advanced. An unchanged `install.sh` stays in place. When it changes, GitHub deletes the old asset before uploading its replacement. If that upload is interrupted, rerun the release tool to restore the URL.

To enable Linux CI, a maintainer with workflow write access can copy [the Linux workflow](ci/linux-server.yml) to `.github/workflows/linux-server.yml` and commit it. It builds both architectures and runs package acceptance on disposable systemd hosts.
