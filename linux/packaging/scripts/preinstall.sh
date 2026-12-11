#!/bin/sh
set -eu

fail() {
    printf 'BeeZilla could not create its system account. %s\n' "$*" >&2
    exit 1
}

if ! getent group beezilla >/dev/null; then
    if command -v groupadd >/dev/null 2>&1; then
        groupadd -r beezilla || getent group beezilla >/dev/null || fail 'Creating the group failed.'
    elif command -v addgroup >/dev/null 2>&1; then
        addgroup --system beezilla || getent group beezilla >/dev/null || fail 'Creating the group failed.'
    else
        fail 'Install the system group management tools and try again.'
    fi
fi

if ! id -u beezilla >/dev/null 2>&1; then
    if command -v useradd >/dev/null 2>&1; then
        useradd -r -g beezilla -d /var/lib/beezilla -s /sbin/nologin -M -c 'BeeZilla server' beezilla ||
            id -u beezilla >/dev/null 2>&1 || fail 'Creating the user failed.'
    elif command -v adduser >/dev/null 2>&1; then
        adduser --system --ingroup beezilla --home /var/lib/beezilla --shell /sbin/nologin             --no-create-home --gecos 'BeeZilla server' beezilla ||
            id -u beezilla >/dev/null 2>&1 || fail 'Creating the user failed.'
    else
        fail 'Install the system user management tools and try again.'
    fi
fi

group_entry=$(getent group beezilla)
group_fields=${group_entry#*:*:}
if [ "$(id -u beezilla)" -eq 0 ] || [ "${group_fields%%:*}" -eq 0 ] ||
    [ "$(id -g beezilla)" != "${group_fields%%:*}" ]; then
    fail 'The existing user and group must be non-root and the beezilla group must be primary.'
fi
