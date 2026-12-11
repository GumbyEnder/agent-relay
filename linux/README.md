# BeeZilla on Linux

## Install in one line

Run this on the server.

```sh
curl -fsSL https://github.com/GumbyEnder/agent-relay/releases/download/linux-channel/install.sh | sudo sh
```

The installer chooses the package for your system and verifies its SHA-256 checksum. On a fresh install it creates the service user and encryption key, then enables and starts BeeZilla. It prints the configured listen address, the systemd service state, and a setup URL. Run `sudo beezilla setup` for the link with your one-time code.

Use an x86_64 or aarch64 server with at least 1 vCPU, 1 GB of RAM, and 2 GB of free disk space. Use 2 GB of RAM if you can.

| System | Package |
|---|---|
| AlmaLinux, Rocky Linux, RHEL, or Oracle Linux 8–10 | RPM |
| Fedora or Amazon Linux 2023 | RPM |
| Ubuntu 22.04, 24.04, or 26.04 | DEB |
| Debian 12 or 13 | DEB |
| Other Linux with glibc 2.28 or newer and systemd as PID 1 | Tarball |

CentOS 7 and Amazon Linux 2 have older glibc versions. Move to AlmaLinux 9 or Amazon Linux 2023. Upgrade Ubuntu 20.04 without ESM to 22.04 or later and Debian 11 to Debian 12 or later for a maintained system. Ubuntu 20.04 and Debian 11 can pass the installer’s glibc and systemd checks. The installer prints an upgrade warning and continues.

Use GNU tar if the installer needs to download and validate a tarball on your system.

### Install a downloaded package

Download one release for your system from the [Linux release channel](https://github.com/GumbyEnder/agent-relay/releases/tag/linux-channel). Put the chosen file in an otherwise empty directory and run the matching command there.

**AlmaLinux, Rocky, RHEL, Oracle Linux, Fedora, Amazon Linux 2023**

```sh
sudo dnf install ./beezilla-*-1."$(uname -m)".rpm
```

**Debian and Ubuntu**

```sh
sudo apt install ./beezilla_*-1_"$(dpkg --print-architecture)".deb
```

**Tarball**

```sh
tar -xzf ./beezilla-*-linux-"$(uname -m)".tar.gz
cd ./beezilla-*-linux-"$(uname -m)"
sudo ./install.sh --from-dir .
```

On Ubuntu 22.04 and later, `needrestart` can prompt about services and dpkg can ask how to merge an edited config. The one-line installer and the CLI updater use non-interactive options and keep your edited config. An update may leave the new package defaults in `beezilla.conf.dpkg-dist` (DEB) or `beezilla.conf.rpmnew` (RPM). Compare that file with `beezilla.conf` and merge the changes you want. The running service reads `beezilla.conf`.

## First setup

```sh
sudo beezilla setup
```

Open one of the links it prints. The `#code=` part at the end fills in the one-time code. Keep the link private. It works for 24 hours and can be used once.

The default HTTPS certificate is self-signed, so your browser may warn you. Open the certificate details in the browser and compare its SHA-256 fingerprint with **Server certificate fingerprint** from the terminal. Continue only if they match. After setup, `sudo beezilla status --json` shows the value as `certificate.fingerprint`. If you already have a public domain, you can set up a trusted certificate first.

Choose a password of 15–256 characters. A long phrase works. Common passwords and repeated phrases are rejected. After setup, BeeZilla opens Talk.

## Reach the server

By default, the gateway listens on all interfaces over HTTPS on TCP 7331. The application runtime has its own loopback port. It starts at `BZ_RUNTIME_PORT=17331` and scans nearby ports when needed. Only the gateway’s `BZ_LISTEN` port belongs in your public firewall. The installer leaves firewall rules alone unless you pass `--open-firewall`.

Choose one host firewall command if you want direct access on 7331.

**Firewalld**

```sh
sudo firewall-cmd --permanent --add-port=7331/tcp
sudo firewall-cmd --reload
```

**UFW**

```sh
sudo ufw allow 7331/tcp
```

You can also set the address and open the port through BeeZilla.

```sh
sudo beezilla listen :7331 --open-firewall
```

If your VPS has a cloud firewall or security group, add an inbound TCP rule there separately. For home access from outside your LAN, prefer a private tunnel or configure your router separately.

### Choose HTTPS

| Mode | When to use it | Command |
|---|---|---|
| Self-signed | A fresh install, a private server, or a server without a public certificate | `sudo beezilla tls self-signed` |
| Let's Encrypt | A server with a public IP or DNS name and free ports 80 and 443 | `sudo beezilla tls letsencrypt --open-firewall` |
| Reverse proxy | Caddy, nginx, Apache, cPanel, or Plesk already serves HTTPS | `sudo beezilla tls proxy` |
| Certificate files | You renew the certificate and key yourself | `sudo beezilla tls files --cert /etc/beezilla/fullchain.pem --key /etc/beezilla/privkey.pem` |
| Off | Local testing or a local tunnel that provides its own HTTPS | `sudo beezilla tls off` |

Let's Encrypt without a domain requests a short-lived certificate for the server’s public IP. For a DNS name, point its A or AAAA records at the server first. Run the following and enter the name when prompted.

```sh
printf 'BeeZilla DNS name: '
IFS= read -r domain
sudo beezilla tls letsencrypt --domain "$domain" --open-firewall
```

Allow TCP 80 and 443 at the cloud firewall. Port 80 serves the ACME HTTP-01 challenge. The gateway may serve a self-signed certificate while it waits for issuance. Use `sudo beezilla status` and `sudo beezilla logs -n 80` to check the result.

In files mode the service user needs read access to the certificate and private key. Use `root:beezilla` and mode `0640` for the key. The gateway reloads changed certificate files. Use a protected directory the systemd service can read, such as `/etc/beezilla/`.

Voice uses the browser microphone. Browsers require a secure context for microphone access, so use HTTPS for remote voice.

### Reverse proxy recipes

Run this on the server. It binds BeeZilla to `127.0.0.1:7331` and prints the configuration for your proxy.

```sh
printf 'BeeZilla DNS name: '
IFS= read -r domain
sudo beezilla tls proxy --domain "$domain"
```

Use the printed block for your proxy. The examples below show the same blocks with an example hostname and a placeholder. Use the server’s printed `X-BeeZilla-Proxy` value so the gateway can trust the proxy’s HTTPS and client address headers. Keep it private. Proxy mode reserves port 7331 for local traffic. Open the public HTTPS port for the proxy.

**Caddy**

```caddy
beezilla.example.org {
    reverse_proxy 127.0.0.1:7331 {
        header_up X-BeeZilla-Proxy REPLACE_WITH_PRINTED_SECRET
        flush_interval -1
    }
}
```

**nginx (inside the HTTPS server block)**

```nginx
location / {
    proxy_pass http://127.0.0.1:7331;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-BeeZilla-Proxy "REPLACE_WITH_PRINTED_SECRET";
    proxy_buffering off;
    proxy_read_timeout 3600s;
    client_max_body_size 1g;
}
```

**Apache / cPanel (inside the HTTPS virtual host)**

```apache
ProxyPreserveHost On
RequestHeader set X-Forwarded-Proto https
RequestHeader set X-BeeZilla-Proxy "REPLACE_WITH_PRINTED_SECRET"
ProxyPass / http://127.0.0.1:7331/ upgrade=websocket flushpackets=on timeout=3600
ProxyPassReverse / http://127.0.0.1:7331/
```

For cPanel/WHM, save the Apache snippet in `/etc/apache2/conf.d/userdata/ssl/2_4/<user>/<domain>/beezilla.conf`. Replace the user and domain with the cPanel account and site. Rebuild and reload Apache.

```sh
sudo /scripts/rebuildhttpdconf
sudo /scripts/restartsrv_httpd
```

For Plesk, use a dedicated HTTPS subdomain. Use **Apache & nginx Settings** for that subdomain. If Plesk has nginx forwarding to Apache, add the Apache snippet under **Additional Apache directives** for HTTPS. If you configure nginx directly, put the nginx block in the HTTPS vhost as its single `location /` block.

On an SELinux host, allow nginx or Apache to connect to the loopback upstream.

```sh
sudo setsebool -P httpd_can_network_connect 1
```

### Private access

For SSH, keep BeeZilla’s self-signed HTTPS on loopback.

```sh
sudo beezilla listen 127.0.0.1:7331
```

Run this on your own computer.

```sh
printf 'SSH login (user@server): '
IFS= read -r server
ssh -N -L 7331:127.0.0.1:7331 "$server"
```

Open `https://localhost:7331`. Keep the SSH session open while you use BeeZilla.

If you use Tailscale Serve on a private server, point it at the loopback service. With BeeZilla’s self-signed HTTPS mode, tell Tailscale to use the local HTTPS backend. The simpler `tailscale serve --bg 7331` form expects an HTTP backend.

```sh
sudo beezilla listen 127.0.0.1:7331
sudo tailscale serve --bg https+insecure://127.0.0.1:7331
```

Open the HTTPS URL that Tailscale prints. Access is scoped to your tailnet.

## Use BeeZilla

Open **Settings** in BeeZilla. Choose **My own key** and enter your provider details, or choose **Connect BeeZilla account** to use the account’s enabled services.

Start the device-code connection from Settings or use the terminal.

```sh
sudo beezilla connect
```

The Linux server uses `https://beezilla.net` for account access by default. To use another account service, set `BZ_CLOUD_URL` in `/etc/beezilla/beezilla.conf` and run `sudo systemctl restart beezilla`.

Open the printed approval link. Sign in on the BeeZilla website, compare the displayed device details and code, and approve only the request you started. The terminal command pauses an active service while you approve and restarts it afterward. Check the result with `sudo beezilla status`. Use `sudo beezilla disconnect` or **Your servers** on the website to remove the connection.

Without a BeeZilla account you can still sign in as the local owner and use your saved data, settings, and exports. Use your own provider keys for chat and other features that need an external provider. With no inference key or connected account, chat has no provider.

## Run, update, and back up

```sh
sudo beezilla status
sudo beezilla logs -n 80
sudo beezilla logs -f
sudo beezilla doctor
```

Press **Ctrl+C** to stop following logs. If you edit `/etc/beezilla/beezilla.conf` directly, apply it with `sudo systemctl restart beezilla`.

Check the release feed or apply the newest stable update.

```sh
sudo beezilla update
sudo beezilla update --apply
```

You can also download the newer package and use the package manager from the directory holding that release.

```sh
sudo dnf upgrade ./beezilla-*-1."$(uname -m)".rpm
```

```sh
sudo apt install ./beezilla_*-1_"$(dpkg --print-architecture)".deb
```

### Backup, restore, and migration

The backup command briefly stops the service and then starts it again. It writes a mode-0600 archive and prints its SHA-256 checksum. Keep the archive outside `/var/lib/beezilla`.

```sh
sudo beezilla backup "$PWD/beezilla-state.tar.gz"
sudo beezilla backup "$PWD/beezilla-migration.tar.gz" --include-secrets
```

The second archive can unlock saved API keys. Transfer it over SSH and store it somewhere private. For a migration, stop the old service with `sudo systemctl stop beezilla` after the final backup. Install BeeZilla on the new host and transfer the archive to it. Restore with the key, then review the listen, TLS, and proxy settings on the new host. The package configuration lives in `/etc/beezilla/beezilla.conf` and is separate from the state archive.

```sh
sudo beezilla restore "$PWD/beezilla-migration.tar.gz" --include-secrets
sudo beezilla status
```

For a usual restore with the same key already on the server, omit `--include-secrets`. Restore keeps the old state under `/var/lib/beezilla.before-restore-…` and prints the exact path. Wait until you have verified the new state before removing the old copy.

Change or reset the owner password from a terminal. This signs out every browser.

```sh
sudo beezilla password
```

### Uninstall

Choose the command for your package manager.

```sh
sudo dnf remove beezilla
```

```sh
sudo apt remove beezilla
```

Removal keeps `/var/lib/beezilla`. DEB purge also removes `/etc/beezilla`, including the encryption key. Preserve the key with your backups if you will need the saved credentials later.

For a tarball install, disable the service and remove the installed program and unit.

```sh
sudo systemctl disable --now beezilla
sudo unlink /usr/bin/beezilla
sudo rm -r /opt/beezilla /usr/share/beezilla/packaging /usr/share/doc/beezilla /usr/share/licenses/beezilla
sudo rm /usr/lib/systemd/system/beezilla.service /usr/lib/firewalld/services/beezilla.xml /usr/lib/sysusers.d/beezilla.conf
sudo systemctl daemon-reload
```

## Security

The public gateway exposes sign-in, first-time setup, their supporting routes and assets, and `/_bz/health`, which reports readiness as `ok`. Let's Encrypt mode also serves HTTP-01 challenges on port 80. Application pages, private APIs, logs, and account connection require a session. Setup closes when an owner exists.

A setup code works once and expires after 24 hours. Systemd prints the link without the code. An administrator gets the complete link from `sudo beezilla setup`. BeeZilla slows repeated sign-in failures and records client IPs in the journal. IPv6 throttling groups addresses by /64.

### Fail2ban

For a direct listener, install Fail2ban using your distribution’s packages. On EL systems this may require EPEL. RPM and DEB packages provide the optional jail and filter as documentation. Copy them to enable the jail. For a tarball install, use the [filter](packaging/fail2ban/beezilla.conf) and [jail](packaging/fail2ban/beezilla.local) from the source tree.

```sh
sudo install -m 0644 /usr/share/doc/beezilla/fail2ban/beezilla.conf /etc/fail2ban/filter.d/beezilla.conf
sudo install -m 0644 /usr/share/doc/beezilla/fail2ban/beezilla.local /etc/fail2ban/jail.d/beezilla.local
sudo systemctl enable --now fail2ban
sudo fail2ban-client reload
sudo fail2ban-client status beezilla
```

The example bans an IP for one hour after eight failures in ten minutes. Change `port = 7331` in the jail if you use a different inbound port. For a reverse proxy on another host, apply bans where the client traffic enters.

### SELinux, keys, and service permissions

Keep SELinux enforcing. The installer applies the system’s file labels under `/opt/beezilla`, `/var/lib/beezilla`, and `/etc/beezilla` with `restorecon`. On AlmaLinux 9.9 aarch64, the architect verified installation, labels, and removal with SELinux enforcing and observed no denials. To investigate denials, use `sudo beezilla doctor` and the audit log.

BeeZilla encrypts saved API keys and the device grant with the server key. An unreadable key prevents new credential saves unless plaintext storage was explicitly enabled. Keep the key with encrypted backups and restrict access to both.

Systemd runs BeeZilla as the unprivileged `beezilla` user. The unit permits writes to the state directory, gives the service a private temporary directory, hides home directories, and mounts the rest of the system read-only. It grants the capability needed for low TCP ports. Report vulnerabilities privately using the [security policy](../SECURITY.md).

## Troubleshooting

| Problem | What to do |
|---|---|
| The server works locally but times out from another machine | Check the listen address with `sudo beezilla status`. Open the gateway port in both the host firewall and the VPS firewall or security group. |
| The browser warns about the certificate | Compare its SHA-256 fingerprint with `sudo beezilla setup`. For a trusted public certificate use Let's Encrypt, a reverse proxy, or certificate files. |
| Let's Encrypt stays on the self-signed certificate | Allow inbound TCP 80 and 443 at the host, router, and cloud. Confirm DNS points to this server and nothing else owns ports 80 and 443. Read `sudo beezilla logs -n 80`. |
| nginx or Apache returns 502 | Check `sudo beezilla status` and the upstream at `127.0.0.1:7331`. On SELinux hosts, use `sudo setsebool -P httpd_can_network_connect 1` and check recent denials with `sudo beezilla doctor`. |
| You forgot the owner password | Run `sudo beezilla password`. Existing sessions end. |
| The setup code expired | Run `sudo beezilla setup --new-code` and open the new link. |
| “BeeZilla is starting” stays on screen on a 1 GB host | Give the first database start time, then run `sudo beezilla logs -n 80` and `free -h`. Check swap and memory pressure. Move to 2 GB of RAM if it keeps happening. |
| The disk is full | Run `df -h /opt /var/lib`. Free space on the affected filesystem, leave room for an upgrade and backup, and restart with `sudo systemctl restart beezilla`. |
| Times in the logs look wrong | Run `timedatectl status`. Restore time synchronization with `sudo timedatectl set-ntp true`. Use `sudo timedatectl set-timezone UTC` if you want server timestamps in UTC. |
| An update is missing | Run `sudo beezilla update` to refresh now. Check that the new version is stable and that DNS and HTTPS to GitHub work. The gateway normally checks five minutes after startup and about once a day thereafter. |

## Files on the server

| Path | Purpose | Owner / mode |
|---|---|---|
| `/opt/beezilla/node/` | Bundled Node.js | root, 0755 for directories |
| `/opt/beezilla/app/` | Local runtime and dependencies | root, 0755 for directories |
| `/opt/beezilla/app/linux/` | Gateway, CLI, and bundled tarball installer | root, 0755 for directories |
| `/opt/beezilla/VERSION` and `/opt/beezilla/BUILD.json` | Installed version and build details | root, 0644 |
| `/usr/bin/beezilla` | Link to the packaged CLI launcher | root |
| `/etc/beezilla/beezilla.conf` | Server settings | root:beezilla, 0640 |
| `/etc/beezilla/secret.key` | Key for saved credentials | root:beezilla, 0640 |
| `/var/lib/beezilla/data/` | Local database and settings | beezilla, 0700 |
| `/var/lib/beezilla/gateway/` | Owner, sessions, setup code, logs, device grant, and update cache | beezilla, 0700 |
| `/var/lib/beezilla/tls/` | Generated or ACME certificate bundles | beezilla, 0700 |
| `/usr/lib/systemd/system/beezilla.service` | Service unit | root, 0644 |
| `/usr/lib/firewalld/services/beezilla.xml` | Optional firewall service definition | root, 0644 |
| `/usr/share/doc/beezilla/fail2ban/` | Optional RPM/DEB jail and filter | root, files 0644 |

## Containers

The planned registry image is `ghcr.io/gumbyender/beezilla`. It will be available once a release workflow publishes it. Until then, build the image with Docker or Podman. The [Containerfile](container/Containerfile) uses an AlmaLinux 9 minimal base and supports amd64 and arm64. It verifies the release tarball using `SHA256SUMS`. The image runs as UID and GID 10001.

From the repository checkout, first place the release tarball and its `SHA256SUMS` in `dist-linux/`. This command asks which version you downloaded and builds the matching local image. Change `engine=docker` to `engine=podman` for Podman. With Podman the command builds in Docker image format, because Podman's default format drops the image's health check.

```sh
(
  set -eu
  engine=docker
  printf 'Release version: '
  IFS= read -r version
  case "$(uname -m)" in
    x86_64|amd64) arch=x86_64 ;;
    aarch64|arm64) arch=aarch64 ;;
    *) echo "Use an amd64 or arm64 host." >&2; exit 1 ;;
  esac
  archive="beezilla-${version}-linux-${arch}.tar.gz"
  context=$(mktemp -d)
  trap 'rm -r "$context"' EXIT
  cp linux/container/Containerfile "dist-linux/$archive" dist-linux/SHA256SUMS "$context/"
  format=
  [ "$engine" = podman ] && format=--format=docker
  "$engine" build ${format:+"$format"} --file "$context/Containerfile" \
    --build-arg "BEEZILLA_VERSION=$version" \
    --build-arg "BEEZILLA_TARBALL=$archive" \
    -t localhost/beezilla:local "$context"
)
```

For a published tarball, omit `BEEZILLA_TARBALL` and build from a context containing the Containerfile. The build fetches the tarball and checksum list for the requested version tag.

With Docker, start the local image using the [Compose file](container/compose.yaml).

```sh
BEEZILLA_IMAGE=localhost/beezilla:local docker compose -f linux/container/compose.yaml up -d
docker compose -f linux/container/compose.yaml logs beezilla
```

With Podman, run the local image directly.

```sh
podman run -d --name beezilla --stop-timeout 45 \
  -v beezilla-data:/var/lib/beezilla:Z -p 127.0.0.1:7331:7331 \
  -e BZ_PUBLIC_URL=https://localhost:7331 localhost/beezilla:local
podman logs beezilla
```

The setup code and full link appear in the container logs before owner setup. The named volume holds your state. On first start with no configured key file, container mode creates `/var/lib/beezilla/gateway/secret.key` with mode `0600`. Keep the volume when you replace the container.

Compose publishes port 7331 on loopback. To allow LAN access, change the published address and set `BEEZILLA_PUBLIC_URL` to the matching HTTPS URL. Docker-published ports can bypass UFW. Use the cloud firewall or Docker firewall rules for external access.

For Podman on AlmaLinux or RHEL, use the [Quadlet](container/beezilla.container) once the registry image is available. It publishes port 7331 on all host interfaces. For private access change its `PublishPort` to `127.0.0.1:7331:7331`.

```sh
sudo install -d /etc/containers/systemd
sudo install -m 0644 linux/container/beezilla.container /etc/containers/systemd/beezilla.container
sudo systemctl daemon-reload
sudo systemctl start beezilla.service
sudo journalctl -u beezilla.service -n 80
```

For rootless Podman, put the file in `~/.config/containers/systemd/` and use `systemctl --user`. Run `loginctl enable-linger "$USER"` for startup without an interactive login. Publish host ports 1024 and above.
