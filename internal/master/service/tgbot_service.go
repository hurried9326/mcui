package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/hurried9326/mcui/pkg/netutil"
	"github.com/hurried9326/mcui/pkg/proto"
)

type TelegramBotService struct {
	notifySvc   *NotifyService
	nodeSvc     *NodeService
	coreSvc     *CoreService
	clientSvc   *ClientService
	subBaseFunc func() string
	subPathFunc func() string
	httpClient  *http.Client
	offset      int64
}

func NewTelegramBotService(
	notifySvc *NotifyService,
	nodeSvc *NodeService,
	coreSvc *CoreService,
	clientSvc *ClientService,
	subBaseFunc func() string,
	subPathFunc func() string,
) *TelegramBotService {
	return &TelegramBotService{
		notifySvc:   notifySvc,
		nodeSvc:     nodeSvc,
		coreSvc:     coreSvc,
		clientSvc:   clientSvc,
		subBaseFunc: subBaseFunc,
		subPathFunc: subPathFunc,
		httpClient:  netutil.NewDynamicSafeHTTPClient(35*time.Second, netutil.IntegrationPolicy, false),
	}
}

func (b *TelegramBotService) Run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}

		enabled, token, allowed := b.notifySvc.GetTelegramBotConfig()
		if !enabled {
			select {
			case <-ctx.Done():
				return
			case <-time.After(5 * time.Second):
			}
			continue
		}

		updates, err := b.getUpdates(ctx, token)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			slog.Warn("telegram bot poll failed", "err", sanitizeTelegramError(err))
			select {
			case <-ctx.Done():
				return
			case <-time.After(5 * time.Second):
			}
			continue
		}

		for _, upd := range updates {
			if upd.UpdateID >= b.offset {
				b.offset = upd.UpdateID + 1
			}
			if upd.Message == nil || strings.TrimSpace(upd.Message.Text) == "" {
				continue
			}
			chatID := upd.Message.Chat.ID
			if !allowed[chatID] {
				continue
			}
			reply := b.handleCommand(ctx, strings.TrimSpace(upd.Message.Text))
			if reply != "" {
				_ = b.replyText(ctx, token, chatID, reply)
			}
		}
	}
}

type tgUpdateResponse struct {
	OK     bool       `json:"ok"`
	Result []tgUpdate `json:"result"`
}

type tgUpdate struct {
	UpdateID int64      `json:"update_id"`
	Message  *tgMessage `json:"message"`
}

type tgMessage struct {
	Chat struct {
		ID int64 `json:"id"`
	} `json:"chat"`
	Text string `json:"text"`
}

func (b *TelegramBotService) getUpdates(ctx context.Context, token string) ([]tgUpdate, error) {
	trimmedToken := strings.TrimSpace(token)
	if err := validateTelegramBotToken(trimmedToken); err != nil {
		return nil, err
	}
	endpoint := fmt.Sprintf("https://api.telegram.org/bot%s/getUpdates?timeout=25&offset=%d", trimmedToken, b.offset)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, sanitizeTelegramError(err)
	}
	resp, err := b.httpClient.Do(req)
	if err != nil {
		return nil, sanitizeTelegramError(err)
	}
	defer resp.Body.Close()
	var out tgUpdateResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, sanitizeTelegramError(err)
	}
	if !out.OK {
		return nil, fmt.Errorf("telegram getUpdates returned ok=false (status %d)", resp.StatusCode)
	}
	return out.Result, nil
}

func (b *TelegramBotService) replyText(ctx context.Context, token string, chatID int64, text string) error {
	trimmedToken := strings.TrimSpace(token)
	if err := validateTelegramBotToken(trimmedToken); err != nil {
		return err
	}
	endpoint := fmt.Sprintf("https://api.telegram.org/bot%s/sendMessage", trimmedToken)
	payload, _ := json.Marshal(map[string]any{
		"chat_id": chatID,
		"text":    text,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return sanitizeTelegramError(err)
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := b.httpClient.Do(req)
	if err != nil {
		return sanitizeTelegramError(err)
	}
	defer resp.Body.Close()
	return nil
}

func (b *TelegramBotService) handleCommand(ctx context.Context, text string) string {
	fields := strings.Fields(text)
	if len(fields) == 0 {
		return ""
	}
	cmd := strings.ToLower(fields[0])
	if idx := strings.Index(cmd, "@"); idx > 0 {
		cmd = cmd[:idx]
	}

	switch cmd {
	case "/start", "/help":
		return strings.Join([]string{
			"MCUI 运维机器人命令：",
			"/status - 查看所有节点在线状态与负载",
			"/traffic [email] - 查看全网流量或指定客户端流量",
			"/restart <节点ID或名称> <xray|sing-box|mita> - 重启指定节点内核",
			"/renew <email> <天数> - 为客户端续期并自动启用",
			"/sub <email> - 获取客户端订阅链接",
		}, "\n")

	case "/status", "/nodes":
		nodes, err := b.nodeSvc.ListNodes()
		if err != nil {
			return "获取节点列表失败: " + err.Error()
		}
		if len(nodes) == 0 {
			return "当前暂无已注册节点。"
		}
		var sb strings.Builder
		onlineCount := 0
		for _, n := range nodes {
			if n.Online {
				onlineCount++
			}
		}
		sb.WriteString(fmt.Sprintf("节点状态 (%d/%d 在线):\n", onlineCount, len(nodes)))
		for _, n := range nodes {
			status := "🔴 离线"
			if n.Online {
				status = "🟢 在线"
			}
			var coreParts []string
			for _, c := range n.Cores {
				if c.Installed {
					coreParts = append(coreParts, fmt.Sprintf("%s:%s", c.CoreType, c.State))
				}
			}
			coreStr := "无内核"
			if len(coreParts) > 0 {
				coreStr = strings.Join(coreParts, ", ")
			}
			sb.WriteString(fmt.Sprintf("#%d %s [%s] CPU %.0f%% | %s\n", n.ID, n.Name, status, n.CPUPercent, coreStr))
		}
		return strings.TrimSpace(sb.String())

	case "/traffic":
		clients, err := b.clientSvc.ListClients()
		if err != nil {
			return "获取客户端失败: " + err.Error()
		}
		if len(fields) >= 2 {
			target := strings.TrimSpace(fields[1])
			for _, cl := range clients {
				if strings.EqualFold(cl.Email, target) {
					quota := "无限制"
					if cl.TotalBytes > 0 {
						quota = formatHumanBytes(cl.TotalBytes)
					}
					expiry := "永不过期"
					if cl.ExpiryTime > 0 {
						expiry = time.UnixMilli(cl.ExpiryTime).UTC().Format("2006-01-02 15:04 UTC")
					}
					return fmt.Sprintf("客户端: %s\n状态: %v\n已用: ↑%s / ↓%s (总 %s)\n配额: %s\n到期: %s",
						cl.Email, cl.Enable, formatHumanBytes(cl.Up), formatHumanBytes(cl.Down),
						formatHumanBytes(cl.Up+cl.Down), quota, expiry)
				}
			}
			return "未找到客户端: " + target
		}
		var up, down int64
		active := 0
		for _, cl := range clients {
			up += cl.Up
			down += cl.Down
			if cl.Enable {
				active++
			}
		}
		return fmt.Sprintf("全网客户端汇总:\n活跃/总数: %d / %d\n累计上行: %s\n累计下行: %s\n累计总流量: %s",
			active, len(clients), formatHumanBytes(up), formatHumanBytes(down), formatHumanBytes(up+down))

	case "/restart":
		if len(fields) < 3 {
			return "用法: /restart <节点ID或名称> <xray|sing-box|mita>"
		}
		nodes, err := b.nodeSvc.ListNodes()
		if err != nil {
			return "查询节点失败: " + err.Error()
		}
		nodeArg := fields[1]
		var targetNodeID uint
		var targetNodeName string
		if id, err := strconv.ParseUint(nodeArg, 10, 32); err == nil {
			for _, n := range nodes {
				if n.ID == uint(id) {
					targetNodeID = n.ID
					targetNodeName = n.Name
					break
				}
			}
		} else {
			for _, n := range nodes {
				if strings.EqualFold(n.Name, nodeArg) {
					targetNodeID = n.ID
					targetNodeName = n.Name
					break
				}
			}
		}
		if targetNodeID == 0 {
			return "未找到节点: " + nodeArg
		}
		coreType := proto.CoreType(strings.ToLower(fields[2]))
		if _, err := b.coreSvc.ControlOnNode(ctx, targetNodeID, coreType, "restart"); err != nil {
			return fmt.Sprintf("重启 %s 的 %s 失败: %s", targetNodeName, coreType, err.Error())
		}
		return fmt.Sprintf("已下发重启指令: %s (%s)", targetNodeName, coreType)

	case "/renew":
		if len(fields) < 3 {
			return "用法: /renew <email> <天数>"
		}
		days, err := strconv.Atoi(fields[2])
		if err != nil || days <= 0 {
			return "天数必须是正整数"
		}
		cl, err := b.clientSvc.RenewClientByEmail(ctx, fields[1], days)
		if err != nil {
			return "续期失败: " + err.Error()
		}
		return fmt.Sprintf("客户端 %s 已续期 %d 天，新到期时间: %s",
			cl.Email, days, time.UnixMilli(cl.ExpiryTime).UTC().Format("2006-01-02 15:04 UTC"))

	case "/sub":
		if len(fields) < 2 {
			return "用法: /sub <email>"
		}
		clients, err := b.clientSvc.ListClients()
		if err != nil {
			return "查询客户端失败: " + err.Error()
		}
		for _, cl := range clients {
			if strings.EqualFold(cl.Email, fields[1]) {
				base := ""
				if b.subBaseFunc != nil {
					base = strings.TrimRight(strings.TrimSpace(b.subBaseFunc()), "/")
				}
				subPrefix := DefaultSubPath
				if b.subPathFunc != nil {
					if p := strings.TrimRight(strings.TrimSpace(b.subPathFunc()), "/"); p != "" {
						subPrefix = p
					}
				}
				subPath := subPrefix + "/" + url.PathEscape(cl.SubID)
				if base != "" {
					return fmt.Sprintf("客户端 %s 订阅链接:\n%s%s", cl.Email, base, subPath)
				}
				return fmt.Sprintf("客户端 %s 订阅路径:\n%s\n(在「系统设置 → 安全与订阅」中配置独立订阅域名后将显示完整 URL)", cl.Email, subPath)
			}
		}
		return "未找到客户端: " + fields[1]

	default:
		return "未知命令，发送 /help 查看可用命令。"
	}
}

func formatHumanBytes(b int64) string {
	if b <= 0 {
		return "0 B"
	}
	units := []string{"B", "KB", "MB", "GB", "TB"}
	val := float64(b)
	idx := 0
	for val >= 1024 && idx < len(units)-1 {
		val /= 1024
		idx++
	}
	if idx == 0 {
		return fmt.Sprintf("%d B", b)
	}
	return fmt.Sprintf("%.2f %s", val, units[idx])
}
