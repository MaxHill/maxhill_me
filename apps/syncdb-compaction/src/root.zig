//! By convention, root.zig is the root source file when making a package.
const std = @import("std");
const Io = std.Io;
const assert = std.debug.assert;

// TODO(max): These should probably be exported as capitalized to follow zig
// conventions
pub const crdt = @import("crdt.zig");
pub const crdt_pools = @import("crdt_pools.zig");
pub const lint = @import("lint.zig");
pub const o_auth = @import("o-auth/o-auth.zig");
pub const auth_callback_server = @import("o-auth/auth-callback-server.zig");
pub const databases = @import("databases.zig");
pub const db = @import("db.zig");

test {
    // Pull module tests into the package test binary.
    _ = lint;
    _ = crdt;
    _ = crdt_pools;
    _ = o_auth;
    _ = auth_callback_server;
    _ = databases;
    _ = db;
}
