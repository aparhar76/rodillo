#!/bin/bash
# Builds in Release, installs on the iPad and copies the routes in data/routes. With the iPad connected and unlocked:
#   app/tools/install-ipad.sh            everything
#   app/tools/install-ipad.sh app        the app without the routes: those already on the iPad stay
#   app/tools/install-ipad.sh build      only builds, no iPad needed
# Your own values go in app/ios/App/local.xcconfig (see local.example.xcconfig), which is never committed.
# With a free Apple account the signature expires after 7 days. Each run asks for a new one when less than 5 days are left.
set -euo pipefail
cd "$(dirname "$0")/../.."
CONFIG=app/ios/App/local.xcconfig; OUT=data/xcode
[ -f "$CONFIG" ] || { echo "Missing $CONFIG: copy local.example.xcconfig and fill it in"; exit 1; }
setting() { sed -n "s/^ *$1 *= *//p" "$CONFIG" | tail -1; }
APP=$(setting PRODUCT_BUNDLE_IDENTIFIER); IPAD=${IPAD:-$(setting IPAD_UDID)}
mkdir -p "$OUT"
npm --prefix app run build >"$OUT/web.log" 2>&1 || { tail -20 "$OUT/web.log"; exit 1; }
(cd app && npx cap sync ios) >>"$OUT/web.log" 2>&1
# Xcode reuses the profile it keeps until the very last minute, so installing again did not renew anything: an old one is set aside first.
for f in "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"/*.mobileprovision; do
  [ -e "$f" ] || continue
  profile=$(security cms -D -i "$f" 2>/dev/null) || continue
  [[ "$(plutil -extract Entitlements.application-identifier raw - <<<"$profile")" == *."$APP" ]] || continue
  ends=$(date -juf "%Y-%m-%dT%H:%M:%SZ" "$(plutil -extract ExpirationDate raw - <<<"$profile")" +%s)
  if [ $((ends - $(date +%s))) -lt $((5 * 86400)) ]; then mkdir -p "$OUT/old-profiles"; mv "$f" "$OUT/old-profiles/"; fi
done
[ "${1:-}" = build ] && TARGET="generic/platform=iOS" || TARGET="id=${IPAD:?Set IPAD_UDID in $CONFIG}"
xcodebuild -project app/ios/App/App.xcodeproj -scheme App -configuration Release -destination "$TARGET" -derivedDataPath "$OUT" -xcconfig "$CONFIG" \
  -allowProvisioningUpdates build >"$OUT/xcode.log" 2>&1 || { grep -E "error|ERROR" "$OUT/xcode.log" | head; exit 1; }
echo "Built, signed until $(security cms -D -i "$OUT/Build/Products/Release-iphoneos/App.app/embedded.mobileprovision" 2>/dev/null | plutil -extract ExpirationDate raw - || echo "?")"
[ "${1:-}" = build ] && exit 0
# The iPad sometimes drops the connection right after installing: each step is tried up to four times.
retry() { for _ in 1 2 3 4; do "$@" >"$OUT/ipad.log" 2>&1 && return 0; sleep 4; done; tail -4 "$OUT/ipad.log"; return 1; }
retry xcrun devicectl device install app --device "$IPAD" "$OUT/Build/Products/Release-iphoneos/App.app"
[ "${1:-}" = app ] && { echo "Installed"; exit 0; }
for f in data/routes/*.route; do
  [ -e "$f" ] || continue
  retry xcrun devicectl device copy to --device "$IPAD" --domain-type appDataContainer --domain-identifier "$APP" --source "$f" --destination "Documents/$(basename "$f")"
done
echo "Installed with its routes"
