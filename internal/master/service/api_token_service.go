package service

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/crypto"
	"gorm.io/gorm"
)

const (
	TokenScopeAdmin    = "admin"
	TokenScopeReadonly = "readonly"
	TokenScopeMonitor  = "monitor"
	apiTokenPrefix     = "mcui_"
)

type APITokenService struct {
	db *gorm.DB
}

func NewAPITokenService(gdb *gorm.DB) *APITokenService {
	return &APITokenService{db: gdb}
}

type CreateAPITokenInput struct {
	Name          string `json:"name"`
	Scope         string `json:"scope"`         // admin | readonly | monitor
	ExpiresInDays int    `json:"expiresInDays"` // 0 = never
}

type CreatedAPIToken struct {
	Token     model.APIToken `json:"token"`
	Plaintext string         `json:"plaintext"`
}

func hashAPIToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func IsAPITokenFormat(raw string) bool {
	return strings.HasPrefix(strings.TrimSpace(raw), apiTokenPrefix)
}

func ScopeSatisfies(tokenScope, requiredScope string) bool {
	switch tokenScope {
	case TokenScopeAdmin:
		return true
	case TokenScopeReadonly:
		return requiredScope == TokenScopeReadonly || requiredScope == TokenScopeMonitor
	case TokenScopeMonitor:
		return requiredScope == TokenScopeMonitor
	default:
		return false
	}
}

func (s *APITokenService) List() ([]model.APIToken, error) {
	var tokens []model.APIToken
	if err := s.db.Order("created_at DESC, id DESC").Find(&tokens).Error; err != nil {
		return nil, err
	}
	return tokens, nil
}

func (s *APITokenService) Create(in CreateAPITokenInput) (*CreatedAPIToken, error) {
	name := strings.TrimSpace(in.Name)
	if name == "" {
		return nil, errors.New("token name is required")
	}
	if len(name) > 128 {
		return nil, errors.New("token name must not exceed 128 characters")
	}
	scope := strings.ToLower(strings.TrimSpace(in.Scope))
	if scope == "" {
		scope = TokenScopeReadonly
	}
	switch scope {
	case TokenScopeAdmin, TokenScopeReadonly, TokenScopeMonitor:
	default:
		return nil, fmt.Errorf("unsupported token scope %q (must be admin, readonly, or monitor)", in.Scope)
	}
	if in.ExpiresInDays < 0 || in.ExpiresInDays > 3650 {
		return nil, errors.New("expiresInDays must be between 0 and 3650")
	}

	randPart, err := crypto.RandomHex(24)
	if err != nil {
		return nil, fmt.Errorf("generate token: %w", err)
	}
	plaintext := apiTokenPrefix + randPart
	var expiresAt int64
	if in.ExpiresInDays > 0 {
		expiresAt = time.Now().Add(time.Duration(in.ExpiresInDays) * 24 * time.Hour).UnixMilli()
	}

	row := model.APIToken{
		Name:      name,
		Prefix:    plaintext[:13],
		TokenHash: hashAPIToken(plaintext),
		Scope:     scope,
		Enabled:   true,
		ExpiresAt: expiresAt,
	}
	if err := s.db.Create(&row).Error; err != nil {
		return nil, err
	}
	return &CreatedAPIToken{Token: row, Plaintext: plaintext}, nil
}

func (s *APITokenService) SetEnabled(id uint, enabled bool) (*model.APIToken, error) {
	res := s.db.Model(&model.APIToken{}).Where("id = ?", id).Update("enabled", enabled)
	if res.Error != nil {
		return nil, res.Error
	}
	if res.RowsAffected == 0 {
		return nil, gorm.ErrRecordNotFound
	}
	var row model.APIToken
	if err := s.db.First(&row, id).Error; err != nil {
		return nil, err
	}
	return &row, nil
}

func (s *APITokenService) Delete(id uint) error {
	res := s.db.Delete(&model.APIToken{}, id)
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return gorm.ErrRecordNotFound
	}
	return nil
}

func (s *APITokenService) Verify(rawToken, clientIP string) (*model.APIToken, error) {
	trimmed := strings.TrimSpace(rawToken)
	if !IsAPITokenFormat(trimmed) {
		return nil, errors.New("not an API token")
	}
	var row model.APIToken
	if err := s.db.Where("token_hash = ?", hashAPIToken(trimmed)).First(&row).Error; err != nil {
		return nil, errors.New("invalid API token")
	}
	if !row.Enabled {
		return nil, errors.New("API token is disabled")
	}
	now := time.Now().UnixMilli()
	if row.ExpiresAt > 0 && now >= row.ExpiresAt {
		return nil, errors.New("API token has expired")
	}
	// Throttle LastUsedAt updates to once per minute to avoid SQLite write contention.
	if now-row.LastUsedAt >= int64(time.Minute/time.Millisecond) || row.LastUsedIP != clientIP {
		go func(id uint, ts int64, ip string) {
			_ = s.db.Model(&model.APIToken{}).Where("id = ?", id).Updates(map[string]any{
				"last_used_at": ts,
				"last_used_ip": ip,
			}).Error
		}(row.ID, now, clientIP)
	}
	return &row, nil
}
