#!/bin/sh

warn() {
    printf '%s\n' "$*" >&2
}

create_key() (
    umask 077
    key=/etc/beezilla/secret.key
    [ ! -L "$key" ] || exit 1
    if [ ! -e "$key" ]; then
        tmp=$(mktemp /etc/beezilla/.secret.key.XXXXXX) || exit 1
        trap 'rm -f "$tmp"' 0
        trap 'exit 1' HUP INT TERM
        if command -v od >/dev/null 2>&1; then
            bytes=$(od -An -v -tx1 -N 32 /dev/urandom) || exit 1
            hex=$(printf '%s' "$bytes" | tr -d '[:space:]')
        elif command -v hexdump >/dev/null 2>&1; then
            hex=$(hexdump -v -n 32 -e '1/1 "%02x"' /dev/urandom) || exit 1
        else
            exit 1
        fi
        case "$hex" in
            *[!0123456789abcdefABCDEF]*) exit 1 ;;
        esac
        [ "${#hex}" -eq 64 ] || exit 1
        printf '%s\n' "$hex" > "$tmp" && chown root:beezilla "$tmp" && chmod 0640 "$tmp" || exit 1
        # Use an atomic link so a concurrent install cannot overwrite an existing key.
        ln -T "$tmp" "$key" || [ -f "$key" ] || exit 1
    fi
    [ -f "$key" ] && [ ! -L "$key" ] && chown root:beezilla "$key" && chmod 0640 "$key"
)

if [ ! -L /etc/beezilla ] && install -d -o root -g beezilla -m 0750 /etc/beezilla; then
    if [ ! -L /etc/beezilla/beezilla.conf ] && [ -f /etc/beezilla/beezilla.conf ]; then
        chown root:beezilla /etc/beezilla/beezilla.conf && chmod 0640 /etc/beezilla/beezilla.conf ||
            warn 'BeeZilla could not set permissions on /etc/beezilla/beezilla.conf.'
    fi
    create_key || warn 'BeeZilla could not prepare its encryption key at /etc/beezilla/secret.key.'
else
    warn 'BeeZilla could not prepare /etc/beezilla.'
fi

if [ -L /var/lib/beezilla ] || ! install -d -o beezilla -g beezilla -m 0700 /var/lib/beezilla; then
    warn 'BeeZilla could not prepare its state directory at /var/lib/beezilla.'
fi

if command -v restorecon >/dev/null 2>&1; then
    if { command -v selinuxenabled >/dev/null 2>&1 && selinuxenabled; } || [ -e /sys/fs/selinux/enforce ]; then
        restorecon -R /opt/beezilla /var/lib/beezilla /etc/beezilla ||
            warn 'BeeZilla could not restore its SELinux labels.'
    fi
fi

if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
    systemctl daemon-reload || warn 'BeeZilla could not reload the systemd unit files.'
    if [ "${BEEZILLA_NO_START:-0}" != 1 ]; then
        if [ "${1:-}" = 1 ] || [ "${1:-}" = install ] ||
            { [ "${1:-}" = configure ] && [ -z "${2:-}" ]; }; then
            systemctl enable --now beezilla || warn 'BeeZilla could not enable or start its service.'
        else
            systemctl try-restart beezilla || warn 'BeeZilla could not restart its service.'
        fi
    fi
else
    printf '%s\n' 'BeeZilla skipped service activation because systemd is unavailable.'
fi
printf '%s\n' 'To get the setup link and one-time code, run sudo beezilla setup after the service starts.'
exit 0
