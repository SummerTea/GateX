//go:build unit

package teamsvc

import (
	"errors"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

func TestMaskKey(t *testing.T) {
	require.Equal(t, "sk-a****wxyz", MaskKey("sk-abcdefghijklmnopqrstuvwxyz"))
	require.Equal(t, "****", MaskKey("short"))
	require.Equal(t, "****", MaskKey(""))
	require.Equal(t, "****", MaskKey("12345678901")) // below 12: nothing shown
	require.Equal(t, "1234****", MaskKey("123456789012"))
	// A 16-character custom key never shows half of itself: the prefix only.
	require.Equal(t, "1234****", MaskKey("1234567890123456"))
	require.Equal(t, "1234****", MaskKey("12345678901234567890123")) // 23
	require.Equal(t, "1234****1234", MaskKey("123456789012345678901234"))
	require.Equal(t, "密钥密钥****", MaskKey("密钥密钥密钥密钥密钥密钥"), "characters, not bytes")
	full := "sk-0123456789abcdef0123456789abcdef"
	require.NotContains(t, MaskKey(full), full[4:len(full)-4])
	for n := 0; n <= 40; n++ {
		k := strings.Repeat("x", n)
		shown := len(MaskKey(k)) - 4
		require.LessOrEqual(t, shown*3, max(n, 1), "length %d shows %d characters: at most a third", n, shown)
	}
}

func TestSetHelpers(t *testing.T) {
	require.Equal(t, []int64{1, 2, 3}, sortedUnique([]int64{3, 1, 2, 3, 1}))
	require.Equal(t, []int64{}, sortedUnique(nil))
	require.True(t, sameSet([]int64{1, 2}, []int64{2, 1, 1}))
	require.False(t, sameSet([]int64{1}, []int64{1, 2}))
	require.True(t, sameSet(nil, []int64{}))
	added, removed := diffSets([]int64{1, 2}, []int64{2, 3})
	require.Equal(t, []int64{3}, added)
	require.Equal(t, []int64{1}, removed)
}

func TestDesiredStatus(t *testing.T) {
	m := domain.Member{Status: domain.StatusActive}
	u := domain.User{Status: domain.StatusActive}
	require.Equal(t, domain.StatusActive, desiredStatus(m, u, true))
	require.Equal(t, domain.StatusDisabled, desiredStatus(m, u, false), "team chain")
	m.Status = domain.StatusDisabled
	require.Equal(t, domain.StatusDisabled, desiredStatus(m, u, true), "member")
	m.Status = domain.StatusRemoved
	require.Equal(t, domain.StatusDisabled, desiredStatus(m, u, true), "removed")
	m.Status = domain.StatusActive
	u.Status = domain.StatusDisabled
	require.Equal(t, domain.StatusDisabled, desiredStatus(m, u, true), "person")
}

func TestActorRules(t *testing.T) {
	team := &domain.Team{ID: 7, Path: "/1/7/", Kind: domain.KindBusiness}
	md := &domain.MemberDetail{Member: domain.Member{ID: 1, TeamID: 7, Role: domain.RoleTeamAdmin, NativeUserID: 11}, Team: *team}
	admin, err := NewMemberActor(md, service.RoleUser)
	require.NoError(t, err)
	require.NoError(t, admin.requireAdmin())
	require.ErrorIs(t, admin.requirePlatform(), ErrPlatformOnly)
	require.ErrorIs(t, admin.requirePlatform(), ErrForbidden)
	require.False(t, admin.IsPlatform())
	require.Equal(t, "/1/7/", admin.Scope())
	require.Equal(t, int64(11), admin.ownNativeID())

	member := admin
	member.role = domain.RoleTeamMember
	require.ErrorIs(t, member.requireAdmin(), ErrForbidden)

	// malformed actors never pass
	require.ErrorIs(t, Actor{}.requireAdmin(), ErrForbidden)
	require.ErrorIs(t, Actor{role: domain.RoleTeamAdmin, scope: team.Path}.requireAdmin(), ErrForbidden, "no member")
	bad := admin
	bad.scope = "/1/"
	require.ErrorIs(t, bad.requireAdmin(), ErrForbidden, "scope must equal the team path")
	require.ErrorIs(t, Actor{platform: true, scope: "nonsense"}.requireAdmin(), ErrForbidden)

	p := PlatformActor("/1/", 9)
	require.NoError(t, p.requirePlatform())
	require.True(t, p.IsPlatform())
	require.Equal(t, int64(9), p.ownNativeID())
	require.Nil(t, p.createdBy())
	require.False(t, p.listOpts().ExcludeUpstreamAdmins)
	require.True(t, admin.listOpts().ExcludeUpstreamAdmins)
}

// C1(b): the root team and upstream admin rows never become member actors.
func TestNewMemberActorRefusesRootAndAdminRows(t *testing.T) {
	root := domain.MemberDetail{Member: domain.Member{ID: 1, TeamID: 1, Role: domain.RoleTeamAdmin}, Team: domain.Team{ID: 1, Path: "/1/", Kind: domain.KindRoot}}
	_, err := NewMemberActor(&root, service.RoleUser)
	require.ErrorIs(t, err, ErrRootReserved)
	require.ErrorIs(t, err, ErrForbidden)
	_, err = NewMemberActor(&root, service.RoleAdmin)
	require.ErrorIs(t, err, ErrForbidden)
	biz := domain.MemberDetail{Member: domain.Member{ID: 2, TeamID: 7, Role: domain.RoleTeamAdmin}, Team: domain.Team{ID: 7, Path: "/1/7/", Kind: domain.KindBusiness}}
	_, err = NewMemberActor(&biz, service.RoleAdmin)
	require.ErrorIs(t, err, ErrForbidden, "a tampered admin row never acts as a team actor")
	_, err = NewMemberActor(nil, service.RoleUser)
	require.ErrorIs(t, err, ErrForbidden)

	// even a forged struct with root scope is rejected by valid()
	forged := Actor{member: &root.Member, team: &root.Team, role: domain.RoleTeamAdmin, scope: "/1/"}
	require.ErrorIs(t, forged.requireAdmin(), ErrRootReserved)
	require.ErrorIs(t, rootAdminReserved(Actor{}, &root.Team, domain.RoleTeamAdmin), ErrPlatformOnly)
	require.NoError(t, rootAdminReserved(PlatformActor("/1/", 0), &root.Team, domain.RoleTeamAdmin))
	require.NoError(t, rootAdminReserved(Actor{}, &root.Team, domain.RoleTeamMember))
}

func TestIdempotencyKeyValidationAndComparison(t *testing.T) {
	require.NoError(t, validateMovement(domain.TransferKindTransfer, 1, "", "abc-DEF_1.2:3"))
	for _, k := range []string{"has space", "ü", string(make([]byte, 101)), "a/b"} {
		require.ErrorIs(t, validateMovement(domain.TransferKindTransfer, 1, "", k), ErrInvalidInput, k)
	}
	f, to := int64(1), int64(2)
	a := &domain.BalanceTransfer{Kind: "transfer", Amount: 5, FromNativeUserID: &f, ToNativeUserID: &to}
	b := *a
	require.True(t, sameMovement(a, &b))
	b.Amount = 5.5
	require.False(t, sameMovement(a, &b))
	b = *a
	b.Notes = "x"
	require.False(t, sameMovement(a, &b))
	require.ErrorIs(t, idempotencyError{}, domain.ErrConflict)
	require.ErrorIs(t, idempotencyError{}, ErrIdempotencyConflict)
}

func TestConflictErrorsAreUniformAndTyped(t *testing.T) {
	for _, e := range []error{errCannotAdd(), errTampered(), errHolder()} {
		require.ErrorIs(t, e, domain.ErrConflict)
	}
	require.ErrorIs(t, errCannotAdd(), ErrCannotAddPerson)
	require.ErrorIs(t, errTampered(), ErrTamperedAdminRow)
	require.ErrorIs(t, errHolder(), ErrPlatformAdminHolder)
	require.NotErrorIs(t, errCannotAdd(), ErrTamperedAdminRow)
	require.NotContains(t, errCannotAdd().Error(), "admin")
}

func TestConflictMessagesLeakNothing(t *testing.T) {
	require.NotContains(t, (&upstreamEmailTakenError{email: "secret-team-x@y.com"}).Error(), "secret")
}

func TestErrorClasses(t *testing.T) {
	for _, e := range []error{ErrNotTeamAdmin, ErrPlatformOnly, ErrSelfTarget, ErrOwnTeam, ErrEscalation} {
		require.ErrorIs(t, e, ErrForbidden)
		require.NotErrorIs(t, e, domain.ErrNotFound)
	}
	taken := &upstreamEmailTakenError{email: "a-b@x.com"}
	require.ErrorIs(t, taken, ErrUpstreamEmailTaken)
	require.ErrorIs(t, taken, domain.ErrConflict)
	require.Contains(t, taken.Error(), "already taken")
	require.False(t, errors.Is(ErrInvalidInput, ErrForbidden))
}

func TestNewRequiresCollaborators(t *testing.T) {
	_, err := New(nil, Deps{})
	require.Error(t, err)
}

func TestTempPasswordGeneration(t *testing.T) {
	a, err := newTempPassword()
	require.NoError(t, err)
	b, err := newTempPassword()
	require.NoError(t, err)
	require.NotEqual(t, a, b)
	require.GreaterOrEqual(t, len(a), 8)
	require.LessOrEqual(t, len(a), 72)
	require.ErrorIs(t, validateTempPassword("short"), ErrInvalidInput)
	require.NoError(t, validateTempPassword("long-enough"))
}

func TestTeamIndexChain(t *testing.T) {
	idx := teamIndex{
		1: {ID: 1, Path: "/1/", Status: domain.StatusActive},
		2: {ID: 2, Path: "/1/2/", Status: domain.StatusDisabled},
		3: {ID: 3, Path: "/1/2/3/", Status: domain.StatusActive},
		4: {ID: 4, Path: "/1/4/", Status: domain.StatusActive},
	}
	require.False(t, idx.chainActive(idx[3]))
	require.True(t, idx.chainActive(idx[4]))
	require.False(t, idx.chainActive(domain.Team{ID: 9, Path: "/1/9/", Status: domain.StatusActive}), "unknown ancestor")
}

// updateFields are the update-input fields only the projector may set.
var updateFields = map[string]bool{"Status": true, "AllowedGroups": true, "RestrictPublicGroups": true, "Password": true, "Role": true, "Email": true}

func isDepSelector(x ast.Expr) (*ast.SelectorExpr, bool) {
	sel, ok := x.(*ast.SelectorExpr)
	if !ok || (sel.Sel.Name != "Users" && sel.Sel.Name != "Admin") {
		return nil, false
	}
	if inner, ok := sel.X.(*ast.SelectorExpr); ok && inner.Sel.Name == "d" {
		return sel, true
	}
	return nil, false
}

// txUnsafeDeps are the dependencies that open their own database connection;
// they must never run inside a GateX transaction closure. Users is allowed there
// only for the two methods that join the transaction carried by ctx.
var txUnsafeDeps = map[string]bool{"Admin": true, "RedeemCodes": true, "APIKeys": true}

var txAwareUserMethods = map[string]bool{"Create": true, "AdjustBalance": true}

// txUnsafeUses lists the uses of non-transaction-aware dependencies under root.
func txUnsafeUses(fset *token.FileSet, root ast.Node) []string {
	var out []string
	ast.Inspect(root, func(n ast.Node) bool {
		sel, ok := n.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		if inner, ok := sel.X.(*ast.SelectorExpr); ok && inner.Sel.Name == "d" {
			switch {
			case txUnsafeDeps[sel.Sel.Name]:
				out = append(out, fset.Position(sel.Pos()).String()+": "+sel.Sel.Name+" dependency used inside a GateX transaction closure")
			}
		}
		if dep, ok := isDepSelector(sel.X); ok && dep.Sel.Name == "Users" && !txAwareUserMethods[sel.Sel.Name] {
			out = append(out, fset.Position(sel.Pos()).String()+": Users."+sel.Sel.Name+" opens its own connection inside a GateX transaction closure")
		}
		return true
	})
	return out
}

// buildMethods indexes the methods of the package by name (one level of helper
// resolution for the transaction-closure rule).
func buildMethods(files ...*ast.File) map[string]*ast.FuncDecl {
	m := map[string]*ast.FuncDecl{}
	for _, f := range files {
		for _, d := range f.Decls {
			if fd, ok := d.(*ast.FuncDecl); ok && fd.Recv != nil {
				m[fd.Name.Name] = fd
			}
		}
	}
	return m
}

// findViolations reports every way file (named name) reaches an upstream write
// it must not: any reference to an UpdateUser selector (call or method value),
// any composite-literal key, assignment or address-of of an update field,
// DeleteUser outside purgeMember, Users.Create outside createMembership, the
// Users/Admin dependency used other than as the receiver of a direct call (an
// alias such as `u := s.d.Users`), and any non-transaction-aware dependency (Admin,
// RedeemCodes, APIKeys, Users other than Create/AdjustBalance) inside a closure run
// in a GateX transaction (WithTx, WithTxRetry, withMember): the closure literal,
// a named closure value passed to them, and the body of a helper method it calls
// (one level). projector.go is exempt.
//
// What a SYNTACTIC check cannot catch: reflection; a helper in another package or
// two or more levels down that is handed or reaches the dependency; method values
// stored in fields created elsewhere; an interface that wraps a dependency; and
// code generated at build time. Those are covered by code review and by the
// behavioural tests (the projector's invariants, the pool tests).
func findViolations(fset *token.FileSet, f *ast.File, name string, methods map[string]*ast.FuncDecl) []string {
	if name == "projector.go" {
		return nil
	}
	var out []string
	report := func(pos token.Pos, msg string) { out = append(out, fset.Position(pos).String()+": "+msg) }
	check := func(root ast.Node, fn string) {
		allowed := map[*ast.SelectorExpr]bool{}
		named := map[string]*ast.FuncLit{} // named closure values within this function
		ast.Inspect(root, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.CallExpr:
				if f, ok := x.Fun.(*ast.SelectorExpr); ok {
					if dep, ok := isDepSelector(f.X); ok {
						allowed[dep] = true
					}
				}
			case *ast.AssignStmt:
				for i, r := range x.Rhs {
					if lit, ok := r.(*ast.FuncLit); ok && i < len(x.Lhs) {
						if id, ok := x.Lhs[i].(*ast.Ident); ok {
							named[id.Name] = lit
						}
					}
				}
			case *ast.ValueSpec:
				for i, v := range x.Values {
					if lit, ok := v.(*ast.FuncLit); ok && i < len(x.Names) {
						named[x.Names[i].Name] = lit
					}
				}
			}
			return true
		})
		txClosure := func(lit *ast.FuncLit) {
			out = append(out, txUnsafeUses(fset, lit)...)
			ast.Inspect(lit, func(m ast.Node) bool {
				if c, ok := m.(*ast.CallExpr); ok {
					if sel, ok := c.Fun.(*ast.SelectorExpr); ok {
						if h, ok := methods[sel.Sel.Name]; ok && h.Body != nil {
							for _, v := range txUnsafeUses(fset, h.Body) {
								out = append(out, v+" (via helper "+sel.Sel.Name+")")
							}
						}
					}
				}
				return true
			})
		}
		ast.Inspect(root, func(n ast.Node) bool {
			switch x := n.(type) {
			case *ast.SelectorExpr:
				switch x.Sel.Name {
				case "UpdateUser":
					report(x.Pos(), "UpdateUser referenced outside projector.go")
				case "ClearPending":
					report(x.Pos(), "ClearPending referenced outside projector.go (queue entries are deleted only under the row lock)")
				case "DeleteUser":
					if fn != "purgeMember" {
						report(x.Pos(), "DeleteUser referenced outside purgeMember")
					}
				}
				if _, ok := isDepSelector(x); ok && !allowed[x] {
					report(x.Pos(), "the "+x.Sel.Name+" dependency is aliased or passed on")
				}
			case *ast.CallExpr:
				if sel, ok := x.Fun.(*ast.SelectorExpr); ok {
					if sel.Sel.Name == "Create" {
						if inner, ok := sel.X.(*ast.SelectorExpr); ok && inner.Sel.Name == "Users" && fn != "createMembership" {
							report(x.Pos(), "Users.Create called outside createMembership")
						}
					}
					switch sel.Sel.Name {
					case "WithTx", "WithTxRetry", "withMember":
						for _, arg := range x.Args {
							switch av := arg.(type) {
							case *ast.FuncLit:
								txClosure(av)
							case *ast.Ident:
								if lit, ok := named[av.Name]; ok {
									txClosure(lit)
								}
							}
						}
					}
				}
			case *ast.UnaryExpr:
				if sel, ok := x.X.(*ast.SelectorExpr); ok && x.Op == token.AND && updateFields[sel.Sel.Name] {
					report(x.Pos(), "pointer to "+sel.Sel.Name+" taken outside projector.go")
				}
			case *ast.CompositeLit:
				isInput := false
				switch ty := x.Type.(type) {
				case *ast.SelectorExpr:
					isInput = ty.Sel.Name == "UpdateUserInput"
				case *ast.Ident:
					isInput = ty.Name == "UpdateUserInput"
				}
				if isInput {
					for _, el := range x.Elts {
						if kv, ok := el.(*ast.KeyValueExpr); ok {
							if id, ok := kv.Key.(*ast.Ident); ok && updateFields[id.Name] {
								report(kv.Pos(), "UpdateUserInput."+id.Name+" set outside projector.go")
							}
						}
					}
				}
			case *ast.AssignStmt:
				for _, l := range x.Lhs {
					if sel, ok := l.(*ast.SelectorExpr); ok && updateFields[sel.Sel.Name] {
						report(sel.Pos(), sel.Sel.Name+" assigned outside projector.go")
					}
				}
			}
			return true
		})
	}
	for _, d := range f.Decls {
		if fd, ok := d.(*ast.FuncDecl); ok {
			check(fd, fd.Name.Name)
		} else {
			check(d, "")
		}
	}
	return out
}

func TestOnlyTheProjectorWritesUpstreamRows(t *testing.T) {
	fset := token.NewFileSet()
	entries, err := os.ReadDir(".")
	require.NoError(t, err)
	files := map[string]*ast.File{}
	var all []*ast.File
	for _, ent := range entries {
		name := ent.Name()
		if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		f, perr := parser.ParseFile(fset, name, nil, 0)
		require.NoError(t, perr)
		files[name] = f
		all = append(all, f)
	}
	methods := buildMethods(all...)
	checked := 0
	for name, f := range files {
		checked++
		for _, v := range findViolations(fset, f, name, methods) {
			t.Error(v)
		}
	}
	require.Greater(t, checked, 5, "the parser must actually see the package")
}

// The matcher itself must catch every known bypass.
func TestViolationMatcherCatchesBypasses(t *testing.T) {
	bad := map[string]string{
		"field assignment status":   `func f(in *service.UpdateUserInput) { in.Status = "x" }`,
		"field assignment password": `func f(in *service.UpdateUserInput) { in.Password = "x" }`,
		"field assignment role":     `func f(in *service.UpdateUserInput) { in.Role = "admin" }`,
		"method value":              `func f(s *Service) { g := s.d.Admin.UpdateUser; _ = g }`,
		"direct call":               `func f(s *Service) { s.d.Admin.UpdateUser(nil, 1, nil) }`,
		"literal role":              `func f() { _ = &service.UpdateUserInput{Role: "user"} }`,
		"literal groups":            `func f() { _ = &UpdateUserInput{AllowedGroups: nil} }`,
		"literal email":             `func f() { _ = &service.UpdateUserInput{Email: "a"} }`,
		"clear pending elsewhere":   `func f(s *Service) { s.st.ClearPending(nil, nil, 1) }`,
		"delete elsewhere":          `func f(s *Service) { s.d.Admin.DeleteUser(nil, 1) }`,
		"create elsewhere":          `func f(s *Service) { s.d.Users.Create(nil, nil) }`,
		"aliased repository":        `func f(s *Service) { u := s.d.Users; u.Create(nil, nil) }`,
		"aliased admin":             `func f(s *Service) { a := s.d.Admin; _ = a }`,
		"dependency passed on":      `func f(s *Service) { helper(s.d.Admin) }`,
		"pointer to status":         `func f(in *service.UpdateUserInput) { p := &in.Status; *p = "x" }`,
		"admin inside WithTx":       `func f(s *Service) { s.st.WithTx(nil, func(ctx context.Context) error { s.d.Admin.DeleteUser(ctx, 1); return nil }) }`,
		"admin inside WithTxRetry":  `func f(s *Service) { s.st.WithTxRetry(nil, 3, func(ctx context.Context) error { _ = s.d.Admin; return nil }) }`,
		"redeem inside WithTx":      `func f(s *Service) { s.st.WithTx(nil, func(ctx context.Context) error { s.d.RedeemCodes.Create(ctx, nil); return nil }) }`,
		"apikeys inside WithTx":     `func f(s *Service) { s.st.WithTx(nil, func(ctx context.Context) error { s.d.APIKeys.ListByUserID(ctx, 1, p, q); return nil }) }`,
		"users read inside WithTx":  `func f(s *Service) { s.st.WithTx(nil, func(ctx context.Context) error { s.d.Users.GetByID(ctx, 1); return nil }) }`,
		"named closure":             `func f(s *Service) { fn := func(ctx context.Context) error { s.d.Admin.DeleteUser(ctx, 1); return nil }; s.st.WithTx(nil, fn) }`,
		"helper method": `func (s *Service) helper(ctx context.Context) { s.d.RedeemCodes.Create(ctx, nil) }
func f(s *Service) { s.st.WithTx(nil, func(ctx context.Context) error { s.helper(ctx); return nil }) }`,
		"admin inside withMember": `func f(s *Service) { s.withMember(nil, a, 1, true, func(ctx context.Context, md *D) error { s.d.Admin.DeleteUser(ctx, 1); return nil }) }`,
	}
	for name, body := range bad {
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, "x.go", "package x\n"+body, 0)
		require.NoError(t, err, name)
		require.NotEmpty(t, findViolations(fset, f, "x.go", buildMethods(f)), name)
	}
	ok := map[string]struct{ file, body string }{
		"projector may write": {"projector.go", `func f(in *service.UpdateUserInput, s *Service) { in.Status = "x"; s.d.Admin.UpdateUser(nil, 1, in) }`},
		"purge may delete":    {"teams.go", `func (s *Service) purgeMember() { s.d.Admin.DeleteUser(nil, 1) }`},
		"tx-aware repository calls": {"x.go", `func (s *Service) createMembership() { s.st.WithTx(nil, func(c context.Context) error { s.d.Users.Create(c, nil); s.d.Users.AdjustBalance(c, 1, 2); s.helper(c); return nil }) }
func (s *Service) helper(c context.Context) { s.st.Foo(c) }`},
		"calls are fine":        {"x.go", `func (s *Service) g() { s.d.Users.GetByID(nil, 1); s.st.WithTx(nil, func(c context.Context) error { s.d.Users.AdjustBalance(c, 1, 2); return nil }) }`},
		"creation may create":   {"members.go", `func (s *Service) createMembership() { s.d.Users.Create(nil, nil) }`},
		"unrelated assignments": {"x.go", `func f(m *Member) { m.ID = 1; m.TeamID = 2 }`},
		"unrelated literal":     {"x.go", `func f() { _ = &domain.Member{Role: "r"} }`},
	}
	for name, c := range ok {
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, c.file, "package x\n"+c.body, 0)
		require.NoError(t, err, name)
		require.Empty(t, findViolations(fset, f, c.file, buildMethods(f)), name)
	}
}
