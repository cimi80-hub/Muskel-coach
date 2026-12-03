#!/usr/bin/env bash
set -euo pipefail
: "${NETCUP_HOST:?Missing host}" "${NETCUP_USER:?Missing user}" "${NETCUP_SSH_KEY:?Missing private key}" "${NETCUP_KNOWN_HOSTS:?Missing verified host key}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
umask 077
printf '%s\n' "$NETCUP_SSH_KEY" > "$work/key"
printf '%s\n' "$NETCUP_KNOWN_HOSTS" > "$work/known_hosts"
printf 'pwd\nls\n' | sftp -b - -i "$work/key" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$work/known_hosts" "$NETCUP_USER@$NETCUP_HOST"
