#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DRY_RUN=false
TARGETS=()

for arg in "$@"; do
  case "$arg" in
    --dry-run)
      DRY_RUN=true
      ;;
    -h|--help)
      echo "Usage: $0 [--dry-run] [extension-name ...]"
      echo "Rebuilds, packages, and reinstalls extensions in extensions/* (excluding starter-extension)."
      echo "By default installs into all detected CLIs (Antigravity IDE and VS Code)."
      echo "Set EDITOR_CLI=/path/to/cli to target a single specific editor CLI."
      exit 0
      ;;
    *)
      TARGETS+=("$arg")
      ;;
  esac
done

if ! command -v bun >/dev/null 2>&1; then
  echo "Error: 'bun' not found in PATH." >&2
  exit 1
fi

# Resolve target editor CLIs
EDITOR_CLIS=()
if [ -n "${EDITOR_CLI:-}" ]; then
  if [ ! -x "$EDITOR_CLI" ] && ! command -v "$EDITOR_CLI" >/dev/null 2>&1; then
    echo "Error: '$EDITOR_CLI' CLI not found." >&2
    exit 1
  fi
  EDITOR_CLIS+=("$EDITOR_CLI")
else
  ANTIGRAVITY_CLI="/Applications/Antigravity IDE.app/Contents/Resources/app/bin/antigravity-ide"
  if [ -x "$ANTIGRAVITY_CLI" ]; then
    EDITOR_CLIS+=("$ANTIGRAVITY_CLI")
  elif command -v antigravity-ide >/dev/null 2>&1; then
    EDITOR_CLIS+=("antigravity-ide")
  fi

  if command -v code >/dev/null 2>&1; then
    EDITOR_CLIS+=("code")
  fi
fi

if [ ${#EDITOR_CLIS[@]} -eq 0 ]; then
  echo "Error: No supported editor CLI (antigravity-ide or code) found." >&2
  exit 1
fi

# Auto-discover real extensions (skip starter-extension template) when none specified
if [ ${#TARGETS[@]} -eq 0 ]; then
  for dir in "$ROOT_DIR"/extensions/*; do
    [ -d "$dir" ] || continue
    name="$(basename "$dir")"
    [ "$name" = "starter-extension" ] && continue
    [ -f "$dir/package.json" ] || continue
    TARGETS+=("$name")
  done
fi

if [ ${#TARGETS[@]} -eq 0 ]; then
  echo "No extensions found to reinstall."
  exit 0
fi

echo "Target CLIs:"
for cli in "${EDITOR_CLIS[@]}"; do
  echo "  - $cli"
done
echo "Extensions : ${TARGETS[*]}"
[ "$DRY_RUN" = true ] && echo "Mode       : dry-run"
echo ""

for ext in "${TARGETS[@]}"; do
  ext_dir="$ROOT_DIR/extensions/$ext"
  pkg_json="$ext_dir/package.json"

  if [ ! -f "$pkg_json" ]; then
    echo "Error: $pkg_json not found." >&2
    exit 1
  fi

  meta="$(bun -e '
    const pkg = await Bun.file(process.argv[1]).json();
    console.log([pkg.publisher, pkg.name, pkg.version].join("|"));
  ' "$pkg_json")"

  IFS='|' read -r publisher pkg_name version <<< "$meta"
  ext_id="${publisher}.${pkg_name}"
  vsix_path="$ext_dir/${pkg_name}-${version}.vsix"

  echo "==> Packaging ${ext_id} (v${version})"

  if [ "$DRY_RUN" = true ]; then
    echo "  [dry-run] bun run --cwd \"extensions/$ext\" package"
    for cli in "${EDITOR_CLIS[@]}"; do
      echo "  [dry-run] \"$cli\" --uninstall-extension \"$ext_id\" || true"
      echo "  [dry-run] \"$cli\" --install-extension \"$vsix_path\" --force"
    done
    continue
  fi

  bun run --cwd "$ext_dir" package

  if [ ! -f "$vsix_path" ]; then
    echo "Error: Expected VSIX not found at $vsix_path" >&2
    exit 1
  fi

  for cli in "${EDITOR_CLIS[@]}"; do
    echo "  -> Installing into $(basename "$cli")..."
    "$cli" --uninstall-extension "$ext_id" >/dev/null 2>&1 || true
    "$cli" --install-extension "$vsix_path" --force
  done
  echo ""
done

echo "Done. Reload your editor (Cmd+Shift+P -> Developer: Reload Window) to activate updated extensions."
