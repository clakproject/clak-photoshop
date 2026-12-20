#!/bin/sh
# Builds the plug-in package (.ccx) into dist/ and installs it for the current user, with Adobe's
# Unified Plugin Installer Agent (macOS; on Windows use build.ps1).
#   ./build.sh [--no-install]
# Photoshop picks up the new version when it starts: quit it before installing.
set -eu

root=$(cd "$(dirname "$0")" && pwd)
source="$root/src"
version=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$source/manifest.json" | head -n 1)
name=$(sed -n 's/^ *"name": *"\([^"]*\)".*/\1/p' "$source/manifest.json" | head -n 1)
package="$root/dist/photoshop-clak-$version.ccx"

# Every script must at least parse: UXP shows no error when one does not.
if command -v node >/dev/null 2>&1; then
    for script in "$source"/*.js; do
        node --check "$script"
    done
fi

mkdir -p "$root/dist"
rm -f "$package"
# A .ccx is a zip with manifest.json at its root.
(cd "$source" && zip -q -r -X "$package" . -x '.*' -x '*/.*')
echo "Package: $package"
if [ "${1:-}" = "--no-install" ]; then
    exit 0
fi

upia="/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent"
if [ ! -x "$upia" ]; then
    echo "Adobe's plug-in installer was not found: install the Creative Cloud app, or open $package." >&2
    exit 1
fi
# The installer refuses a version that is already there: the old one goes first.
"$upia" --remove "$name" >/dev/null 2>&1 || true
"$upia" --install "$package"
echo "Installed. A Photoshop that is already open picks it up when restarted."
