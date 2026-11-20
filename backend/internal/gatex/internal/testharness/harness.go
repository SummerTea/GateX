//go:build integration

// Package testharness provides isolated PostgreSQL databases for GateX
// integration tests.
//
// Isolation model: one migrated template database per test package
// (created by Run) and one throw-away database cloned from it per test
// (New). Databases are named gx_<random> and are the only ones ever created
// or dropped; the configured admin database is used solely to issue
// CREATE/DROP DATABASE.
//
// Source of the server, in order: env GATEX_TEST_DATABASE_URL; a
// testcontainers PostgreSQL when Docker is available; otherwise tests skip.
package testharness

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"fmt"
	"log"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	_ "github.com/lib/pq"
	tcpostgres "github.com/testcontainers/testcontainers-go/modules/postgres"

	"github.com/Wei-Shaw/sub2api/internal/repository"
)

const (
	// EnvDSN names the env var holding the admin DSN (database gatex_test).
	EnvDSN = "GATEX_TEST_DATABASE_URL"

	dbPrefix      = "gx_"
	containerImg  = "postgres:17-alpine"
	setupTimeout  = 5 * time.Minute
	createTimeout = 60 * time.Second
	staleAfter    = time.Hour
)

var (
	adminDSN     string // DSN of the admin database
	adminDB      *sql.DB
	templateName string
)

// DB is one isolated, throw-away database.
type DB struct {
	*sql.DB
	Name string
	DSN  string
}

// Run prepares the per-package template database, runs the tests and tears
// the template down. Call from TestMain: os.Exit(testharness.Run(m)). When no
// server is available it still runs the tests, whose New calls skip.
func Run(m *testing.M) int {
	ctx, cancel := context.WithTimeout(context.Background(), setupTimeout)
	cleanup, err := setup(ctx)
	cancel()
	if err != nil {
		log.Printf("gatex testharness: %v", err)
		return 1
	}
	code := m.Run()
	cleanup()
	return code
}

func setup(ctx context.Context) (func(), error) {
	dsn := strings.TrimSpace(os.Getenv(EnvDSN))
	cleanup := func() {}
	if dsn == "" {
		if !dockerAvailable(ctx) {
			if os.Getenv("CI") != "" {
				return nil, fmt.Errorf("%s unset and docker unavailable (CI is set)", EnvDSN)
			}
			log.Printf("gatex testharness: %s unset and docker unavailable; integration tests will skip", EnvDSN)
			return cleanup, nil
		}
		pg, err := tcpostgres.Run(ctx, containerImg,
			tcpostgres.WithDatabase("gatex_test"),
			tcpostgres.WithUsername("postgres"),
			tcpostgres.WithPassword("postgres"),
			tcpostgres.BasicWaitStrategies())
		if err != nil {
			return nil, fmt.Errorf("start postgres container: %w", err)
		}
		cleanup = func() { _ = pg.Terminate(context.Background()) }
		if dsn, err = pg.ConnectionString(ctx, "sslmode=disable"); err != nil {
			cleanup()
			return nil, fmt.Errorf("container dsn: %w", err)
		}
	}
	adminDSN = dsn
	var err error
	if adminDB, err = sql.Open("postgres", dsn); err != nil {
		cleanup()
		return nil, fmt.Errorf("open admin db: %w", err)
	}
	adminDB.SetMaxOpenConns(2)
	if err = adminDB.PingContext(ctx); err != nil {
		_ = adminDB.Close()
		cleanup()
		return nil, fmt.Errorf("ping admin db: %w", err)
	}

	sweepStale(ctx)

	templateName = newName("tpl_")
	if err = createDatabase(ctx, templateName, ""); err != nil {
		_ = adminDB.Close()
		cleanup()
		return nil, err
	}
	dropTemplate := func() {
		dropDatabase(templateName)
		_ = adminDB.Close()
		cleanup()
	}
	tplDSN, err := dsnFor(dsn, templateName)
	if err != nil {
		dropTemplate()
		return nil, err
	}
	tpl, err := sql.Open("postgres", tplDSN)
	if err != nil {
		dropTemplate()
		return nil, fmt.Errorf("open template db: %w", err)
	}
	err = repository.ApplyMigrations(ctx, tpl)
	_ = tpl.Close()
	if err != nil {
		dropTemplate()
		return nil, fmt.Errorf("apply migrations to template: %w", err)
	}
	return dropTemplate, nil
}

// New returns a fresh database cloned from the migrated template (all
// upstream and GateX migrations applied). It is dropped on test cleanup.
func New(t *testing.T) *DB {
	t.Helper()
	if adminDB == nil || templateName == "" {
		skipOrFail(t)
		t.Skipf("%s not set and docker unavailable", EnvDSN)
	}
	return open(t, templateName)
}

// NewEmpty returns an empty database (no migrations applied).
func NewEmpty(t *testing.T) *DB {
	t.Helper()
	if adminDB == nil {
		skipOrFail(t)
		t.Skipf("%s not set and docker unavailable", EnvDSN)
	}
	return open(t, "")
}

func skipOrFail(t *testing.T) {
	t.Helper()
	if os.Getenv("CI") != "" {
		t.Fatalf("%s not set and docker unavailable, refusing to skip in CI", EnvDSN)
	}
}

func open(t *testing.T, template string) *DB {
	t.Helper()
	name := newName("")
	ctx, cancel := context.WithTimeout(context.Background(), createTimeout)
	defer cancel()
	if err := createDatabase(ctx, name, template); err != nil {
		t.Fatal(err)
	}
	dsn, err := dsnFor(adminDSN, name)
	if err != nil {
		dropDatabase(name)
		t.Fatal(err)
	}
	db, err := sql.Open("postgres", dsn)
	if err != nil {
		dropDatabase(name)
		t.Fatalf("open %s: %v", name, err)
	}
	t.Cleanup(func() {
		_ = db.Close()
		dropDatabase(name)
	})
	if err := db.PingContext(ctx); err != nil {
		t.Fatalf("ping %s: %v", name, err)
	}
	return &DB{DB: db, Name: name, DSN: dsn}
}

// newName returns gx_<kind><random>.
func newName(kind string) string {
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		panic(err) // crypto/rand failure is unrecoverable
	}
	return dbPrefix + kind + strconv.FormatInt(time.Now().Unix(), 10) + "_" + hex.EncodeToString(b)
}

// staleNameRe matches databases this harness created: gx_[tpl_]<unix>_<12 hex>.
var staleNameRe = regexp.MustCompile(`^gx_(?:tpl_)?([0-9]{10})_[0-9a-f]{12}$`)

// sweepStale drops harness databases older than staleAfter left by crashed runs.
// Only names matching staleNameRe are ever touched.
func sweepStale(ctx context.Context) {
	rows, err := adminDB.QueryContext(ctx, `SELECT datname FROM pg_database WHERE datname LIKE 'gx\_%'`)
	if err != nil {
		log.Printf("gatex testharness: list stale databases: %v", err)
		return
	}
	var stale []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			break
		}
		m := staleNameRe.FindStringSubmatch(name)
		if m == nil {
			continue
		}
		if ts, err := strconv.ParseInt(m[1], 10, 64); err == nil && time.Since(time.Unix(ts, 0)) > staleAfter {
			stale = append(stale, name)
		}
	}
	_ = rows.Close()
	for _, name := range stale {
		dropDatabase(name)
	}
}

func createDatabase(ctx context.Context, name, template string) error {
	if !strings.HasPrefix(name, dbPrefix) {
		return fmt.Errorf("refusing to create database %q without %s prefix", name, dbPrefix)
	}
	q := `CREATE DATABASE "` + name + `"`
	if template != "" {
		if !strings.HasPrefix(template, dbPrefix) {
			return fmt.Errorf("refusing to use template %q without %s prefix", template, dbPrefix)
		}
		q += ` TEMPLATE "` + template + `"`
	}
	if _, err := adminDB.ExecContext(ctx, q); err != nil {
		return fmt.Errorf("create database %s: %w", name, err)
	}
	return nil
}

func dropDatabase(name string) {
	if !strings.HasPrefix(name, dbPrefix) || adminDB == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), createTimeout)
	defer cancel()
	if _, err := adminDB.ExecContext(ctx, `DROP DATABASE IF EXISTS "`+name+`" WITH (FORCE)`); err != nil {
		log.Printf("gatex testharness: drop %s: %v", name, err)
	}
}

// dsnFor swaps the database name in a URL-style DSN.
func dsnFor(dsn, dbName string) (string, error) {
	u, err := url.Parse(dsn)
	if err != nil || u.Scheme == "" {
		return "", fmt.Errorf("%s must be a postgres:// URL: %v", EnvDSN, err)
	}
	u.Path = "/" + dbName
	u.RawPath = ""
	return u.String(), nil
}

func dockerAvailable(ctx context.Context) bool {
	return exec.CommandContext(ctx, "docker", "info").Run() == nil
}
