package catalog

import (
	"context"

	"github.com/Wei-Shaw/sub2api/internal/pkg/pagination"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Upstream is what publication reads and writes upstream. Every write goes
// through upstream's own services (validation, cache invalidation, scheduler
// outbox), never through SQL into upstream tables. UpstreamServices is the
// production implementation.
type Upstream interface {
	GetAccount(ctx context.Context, id int64) (*service.Account, error)
	// UpdateAccount is only ever called with GroupIDs: the catalog writes an
	// account's group binding and nothing else of it.
	UpdateAccount(ctx context.Context, id int64, in *service.UpdateAccountInput) (*service.Account, error)

	// GetGroup answers service.ErrGroupNotFound for a missing (or soft-deleted) group.
	GetGroup(ctx context.Context, id int64) (*service.Group, error)
	// FindGroupByName returns the live group with exactly this name (nil, nil: none).
	FindGroupByName(ctx context.Context, name string) (*service.Group, error)
	CreateGroup(ctx context.Context, in *service.CreateGroupInput) (*service.Group, error)
	UpdateGroup(ctx context.Context, id int64, in *service.UpdateGroupInput) (*service.Group, error)

	ListCompositeRoutes(ctx context.Context, groupID int64) ([]service.CompositeModelRoute, error)
	CreateCompositeRoute(ctx context.Context, groupID int64, in service.CompositeRouteInput) (*service.CompositeModelRoute, error)
	UpdateCompositeRoute(ctx context.Context, groupID, routeID int64, in service.CompositeRouteInput) (*service.CompositeModelRoute, error)
	DeleteCompositeRoute(ctx context.Context, groupID, routeID int64) error

	// GetChannel answers service.ErrChannelNotFound for a missing channel.
	GetChannel(ctx context.Context, id int64) (*service.Channel, error)
	// FindChannelByName returns the channel with exactly this name (nil, nil: none).
	FindChannelByName(ctx context.Context, name string) (*service.Channel, error)
	CreateChannel(ctx context.Context, in *service.CreateChannelInput) (*service.Channel, error)
	UpdateChannel(ctx context.Context, id int64, in *service.UpdateChannelInput) (*service.Channel, error)
}

// UpstreamServices adapts upstream's admin and channel services to Upstream.
type UpstreamServices struct {
	Admin    service.AdminService
	Channels *service.ChannelService
}

var _ Upstream = UpstreamServices{}

func (u UpstreamServices) GetAccount(ctx context.Context, id int64) (*service.Account, error) {
	return u.Admin.GetAccount(ctx, id)
}

func (u UpstreamServices) UpdateAccount(ctx context.Context, id int64, in *service.UpdateAccountInput) (*service.Account, error) {
	return u.Admin.UpdateAccount(ctx, id, in)
}

func (u UpstreamServices) GetGroup(ctx context.Context, id int64) (*service.Group, error) {
	return u.Admin.GetGroup(ctx, id)
}

// FindGroupByName searches upstream's group list (name or description
// contains the text) and keeps the exact name match; group names are unique
// among live groups.
func (u UpstreamServices) FindGroupByName(ctx context.Context, name string) (*service.Group, error) {
	gs, _, err := u.Admin.ListGroups(ctx, 1, 100, "", "", name, nil, "", "")
	if err != nil {
		return nil, err
	}
	for i := range gs {
		if gs[i].Name == name {
			g := gs[i]
			return &g, nil
		}
	}
	return nil, nil
}

func (u UpstreamServices) CreateGroup(ctx context.Context, in *service.CreateGroupInput) (*service.Group, error) {
	return u.Admin.CreateGroup(ctx, in)
}

func (u UpstreamServices) UpdateGroup(ctx context.Context, id int64, in *service.UpdateGroupInput) (*service.Group, error) {
	return u.Admin.UpdateGroup(ctx, id, in)
}

func (u UpstreamServices) ListCompositeRoutes(ctx context.Context, groupID int64) ([]service.CompositeModelRoute, error) {
	return u.Admin.ListCompositeRoutes(ctx, groupID)
}

func (u UpstreamServices) CreateCompositeRoute(ctx context.Context, groupID int64, in service.CompositeRouteInput) (*service.CompositeModelRoute, error) {
	return u.Admin.CreateCompositeRoute(ctx, groupID, in)
}

func (u UpstreamServices) UpdateCompositeRoute(ctx context.Context, groupID, routeID int64, in service.CompositeRouteInput) (*service.CompositeModelRoute, error) {
	return u.Admin.UpdateCompositeRoute(ctx, groupID, routeID, in)
}

func (u UpstreamServices) DeleteCompositeRoute(ctx context.Context, groupID, routeID int64) error {
	return u.Admin.DeleteCompositeRoute(ctx, groupID, routeID)
}

func (u UpstreamServices) GetChannel(ctx context.Context, id int64) (*service.Channel, error) {
	return u.Channels.GetByID(ctx, id)
}

// FindChannelByName searches upstream's channel list and keeps the exact name
// match; channel names are unique (ChannelService.Create refuses a duplicate).
func (u UpstreamServices) FindChannelByName(ctx context.Context, name string) (*service.Channel, error) {
	chs, _, err := u.Channels.List(ctx, pagination.PaginationParams{Page: 1, PageSize: 100}, "", name)
	if err != nil {
		return nil, err
	}
	for i := range chs {
		if chs[i].Name == name {
			// The listing leaves out pricing and bindings: read the channel itself.
			return u.Channels.GetByID(ctx, chs[i].ID)
		}
	}
	return nil, nil
}

func (u UpstreamServices) CreateChannel(ctx context.Context, in *service.CreateChannelInput) (*service.Channel, error) {
	return u.Channels.Create(ctx, in)
}

func (u UpstreamServices) UpdateChannel(ctx context.Context, id int64, in *service.UpdateChannelInput) (*service.Channel, error) {
	return u.Channels.Update(ctx, id, in)
}
