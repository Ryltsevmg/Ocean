#!/bin/sh
set -eu
umask 077
mkdir -p /tmp/relay
printf '%s' "${RELAY_TOKEN_B64:?}" | base64 -d > /tmp/relay/token
printf '%s' "${RELAY_CONTROL_CERT_B64:?}" | base64 -d > /tmp/relay/control.crt
printf '%s' "${RELAY_CONTROL_KEY_B64:?}" | base64 -d > /tmp/relay/control.key
unset RELAY_CONTROL_CERT_B64 RELAY_CONTROL_KEY_B64 RELAY_TOKEN_B64
grep -Eq '^[a-f0-9]{64}$' /tmp/relay/token
frps verify -c /opt/relay/frps.toml
nginx -t -c /opt/relay/nginx.conf
frps -c /opt/relay/frps.toml &
control=$!
nginx -c /opt/relay/nginx.conf -g 'daemon off;' &
web=$!
trap 'kill -TERM "$control" "$web" 2>/dev/null || true; wait; exit 0' INT TERM
wait -n || true
kill -TERM "$control" "$web" 2>/dev/null || true
wait
exit 1
