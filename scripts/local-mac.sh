#!/bin/bash
set -euo pipefail

# Keep dependencies and signed app bundles off Google Drive's virtual filesystem.
if [[ "$(uname -s)" != Darwin ]]; then
  echo 'This helper requires macOS.' >&2
  exit 1
fi
task="${1:-start}"
case "$task" in
  install|start|check|test|test:ui|test:ai|test:finder|build:finder|assets|setup:tools|licenses|build|dist:mac|dist:mac:local|dist:mac:electron|build:mac|start:mac|dist:mac:native|test:mac|test:mac:ai|test:mac:finder|test:mac:open|test:mac:package) ;;
  *) echo "Unknown task: $task" >&2; exit 1 ;;
esac

if ! command -v node >/dev/null 2>&1; then
  for candidate in "$HOME/.local/share/batchhatch-tools/node24/bin" /opt/homebrew/opt/node@24/bin /usr/local/opt/node@24/bin; do
    if [[ -x "$candidate/node" ]]; then
      export PATH="$candidate:$PATH"
      break
    fi
  done
fi
if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo 'Install Node.js 24 LTS (including npm), then rerun this helper.' >&2
  exit 1
fi

source_root="$(cd "$(dirname "$0")/.." && pwd -P)"
build_root="$HOME/Library/Caches/batchhatch-macos"
mkdir -p "$build_root"
if [[ "$source_root" != "$(cd "$build_root" && pwd -P)" ]]; then
  # Vendor executables must be fetched for this Mac, never copied from Windows.
  rsync -a --exclude=node_modules --exclude=vendor --exclude=dist --exclude=.git \
    --exclude=.test-artifacts --exclude=test-results --exclude=playwright-report \
    --exclude=.ai-tools --exclude=.native-mac --exclude=.native-release --exclude='*.log' "$source_root/" "$build_root/"
fi

cd "$build_root"
echo "Running $task in $build_root ($(node --version), $(node -p process.arch))"
if [[ "$task" == install ]]; then
  npm ci
  npm run assets
  npm run setup:tools
else
  npm run "$task"
fi

# Build/sign locally, then make release archives available in the source project.
if [[ "$source_root" != "$build_root" && ( "$task" == dist:mac:native || "$task" == dist:mac || "$task" == dist:mac:local ) ]]; then
  mkdir -p "$source_root/dist/mac-native"
  cp "$build_root/dist/mac-native/"*.dmg "$build_root/dist/mac-native/SHA256SUMS.txt" "$source_root/dist/mac-native/"
  echo "Native DMG and checksum copied to $source_root/dist/mac-native"
fi
if [[ "$source_root" != "$build_root" && "$task" == dist:mac:electron ]]; then
  release_version="$(node -p 'require("./package.json").version')"
  mkdir -p "$source_root/dist"
  shopt -s nullglob
  for artifact in "$build_root/dist/batchhatch-$release_version-"*.dmg "$build_root/dist/batchhatch-$release_version-"*.zip "$build_root/dist/batchhatch-$release_version-"*.blockmap; do
    cp "$artifact" "$source_root/dist/"
  done
  echo "Mac release archives copied to $source_root/dist"
fi
