//! By convention, root.zig is the root source file when making a package.
const std = @import("std");
const Io = std.Io;
const assert = std.debug.assert;

pub const crdt = @import("crdt.zig");
pub const crdt_pools = @import("crdt_pools.zig");
pub const lint = @import("lint.zig");
pub const auth = @import("auth/auth.zig");
pub const auth_callback_server = @import("auth/auth-callback-server.zig");
pub const databases = @import("databases.zig");
pub const sync = @import("sync.zig");
pub const sync_protocol = @import("sync_protocol.zig");
pub const TableState = @import("table_state.zig").TableState;

test {
    // Pull module tests into the package test binary.
    _ = lint;
    _ = crdt;
    _ = crdt_pools;
    _ = auth;
    _ = auth_callback_server;
    _ = databases;
    _ = sync;
    _ = sync_protocol;
    _ = @import("table_state.zig");
}
