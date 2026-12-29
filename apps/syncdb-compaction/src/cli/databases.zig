const std = @import("std");
const assert = std.debug.assert;
const syncdb_compaction = @import("syncdb_compaction");
const o_auth = syncdb_compaction.o_auth;
const databases = syncdb_compaction.databases;
const DB = syncdb_compaction.db;

pub fn list(
    io: std.Io,
    gpa: std.mem.Allocator,
    // TODO(max): the args struct is defined multiple times
    server_url: []const u8,
    environ_map: *std.process.Environ.Map,
) !void {
    const db = try DB.init(gpa, environ_map);
    defer db.deinit();

    // TODO(max): Make the config dynamic based on environment
    const config = o_auth.OAuth2Config.dev;

    const output_buffer = try gpa.alloc(
        u8,
        databases.output_buffer_size,
    );
    const database_scratch_buffer = try gpa.alloc(
        u8,
        databases.scratch_buffer_min_size,
    );

    try do_list(
        io,
        db,
        config,
        server_url,
        output_buffer,
        database_scratch_buffer,
    );
}

fn do_list(
    io: std.Io,
    db: anytype,
    config: o_auth.OAuth2Config,
    server_url: []const u8,
    output_buffer: []u8,
    scratch_buffer: []u8,
) !void {
    assert(server_url.len > 0);
    assert(output_buffer.len >= databases.output_buffer_size);
    assert(scratch_buffer.len >= databases.scratch_buffer_min_size);

    var token_buffer: [o_auth.token_buffer_size]u8 = undefined;
    const token = o_auth.acquire_token(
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

    const database_list = databases.fetch_databases(
        io,
        server_url,
        token.access_token,
        output_buffer,
        scratch_buffer,
    ) catch |failure| {
        std.debug.print("Error fetching databases: {any}\n", .{failure});
        return failure;
    };

    var stdout_buffer: [1024]u8 = undefined;
    var stdout_file_writer: std.Io.File.Writer = .init(.stdout(), io, &stdout_buffer);
    const stdout_writer = &stdout_file_writer.interface;
    try databases.write_database_list(database_list, stdout_writer);
    try stdout_writer.flush();
}
