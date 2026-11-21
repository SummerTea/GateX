package bootstrap

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"
)

// The administrator compliance acknowledgement is recorded at initialization
// (user decision 2026-11-21): the platform admin of a fresh install, or the
// admin(s) mapped by the first backfill of an existing install, need no extra
// step before using /api/v1/gatex/admin/*.
//
// It writes exactly what upstream's POST /api/v1/admin/compliance/accept
// stores (internal/service/admin_compliance.go): one row in settings, key
// "admin_compliance_acknowledgement:<admin user id>", value the JSON of
// AdminComplianceAcknowledgement for the CURRENT notice version. This package
// may not import internal/service (it must stay light for internal/setup), so
// the constants are mirrored here and a test fails when they drift.
//
// The acknowledgement is versioned: when upstream bumps the notice version the
// stored version no longer matches, upstream's guard answers 423
// ADMIN_COMPLIANCE_ACK_REQUIRED again and the admin must re-consent through
// upstream's endpoint. Nothing here ever re-acknowledges a newer version.
const (
	// ComplianceVersion mirrors service.AdminComplianceVersion.
	ComplianceVersion = "v2026.06.10"
	// ComplianceDocumentZH and ComplianceDocumentEN mirror the service paths.
	ComplianceDocumentZH = "docs/legal/admin-compliance.zh.md"
	ComplianceDocumentEN = "docs/legal/admin-compliance.en.md"
	// ComplianceKeyPrefix mirrors settingKeyAdminComplianceAcknowledgement.
	ComplianceKeyPrefix = "admin_compliance_acknowledgement"
	// complianceUserAgent marks the record as made by initialization, not by a click.
	complianceUserAgent = "gatex-initialization"
)

// ComplianceKey is the settings key of one admin's acknowledgement.
func ComplianceKey(adminUserID int64) string {
	return ComplianceKeyPrefix + ":" + strconv.FormatInt(adminUserID, 10)
}

// complianceAck has the JSON shape of service.AdminComplianceAcknowledgement.
type complianceAck struct {
	Version     string    `json:"version"`
	DocumentZH  string    `json:"document_zh"`
	DocumentEN  string    `json:"document_en"`
	AdminUserID int64     `json:"admin_user_id"`
	UserAgent   string    `json:"user_agent,omitempty"`
	AcceptedAt  time.Time `json:"accepted_at"`
}

// recordCompliance stores the acknowledgement of one admin unless a row exists
// (a real, earlier acknowledgement is never overwritten).
func recordCompliance(ctx context.Context, tx DBTX, adminUserID int64) error {
	payload, err := json.Marshal(complianceAck{Version: ComplianceVersion, DocumentZH: ComplianceDocumentZH,
		DocumentEN: ComplianceDocumentEN, AdminUserID: adminUserID, UserAgent: complianceUserAgent, AcceptedAt: time.Now().UTC()})
	if err != nil {
		return fmt.Errorf("gatex bootstrap: marshal compliance acknowledgement: %w", err)
	}
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (key) DO NOTHING`,
		ComplianceKey(adminUserID), string(payload)); err != nil {
		return fmt.Errorf("gatex bootstrap: record compliance acknowledgement: %w", err)
	}
	return nil
}
