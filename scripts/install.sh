#!/bin/sh
# Install Ratchet from a GitHub release without sudo.
#
#   curl -fsSL https://raw.githubusercontent.com/2982136527/ratchet/main/scripts/install.sh | sh
#
# Options (environment variables in parentheses):
#   --version vX.Y.Z   Release tag to install (RATCHET_VERSION; default: latest)
#   --dir <path>       Install directory (RATCHET_INSTALL_DIR; default: ~/.local/bin)
#   --help
set -eu

REPO="2982136527/ratchet"
BASE_URL="${RATCHET_BASE_URL:-https://github.com/$REPO}"
VERSION="${RATCHET_VERSION:-}"
INSTALL_DIR="${RATCHET_INSTALL_DIR:-${HOME}/.local/bin}"

usage() {
  cat <<'EOF'
Install Ratchet from a GitHub release (macOS and Linux).

Usage: install.sh [--version vX.Y.Z] [--dir <path>]

  --version vX.Y.Z   Install a specific release (default: latest)
  --dir <path>       Install directory (default: ~/.local/bin)
  -h, --help         Show this help

Environment: RATCHET_VERSION, RATCHET_INSTALL_DIR, RATCHET_BASE_URL.
EOF
}

die() {
  printf 'ratchet install: %s\n' "$*" >&2
  exit 1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "$#" -ge 2 ] || die "--version needs a value"
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#*=}"
      shift
      ;;
    --dir)
      [ "$#" -ge 2 ] || die "--dir needs a value"
      INSTALL_DIR="$2"
      shift 2
      ;;
    --dir=*)
      INSTALL_DIR="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      die "unknown option: $1 (try --help)"
      ;;
  esac
done

command -v curl >/dev/null 2>&1 || die "curl is required"

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) die "unsupported OS: $(uname -s). Windows users run scripts/install.ps1 in PowerShell." ;;
esac

case "$(uname -m)" in
  arm64|aarch64) arch=arm64 ;;
  x86_64|amd64) arch=x64 ;;
  *) die "unsupported architecture: $(uname -m) (supported: arm64, x64)" ;;
esac

asset="ratchet-$os-$arch"

if [ -z "$VERSION" ]; then
  latest_url="$(curl -fsSL -o /dev/null -w '%{url_effective}' "$BASE_URL/releases/latest" 2>/dev/null || true)"
  VERSION="${latest_url##*/}"
  case "$VERSION" in
    v[0-9]*) ;;
    *) die "could not resolve the latest release from $BASE_URL/releases/latest; pass --version vX.Y.Z" ;;
  esac
fi

case "$VERSION" in
  v[0-9]*) ;;
  *) die "version must look like vX.Y.Z (got: $VERSION)" ;;
esac

tmp="$(mktemp -d "${TMPDIR:-/tmp}/ratchet-install.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT INT TERM

release_url="$BASE_URL/releases/download/$VERSION"
printf 'Downloading ratchet %s for %s-%s...\n' "$VERSION" "$os" "$arch"
curl -fsSL "$release_url/$asset" -o "$tmp/$asset" || die "download failed: $release_url/$asset"
curl -fsSL "$release_url/SHA256SUMS" -o "$tmp/SHA256SUMS" || die "download failed: $release_url/SHA256SUMS"

expected="$(awk -v name="$asset" '$2 == name { print $1; exit }' "$tmp/SHA256SUMS")"
[ -n "$expected" ] || die "SHA256SUMS has no entry for $asset"

if command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$tmp/$asset" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$tmp/$asset" | awk '{print $1}')"
else
  die "need sha256sum or shasum to verify the download"
fi

[ "$actual" = "$expected" ] || die "checksum mismatch for $asset: expected $expected, got $actual"

mkdir -p "$INSTALL_DIR"
if command -v install >/dev/null 2>&1; then
  install -m 755 "$tmp/$asset" "$INSTALL_DIR/ratchet"
else
  cp "$tmp/$asset" "$INSTALL_DIR/ratchet"
  chmod 755 "$INSTALL_DIR/ratchet"
fi

printf 'Installed %s\n' "$INSTALL_DIR/ratchet"

case ":${PATH}:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    printf '\n%s is not on your PATH. Add it to your shell profile:\n  export PATH="%s:$PATH"\n' \
      "$INSTALL_DIR" "$INSTALL_DIR"
    ;;
esac

installed_version="$("$INSTALL_DIR/ratchet" --version)" || die "installed binary failed to run"
printf 'ratchet %s is ready\n' "$installed_version"
