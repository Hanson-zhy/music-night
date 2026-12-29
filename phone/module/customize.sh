#!/system/bin/sh
# Runs by the Magisk/KernelSU installer at module installation time.
# If the phone already has a working curl, remove the module's
# system/bin/curl wrapper (do not install that overlay). Keep the module's
# own bin/curl + libraries as a fallback bundle.
MODPATH=${MODPATH:-/data/adb/modules/kugou-egress}
PHONE_CURL=""
for c in /data/adb/ksu/bin/curl /system/bin/curl; do
    [ -x "$c" ] || continue
    if "$c" --version >/dev/null 2>&1; then
        PHONE_CURL="$c"
        break
    fi
done
if [ -n "$PHONE_CURL" ]; then
    rm -f "$MODPATH/system/bin/curl"
    rmdir "$MODPATH/system/bin" "$MODPATH/system" 2>/dev/null || true
    printf 'KUGOU_CURL=%s\n' "$PHONE_CURL" > "$MODPATH/curl.env"
    if command -v ui_print >/dev/null 2>&1; then
        ui_print "Music Night: using existing phone curl ($PHONE_CURL); not installing module system/bin/curl."
    else
        echo "Music Night: using existing phone curl ($PHONE_CURL); not installing module system/bin/curl."
    fi
else
    printf 'KUGOU_CURL=%s\n' "/data/adb/modules/kugou-egress/system/bin/curl" > "$MODPATH/curl.env"
    if command -v ui_print >/dev/null 2>&1; then
        ui_print "Music Night: no working phone curl; installing module system/bin/curl."
    else
        echo "Music Night: no working phone curl; installing module system/bin/curl."
    fi
fi
