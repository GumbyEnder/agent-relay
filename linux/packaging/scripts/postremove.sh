#!/bin/sh

if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
    systemctl daemon-reload || printf '%s\n' 'BeeZilla could not reload the systemd unit files.' >&2
fi
if [ "${1:-}" = purge ]; then
    rm -rf /etc/beezilla || printf '%s\n' 'BeeZilla could not remove /etc/beezilla.' >&2
fi
case "${1:-}" in
    0|remove)
        printf '%s\n' \
            'BeeZilla kept /var/lib/beezilla (data) and /etc/beezilla/secret.key (unlocks saved keys) on purpose.' \
            'To delete the data, run sudo rm -rf -- /var/lib/beezilla' \
            'To delete the key, run sudo rm -f -- /etc/beezilla/secret.key' \
            'To delete the service user, run sudo userdel beezilla'
        ;;
    purge)
        printf '%s\n' 'BeeZilla data remains in /var/lib/beezilla. To erase it, run sudo rm -rf -- /var/lib/beezilla.'
        ;;
esac
exit 0
