#!/bin/sh
set -eu

default_feed=https://github.com/GumbyEnder/agent-relay/releases/download/linux-channel
feed=${BZ_LINUX_FEED_URL:-$default_feed}
format=
offline=
listen=
version=
version_feed=
open_firewall=0
no_start=${BEEZILLA_NO_START:-0}

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

usage() {
    printf '%s\n' 'Usage: install.sh [--version X] [--format rpm|deb|tar] [--from-dir DIR]' \
        '                  [--listen ADDR] [--open-firewall] [--no-start] [--yes]'
}

valid_version() {
    printf '%s\n' "$1" | awk -F . 'NR == 1 && NF == 3 && $0 ~ /^[0-9]+\.[0-9]+\.[0-9]+$/ {ok=1} END {exit !(ok && NR == 1)}'
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --help|-h) usage; exit 0 ;;
        --version|--format|--from-dir|--listen)
            [ "$#" -ge 2 ] && [ -n "$2" ] || fail "Pass a value to $1."
            case "$1" in
                --version) version=$2 ;;
                --format) format=$2 ;;
                --from-dir) offline=$2 ;;
                --listen) listen=$2 ;;
            esac
            shift
            ;;
        --open-firewall) open_firewall=1 ;;
        --no-start) no_start=1 ;;
        --yes) ;; # The installer and package managers already run noninteractively.
        *) usage >&2; fail "Unknown installer option $1." ;;
    esac
    shift
done

[ "$(id -u)" -eq 0 ] || fail 'Run this installer with sudo, for example sudo ./install.sh --from-dir . or curl -fsSL <feed>/install.sh | sudo sh.'
arch=$(uname -m)
case "$arch" in
    x86_64|aarch64) ;;
    *) fail "BeeZilla does not support the $arch architecture. Use x86_64 or aarch64." ;;
esac
case "$format" in
    ''|rpm|deb|tar) ;;
    *) fail "Unknown package format $format. Choose rpm, deb, or tar." ;;
esac
[ -z "$version" ] || valid_version "$version" || fail 'Pass a three-part release version to --version, for example 0.3.7.'

if [ -n "$listen" ]; then
    case "$listen" in
        :*) listen=0.0.0.0$listen ;;
        *:*) ;;
        *) listen=$listen:7331 ;;
    esac
    if ! printf '%s\n' "$listen" | awk -F : '
        NR == 1 && $0 ~ /^([[:alnum:]_.-]+|\[[0-9A-Fa-f:.]+\]):[0-9]+$/ && $NF >= 1 && $NF <= 65535 {ok=1}
        END {exit !(ok && NR == 1)}
    '; then
        fail 'Pass a hostname or IP and a valid port to --listen, such as 127.0.0.1:7331 or [::1]:7331.'
    fi
fi

glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '$1 == "glibc" {print $2}')
if [ -z "$glibc" ]; then
    glibc=$(ldd --version 2>&1 | awk 'NR == 1 && tolower($0) ~ /glibc|gnu libc|gnu c library/ {print $NF}')
fi
if ! printf '%s\n' "$glibc" | awk -F . '
    $1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+$/ && ($1 > 2 || ($1 == 2 && $2 >= 28)) {ok=1}
    END {exit !ok}
'; then
    fail "BeeZilla requires glibc 2.28 or newer (detected ${glibc:-none}). CentOS 7 and Amazon Linux 2 are too old. Use AlmaLinux 8 or later, Amazon Linux 2023, or a current Debian or Ubuntu release."
fi
if ! { IFS= read -r pid1 < /proc/1/comm && [ "$pid1" = systemd ] && command -v systemctl >/dev/null 2>&1; }; then
    fail 'BeeZilla requires systemd as PID 1. For containers, use the Linux container files from https://github.com/GumbyEnder/agent-relay/tree/main/linux.'
fi

for path in /opt /var/lib; do
    check_path=$path
    [ -d "$check_path" ] || check_path=${path%/*}
    free=$(LC_ALL=C df -Pk "${check_path:-/}" | awk 'NR == 2 {print $4}')
    case "$free" in
        ''|*[!0-9]*) fail "BeeZilla could not measure the free space for $path." ;;
    esac
    [ "$free" -ge 614400 ] || fail "BeeZilla needs at least 600 MB free in $path."
done

family() {
    case "$1" in
        almalinux|rocky|rhel|ol|centos|fedora|amzn|opensuse*|sles|suse) printf '%s\n' rpm ;;
        debian|ubuntu|linuxmint|pop|raspbian) printf '%s\n' deb ;;
    esac
}

ID=
ID_LIKE=
VERSION_ID=
if [ -r /etc/os-release ]; then
    # This file is supplied by the host OS and is shell-compatible.
    # shellcheck disable=SC1091
    . /etc/os-release
fi
case "$ID:$VERSION_ID" in
    ubuntu:20.04|ubuntu:20.04.*)
        printf '%s\n' 'Ubuntu 20.04 no longer receives regular security updates outside ESM, so upgrade to Ubuntu 22.04 or later.' >&2
        ;;
    debian:11|debian:11.*)
        printf '%s\n' 'Debian 11 no longer receives regular security updates, so upgrade to Debian 12 or later.' >&2
        ;;
esac
os_family=$(family "$ID")
if [ -z "$os_family" ]; then
    # ID_LIKE is an ordered, space-separated list of distribution IDs.
    set -f
    for related in $ID_LIKE; do
        os_family=$(family "$related")
        [ -z "$os_family" ] || break
    done
    set +f
fi

umask 077
temp=$(mktemp -d /tmp/beezilla-install.XXXXXX) || fail 'BeeZilla could not create a temporary directory.'
config_temp=
opt_temp=
cleanup() {
    rm -rf "$temp"
    [ -z "$config_temp" ] || rm -f "$config_temp"
    if [ -n "$opt_temp" ]; then
        rm -rf "$opt_temp/new"
        # Leave any previous runtime available for recovery if a rollback failed.
        rmdir "$opt_temp" 2>/dev/null || :
    fi
}
trap cleanup 0
trap 'exit 1' HUP INT TERM

validate_tree_links() {
    find "$1" -type l -exec sh -c '
        base=$1; shift
        for file do
            target=$(readlink -- "$file") || exit 1
            case "$target" in /*) exit 1 ;; esac
            [ -e "$file" ] || exit 1
            target=$(realpath "$file") || exit 1
            case "$target" in "$base"|"$base"/*) ;; *) exit 1 ;; esac
        done
    ' sh "$1" {} + ||
        fail 'A BeeZilla input contains a symbolic link that does not stay inside the input directory.'
}

stage_offline() {
    original=$(CDPATH='' cd -P -- "$1" && pwd -P) || fail "BeeZilla could not open $1."
    snapshot=$2
    mkdir -m 0700 "$snapshot" && cp -a -- "$original/." "$snapshot/" && chmod 0700 "$snapshot" ||
        fail 'BeeZilla could not snapshot the offline inputs.'
    # cp -a preserves links without following them. Validate only the private
    # snapshot, so the source cannot swap a link after the check.
    special=$(find "$snapshot" ! -type d ! -type f ! -type l -print) ||
        fail 'BeeZilla could not inspect the offline inputs.'
    [ -z "$special" ] || fail 'The offline inputs must contain only regular files, directories, and internal links.'
    validate_tree_links "$snapshot"
}

if [ -n "$offline" ]; then
    stage_offline "$offline" "$temp/offline"
    offline=$temp/offline
    if [ -f "$offline/opt/beezilla/VERSION" ]; then
        [ -z "$format" ] || [ "$format" = tar ] || fail 'An unpacked BeeZilla archive requires --format tar.'
        format=tar
        unpacked=$offline
    fi
fi

rpm_manager=
for manager in dnf yum zypper; do
    if command -v "$manager" >/dev/null 2>&1; then
        rpm_manager=$manager
        break
    fi
done

if [ -z "$format" ]; then
    case "$os_family" in
        rpm) [ -z "$rpm_manager" ] || format=rpm ;;
        deb) ! command -v apt-get >/dev/null 2>&1 || format=deb ;;
    esac
    format=${format:-tar}
fi
case "$format" in
    rpm) [ -n "$rpm_manager" ] || fail 'Installing an RPM requires dnf, yum, or zypper. Use --format tar on this server.' ;;
    deb) command -v apt-get >/dev/null 2>&1 || fail 'Installing a DEB requires apt-get. Use --format tar on this server.' ;;
esac
printf 'Selected the %s package for %s%s on %s.\n' "$format" "${ID:-this Linux distribution}" "${VERSION_ID:+ $VERSION_ID}" "$arch"


check_download_url() {
    case "$1" in
        https://*) return 0 ;;
        http://*) [ "${BZ_ALLOW_HTTP_FEED:-0}" = 1 ] && return 0 ;;
    esac
    fail 'BeeZilla requires HTTPS for release feeds and package downloads. Set BZ_ALLOW_HTTP_FEED=1 only for an intentional HTTP test feed.'
}

download() {
    check_download_url "$1"
    protocols='=https'
    [ "${BZ_ALLOW_HTTP_FEED:-0}" != 1 ] || protocols='=http,https'
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL --proto "$protocols" --proto-redir "$protocols" --max-time 600 --max-filesize 1073741824 -o "$2" -- "$1"
    elif command -v wget >/dev/null 2>&1; then
        if [ "$protocols" = '=https' ]; then
            wget --https-only --timeout=60 -q -O "$2" -- "$1"
        else
            wget --timeout=60 -q -O "$2" -- "$1"
        fi
    else
        fail 'Install curl or wget, or use --from-dir for an offline install.'
    fi
}

validate_tarball() {
    # GNU tar's escaped listing makes each entry one record. Reject escape
    # sequences and special entry types whose interpretation could differ
    # between the listing and extraction.
    LC_ALL=C tar --absolute-names --quoting-style=escape -tzf "$1" > "$temp/archive-names" &&
    LC_ALL=C awk '
        /^\// || /\\/ || /(^|\/)\.\.(\/|$)/ || !length {exit 1}
        END {if (!NR) exit 1}
    ' "$temp/archive-names" &&
    LC_ALL=C tar --absolute-names --numeric-owner --quoting-style=escape -tvzf "$1" > "$temp/archive-detail" &&
    LC_ALL=C awk '
        {
            type = substr($0, 1, 1)
            if (type == "-" || type == "d") next
            if (type != "l") exit 1
            line = $0
            for (i = 0; i < 5; i++) if (!sub(/^[^[:space:]]+[[:space:]]+/, "", line)) exit 1
            if (split(line, link, " -> ") != 2 || link[2] ~ /^\// || link[2] ~ /\\/) exit 1
            source = link[1]
            sub(/^\.\//, "", source)
            if (source !~ /\//) exit 1
            depth = split(source, stack, "/") - 1
            n = split(link[2], target, "/")
            seenChild = 0
            for (i = 1; i <= n; i++) {
                if (target[i] == "" || target[i] == ".") continue
                if (target[i] == "..") {
                    if (seenChild || --depth < 1) exit 1
                } else seenChild = 1
            }
        }
    ' "$temp/archive-detail" ||
        fail 'The BeeZilla tarball contains an unsafe path, symbolic link, or archive entry.'
}

read_manifest() {
    # Parse the feed's JSON schema with POSIX awk so minimal servers need no JSON tool.
    # Each download row is a flat object. Select its fields independently of order.
    LC_ALL=C awk -v arch="$arch" -v format="$format" '
        function token(  value) {
            sub(/^[[:space:]]+/, "", json)
            if (!match(json, /^([{}\[\]:,]|"([^"\\]|\\.)*"|[0-9]+)/)) exit 1
            value = substr(json, 1, RLENGTH)
            json = substr(json, RLENGTH + 1)
            return value
        }
        function expect(value) {
            if (token() != value) exit 1
        }
        function string(value) {
            if (substr(value, 1, 1) != "\"") exit 1
            return substr(value, 2, length(value) - 2)
        }
        function rows(  nextToken, key, value) {
            expect("[")
            nextToken = token()
            while (nextToken == "{") {
                for (key in row) delete row[key]
                do {
                    key = string(token())
                    expect(":")
                    value = token()
                    if (key in row || value !~ /^["0-9]/) exit 1
                    row[key] = value
                    nextToken = token()
                } while (nextToken == ",")
                if (nextToken != "}") exit 1
                if (row["arch"] == "\"" arch "\"" && row["format"] == "\"" format "\"") {
                    if (++matches > 1) exit 1
                    name = string(row["name"])
                    checksum = string(row["sha256"])
                    url = string(row["url"])
                }
                nextToken = token()
                if (nextToken == "]") return
                if (nextToken != ",") exit 1
                nextToken = token()
                if (nextToken != "{") exit 1
            }
            if (nextToken != "]") exit 1
        }
        { json = json $0 "\n" }
        END {
            expect("{")
            do {
                key = string(token())
                expect(":")
                if (key == "files") {
                    if (seenFiles++) exit 1
                    rows()
                } else {
                    value = string(token())
                    if (key == "version") {
                        if (seenVersion++) exit 1
                        version = value
                    }
                }
                nextToken = token()
            } while (nextToken == ",")
            if (nextToken != "}" || json !~ /^[[:space:]]*$/ || !seenVersion || !seenFiles) exit 1
            if (version !~ /^[0-9]+\.[0-9]+\.[0-9]+$/) exit 1
            print version
            if (matches == 0) exit
            if (name !~ /^[a-zA-Z0-9_.-]+$/ || name ~ /^\./ || length(checksum) != 64 || checksum !~ /^[a-fA-F0-9]+$/ ||
                url !~ /^https?:\/\/[^[:space:]\\"]+$/) exit 1
            print name
            print tolower(checksum)
            print url
        }
    ' "$1" > "$temp/selection"
}

verify_package() {
    if command -v sha256sum >/dev/null 2>&1; then
        result=$(sha256sum < "$1") || fail "BeeZilla could not checksum $name."
    elif command -v shasum >/dev/null 2>&1; then
        result=$(shasum -a 256 < "$1") || fail "BeeZilla could not checksum $name."
    else
        fail 'Install sha256sum or shasum before installing BeeZilla.'
    fi
    [ "${result%% *}" = "$checksum" ] || fail "SHA-256 mismatch for $name. BeeZilla will not install this file."
    printf 'Verified SHA-256 for %s.\n' "$name"
}

if [ -z "${unpacked:-}" ]; then
    if [ -n "$offline" ]; then
        manifest=$offline/linux.json
        [ -r "$manifest" ] || fail "BeeZilla could not read $manifest. Use a distribution directory with linux.json or an unpacked BeeZilla tarball."
    else
        manifest=$temp/linux.json
        feed=${feed%/}
        if [ -n "$version" ]; then
            case "$feed" in
                */linux-channel)
                    feed=${feed%/*}/linux-v$version
                    version_feed=$feed
                    ;;
            esac
        fi
        download "$feed/linux.json" "$manifest" || fail "BeeZilla could not download $feed/linux.json."
    fi

    read_manifest "$manifest" || fail "BeeZilla could not read a valid release manifest from $manifest."
    release=$(sed -n '1p' "$temp/selection")
    [ -z "$version" ] || [ "$release" = "$version" ] ||
        fail "The manifest offers BeeZilla $release, but you requested $version."
    version=$release
    name=$(sed -n '2p' "$temp/selection")
    checksum=$(sed -n '3p' "$temp/selection")
    url=$(sed -n '4p' "$temp/selection")
    [ -n "$name" ] || fail "BeeZilla $version has no $format package for $arch."
    case "$format:$name" in
        rpm:"beezilla-$version-1.$arch.rpm"|tar:"beezilla-$version-linux-$arch.tar.gz") ;;
        deb:"beezilla_${version}-1_amd64.deb") [ "$arch" = x86_64 ] || fail "Unexpected package name $name for $arch." ;;
        deb:"beezilla_${version}-1_arm64.deb") [ "$arch" = aarch64 ] || fail "Unexpected package name $name for $arch." ;;
        *) fail "The release manifest names an unexpected package for $arch and $format."
    esac
    check_download_url "$url"
    package=$temp/$name
    if [ -n "$offline" ]; then
        cp "$offline/$name" "$package" || fail "BeeZilla could not copy $offline/$name."
    else
        # The archived manifest also serves the rolling channel. A pinned install
        # needs the archived package after that channel prunes older assets.
        [ -z "$version_feed" ] || url=$version_feed/$name
        download "$url" "$package" || fail "BeeZilla could not download $url."
    fi
    verify_package "$package"
    if [ "$format" = tar ]; then
        validate_tarball "$package"
        tar -xzf "$package" -C "$temp" --no-same-owner --no-same-permissions ||
            fail "BeeZilla could not unpack $name."
        unpacked=$temp/beezilla-$version-linux-$arch
        validate_tree_links "$unpacked"
    fi
fi

action=install
[ ! -f /opt/beezilla/VERSION ] || action=upgrade

install_tar() {
    source=$1
    scripts=$source/usr/share/beezilla/packaging
    [ -f "$source/opt/beezilla/VERSION" ] && [ -f "$source/opt/beezilla/app/linux/gateway.mjs" ] &&
        [ -x "$source/opt/beezilla/node/bin/node" ] && [ -x "$source/opt/beezilla/bin/beezilla-gateway" ] ||
        fail 'The unpacked BeeZilla archive is incomplete.'
    tar_version=$(cat "$source/opt/beezilla/VERSION")
    valid_version "$tar_version" && { [ -z "$version" ] || [ "$tar_version" = "$version" ]; } ||
        fail "The unpacked runtime has an unexpected version ($tar_version)."
    version=$tar_version
    header=$(od -An -tx1 -N20 "$source/opt/beezilla/node/bin/node") || fail 'BeeZilla could not read the bundled Node.js ELF header.'
    # Split the hexadecimal bytes from od into positional arguments.
    # shellcheck disable=SC2086
    set -- $header
    case "${1:-} ${2:-} ${3:-} ${4:-} ${5:-} ${6:-}:$arch:${19:-}${20:-}" in
        '7f 45 4c 46 02 01:x86_64:3e00'|'7f 45 4c 46 02 01:aarch64:b700') ;;
        *) fail "The unpacked Node.js runtime does not match $arch." ;;
    esac
    sh "$scripts/preinstall.sh" "$action" || fail 'BeeZilla could not prepare its service account.'
    install -d /opt
    opt_temp=$(mktemp -d /opt/.beezilla-install.XXXXXX) || fail 'BeeZilla could not stage the installation under /opt.'
    cp -RP "$source/opt/beezilla" "$opt_temp/new" || fail 'BeeZilla could not copy the runtime to /opt.'
    chown -hR root:root "$opt_temp/new" && chmod -R u=rwX,go=rX "$opt_temp/new" ||
        fail 'BeeZilla could not secure the staged runtime under /opt.'

    install -d -o root -g beezilla -m 0750 /etc/beezilla
    if [ ! -e /etc/beezilla/beezilla.conf ] && [ ! -L /etc/beezilla/beezilla.conf ]; then
        install -o root -g beezilla -m 0640 "$source/etc/beezilla/beezilla.conf" /etc/beezilla/beezilla.conf
    fi
    for path in usr/lib/systemd/system/beezilla.service usr/lib/firewalld/services/beezilla.xml \
        usr/lib/sysusers.d/beezilla.conf usr/share/doc/beezilla/README.md usr/share/doc/beezilla/LICENSE \
        usr/share/licenses/beezilla/NODE-LICENSE; do
        install -D -o root -g root -m 0644 "$source/$path" "/$path" ||
            fail "BeeZilla could not install /$path."
    done
    for step in preinstall postinstall preremove postremove; do
        path=usr/share/beezilla/packaging/$step.sh
        install -D -o root -g root -m 0755 "$source/$path" "/$path" ||
            fail "BeeZilla could not install /$path."
    done
    install -d /usr/bin
    ln -sfnT /opt/beezilla/bin/beezilla /usr/bin/beezilla

    if [ -e /opt/beezilla ]; then
        mv -T /opt/beezilla "$opt_temp/previous" || fail 'BeeZilla could not move the previous runtime aside.'
    fi
    if ! mv -T "$opt_temp/new" /opt/beezilla; then
        if [ -e "$opt_temp/previous" ]; then
            mv -T "$opt_temp/previous" /opt/beezilla ||
                fail "BeeZilla could not restore the previous runtime from $opt_temp/previous."
        fi
        fail 'BeeZilla could not install the runtime under /opt.'
    fi
    rm -rf "$opt_temp/previous"
    BEEZILLA_NO_START=1 sh /usr/share/beezilla/packaging/postinstall.sh "$action"
}

case "$format" in
    rpm)
        case "$rpm_manager" in
            zypper)
                BEEZILLA_NO_START=1 zypper --non-interactive install --allow-unsigned-rpm "$package" ||
                    fail 'Zypper could not install the BeeZilla RPM.'
                ;;
            *)
                BEEZILLA_NO_START=1 "$rpm_manager" install -y "$package" ||
                    fail "$rpm_manager could not install the BeeZilla RPM."
                ;;
        esac
        ;;
    deb)
        (
            cd "$temp"
            BEEZILLA_NO_START=1 DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a NEEDRESTART_SUSPEND=1 \
                apt-get install -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold "./$name" </dev/null
        ) || fail 'APT could not install the BeeZilla DEB.'
        ;;
    tar) install_tar "$unpacked" ;;
esac

config=/etc/beezilla/beezilla.conf
if [ -n "$listen" ]; then
    [ -f "$config" ] && [ ! -L "$config" ] || fail "BeeZilla could not edit $config."
    config_temp=$(mktemp /etc/beezilla/.beezilla.conf.XXXXXX) || fail "BeeZilla could not stage an update to $config."
    awk -v listen="$listen" '!/^[[:space:]]*BZ_LISTEN[[:space:]]*=/ {print} END {print "BZ_LISTEN=" listen}' "$config" > "$config_temp" &&
        chown root:beezilla "$config_temp" && chmod 0640 "$config_temp" &&
        mv -f "$config_temp" "$config" || fail "BeeZilla could not update $config."
    if command -v restorecon >/dev/null 2>&1 &&
        { { command -v selinuxenabled >/dev/null 2>&1 && selinuxenabled; } || [ -e /sys/fs/selinux/enforce ]; }; then
        restorecon "$config" || printf '%s\n' "BeeZilla could not restore the SELinux label on $config." >&2
    fi
fi

setting() {
    [ -r "$config" ] || return 0
    awk -v key="$1" '
        $0 ~ ("^[[:space:]]*" key "[[:space:]]*=") {
            value = $0
            sub(/^[^=]*=[[:space:]]*/, "", value)
            sub(/[[:space:]]*$/, "", value)
            first = substr(value, 1, 1)
            if ((first == "\"" || first == sprintf("%c", 39)) && first == substr(value, length(value))) {
                value = substr(value, 2, length(value) - 2)
            }
        }
        END { print value }
    ' "$config"
}

configured=$(setting BZ_LISTEN)
configured=${configured:-:7331}
public_url=$(setting BZ_PUBLIC_URL)
tls=$(setting BZ_TLS)
tls=${tls:-self-signed}
[ "$tls" != letsencrypt ] || configured=:443
scheme=http
case "$tls" in
    self-signed|files|letsencrypt) scheme=https ;;
esac
firewall_status=0
if [ "$open_firewall" = 1 ]; then
    ports=${configured##*:}
    [ "$tls" != letsencrypt ] || ports='80 443'
    [ -n "$ports" ] || fail 'The configured BeeZilla listen address needs a numeric TCP port.'
    for port in $ports; do
        case "$port" in
            ''|*[!0-9]*) fail 'The configured BeeZilla listen address needs a numeric TCP port.' ;;
        esac
        [ "${#port}" -le 5 ] && [ "$port" -gt 0 ] && [ "$port" -le 65535 ] ||
            fail 'The configured BeeZilla listen port must be from 1 through 65535.'
    done
    if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
        for port in $ports; do
            # Update each ruleset directly. A reload erases unrelated runtime-only rules.
            firewall-cmd --permanent --add-port="$port/tcp" ||
                { printf '%s\n' "Firewalld could not persist the rule for TCP port $port." >&2; firewall_status=1; }
            firewall-cmd --add-port="$port/tcp" ||
                { printf '%s\n' "Firewalld could not open TCP port $port in the running firewall." >&2; firewall_status=1; }
        done
    elif command -v ufw >/dev/null 2>&1 && LC_ALL=C ufw status 2>/dev/null | awk \
        '/^Status:[[:space:]]+active[[:space:]]*$/ {active=1} END {exit !active}'; then
        for port in $ports; do
            ufw allow "$port/tcp" ||
                { printf '%s\n' "UFW could not allow BeeZilla on TCP port $port." >&2; firewall_status=1; }
        done
    else
        printf '%s\n' "To allow BeeZilla with nftables, allow these TCP ports in your existing ingress chain: $ports."
    fi
fi

systemctl daemon-reload || fail 'BeeZilla was installed, but systemd could not reload its unit files.'
if [ "$no_start" = 1 ]; then
    printf '%s\n' 'BeeZilla skipped service activation because --no-start was set.'
elif [ "$action" = install ]; then
    systemctl enable --now beezilla || fail 'BeeZilla was installed, but systemd could not enable or start its service.'
else
    systemctl try-restart beezilla || fail 'BeeZilla was installed, but systemd could not restart its service.'
fi

host=${configured%:*}
port=${configured##*:}
case "$host" in
    ''|0.0.0.0|'[::]') host=$(uname -n) ;;
esac
setup_url=${public_url:-$scheme://$host:$port}
printf 'BeeZilla %s is configured to listen on %s.\n' "$version" "$configured"
service_state=$(systemctl is-active beezilla 2>/dev/null || :)
printf 'BeeZilla systemd service state: %s.\n' "${service_state:-unavailable}"
if [ "$service_state" = inactive ]; then
    printf '%s\n' 'Start it with sudo systemctl enable --now beezilla.'
fi
printf 'Setup link for a new owner: %s/_bz/setup\n' "${setup_url%/}"
printf '%s\n' 'Run sudo beezilla setup to get the one-time code. If the setup command is unavailable, check sudo journalctl -u beezilla.'
case "$configured" in
    127.0.0.1:*|localhost:*)
        printf 'For private access, run ssh -L %s:127.0.0.1:%s user@server, then open %s://localhost:%s.\n' "$port" "$port" "$scheme" "$port"
        if [ -f /opt/beezilla/app/linux/cli.mjs ]; then
            printf '%s\n' 'For network access, run sudo beezilla listen 0.0.0.0:7331 --open-firewall.'
        else
            printf '%s\n' 'For network access, set BZ_LISTEN=0.0.0.0:7331 in /etc/beezilla/beezilla.conf, restart with sudo systemctl restart beezilla, and allow TCP port 7331 in your firewall.'
        fi
        ;;
esac
exit "$firewall_status"
