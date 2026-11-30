# MCUI v1.0.0 发布验收记录（2026-11-29）

> 历史验收记录：本文及证据目录保留原始基线结果，后续修复状态与本轮验证见 [v1.0.0 审查报告](v1.0.0-audit-report-2026-11-29.md)。

## 结论

**当前提交暂未达到 v1.0.0 正式发布标准。** 原安全审查五项问题的主要修复路径已得到静态复核和针对性验证，但本轮额外复现了客户启用状态、并发流量覆盖、待注册节点创建和 TLS 配置问题；Go 已知漏洞检查未通过，双架构镜像也尚未完成成功验收。

本结论针对 `102635147be1bc5889b4434c52d4110df78850f7`，不是对后续修复提交的结论。审查开始时工作区干净，未修改业务代码、提交、打标签或发布产物。

## 2026-11-30 追修记录

本节记录后续代码变更，不改写上方针对原提交的历史结论。修复内容包括：Xray 配置渲染或其他应用阶段失败时按期望入站统一核对凭据撤回，并阻止不安全 LKG 恢复；入站 API 拒绝非对象的 Xray `settings`；Mita 清空配置先持久化撤回标记、检查文件删除结果，并在启动恢复时跳过被标记的 LKG；Mita 安全回滚同时检查监听端口绑定；Master 仅在 Agent 明确返回 `applied: true` 时报告节点已同步；旧版 Agent 的非默认 Xray 路由、出站及高级配置会保持待同步，直到升级到 `v1.1.0-alpha` 或更新版本。

旧 Agent 的“成功信封”但缺少应用结果与 Xray 渲染失败是不同故障：前者现在会标记为待同步，后者由 Agent 返回应用错误并撤回不安全的旧凭据。

验证结果：`uk:/root/mcui` 在 Linux/amd64、Go `1.26.11` 上对 `internal/agent/core/xray`、`internal/agent/core/mita` 和 `internal/master/service` 执行 `go test` 全部通过（代码提交 `d5ecbf4`）；这些测试包同时完成编译，因此未另跑构建。Windows 本地针对新增边界的测试及三包 `go vet` 通过；本地整包测试受沙箱禁止回环监听和 SQLite 临时文件清理限制，远程 Linux 回归已通过。

## 范围与方法

- Windows 本地：Go `1.26.4`、Node.js `24.22.3`、pnpm `11.25.0`；检查格式、静态分析、模块缓存完整性、前端类型与生产构建，并执行本地测试和 TLS 启动探针。
- 用户授权的远程 Linux/amd64 主机：在新建 `/tmp/mcui-release-1026351-*` 临时目录解包当前提交，使用缓存的 Go `1.26.0` 验证竞态测试、四个 Linux 交叉编译产物、临时回归与真实内核；已有远程部署目录及服务不参与修改。
- 原有测试之外，使用 Go `-overlay` 加载临时回归源码，不将失败探针混入常规测试目录。源码及关键日志保存在 [验收证据目录](release-review-evidence-2026-11-29/)。
- 真实内核固定为官方 Xray `v26.10.31`、Mita `v3.39.0`；下载后同时核对官方摘要与固定 SHA-256。Mita 测试使用独立网络、挂载命名空间，系统指标与日志目录映射到临时目录。
- npm 在线审计经用户明确授权；Go 审计下载完整公共数据库后离线进行，没有向漏洞服务提交项目模块清单。

## 检查结果

| 检查 | 结果 | 证据与限制 |
| --- | --- | --- |
| 全项目 `gofmt`、`go vet -mod=readonly ./...` | 通过 | Windows 本地静态检查 |
| `go mod verify`、`git diff --check` | 通过 | 模块缓存校验与差异格式检查；不等于漏洞审计 |
| `pnpm run typecheck`、`pnpm run build` | 通过 | Vite 构建成功；单个 JS 约 1.53 MB，有包体积提示，不作为本次发布阻塞 |
| npm 生产依赖及完整依赖在线审计 | 通过 | 两次均零条报告；[完整依赖结果](release-review-evidence-2026-11-29/npm-audit.json) |
| Linux `go test -race -mod=readonly -timeout 180s ./...` | 通过 | [原有全项目测试日志](release-review-evidence-2026-11-29/linux-race.log.txt)；未设置真实内核环境变量时相应测试会跳过 |
| Windows 原有全项目测试 | 未通过 | Unix shell 假 Xray 安装超时、SQLite 文件清理失败；Linux 对应测试通过，不将这些 Windows 失败单独判为 Linux 产品缺陷 |
| Linux/amd64、Linux/arm64 的 Master 与 Agent 构建 | 通过 | `CGO_ENABLED=0`，四个产物均构建成功；ARM64 是交叉编译，未在 ARM64 CPU 上运行 |
| 原 SEC-002 绑定范围、负数、溢出、事务回滚 | 通过 | [临时回归日志](release-review-evidence-2026-11-29/linux-security-regressions.log.txt) |
| 原 SEC-001 空配置、阻止标记、匹配 LKG 恢复 | 通过 | 临时子进程回归通过；[真实 Xray 清空后恢复检查](release-review-evidence-2026-11-29/real-xray-empty-restart.log.txt)也通过；后者模拟重建 Driver，未重启操作系统或 systemd |
| 原 SEC-003 默认部署调整 | 静态通过 | 默认回环监听、Compose 回环绑定、HTTPS 文档已调整；实际域名/证书/反向代理未验收，另见 REL-004 |
| 原 SEC-004 默认凭据生成 | 静态及构建通过 | 前端默认留空，服务端安全随机生成 128-bit 订阅 ID、256-bit 密码；未把类型检查当作随机性证明 |
| 原 SEC-005 Xray 摘要失败处理 | 通过 | Master 摘要 404/缺项/非法/合法，以及 Agent 缺失/非法/不匹配/合法摘要回归通过 |
| 真实 Xray 配置与运行 | 通过 | [Xray 日志](release-review-evidence-2026-11-29/real-xray.log.txt)，含 VLESS、SS 2022 参数及实际启动 |
| 真实 Mita 驱动与用户撤回 | 通过 | [Mita 日志](release-review-evidence-2026-11-29/real-mita.log.txt)；未提供可选 mieru 客户端，未执行外网代理流量分支 |
| Xray 域名访问回环地址线索 | 本次未复现 | [受控路由日志](release-review-evidence-2026-11-29/real-xray-private-routing.log.txt)；Xray v26.10.31 的项目默认配置阻止了临时回环 HTTP 服务，不能据 `AsIs` 静态配置断言存在普遍绕过 |
| Go 官方已知漏洞检查 | 未通过 | govulncheck `v1.10.0` 离线源码与二进制扫描均非零退出，源码提供 HTTP/TLS 与 WebSocket 调用链；见 REL-007 |
| Linux/amd64 Docker 镜像构建 | 通过 | [干净源码、Node 22 / pnpm 10 的完整构建日志](release-review-evidence-2026-11-29/docker-amd64-build.log.txt)；仅导出临时 OCI 文件，未加载、运行或推送镜像 |
| 双架构 Docker 构建 | 未通过 | 初次因构建容器 DNS/网络失败；仅构建使用 host 网络重试后，在 ARM64 runtime 的 `RUN apk` 复现 `exec format error`，见 REL-008 |
| 选定私钥、访问令牌格式扫描 | 无匹配 | 仅扫描已跟踪文件中的若干已知格式；未覆盖 Git 历史或所有秘密类型 |
| 实际公网部署、备份恢复与升级演练 | 未验收 | 没有对生产环境操作；现有测试通过不代表这些操作已经执行 |

## 发布前需要处理的问题

### REL-001 / P2：显式创建为禁用的客户和入站仍会启用

- 位置：[客户创建](../internal/master/service/client_service.go#L143)、[入站创建](../internal/master/service/inbound_service.go#L200)、[模型默认值](../internal/master/model/models.go#L70)。
- 原因：`Enable` 是带 `gorm:"default:true"` 的 `bool` 字段，struct `Create` 将显式 `false` 的零值替换为默认 `true`。
- Linux 和 Windows 均复现：`TestReleaseCheckCreateDisabledClientStaysDisabled`、`TestReleaseCheckCreateDisabledInboundStaysDisabled` 失败。
- 影响：管理员以为新对象尚未开放，数据库及配置编排却将其视为启用。实际连接仍取决于绑定、凭据和内核运行条件。
- 建议：创建时显式写入启用字段，或调整模型以区分“未提供”和 `false`；保留省略字段时默认启用的行为。补充 API 与数据库双层断言。

### REL-002 / P2：编辑客户资料可能覆盖刚上报的流量并恢复停用状态

- 位置：[事务外读取客户](../internal/master/service/client_service.go#L166)、[事务内整行 Save](../internal/master/service/client_service.go#L209)。
- 复现：在读取客户后、SQL 更新前插入一次正常 `HandleAgentReport`。报告应把 `up` 从 1 增至 1001 并因超额停用，随后普通备注编辑却使结果回到 `up=1, down=2, enable=true`。
- `TestReleaseCheckAdminEditPreservesReportedTraffic` 在 Linux 和 Windows 均失败。探针固定了交错顺序，不是概率压力测试。
- 影响：客户资料编辑覆盖遥测与配额停用结果，造成计费数据丢失和错误授权状态。
- 建议：资料编辑仅更新允许修改的字段，避免写回旧 `Up/Down`；启用状态变更与配额判断应处理并发。必要时使用版本检查，并验证报告和编辑两种顺序。

### REL-003 / P2：无法同时创建两个未注册的节点

- 位置：[NodeTokenHash 唯一索引](../internal/master/model/models.go#L22)、[CreateNode](../internal/master/service/node_service.go#L50)。
- 原因：注册前多个节点的 `NodeTokenHash` 都是空字符串，与唯一索引冲突。
- `TestReleaseCheckMultiplePendingNodesCanBeCreated` 在 Linux 和 Windows 均复现第二个待注册节点创建失败：`UNIQUE constraint failed: nodes.node_token_hash`。
- 建议：未签发令牌时使用可空值及相应迁移，或采用仅约束已签发令牌的唯一索引；同时保证有效令牌仍唯一。验收批量创建、逐个注册、删除后重新创建。

### REL-004 / P2：只提供一个 TLS 参数时静默退回 HTTP

- 位置：[Master TLS 分支及日志](../cmd/master/main.go#L60)。
- [本机运行探针](release-review-evidence-2026-11-29/tls-probe-result.txt)已复现：提供 `-tls-cert`、省略 `-tls-key`，服务仍通过明文 HTTP 返回 200；证书参数甚至可指向不存在的文件，因为 TLS 分支未执行。
- 影响：若管理员另行指定公网 `-addr :2053` 并漏配一个参数，会意外得到明文服务。默认回环部署本身没有因此自动公开暴露。
- 建议：证书与私钥必须同时提供或同时省略；缺一时在初始化、监听前退出，TLS 日志反映实际启用状态。

### REL-005 / P2：节点未完成配置变更，客户端界面仍提示“已同步”

- 位置：[客户更新忽略同步错误](../internal/master/service/client_service.go#L237)、[删除忽略同步错误](../internal/master/service/client_service.go#L290)、[前端成功提示](../frontend/src/ClientsPage.tsx#L158)。
- 证据：临时子进程探针复现候选配置预检失败后旧进程继续接受旧凭据；业务层静态路径确认同步错误被忽略，客户编辑仍返回成功，界面明确提示配置及绑定已同步。
- 边界：变更失败时保留旧服务可以是可用性设计；这里的问题是把数据库保存成功表述为节点已完成撤销。它与原 SEC-001“清空成功后重启恢复旧配置”不同，后者本轮已通过验证。
- 建议：响应与界面区分“已保存、待同步、同步失败、已生效”，给出节点及错误详情；对改密、禁用和删除明确访问撤销策略，并验证离线、预检失败与启动失败场景。

### REL-006 / P2：自定义订阅 ID 包含 ? 或 # 时生成无效链接

- 位置：[标识验证](../internal/master/service/client_service.go#L37)、[订阅链接拼接](../frontend/src/ClientsPage.tsx#L393)，二维码、展示及复制出口在同文件第 535、540、548 行。
- 本地 URL 解析确认：`foo#bar`、`foo?bar` 均产生 `/sub/foo` 的请求路径，分别把剩余内容当成 fragment 或 query；服务端却允许保存这些标识。
- 默认随机 ID 不受此问题影响。
- 建议：各出口统一进行路径段编码，并验证服务端解码匹配；或明确限制允许的标识字符集，兼顾已有自定义值的兼容性。

### REL-007 / 发布阻塞：Go 工具链与 WebSocket 依赖的已知漏洞尚未清理

- 当前 Linux 验收产物使用 Go `1.26.0`，实际链接 `github.com/gorilla/websocket v1.5.3`；[Release 工作流](../.github/workflows/release.yml#L53)从 `go.mod` 获取构建版本，需要明确采用已修复的 Go 补丁版本。
- 使用 Go 官方完整数据库，快照 `2026-11-24T15:56:00Z`；ZIP SHA-256 为 `217647abd48cf32d8df308fe5fa58cfac42aad05190c0dc36ee3f7639ba0e4df`。
- govulncheck `v1.10.0` 的离线二进制扫描在 Master、Agent 上均返回 3。证据：[Master](release-review-evidence-2026-11-29/go-vuln-master.log.txt)、[Agent](release-review-evidence-2026-11-29/go-vuln-agent.log.txt)。
- 随后的[离线源码扫描](release-review-evidence-2026-11-29/go-vuln-source.log.txt)也未通过，并给出项目到受影响 HTTP/TLS、WebSocket 符号的调用链。该分析进一步确认应处理这些依赖；平台条件和攻击可利用性仍需逐项评估，不将告警数量视作已复现攻击数量。
- 其中包含 [GO-2026-6278](https://pkg.go.dev/vuln/GO-2026-6278)，数据库将当前 WebSocket 版本列为受影响；还包含 Go 标准库记录，例如 [GO-2026-6859](https://pkg.go.dev/vuln/GO-2026-6859)，其 1.26 分支修复版本为 `1.26.11`。
- 二进制扫描是保守的符号匹配，不应将输出条数当作已经复现的 MCUI 可利用漏洞数量。WebSocket mask 问题也不意味着可直接绕过 WSS 的 TLS 加密。
- 建议：采用修复后的受支持 Go 补丁版本重编译，并升级 WebSocket 至数据库认可的修复版本；对版本、来源和兼容性做验证后，再对源码及最终产物复扫。不能用 npm 零告警代替 Go 依赖审计。
- 官方方法：[Go 漏洞数据库与离线使用](https://go.dev/doc/security/vuln/database)。`go.mod` 的语言最低版本不等于所有产物实际使用的编译器版本；Docker 的浮动 Go 基础镜像还需单独核对。

### REL-008 / 发布阻塞：声明支持的双架构镜像没有成功构建证据

- [镜像工作流](../.github/workflows/publish-ghcr.yml#L55)要求同时发布 `linux/amd64,linux/arm64`，但没有显式初始化 QEMU 或指定对应原生构建节点。
- [Dockerfile runtime 阶段](../Dockerfile#L32)对目标架构执行 `RUN apk`，因此仅使用 Go 交叉编译不足以完成镜像构建。
- 本轮在 amd64 测试主机（ARM64 binfmt 未注册）重试双架构构建，在 ARM64 runtime 复现 `exec /bin/sh: exec format error`。这是该构建环境缺少目标架构执行能力的直接证据，不是断言所有 CI 主机必然失败。
- [host 网络重试日志](release-review-evidence-2026-11-29/docker-multiarch-build-hostnet.log.txt)记录了该错误；随后单独进行的 amd64 镜像完整构建通过。首次构建的 DNS 问题与此次 ARM64 执行格式错误分开记录。
- 建议：工作流显式配置并验证模拟器，或使用原生 ARM64 构建节点，再完成双架构构建和运行冒烟。此次没有为测试主机注册全局模拟器，也没有推送任何镜像。

## 其他发布准备缺口

- **CI 门禁**：[Release](../.github/workflows/release.yml#L64)仅执行版本注入测试，镜像流水线独立构建推送；将本次回归纳入常规测试，并让测试、依赖审计成为正式发布前置条件。
- **预发布标签**：两个工作流当前接受 `vX.Y.Z` 与 `vX.Y.Z-alpha`，拒绝 `v1.0.0-rc.1`；如采用 RC，需要同时调整标签校验与 prerelease/latest 判定。
- **文档行为不一致**：[技术参考](technical-reference.md#L185)仍描述 Xray 启动失败会自动回滚旧 LKG，与修复后的阻止标记策略不一致；应说明安全撤销优先级及恢复限制。
- **UUID 后备生成**：`frontend/src/api.ts` 在没有 Web Crypto 时仍退回 `Math.random()`；默认受信现代浏览器通常不走该分支，建议对认证凭据生成采用失败退出或服务端生成策略。
- **部署与运维**：还需在目标域名完成 HTTPS/WSS、Agent 接入、备份恢复与旧版本升级演练；本轮临时测试不替代这些验收。
- **测试资源清理**：原有完整工作流测试缺少内核进程清理，本轮遗留的单个假 Xray 进程已按 PID 和完整命令核对后停止；建议测试增加 `cores.StopAll` 清理，避免反复运行时积累子进程。本轮没有清理其他历史测试进程。

## 临时回归的复核方法

原有测试与新增探针必须分开看：前者在 Linux 上通过，后者发现了旧测试没有覆盖的问题。探针源码以 `.go.txt` 保存，不参与普通 `go test ./...`，也没有通过修改预期值掩盖失败。

在仓库根目录准备 overlay（Python 3）：

```python
import json
from pathlib import Path
root = Path.cwd().resolve()
evidence = root / "docs/release-review-evidence-2026-11-29"
mapping = {
    str(root / "internal/master/service/releasecheck_security_test.go"):
        str(evidence / "master_security_test.go.txt"),
    str(root / "internal/agent/core/xray/releasecheck_security_test.go"):
        str(evidence / "xray_security_test.go.txt"),
}
Path("/tmp/mcui-release-overlay.json").write_text(
    json.dumps({"Replace": mapping}), encoding="utf-8")
```

在 Linux 执行：

```bash
go test -race -mod=readonly -timeout 180s ./...
go test -race -mod=readonly -overlay /tmp/mcui-release-overlay.json \
  -timeout 180s ./internal/master/service ./internal/agent/core/xray \
  -run '^TestRelease(Check|Security)' -count=1 -v
```

真实 Xray 的两个临时用例需设置 `MCUI_TEST_XRAY_BINARY`，否则跳过。Mita 真核测试还需隔离其系统级指标文件写入；本轮没有在宿主机生产目录运行该测试。

## 再次验收条件

1. 修复 REL-001 至 REL-006，新增并提交对应的稳定回归测试；尤其确认客户编辑不会改变并发上报的流量与配额停用状态。
2. 清理或明确评估 Go 扫描命中，使用修复工具链和依赖构建最终产物，再次通过源码与产物审计。
3. 完成双架构镜像构建及运行验收，补足正式发布 CI 门禁。
4. 更新运维文档，并完成目标 HTTPS 部署、升级、备份恢复和兼容性验证。
5. 在上述证据齐全后重新判断 v1.0.0；本次不执行发布。
