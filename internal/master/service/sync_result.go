package service

import (
	"context"
	"fmt"

	"github.com/hurried9326/mcui/internal/master/model"
	"gorm.io/gorm"
)

type ConfigSyncResult struct {
	SyncStatus string   `json:"syncStatus"`
	SyncErrors []string `json:"syncErrors,omitempty"`
}

func reconcileNodes(ctx context.Context, db *gorm.DB, reconcile *ReconcileService, nodeIDs []uint) ConfigSyncResult {
	result := ConfigSyncResult{SyncStatus: "synced"}
	if len(nodeIDs) == 0 {
		return result
	}
	if reconcile == nil {
		return ConfigSyncResult{SyncStatus: "pending", SyncErrors: []string{"节点同步服务尚未就绪"}}
	}

	for _, nodeID := range dedupeUints(nodeIDs) {
		reconcileErr := reconcile.ReconcileNode(ctx, nodeID)
		var node model.Node
		loadErr := db.Select("id", "name", "enabled", "config_dirty").First(&node, nodeID).Error
		if loadErr != nil {
			result.SyncStatus = "pending"
			result.SyncErrors = append(result.SyncErrors, fmt.Sprintf("节点 #%d 同步状态读取失败：%v", nodeID, loadErr))
			continue
		}
		if reconcileErr != nil {
			result.SyncStatus = "pending"
			result.SyncErrors = append(result.SyncErrors, fmt.Sprintf("节点 %s 同步失败：%v", node.Name, reconcileErr))
			continue
		}
		if node.ConfigDirty {
			result.SyncStatus = "pending"
			switch {
			case !node.Enabled:
				result.SyncErrors = append(result.SyncErrors, fmt.Sprintf("节点 %s 已禁用，启用后需要重新同步", node.Name))
			default:
				result.SyncErrors = append(result.SyncErrors, fmt.Sprintf("节点 %s 当前离线或仍有待同步配置，重新上线后会自动同步", node.Name))
			}
		}
	}
	return result
}
