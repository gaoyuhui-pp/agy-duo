#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_NAME="duo"
PLUGINS_DIR="${HOME}/.gemini/config/plugins"
TARGET_DIR="${PLUGINS_DIR}/${PLUGIN_NAME}"
MODE="copy"

usage() {
  cat <<EOF
Usage: ./install.sh [--copy | --link | --uninstall]

Options:
  --copy       Copy plugin files into ${TARGET_DIR} (default)
  --link       Symlink ${REPO_DIR} -> ${TARGET_DIR} (best for development)
  --uninstall  Remove ${TARGET_DIR}
  -h, --help   Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --copy) MODE="copy"; shift ;;
    --link) MODE="link"; shift ;;
    --uninstall) MODE="uninstall"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ "${MODE}" == "uninstall" ]]; then
  if [[ -L "${TARGET_DIR}" || -d "${TARGET_DIR}" ]]; then
    rm -rf "${TARGET_DIR}"
    echo "Removed ${TARGET_DIR}"
  else
    echo "Nothing to remove at ${TARGET_DIR}"
  fi
  exit 0
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js (>= 20) is required but was not found on PATH." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [[ "${NODE_MAJOR}" -lt 20 ]]; then
  echo "Error: Node.js >= 20 is required (found $(node -v))." >&2
  exit 1
fi

mkdir -p "${PLUGINS_DIR}"

if [[ -e "${TARGET_DIR}" && ! -L "${TARGET_DIR}" ]]; then
  echo "Replacing existing plugin directory at ${TARGET_DIR}..."
  rm -rf "${TARGET_DIR}"
elif [[ -L "${TARGET_DIR}" ]]; then
  rm -f "${TARGET_DIR}"
fi

if [[ "${MODE}" == "link" ]]; then
  ln -s "${REPO_DIR}" "${TARGET_DIR}"
  echo "Linked ${REPO_DIR} -> ${TARGET_DIR}"
else
  mkdir -p "${TARGET_DIR}"
  cp -R "${REPO_DIR}/plugin.json" "${REPO_DIR}/mcp_config.json" "${REPO_DIR}/LICENSE" "${REPO_DIR}/README.md" "${TARGET_DIR}/"
  cp -R "${REPO_DIR}/assets" "${REPO_DIR}/rules" "${REPO_DIR}/skills" "${REPO_DIR}/src" "${TARGET_DIR}/"
  rm -f "${TARGET_DIR}/rules/AGENTS.local.md"
  echo "Installed ${PLUGIN_NAME} into ${TARGET_DIR}"
fi

if command -v codex >/dev/null 2>&1; then
  echo "Detected Codex CLI: $(codex --version 2>/dev/null || echo 'found')"
else
  echo "Note: 'codex' CLI not found on PATH yet. Install @openai/codex and sign in to enable Codex delegation."
fi

echo "Done! Antigravity will load '${PLUGIN_NAME}' automatically on the next turn."
