//! By convention, root.zig is the root source file when making a package.
const std = @import("std");
const Io = std.Io;
const assert = std.debug.assert;

pub const cli_auth = @import("auth/cli.zig");
pub const crdt = @import("crdt.zig");
pub const crdt_pools = @import("crdt_pools.zig");
pub const lint = @import("lint.zig");
pub const cli = @import("auth/cli.zig");
pub const auth_callback_server = @import("auth/auth-callback-server.zig");

test {
    // Pull module tests into the package test binary.
    _ = lint;
    _ = crdt;
    _ = crdt_pools;
    _ = cli;
    _ = auth_callback_server;
}
