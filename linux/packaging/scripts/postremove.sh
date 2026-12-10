#!/bin/sh

if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
    systemctl daemon-reload || printf '%s\n' 'BeeZilla could not reload the systemd unit files.' >&2
fi
if [ "${1:-}" = purge ]; then
    rm -rf /etc/beezilla || printf '%s\n' 'BeeZilla could not remove /etc/beezilla.' >&2
fi
case "${1:-}" in
    0|remove|purge)
        printf '%s\n' 'BeeZilla data remains in /var/lib/beezilla. To erase it, run sudo rm -rf /var/lib/beezilla.'
        ;;
esac
exit 0
