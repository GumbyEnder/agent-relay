#!/bin/sh

case "${1:-}" in
    0|remove|purge)
        if command -v systemctl >/dev/null 2>&1; then
            if [ -d /run/systemd/system ]; then
                systemctl stop beezilla || printf '%s\n' 'BeeZilla could not stop its service.' >&2
            fi
            systemctl disable beezilla || printf '%s\n' 'BeeZilla could not disable its service.' >&2
        fi
        ;;
esac
exit 0
