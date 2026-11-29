package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"unicode"

	"github.com/google/uuid"
	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/crypto"
	"gorm.io/gorm"
)

type ClientService struct {
	db        *gorm.DB
	reconcile *ReconcileService
}

func NewClientService(gdb *gorm.DB, reconcile *ReconcileService) *ClientService {
	return &ClientService{db: gdb, reconcile: reconcile}
}

type ClientInput struct {
	Email      string `json:"email"`
	SubID      string `json:"subId"`
	UUID       string `json:"uuid"`
	Password   string `json:"password"`
	Flow       string `json:"flow"`
	TotalBytes int64  `json:"totalBytes"`
	ExpiryTime int64  `json:"expiryTime"`
	Enable     *bool  `json:"enable,omitempty"`
	Comment    string `json:"comment"`
	InboundIDs []uint `json:"inboundIds"`
}

func validateIdentifier(label, val string) error {
	if val == "" || val == "." || val == ".." {
		return fmt.Errorf("%s is required", label)
	}
	for _, r := range val {
		if r == '/' || r == '\\' || r < 0x20 || unicode.IsSpace(r) {
			return fmt.Errorf("%s contains invalid characters", label)
		}
	}
	return nil
}

func (s *ClientService) ListClients() ([]model.Client, error) {
	var clients []model.Client
	if err := s.db.Order("id ASC").Find(&clients).Error; err != nil {
		return nil, err
	}
	if len(clients) == 0 {
		return clients, nil
	}

	var links []model.ClientInbound
	if err := s.db.Order("inbound_id ASC").Find(&links).Error; err != nil {
		return nil, err
	}
	byClient := make(map[uint][]uint, len(clients))
	for _, lk := range links {
		byClient[lk.ClientID] = append(byClient[lk.ClientID], lk.InboundID)
	}
	for i := range clients {
		clients[i].InboundIDs = byClient[clients[i].ID]
		if clients[i].InboundIDs == nil {
			clients[i].InboundIDs = []uint{}
		}
	}
	return clients, nil
}

func (s *ClientService) GetClient(id uint) (*model.Client, error) {
	var cl model.Client
	if err := s.db.First(&cl, id).Error; err != nil {
		return nil, err
	}
	var ids []uint
	_ = s.db.Model(&model.ClientInbound{}).Where("client_id = ?", cl.ID).Order("inbound_id ASC").Pluck("inbound_id", &ids).Error
	if ids == nil {
		ids = []uint{}
	}
	cl.InboundIDs = ids
	return &cl, nil
}

func (s *ClientService) CreateClient(ctx context.Context, in ClientInput) (*model.Client, error) {
	if err := validateClientInput(in); err != nil {
		return nil, err
	}
	email := strings.TrimSpace(in.Email)
	if err := validateIdentifier("email", email); err != nil {
		return nil, err
	}
	subID := strings.TrimSpace(in.SubID)
	if subID == "" {
		var err error
		subID, err = crypto.RandomHex(16)
		if err != nil {
			return nil, fmt.Errorf("generate subscription ID: %w", err)
		}
	}
	if err := validateIdentifier("subId", subID); err != nil {
		return nil, err
	}

	uid := strings.TrimSpace(in.UUID)
	if uid == "" {
		uid = uuid.NewString()
	}
	pwd := strings.TrimSpace(in.Password)
	if pwd == "" {
		var err error
		pwd, err = crypto.RandomHex(32)
		if err != nil {
			return nil, fmt.Errorf("generate client password: %w", err)
		}
	}
	enable := true
	if in.Enable != nil {
		enable = *in.Enable
	}

	inboundIDs := dedupeUints(in.InboundIDs)
	affectedNodes, err := s.resolveNodesForInbounds(inboundIDs)
	if err != nil {
		return nil, err
	}

	cl := model.Client{
		Email:      email,
		SubID:      subID,
		UUID:       uid,
		Password:   pwd,
		Flow:       strings.TrimSpace(in.Flow),
		TotalBytes: in.TotalBytes,
		ExpiryTime: in.ExpiryTime,
		Enable:     enable,
		Comment:    strings.TrimSpace(in.Comment),
	}

	err = s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Create(&cl).Error; err != nil {
			return err
		}
		for _, ibID := range inboundIDs {
			if err := tx.Create(&model.ClientInbound{ClientID: cl.ID, InboundID: ibID}).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	cl.InboundIDs = inboundIDs

	syncResult := reconcileNodes(ctx, s.db, s.reconcile, affectedNodes)
	cl.SyncStatus = syncResult.SyncStatus
	cl.SyncErrors = syncResult.SyncErrors
	return &cl, nil
}

func (s *ClientService) UpdateClient(ctx context.Context, id uint, in ClientInput) (*model.Client, error) {
	if err := validateClientInput(in); err != nil {
		return nil, err
	}
	var existing model.Client
	if err := s.db.WithContext(ctx).First(&existing, id).Error; err != nil {
		return nil, err
	}

	var prevInboundIDs []uint
	if err := s.db.Model(&model.ClientInbound{}).Where("client_id = ?", id).Pluck("inbound_id", &prevInboundIDs).Error; err != nil {
		return nil, err
	}
	prevNodes, err := s.resolveNodesForInbounds(prevInboundIDs)
	if err != nil {
		return nil, err
	}
	updates := map[string]any{
		"flow":        strings.TrimSpace(in.Flow),
		"total_bytes": in.TotalBytes,
		"expiry_time": in.ExpiryTime,
		"comment":     strings.TrimSpace(in.Comment),
	}

	if email := strings.TrimSpace(in.Email); email != "" {
		if err := validateIdentifier("email", email); err != nil {
			return nil, err
		}
		updates["email"] = email
	}
	if subID := strings.TrimSpace(in.SubID); subID != "" {
		if err := validateIdentifier("subId", subID); err != nil {
			return nil, err
		}
		updates["sub_id"] = subID
	}
	if uid := strings.TrimSpace(in.UUID); uid != "" {
		updates["uuid"] = uid
	}
	if pwd := strings.TrimSpace(in.Password); pwd != "" {
		updates["password"] = pwd
	}
	if in.Enable != nil {
		updates["enable"] = *in.Enable
	}

	nextInboundIDs := dedupeUints(in.InboundIDs)
	nextNodes, err := s.resolveNodesForInbounds(nextInboundIDs)
	if err != nil {
		return nil, err
	}

	err = s.db.Transaction(func(tx *gorm.DB) error {
		updated := tx.Model(&model.Client{}).Where("id = ?", id).Updates(updates)
		if updated.Error != nil {
			return updated.Error
		}
		if updated.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		if in.InboundIDs != nil {
			if err := tx.Where("client_id = ?", id).Delete(&model.ClientInbound{}).Error; err != nil {
				return err
			}
			for _, ibID := range nextInboundIDs {
				if err := tx.Create(&model.ClientInbound{ClientID: id, InboundID: ibID}).Error; err != nil {
					return err
				}
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	allNodes := dedupeUints(append(prevNodes, nextNodes...))
	syncResult := reconcileNodes(ctx, s.db, s.reconcile, allNodes)
	cl, err := s.GetClient(id)
	if err != nil {
		return nil, err
	}
	cl.SyncStatus = syncResult.SyncStatus
	cl.SyncErrors = syncResult.SyncErrors
	return cl, nil
}

func validateClientInput(in ClientInput) error {
	if in.TotalBytes < 0 || in.ExpiryTime < 0 {
		return errors.New("totalBytes and expiryTime must not be negative")
	}
	if value := strings.TrimSpace(in.UUID); value != "" {
		if _, err := uuid.Parse(value); err != nil || len(value) != 36 {
			return errors.New("uuid must be a valid UUID in canonical format")
		}
	}
	return nil
}

// DisableExpired runs independently of traffic reports, including SS2022 single-user mode.
func (s *ClientService) DisableExpired(now int64) error {
	return s.db.Transaction(func(tx *gorm.DB) error {
		var ids []uint
		if err := tx.Model(&model.Client{}).Where("enable = ? AND expiry_time > 0 AND expiry_time <= ?", true, now).Pluck("id", &ids).Error; err != nil {
			return err
		}
		if len(ids) == 0 {
			return nil
		}
		if err := tx.Model(&model.Client{}).Where("id IN ?", ids).Update("enable", false).Error; err != nil {
			return err
		}
		nodes := tx.Model(&model.Inbound{}).Select("inbounds.node_id").
			Joins("JOIN client_inbounds ON client_inbounds.inbound_id = inbounds.id").
			Where("client_inbounds.client_id IN ?", ids)
		return tx.Model(&model.Node{}).Where("id IN (?)", nodes).Update("config_dirty", true).Error
	})
}

func (s *ClientService) ResetClientTraffic(ctx context.Context, id uint) (*model.Client, error) {
	var existing model.Client
	if err := s.db.First(&existing, id).Error; err != nil {
		return nil, err
	}
	if err := s.db.Model(&model.Client{}).Where("id = ?", id).Updates(map[string]any{
		"up":     0,
		"down":   0,
		"enable": true,
	}).Error; err != nil {
		return nil, err
	}

	var inboundIDs []uint
	if err := s.db.Model(&model.ClientInbound{}).Where("client_id = ?", id).Pluck("inbound_id", &inboundIDs).Error; err != nil {
		return nil, err
	}
	nodes, err := s.resolveNodesForInbounds(inboundIDs)
	if err != nil {
		return nil, err
	}
	syncResult := reconcileNodes(ctx, s.db, s.reconcile, nodes)
	cl, err := s.GetClient(id)
	if err != nil {
		return nil, err
	}
	cl.SyncStatus = syncResult.SyncStatus
	cl.SyncErrors = syncResult.SyncErrors
	return cl, nil
}

func (s *ClientService) DeleteClient(ctx context.Context, id uint) (ConfigSyncResult, error) {
	var inboundIDs []uint
	if err := s.db.Model(&model.ClientInbound{}).Where("client_id = ?", id).Pluck("inbound_id", &inboundIDs).Error; err != nil {
		return ConfigSyncResult{}, err
	}
	nodes, err := s.resolveNodesForInbounds(inboundIDs)
	if err != nil {
		return ConfigSyncResult{}, err
	}

	err = s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("client_id = ?", id).Delete(&model.ClientInbound{}).Error; err != nil {
			return err
		}
		res := tx.Delete(&model.Client{}, id)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return nil
	})
	if err != nil {
		return ConfigSyncResult{}, err
	}
	return reconcileNodes(ctx, s.db, s.reconcile, nodes), nil
}

func (s *ClientService) resolveNodesForInbounds(inboundIDs []uint) ([]uint, error) {
	if len(inboundIDs) == 0 {
		return nil, nil
	}
	var inbounds []model.Inbound
	if err := s.db.Select("id, node_id").Where("id IN ?", inboundIDs).Find(&inbounds).Error; err != nil {
		return nil, err
	}
	if len(inbounds) != len(inboundIDs) {
		return nil, errors.New("one or more selected inbounds do not exist")
	}
	nodes := make([]uint, 0, len(inbounds))
	for _, ib := range inbounds {
		nodes = append(nodes, ib.NodeID)
	}
	return dedupeUints(nodes), nil
}

func dedupeUints(in []uint) []uint {
	seen := make(map[uint]struct{}, len(in))
	out := make([]uint, 0, len(in))
	for _, v := range in {
		if v == 0 {
			continue
		}
		if _, ok := seen[v]; ok {
			continue
		}
		seen[v] = struct{}{}
		out = append(out, v)
	}
	return out
}
