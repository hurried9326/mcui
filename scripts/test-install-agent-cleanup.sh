#!/usr/bin/env bash
set -Eeuo pipefail

script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
eval "$(sed -n '/^install_agent() /,/^print_install_banner() /{ /^print_install_banner() /d; p; }' "$script_dir/install-master.sh")"

for scenario in success login_failure node_failure agent_failure offline; do
  (
    fixture=$(mktemp -d)
    trap 'rm -rf "$fixture"' EXIT
    export TMPDIR="$fixture"
    CONFIG="$fixture/config"
    mkdir -p "$CONFIG"

    info() { :; }
    warn() { :; }
    ok() { :; }
    sleep() { :; }
    sh() { [[ $scenario != agent_failure ]]; }
    curl() {
      case " $* " in
        *'/api/auth/login '*) [[ $scenario != login_failure ]] || return 1 ;;
        *'/api/nodes '*) [[ $scenario != node_failure ]] || return 1 ;;
      esac
      printf '{}\n' > /dev/null
    }
    jq() {
      case " $* " in
        *'.obj.token'*) printf 'token\n' ;;
        *'.obj.node.id'*) printf '1\n' ;;
        *'.obj.enrollToken'*) printf 'enroll\n' ;;
        *'.obj.online'*)
          if [[ $scenario == offline ]]; then printf 'false\n'; else printf 'true\n'; fi
          ;;
        *) printf '{}\n' ;;
      esac
    }

    install_parent() {
      local dir="$fixture/release"
      mkdir "$dir"
      trap 'rm -rf "$dir"' RETURN
      install_agent 'http://localhost' user password
    }
    install_parent
    [[ ! -e $fixture/release ]] || { echo "$scenario: release directory was not removed" >&2; exit 1; }
    [[ -z $(find "$fixture" -maxdepth 1 -type f -print -quit) ]] || {
      echo "$scenario: temporary authentication file was not removed" >&2
      exit 1
    }
  )
done

echo 'Agent installation cleanup checks passed.'
