#!/usr/bin/env bash
set -euo pipefail

COPY=0
TARGET_ROOT="${HOME}/.copilot"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --copy) COPY=1; shift ;;
    --target) TARGET_ROOT="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "${TARGET_ROOT}/skills" "${TARGET_ROOT}/instructions"

for skill_dir in "${REPO_ROOT}/skills"/*/; do
  skill_name="$(basename "$skill_dir")"
  dest="${TARGET_ROOT}/skills/${skill_name}"
  rm -rf "$dest"
  if [[ "$COPY" -eq 1 ]]; then
    cp -R "$skill_dir" "$dest"
    echo "Copied skill: ${skill_name}"
  else
    ln -s "${skill_dir%/}" "$dest"
    echo "Linked skill: ${skill_name} -> ${skill_dir%/}"
  fi
done

defaults_src="${REPO_ROOT}/instructions/personal-defaults.instructions.md"
defaults_dest="${TARGET_ROOT}/instructions/personal-defaults.instructions.md"
rm -f "$defaults_dest"
if [[ "$COPY" -eq 1 ]]; then
  cp "$defaults_src" "$defaults_dest"
  echo "Copied instruction: personal-defaults.instructions.md"
else
  ln -s "$defaults_src" "$defaults_dest"
  echo "Linked instruction: personal-defaults.instructions.md"
fi

evals_dest="${TARGET_ROOT}/evals"
rm -rf "$evals_dest"
if [[ "$COPY" -eq 1 ]]; then
  cp -R "${REPO_ROOT}/evals" "$evals_dest"
  echo "Copied evals directory"
else
  ln -s "${REPO_ROOT}/evals" "$evals_dest"
  echo "Linked evals -> ${REPO_ROOT}/evals"
fi

if [[ -d "${REPO_ROOT}/scripts" ]]; then
  scripts_dest="${TARGET_ROOT}/scripts"
  rm -rf "$scripts_dest"
  if [[ "$COPY" -eq 1 ]]; then
    cp -R "${REPO_ROOT}/scripts" "$scripts_dest"
    echo "Copied scripts directory"
  else
    ln -s "${REPO_ROOT}/scripts" "$scripts_dest"
    echo "Linked scripts -> ${REPO_ROOT}/scripts"
  fi
fi

if [[ ! -f "${TARGET_ROOT}/instructions/machine-local.instructions.md" ]]; then
  echo "Note: copy instructions/machine-local.instructions.example.md to ${TARGET_ROOT}/instructions/machine-local.instructions.md for host-specific defaults."
fi

if [[ ! -f "${TARGET_ROOT}/knowledge-roots.json" ]]; then
  echo "Note: copy config/knowledge-roots.example.json to ${TARGET_ROOT}/knowledge-roots.json to configure personal or work OneDrive knowledge roots."
fi
