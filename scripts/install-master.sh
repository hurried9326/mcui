#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

REPO=https://github.com/hurried9326/mcui
BASE=/opt/mcui
CONFIG=/etc/mcui
DATA=/var/lib/mcui
ACME=/var/lib/mcui-acme

fail() { echo "错误：$*" >&2; exit 1; }
ask() { local answer; read -r -p "$1" answer </dev/tty; REPLY=${answer:-$2}; }
secret() { read -r -s -p "$1" REPLY </dev/tty; echo >/dev/tty; }
require_root() { [[ $(id -u) == 0 ]] || fail '请以 root 运行'; }
valid_port() { [[ $1 =~ ^[0-9]{1,5}$ ]] && (( 10#$1 >= 1 && 10#$1 <= 65535 )); }

dependencies() {
  local missing=() cmd
  for cmd in curl jq openssl sha256sum socat; do command -v "$cmd" >/dev/null || missing+=("$cmd"); done
  ((${#missing[@]} == 0)) && return
  echo "安装缺少的依赖：${missing[*]}"
  if command -v apt-get >/dev/null; then
    apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y curl jq openssl ca-certificates coreutils socat
  elif command -v dnf >/dev/null; then
    dnf install -y curl jq openssl ca-certificates coreutils socat
  elif command -v yum >/dev/null; then
    yum install -y curl jq openssl ca-certificates coreutils socat
  elif command -v pacman >/dev/null; then
    pacman -Sy --noconfirm curl jq openssl ca-certificates coreutils socat
  else
    fail '请先安装 curl、jq、openssl、sha256sum 和 CA 根证书'
  fi
}

download_release() {
  local version=$1 arch=$2 dir=$3 name
  [[ $version =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][a-zA-Z0-9.-]+)?$ ]] || fail '无效的版本号'
  curl -fsSL "$REPO/releases/download/$version/SHA256SUMS" -o "$dir/SHA256SUMS"
  for name in "mcui-master-linux-$arch" mcui-agent-linux-amd64 mcui-agent-linux-arm64; do
    curl -fsSL "$REPO/releases/download/$version/$name" -o "$dir/$name"
    (cd "$dir" && awk -v name="$name" '$2 == name || $2 == "*" name { print }' SHA256SUMS | grep -q .) || fail "缺少 $name 的校验值"
    (cd "$dir" && awk -v name="$name" '$2 == name || $2 == "*" name { print }' SHA256SUMS | sha256sum -c -) || fail '校验失败'
  done
}

write_service() {
  cat > /etc/systemd/system/mcui-master.service <<EOF
[Unit]
Description=MCUI Master
After=network-online.target
Wants=network-online.target
[Service]
User=mcui
Group=mcui
WorkingDirectory=$BASE
EnvironmentFile=$CONFIG/master.env
ExecStart=$BASE/mcui-master -addr \${MCUI_ADDR} -db $DATA/mcui.db -bin-dir $BASE/bin \$MCUI_TLS_ARGS
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
Restart=on-failure
RestartSec=3
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
}

check_service() {
  local i port scheme
  port=$(sed -nE 's/^MCUI_ADDR=.*:([0-9]+)$/\1/p' "$CONFIG/master.env")
  scheme=http
  grep -q '^MCUI_TLS_ARGS="-tls-cert ' "$CONFIG/master.env" && scheme=https
  for i in {1..30}; do
    if systemctl is-active --quiet mcui-master && curl --noproxy '*' -kfsS --max-time 2 "$scheme://127.0.0.1:$port/" -o /dev/null; then return 0; fi
    sleep 1
  done
  journalctl -u mcui-master -n 30 --no-pager >&2
  return 1
}

issue_cert() {
  local mode=$1 host=$2 validation=$3
  if [[ ! -x $ACME/acme.sh ]]; then
    local installer
    installer=$(mktemp)
    curl -fsSL https://get.acme.sh -o "$installer"
    sh "$installer" --install --home "$ACME" --nocron
    rm -f "$installer"
  fi
  local args=(--issue --server letsencrypt --home "$ACME" -d "$host")
  if [[ $validation == dns ]]; then
    secret 'Cloudflare API Token: '
    export CF_Token=$REPLY
    args+=(--dns dns_cf)
  else
    args+=(--standalone --httpport 80)
  fi
  [[ $mode != ip ]] || args+=(--certificate-profile shortlived --days 6)
  "$ACME/acme.sh" "${args[@]}" || fail '证书申请失败，请检查域名解析、80 端口和验证信息后重试'
  mkdir -p "$CONFIG/tls"
  chmod 755 "$CONFIG/tls"
  touch "$CONFIG/tls/fullchain.pem" "$CONFIG/tls/privkey.pem"
  chown mcui:mcui "$CONFIG/tls/privkey.pem"
  chmod 600 "$CONFIG/tls/privkey.pem"
  chmod 644 "$CONFIG/tls/fullchain.pem"
  "$ACME/acme.sh" --install-cert --home "$ACME" -d "$host" --fullchain-file "$CONFIG/tls/fullchain.pem" --key-file "$CONFIG/tls/privkey.pem" --reloadcmd 'if systemctl is-active --quiet mcui-master.service; then systemctl restart mcui-master.service; fi'
  printf '%s\n' "$host" > "$CONFIG/acme-domain"
  cat > /etc/systemd/system/mcui-acme-renew.service <<EOF
[Unit]
Description=Renew MCUI panel certificate
[Service]
Type=oneshot
ExecStart=$ACME/acme.sh --cron --home $ACME
EOF
  cat > /etc/systemd/system/mcui-acme-renew.timer <<'EOF'
[Unit]
Description=Check MCUI panel certificate renewal
[Timer]
OnBootSec=10min
OnUnitActiveSec=12h
Persistent=true
[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now mcui-acme-renew.timer
}

install_agent() {
  local url=$1 user=$2 pass=$3 login token response node enroll i online
  if [[ -e /etc/mcui-agent/agent.json ]]; then
    echo '检测到现有 Agent，保留其配置。'
    return
  fi
  login=$(jq -n --arg username "$user" --arg password "$pass" '{username:$username,password:$password}')
  token=$(curl --noproxy '*' -fsS -H 'Content-Type: application/json' -d "$login" "$url/api/auth/login" | jq -er '.obj.token') || { echo '本机 Agent 登录失败，请在面板添加节点。' >&2; return; }
  response=$(curl --noproxy '*' -fsS -H "Authorization: Bearer $token" -H 'Content-Type: application/json' -d '{"name":"本机"}' "$url/api/nodes") || { echo '创建本机节点失败。' >&2; return; }
  node=$(jq -er '.obj.node.id' <<<"$response")
  enroll=$(jq -er '.obj.enrollToken' <<<"$response")
  if ! curl --noproxy '*' -fsS "$url/install-agent.sh" -o "$CONFIG/install-agent.sh" || ! sh "$CONFIG/install-agent.sh" install --token "$enroll"; then
    echo "Agent 安装失败，请在面板检查节点 $node 并使用节点操作命令重试。" >&2
    return
  fi
  rm -f "$CONFIG/install-agent.sh"
  for ((i=0; i<30; i++)); do
    online=$(curl --noproxy '*' -fsS -H "Authorization: Bearer $token" "$url/api/nodes/$node" | jq -r '.obj.online') || online=false
    [[ $online == true ]] && { echo '本机 Agent 已在线。'; return; }
    sleep 1
  done
  echo 'Agent 已安装但尚未上线，请查看 journalctl -u mcui-agent。' >&2
}

install_master() {
  require_root
  [[ -d /run/systemd/system ]] || fail '需要 systemd 系统'
  [[ ! -e $CONFIG/master.env ]] || fail '检测到已有安装，请使用 mcui 菜单升级'
  [[ ! -e $DATA/mcui.db ]] || fail '检测到已有数据库，请先备份并处理现有安装'
  dependencies
  local arch version port mode host validation cert key user pass tls_args addr url dir install_local
  case $(uname -m) in x86_64|amd64) arch=amd64;; aarch64|arm64) arch=arm64;; *) fail '不支持的 CPU 架构';; esac
  version=${1:-$(curl -fsSL "$REPO/releases/latest" -o /dev/null -w '%{url_effective}' | sed 's@.*/@@')}
  ask '面板端口 [2053]: ' 2053; port=$REPLY
  valid_port "$port" || fail '端口无效'
  if command -v ss >/dev/null && ss -H -ltn "sport = :$port" | grep -q .; then fail '面板端口已被占用'; fi
  echo '证书方式：1 域名自动签发  2 公网 IP 自动签发  3 已有证书  4 反向代理'
  ask '请选择 [1]: ' 1; mode=$REPLY
  tls_args=; addr=":$port"
  case $mode in
    1|2)
      ask '面板域名或公网 IP: ' ''; host=$REPLY
      [[ $host =~ ^[A-Za-z0-9.:-]+$ && -n $host ]] || fail '域名或 IP 无效'
      validation=http
      if [[ $mode == 1 ]]; then
        echo '验证方式：1 HTTP-01（公网 80 端口）  2 Cloudflare DNS-01'
        ask '请选择 [1]: ' 1
        case $REPLY in 1) ;; 2) validation=dns;; *) fail '无效的验证方式';; esac
      fi
      ;;
    3)
      ask '证书完整链绝对路径: ' ''; cert=$REPLY
      ask '私钥绝对路径: ' ''; key=$REPLY
      [[ -f $cert && -f $key ]] || fail '证书文件不存在'
      ask '面板域名或公网 IP: ' ''; host=$REPLY
      [[ $host =~ ^[A-Za-z0-9.:-]+$ && -n $host ]] || fail '域名或 IP 无效'
      ;;
    4) addr="127.0.0.1:$port"; host=127.0.0.1;;
    *) fail '无效的证书方式';;
  esac
  ask '安装本机 Agent？[y/N]: ' n; install_local=$REPLY
  ask '管理员用户名（留空随机生成）: ' ''; user=$REPLY
  if [[ -n $user ]]; then secret '管理员密码（留空随机生成）: '; pass=$REPLY; else pass=; fi
  [[ -n $user ]] || user="$(openssl rand -hex 6)"
  [[ -n $pass ]] || pass="$(openssl rand -hex 12)"
  [[ $user =~ ^[a-zA-Z0-9_.@-]+$ && $pass =~ ^[a-zA-Z0-9_.@-]+$ && ${#pass} -le 72 ]] || fail '账号和密码仅支持字母、数字及 _ . @ -，密码最多 72 字节'
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' RETURN
  download_release "$version" "$arch" "$dir"
  id mcui >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin mcui
  install -d -m 755 "$BASE/bin" "$CONFIG" "$DATA"
  chown mcui:mcui "$DATA"
  install -m 755 "$dir/mcui-master-linux-$arch" "$BASE/mcui-master"
  install -m 755 "$dir/mcui-agent-linux-amd64" "$dir/mcui-agent-linux-arm64" "$BASE/bin/"
  case $mode in
    1) issue_cert domain "$host" "$validation";;
    2) issue_cert ip "$host" http;;
    3) install -d -m 755 "$CONFIG/tls"; install -m 644 "$cert" "$CONFIG/tls/fullchain.pem"; install -o mcui -g mcui -m 600 "$key" "$CONFIG/tls/privkey.pem";;
  esac
  [[ $mode == 4 ]] || tls_args="-tls-cert $CONFIG/tls/fullchain.pem -tls-key $CONFIG/tls/privkey.pem"
  # Credentials are passed only for initial database creation and removed after startup.
  { printf 'MCUI_ADDR=%s\nMCUI_TLS_ARGS="%s"\n' "$addr" "$tls_args"; printf 'MCUI_ADMIN_USER=%s\nMCUI_ADMIN_PASS=%s\n' "$user" "$pass"; } > "$CONFIG/master.env"
  chmod 600 "$CONFIG/master.env"
  write_service
  systemctl enable --now mcui-master
  check_service || fail '主控启动失败，请检查日志'
  printf 'MCUI_ADDR=%s\nMCUI_TLS_ARGS="%s"\n' "$addr" "$tls_args" > "$CONFIG/master.env"
  install -m 755 "$0" /usr/local/bin/mcui
  if [[ $mode == 4 ]]; then url="http://127.0.0.1:$port"; else [[ $host != *:* ]] || host="[$host]"; url="https://$host:$port"; fi
  echo "面板地址：$url"
  echo "管理员用户名：$user"
  echo "管理员密码：$pass"
  echo '后续运行 mcui 打开管理菜单。'
  if [[ $install_local =~ ^[Yy]([Ee][Ss])?$ ]]; then install_agent "$url" "$user" "$pass"; fi
}

menu() {
  require_root
  [[ -f $CONFIG/master.env ]] || fail '未检测到安装，请使用 install 命令'
  echo '1 状态  2 启动  3 停止  4 重启  5 日志  6 升级  7 修改端口  8 证书状态  9 手动续期证书'
  ask '请选择: ' ''
  case $REPLY in
    1) systemctl status mcui-master --no-pager || true;;
    2) systemctl start mcui-master;; 3) systemctl stop mcui-master;; 4) systemctl restart mcui-master;;
    5) journalctl -u mcui-master -n 100 --no-pager;;
    6) upgrade;;
    7) change_port;;
    8) openssl x509 -in "$CONFIG/tls/fullchain.pem" -noout -subject -dates;;
    9) [[ -f $CONFIG/acme-domain ]] || fail '当前证书由用户或反向代理管理'; "$ACME/acme.sh" --renew --home "$ACME" -d "$(cat "$CONFIG/acme-domain")" --force;;
    *) fail '无效选项';;
  esac
}

upgrade() {
  local arch version dir
  case $(uname -m) in x86_64|amd64) arch=amd64;; aarch64|arm64) arch=arm64;; *) fail '不支持的架构';; esac
  version=$(curl -fsSL "$REPO/releases/latest" -o /dev/null -w '%{url_effective}' | sed 's@.*/@@')
  dir=$(mktemp -d); trap 'rm -rf "$dir"' RETURN
  download_release "$version" "$arch" "$dir"
  systemctl stop mcui-master
  cp -a "$DATA/mcui.db" "$DATA/mcui.db.backup"
  cp -a "$BASE/mcui-master" "$dir/previous-master"
  install -m 755 "$dir/mcui-master-linux-$arch" "$BASE/mcui-master"
  install -m 755 "$dir/mcui-agent-linux-amd64" "$dir/mcui-agent-linux-arm64" "$BASE/bin/"
  systemctl start mcui-master
  if ! check_service; then
    install -m 755 "$dir/previous-master" "$BASE/mcui-master"
    systemctl restart mcui-master || true
    fail "升级失败，旧程序已恢复。数据库备份位于 $DATA/mcui.db.backup"
  fi
  echo "已升级至 $version"
}

change_port() {
  local port old
  ask '新面板端口: ' ''; port=$REPLY
  valid_port "$port" || fail '端口无效'
  old=$(cat "$CONFIG/master.env")
  sed -i -E "s/^(MCUI_ADDR=.*:)[0-9]+$/\1$port/" "$CONFIG/master.env"
  if ! systemctl restart mcui-master || ! check_service; then
    printf '%s\n' "$old" > "$CONFIG/master.env"
    systemctl restart mcui-master || true
    fail '端口更改失败，已恢复原配置'
  fi
  echo '端口已修改，请同步更新反向代理和 Agent 连接地址。'
}

case ${1:-menu} in
  install) shift; install_master "${1:-}";;
  menu) menu;;
  *) echo '用法：install-master.sh install [版本]，或运行 mcui 打开菜单' >&2; exit 1;;
esac
