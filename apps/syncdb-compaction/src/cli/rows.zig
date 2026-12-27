const std = @import("std");
const assert = std.debug.assert;
const syncdb_compaction = @import("syncdb_compaction");
const auth = syncdb_compaction.auth;
const sync = syncdb_compaction.sync;

pub fn rows_main(
    io: std.Io,
    db: anytype,
    config: auth.OAuth2Config,
    secure_rand: std.Random,
    server_url: []const u8,
    tenant_id: []const u8,
    db_name: []const u8,
    table_name: []const u8,
    allocator: std.mem.Allocator,
    scratch_buffer: []u8,
) !void {
    assert(server_url.len > 0);
    assert(tenant_id.len > 0);
    assert(db_name.len > 0);
    assert(table_name.len > 0);
    assert(scratch_buffer.len >= auth.scratch_buffer_min_size);

    var token_buffer: [auth.token_buffer_size]u8 = undefined;
    const token = auth.acquire_token(
        io,
        db,
        config,
        &token_buffer,
        scratch_buffer,
    ) catch |failure| {
        std.debug.print("Error fetching token: {any}\n", .{failure});
        return failure;
    } orelse {
        std.debug.print("Not logged in\n", .{});
        return;
    };

    var table_state = sync.sync_table(
        io,
        secure_rand,
        server_url,
        token.access_token,
        tenant_id,
        db_name,
        table_name,
        allocator,
    ) catch |failure| {
        std.debug.print("Error syncing database: {any}\n", .{failure});
        return failure;
    };
    defer table_state.deinit();

    var stdout_buffer: [1024]u8 = undefined;
    var stdout_file_writer: std.Io.File.Writer = .init(.stdout(), io, &stdout_buffer);
    const stdout_writer = &stdout_file_writer.interface;
    try sync.write_table_rows(table_state.rows.items, stdout_writer);
    try stdout_writer.flush();
}
