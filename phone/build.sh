#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/server"
CGO_ENABLED=0 GOOS=android GOARCH=arm64 go build -o ../module/kugou-egress-server .
