#!/bin/sh
# First-run setup for jvinu Home (docker compose --profile home). Runs before jvinu on
# every `up` and only ever creates what's missing, so an existing master key (and the
# connections sealed under it) is kept.
#
#   /data/secret  jvinu's master key (JVINU_SECRET), unless .env sets one
#   /data/home    says this data volume is a jvinu Home: jvinu then makes the Photos and
#                 Documents storage and is reached only through Caddy
#
# Nothing secret is printed.
set -eu
umask 077
cd /data

if [ ! -s secret ]; then
  # 48 random bytes, base64: 64 characters.
  head -c 48 /dev/urandom | base64 | tr -d '\n' > secret.tmp
  mv secret.tmp secret
  echo "created the master key in the jvinu-data volume"
fi
[ -e home ] || : > home

# jvinu runs as uid 1000 (the node user) and must be the only one to read its key.
chown 1000:1000 secret home
chmod 600 secret home
