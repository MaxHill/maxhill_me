const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const syncdb_compaction = @import("syncdb_compaction");
const o_auth = syncdb_compaction.o_auth;
const SyncDBHttpClient = syncdb_compaction.SyncDBHttpClient;
const DB = syncdb_compaction.db;

const KiB = stdx.KiB;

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

    var db_http_client = try SyncDBHttpClient.init(io, gpa, server_url);
    defer db_http_client.deinit();

    const config = o_auth.OAuth2Config.dev;

    const output_buffer = try gpa.alloc(u8, SyncDBHttpClient.output_buffer_size);
    const database_scratch_buffer = try gpa.alloc(u8, SyncDBHttpClient.scratch_buffer_min_size);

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
    db_http_client: *SyncDBHttpClient,
) !void {
    assert(output_buffer.len >= SyncDBHttpClient.output_buffer_size);
    assert(scratch_buffer.len >= SyncDBHttpClient.scratch_buffer_min_size);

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
    try write_database_list(database_list, stdout_writer);
    try stdout_writer.flush();
}

fn write_database_list(
    database_list: []const SyncDBHttpClient.DatabaseUsage,
    writer: *std.Io.Writer,
) !void {
    if (database_list.len == 0) {
        try writer.writeAll("No databases found.\n");
        return;
    }
    for (database_list) |entry| {
        assert(entry.tenantId.len > 0);
        assert(entry.dbName.len > 0);
        const label = if (entry.clients == 1) "client" else "clients";
        try writer.print("{s}\t{s}\t({d} {s})\n", .{
            entry.tenantId,
            entry.dbName,
            entry.clients,
            label,
        });
    }
}

test "write_database_list formats empty, singular, and plural rows" {
    var text_buffer: [1 * KiB]u8 = undefined;
    var empty_writer: std.Io.Writer = .fixed(&text_buffer);
    try write_database_list(&.{}, &empty_writer);
    try std.testing.expectEqualStrings("No databases found.\n", empty_writer.buffered());

    var list_writer: std.Io.Writer = .fixed(&text_buffer);
    try write_database_list(&.{
        .{ .tenantId = "team-1", .dbName = "golf", .clients = 2 },
        .{ .tenantId = "team-1", .dbName = "streaks", .clients = 1 },
    }, &list_writer);
    try std.testing.expectEqualStrings(
        "team-1\tgolf\t(2 clients)\nteam-1\tstreaks\t(1 client)\n",
        list_writer.buffered(),
    );
}
