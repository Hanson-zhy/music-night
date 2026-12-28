#!/system/bin/sh
MODDIR=${0%/*}
. "$MODDIR/egress.conf"
[ -f "$MODDIR/curl.env" ] && . "$MODDIR/curl.env"
[ -n "$KUGOU_CURL" ] || KUGOU_CURL="$MODDIR/bin/curl"
export PORT KEY KUGOU_CURL
mkdir -p /data/local/tmp/kugou-egress
/system/bin/setsid "$MODDIR/kugou-egress-server" >> /data/local/tmp/kugou-egress/server.log 2>&1 < /dev/null &
