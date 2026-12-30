const std = @import("std");
const assert = std.debug.assert;
const syncdb_compaction = @import("syncdb_compaction");
const o_auth = syncdb_compaction.o_auth;
const databases = syncdb_compaction.databases;
const DB = syncdb_compaction.db;

pub fn list(
    io: std.Io,
    gpa: std.mem.Allocator,
    environ_map: *std.process.Environ.Map,
    server_url: []const u8,
) !void {
    // TODO(max): server_url is user supplied, handle it in normal error
    // flow instead of crashing.
    assert(server_url.len > 10);
    assert(std.mem.startsWith(u8, server_url, "http://") or
        std.mem.startsWith(u8, server_url, "https://"));

    const db = try DB.init(gpa, environ_map);
    defer db.deinit();

    var db_http_client = try databases.SyncDBHttpClient.init(io, gpa, server_url);

    const config = o_auth.OAuth2Config.dev;

    const output_buffer = try gpa.alloc(u8, databases.output_buffer_size);
    const database_scratch_buffer = try gpa.alloc(u8, databases.scratch_buffer_min_size);

    try do_list(
        io,
        db,
        config,
        output_buffer,
        database_scratch_buffer,
        &db_http_client,
    );
}

fn do_list(
    io: std.Io,
    db: anytype,
    config: o_auth.OAuth2Config,
    output_buffer: []u8,
    scratch_buffer: []u8,
    db_http_client: *databases.SyncDBHttpClient,
) !void {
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

    const database_list = db_http_client.fetch_databases(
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
