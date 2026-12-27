//! HTTP transport and pagination for a read-only table sync.
const std = @import("std");
const assert = std.debug.assert;
const KiB = @import("stdx").KiB;
const crdt = @import("crdt.zig");
const protocol = @import("sync_protocol.zig");
const TableState = @import("table_state.zig").TableState;

pub const default_server_url = "http://localhost:3001";
const url_buffer_size = 4 * KiB;

pub const Options = struct {
    server_url: []const u8 = default_server_url,
    tenant_id: []const u8,
    db_name: []const u8,
    table_name: []const u8,
};

pub fn sync_table(
    io: std.Io,
    gpa: std.mem.Allocator,
    secure_rand: std.Random,
    access_token: []const u8,
    options: Options,
) !TableState {
    assert(options.server_url.len > 0);
    assert(access_token.len > 0);
    assert(options.tenant_id.len > 0);
    assert(options.db_name.len > 0);
    assert(options.table_name.len > 0);

    const client_id = generate_client_id(secure_rand);
    var table_state = try TableState.init(gpa, .{ .table_name = options.table_name });
    errdefer table_state.deinit();

    var last_seen_server_version: i64 = -1;
    while (true) {
        var scratch = std.heap.ArenaAllocator.init(gpa);
        defer scratch.deinit();
        const arena = scratch.allocator();
        var request_writer: std.Io.Writer.Allocating = .init(arena);
        try protocol.write_empty_request(&request_writer.writer, .{
            .tenant_id = options.tenant_id,
            .db_name = options.db_name,
            .client_id = &client_id,
            .last_seen_server_version = last_seen_server_version,
        });
        const body = try fetch_sync_page(
            io,
            arena,
            options.server_url,
            access_token,
            request_writer.written(),
        );
        const response = try protocol.parse_response(arena, body, .{
            .client_id = &client_id,
            .base_server_version = last_seen_server_version,
            .tenant_id = options.tenant_id,
        });
        for (response.operations) |operation| try table_state.apply_operation_json(operation);
        if (response.operations.len < protocol.sync_page_limit) break;
        last_seen_server_version = response.latestServerVersion;
    }
    return table_state;
}

fn generate_client_id(secure_rand: std.Random) [36]u8 {
    var client_id_bytes: crdt.ClientId.Bytes = undefined;
    secure_rand.bytes(&client_id_bytes);
    // Mark as RFC 4122 UUIDv4 so client ids are valid and non-zero.
    client_id_bytes[6] = (client_id_bytes[6] & 0x0f) | 0x40;
    client_id_bytes[8] = (client_id_bytes[8] & 0x3f) | 0x80;
    assert(!std.mem.allEqual(u8, &client_id_bytes, 0));
    const result = crdt.ClientId.to_string(client_id_bytes);
    assert(result.len == 36);
    return result;
}

fn write_sync_url(server_url: []const u8, writer: *std.Io.Writer) !void {
    assert(server_url.len > 0);
    var end: usize = server_url.len;
    while (end > 0 and server_url[end - 1] == '/') : (end -= 1) {}
    if (end == 0) return error.InvalidServerUrl;
    assert(end <= server_url.len);
    try writer.writeAll(server_url[0..end]);
    try writer.writeAll("/v4/sync");
}

fn fetch_sync_page(
    io: std.Io,
    arena: std.mem.Allocator,
    server_url: []const u8,
    access_token: []const u8,
    request_body: []u8,
) ![]const u8 {
    assert(server_url.len > 0);
    assert(access_token.len > 0);
    assert(request_body.len > 0);

    var client = std.http.Client{ .allocator = arena, .io = io };
    defer client.deinit();

    var url_buffer: [url_buffer_size]u8 = undefined;
    var url_writer: std.Io.Writer = .fixed(&url_buffer);
    try write_sync_url(server_url, &url_writer);
    const sync_endpoint = try std.Uri.parse(url_writer.buffered());

    const authorization = try std.fmt.allocPrint(arena, "Bearer {s}", .{access_token});
    defer arena.free(authorization);
    var request = try client.request(.POST, sync_endpoint, .{
        .extra_headers = &.{.{ .name = "Content-Type", .value = "application/json" }},
        .headers = .{ .authorization = .{ .override = authorization } },
    });
    defer request.deinit();

    request.transfer_encoding = .{ .content_length = request_body.len };
    try request.sendBodyComplete(request_body);

    var redirect_buffer: [KiB]u8 = undefined;
    var response = try request.receiveHead(&redirect_buffer);
    const received_body = try response.reader(&.{}).allocRemaining(
        arena,
        .limited(protocol.response_limit_bytes),
    );
    errdefer arena.free(received_body);
    assert(received_body.len <= protocol.response_limit_bytes);

    if (response.head.status != .ok) {
        std.debug.print("Request to /v4/sync failed: {d}\n{s}\n", .{
            @backingInt(response.head.status),
            received_body,
        });
        return error.StatusNotOk;
    }
    return received_body;
}

test "write_sync_url trims trailing slashes" {
    var url_buffer: [url_buffer_size]u8 = undefined;
    var writer: std.Io.Writer = .fixed(&url_buffer);
    try write_sync_url("http://localhost:3001///", &writer);
    try std.testing.expectEqualStrings("http://localhost:3001/v4/sync", writer.buffered());

    var invalid_writer: std.Io.Writer = .fixed(&url_buffer);
    try std.testing.expectError(error.InvalidServerUrl, write_sync_url("///", &invalid_writer));
}
