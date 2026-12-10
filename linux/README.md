# BeeZilla on Linux

BeeZilla runs as a systemd service on x86_64 and aarch64 Linux with glibc 2.28 or newer. Each package includes Node.js and the same local application as the Windows release.

## Install

```sh
curl -fsSL https://github.com/GumbyEnder/agent-relay/releases/download/linux-channel/install.sh | sudo sh
```

The installer selects RPM on AlmaLinux and related distributions, DEB on Debian and related distributions, and a tarball elsewhere. On an offline server, unpack the tarball for the server architecture and run `sudo ./install.sh --from-dir .` in the unpacked directory. A directory with the release manifest and packages also works offline.

Use `--version X` to select a published version, `--format rpm|deb|tar` to choose a package type, `--listen ADDR` to write the bind address, `--open-firewall` to allow the configured TCP port (80 and 443 in Let's Encrypt mode), and `--no-start` to leave service activation to the administrator. Installation is noninteractive and accepts `--yes`. Rerun the installer with the same package format to upgrade in place.

## Setup and service

Use `sudo beezilla setup` to find the one-time code and setup link. The setup code and certificate fingerprint are also available in `sudo journalctl -u beezilla` on first start. For a loopback-only install using the default TLS mode, run `ssh -L 7331:127.0.0.1:7331 user@server` and open `https://localhost:7331`.

The service reads `/etc/beezilla/beezilla.conf`. Apply changes with `sudo systemctl restart beezilla`. Check the service with `systemctl status beezilla` and its logs with `sudo journalctl -u beezilla`.

## TLS modes

BeeZilla defaults to self-signed HTTPS on all interfaces at port 7331. Compare the certificate fingerprint in the browser with the one from the server's setup output. Set `BZ_TLS=letsencrypt` for automatic public certificates on ports 80 and 443, `BZ_TLS=files` for an existing certificate and key, or `BZ_TLS=proxy` behind an existing reverse proxy with a loopback listen address. `BZ_TLS=off` allows plain HTTP on loopback. See [the Linux design](https://github.com/GumbyEnder/agent-relay/tree/main/linux/DESIGN.md).

## Data and removal

BeeZilla stores its database and gateway state in `/var/lib/beezilla`. Its encryption key is `/etc/beezilla/secret.key`. Keep both when migrating to another server. Upgrades preserve existing configuration and the key. RPM and DEB removal preserve data. Debian purge removes the configuration directory and its key.
