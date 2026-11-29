#!/usr/bin/env bash
set -euo pipefail

tag="${1:-}"
if [[ ! "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-(alpha|beta|rc)(\.[0-9]+)?)?$ ]]; then
  echo "Unsupported release tag: $tag" >&2
  echo "Expected vX.Y.Z with an optional -alpha, -beta, or -rc.N suffix" >&2
  exit 1
fi

prerelease=false
if [[ "$tag" =~ -((alpha|beta|rc)(\.[0-9]+)?)$ ]]; then
  prerelease=true
fi

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  printf 'prerelease=%s\n' "$prerelease" >> "$GITHUB_OUTPUT"
fi
