#!/usr/bin/env bash
# Makes deploy/interest-book.tar.gz, the one file to upload to the online server. Never includes data.
set -euo pipefail
cd "$(dirname "$0")/.."
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/interest-book/server"
cp deploy/setup.sh "$T/interest-book/"
cp -r server/src server/public server/download server/package.json server/package-lock.json "$T/interest-book/server/"
tar -czf deploy/interest-book.tar.gz -C "$T" interest-book
tar -tzf deploy/interest-book.tar.gz
