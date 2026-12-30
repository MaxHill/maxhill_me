const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const auth = @import("o-auth/o-auth.zig");

const KiB = stdx.KiB;

pub const default_server_url = "http://localhost:3001";
pub const url_buffer_size = 4 * KiB;
pub const response_limit_bytes = 64 * KiB;
pub const output_buffer_size = 64 * KiB;
pub const scratch_buffer_min_size = 128 * KiB;

pub const DatabaseUsage = struct {
    tenantId: []const u8,
    dbName: []const u8,
    clients: u64,
};

const DatabaseListResponse = struct {
    databases: []const DatabaseUsage,
};

pub fn write_databases_url(
    server_url: []const u8,
    writer: *std.Io.Writer,
) !void {
    assert(server_url.len > 0);
    var end: usize = server_url.len;
    while (end > 0 and server_url[end - 1] == '/') : (end -= 1) {}
    if (end == 0) return error.InvalidServerUrl;
    assert(end <= server_url.len);
    try writer.writeAll(server_url[0..end]);
    try writer.writeAll("/databases");
}

pub fn parse_databases_response(
    body: []const u8,
    allocator: std.mem.Allocator,
) ![]const DatabaseUsage {
    if (body.len == 0) return error.EmptyResponse;
    if (body.len > response_limit_bytes) return error.ResponseTooLarge;
    const parsed = try std.json.parseFromSliceLeaky(
        DatabaseListResponse,
        allocator,
        body,
        .{
            .allocate = .alloc_always,
            .ignore_unknown_fields = true,
        },
    );
    for (parsed.databases) |entry| {
        if (entry.tenantId.len == 0 or entry.dbName.len == 0) {
            return error.InvalidDatabaseEntry;
        }
        assert(entry.tenantId.len > 0);
        assert(entry.dbName.len > 0);
    }
    return parsed.databases;
}

pub fn fetch_databases(
    io: std.Io,
    server_url: []const u8,
    access_token: []const u8,
    output_buffer: []u8,
    scratch_buffer: []u8,
) ![]const DatabaseUsage {
    assert(server_url.len > 0);
    assert(access_token.len > 0);
    assert(output_buffer.len >= output_buffer_size);
    assert(scratch_buffer.len >= scratch_buffer_min_size);

    var output_allocator = std.heap.FixedBufferAllocator.init(output_buffer);
    var scratch_allocator = std.heap.FixedBufferAllocator.init(scratch_buffer);

    var client = std.http.Client{
        .allocator = scratch_allocator.allocator(),
        .io = io,
    };
    defer client.deinit();

    var url_buffer: [url_buffer_size]u8 = undefined;
    var url_writer: std.Io.Writer = .fixed(&url_buffer);
    try write_databases_url(server_url, &url_writer);
    const databases_endpoint = try std.Uri.parse(url_writer.buffered());

    var authorization_buffer: [auth.bearer_max_size]u8 = undefined;
    var authorization_writer: std.Io.Writer = .fixed(&authorization_buffer);
    try auth.write_bearer_value(access_token, &authorization_writer);
    const authorization: []const u8 = authorization_writer.buffered();
    assert(authorization_writer.end > 0);

    // const authorization = try std.fmt.allocPrint(
    //     scratch_allocator.allocator(),
    //     "Bearer {s}",
    //     .{access_token},
    // );
    // defer scratch_allocator.allocator().free(authorization);

    var request = try client.request(
        .GET,
        databases_endpoint,
        .{ .headers = .{ .authorization = .{ .override = authorization } } },
    );
    defer request.deinit();

    try request.sendBodiless();

    var redirect_buffer: [1 * KiB]u8 = undefined;
    var response = try request.receiveHead(&redirect_buffer);

    const received_body = try response.reader(&.{}).allocRemaining(
        scratch_allocator.allocator(),
        .limited(response_limit_bytes),
    );

    if (response.head.status != .ok) {
        std.debug.print("Request to /databases failed: {d}\n{s}\n", .{
            @backingInt(response.head.status),
            received_body,
        });
        return error.StatusNotOk;
    }

    return try parse_databases_response(received_body, output_allocator.allocator());
}

pub fn write_database_list(
    database_list: []const DatabaseUsage,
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

test "write_databases_url trims trailing slashes" {
    var url_buffer: [url_buffer_size]u8 = undefined;
    var writer: std.Io.Writer = .fixed(&url_buffer);
    try write_databases_url("http://localhost:3001///", &writer);
    try std.testing.expectEqualStrings("http://localhost:3001/databases", writer.buffered());

    var plain_writer: std.Io.Writer = .fixed(&url_buffer);
    try write_databases_url("https://sync.maxhill.me", &plain_writer);
    try std.testing.expectEqualStrings("https://sync.maxhill.me/databases", plain_writer.buffered());

    var invalid_writer: std.Io.Writer = .fixed(&url_buffer);
    try std.testing.expectError(error.InvalidServerUrl, write_databases_url("///", &invalid_writer));
}

test "parse_databases_response parses entries and rejects invalid payloads" {
    var storage: [4 * KiB]u8 = undefined;
    var storage_allocator = std.heap.FixedBufferAllocator.init(&storage);
    const parsed = try parse_databases_response(
        \\{"databases":[{"tenantId":"team-1","dbName":"golf","clients":2,"extra":true}]}
    ,
        storage_allocator.allocator(),
    );
    try std.testing.expectEqual(@as(usize, 1), parsed.len);
    try std.testing.expectEqualStrings("team-1", parsed[0].tenantId);
    try std.testing.expectEqualStrings("golf", parsed[0].dbName);
    try std.testing.expectEqual(@as(u64, 2), parsed[0].clients);

    const empty = try parse_databases_response(
        \\{"databases":[]}
    ,
        storage_allocator.allocator(),
    );
    try std.testing.expectEqual(@as(usize, 0), empty.len);

    try std.testing.expectError(
        error.EmptyResponse,
        parse_databases_response("", storage_allocator.allocator()),
    );
    try std.testing.expectError(
        error.InvalidDatabaseEntry,
        parse_databases_response(
            \\{"databases":[{"tenantId":"","dbName":"golf","clients":1}]}
        ,
            storage_allocator.allocator(),
        ),
    );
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
