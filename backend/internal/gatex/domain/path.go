package domain

import (
	"fmt"
	"strconv"
	"strings"
)

// Team paths are materialised id chains with a trailing slash: "/1/7/12/".
// The trailing slash makes prefix matching exact: "/1/" never matches "/12/".

// ValidatePath reports whether p is a well-formed path.
func ValidatePath(p string) error {
	if len(p) < 3 || p[0] != '/' || p[len(p)-1] != '/' {
		return fmt.Errorf("%w: %q", ErrInvalidPath, p)
	}
	for _, seg := range strings.Split(p[1:len(p)-1], "/") {
		if seg == "" || seg[0] == '0' {
			return fmt.Errorf("%w: %q", ErrInvalidPath, p)
		}
		for i := 0; i < len(seg); i++ {
			if seg[i] < '0' || seg[i] > '9' {
				return fmt.Errorf("%w: %q", ErrInvalidPath, p)
			}
		}
	}
	return nil
}

// RootPath is the path of a root team with the given id.
func RootPath(id int64) string { return "/" + strconv.FormatInt(id, 10) + "/" }

// ChildPath is the path of team id under parentPath.
func ChildPath(parentPath string, id int64) string {
	return parentPath + strconv.FormatInt(id, 10) + "/"
}

// PathDepth is the depth encoded by a path (root = 0), or -1 if invalid.
func PathDepth(p string) int {
	if ValidatePath(p) != nil {
		return -1
	}
	return strings.Count(p, "/") - 2
}

// PathIDs returns the ancestor ids (root first, self last).
func PathIDs(p string) ([]int64, error) {
	if err := ValidatePath(p); err != nil {
		return nil, err
	}
	segs := strings.Split(p[1:len(p)-1], "/")
	ids := make([]int64, len(segs))
	for i, s := range segs {
		v, err := strconv.ParseInt(s, 10, 64)
		if err != nil {
			return nil, fmt.Errorf("%w: %q", ErrInvalidPath, p)
		}
		ids[i] = v
	}
	return ids, nil
}

// InScope reports whether targetPath is scopePath itself or a descendant.
// Invalid paths are never in scope.
func InScope(scopePath, targetPath string) bool {
	if ValidatePath(scopePath) != nil || ValidatePath(targetPath) != nil {
		return false
	}
	return strings.HasPrefix(targetPath, scopePath)
}

// IsStrictDescendant reports whether targetPath is below scopePath (not equal).
func IsStrictDescendant(scopePath, targetPath string) bool {
	return targetPath != scopePath && InScope(scopePath, targetPath)
}

// RebasePath rewrites p, which must be under oldPrefix, to sit under newPrefix.
func RebasePath(p, oldPrefix, newPrefix string) (string, error) {
	if !InScope(oldPrefix, p) || ValidatePath(newPrefix) != nil {
		return "", fmt.Errorf("%w: rebase %q from %q to %q", ErrInvalidPath, p, oldPrefix, newPrefix)
	}
	return newPrefix + p[len(oldPrefix):], nil
}
