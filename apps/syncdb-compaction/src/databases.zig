const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const auth = @import("o-auth/o-auth.zig");

const KiB = stdx.KiB;

// TODO(max): The server_url should be pulled out into a shared config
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

// TODO(max): Make this it's own module and remove this file
pub const SyncDBHttpClient = struct {
    server_base_url: []u8,
    http_client: std.http.Client,

    // TODO(max): Use the default_server_url if server_base_url is not provided
    pub fn init(io: std.Io, gpa: std.mem.Allocator, server_base_url: []const u8) !@This() {
        assert(server_base_url.len > 10);
        assert(std.mem.startsWith(u8, server_base_url, "http://") or
            std.mem.startsWith(u8, server_base_url, "https://"));

        return .{
            .http_client = .{ .allocator = gpa, .io = io },
            .server_base_url = try gpa.dupe(u8, server_base_url),
        };
    }
    pub fn deinit(self: *@This()) void {
        const gpa = self.http_client.allocator;
        self.http_client.deinit();
        gpa.free(self.server_base_url);
        self.* = undefined;
    }

    pub fn fetch_databases(
        self: *@This(),
        access_token: []const u8,
        output_buffer: []u8,
        scratch_buffer: []u8,
    ) ![]const DatabaseUsage {
        assert(output_buffer.len >= output_buffer_size);
        assert(scratch_buffer.len >= scratch_buffer_min_size);

        var output_allocator = std.heap.FixedBufferAllocator.init(output_buffer);
        var scratch_allocator = std.heap.FixedBufferAllocator.init(scratch_buffer);

        var url_buffer: [url_buffer_size]u8 = undefined;
        const databases_endpoint = try self.write_endpoint_url("/databases", &url_buffer);

        var authorization_buffer: [auth.bearer_max_size]u8 = undefined;
        const authorization_header_value = try auth.write_bearer_value(access_token, &authorization_buffer);

        var request = try self.http_client.request(
            .GET,
            databases_endpoint,
            .{ .headers = .{
                .authorization = .{ .override = authorization_header_value },
            } },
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

        return try self.parse_databases_response(received_body, output_allocator.allocator());
    }

    fn write_endpoint_url(
        self: @This(),
        endpoint: []const u8,
        url_buffer: []u8,
    ) !std.Uri {
        assert(endpoint.len > 0);
        assert(std.mem.startsWith(u8, endpoint, "/"));
        assert(self.server_base_url.len > 0);
        var writer: std.Io.Writer = .fixed(url_buffer);

        var end: usize = self.server_base_url.len;
        while (end > 0 and self.server_base_url[end - 1] == '/') : (end -= 1) {}
        if (end == 0) return error.InvalidServerUrl;
        assert(end <= self.server_base_url.len);

        try writer.writeAll(self.server_base_url[0..end]);
        try writer.writeAll(endpoint);

        return try std.Uri.parse(writer.buffered());
    }

    fn parse_databases_response(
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

    // TODO: move this function into cli/database.zig
    fn write_database_list(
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
};
