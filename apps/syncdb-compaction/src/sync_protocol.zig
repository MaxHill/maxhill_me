const std = @import("std");
const assert = std.debug.assert;

pub const Response = struct {
    wireVersion: ?u32 = null,
    tenantId: ?[]const u8 = null,
    scopeHash: ?[]const u8 = null,
    protocolVersion: u32,
    clientId: []const u8,
    baseServerVersion: i64,
    latestServerVersion: i64,
    lastMutationID: i64,
    operations: []std.json.Value,
    responseHash: []const u8,
};

pub fn write_json_string(writer: *std.Io.Writer, text: []const u8) !void {
    assert(text.len <= 16 * 1024 * 1024);
    try writer.writeByte('"');
    for (text) |character| {
        switch (character) {
            '"' => try writer.writeAll("\\\""),
            '\\' => try writer.writeAll("\\\\"),
            '\n' => try writer.writeAll("\\n"),
            '\r' => try writer.writeAll("\\r"),
            '\t' => try writer.writeAll("\\t"),
            0x08 => try writer.writeAll("\\b"),
            0x0c => try writer.writeAll("\\f"),
            0x00...0x07, 0x0b, 0x0e...0x1f => try writer.print("\\u00{x:0>2}", .{character}),
            else => try writer.writeByte(character),
        }
    }
    try writer.writeByte('"');
}

fn sorted_keys(allocator: std.mem.Allocator, object: std.json.ObjectMap) ![][]const u8 {
    const keys = try allocator.dupe([]const u8, object.keys());
    std.mem.sort([]const u8, keys, {}, struct {
        fn less_than(_: void, left: []const u8, right: []const u8) bool {
            return std.mem.order(u8, left, right) == .lt;
        }
    }.less_than);
    assert(keys.len == object.count());
    for (keys, 0..) |key, index| {
        assert(object.contains(key));
        if (index > 0) assert(std.mem.order(u8, keys[index - 1], key) == .lt);
    }
    return keys;
}

fn write_canonical_json(allocator: std.mem.Allocator, writer: *std.Io.Writer, value: std.json.Value) anyerror!void {
    switch (value) {
        .null => try writer.writeAll("[\"null\"]"),
        .bool => |flag| try writer.print("[\"bool\",{s}]", .{if (flag) "true" else "false"}),
        .string => |text| {
            try writer.writeAll("[\"string\",");
            try write_json_string(writer, text);
            try writer.writeByte(']');
        },
        .integer, .float, .number_string => {
            const number: f64 = switch (value) {
                .integer => |number| @floatFromInt(number),
                .float => |floating| floating,
                .number_string => |text| try std.fmt.parseFloat(f64, text),
                else => unreachable,
            };
            if (!std.math.isFinite(number)) return error.InvalidNumber;
            assert(std.math.isFinite(number));
            const bits: u64 = @bitCast(if (number == 0) @as(f64, 0) else number);
            assert(number != 0 or bits == 0);
            try writer.print("[\"number\",\"{x:0>16}\"]", .{bits});
        },
        .array => |array| {
            try writer.writeAll("[\"array\",[");
            for (array.items, 0..) |item, index| {
                if (index > 0) try writer.writeByte(',');
                try write_canonical_json(allocator, writer, item);
            }
            try writer.writeAll("]]");
        },
        .object => |object| {
            const keys = try sorted_keys(allocator, object);
            defer allocator.free(keys);
            try writer.writeAll("[\"object\",[");
            for (keys, 0..) |key, index| {
                if (index > 0) try writer.writeByte(',');
                try writer.writeByte('[');
                try write_json_string(writer, key);
                try writer.writeByte(',');
                try write_canonical_json(allocator, writer, object.get(key).?);
                try writer.writeByte(']');
            }
            try writer.writeAll("]]");
        },
    }
}

fn field(object: std.json.ObjectMap, key: []const u8) !std.json.Value {
    assert(key.len > 0);
    return object.get(key) orelse error.InvalidSyncResponse;
}

fn integer(value: std.json.Value) !i64 {
    const result = switch (value) {
        .integer => |number| number,
        .number_string => |text| try std.fmt.parseInt(i64, text, 10),
        else => return error.InvalidSyncResponse,
    };
    if (result < 0 or result > 9_007_199_254_740_991) return error.InvalidSyncResponse;
    assert(result >= 0);
    assert(result <= 9_007_199_254_740_991);
    return result;
}

fn write_operation_hash_parts(allocator: std.mem.Allocator, writer: *std.Io.Writer, value: std.json.Value) !void {
    if (value != .object) return error.InvalidSyncResponse;
    const object = value.object;
    const kind = try field(object, "type");
    const table = try field(object, "tableName");
    const key = try field(object, "rowKey");
    const dot = try field(object, "dot");
    if (kind != .string or table != .string or key != .string or dot != .object) return error.InvalidSyncResponse;
    const client = try field(dot.object, "clientId");
    if (client != .string) return error.InvalidSyncResponse;
    const version = try integer(try field(dot.object, "version"));
    assert(version >= 0);
    try writer.print("|{s}|{s}|{s}|{s}|{d}|null|", .{ kind.string, table.string, key.string, client.string, version });
    if (std.mem.eql(u8, kind.string, "setRow")) {
        try write_canonical_json(allocator, writer, try field(object, "fields"));
    } else if (std.mem.eql(u8, kind.string, "checkpointRow")) {
        var state: std.json.ObjectMap = .{};
        defer state.deinit(allocator);
        try state.put(allocator, "fields", try field(object, "fields"));
        if (object.get("tombstone")) |tombstone| {
            if (tombstone != .null) try state.put(allocator, "tombstone", tombstone);
        }
        try write_canonical_json(allocator, writer, .{ .object = state });
        try writer.print("|{d}", .{try integer(try field(object, "checkpointSeenServerVersion"))});
    } else if (std.mem.eql(u8, kind.string, "removeRow")) {
        try writer.writeAll("null");
        const vector = try field(object, "versionVector");
        if (vector != .object) return error.InvalidSyncResponse;
        const keys = try sorted_keys(allocator, vector.object);
        defer allocator.free(keys);
        assert(keys.len == vector.object.count());
        for (keys) |client_id| {
            try writer.print("|{s}|{d}", .{ client_id, try integer(vector.object.get(client_id).?) });
        }
    } else return error.InvalidSyncResponse;
    try writer.print("|{d}", .{try integer(try field(object, "serverVersion"))});
}

pub fn parse_response(
    allocator: std.mem.Allocator,
    body: []const u8,
    client_id: []const u8,
    base_server_version: i64,
    tenant_id: ?[]const u8,
) !Response {
    assert(client_id.len > 0);
    assert(base_server_version >= -1);
    const response = try std.json.parseFromSliceLeaky(Response, allocator, body, .{ .parse_numbers = false, .ignore_unknown_fields = true });
    if (response.protocolVersion != 3 or !std.mem.eql(u8, response.clientId, client_id) or
        response.baseServerVersion != base_server_version or response.latestServerVersion < base_server_version or
        response.latestServerVersion > 9_007_199_254_740_991 or response.lastMutationID < 0 or
        response.lastMutationID > 9_007_199_254_740_991 or
        (response.operations.len > 0 and response.latestServerVersion == base_server_version)) return error.InvalidSyncResponse;
    if (tenant_id) |tenant| {
        if (response.wireVersion != 4 or response.tenantId == null or !std.mem.eql(u8, response.tenantId.?, tenant)) return error.InvalidSyncResponse;
        const scope_payload = try std.fmt.allocPrint(allocator, "{s}|{s}", .{ tenant, response.responseHash });
        defer allocator.free(scope_payload);
        var scope_digest: [32]u8 = undefined;
        std.crypto.hash.sha2.Sha256.hash(scope_payload, &scope_digest, .{});
        const expected_scope = std.fmt.bytesToHex(scope_digest, .lower);
        if (response.scopeHash == null or !std.mem.eql(u8, response.scopeHash.?, &expected_scope)) return error.ResponseIntegrityFailed;
    }
    var payload: std.Io.Writer.Allocating = .init(allocator);
    defer payload.deinit();
    try payload.writer.print("3|{s}|{d}|{d}|{d}", .{ client_id, base_server_version, response.latestServerVersion, response.lastMutationID });
    for (response.operations) |operation| try write_operation_hash_parts(allocator, &payload.writer, operation);
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(payload.written(), &digest, .{});
    const expected_hash = std.fmt.bytesToHex(digest, .lower);
    if (!std.mem.eql(u8, response.responseHash, &expected_hash)) return error.ResponseIntegrityFailed;
    assert(response.responseHash.len == 64);
    assert(response.baseServerVersion == base_server_version);
    assert(response.latestServerVersion >= response.baseServerVersion);
    return response;
}

test "response validation matches the server checkpoint fixture" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const body =
        \\{"protocolVersion":3,"clientId":"reader","baseServerVersion":0,"latestServerVersion":9,"lastMutationID":4,"operations":[{"type":"checkpointRow","tableName":"todos","rowKey":"r1","dot":{"clientId":"checkpoint:todos:r1","version":9},"checkpointSeenServerVersion":8,"fields":{"title":{"value":"Hi","dot":{"clientId":"client-1","version":3}},"numbers":{"value":[0.000001,1e-7,1e20],"dot":{"clientId":"client-1","version":3}}},"tombstone":{"dot":{"clientId":"deleter","version":3},"versionVector":{"client-1":2}},"serverVersion":9}],"responseHash":"87dc05ab1b0b1a0b28433266924ea61c89870c5a496cf402ce7fe9795a7b462f"}
    ;
    const response = try parse_response(arena.allocator(), body, "reader", 0, null);
    try std.testing.expectEqual(@as(usize, 1), response.operations.len);
    const corrupt = try arena.allocator().dupe(u8, body);
    corrupt[corrupt.len - 3] = '0';
    try std.testing.expectError(error.ResponseIntegrityFailed, parse_response(arena.allocator(), corrupt, "reader", 0, null));
}

test "v4 response validation binds the tenant, replica and pull cursor" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const body =
        \\{"wireVersion":4,"tenantId":"team-1","scopeHash":"84fe0817dd3c2407e25f833f0bbff90acd83086b3eafc02bfcae4f2b4dc9ac4b","protocolVersion":3,"clientId":"reader","baseServerVersion":-1,"latestServerVersion":0,"lastMutationID":0,"operations":[],"responseHash":"8e1587f5100de2a127dcc8019ac8d4b3d8e1b0820661e30929f14a17c2514378"}
    ;
    const allocator = arena.allocator();
    const response = try parse_response(allocator, body, "reader", -1, "team-1");
    try std.testing.expectEqual(@as(i64, 0), response.latestServerVersion);
    try std.testing.expectError(error.InvalidSyncResponse, parse_response(allocator, body, "reader", -1, "team-2"));
    try std.testing.expectError(error.InvalidSyncResponse, parse_response(allocator, body, "other-reader", -1, "team-1"));
    try std.testing.expectError(error.InvalidSyncResponse, parse_response(allocator, body, "reader", 0, "team-1"));
    const corrupt = try allocator.dupe(u8, body);
    const scope_start = std.mem.indexOf(u8, corrupt, "84fe0817").?;
    corrupt[scope_start] = '0';
    try std.testing.expectError(error.ResponseIntegrityFailed, parse_response(allocator, corrupt, "reader", -1, "team-1"));
}
