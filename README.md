# MCUI

轻量化分布式多节点、多内核代理管理面板（Master + Zero-Port Agent 架构）。

## 核心特性

- **双静态单二进制**：纯 Go 编译（`CGO_ENABLED=0`），仅 `mcui-master`（内嵌前端 SPA + 管理 API + 聚合订阅）与 `mcui-agent`（无状态执行面）。
- **Agent 零监听端口**：Agent 通过出站 WebSocket 主动连接 Master 并建立 `Yamux` 双向多路复用隧道，节点服务器无需开放任何额外管理端口，天然穿透 NAT 与防火墙。
- **按需安装 Core（多内核插槽架构）**：新节点裸装 Agent 时默认不带任何代理内核；由主控界面按节点内核插槽（Core Slots）一键下发指定版本内核安装指令（自动校验 SHA-256 与冒烟测试，当前内置 `Xray-core` 与 `Mieru (mita)` 驱动），随后再按内核编排入站节点。
- **全局客户端跨节点绑定**：对齐 `3x-ui` 多节点体验，客户端仅在 Master 定义一次，自由勾选绑定多台节点、多个内核的入站，统一统计配额/到期时间并生成单一聚合订阅链接（`/sub/{subId}`）。
- **现代轻量前端**：React 19 + Ant Design 6 + React Router + TanStack Query + TypeScript，支持亮/暗色模式、WebSocket 实时状态推送，以及标准路径路由（`/overview`、`/nodes`、`/nodes/:id`、`/inbounds`、`/clients`、`/settings`），支持浏览器前进/后退与刷新直达；内置多内核能力注册表，支持多内核插槽管理、按节点与内核筛选入站（同步 `?node=` 与 `?core=` 参数），以及表单/JSON 双模式入站编排。
- **平滑的节点 CPU 状态**：Agent 对至少间隔 3 秒的 CPU 采样按 12 秒时间常数做指数平滑；首次采集建立基线，下一次有效采样后显示使用率。概览与节点页面显示同一上报值，Agent 重启后重新建立基线。

## 支持的系统与架构

- **CPU 架构**：`linux/amd64`（`x86_64`）、`linux/arm64`（`aarch64`）。Master 与 Agent 均采用 `CGO_ENABLED=0` 静态编译，不依赖宿主机 glibc。
- **Master 主控面板**：
  - Docker 容器（官方镜像基于 `alpine:3.22`，支持 `linux/amd64`、`linux/arm64`）
  - 任意主流 64 位 Linux 发行版（`amd64` / `arm64` 二进制直接运行）
- **Agent 被控节点**：
  - **systemd 发行版**（自动安装并托管 `mcui-agent.service`）：Debian（11 / 12 / 13 等）、Ubuntu（20.04 / 22.04 / 24.04 等）、RHEL 系（CentOS / AlmaLinux / Rocky Linux / Fedora）、Arch Linux、openSUSE 等
  - **OpenRC 发行版**（自动安装并托管 `/etc/init.d/mcui-agent`）：Alpine Linux（自动兼容 BusyBox `wget`，缺失 `/etc/ssl/certs/ca-certificates.crt` 时自动尝试通过 `apk` 安装 `ca-certificates`，并使用 `supervise-daemon` 守护进程）
  - **无 `systemd` / `OpenRC` 环境**（如容器或其它 init 系统）：脚本仍可下载二进制并生成 `/etc/mcui-agent/agent.json`，需自行托管运行 `/usr/local/bin/mcui-agent -config /etc/mcui-agent/agent.json`
  - **节点依赖**：需 root 权限及 `curl` 或 `wget`；通过 HTTPS 连接主控、探测公网 IP 或远程下发 `Xray-core` 时需具备可用根证书（`ca-certificates`）。

## 构建与测试

```bash
# 编译前端并内嵌构建 mcui-master 与 mcui-agent 静态二进制
make build

# 运行全量竞态测试（含裸 Agent 注册 -> 远程下发安装 Xray -> 入站下发 -> 流量汇总 -> 订阅生成端到端测试）
make test
```

仅构建和检查 Agent 时，可以运行 `go build ./cmd/agent` 和 `go test ./internal/agent/...`。
Agent 会向面板上报自身的构建版本：GitHub Release 和 GHCR 镜像使用发布标签，
未注入版本的本地构建显示 `dev`。手动构建 Docker 镜像时可通过 `--build-arg AGENT_VERSION=vX.Y.Z` 指定版本。
更新镜像不会自动更新已安装在节点上的 Agent，请在节点执行面板提供的更新命令；该命令会重启 Agent 服务。
Xray 配置下发的真实内核回归测试需要指定 Xray 可执行文件路径，并确保同一目录中有 `geoip.dat`：

```bash
MCUI_TEST_XRAY_BINARY=/path/to/xray go test ./internal/agent/core/xray -run TestApplyStateWithRealXray -v
```

未设置该环境变量时此测试会跳过。Agent 会先用临时的 `config.candidate.json` 校验配置，
通过后才应用并启动 Xray；启用的入站首次同步成功前，刚安装的 Xray 保持停止状态。

## Docker Compose 部署

需要已安装 Docker Engine 和 Docker Compose v2。在首次启动前，可在项目根目录创建 `.env` 设置对外端口，也可选填初始管理员账号密码：

```dotenv
MCUI_PORT=2053
# 可选：不设置时分别随机生成
# MCUI_ADMIN_USER=自定义用户名
# MCUI_ADMIN_PASS=自定义密码
```

拉取并启动主控面板：

```bash
docker compose up -d
docker compose logs -f master
```

首次将镜像发布到 GHCR 后，请在 GitHub Packages 设置中将 `mcui` 镜像设为 **Public**，这样服务器无需登录即可拉取。

浏览器访问 `http://服务器地址:2053`（或 `.env` 中配置的端口）。数据库首次初始化时，未设置的管理员用户名和密码分别随机生成，长度分别为 8 位和 12 位；初始凭据仅在创建账号后输出一次，可通过 `docker compose logs master` 查看。请妥善保管日志并在登录后修改凭据。管理员环境变量仅在数据库首次初始化时读取，已有账号升级后保持不变。数据库保存在 Docker 命名卷 `mcui-data` 中，容器重建或升级不会丢失数据；停止服务可运行 `docker compose down`。请确保节点服务器能通过该地址访问主控的 TCP 端口。

## 快速启动

```bash
# 启动主控（默认监听 :2053，首次初始化的账号密码输出在启动日志中）
./bin/mcui-master -addr :2053 -db ./data/mcui.db -bin-dir ./bin
```

登录面板后（侧栏或直接访问对应页面路径）：
1. 在 **「节点与内核」**（`/nodes`）点击「添加节点」，在弹出的「操作命令」中复制安装命令，以 root 身份在节点机器执行（自动裸装 `mcui-agent` 并建立零端口反向连接）。
2. 点击在线节点（跳转至 `/nodes/:id`）打开详情抽屉，在对应的 **「内核插槽 (Core Slots)」** 中选择官方版本并点击安装（如安装 `Xray`）。
3. 在 **「入站管理」**（`/inbounds`，支持按节点与内核过滤并同步 `?node=`、`?core=` 参数）选择目标节点与已安装内核后创建入站（如 VLESS-Reality / Trojan / VMess / Shadowsocks / Mieru，并支持切换 JSON 模式直接编辑原始参数）。
4. 在 **「全局客户端」**（`/clients`）创建客户并勾选任意节点/内核的入站，一键复制聚合订阅链接或二维码；在单节点分享弹窗中，每个节点均支持一键切换标准分享链接与 Clash（Mihomo）`proxies` YAML 节点配置并复制。如需修改管理员账号密码可前往 **「系统设置」**（`/settings`）。

### 入站协议参数

入站表单会根据所选代理内核的能力动态展示可用协议、传输层、安全层与密钥生成工具，也可随时切换至 **「JSON 配置」** 模式直接编辑 `settings` 与 `streamSettings`（适用于扩展内核或自定义协议）：

- VLESS Encryption（`Xray` 支持）默认为 `none`。点击「生成加密参数」可生成 X25519 认证参数，也可填写 `xray vlessenc` 生成的匹配参数：`decryption` 下发至 Xray，`encryption` 写入客户端分享链接。需要使用支持 VLESS Encryption 的 Xray 和客户端；重新生成后需更新客户端订阅。
- REALITY 支持 Show 调试日志、uTLS 客户端指纹、最大时间差（毫秒，0 表示不限制）、SpiderX 和多个 Short ID。新建或重新生成密钥时生成四个随机 Short ID；也可自行增删，分享链接使用第一个。修改密钥或 Short ID 后需更新客户端订阅。
- Shadowsocks 支持传统 AEAD 及 `2022-blake3-aes-128-gcm`、`2022-blake3-aes-256-gcm`、`2022-blake3-chacha20-poly1305`。SS 2022 入站密钥可在入站表单中查看、修改或生成；新建时留空会自动生成，已有入站留空则保留原密钥。密钥须为标准 Base64：AES-128 使用 16 字节，AES-256 和 ChaCha20 使用 32 字节。修改密钥后需要所有客户更新订阅。AES 多用户模式从客户密码派生各自的密钥，并在订阅中组合服务端与客户密钥。请为客户设置高强度密码。
- Xray 的 SS 2022 ChaCha20 只支持单用户模式：绑定客户共享同一个入站密钥，无法单独撤销某一客户或统计其流量；当没有启用的客户时该入站不会启动。需要独立客户控制时请选择 SS 2022 AES。切换加密方法会更换服务端密钥，需要更新订阅。



- Mieru 使用 `mita`，支持 TCP、UDP 和端口范围；同节点所有 Mieru 入站共用服务端进程与用户，绑定任一启用 Mieru 入站的客户端可通过该节点所有 Mieru 端口连接。Email 是 Mieru 用户名，连接密码是 Mieru 密码。新增入站可选用 NoBrand v3.2.6 的 Profile 参数思路：`IPLC / 专线性能`（TCP、MTU 1400、关闭流量模式）、`普通公网`（保守 Traffic Pattern）、`强化伪装`（TCP 分片和更多填充）或 `高级自定义`。三个预设默认使用 TCP、MTU 1400、关闭多路复用、无等待握手、关闭低熵；编辑这些参数后 Profile 自动转为自定义。服务端流量模式是 Mieru 实例级配置，同节点入站需保持一致。Traffic Pattern 需要 mita 3.28.0 或更新版本。
- Mieru 分享链接使用 `mierus://` 简单格式，包含用户名、密码、端口或端口范围、协议和客户端连接预设。预设中的客户端多路复用及握手参数用于分享链接；客户端流量模式仍需填写 `mieru export traffic-pattern` 输出的编码。服务端 `trafficPattern` 与客户端编码相互独立，不会自动转换。链接可用于原始订阅和 Base64 订阅；单节点弹窗同样支持切换为 Clash（Mihomo）`type: mieru` YAML 配置。
- 单节点 Clash（Mihomo）配置切换支持 VLESS、VMess、Trojan、Shadowsocks（含 SS 2022，默认启用 `udp: true` 与 `udp-over-tcp: true`）及 Mieru（默认启用 `udp: true`）；若入站启用了 Clash/Mihomo 尚未支持的 Xray 专有特性（如 `xhttp` 传输或非 `none` 的 VLESS Encryption），对应节点的 Clash 切换按钮将保持禁用并提示原因。
- mita 的 `get metrics` 提供累计的每用户上传和下载字节数；Agent 保存原子化快照并上报相邻采样间的增量，重启后从快照继续计算，也会处理计数器归零。首次没有快照时以当前值建立基线，不会把此前累计值补记到 MCUI。MCUI 按客户端 Email 汇总该用户在不同节点的流量；Mieru 上游不按监听端口拆分用户计数，因此不展示 Mieru 入站独立流量。mita 指标还会持久化在系统级 `/var/lib/mita/metrics.pb`。

Mieru Profile 的参数与 traffic-pattern 结构参考 [NoBrand-OneClick v3.2.6](https://github.com/ike-sh/NoBrand-OneClick/releases/tag/v3.2.6)；traffic-pattern 字段见 [Mieru 官方文档](https://github.com/enfein/mieru/blob/main/docs/traffic-pattern.md)。

真实 mita 驱动测试可在 Linux 执行（测试会短暂监听一个空闲端口）：

```bash
MCUI_TEST_MITA_BINARY=/path/to/mita go test ./internal/agent/core/mita -run TestApplyStateWithRealMita -v
# 同时提供客户端二进制可验证真实代理连接与用户流量（需要 curl 和外网）
MCUI_TEST_MITA_BINARY=/path/to/mita MCUI_TEST_MIERU_BINARY=/path/to/mieru go test ./internal/agent/core/mita -run TestApplyStateWithRealMita -v
```

### Agent 操作命令

节点卡片的「操作命令」提供安装、更新和卸载命令，均需在对应节点上以 root 身份执行。安装使用 24 小时内有效的一次性注册令牌；重新打开操作命令会生成新令牌，使此前未使用的令牌失效。已有 Agent 配置时安装会拒绝覆盖，更新会从当前主控下载 Agent 并重启服务，同时保留节点配置、凭证和数据。卸载会停止并移除 systemd 或 OpenRC（Alpine）服务、Agent 程序、配置，以及 `/var/lib/mcui-agent` 下的全部内核和数据；主控中的节点记录不会被删除。若节点既无 `systemd` 也无 `OpenRC`，需自行停止或重启手动运行的进程。

操作命令顶部的「关闭证书校验（insecure）」默认关闭，开启后会同步更新三条命令：下载脚本时跳过 TLS 证书校验，安装和更新时下载 Agent 也跳过校验；安装时还会让 Agent 连接主控时跳过校验。更新保留已有 Agent 的连接配置，不会修改此前保存的证书校验设置。仅在确需使用自签名等无法验证的证书时开启。

脚本也支持直接调用（`install` 可省略以兼容旧命令）：

```sh
curl -fsSL http://主控地址:2053/install-agent.sh | sh -s -- install --token 注册令牌
curl -fsSL http://主控地址:2053/install-agent.sh | sh -s -- update
curl -fsSL http://主控地址:2053/install-agent.sh | sh -s -- uninstall

# 未安装 curl 的最小化环境（如 Alpine Linux）可直接用 wget 拉取执行（跳过 TLS 校验时加 --no-check-certificate 与 --insecure）：
wget -qO- http://主控地址:2053/install-agent.sh | sh -s -- install --token 注册令牌
```
