package service

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/hurried9326/mcui/internal/master/model"
	"github.com/hurried9326/mcui/internal/master/tunnel"
	"github.com/hurried9326/mcui/pkg/proto"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const mitaReleasesAPI = "https://api.github.com/repos/enfein/mieru/releases?per_page=25"

const xrayReleasesAPI = "https://api.github.com/repos/XTLS/Xray-core/releases?per_page=25"

type CoreService struct {
	db                *gorm.DB
	tunnels           *tunnel.Manager
	httpClient        *http.Client
	releasesURL       string
	mu                sync.Mutex
	cachedVersions    []string
	cachedAt          time.Time
	mitaURL           string
	mitaVersions      []string
	mitaCachedAt      time.Time
	archiveURLForTest string
	sha256ForTest     string
}

func NewCoreService(gdb *gorm.DB, tunnels *tunnel.Manager) *CoreService {
	return &CoreService{
		db:          gdb,
		tunnels:     tunnels,
		httpClient:  &http.Client{Timeout: 20 * time.Second},
		releasesURL: xrayReleasesAPI,
		mitaURL:     mitaReleasesAPI,
	}
}

func (s *CoreService) SetReleasesURLForTest(url string) {
	s.releasesURL = url
}

func (s *CoreService) SetMitaReleasesURLForTest(url string) { s.mitaURL = url }

func (s *CoreService) SetArchiveURLForTest(url string) { s.archiveURLForTest = url }

func (s *CoreService) SetSHA256ForTest(sum string) { s.sha256ForTest = sum }

type githubRelease struct {
	TagName    string `json:"tag_name"`
	Prerelease bool   `json:"prerelease"`
	Draft      bool   `json:"draft"`
}

func (s *CoreService) ListAvailableVersions(ctx context.Context, coreType proto.CoreType, forceRefresh bool) ([]string, error) {
	if coreType != proto.CoreXray && coreType != proto.CoreMita {
		return nil, fmt.Errorf("unsupported core type %q", coreType)
	}

	s.mu.Lock()
	cachedVersions, cachedAt, releasesURL := s.cachedVersions, s.cachedAt, s.releasesURL
	if coreType == proto.CoreMita {
		cachedVersions, cachedAt, releasesURL = s.mitaVersions, s.mitaCachedAt, s.mitaURL
	}
	if !forceRefresh && len(cachedVersions) > 0 && time.Since(cachedAt) < 15*time.Minute {
		out := make([]string, len(cachedVersions))
		copy(out, cachedVersions)
		s.mu.Unlock()
		return out, nil
	}
	s.mu.Unlock()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, releasesURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "mcui-master")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch core releases: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("github releases HTTP %d", resp.StatusCode)
	}

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	var releases []githubRelease
	if err := json.Unmarshal(raw, &releases); err != nil {
		return nil, err
	}

	versions := make([]string, 0, len(releases))
	for _, rel := range releases {
		if rel.Draft || rel.Prerelease || rel.TagName == "" {
			continue
		}
		versions = append(versions, rel.TagName)
	}
	if len(versions) == 0 {
		return nil, errors.New("no stable core releases found")
	}

	s.mu.Lock()
	if coreType == proto.CoreMita {
		s.mitaVersions = versions
		s.mitaCachedAt = time.Now()
	} else {
		s.cachedVersions = versions
		s.cachedAt = time.Now()
	}
	s.mu.Unlock()

	return versions, nil
}

// XrayAssetName maps Go's GOOS/GOARCH reported by the Agent to Xray's release zip filename.
func XrayAssetName(goos, goarch string) (string, error) {
	var osPart string
	switch goos {
	case "linux":
		osPart = "linux"
	case "darwin":
		osPart = "macos"
	case "windows":
		osPart = "windows"
	default:
		return "", fmt.Errorf("unsupported node OS %q", goos)
	}

	var archPart string
	switch goarch {
	case "amd64":
		archPart = "64"
	case "arm64":
		archPart = "arm64-v8a"
	case "386":
		archPart = "32"
	case "s390x":
		archPart = "s390x"
	default:
		return "", fmt.Errorf("unsupported node arch %q", goarch)
	}

	return fmt.Sprintf("Xray-%s-%s.zip", osPart, archPart), nil
}

func (s *CoreService) fetchXrayDGST(ctx context.Context, dgstURL string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, dgstURL, nil)
	if err != nil {
		return "", err
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("checksum HTTP %d", resp.StatusCode)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(strings.ToUpper(line), "SHA2-256=") {
			return normalizeSHA256(strings.TrimSpace(line[len("SHA2-256="):]))
		}
	}
	return "", errors.New("SHA2-256 entry not found")
}

func normalizeSHA256(value string) (string, error) {
	value = strings.TrimSpace(value)
	if len(value) != 64 {
		return "", errors.New("must be 64 hexadecimal characters")
	}
	if _, err := hex.DecodeString(value); err != nil {
		return "", errors.New("must be 64 hexadecimal characters")
	}
	return strings.ToLower(value), nil
}

func validateCoreVersion(version string) error {
	if len(version) < 2 || len(version) > 64 || version[0] != 'v' {
		return errors.New("invalid core version format")
	}
	if strings.Contains(version, "..") {
		return errors.New("invalid core version format")
	}
	corePart, prePart, hasPre := strings.Cut(version[1:], "-")
	segments := strings.Split(corePart, ".")
	if len(segments) < 2 || len(segments) > 3 {
		return errors.New("invalid core version format")
	}
	for _, seg := range segments {
		if seg == "" {
			return errors.New("invalid core version format")
		}
		for i := 0; i < len(seg); i++ {
			if seg[i] < '0' || seg[i] > '9' {
				return errors.New("invalid core version format")
			}
		}
	}
	if hasPre {
		if prePart == "" || prePart[0] == '.' || prePart[len(prePart)-1] == '.' {
			return errors.New("invalid core version format")
		}
		for i := 0; i < len(prePart); i++ {
			c := prePart[i]
			ok := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '-'
			if !ok {
				return errors.New("invalid core version format")
			}
		}
	}
	return nil
}

func MitaAssetName(goos, goarch, version string) (string, error) {
	if goos != "linux" || (goarch != "amd64" && goarch != "arm64") {
		return "", fmt.Errorf("unsupported mita platform %s/%s", goos, goarch)
	}
	return fmt.Sprintf("mita_%s_linux_%s.tar.gz", strings.TrimPrefix(version, "v"), goarch), nil
}

func (s *CoreService) fetchMitaSHA256(ctx context.Context, url string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	resp, err := s.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("checksum HTTP %d", resp.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 8192))
	if err != nil {
		return "", err
	}
	fields := strings.Fields(string(b))
	if len(fields) == 0 || len(fields[0]) != 64 {
		return "", errors.New("invalid SHA-256 checksum")
	}
	if _, err := hex.DecodeString(fields[0]); err != nil {
		return "", errors.New("invalid SHA-256 checksum")
	}
	return fields[0], nil
}

type InstallNodeCoreInput struct {
	CoreType   proto.CoreType `json:"coreType"`
	Version    string         `json:"version"`
	ArchiveURL string         `json:"archiveUrl,omitempty"`
	SHA256     string         `json:"sha256,omitempty"`
}

func (s *CoreService) InstallOnNode(ctx context.Context, nodeID uint, in InstallNodeCoreInput) (proto.CoreStatus, error) {
	if in.CoreType == "" {
		in.CoreType = proto.CoreXray
	}
	if in.CoreType != proto.CoreXray && in.CoreType != proto.CoreMita {
		return proto.CoreStatus{}, fmt.Errorf("unsupported core type %q", in.CoreType)
	}

	version := strings.TrimSpace(in.Version)
	if version != "" && version != "latest" {
		if !strings.HasPrefix(version, "v") {
			version = "v" + version
		}
		if err := validateCoreVersion(version); err != nil {
			return proto.CoreStatus{}, err
		}
	}

	var node model.Node
	if err := s.db.First(&node, nodeID).Error; err != nil {
		return proto.CoreStatus{}, err
	}
	if s.tunnels == nil || !s.tunnels.IsOnline(nodeID) {
		return proto.CoreStatus{}, tunnel.ErrNodeOffline
	}

	if version == "" || version == "latest" {
		vers, err := s.ListAvailableVersions(ctx, in.CoreType, false)
		if err != nil {
			return proto.CoreStatus{}, err
		}
		version = vers[0]
		if !strings.HasPrefix(version, "v") {
			version = "v" + version
		}
		if err := validateCoreVersion(version); err != nil {
			return proto.CoreStatus{}, err
		}
	}

	archiveURL := strings.TrimSpace(in.ArchiveURL)
	sha256Hex := strings.TrimSpace(in.SHA256)
	if archiveURL == "" && s.archiveURLForTest != "" {
		archiveURL = s.archiveURLForTest
		if sha256Hex == "" {
			sha256Hex = strings.TrimSpace(s.sha256ForTest)
		}
	}
	if archiveURL == "" {
		// Official GitHub release downloads always fetch and enforce upstream checksums.
		sha256Hex = ""
		if in.CoreType == proto.CoreMita {
			asset, err := MitaAssetName(node.OS, node.Arch, version)
			if err != nil {
				return proto.CoreStatus{}, err
			}
			archiveURL = fmt.Sprintf("https://github.com/enfein/mieru/releases/download/%s/%s", version, asset)
			sha256Hex, err = s.fetchMitaSHA256(ctx, archiveURL+".sha256.txt")
			if err != nil {
				return proto.CoreStatus{}, fmt.Errorf("fetch mita checksum: %w", err)
			}
		} else {
			asset, err := XrayAssetName(node.OS, node.Arch)
			if err != nil {
				return proto.CoreStatus{}, err
			}
			archiveURL = fmt.Sprintf("https://github.com/XTLS/Xray-core/releases/download/%s/%s", version, asset)
			sha256Hex, err = s.fetchXrayDGST(ctx, archiveURL+".dgst")
			if err != nil {
				return proto.CoreStatus{}, fmt.Errorf("fetch xray checksum: %w", err)
			}
		}
	}
	normalizedSHA256, checksumErr := normalizeSHA256(sha256Hex)
	if checksumErr != nil {
		return proto.CoreStatus{}, fmt.Errorf("%s checksum: %w", in.CoreType, checksumErr)
	}
	sha256Hex = normalizedSHA256

	st, err := s.tunnels.InstallCore(ctx, nodeID, proto.InstallCoreRequest{
		CoreType:   in.CoreType,
		Version:    version,
		ArchiveURL: archiveURL,
		SHA256:     sha256Hex,
	})
	if err != nil {
		return proto.CoreStatus{}, err
	}

	nc := model.NodeCore{
		NodeID:         nodeID,
		CoreType:       in.CoreType,
		DesiredVersion: version,
		State:          proto.CoreInstalling,
	}
	_ = s.db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "node_id"}, {Name: "core_type"}},
		DoUpdates: clause.AssignmentColumns([]string{"desired_version", "state", "updated_at"}),
	}).Create(&nc).Error

	// Mark node dirty so once installation finishes, any already-configured inbounds get reconciled onto it.
	_ = s.db.Model(&model.Node{}).Where("id = ?", nodeID).Update("config_dirty", true).Error

	return st, nil
}

func (s *CoreService) UninstallOnNode(ctx context.Context, nodeID uint, coreType proto.CoreType) (proto.CoreStatus, error) {
	var inboundCount int64
	if err := s.db.Model(&model.Inbound{}).Where("node_id = ? AND core_type = ?", nodeID, coreType).Count(&inboundCount).Error; err != nil {
		return proto.CoreStatus{}, err
	}
	if inboundCount > 0 {
		return proto.CoreStatus{}, fmt.Errorf("cannot uninstall %s while %d inbound(s) still exist on this node", coreType, inboundCount)
	}
	return s.tunnels.UninstallCore(ctx, nodeID, coreType)
}

func (s *CoreService) ControlOnNode(ctx context.Context, nodeID uint, coreType proto.CoreType, action string) (proto.CoreStatus, error) {
	return s.tunnels.CoreAction(ctx, nodeID, coreType, action)
}

func (s *CoreService) GetLogs(ctx context.Context, nodeID uint, coreType proto.CoreType, lines int) ([]string, error) {
	if lines <= 0 {
		lines = 200
	}
	return s.tunnels.CoreLogs(ctx, nodeID, coreType, lines)
}
