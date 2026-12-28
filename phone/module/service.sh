#!/system/bin/sh
MODDIR=${0%/*}
. "$MODDIR/egress.conf"
export PORT KEY
mkdir -p /data/local/tmp/kugou-egress
/system/bin/setsid "$MODDIR/kugou-egress-server" >> /data/local/tmp/kugou-egress/server.log 2>&1 < /dev/null &
