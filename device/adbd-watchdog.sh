#!/bin/sh
# sidecar adbd watchdog: runs on the Car Thing under supervisord.
# The Car Thing's adbd sometimes crashes (overlapping or rapid adb sessions). When it dies, the USB
# gadget loses its adb function and the whole device drops off the PC until a replug. This brings
# adbd and the USB connection back within a few seconds.
# The gadget itself is set up at boot by /etc/init.d/S49usbgadget; this only repairs it.

G=/sys/kernel/config/usb_gadget/g1
FFS=/dev/usb-ffs/adb

# Let boot finish first (S49usbgadget starts adbd and binds the gadget).
sleep 30

while true; do
  sleep 5
  [ -d "$G" ] || continue
  udc=$(cat "$G/UDC" 2>/dev/null)
  if pidof adbd >/dev/null 2>&1 && [ -n "$udc" ]; then
    continue
  fi
  logger -t sidecar "adbd watchdog: adbd=$(pidof adbd) udc='$udc', repairing USB"
  # Unbind, restart adbd on a fresh functionfs mount, then bind again (same order as S49usbgadget).
  echo "" > "$G/UDC" 2>/dev/null
  killall adbd 2>/dev/null
  sleep 1
  umount "$FFS" 2>/dev/null
  mkdir -p "$FFS"
  mount -t functionfs adb "$FFS"
  /usr/bin/adbd &
  sleep 3
  ls -1 /sys/class/udc/ | head -1 > "$G/UDC"
  logger -t sidecar "adbd watchdog: repaired (adbd=$(pidof adbd) udc='$(cat "$G/UDC" 2>/dev/null)')"
  # Do not loop hard if repair keeps failing.
  sleep 10
done
