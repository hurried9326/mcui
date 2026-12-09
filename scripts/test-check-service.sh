#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
eval "$(sed -n '/^check_service() /,/^issue_cert() /{ /^issue_cert() /d; p; }' "$script_dir/install-master.sh")"
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
CONFIG=$fixture
printf 'MCUI_ADDR=127.0.0.1:52053\nMCUI_TLS_ARGS=""\n' > "$CONFIG/master.env"

systemctl() { [[ $scenario != inactive ]]; }
sleep() { :; }
journalctl() { echo 'service log'; }
curl() {
  local count
  count=$(cat "$fixture/count")
  printf '%s\n' "$((count + 1))" > "$fixture/count"
  if [[ $scenario == retry_success && $count -ge 1 ]]; then
    return 0
  fi
  echo 'curl: (7) Failed to connect' >&2
  return 7
}

scenario=retry_success
printf '0\n' > "$fixture/count"
check_service 2> "$fixture/error"
[[ $(cat "$fixture/count") == 2 && ! -s $fixture/error ]]

scenario=timeout
printf '0\n' > "$fixture/count"
if check_service 2> "$fixture/error"; then
  echo 'Health check unexpectedly succeeded' >&2
  exit 1
fi
[[ $(cat "$fixture/count") == 30 ]]
grep -q 'curl: (7) Failed to connect' "$fixture/error"
grep -q 'service log' "$fixture/error"

scenario=inactive
printf '0\n' > "$fixture/count"
if check_service 2> "$fixture/error"; then
  echo 'Inactive service unexpectedly passed the health check' >&2
  exit 1
fi
[[ $(cat "$fixture/count") == 0 ]]
grep -q 'service log' "$fixture/error"

echo 'Service health check tests passed.'
