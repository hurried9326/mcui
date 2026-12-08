package api

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/hurried9326/mcui/pkg/proto"
)

var certificateIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

type certificateReferenceChecker interface {
	UsesCertificate(certID string) bool
}

func (s *Server) handleDeployCertificate(w http.ResponseWriter, r *http.Request) {
	if s.selfUpdate.CertificateDir == "" {
		writeJSON(w, http.StatusServiceUnavailable, proto.APIEnvelope[any]{Msg: "certificate storage is not configured"})
		return
	}
	id := r.PathValue("id")
	if !certificateIDPattern.MatchString(id) {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: "invalid certificate id"})
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	var req proto.DeployCertificateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	if req.ID != id || len(req.CertificatePEM) == 0 || len(req.PrivateKeyPEM) == 0 {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: "certificate id, certificate PEM, and private key PEM are required"})
		return
	}
	if _, err := tls.X509KeyPair([]byte(req.CertificatePEM), []byte(req.PrivateKeyPEM)); err != nil {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: fmt.Sprintf("certificate and private key do not match: %v", err)})
		return
	}

	certPath, keyPath, err := s.writeDeployedCertificate(id, []byte(req.CertificatePEM), []byte(req.PrivateKeyPEM))
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}

	var warnings []string
	for _, coreType := range []string{"xray", "sing-box"} {
		drv, err := s.cores.Get(proto.CoreType(coreType))
		if err != nil || drv.Status().State != proto.CoreRunning {
			continue
		}
		if checker, ok := drv.(certificateReferenceChecker); ok && !checker.UsesCertificate(id) {
			continue
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		if restartErr := drv.Restart(ctx); restartErr != nil {
			warnings = append(warnings, strings.TrimSpace(coreType+": "+restartErr.Error()))
		}
		cancel()
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[proto.DeployCertificateResponse]{
		Success: true,
		Obj:     proto.DeployCertificateResponse{CertificateFile: certPath, PrivateKeyFile: keyPath, Warnings: warnings},
	})
}

func (s *Server) writeDeployedCertificate(id string, certPEM, keyPEM []byte) (string, string, error) {
	dir := filepath.Join(s.selfUpdate.CertificateDir, id)
	s.certificateMu.Lock()
	defer s.certificateMu.Unlock()

	if err := os.MkdirAll(s.selfUpdate.CertificateDir, 0o700); err != nil {
		return "", "", err
	}
	stage, err := os.MkdirTemp(s.selfUpdate.CertificateDir, "."+id+".new-")
	if err != nil {
		return "", "", err
	}
	defer os.RemoveAll(stage)
	if err := os.Chmod(stage, 0o700); err != nil {
		return "", "", err
	}
	if err := writeSecretAtomically(filepath.Join(stage, "fullchain.pem"), certPEM, 0o644); err != nil {
		return "", "", err
	}
	if err := writeSecretAtomically(filepath.Join(stage, "privkey.pem"), keyPEM, 0o600); err != nil {
		return "", "", err
	}
	backup := ""
	if _, err := os.Stat(dir); err == nil {
		backupDir, createErr := os.MkdirTemp(s.selfUpdate.CertificateDir, "."+id+".old-")
		if createErr != nil {
			return "", "", createErr
		}
		_ = os.Remove(backupDir)
		if err := os.Rename(dir, backupDir); err != nil {
			return "", "", err
		}
		backup = backupDir
	} else if !os.IsNotExist(err) {
		return "", "", err
	}
	if err := os.Rename(stage, dir); err != nil {
		if backup != "" {
			_ = os.Rename(backup, dir)
		}
		return "", "", err
	}
	if backup != "" {
		_ = os.RemoveAll(backup)
	}
	return filepath.Join(dir, "fullchain.pem"), filepath.Join(dir, "privkey.pem"), nil
}

func (s *Server) handleDeleteCertificate(w http.ResponseWriter, r *http.Request) {
	if s.selfUpdate.CertificateDir == "" {
		writeJSON(w, http.StatusServiceUnavailable, proto.APIEnvelope[any]{Msg: "certificate storage is not configured"})
		return
	}
	id := r.PathValue("id")
	if !certificateIDPattern.MatchString(id) {
		writeJSON(w, http.StatusBadRequest, proto.APIEnvelope[any]{Msg: "invalid certificate id"})
		return
	}
	dir := filepath.Join(s.selfUpdate.CertificateDir, id)
	s.certificateMu.Lock()
	err := os.RemoveAll(dir)
	s.certificateMu.Unlock()
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, proto.APIEnvelope[any]{Msg: err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, proto.APIEnvelope[any]{Success: true})
}

func writeSecretAtomically(path string, data []byte, mode os.FileMode) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".certificate-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)
	if err := tmp.Chmod(mode); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmpPath, path)
}
