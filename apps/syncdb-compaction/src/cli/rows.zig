const std = @import("std");
const assert = std.debug.assert;
const syncdb_compaction = @import("syncdb_compaction");
const auth = syncdb_compaction.auth;
const sync = syncdb_compaction.sync;

pub fn rows_main(
    io: std.Io,
    gpa: std.mem.Allocator,
    db: anytype,
    config: auth.OAuth2Config,
    secure_rand: std.Random,
    scratch_buffer: []u8,
    options: sync.Options,
) !void {
    assert(options.server_url.len > 0);
    assert(options.tenant_id.len > 0);
    assert(options.db_name.len > 0);
    assert(options.table_name.len > 0);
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
        gpa,
        secure_rand,
        token.access_token,
        options,
    ) catch |failure| {
        std.debug.print("Error syncing database: {any}\n", .{failure});
        return failure;
    };
    defer table_state.deinit();

    var stdout_buffer: [1024]u8 = undefined;
    var stdout_file_writer: std.Io.File.Writer = .init(.stdout(), io, &stdout_buffer);
    const stdout_writer = &stdout_file_writer.interface;
    try table_state.write_rows(stdout_writer);
    try stdout_writer.flush();
}
