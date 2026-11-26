package catalog

import (
	"context"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Upstream is what publication reads and writes upstream. Every write goes
// through upstream's own services (validation, cache invalidation, scheduler
// outbox), never through SQL into upstream tables. UpstreamServices is the
// production implementation.
type Upstream interface {
	GetAccount(ctx context.Context, id int64) (*service.Account, error)
	UpdateAccount(ctx context.Context, id int64, in *service.UpdateAccountInput) (*service.Account, error)
	UpdateAccountExtra(ctx context.Context, id int64, updates map[string]any) error

	GetGroup(ctx context.Context, id int64) (*service.Group, error)
	CreateGroup(ctx context.Context, in *service.CreateGroupInput) (*service.Group, error)
	UpdateGroup(ctx context.Context, id int64, in *service.UpdateGroupInput) (*service.Group, error)

	ListCompositeRoutes(ctx context.Context, groupID int64) ([]service.CompositeModelRoute, error)
	CreateCompositeRoute(ctx context.Context, groupID int64, in service.CompositeRouteInput) (*service.CompositeModelRoute, error)
	UpdateCompositeRoute(ctx context.Context, groupID, routeID int64, in service.CompositeRouteInput) (*service.CompositeModelRoute, error)
	DeleteCompositeRoute(ctx context.Context, groupID, routeID int64) error

	GetChannel(ctx context.Context, id int64) (*service.Channel, error)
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

func (u UpstreamServices) UpdateAccountExtra(ctx context.Context, id int64, updates map[string]any) error {
	return u.Admin.UpdateAccountExtra(ctx, id, updates)
}

func (u UpstreamServices) GetGroup(ctx context.Context, id int64) (*service.Group, error) {
	return u.Admin.GetGroup(ctx, id)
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

func (u UpstreamServices) CreateChannel(ctx context.Context, in *service.CreateChannelInput) (*service.Channel, error) {
	return u.Channels.Create(ctx, in)
}

func (u UpstreamServices) UpdateChannel(ctx context.Context, id int64, in *service.UpdateChannelInput) (*service.Channel, error) {
	return u.Channels.Update(ctx, id, in)
}
