# MCUI 项目安全漏洞与功能完备性全面审计报告

> [!NOTE]
> 本报告基于只读审计完成，**未修改本地 `z:\file\code\mcui` 或远程 `uk:/root/mcui` 的任何项目源码**。审计覆盖 Master 后端、Agent 与核心驱动（Xray / sing-box / Mieru）、前后端交互、订阅渲染、部署脚本、Docker 与 CI 配置，并在远程构建环境实际执行了完整构建、竞态测试与依赖漏洞扫描。

---

## 一、远程环境构建、测试与静态检查汇总

### 环境与仓库状态

- **本地 HEAD**：`4410e7b`（`style: format master models, server, and services with gofmt`），工作区干净。
- **远程 `uk:/root/mcui` HEAD**：`ac31db7`（`fix(sub): preserve clean inbound remark in ShareLinkItem`），工作区干净（仅落后本地 1 个 `gofmt` 格式化提交，功能逻辑一致）。
- **远程工具链**：Go `1.26.11`（linux/amd64）、Node `v20.19.2`、`pnpm`、`govulncheck v1.10.0`（本次新装于远程环境）。

### 检查结果总览

| 检查项 | 执行命令 / 范围 | 结果 | 备注 |
| :--- | :--- | :--- | :--- |
| Go 静态分析 | `go vet ./...` | **PASS** | 0 警告 / 0 错误 |
| Go 单元测试（含竞态检测） | `go test -race -count=1 ./...` | **PASS** | Master / Agent / Core / Tunnel / Sub 全部 12 个包通过 |
| 跨平台编译（`CGO_ENABLED=0`） | `mcui-master`、`mcui-agent-amd64`、`mcui-agent-arm64` | **PASS** | 产物大小 46MB / 12MB / 11MB（临时产物已清理） |
| Go 依赖漏洞扫描 | `govulncheck ./...` | **PASS** | `No vulnerabilities found.` |
| 前端 TypeScript 类型检查 | `pnpm exec tsc --noEmit` | **PASS** | 0 类型错误 |
| 前端生产构建 | `pnpm run build` | **PASS** | 单 JS 产物 `1,899.21 kB`（gzip `590.02 kB`），未做路由/组件级代码分割 |
| 前端依赖漏洞扫描 | `pnpm audit --json` | **PASS** | 192 个依赖，0 已知漏洞 |
| 遗留标记扫描 | `TODO` / `FIXME` / `XXX` / `HACK` | **PASS** | 全仓 `.go` / `.ts` / `.tsx` / `.sh` 共 0 处 |

---

## 二、安全漏洞审计（按风险等级排序）

### 🔴 高危漏洞（High）

#### H1. `admin` API Token 可通过备份导出/恢复绕过 `requireSessionOnly` 权限边界
- **位置**：[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L447-L470)、[backup_service.go](file:///z:/file/code/mcui/internal/master/service/backup_service.go#L214-L289)、[backup_service.go](file:///z:/file/code/mcui/internal/master/service/backup_service.go#L423-L455)、[auth_service.go](file:///z:/file/code/mcui/internal/master/service/auth_service.go#L49)
- **成因与影响**：
  - 修改密码、开启/关闭 2FA 等高敏感路由使用了 `requireSessionOnly` 中间件以禁止 API Token 访问；但 `POST /api/backup/export` 和 `POST /api/backup/restore` 仅使用了 `requireAdmin`，允许 `admin` 作用域的 API Token 调用。
  - `ExportSnapshot` 会完整导出 `mcui.db`，包含 `session_hmac_secret`、管理员密码哈希、明文 `totp_secret`、LDAP/SMTP/S3/WebDAV/Telegram 密钥及 ACME 私钥；`RestoreSnapshot` 会直接覆盖 `users` 与 `settings` 表。这使得一个 `admin` API Token 可以越权接管交互式管理员会话或重置 2FA/密码。
  - 此外，`RestoreSnapshot` 覆盖数据库中的 `session_hmac_secret` 后，未重载内存中已缓存的 `AuthService.secret`，也未断开已有的 Agent 隧道。
- **修复建议**：
  1. 将 `/api/backup/export`、`/api/backup/restore` 以及修改系统凭据/加密密钥的端点统一收紧至 `requireSessionOnly`。
  2. 备份恢复完成后同步刷新 `AuthService` 内存中的 HMAC 密钥并递增 `SessionEpoch`，强制失效旧会话；同时评估是否需重连 Agent 隧道。

#### H2. `panelBasePath` 校验不足导致 SPA `index.html` 存储型属性注入 / XSS
- **位置**：[audit_service.go](file:///z:/file/code/mcui/internal/master/service/audit_service.go#L165-L184)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L548-L552)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L2134-L2142)
- **成因与影响**：
  - `NormalizePanelBasePath` 仅过滤了 `..`、`//`、空白字符、`?`、`#`、`\`，未禁止 `"`、`'`、`<`、`>`、`=`、`;` 等 HTML 特殊字符。
  - `spaHandler()` 通过 `strings.ReplaceAll(html, 'src="/assets/', 'src="'+bp+'/assets/')` 将 `bp` 直接拼接到 HTML 属性中且未做 HTML 转义；同时全局响应头未配置 `Content-Security-Policy`。一旦 `panelBasePath` 被配置或篡改为包含特殊字符的值，会在所有面板页面触发存储型 XSS。
- **修复建议**：
  1. 对 `panelBasePath` 采用严格白名单正则（例如 `^/[A-Za-z0-9._/-]*$`，并禁止连续斜杠与 `..`）。
  2. 在注入 `index.html` 时对路径执行 `html.EscapeString`，并为面板响应增加严格的 `Content-Security-Policy`。

#### H3. LDAP 测试 / 通知 / 远程备份存在已存密钥外泄与 SSRF 风险
- **位置**：[ldap_service.go](file:///z:/file/code/mcui/internal/master/service/ldap_service.go#L206-L232)、[notify_service.go](file:///z:/file/code/mcui/internal/master/service/notify_service.go#L110-L134)、[notify_service.go](file:///z:/file/code/mcui/internal/master/service/notify_service.go#L265-L292)、[backup_service.go](file:///z:/file/code/mcui/internal/master/service/backup_service.go#L197-L202)、[backup_service.go](file:///z:/file/code/mcui/internal/master/service/backup_service.go#L611-L635)、[backup_service.go](file:///z:/file/code/mcui/internal/master/service/backup_service.go#L677-L784)
- **成因与影响**：
  - `POST /api/settings/ldap/test` 允许在请求中临时覆盖 `host`、`port`、`useTls: false`，同时复用数据库已保存的 `BindPassword`（通过占位符 `preserveSecret`），导致已保存的明文 LDAP 绑定密码可能被重定向至任意外部主机并以明文传输。
  - 同样的问题也出现在 WebDAV、S3、Webhook、SMTP 配置测试/发送逻辑中：目标地址未校验协议/私网/回环/云元数据网段（如 `169.254.169.254`），且 `http.Client` 默认跟随 HTTP 重定向，存在 SSRF 与凭据泄漏面。
- **修复建议**：
  1. 当测试或更新请求修改了目标主机、端口、协议或降低 TLS 安全等级（如关闭 TLS）时，禁止复用已存储的掩码密钥，必须要求用户重新输入密钥。
  2. 为所有对外 HTTP/TCP 客户端增加自定义 `DialContext` 与 `CheckRedirect`，默认禁止访问回环、Link-Local（含云元数据地址）与未授权私网地址（如有内网集成需求，应通过显式环境变量/白名单放行）。

#### H4. Telegram Bot Token 通过错误日志、审计记录与前端状态明文泄漏
- **位置**：[backup_service.go](file:///z:/file/code/mcui/internal/master/service/backup_service.go#L658-L667)、[notify_service.go](file:///z:/file/code/mcui/internal/master/service/notify_service.go#L231-L250)、[tgbot_service.go](file:///z:/file/code/mcui/internal/master/service/tgbot_service.go#L71)、[tgbot_service.go](file:///z:/file/code/mcui/internal/master/service/tgbot_service.go#L117-L125)
- **成因与影响**：
  - Telegram Bot Token 未经格式校验便直接拼接进请求 URL `https://api.telegram.org/bot<TOKEN>/...`。
  - 当网络超时、DNS 解析失败或 TLS 握手出错时，Go 标准库 `http.Client.Do` 返回的 `*url.Error` 会包含完整 URL（即明文 Token）。该错误信息随后会被写入 `LastBackupError`、持久化至 `AuditLog`、输出到 `slog.Warn` 日志或直接通过 API 返回给前端。
- **修复建议**：
  1. 校验 Telegram Bot Token 格式（如 `^[0-9]+:[A-Za-z0-9_-]+$`）。
  2. 统一封装错误脱敏函数（将 `/bot[^/\s]+/` 替换为 `/bot[REDACTED]/`），在记录日志、写入数据库或返回响应前清除所有 `*url.Error` 中的敏感凭据。

#### H5. `sing-box` 自定义仓库下载与 Agent 核心下载缺少可信源校验（Root 级代码执行）
- **位置**：[core_service.go](file:///z:/file/code/mcui/internal/master/service/core_service.go#L540-L603)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L1135)、[driver.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/driver.go)、[driver.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/driver.go)、[driver.go (mita)](file:///z:/file/code/mcui/internal/agent/core/mita/driver.go)
- **成因与影响**：
  - 虽然 Master API 层面拒绝了直接传入 `archiveUrl`/`sha256` 覆盖官方源，但 `InstallNodeCoreInput.CustomRepository` 对 `sing-box` 允许任意匹配 `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$` 的 GitHub 仓库。Master 会从该任意仓库拉取发布包并下发给 Agent，Agent 以 `root` 身份直接执行该二进制文件。
  - 在 Agent 侧，三个核心驱动下载 `ArchiveURL` 时同样未强制 HTTPS 或校验下载源域名白名单，若管理信道或配置被劫持，存在 SSRF 与明文 HTTP 投毒风险。
- **修复建议**：
  1. 对 `CustomRepository` 使用显式后端环境变量白名单（如 `MCUI_ALLOWED_CUSTOM_REPOS`），默认仅允许官方可信仓库；若需支持第三方 fork，应要求管理员在服务端配置文件中显式启用并绑定 SHA-256 校验。
  2. 在 Agent 侧下载逻辑中强制 `https://` 协议并校验预期 SHA-256 摘要，禁止无摘要校验的二进制覆盖执行。

#### H6. Agent 侧 Xray 保留标签 `"mcui-api"` 缺少入站冲突校验
- **位置**：[config.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/config.go#L38-L60)、[config.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/config.go#L188-L192)
- **成因与影响**：
  - `renderOutbounds` 与 `renderRouting` 均禁止使用保留标签 `"mcui-api"`，但 `RenderConfigWithCertificateDir` 渲染入站时未检查 `ib.Tag != "mcui-api"`，也未检查重复入站标签。
  - 若存在标签为 `"mcui-api"` 的对外入站，它会命中 Xray 内置 `apiRule`，从而将无鉴权的 Xray 内部 gRPC API（`HandlerService`/`StatsService`）暴露给外部流量。
- **修复建议**：在 Master 入站保存校验以及 Agent `RenderConfigWithCertificateDir` 中，明确拒绝保留标签（如 `mcui-api`）和重复的入站标签。

#### H7. `sing-box` 传统 AEAD Shadowsocks 在清空所有客户端后凭据未失效
- **位置**：[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L170-L195)、[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L511-L539)
- **成因与影响**：
  - `skipInbound` 注释表明传统 AEAD（如 `aes-256-gcm`、`chacha20-ietf-poly1305`）在无有效客户端时应当跳过该入站；但第 191-194 行代码仅在加密方式为 `2022-blake3-*` 时返回 `true`，对传统 AEAD 返回 `false`。
  - 结果是即便所有客户端均已删除、禁用或过期，该入站仍会使用服务端 `serverPwd` 继续监听并提供服务，导致访问撤销失效。
- **修复建议**：统一在 `skipInbound` 中对无有效活跃客户端的传统 AEAD Shadowsocks 入站返回 `true`，并补充单元测试覆盖传统 AEAD 零客户端/全过期场景。

#### H8. 未校验的本地文件路径、Hysteria2 `masquerade` 与 `rule_set` 透传给 Root 核心进程
- **位置**：[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L91-L97)、[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L332-L334)、[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L738-L760)、[config.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/config.go#L376-L384)
- **成因与影响**：
  - `certificatePath` / `keyPath`、`certificateFile` / `keyFile`、Hysteria2 `masquerade`（在 `sing-box` 中支持 `file:///...` 静态目录暴露与 `http://...` 反向代理）以及 `rule_set` 的路径/URL 均未经路径边界或协议校验，直接写入以 `root` 权限运行的代理核心配置。
  - 这为节点主机上的任意文件读取/暴露和内网反代提供了通道。
- **修复建议**：
  1. 在 Agent 侧限制证书路径必须位于受控目录（如 Agent 证书目录或明确配置的 `/etc/mcui/certs`）内，经过 `filepath.Clean` 与 `filepath.EvalSymlinks` 校验后拒绝路径穿越。
  2. 对 Hysteria2 `masquerade` 禁止 `file://` 协议，对 `http://`/`https://` 目标进行主机校验；对 `rule_set` 限制仅允许受控本地路径或受限远程 URL。

#### H9. Agent 探测接口与 Master 回退探测缺少内网隔离与并发控制（SSRF / 内网探测）
- **位置**：[probe.go](file:///z:/file/code/mcui/internal/agent/api/probe.go#L42-L330)、[reality_watch_service.go](file:///z:/file/code/mcui/internal/master/service/reality_watch_service.go#L301-L335)
- **成因与影响**：
  - `/v1/probe/reality` 与 `/v1/probe/outbound` 未校验目标 IP（允许探测回环、RFC1918 内网与云元数据地址）、未限制 URL 协议、默认跟随重定向且缺少并发上限。
  - `ProbeReality` 还会返回对端 TLS 证书的 CN 与 Issuer，可用于探测内网 HTTPS 服务信息。
- **修复建议**：在拨号阶段校验解析后的目标 IP，默认禁止私网/回环/元数据地址；限制 `http`/`https` 协议、禁用自动重定向，并添加并发信号量与速率限制。

#### H10. Agent Xray `extractZip` 存在解压炸弹、非普通文件与路径扁平化覆盖缺陷
- **位置**：[driver.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/driver.go#L297-L330)
- **成因与影响**：
  - 解压时使用 `filepath.Base` 将所有层级文件扁平化并直接以 `0o755` 写入目标目录，未检查 `f.Mode().IsRegular()`（可能处理符号链接或特殊条目）；
  - 虽限制单文件最大 256 MB，但缺少解压总大小上限（256 MB × N 文件可耗尽磁盘）且超长文件会被静默截断而非报错。
- **修复建议**：仅解压白名单文件名（如 `xray`、`geoip.dat`、`geosite.dat`），校验 `f.Mode().IsRegular()`，增加累计解压字节上限与文件数上限，且当读到 `maxBytes+1` 时明确返回错误而非静默截断。

#### H11. Agent RPC 接口缺少请求体大小限制且 `hopPorts` 存在 CPU/规则耗尽风险
- **位置**：[server.go (agent)](file:///z:/file/code/mcui/internal/agent/api/server.go#L97)、[server.go (agent)](file:///z:/file/code/mcui/internal/agent/api/server.go#L181-L275)、[port_hop.go](file:///z:/file/code/mcui/internal/agent/api/port_hop.go#L85-L91)、[port_hop.go](file:///z:/file/code/mcui/internal/agent/api/port_hop.go#L118-L145)
- **成因与影响**：
  - 5 个 Agent RPC 处理函数直接对 `r.Body` 进行 `json.NewDecoder` 解码而未使用 `http.MaxBytesReader`，存在大包内存耗尽风险。
  - `combineHopRules` 未对输入条目数量与重复项设限，且每条规则可能循环遍历 `1..65535`，畸形规则会导致显著 CPU 消耗。
- **修复建议**：为所有 Agent HTTP 接口统一包裹 `http.MaxBytesReader`（如 4–8 MB 上限）；对 `hopPorts` 使用区间合并算法并限制最大端口段数量。

#### H12. 安装脚本以 Root 直接下载并执行 `master` 分支未校验的 `acme.sh`
- **位置**：[install-master.sh](file:///z:/file/code/mcui/scripts/install-master.sh#L474-L478)
- **成因与影响**：脚本直接拉取 `https://raw.githubusercontent.com/acmesh-official/acme.sh/master/acme.sh` 并以 `root` 权限执行 `sh "$installer"`，未锁定发布标签/提交哈希，也无 SHA-256 校验，存在供应链投毒风险。
- **修复建议**：锁定 `acme.sh` 到具体发布版本 Tag/Commit，并在脚本中内置对应的 SHA-256 校验值，校验失败立即中止执行。

---

### 🟡 中危漏洞（Medium）

#### M1. Telegram Bot 运维指令仅校验群组 ID，未校验发送者身份且缺少审计日志
- **位置**：[tgbot_service.go](file:///z:/file/code/mcui/internal/master/service/tgbot_service.go#L87-L95)、[SettingsOpsPanels.tsx](file:///z:/file/code/mcui/frontend/src/SettingsOpsPanels.tsx#L352-L354)
- **问题**：代码仅核验 `upd.Message.Chat.ID` 是否在 `TelegramChatIDs` 列表中（前端占位示例亦明确提示填入群组 ID `-1001234567890`），从未校验 `upd.Message.From.ID`。这意味着告警群组内**任意成员**均可执行 `/restart`、`/renew` 以及 `/sub <email>`（直接获取任意客户端的订阅链接）。同时，Bot 触发的重启和续期未写入 `AuditLog`，`getUpdates` 响应解码也缺少 `io.LimitReader`。
- **修复建议**：将通知群组 ID 与运维授权管理员用户 ID（`AllowedUserIDs`）分离，仅允许白名单用户 ID（或私聊管理员）执行管理指令，并为所有 Bot 指令补充 `AuditLog` 记录与响应大小限制。

#### M2. `readonly` API Token 可读取核心私钥与全部客户端凭据；SQLite 文件权限偏宽
- **位置**：[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L464)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L499-L543)、[db.go](file:///z:/file/code/mcui/internal/master/db/db.go#L19-L22)、[install-master.sh](file:///z:/file/code/mcui/scripts/install-master.sh#L742)
- **问题**：
  - `readonly` 作用域的 API Token 可读取包含 REALITY 私钥、SS2022 服务端密钥、出站凭据及所有客户端 UUID/密码/订阅链接的接口。
  - SQLite 数据目录以 `0755` 创建，默认 umask 下 `mcui.db` 为 `0644`（同机任意本地用户可读），且库中明文存放 `session_hmac_secret`、`totp_secret`、LDAP/SMTP/S3/WebDAV/Telegram 密钥与代理私钥。
- **修复建议**：
  1. 为 `readonly` 响应剥离或脱敏私钥与订阅凭据字段（或拆分独立 `secrets:read` 权限）。
  2. 将数据目录设为 `0700`、数据库文件与 WAL/SHM 文件设为 `0600`；进一步建议引入应用层主密钥（环境变量/密钥文件）对高敏配置字段静态加密。

#### M3. 认证与 2FA 加固缺口
- **位置**：[auth_service.go](file:///z:/file/code/mcui/internal/master/service/auth_service.go#L65-L72)、[auth_service.go](file:///z:/file/code/mcui/internal/master/service/auth_service.go#L90-L126)、[totp.go](file:///z:/file/code/mcui/internal/master/service/totp.go#L40-L58)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L711-L718)
- **问题**：
  - 开启/关闭 TOTP 未递增 `SessionEpoch`，变更前已签发的旧会话继续有效。
  - TOTP 在 ±1 个时间片（90 秒）内无防重放机制，且缺少一次性恢复码（Recovery Codes）与 CLI 应急关闭 2FA 手段。
  - 开启 2FA 后，`handleLogin` 在密码正确但未提供 TOTP 时返回 `totpRequired: true` 且未计入失败次数，略微弱化了针对密码层的暴力猜测限流。
- **修复建议**：变更 TOTP 状态时递增 `SessionEpoch`；记录最近一次验证通过的 TOTP 时间步防止重放；提供离线恢复码与命令行重置功能；统一对登录前置步骤实施限流。

#### M4. WebSocket Hub 存在连接耗尽与慢客户端阻塞风险
- **位置**：[hub.go](file:///z:/file/code/mcui/internal/master/hub/hub.go#L29-L76)
- **问题**：缺少 `SetReadLimit`、读超时/心跳保活、最大连接数限制；`Broadcast` 在循环中同步以 2 秒写超时逐个写入客户端，单个慢客户端会拖慢整个广播循环进而影响 Agent 上报处理。
- **修复建议**：为每个 WS 客户端配置有界发送通道（满时丢弃或断开慢连接）、增加 ping/pong 心跳、`SetReadLimit` 及总连接数上限。

#### M5. 备份恢复与 3x-ui 导入接口遗漏临时文件清理
- **位置**：[ops_handlers.go](file:///z:/file/code/mcui/internal/master/server/ops_handlers.go#L272)、[ops_handlers.go](file:///z:/file/code/mcui/internal/master/server/ops_handlers.go#L338)
- **问题**：调用 `r.ParseMultipartForm(64 << 20)` 后未执行 `defer r.MultipartForm.RemoveAll()`，上传大文件（>64 MB）时会在临时目录持续遗留文件，可能耗尽磁盘空间。
- **修复建议**：在解析成功后立即添加 `if r.MultipartForm != nil { defer r.MultipartForm.RemoveAll() }`。

#### M6. LDAP 客户端无结果上限且网络/查询超时冲突
- **位置**：[ldap_client.go](file:///z:/file/code/mcui/internal/master/service/ldap_client.go#L42-L76)、[ldap_client.go](file:///z:/file/code/mcui/internal/master/service/ldap_client.go#L184)、[ldap_client.go](file:///z:/file/code/mcui/internal/master/service/ldap_client.go#L199-L211)
- **问题**：当 `sizeLimit == 0` 时对返回条目数和总字节数均无限制（存在 OOM 风险）；TCP 整体超时硬编码为 10 秒，而 LDAP Search 请求的 `timeLimit` 设为 15 秒，大型目录同步将在第 10 秒提前断开。
- **修复建议**：设置合理的条目数与响应字节上限（或启用分页查询），并将 TCP 读写超时调整至略大于 LDAP Search `timeLimit`。

#### M7. Agent 注册/隧道入口缺少限流，且安装引导脚本未校验 Agent 二进制哈希
- **位置**：[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L897-L920)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L1759-L1763)
- **问题**：Agent 注册与隧道连接端点未配置速率限制；`/install-agent.sh` 下载 `mcui-agent-linux-{arch}` 后未进行 SHA-256 校验即以 `root` 运行（在启用 `--insecure` 或明文 HTTP 时风险突出）。
- **修复建议**：为 `/api/agent/enroll` 和隧道握手入口增加基于 IP 的速率限制；由 Master 输出对应架构二进制的 SHA-256，并在引导脚本中先校验再安装。

#### M8. Agent 探测硬编码 `InsecureSkipVerify: true` 及传输/进程命令行凭据暴露
- **位置**：[probe.go](file:///z:/file/code/mcui/internal/agent/api/probe.go#L197-L200)、[client.go (tunnel)](file:///z:/file/code/mcui/internal/agent/tunnel/client.go#L95)、[client.go (tunnel)](file:///z:/file/code/mcui/internal/agent/tunnel/client.go#L178)、[client.go (tunnel)](file:///z:/file/code/mcui/internal/agent/tunnel/client.go#L305)、[main.go (agent)](file:///z:/file/code/mcui/cmd/agent/main.go#L24-L25)
- **问题**：`ProbeOutbound` 的 TLS 配置硬编码 `InsecureSkipVerify: true`；Agent 支持通过命令行参数传递注册 Token，会被同机进程通过 `/proc/<pid>/cmdline` 读取。
- **修复建议**：仅在用户明确允许跳过证书验证时设置 `InsecureSkipVerify`；优先通过环境变量或权限为 `0600` 的临时文件/标准输入传递 Enroll Token。

#### M9. Mita 驱动凭据撤销防回退保护不完整与 `MITA_INSECURE_UDS=1`
- **位置**：[driver.go (mita)](file:///z:/file/code/mcui/internal/agent/core/mita/driver.go#L56)、[driver.go (mita)](file:///z:/file/code/mcui/internal/agent/core/mita/driver.go#L304-L310)、[driver.go (mita)](file:///z:/file/code/mcui/internal/agent/core/mita/driver.go#L413-L486)
- **问题**：`mita` 驱动的 `lkgBlock` 保护在部分分支未阻止回退到包含已撤销用户的旧配置；且默认设置 `MITA_INSECURE_UDS=1`。
- **修复建议**：补全 Mita 的凭据变更与撤销检测逻辑（确保撤销生效时不允许回滚旧配置），并确认 Unix Socket 权限模型以评估移除 `MITA_INSECURE_UDS=1`。

#### M10. Xray / sing-box 配置渲染器静默吞掉 JSON 解析错误（存在 TLS 降级风险）
- **位置**：[config.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/config.go#L125-L135)、[config.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/config.go#L376-L395)、[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L197-L207)
- **问题**：当 `StreamSettings` JSON 解析失败时，Xray 渲染器直接忽略错误继续渲染，可能使原本配置了 TLS / REALITY 的入站静默降级为明文 TCP。
- **修复建议**：遇到非空 JSON 字段反序列化错误时应显式返回错误并中止应用，绝不静默回退到无加密配置。

#### M11. Agent 目录与临时文件原子性/权限管理不足
- **位置**：[main.go (agent)](file:///z:/file/code/mcui/cmd/agent/main.go#L65)、[driver.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/driver.go#L151-L237)、[config.go (agent)](file:///z:/file/code/mcui/internal/agent/config/config.go#L43-L47)、[server.go (agent)](file:///z:/file/code/mcui/internal/agent/api/server.go#L140-L156)、[server.go (agent)](file:///z:/file/code/mcui/internal/agent/api/server.go#L368-L396)
- **问题**：`DataDir` 和 `cores/xray` 以 `0755` 创建；使用固定 `.tmp` 文件名存在并发覆盖风险；`config.Save` 与 `PerformSelfUpdate` 在 `os.Rename` 前缺少 `Sync()`；核心安装流程在未检查并发锁之前就先写入 `/tmp`。
- **修复建议**：将 Agent 数据目录收紧至 `0700`，使用 `os.CreateTemp` 在目标同目录生成临时文件并 `Sync()` 后原子替换，将并发安装锁前置到下载开始之前。

#### M12. 部署配置、HTTP 安全头与审计日志覆盖缺口
- **位置**：[install-master.sh](file:///z:/file/code/mcui/scripts/install-master.sh#L558-L574)、[install-master.sh](file:///z:/file/code/mcui/scripts/install-master.sh#L765-L773)、[compose.yaml](file:///z:/file/code/mcui/compose.yaml#L3-L11)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L414-L429)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L548-L552)
- **问题**：
  - 安装脚本在 `check_service` 失败后会残留含明文初始管理员账号密码的 `/etc/mcui/master.env`；第 558-574 行通过命令行参数向 `curl` 传入登录 JSON、Bearer Token 和注册 Token（暴露于进程列表）。
  - `compose.yaml` 默认 `MCUI_TRUSTED_PROXIES=127.0.0.1/32,::1/128,172.16.0.0/12` 过宽（同宿主 `172.16.0.0/12` 内任意容器均可伪造 `X-Forwarded-For` / `X-Forwarded-Proto` 绕过限流与 HTTPS 判断），且镜像使用浮动 `:latest` 搭配 `pull_policy: always`。
  - Master 缺少 `Content-Security-Policy` 与 HTTPS 下的 `Strict-Transport-Security`；独立订阅端口 Handler 遗漏 `X-Frame-Options: DENY`。
  - 约 15+ 个 Master 写接口未记录 `AuditLog`（包括证书管理、节点增改/轮换/升级、入站 CRUD、客户端 CRUD/重置流量、核心操作/卸载）。
- **修复建议**：安装脚本添加 `trap` 确保清理凭据并用 `--config -` 通过标准输入向 `curl` 传参；收窄默认可信代理网段并固定镜像版本；补齐安全响应头与高危写操作的审计日志。

---

### 🟢 低危与代码加固项（Low）

1. **密钥派生与参数校验**（[keys.go](file:///z:/file/code/mcui/pkg/crypto/keys.go#L75-L82)）：SS2022 用户密钥使用无盐单轮 SHA-256（建议采用 HKDF 结合入站/用户上下文派生）；`RandomHex` / `RandomBase64` 缺少 `byteLen <= 0` 参数保护。
2. **回滚对比潜在 Panic 与遗漏项**（[driver.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/driver.go#L635-L678)、[driver.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/driver.go#L734-L775)）：`safeCredentialRollback` 对 `any` 类型直接用 `!=` 比较，遇到 slice/map 等不可比较 JSON 值会触发运行时 panic；且未覆盖 REALITY 私钥/`shortId` 轮换与 Shadowsocks 加密方式变更。
3. **安装脚本正则校验偏宽松**（[install-master.sh](file:///z:/file/code/mcui/scripts/install-master.sh#L90-L93)、[install-master.sh](file:///z:/file/code/mcui/scripts/install-master.sh#L679-L692)）：域名/IP 正则允许前导连字符及非法 IP 八位组（如 `999.999.999.999`）。
4. **容器与 CI 供应链加固**（[Dockerfile](file:///z:/file/code/mcui/Dockerfile)、[docker-entrypoint.sh](file:///z:/file/code/mcui/docker-entrypoint.sh)、[ci.yml](file:///z:/file/code/mcui/.github/workflows/ci.yml)、[publish-ghcr.yml](file:///z:/file/code/mcui/.github/workflows/publish-ghcr.yml)）：基础镜像未固定 digest、缺少 `HEALTHCHECK`、入口脚本使用 `chown -R` 而非 `chown -Rh`；`ci.yml` 未对 shell 脚本执行 `shellcheck`；`publish-ghcr.yml` 未从 `go.mod` 传递 `GO_VERSION` 且未生成 SBOM/provenance。
5. **前端小项安全与防误操作**（[SettingsOpsPanels.tsx](file:///z:/file/code/mcui/frontend/src/SettingsOpsPanels.tsx#L569)、[SettingsEcosystemPanels.tsx](file:///z:/file/code/mcui/frontend/src/SettingsEcosystemPanels.tsx#L75)、[SettingsEcosystemPanels.tsx](file:///z:/file/code/mcui/frontend/src/SettingsEcosystemPanels.tsx#L310)）：数据库备份恢复为单次点击无二次确认弹窗；部分 `fetch` 直接带 `credentials: 'include'` 绕过全局 401 拦截器；外链缺少 `rel="noopener noreferrer"`。

---

## 三、未完善的功能、逻辑缺陷与前后端不一致

### 🔴 高影响功能缺陷（High）

#### F1. ACME 双栈 IP 证书在 Let's Encrypt 上不可用（缺少 `shortlived` Profile 且无远程节点挑战转发）
- **位置**：[acme_service.go](file:///z:/file/code/mcui/internal/master/service/acme_service.go#L289)、[install-master.sh](file:///z:/file/code/mcui/scripts/install-master.sh#L505)
- **问题**：
  - 安装脚本已正确传入 `--certificate-profile shortlived`，但 Master 内置 `ACMEService` 调用 `client.AuthorizeOrder(ctx, authzIDs)` 时**未传入** `acme.WithOrderIssuanceProfile("shortlived")`（远程验证 `golang.org/x/crypto v0.59.0` 已原生支持该选项）。Let's Encrypt 默认 `classic` profile 会直接拒绝 IP 标识符订单。
  - 同时，HTTP-01 挑战响应路由仅挂载在 Master 上（`GET /.well-known/acme-challenge/{token}`），Agent 节点并未托管挑战响应，因此为远程工作节点自动签发 IP 证书时无法完成校验。
- **修复建议**：当 `len(ipAddrs) > 0` 时附加 `acme.WithOrderIssuanceProfile("shortlived")`；并在 Agent 侧增加临时 HTTP-01 挑战响应能力（或文档明确说明仅支持 Master 本机/反代回源）。

#### F2. Agent Hysteria2 端口跳跃在 `iptables` 上必然失败，且重连/重启后丢失或被误删
- **位置**：[port_hop.go](file:///z:/file/code/mcui/internal/agent/api/port_hop.go#L115-L228)、[client.go (tunnel)](file:///z:/file/code/mcui/internal/agent/tunnel/client.go#L221)、[server.go (agent)](file:///z:/file/code/mcui/internal/agent/api/server.go#L52)、[server.go (agent)](file:///z:/file/code/mcui/internal/agent/api/server.go#L179-L250)
- **问题**：
  - `iptables` 规则传入 `--dport 20000-30000`（连字符），而 `iptables` 语法要求冒号 `20000:30000`，导致所有区间跳跃规则在 `iptables` 模式下必定报错失败；且缺少 `ip6tables` IPv6 支持。
  - `connectOnce` 每次隧道重连都会新建 `api.NewServer` 与空的 `portHopManager`，随后下发 Xray 配置时会误清仍在运行的 `sing-box` 端口跳跃规则。
  - Agent 启动（`RestoreAll`）时未恢复端口跳跃规则，核心 `Stop` / `Uninstall` 时也未清理残留防火墙规则。
- **修复建议**：将 `iptables` 端口范围分隔符改为 `:` 并补齐 `ip6tables`；将 `portHopManager` 提升为 Agent 进程级单例并按 core 分离状态，在 `RestoreAll` 时恢复、在 `Stop`/`Uninstall` 时清理。

#### F3. OpenAPI 文档对外暴露不存在的接口路径且遗漏 30+ 路由
- **位置**：[openapi.go](file:///z:/file/code/mcui/internal/master/server/openapi.go#L148-L150)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L543)
- **问题**：OpenAPI 规范声明的 `GET /api/clients/{id}/subscription` 在后端实际不存在（返回 404），真实路径为 `GET /api/clients/{id}/links`；此外文档缺少请求/响应 Schema，且遗漏了 30 余个已上线路由。
- **修复建议**：修正该路径，补齐全部公开 API 的路由与 Schema（或引入从代码注释/结构体自动生成 OpenAPI 规范的机制）。

#### F4. LDAP 与远程备份的“留空保留密码”逻辑缺陷导致已存凭据被静默清空
- **位置**：[SettingsEcosystemPanels.tsx](file:///z:/file/code/mcui/frontend/src/SettingsEcosystemPanels.tsx#L600)、[SettingsOpsPanels.tsx](file:///z:/file/code/mcui/frontend/src/SettingsOpsPanels.tsx#L629-L678)、[backup_service.go](file:///z:/file/code/mcui/internal/master/service/backup_service.go#L155-L161)
- **问题**：
  - `LDAPSyncPanel` 输入框提示“留空保持不变”，但后端 `preserveSecret("", existing)` 仅在收到掩码占位符时才保留旧值，提交空字符串会把已保存的 `BindPassword` 直接清空。
  - `BackupMigrationPanel` 按当前选中的目标类型（S3 / WebDAV / Telegram）条件渲染表单字段，切换目标并保存时，未挂载目标的密码字段会以 `""` 提交，静默清空其它目标的已存凭据。
- **修复建议**：明确区分“未修改（保持旧值）”与“显式清除”语义（例如空字符串保留原值，清除需显式传 `clearXxx: true`）；前端仅提交当前编辑区块的字段或保留隐藏字段的掩码占位符。

#### F5. SMTP TLS 开关端到端失效
- **位置**：[SettingsOpsPanels.tsx](file:///z:/file/code/mcui/frontend/src/SettingsOpsPanels.tsx#L380-L405)、[notify_service.go](file:///z:/file/code/mcui/internal/master/service/notify_service.go#L47)、[notify_service.go](file:///z:/file/code/mcui/internal/master/service/notify_service.go#L71)、[notify_service.go](file:///z:/file/code/mcui/internal/master/service/notify_service.go#L337-L365)
- **问题**：前端通知设置界面没有 `smtpUseTls` 控件，保存设置时会把数据库里的 `smtpUseTls` 覆盖为 `false`；而后端 `sendEmail()` 实现也完全忽略了 `cfg.SMTPUseTLS` 字段。
- **修复建议**：在前端补齐 SMTP TLS/STARTTLS 开关，并在后端 `sendEmail()` 中根据配置正确建立隐式 TLS（465）或 STARTTLS（587）连接。

#### F6. Agent 子进程双 `Wait()` 竞态与断网时流量数据永久丢失
- **位置**：[driver.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/driver.go)、[driver.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/driver.go)、[client.go (tunnel)](file:///z:/file/code/mcui/internal/agent/tunnel/client.go#L269-L295)
- **问题**：
  - `xray` 与 `singbox` 驱动在后台 goroutine 中调用 `cmd.Wait()`，同时在 `stopLocked()` 中又调用 `d.cmd.Process.Wait()`，存在并发双 `Wait` 竞态（`mita` 驱动已用 `done` channel 正确规避）。
  - `tunnel/client.go` 的 `sendReport` 在向 Master POST 之前就先取出并清零了流量计数器；一旦网络抖动或 Master 返回非 2xx，该周期的流量增量会永久丢失。
- **修复建议**：将 `xray` / `singbox` 驱动统一改造为单 goroutine `Wait` + `done` channel 模式；流量上报改为发送确认成功后再清除或扣减对应批次，失败时合并回本地缓冲待下次重传。

#### F7. Agent `safeCredentialRollbackForSpec` 在使用托管/自签证书时误杀健康核心
- **位置**：[driver.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/driver.go#L524-L541)、[driver.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/driver.go#L715-L732)
- **问题**：回滚检查调用 `renderInbound` 时传入了空的 `managedCertDir`/`certDir`，导致渲染结果与实际运行配置不一致，可能将无关的配置拼写错误误判为凭据撤销失败，进而停止仍在健康运行的代理进程。
- **修复建议**：传入真实的证书目录上下文，确保对比基准与实际渲染完全一致。

#### F8. `ipify.org` 不可达时 Agent 每 4 秒心跳被阻塞 5 秒
- **位置**：[collector.go](file:///z:/file/code/mcui/internal/agent/sysinfo/collector.go#L160-L205)
- **问题**：当出网受限或 `ipify.org` 不可达时，公网 IP 探测未做失败退避且在心跳采集路径中同步等待 5 秒，严重拖慢每 4 秒一次的状态心跳；同时返回内容未用 `net.ParseIP` 校验。
- **修复建议**：将公网 IP 探测异步化并加入指数退避缓存（例如失败后退避至 1–10 分钟重试），且必须通过 `net.ParseIP` 校验返回结果。

#### F9. 前端中英双语国际化（i18n）严重未完成
- **位置**：`frontend/src/**`、[page.go (sub)](file:///z:/file/code/mcui/internal/master/sub/page.go#L705-L723)
- **问题**：
  - 尽管文档和路线图宣称支持双语，但全仓 `frontend/src/` 下 39 个源码文件中有 29 个（25 个中文 `.tsx` 页面/组件中有 16 个）**完全未引入 `useI18n`**，包括 `OverviewPage`、`NodesPage`、`RoutingPage`、`XrayRoutingPage`、`SingboxRoutingPage`、`SettingsOpsPanels`、`CoreSlotCard` 以及 `xray/*`、`singbox/*` 全部组件。
  - 已引入 `useI18n` 的 4 个核心页面（`ClientsPage`、`CertificatesPage`、`InboundsPage`、`SettingsPage`）翻译覆盖率也低于 15%。
  - 订阅 HTML 页面（[page.go](file:///z:/file/code/mcui/internal/master/sub/page.go#L705-L723)）在 `?lang=en` 下前端 JS 复制提示仍硬编码为中文。
- **修复建议**：统一提取 UI 文案至词典并补齐 `en-US` 翻译，为 CI 增加未翻译硬编码中文检查或明确文档中当前英文支持的覆盖范围。

#### F10. `InboundsPage.tsx` 自定义排序在分页第 2 页及以上彻底错乱
- **位置**：[InboundsPage.tsx](file:///z:/file/code/mcui/frontend/src/InboundsPage.tsx#L1172-L1179)、[InboundsPage.tsx](file:///z:/file/code/mcui/frontend/src/InboundsPage.tsx#L1638-L1661)
- **问题**：表格“上移/下移”操作将 Ant Design Table 传入的页内相对索引 `idx`（0..19）直接当作完整 `filtered` 数组的下标，导致用户在第 2 页及之后点击移动按钮时实际调换的是第 1 页的入站顺序。
- **修复建议**：通过 `record.id` 在完整数组中定位真实索引（`filtered.findIndex(x => x.id === record.id)`）后再交换。

---

### 🟡 中影响缺陷与边界问题（Medium）

1. **Master 隧道重连触发误报节点离线告警**（[manager.go](file:///z:/file/code/mcui/internal/master/tunnel/manager.go#L166-L177)）：新会话替换旧会话并关闭 `prev.session` 时，即使 `cur != ns` 仍调用了 `onClosed(nodeID)`，广播 `node.offline` 并发送误报“节点离线告警”。
2. **安装脚本与自定义 `panelBasePath` 及管道安装不兼容**（[install-master.sh](file:///z:/file/code/mcui/scripts/install-master.sh#L449)、[install-master.sh](file:///z:/file/code/mcui/scripts/install-master.sh#L777)）：健康检查写死请求 `/` 路径，配置自定义 `panelBasePath` 后 `mcui upgrade` / `mcui port` 会因 404 触发回滚；`install -m 755 "$0" /usr/local/bin/mcui` 在 `curl | bash` 模式下会失败；`upgrade()` 失败时不会回滚 Agent 二进制；脚本缺少 `uninstall` 与管理员密码/2FA 应急重置命令。
3. **`DeleteNode` 遗留多表孤儿数据**（[node_service.go](file:///z:/file/code/mcui/internal/master/service/node_service.go#L128-L156)）：删除节点未清理 `InboundHostRule`、`RealityWatch`（后台每 10 分钟仍继续查询）、`NodeUptimeStat`、`TrafficStat` 以及 `ManagedCertificate.NodeIDs` 中的节点引用。
4. **`AgentUpdateService` 升级失败后永久卡死在 `"updating"` 状态且存在临时文件竞争**（[agent_update_service.go](file:///z:/file/code/mcui/internal/master/service/agent_update_service.go#L567-L619)、[agent_update_service.go](file:///z:/file/code/mcui/internal/master/service/agent_update_service.go#L691-L693)、[server.go](file:///z:/file/code/mcui/internal/master/server/server.go#L803-L818)）：缺少超时重置机制；同架构并发升级共享 `.tmp` 路径；设置读写接口忽略了 `GetSettings`/`UpdateSettings` 错误。
5. **`RealityWatchService` 联动缺口**（[reality_watch_service.go](file:///z:/file/code/mcui/internal/master/service/reality_watch_service.go#L426-L480)、[notify_service.go](file:///z:/file/code/mcui/internal/master/service/notify_service.go#L175-L196)、[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L681)、[InboundRealityWatchModal.tsx](file:///z:/file/code/mcui/frontend/src/InboundRealityWatchModal.tsx#L92-L95)）：`reality_watch` 事件在通知设置中无独立开关；自动切换目标后忽略 `ReconcileNode` 错误且不标记 `config_dirty`；`sing-box` 渲染器仅读 `dest` 不读 `target`；前端弹窗操作后未失效 `['inbounds']` 查询缓存。
6. **出站探测（`ProbeOutbound`）对多协议支持不完整**（[probe.go](file:///z:/file/code/mcui/internal/agent/api/probe.go#L162-L512)）：UDP 类协议（WireGuard / Hysteria2 / TUIC）仅执行本地 `udp Dial`（无数据包往返，永远返回 `OK: true` 且延迟 ~0ms）；`mode="http"` 实际未穿透 VLESS/VMess/Trojan/SS/AnyTLS/Naive；`probeViaHTTPProxy` 硬编码 `http://`；非 2xx/3xx 响应缺少 `Error` 信息；`dialSOCKS5` 未响应 context 取消；不支持 `sing-box` 顶层 `wireguard` `peers` 格式。
7. **Master 业务服务边界缺陷**：
   - **入站克隆/迁移**（[inbound_service.go](file:///z:/file/code/mcui/internal/master/service/inbound_service.go#L531-L714)）：修改端口时未同步更新 Mieru 的 `settings.portRange`。
   - **客户端管理**（[client_service.go](file:///z:/file/code/mcui/internal/master/service/client_service.go#L550-L557)）：`ResetClientTraffic` 会将**已过期**的客户端重新启用（与 `ResetDueClients` 行为不一致）；`validateClientInput` 未校验 `in.Flow`。
   - **LDAP 批量同步性能**（[ldap_service.go](file:///z:/file/code/mcui/internal/master/service/ldap_service.go#L324-L354)）：循环中每新建一个用户就触发一次全节点下发（N 个用户触发 N 次全量同步），且忽略 `Update("enable")` 错误。
   - **备份恢复可靠性**（[backup_service.go](file:///z:/file/code/mcui/internal/master/service/backup_service.go#L499-L523)）：静默忽略 5 张表的 `CreateInBatches` 错误；先删 `dstACME` 再拷贝不具备原子性；未清理/恢复 `AuditLog` 与 `SubAccessLog`。
   - **3x-ui 迁移校验缺失**（[migration_3xui.go](file:///z:/file/code/mcui/internal/master/service/migration_3xui.go#L148-L238)）：绕过 `validateInboundInput`，允许将不兼容的 Xray 配置直接导入至 `sing-box`。
   - **订阅生成细节缺陷**（[page.go (sub)](file:///z:/file/code/mcui/internal/master/sub/page.go#L240-L252)、[service.go (sub)](file:///z:/file/code/mcui/internal/master/sub/service.go#L152)、[singbox.go (sub)](file:///z:/file/code/mcui/internal/master/sub/singbox.go#L326)）：HTML 页按周重置的星期索引采用 `0..6`（周日..周六），与后端 `1..7`（周一..周日）错位导致周日（`day=7`）显示异常；仅针对 Clash/sing-box 生效的 Host Rule 在 HTML 页被隐藏；Mieru 分享链接/Clash 配置忽略 Host Rule 的端口覆写；`sing-box` 订阅当 `skip=shadowsocks` 时会残留孤儿 `shadowtls` detour 出站。
8. **Agent 流量统计与核心驱动瑕疵**：
   - **Mieru 流量在概览统计中恒为 0**（[driver.go (mita)](file:///z:/file/code/mcui/internal/agent/core/mita/driver.go#L642-L681)、[node_service.go](file:///z:/file/code/mcui/internal/master/service/node_service.go#L369-L375)）：`mita` 驱动 `InboundTraffic` 固定返回 `nil`，导致总览分析与节点排行不计入 Mieru 流量；此外拉取指标时持锁 `d.mu` 长达 4 秒、丢弃首次轮询流量且重启后未清零快照。
   - **`sing-box` ShadowTLS 流量双倍计算 & `clash_api` 回退缺用户统计**（[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L63-L68)、[traffic.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/traffic.go#L26-L28)）：同时注册并累加了 `tag` 与 `tag-ss`；回退到 `clash_api` 时返回 `users = nil` 且 WS 连接缺少 `SetReadLimit`。
   - **`sing-box` 传输协议与自签证书缺陷**（[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L625-L665)、[config.go (singbox)](file:///z:/file/code/mcui/internal/agent/core/singbox/config.go#L778-L840)）：静默丢弃不支持的传输协议（`http`/`quic`/`xhttp`/`kcp`）并忽略 `ib.Sniffing`；自签证书不检查到期或 SNI 变更，且将 IP 类型的 SNI 误写入 `DNSNames` 而非 `IPAddresses`。
   - **Xray 驱动与 Agent 生命周期问题**（[driver.go (xray)](file:///z:/file/code/mcui/internal/agent/core/xray/driver.go#L190-L199)、[server.go (agent)](file:///z:/file/code/mcui/internal/agent/api/server.go#L109-L176)、[server.go (agent)](file:///z:/file/code/mcui/internal/agent/api/server.go#L281-L390)、[certificate.go (agent)](file:///z:/file/code/mcui/internal/agent/api/certificate.go#L70-L108)）：Xray 升级失败缺少 `.previous` 回滚；`ApplyState` 仅检查 `len(spec.Inbounds) == 0` 而非有效非跳过入站数；每 4 秒 fork 一次 `xray api statsquery` 进程；自更新未校验 `-version` 输出且写死 `CanSelfUpdate: true`；证书同步无删除清理 RPC、持锁跨长达 60 秒重启且无条件同时重启 Xray 与 sing-box。
9. **前端 UI 交互与状态 Bug**：
   - [ClientsPage.tsx](file:///z:/file/code/mcui/frontend/src/ClientsPage.tsx#L843-L857)：当 Host Rules 展开同一入站为多条链接时，使用 `String(item.inboundId || idx)` 导致 React Key 重复及 Clash 开关相互联动错乱。
   - [outboundLinkParser.ts](file:///z:/file/code/mcui/frontend/src/singbox/outboundLinkParser.ts#L164-L165)、[outboundLinkParser.ts](file:///z:/file/code/mcui/frontend/src/singbox/outboundLinkParser.ts#L286-L297)：`socks://` 与 `http://` 默认端口误填为 `443`（应为 `1080`/`80`），且 IPv6 `server` 保留了方括号 `[...]`。
   - [CertificatesPage.tsx](file:///z:/file/code/mcui/frontend/src/CertificatesPage.tsx#L36-L47)：`renderCertStatus` 遗漏后端实际使用的 `'issuing'` 状态（[acme_service.go](file:///z:/file/code/mcui/internal/master/service/acme_service.go#L166)）。
   - [App.tsx](file:///z:/file/code/mcui/frontend/src/App.tsx#L273-L278)：会话过期（401）后 WebSocket 仍每 3 秒无限重连。
   - [NodesPage.tsx](file:///z:/file/code/mcui/frontend/src/NodesPage.tsx#L307-L649)：查看 Agent 更新/卸载命令时会不必要地轮换节点 Enroll Token；节点详情抽屉遗漏 `publicIpv6` 展示。
   - 其它：6 个文件直接调用 `copyToClipboard()` 未捕获 Promise 拒绝；`AuditLogsPanel` 忽略后端分页的 `offset`/`total` 与 `action` 筛选；单 JS 产物达 1.9 MB 未做路由懒加载；仓库磁盘存在被 `.gitignore` 忽略的遗留文件 `release/audit-workflows.tar`。

---

## 四、优先级修复路线图

> [!IMPORTANT]
> 建议按 **P0（立即可利用的高危安全/核心损坏）→ P1（关键稳定性与业务缺陷）→ P2（体验、国际化与供应链加固）** 分阶段迭代修复。

### P0：立即修复（安全边界与核心功能不可用）
1. **收紧 Master 高危安全边界**：备份导出/恢复改用 `requireSessionOnly` 并重载 `AuthService.secret`；`panelBasePath` 严格正则白名单 + HTML 转义 + CSP；Telegram Bot Token 错误脱敏与格式校验；LDAP/Webhook/S3/WebDAV 修改主机或降级 TLS 时禁止复用旧密钥，并加 SSRF 防护。
2. **收紧 Agent Root 执行与配置安全**：限制 `CustomRepository` 为服务端白名单并强制 HTTPS + SHA-256；禁止 `"mcui-api"` 入站标签冲突；修复 `sing-box` 传统 AEAD 零客户端未停用漏洞；校验本地证书路径、禁用 `masquerade` `file://`；修复 Xray `extractZip` 解压校验并为 Agent RPC 增加 `MaxBytesReader`。
3. **修复直接损坏的核心功能**：ACME IP 证书补充 `acme.WithOrderIssuanceProfile("shortlived")`；修复 Hysteria2 `iptables` 冒号语法与重连清规则 Bug；修复 LDAP/Backup 保存时静默清空密码的 Bug；修复 `InboundsPage` 第 2 页+ 排序错乱。

### P1：短期修复（高影响稳定性、准确性与中危安全）
1. **加固认证、权限与 Bot 运维**：Telegram Bot 拆分授权用户 ID 与通知群组 ID 并补审计日志；`readonly` Token 脱敏私钥/凭据；SQLite 与 Agent 目录权限收紧至 `0700`/`0600`；2FA 变更刷新 `SessionEpoch` 并防重放。
2. **修复数据丢失与竞态**：解决 `xray`/`singbox` 双 `Wait()` 竞态；Agent 流量上报改为确认成功后再清零；`sysinfo` 公网 IP 探测异步退避；修复隧道重连误报节点离线；修复 `safeCredentialRollbackForSpec` 证书目录参数。
3. **补齐关键业务一致性**：打通 SMTP TLS 前后端；修正 OpenAPI 404 路径；补齐 `DeleteNode` 级联清理；修复 `AgentUpdateService` `"updating"` 卡死与临时文件竞争；修复 Mieru 概览流量为 0、ShadowTLS 流量双算及 `ResetClientTraffic` 误启用过期用户。
4. **修复安装脚本与容器安全**：锁定 `acme.sh` 版本与哈希；Agent 引导脚本增加二进制 SHA-256 校验；修复自定义 `panelBasePath` 健康检查与 `curl | bash` 兼容；收窄 `compose.yaml` 默认 `MCUI_TRUSTED_PROXIES`。

### P2：中期完善（双语体验、性能与工程化）
1. **前端 i18n 与交互打磨**：补齐 16 个零翻译 `.tsx` 组件及订阅页 JS 的英文文案；修复 `ClientsPage` Host Rule 重复 Key、`outboundLinkParser` 默认端口/IPv6、WS 401 无限重连与 `CertificatesPage` `issuing` 状态展示；引入 Vite 路由懒加载拆分 1.9 MB 单包。
2. **可观测性与审计完善**：补齐 15+ 写接口的 `AuditLog` 记录与前端分页筛选；为 WebSocket Hub 引入有界队列与心跳保活；修复 `ParseMultipartForm` 临时文件泄漏。
3. **供应链与代码质量加固**：Docker 基础镜像固定 digest 与健康检查；CI 增加 `shellcheck` 与 SBOM；改进 `ProbeOutbound` 的真实代理链路探测能力。

---

## 五、第一阶段修复记录（2026-12-06：高危安全漏洞 H1–H12）

本轮完成报告第二章全部 **12 项高危安全漏洞（H1–H12）** 修复，按攻击面拆分为独立提交；中/低危及功能缺陷（F1–F10、M1–M12、Low）留待后续阶段处理。

| 编号 | 修复内容摘要 | 主要涉及文件 |
| :--- | :--- | :--- |
| **H1** | `/api/backup/export`、`/api/backup/restore` 与 `PUT /api/backup/settings` 收紧至 `requireSessionOnly`；恢复快照时递增用户 `SessionEpoch`，并在成功后刷新 `AuthService` 内存 HMAC 密钥与断开既有 Agent 隧道重连 | `server.go`, `ops_handlers.go`, `auth_service.go`, `backup_service.go`, `tunnel/manager.go` |
| **H2** | `NormalizePanelBasePath` 改为严格白名单正则 `^(/[A-Za-z0-9._-]+)+$` 并拒绝 `.`/`..`；`GetSecuritySettings` 加载时同步校验；`spaHandler` 对属性路径执行 `html.EscapeString` 并注入按响应随机 Nonce 的 `Content-Security-Policy` | `audit_service.go`, `server.go` |
| **H3** | 新增共享 SSRF 防护包 `pkg/netutil`（拨号期 IP 拦截与重定向禁用，支持 `MCUI_ALLOW_PRIVATE_INTEGRATIONS` / `MCUI_INTEGRATION_ALLOW_CIDRS` 显式放行）；LDAP、SMTP、Webhook、S3、WebDAV 在修改目标或降低 TLS 安全等级时拒绝复用掩码密钥 | `pkg/netutil/ssrf.go`, `ldap_service.go`, `ldap_client.go`, `notify_service.go`, `backup_service.go`, `reality_watch_service.go` |
| **H4** | 校验 Telegram Bot Token 格式（`^[0-9]+:[A-Za-z0-9_-]+$`），统一脱敏 `*url.Error` 与日志/错误状态中的 `/bot<TOKEN>/` | `sec_helpers.go`, `notify_service.go`, `backup_service.go`, `tgbot_service.go` |
| **H5** | `sing-box` `CustomRepository` 仅允许内置官方仓或 `MCUI_ALLOWED_CUSTOM_REPOS` 白名单（第三方须显式绑定 `customSha256`）；Agent Xray/sing-box/Mita 下载均强制 HTTPS + 严格拨号校验 + SHA-256 | `core_service.go`, `xray/driver.go`, `singbox/driver.go`, `mita/driver.go` |
| **H6** | Xray `RenderConfigWithCertificateDir` 显式拒绝保留标签 `mcui-api` 与重复入站标签；sing-box `RenderConfig` 校验唯一入站标签 | `xray/config.go`, `singbox/config.go` |
| **H7** | 修复 sing-box `skipInbound` 逻辑，在零活跃客户端时统一跳过所有 Shadowsocks 入站（含传统 AEAD） | `singbox/config.go` |
| **H8** | 新增受控路径边界校验（`Clean` + `EvalSymlinks`）限制 Xray/sing-box 手工证书路径与本地 `rule_set` 路径；远程 `rule_set` 强制 HTTPS 外部源；Hysteria2 `masquerade` 禁止 `file://` 与 `file` 目录暴露并校验代理 URL | `pkg/netutil/path.go`, `xray/config.go`, `singbox/config.go`, `inbound_service.go`, `singbox_config_service.go` |
| **H9** | Agent `/v1/probe/reality` 与 `/v1/probe/outbound` 接入严格拨号器拦截私网/回环/元数据 IP、校验 `http`/`https` 协议、禁用自动重定向并限制并发探测数（上限 8） | `internal/agent/api/probe.go` |
| **H10** | Xray `extractZip` 限制条目总数（1024）、仅解压白名单普通文件（校验 `IsRegular()`）、禁止重复条目、限制单文件（256 MiB）及总大小（512 MiB）并在超限时显式报错 | `internal/agent/core/xray/driver.go` |
| **H11** | 为 Agent RPC 接口统一包裹 `http.MaxBytesReader`；`combineHopRules` 改为 `O(N log N)` 区间合并并限制最大端口段数量（64） | `internal/agent/api/server.go`, `internal/agent/api/port_hop.go` |
| **H12** | `scripts/install-master.sh` 锁定 `acme.sh` 至 `3.1.7` 发布源码包并强制核验 SHA-256 校验和后本地安装 | `scripts/install-master.sh` |

### 第一阶段验证结果（基线 `b86fabf`）

- **本地静态检查**：`gofmt`、`go mod verify`、`go vet -mod=readonly ./...`、`git diff --check` 全部通过。
- **远程 `uk:/root/mcui` 回归验证**：
  - `shellcheck scripts/install-master.sh`：通过（0 警告 / 0 错误）。
  - `go vet -mod=readonly ./...`：通过。
  - `go test -race -mod=readonly -count=1 -timeout 180s ./...`：全部 13 个有测试代码的包（含新增 `pkg/netutil` 及各模块 `audit_phase1_test.go`）全部 **PASS**。

---

## 六、第二阶段修复记录（2026-12-06：高影响功能缺陷 F1–F10）

本轮完成报告第三章全部 **10 项高影响功能缺陷（F1–F10）** 修复；中影响缺陷及安全加固项（M1–M12、Medium、Low）留待后续阶段处理。

| 编号 | 修复内容摘要 | 主要涉及文件 |
| :--- | :--- | :--- |
| **F1** | `ACMEService.obtainAndStore` 在存在 IP 标识符时自动附加 `acme.WithOrderIssuanceProfile("shortlived")`；新增 Agent 侧临时 80 端口 HTTP-01 挑战端点（`PUT /v1/acme/http01`、`DELETE /v1/acme/http01/{token}`，5 分钟 TTL 自动回收并在 80 被占用时安全回退 Master 反代） | `acme_service.go`, `tunnel/manager.go`, `agent/api/acme_http01.go`, `agent/api/server.go`, `pkg/proto/types.go` |
| **F2** | 修复 `iptables` 端口范围语法为冒号 `:` 并补齐 `ip6tables` IPv6 NAT 支持；将 `PortHopManager` 提升为 Agent 进程级单例并持久化至 `port-hops.lkg.json`，按核心隔离状态，在启动 `Restore` 时恢复运行中核心规则并在 `Stop`/`Uninstall`/退出时清理规则 | `agent/api/port_hop.go`, `agent/api/server.go`, `agent/tunnel/client.go`, `cmd/agent/main.go` |
| **F3** | 移除不存在的 `/api/clients/{id}/subscription`，修正为 `/api/clients/{id}/links`，并补全全部 `/api/*` 路由（Auth/2FA、Audit/Sub 日志、Settings、Backup/3x-ui、Certificates、Nodes/Cores、Inbounds/HostRules/RealityWatch、Clients）及请求/响应 Schema，新增路由一致性单元测试 | `master/server/openapi.go`, `master/server/audit_phase2_test.go` |
| **F4** | `LDAPSettings` 与 `BackupSettings` 明确区分“留空保持不变”与显式 `clear*` 清除语义（并保持对跨主机/降级重用的防护）；`BackupMigrationPanel` 改用 CSS 显隐保留各目标表单字段并增加显式清除勾选项 | `sec_helpers.go`, `ldap_service.go`, `backup_service.go`, `SettingsEcosystemPanels.tsx`, `SettingsOpsPanels.tsx`, `api.ts` |
| **F5** | 前端通知配置补齐 `smtpUseTls` 开关；后端 `NotifyService.sendEmail` 严格依据 `SMTPUseTLS` 执行 465 隐式 TLS 或强制 `STARTTLS`（不支持时报错而非静默降级明文） | `SettingsOpsPanels.tsx`, `notify_service.go` |
| **F6** | 为 `xray` 与 `sing-box` 驱动引入单 `cmd.Wait()` + `done` channel 消除双 `Wait()` 竞态；Agent `tunnel.Client.sendReport` 改为在本地缓冲未确认流量增量，仅在 Master 返回 2xx 后扣减，断网或异常响应不再丢流量 | `xray/driver.go`, `singbox/driver.go`, `agent/tunnel/client.go` |
| **F7** | `xray` 与 `sing-box` 的 `safeCredentialRollbackForSpec` 传入真实 `certDir` / `managedCertDir`，避免使用托管或自签证书时误判回滚失败并停掉健康核心 | `xray/driver.go`, `singbox/driver.go` |
| **F8** | `sysinfo.Collector` 将公网 IPv4/IPv6 探测异步并发化并增加指数退避缓存（1–10 分钟），通过 `net.ParseIP` 严格校验地址族，彻底消除断网时心跳阻塞 | `agent/sysinfo/collector.go` |
| **F9** | 补齐前端全部页面及 `xray/*`、`singbox/*` 组件、共享模块（`api.ts`、`cores.ts`、`theme.ts`、`CoreWidgets.tsx`、`CoreSlotCard.tsx`）中英双语翻译（支持响应式实时切换），并修复 `sub/page.go` `?lang=en` 下复制提示硬编码中文及 `CertificatesPage` 遗漏 `'issuing'` 状态展示 | `frontend/src/**`, `internal/master/sub/page.go` |
| **F10** | `InboundsPage.tsx` 自定义排序改用 `record.id` 在完整 `filtered` 数组中定位真实下标（`filtered.findIndex`），修复第 2 页及以上移动顺序错乱问题 | `frontend/src/InboundsPage.tsx` |

### 第二阶段验证结果（基线 `2766273`）

- **本地静态检查**：`gofmt`、前端全仓未翻译中文扫描、`git diff --check` 全部通过。
- **远程 `uk:/root/mcui` 回归验证**：
  - `go vet -mod=readonly ./...`：通过。
  - `go test -race -mod=readonly -count=1 -timeout 180s ./...`：全部 13 个有测试代码的包（含各模块新增 `audit_phase2_test.go`）全部 **PASS**。
  - `cd frontend && pnpm exec tsc --noEmit`：通过（0 类型错误）。

---

## 七、第三阶段修复记录（2026-12-08：中危安全漏洞 M1–M12）

本轮完成报告第二章全部 **12 项中危安全漏洞（M1–M12）** 修复；中影响功能缺陷与低危代码加固项（Medium 1–9、Low 1–5）留待后续阶段处理。

| 编号 | 修复内容摘要 | 主要涉及文件 |
| :--- | :--- | :--- |
| **M1** | Telegram Bot 运维新增独立 `telegramAllowedUserIds` 白名单校验，群组指令必须同时满足授权群组与授权发送者（未配置授权用户 ID 时仅允许已授权私聊）；补充 `tgbot.*` 审计日志与 API 响应大小上限 | `notify_service.go`, `tgbot_service.go`, `SettingsOpsPanels.tsx`, `api.ts` |
| **M2** | `readonly`/`monitor` API Token 响应剥离/脱敏客户端 UUID/密码/SubID、入站私钥与节点出站凭据，并将 `/api/clients/{id}/links` 收紧为 `admin` 作用域；SQLite 数据目录收紧至 `0700`、数据库及 WAL/SHM 文件收紧至 `0600` | `redact.go`, `server.go`, `openapi.go`, `db.go`, `install-master.sh` |
| **M3** | 开启/关闭 2FA 时递增 `SessionEpoch` 并刷新当前管理员 Cookie；TOTP 引入时间步防重放校验与 8 组一次性恢复码，支持 `mcui-master -reset-totp-user <user>` CLI 应急关闭 2FA；密码正确但缺 TOTP 时同样计入登录限流 | `models.go`, `totp.go`, `auth_service.go`, `ops_handlers.go`, `server.go`, `cmd/master/main.go`, `LoginView.tsx`, `SettingsOpsPanels.tsx` |
| **M4** | WebSocket Hub 增加总连接数上限（128）、每客户端有界发送队列（64）、`SetReadLimit(4096)`、ping/pong 心跳超时与慢客户端自动淘汰，消除广播阻塞与连接耗尽风险 | `internal/master/hub/hub.go` |
| **M5** | 备份恢复（`handleRestoreBackup`）与 3x-ui 导入（`handleImport3xUI`）在 `ParseMultipartForm` 后立即 `defer r.MultipartForm.RemoveAll()` 清理临时文件 | `internal/master/server/ops_handlers.go` |
| **M6** | LDAP 搜索引入默认条目数上限（10000）、响应总字节上限（16 MiB）与单帧 BER 上限（4 MiB），并将网络操作超时调整为 20 秒以大于 15 秒 LDAP `timeLimit` | `internal/master/service/ldap_client.go` |
| **M7** | `/api/agent/enroll`（20/min/IP）与 `/api/agent/tunnel`（30/min/IP）接入速率限制；Master `/install-agent.sh` 内嵌并支持 `/dl/{artifact}.sha256` 校验 Agent 二进制 SHA-256，支持通过 `MCUI_ENROLL_TOKEN` 环境变量传参 | `internal/master/server/server.go` |
| **M8** | Agent `ProbeOutbound` 改为按出站 `insecure`/`allowInsecure` 字段决定是否跳过证书校验并强制 TLS 1.2+；`mcui-agent` 支持 `MCUI_ENROLL_TOKEN`/`MCUI_NODE_TOKEN` 环境变量与 `-enroll-token-file`/`-token-file`，CLI 直接传 Token 时打印安全告警 | `agent/api/probe.go`, `cmd/agent/main.go`, `agent/tunnel/client.go` |
| **M9** | 移除 Mita 环境变量 `MITA_INSECURE_UDS=1` 并确保 `0700` 目录权限；修复 `safeRollback` 空密码撤销漏判、`Start()` 对 `lkgBlock` 检查及启动失败时残余 `config.json` 清理 | `internal/agent/core/mita/driver.go` |
| **M10** | Xray 与 sing-box 配置渲染器取消静默吞掉 JSON 解析错误：`decodeOptionalSection`、`StreamSettings` 与 `Sniffing` 非空解析失败时直接返回错误并中止渲染，杜绝 TLS/REALITY 静默降级 | `xray/config.go`, `singbox/config.go` |
| **M11** | Agent 数据目录与核心目录权限收紧至 `0700`，`config.Save` 改用同目录 `CreateTemp` + `Sync` + `Rename` 原子写入，Xray 安装改用随机临时文件/目录，`PerformSelfUpdate` 落盘前执行 `Sync()`，`handleInstallCoreArchive` 前置安装状态冲突检查 | `cmd/agent/main.go`, `agent/config/config.go`, `xray/driver.go`, `agent/api/server.go` |
| **M12** | 安装脚本通过 `RETURN` trap 与 stdin/`--config` 避免 `master.env` 凭据残留与 `curl`/命令行凭据暴露；`compose.yaml` 固定镜像标签 `v1.3.0` 并收窄默认 `MCUI_TRUSTED_PROXIES`；Master 为 HTTPS 响应添加 HSTS、为独立订阅端点补充 `X-Frame-Options: DENY`，并补齐节点/证书/核心/入站/客户端等写接口 `AuditLog` 记录 | `scripts/install-master.sh`, `compose.yaml`, `server.go`, `certificate_handlers.go`, `ecosystem_handlers.go` |

### 第三阶段验证结果（基线 `5457e52`）

- **本地静态检查**：`gofmt`、`git diff --check` 全部通过。
- **远程 `uk:/root/mcui` 回归验证**：
  - `shellcheck scripts/install-master.sh`：通过（0 警告 / 0 错误）。
  - `go vet -mod=readonly ./...`：通过。
  - `go test -race -mod=readonly -count=1 -timeout 240s ./...`：全部 13 个有测试代码的包（含各模块新增 `audit_phase3_test.go`）全部 **PASS**。
  - `cd frontend && pnpm exec tsc --noEmit`：通过（0 类型错误）。

---

## 八、第四阶段修复记录（2026-12-08：中影响功能缺陷 Medium 1–9 与低危加固项 Low 1–5）

本轮完成报告第三章全部 **9 项中影响功能缺陷（Medium 1–9）** 与第二章全部 **5 项低危代码加固项（Low 1–5）** 修复，至此审计报告全部待办项均已清零。

| 编号 | 修复内容摘要 | 主要涉及文件 |
| :--- | :--- | :--- |
| **Medium 1** | `tunnel.Manager` 仅在断开的是当前活跃会话（`cur == ns`）时触发 `onClosed`，消除隧道重连替换旧会话引发的误报离线告警 | `internal/master/tunnel/manager.go` |
| **Medium 2** | `scripts/install-master.sh` 健康检查改用根路径恒通的 `/install-agent.sh` 兼容自定义 `panelBasePath`；兼容 `curl \| bash` 管道安装；`upgrade()` 失败同步回滚 Agent 二进制；补齐 `reset-2fa` 与 `uninstall` 子命令及菜单项 | `scripts/install-master.sh`, `internal/master/server/server.go` |
| **Medium 3** | `NodeService.DeleteNode` 在事务内同步级联清理 `InboundHostRule`、`RealityWatch`、`NodeUptimeStat`、`TrafficStat` 及 `ManagedCertificate.NodeIDs` 引用 | `internal/master/service/node_service.go` |
| **Medium 4** | `AgentUpdateService` 为 `"updating"` 状态增加 6 分钟超时自动转失败保护；下载缓存改用同目录 `CreateTemp` + `Sync` + `Rename`；`server.go` 正确处理设置更新接口错误 | `internal/master/service/agent_update_service.go`, `internal/master/server/server.go` |
| **Medium 5** | 补齐 `onRealityWatch` 通知事件开关与前端控件；REALITY 自动切换后若 `ReconcileNode` 失败则标记 `config_dirty`；sing-box REALITY 渲染兼容读取 `target`；前端弹窗检查后失效 `['inbounds']` 缓存 | `notify_service.go`, `reality_watch_service.go`, `singbox/config.go`, `InboundRealityWatchModal.tsx`, `SettingsOpsPanels.tsx`, `api.ts` |
| **Medium 6** | `ProbeOutbound` 支持 sing-box 顶层 `wireguard` `peers`、HTTPS 代理探测与非 2xx/3xx 错误信息，`dialSOCKS5` 响应 `context` 取消，UDP 探测执行实际收发包可达性检测 | `internal/agent/api/probe.go` |
| **Medium 7** | Mieru 克隆/迁移更新 `settings.portRange`；`ResetClientTraffic` 不再误启用已过期客户端并校验 `in.Flow`；LDAP 批量同步使用延迟对账（`CreateClientWithoutReconcile`）并检查更新错误；`BackupService` 校验全部批量写入错误、原子切换 ACME 目录并包含/清理 `AuditLog` 与 `SubAccessLog`；3x-ui 迁移接入 `validateInboundInput`；订阅修复周重置 `1..7` 映射、HTML 展示 Clash/sing-box 专属 Host Rule、Mieru Host Rule 端口覆写与 sing-box 跳过 `shadowsocks` 时清理孤儿 `shadowtls` 出站 | `inbound_service.go`, `client_service.go`, `ldap_service.go`, `backup_service.go`, `migration_3xui.go`, `sub/page.go`, `sub/service.go`, `sub/singbox.go` |
| **Medium 8** | Mita 驱动跟踪 `inboundTags` 上报 `InboundTraffic`、释放持锁期间的 CLI 执行并修复首次轮询丢流量与重启清零；sing-box 修复 ShadowTLS 双倍统计、为 `clash_api` 补齐 `InboundUser` 统计与 WS `SetReadLimit`、显式拒绝不支持的传输协议、`ensureSelfSignedCert` 校验有效期/SAN 并正确写入 `IPAddresses`；Xray 驱动补齐 `.previous` 回滚、基于有效入站数的 `ApplyState` 判断及直连 HTTP/2 gRPC `QueryStats`（免 4s fork）；Agent 校验 `-version` 输出、按可执行目录可写性计算 `CanSelfUpdate`，证书部署缩短持锁区间、仅按引用重启核心并新增 `DELETE /v1/certificates/{id}` 清理 RPC | `mita/driver.go`, `singbox/config.go`, `singbox/traffic.go`, `singbox/driver.go`, `xray/driver.go`, `agent/api/server.go`, `agent/api/certificate.go`, `agent/tunnel/client.go`, `master/tunnel/manager.go`, `acme_service.go` |
| **Medium 9** | `ClientsPage` 使用 `${inboundId}-${idx}` 唯一 Key；`outboundLinkParser` 修复 `socks://`/`http://` 默认端口（`1080`/`80`）与 IPv6 方括号剥离；`App.tsx` WS 断线校验 401 停止无效重连并引入路由级 `React.lazy` 懒加载；`NodesPage` 查看命令不主动轮换 Enroll Token 并展示 `publicIpv6`；6 个前端文件统一捕获 `copyToClipboard` 拒绝；`AuditLogsPanel` 接入服务端分页与 `action` 筛选；清理遗留文件 `release/audit-workflows.tar` | `ClientsPage.tsx`, `outboundLinkParser.ts`, `App.tsx`, `NodesPage.tsx`, `SettingsOpsPanels.tsx`, `SettingsEcosystemPanels.tsx`, `SingboxRoutingPage.tsx`, `XrayRoutingPage.tsx`, `xray/*.tsx`, `singbox/RoutingSection.tsx` |
| **Low 1** | `pkg/crypto/keys.go` 为 `RandomHex`/`RandomBase64` 增加 `byteLen <= 0` 保护，SS2022 用户密钥升级为 HKDF-SHA256 派生并提供上下文派生函数 `Shadowsocks2022UserKeyWithContext` | `pkg/crypto/keys.go` |
| **Low 2** | `xray` 与 `sing-box` 的 `safeCredentialRollback` 改用 `jsonValueEqual` 消除不可比较 JSON 值 panic 风险，并补充 REALITY `privateKey`/`shortId` 与 SS `method` 变更防回退校验 | `xray/driver.go`, `singbox/driver.go` |
| **Low 3** | `scripts/install-master.sh` 收紧域名（RFC 1123）与 IPv4/IPv6 八位组/分段合法性校验 | `scripts/install-master.sh` |
| **Low 4** | `Dockerfile` 增加 `/healthz` `HEALTHCHECK` 与 `chown -Rh`；`docker-entrypoint.sh` 改用 `chown -Rh`；`ci.yml` 补充 `install-master.sh` 与 `docker-entrypoint.sh` 的 `shellcheck`；`publish-ghcr.yml` 从 `go.mod` 提取 `GO_VERSION` 并启用 `sbom` 与 `provenance` | `Dockerfile`, `docker-entrypoint.sh`, `.github/workflows/ci.yml`, `.github/workflows/publish-ghcr.yml` |
| **Low 5** | 数据库快照恢复增加危险操作二次确认弹窗；`SettingsEcosystemPanels` `fetch` 接入 401 拦截且外链补充 `rel="noopener noreferrer"` | `SettingsOpsPanels.tsx`, `SettingsEcosystemPanels.tsx` |

### 第四阶段验证结果（基线 `0e7a50f`）

- **本地静态检查**：`gofmt`、`git diff --check` 全部通过。
- **远程 `uk:/root/mcui` 回归验证**：
  - `shellcheck scripts/install-master.sh scripts/validate-release-tag.sh docker-entrypoint.sh`：通过（0 警告 / 0 错误）。
  - `go vet -mod=readonly ./...`：通过。
  - `go test -race -mod=readonly -count=1 -timeout 240s ./...`：全部 14 个有测试代码的包（含新增 `pkg/crypto/keys_test.go` 及各模块 `audit_phase4_test.go`）全部 **PASS**。
  - `cd frontend && pnpm exec tsc --noEmit`：通过（0 类型错误）。
  - `cd frontend && pnpm run build`：通过（主入口 JS 产物由 `1,899.21 kB` / gzip `590.02 kB` 降至 `915.50 kB` / gzip `298.59 kB`，各页面按路由懒加载拆分为独立 chunk）。
