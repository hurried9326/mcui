package service

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/pkg/crypto"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

const sessionSecretSettingKey = "session_hmac_secret"

var ErrTOTPRequired = errors.New("two-factor authentication code required")

type AuthService struct {
	db        *gorm.DB
	mu        sync.RWMutex
	secret    []byte
	dummyHash []byte
}

func NewAuthService(gdb *gorm.DB) (*AuthService, error) {
	var row model.Setting
	err := gdb.Where("key = ?", sessionSecretSettingKey).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		sec, gerr := crypto.RandomHex(32)
		if gerr != nil {
			return nil, gerr
		}
		row = model.Setting{Key: sessionSecretSettingKey, Value: sec}
		if cerr := gdb.Create(&row).Error; cerr != nil {
			return nil, cerr
		}
	} else if err != nil {
		return nil, err
	}
	dummyHash, err := bcrypt.GenerateFromPassword([]byte("invalid-login-placeholder"), bcrypt.DefaultCost)
	if err != nil {
		return nil, err
	}
	return &AuthService{db: gdb, secret: []byte(row.Value), dummyHash: dummyHash}, nil
}

func (s *AuthService) Login(username, password string) (string, *model.User, error) {
	return s.LoginWithTOTP(username, password, "")
}

func (s *AuthService) LoginWithTOTP(username, password, totpCode string) (string, *model.User, error) {
	var u model.User
	if err := s.db.Where("username = ?", strings.TrimSpace(username)).First(&u).Error; err != nil {
		_ = bcrypt.CompareHashAndPassword(s.dummyHash, []byte(password))
		return "", nil, errors.New("invalid username or password")
	}
	if err := bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(password)); err != nil {
		return "", nil, errors.New("invalid username or password")
	}
	if u.TOTPEnabled {
		if strings.TrimSpace(totpCode) == "" {
			return "", nil, ErrTOTPRequired
		}
		if err := s.verifyAndConsumeSecondFactor(&u, totpCode, time.Now()); err != nil {
			return "", nil, err
		}
	}
	tok := s.issueToken(u.ID, u.SessionEpoch, time.Now().Add(7*24*time.Hour))
	return tok, &u, nil
}

func (s *AuthService) verifyAndConsumeSecondFactor(u *model.User, code string, now time.Time) error {
	if step, ok := VerifyTOTPCodeStep(u.TOTPSecret, code, now); ok {
		res := s.db.Model(&model.User{}).
			Where("id = ? AND totp_last_step < ?", u.ID, step).
			Update("totp_last_step", step)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return errors.New("TOTP code already used; wait for the next 30-second window")
		}
		u.TOTPLastStep = step
		return nil
	}
	if nextHashes, ok := consumeRecoveryCodeHash(u.TOTPRecoveryHashes, code); ok {
		res := s.db.Model(&model.User{}).
			Where("id = ? AND totp_recovery_hashes = ?", u.ID, u.TOTPRecoveryHashes).
			Update("totp_recovery_hashes", nextHashes)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected == 0 {
			return errors.New("recovery code already used")
		}
		u.TOTPRecoveryHashes = nextHashes
		return nil
	}
	return errors.New("invalid two-factor authentication code")
}

func (s *AuthService) BeginTOTPSetup(userID uint) (string, string, error) {
	var u model.User
	if err := s.db.First(&u, userID).Error; err != nil {
		return "", "", err
	}
	secret, err := GenerateTOTPSecret()
	if err != nil {
		return "", "", err
	}
	uri := BuildTOTPURI("MCUI", u.Username, secret)
	return secret, uri, nil
}

func (s *AuthService) EnableTOTP(userID uint, currentPassword, secret, code string) ([]string, error) {
	var u model.User
	if err := s.db.First(&u, userID).Error; err != nil {
		return nil, err
	}
	if err := bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(currentPassword)); err != nil {
		return nil, errors.New("current password is incorrect")
	}
	secret = strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(secret), " ", ""))
	if len(secret) < 16 {
		return nil, errors.New("invalid TOTP secret")
	}
	step, ok := VerifyTOTPCodeStep(secret, code, time.Now())
	if !ok {
		return nil, errors.New("invalid TOTP verification code")
	}
	recoveryCodes, hashesJSON, err := GenerateTOTPRecoveryCodes()
	if err != nil {
		return nil, err
	}
	if err := s.db.Model(&model.User{}).Where("id = ?", userID).Updates(map[string]any{
		"totp_secret":          secret,
		"totp_enabled":         true,
		"totp_last_step":       step,
		"totp_recovery_hashes": hashesJSON,
		"session_epoch":        gorm.Expr("session_epoch + 1"),
	}).Error; err != nil {
		return nil, err
	}
	return recoveryCodes, nil
}

func (s *AuthService) DisableTOTP(userID uint, currentPassword, code string) error {
	var u model.User
	if err := s.db.First(&u, userID).Error; err != nil {
		return err
	}
	if err := bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(currentPassword)); err != nil {
		return errors.New("current password is incorrect")
	}
	if u.TOTPEnabled {
		if err := s.verifyAndConsumeSecondFactor(&u, code, time.Now()); err != nil {
			return err
		}
	}
	return s.db.Model(&model.User{}).Where("id = ?", userID).Updates(map[string]any{
		"totp_secret":          "",
		"totp_enabled":         false,
		"totp_last_step":       0,
		"totp_recovery_hashes": "",
		"session_epoch":        gorm.Expr("session_epoch + 1"),
	}).Error
}

func (s *AuthService) IssueSessionForUser(userID uint) (string, error) {
	var u model.User
	if err := s.db.First(&u, userID).Error; err != nil {
		return "", err
	}
	return s.issueToken(u.ID, u.SessionEpoch, time.Now().Add(7*24*time.Hour)), nil
}

// EmergencyResetTOTP disables 2FA for a user from host CLI recovery and revokes active sessions.
func EmergencyResetTOTP(gdb *gorm.DB, username string) error {
	trimmed := strings.TrimSpace(username)
	if trimmed == "" {
		return errors.New("username is required")
	}
	res := gdb.Model(&model.User{}).Where("username = ?", trimmed).Updates(map[string]any{
		"totp_secret":          "",
		"totp_enabled":         false,
		"totp_last_step":       0,
		"totp_recovery_hashes": "",
		"session_epoch":        gorm.Expr("session_epoch + 1"),
	})
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected == 0 {
		return fmt.Errorf("user %q not found", trimmed)
	}
	return nil
}

func (s *AuthService) VerifySession(token string) (*model.User, error) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return nil, errors.New("malformed session token")
	}
	payloadBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return nil, errors.New("malformed session payload")
	}
	expectedSig := s.sign(payloadBytes)
	if !hmac.Equal([]byte(parts[1]), []byte(expectedSig)) {
		return nil, errors.New("invalid session signature")
	}

	fields := strings.Split(string(payloadBytes), ":")
	if len(fields) != 3 {
		return nil, errors.New("invalid session fields")
	}
	uid, err1 := strconv.ParseUint(fields[0], 10, 32)
	epoch, err2 := strconv.ParseInt(fields[1], 10, 64)
	expUnix, err3 := strconv.ParseInt(fields[2], 10, 64)
	if err1 != nil || err2 != nil || err3 != nil {
		return nil, errors.New("corrupt session claims")
	}
	if time.Now().Unix() > expUnix {
		return nil, errors.New("session expired")
	}

	var u model.User
	if err := s.db.First(&u, uint(uid)).Error; err != nil {
		return nil, errors.New("user not found")
	}
	if u.SessionEpoch != epoch {
		return nil, errors.New("session revoked")
	}
	return &u, nil
}

func (s *AuthService) ChangeCredentials(userID uint, currentPassword, newUsername, newPassword string) error {
	var u model.User
	if err := s.db.First(&u, userID).Error; err != nil {
		return err
	}
	if err := bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(currentPassword)); err != nil {
		return errors.New("current password is incorrect")
	}
	if trimmedUser := strings.TrimSpace(newUsername); trimmedUser != "" {
		u.Username = trimmedUser
	}
	if len(newPassword) < 6 {
		return errors.New("new password must be at least 6 characters")
	}
	if len(newPassword) > 72 {
		return errors.New("new password must not exceed 72 bytes")
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost)
	if err != nil {
		return err
	}
	u.PasswordHash = string(hash)
	u.SessionEpoch++
	return s.db.Save(&u).Error
}

// ReloadSecret refreshes the in-memory session HMAC key from the database,
// creating one if absent (for example after restoring an older snapshot).
func (s *AuthService) ReloadSecret() error {
	var row model.Setting
	err := s.db.Where("key = ?", sessionSecretSettingKey).First(&row).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		sec, gerr := crypto.RandomHex(32)
		if gerr != nil {
			return gerr
		}
		row = model.Setting{Key: sessionSecretSettingKey, Value: sec}
		if cerr := s.db.Create(&row).Error; cerr != nil {
			return cerr
		}
	} else if err != nil {
		return err
	}
	s.mu.Lock()
	s.secret = []byte(row.Value)
	s.mu.Unlock()
	return nil
}

func (s *AuthService) RevokeSessions(userID uint) error {
	return s.db.Model(&model.User{}).Where("id = ?", userID).
		UpdateColumn("session_epoch", gorm.Expr("session_epoch + 1")).Error
}

func (s *AuthService) issueToken(uid uint, epoch int64, exp time.Time) string {
	payload := fmt.Sprintf("%d:%d:%d", uid, epoch, exp.Unix())
	encoded := base64.RawURLEncoding.EncodeToString([]byte(payload))
	sig := s.sign([]byte(payload))
	return encoded + "." + sig
}

func (s *AuthService) sign(payload []byte) string {
	s.mu.RLock()
	sec := s.secret
	s.mu.RUnlock()
	mac := hmac.New(sha256.New, sec)
	mac.Write(payload)
	return hex.EncodeToString(mac.Sum(nil))
}
