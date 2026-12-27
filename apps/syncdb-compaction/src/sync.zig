const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const constants = @import("config").constants;
const crdt = @import("crdt.zig");
const crdt_pools = @import("crdt_pools.zig");

const KiB = stdx.KiB;
const MiB = stdx.MiB;

pub const default_server_url = "http://localhost:3001";
pub const sync_page_limit: usize = 1000;
pub const row_pool_capacity: i32 = 256;
pub const operation_pool_capacity: i32 = 1;
pub const url_buffer_size = 4 * KiB;
pub const response_limit_bytes = 16 * MiB;

pub fn generate_client_id(secure_rand: std.Random) [36]u8 {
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

pub fn write_sync_url(server_url: []const u8, writer: *std.Io.Writer) !void {
    assert(server_url.len > 0);
    var end: usize = server_url.len;
    while (end > 0 and server_url[end - 1] == '/') : (end -= 1) {}
    if (end == 0) return error.InvalidServerUrl;
    assert(end <= server_url.len);
    try writer.writeAll(server_url[0..end]);
    try writer.writeAll("/v4/sync");
}

fn sha256_hex(input: []const u8) [64]u8 {
    assert(input.len > 0);
    var digest: [32]u8 = undefined;
    std.crypto.hash.sha2.Sha256.hash(input, &digest, .{});
    const hex = std.fmt.bytesToHex(digest, .lower);
    assert(hex.len == 64);
    return hex;
}

pub fn compute_request_hash(
    client_id: []const u8,
    db_name: []const u8,
    last_seen_server_version: i64,
    hash_buffer: []u8,
) ![64]u8 {
    assert(client_id.len > 0);
    assert(db_name.len > 0);
    const payload = try std.fmt.bufPrint(
        hash_buffer,
        "3|{s}|{s}|0|{d}",
        .{ client_id, db_name, last_seen_server_version },
    );
    return sha256_hex(payload);
}

pub fn compute_scope_hash(
    tenant_id: []const u8,
    request_hash: *const [64]u8,
    hash_buffer: []u8,
) ![64]u8 {
    assert(tenant_id.len > 0);
    assert(hash_buffer.len > tenant_id.len + request_hash.len);
    const payload = try std.fmt.bufPrint(
        hash_buffer,
        "{s}|{s}",
        .{ tenant_id, request_hash },
    );
    return sha256_hex(payload);
}

fn write_json_string(writer: *std.Io.Writer, text: []const u8) !void {
    assert(text.len <= response_limit_bytes);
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

fn write_json_value(writer: *std.Io.Writer, value: std.json.Value) !void {
    switch (value) {
        .null => try writer.writeAll("null"),
        .bool => |flag| try writer.writeAll(if (flag) "true" else "false"),
        .integer => |integer| try writer.print("{d}", .{integer}),
        .float => |floating| try writer.print("{d}", .{floating}),
        .number_string => |number_text| try writer.writeAll(number_text),
        .string => |text| try write_json_string(writer, text),
        .array => |array| {
            try writer.writeByte('[');
            for (array.items, 0..) |item, index| {
                if (index > 0) try writer.writeByte(',');
                try write_json_value(writer, item);
            }
            try writer.writeByte(']');
        },
        .object => |object| {
            try writer.writeByte('{');
            var iterator = object.iterator();
            var index: usize = 0;
            while (iterator.next()) |entry| : (index += 1) {
                if (index > 0) try writer.writeByte(',');
                try write_json_string(writer, entry.key_ptr.*);
                try writer.writeByte(':');
                try write_json_value(writer, entry.value_ptr.*);
            }
            try writer.writeByte('}');
        },
    }
}

fn encode_json_value(allocator: std.mem.Allocator, value: std.json.Value) ![]const u8 {
    assert(response_limit_bytes > 0);
    var output: std.Io.Writer.Allocating = .init(allocator);
    try write_json_value(&output.writer, value);
    const bytes = output.written();
    assert(bytes.len > 0);
    return bytes;
}

pub fn write_empty_sync_request(
    tenant_id: []const u8,
    db_name: []const u8,
    client_id: []const u8,
    last_seen_server_version: i64,
    writer: *std.Io.Writer,
) !void {
    assert(tenant_id.len > 0);
    assert(db_name.len > 0);
    assert(client_id.len > 0);
    assert(last_seen_server_version >= -1);

    var hash_buffer: [2 * KiB]u8 = undefined;
    const request_hash = try compute_request_hash(
        client_id,
        db_name,
        last_seen_server_version,
        &hash_buffer,
    );
    const scope_hash = try compute_scope_hash(tenant_id, &request_hash, &hash_buffer);

    try writer.writeAll("{\"wireVersion\":4,\"tenantId\":");
    try write_json_string(writer, tenant_id);
    try writer.writeAll(",\"scopeHash\":\"");
    try writer.writeAll(&scope_hash);
    try writer.writeAll("\",\"protocolVersion\":3,\"clientId\":");
    try write_json_string(writer, client_id);
    try writer.writeAll(",\"dbName\":");
    try write_json_string(writer, db_name);
    try writer.print(
        ",\"clientLastMutationID\":0,\"lastSeenServerVersion\":{d},\"requestHash\":\"{s}\",\"mutations\":[]}}",
        .{ last_seen_server_version, &request_hash },
    );
}

fn parse_json_i64(value: std.json.Value) !i64 {
    return switch (value) {
        .integer => |integer| integer,
        .number_string => |number_text| try std.fmt.parseInt(i64, number_text, 10),
        else => error.InvalidInteger,
    };
}

fn parse_json_i32(value: std.json.Value) !i32 {
    const integer = try parse_json_i64(value);
    if (integer < 0 or integer > std.math.maxInt(i32)) return error.VersionOutOfRange;
    assert(integer >= 0);
    assert(integer <= std.math.maxInt(i32));
    return @intCast(integer);
}

fn get_string_field(object: std.json.ObjectMap, key: []const u8) ![]const u8 {
    assert(key.len > 0);
    const value = object.get(key) orelse return error.MissingField;
    return switch (value) {
        .string => |text| text,
        else => error.InvalidStringField,
    };
}

fn parse_dot(value: std.json.Value) !crdt.Dot {
    const object = switch (value) {
        .object => |map| map,
        else => return error.InvalidDot,
    };
    const client_id_text = try get_string_field(object, "clientId");
    const version_value = object.get("version") orelse return error.MissingField;
    const dot: crdt.Dot = .{
        .client_id = try crdt.ClientId.from_string(client_id_text),
        .version = try parse_json_i32(version_value),
    };
    assert(!std.mem.allEqual(u8, &dot.client_id, 0));
    assert(dot.version >= 0);
    return dot;
}

fn parse_version_vector(value: std.json.Value) !crdt.VersionVector {
    const object = switch (value) {
        .object => |map| map,
        else => return error.InvalidVersionVector,
    };
    var version_vector: crdt.VersionVector = .{};
    var iterator = object.iterator();
    while (iterator.next()) |entry| {
        const client_id = try crdt.ClientId.from_string(entry.key_ptr.*);
        const version = try parse_json_i32(entry.value_ptr.*);
        if (version_vector.get(client_id) == null and
            version_vector.count >= constants.crdt_tombstone_vectors_count_max)
        {
            return error.VersionVectorFull;
        }
        version_vector.put_client_version_max(client_id, version);
    }
    assert(version_vector.count <= constants.crdt_tombstone_vectors_count_max);
    assert(version_vector.count <= object.count());
    return version_vector;
}

fn parse_tombstone(value: std.json.Value) !crdt.Tombstone {
    const object = switch (value) {
        .object => |map| map,
        else => return error.InvalidTombstone,
    };
    const dot_value = object.get("dot") orelse return error.MissingField;
    const vector_value = object.get("versionVector") orelse return error.MissingField;
    const tombstone: crdt.Tombstone = .{
        .dot = try parse_dot(dot_value),
        .version_vector = try parse_version_vector(vector_value),
    };
    assert(tombstone.is_active());
    assert(tombstone.version_vector.count <= constants.crdt_tombstone_vectors_count_max);
    return tombstone;
}

fn add_checkpoint_candidate(
    allocator: std.mem.Allocator,
    registers: *crdt.RowFieldRegisters,
    field_key: []const u8,
    candidate_value: std.json.Value,
) !void {
    assert(field_key.len > 0);
    const candidate_object = switch (candidate_value) {
        .object => |map| map,
        else => return error.InvalidCheckpointField,
    };
    const dot_value = candidate_object.get("dot") orelse return error.MissingField;
    const value = candidate_object.get("value") orelse return error.MissingField;
    const dot = try parse_dot(dot_value);
    const encoded_value = try encode_json_value(allocator, value);
    if (registers.get_client_index(field_key, dot.client_id) == null and
        registers.count >= constants.crdt_fields_count_max)
    {
        return error.RowFieldsFull;
    }
    registers.put(field_key, encoded_value, dot);
    assert(registers.count <= constants.crdt_fields_count_max);
}

fn parse_checkpoint_fields(
    allocator: std.mem.Allocator,
    fields_value: std.json.Value,
) !crdt.RowFieldRegisters {
    const object = switch (fields_value) {
        .object => |map| map,
        else => return error.InvalidCheckpointFields,
    };
    var registers: crdt.RowFieldRegisters = .{};
    var iterator = object.iterator();
    while (iterator.next()) |entry| {
        const field_key = entry.key_ptr.*;
        try add_checkpoint_candidate(allocator, &registers, field_key, entry.value_ptr.*);
        const field_object = entry.value_ptr.*.object;
        if (field_object.get("contenders")) |contenders_value| {
            const contenders = switch (contenders_value) {
                .array => |array| array,
                else => return error.InvalidCheckpointContenders,
            };
            for (contenders.items) |contender| {
                try add_checkpoint_candidate(allocator, &registers, field_key, contender);
            }
        }
    }
    assert(registers.count <= constants.crdt_fields_count_max);
    assert(object.count() == 0 or registers.count > 0);
    return registers;
}

fn stabilize_set_row_slices(
    row: *crdt.ORMapRow,
    dot: crdt.Dot,
    allocator: std.mem.Allocator,
) !void {
    assert(row.table_name.len > 0);
    assert(row.fields.count <= constants.crdt_fields_count_max);
    for (
        row.fields.field_keys[0..row.fields.count],
        row.fields.json_values[0..row.fields.count],
        row.fields.field_dots[0..row.fields.count],
    ) |*field_key, *json_value, field_dot| {
        if (std.meta.eql(field_dot, dot)) {
            field_key.* = try allocator.dupe(u8, field_key.*);
            json_value.* = try allocator.dupe(u8, json_value.*);
        }
    }
}

pub const TableState = struct {
    allocator: std.mem.Allocator,
    table_name: []const u8,
    row_pool: crdt_pools.ORMapRowPool,
    operation_pool: crdt_pools.CRDTOperationPool,
    rows: std.ArrayList(*crdt_pools.ORMapRowPoolSlot),

    pub fn init(
        allocator: std.mem.Allocator,
        table_name: []const u8,
        row_capacity: i32,
    ) !TableState {
        assert(table_name.len > 0);
        assert(row_capacity > 0);
        var row_pool = try crdt_pools.ORMapRowPool.init(allocator, row_capacity);
        errdefer row_pool.deinit();
        const operation_pool = try crdt_pools.CRDTOperationPool.init(
            allocator,
            operation_pool_capacity,
        );
        return .{
            .allocator = allocator,
            .table_name = table_name,
            .row_pool = row_pool,
            .operation_pool = operation_pool,
            .rows = .empty,
        };
    }

    pub fn deinit(self: *TableState) void {
        assert(self.table_name.len > 0);
        assert(self.rows.items.len <= self.row_pool.slots.len);
        for (self.rows.items) |row_slot| {
            self.row_pool.release(row_slot);
        }
        self.rows.deinit(self.allocator);
        self.operation_pool.deinit();
        self.row_pool.deinit();
    }

    fn get_or_create_row(self: *TableState, row_key: []const u8) !*crdt_pools.ORMapRowPoolSlot {
        assert(row_key.len > 0);
        for (self.rows.items) |row_slot| {
            if (std.mem.eql(u8, row_slot.row.row_key, row_key)) return row_slot;
        }
        const row_slot = try self.row_pool.acquire();
        errdefer self.row_pool.release(row_slot);
        try row_slot.init_row(self.table_name, row_key);
        try self.rows.append(self.allocator, row_slot);
        assert(std.mem.eql(u8, row_slot.row.row_key, row_key));
        return row_slot;
    }

    fn apply_set_row(
        self: *TableState,
        row_slot: *crdt_pools.ORMapRowPoolSlot,
        object: std.json.ObjectMap,
    ) !void {
        assert(object.count() > 0);
        const dot_value = object.get("dot") orelse return error.MissingField;
        const fields_value = object.get("fields") orelse return error.MissingField;
        const dot = try parse_dot(dot_value);
        const fields_object = switch (fields_value) {
            .object => |map| map,
            else => return error.InvalidSetRowFields,
        };
        var field_inputs: std.ArrayList(crdt_pools.CRDTOperationPoolSlot.SetRowField) = .empty;
        var iterator = fields_object.iterator();
        while (iterator.next()) |entry| {
            const encoded = try encode_json_value(self.allocator, entry.value_ptr.*);
            try field_inputs.append(self.allocator, .{
                .field_key = entry.key_ptr.*,
                .json_value = encoded,
            });
        }
        assert(field_inputs.items.len == fields_object.count());
        assert(row_slot.row.table_name.len > 0);
        const operation_slot = try self.operation_pool.acquire();
        defer self.operation_pool.release(operation_slot);
        try operation_slot.init_set_row_operation(
            self.table_name,
            row_slot.row.row_key,
            dot,
            field_inputs.items,
        );
        crdt.apply_operation_to_row(&row_slot.row, operation_slot.operation);
        // Copy winning slices out of the reusable operation slot before release resets it.
        try stabilize_set_row_slices(&row_slot.row, dot, self.allocator);
        assert(row_slot.row.fields.count <= constants.crdt_fields_count_max);
    }

    fn apply_remove_row(
        self: *TableState,
        row_slot: *crdt_pools.ORMapRowPoolSlot,
        object: std.json.ObjectMap,
    ) !void {
        assert(row_slot.row.row_key.len > 0);
        const tombstone = try parse_tombstone(.{ .object = object });
        const operation_slot = try self.operation_pool.acquire();
        defer self.operation_pool.release(operation_slot);
        try operation_slot.init_remove_row_operation(
            self.table_name,
            row_slot.row.row_key,
            tombstone,
        );
        crdt.apply_operation_to_row(&row_slot.row, operation_slot.operation);
        assert(row_slot.row.tombstone.is_active());
    }

    fn apply_checkpoint_row(
        self: *TableState,
        row_slot: *crdt_pools.ORMapRowPoolSlot,
        object: std.json.ObjectMap,
    ) !void {
        assert(row_slot.row.row_key.len > 0);
        const seen_value = object.get("checkpointSeenServerVersion") orelse
            return error.MissingField;
        const fields_value = object.get("fields") orelse return error.MissingField;
        const seen_version = try parse_json_i64(seen_value);
        const registers = try parse_checkpoint_fields(self.allocator, fields_value);
        const tombstone: crdt.Tombstone = if (object.get("tombstone")) |tombstone_value|
            switch (tombstone_value) {
                .null => .{ .dot = null, .version_vector = .{} },
                else => try parse_tombstone(tombstone_value),
            }
        else
            .{ .dot = null, .version_vector = .{} };
        const operation: crdt.CRDTOperation = .{ .checkpoint_row = .{
            .table_name = self.table_name,
            .row_key = row_slot.row.row_key,
            .checkpoint_seen_server_version = seen_version,
            .fields = registers,
            .tombstone = tombstone,
        } };
        crdt.apply_operation_to_row(&row_slot.row, operation);
        assert(seen_version >= 0);
    }

    pub fn apply_operation_json(self: *TableState, operation_value: std.json.Value) !void {
        assert(self.table_name.len > 0);
        const object = switch (operation_value) {
            .object => |map| map,
            else => return error.InvalidOperation,
        };
        const operation_table = try get_string_field(object, "tableName");
        if (!std.mem.eql(u8, operation_table, self.table_name)) return;
        const row_key = try get_string_field(object, "rowKey");
        if (row_key.len == 0) return error.InvalidRowKey;
        assert(row_key.len > 0);
        const operation_type = try get_string_field(object, "type");
        const row_slot = try self.get_or_create_row(row_key);
        if (std.mem.eql(u8, operation_type, "setRow")) {
            try self.apply_set_row(row_slot, object);
        } else if (std.mem.eql(u8, operation_type, "removeRow")) {
            try self.apply_remove_row(row_slot, object);
        } else if (std.mem.eql(u8, operation_type, "checkpointRow")) {
            try self.apply_checkpoint_row(row_slot, object);
        } else {
            return error.UnsupportedOperationType;
        }
        assert(std.mem.eql(u8, row_slot.row.table_name, self.table_name));
    }
};

fn fetch_sync_page(
    io: std.Io,
    server_url: []const u8,
    access_token: []const u8,
    request_body: []u8,
    allocator: std.mem.Allocator,
) ![]const u8 {
    assert(server_url.len > 0);
    assert(access_token.len > 0);
    assert(request_body.len > 0);

    var client = std.http.Client{
        .allocator = allocator,
        .io = io,
    };
    defer client.deinit();

    var url_buffer: [url_buffer_size]u8 = undefined;
    var url_writer: std.Io.Writer = .fixed(&url_buffer);
    try write_sync_url(server_url, &url_writer);
    const sync_endpoint = try std.Uri.parse(url_writer.buffered());

    const authorization = try std.fmt.allocPrint(allocator, "Bearer {s}", .{access_token});
    var request = try client.request(.POST, sync_endpoint, .{
        .extra_headers = &.{
            .{ .name = "Content-Type", .value = "application/json" },
        },
        .headers = .{
            .authorization = .{ .override = authorization },
        },
    });
    defer request.deinit();

    request.transfer_encoding = .{ .content_length = request_body.len };
    try request.sendBodyComplete(request_body);

    var redirect_buffer: [1 * KiB]u8 = undefined;
    var response = try request.receiveHead(&redirect_buffer);
    const received_body = try response.reader(&.{}).allocRemaining(
        allocator,
        .limited(response_limit_bytes),
    );
    assert(received_body.len <= response_limit_bytes);

    if (response.head.status != .ok) {
        std.debug.print("Request to /v4/sync failed: {d}\n{s}\n", .{
            @backingInt(response.head.status),
            received_body,
        });
        return error.StatusNotOk;
    }
    return received_body;
}

pub fn sync_table(
    io: std.Io,
    secure_rand: std.Random,
    server_url: []const u8,
    access_token: []const u8,
    tenant_id: []const u8,
    db_name: []const u8,
    table_name: []const u8,
    allocator: std.mem.Allocator,
) !TableState {
    assert(server_url.len > 0);
    assert(access_token.len > 0);
    assert(tenant_id.len > 0);
    assert(db_name.len > 0);
    assert(table_name.len > 0);

    const client_id = generate_client_id(secure_rand);
    var table_state = try TableState.init(allocator, table_name, row_pool_capacity);
    errdefer table_state.deinit();

    var last_seen_server_version: i64 = -1;
    while (true) {
        var request_writer: std.Io.Writer.Allocating = .init(allocator);
        try write_empty_sync_request(
            tenant_id,
            db_name,
            &client_id,
            last_seen_server_version,
            &request_writer.writer,
        );
        const body = try fetch_sync_page(
            io,
            server_url,
            access_token,
            request_writer.written(),
            allocator,
        );
        const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, body, .{});
        const root_object = switch (parsed) {
            .object => |map| map,
            else => return error.InvalidSyncResponse,
        };
        const operations_value = root_object.get("operations") orelse
            return error.InvalidSyncResponse;
        const operations = switch (operations_value) {
            .array => |array| array.items,
            else => return error.InvalidSyncResponse,
        };
        for (operations) |operation_value| {
            try table_state.apply_operation_json(operation_value);
        }
        const latest_value = root_object.get("latestServerVersion") orelse
            return error.InvalidSyncResponse;
        const latest_server_version = try parse_json_i64(latest_value);
        if (operations.len < sync_page_limit or
            latest_server_version <= last_seen_server_version)
        {
            break;
        }
        last_seen_server_version = latest_server_version;
    }
    return table_state;
}

pub fn write_table_rows(
    row_slots: []const *crdt_pools.ORMapRowPoolSlot,
    writer: *std.Io.Writer,
) !void {
    var live_row_count: usize = 0;
    for (row_slots) |row_slot| {
        const row = &row_slot.row;
        if (row.fields.count == 0) continue;
        assert(row.row_key.len > 0);
        live_row_count += 1;
        try writer.writeAll(row.row_key);
        try writer.writeAll("\t{");
        var written_fields: usize = 0;
        for (row.fields.field_keys[0..row.fields.count], 0..) |field_key, index| {
            if (row.fields.get_index(field_key) != index) continue;
            if (written_fields > 0) try writer.writeByte(',');
            try write_json_string(writer, field_key);
            try writer.writeByte(':');
            try writer.writeAll(row.fields.json_values[index]);
            written_fields += 1;
        }
        try writer.writeAll("}\n");
    }
    if (live_row_count == 0) {
        try writer.writeAll("No rows found.\n");
    }
    assert(live_row_count <= row_slots.len);
}

test "compute_request_hash and compute_scope_hash match server v4 protocol" {
    var hash_buffer: [256]u8 = undefined;
    const request_hash = try compute_request_hash("client-1", "golf", -1, &hash_buffer);
    try std.testing.expectEqualStrings(
        "4f5cdc219a851e024cb51ab5b5b35ccbf2b9b78409a6f8f9f0f80cc46bf013e9",
        &request_hash,
    );
    const scope_hash = try compute_scope_hash("team-1", &request_hash, &hash_buffer);
    try std.testing.expectEqualStrings(
        "8aafafbc3a30eaf7c44fc754676582c93c88928edf7d1d31b2da47e5379e33bc",
        &scope_hash,
    );
}

test "write_sync_url trims trailing slashes" {
    var url_buffer: [url_buffer_size]u8 = undefined;
    var writer: std.Io.Writer = .fixed(&url_buffer);
    try write_sync_url("http://localhost:3001///", &writer);
    try std.testing.expectEqualStrings("http://localhost:3001/v4/sync", writer.buffered());

    var invalid_writer: std.Io.Writer = .fixed(&url_buffer);
    try std.testing.expectError(error.InvalidServerUrl, write_sync_url("///", &invalid_writer));
}

test "write_empty_sync_request encodes wireVersion 4 empty packet" {
    var output_buffer: [2 * KiB]u8 = undefined;
    var writer: std.Io.Writer = .fixed(&output_buffer);
    try write_empty_sync_request("team-1", "golf", "client-1", -1, &writer);
    try std.testing.expectEqualStrings(
        \\{"wireVersion":4,"tenantId":"team-1","scopeHash":"8aafafbc3a30eaf7c44fc754676582c93c88928edf7d1d31b2da47e5379e33bc","protocolVersion":3,"clientId":"client-1","dbName":"golf","clientLastMutationID":0,"lastSeenServerVersion":-1,"requestHash":"4f5cdc219a851e024cb51ab5b5b35ccbf2b9b78409a6f8f9f0f80cc46bf013e9","mutations":[]}
    ,
        writer.buffered(),
    );
}

test "TableState folds setRow, removeRow, checkpointRow and formats winning fields" {
    var arena = std.heap.ArenaAllocator.init(std.testing.allocator);
    defer arena.deinit();
    const allocator = arena.allocator();

    var table_state = try TableState.init(allocator, "holes", 4);
    defer table_state.deinit();

    const json_text =
        \\[
        \\  {"type":"setRow","tableName":"other","rowKey":"skip","dot":{"clientId":"11111111-1111-4111-8111-111111111111","version":1},"fields":{"name":"nope"}},
        \\  {"type":"setRow","tableName":"holes","rowKey":"row-1","dot":{"clientId":"11111111-1111-4111-8111-111111111111","version":1},"fields":{"par":4,"name":"First"}},
        \\  {"type":"setRow","tableName":"holes","rowKey":"row-1","dot":{"clientId":"22222222-2222-4222-8222-222222222222","version":2},"fields":{"name":"Winner"}},
        \\  {"type":"setRow","tableName":"holes","rowKey":"row-2","dot":{"clientId":"11111111-1111-4111-8111-111111111111","version":1},"fields":{"par":3}},
        \\  {"type":"removeRow","tableName":"holes","rowKey":"row-2","dot":{"clientId":"11111111-1111-4111-8111-111111111111","version":2},"versionVector":{"11111111-1111-4111-8111-111111111111":1}},
        \\  {"type":"checkpointRow","tableName":"holes","rowKey":"row-3","dot":{"clientId":"checkpoint:holes:row-3","version":5},"checkpointSeenServerVersion":5,"fields":{"par":{"value":5,"dot":{"clientId":"22222222-2222-4222-8222-222222222222","version":3},"contenders":[{"value":4,"dot":{"clientId":"11111111-1111-4111-8111-111111111111","version":2}}]}}}
        \\]
    ;
    const parsed = try std.json.parseFromSliceLeaky(std.json.Value, allocator, json_text, .{});
    for (parsed.array.items) |operation_value| {
        try table_state.apply_operation_json(operation_value);
    }

    var text_buffer: [2 * KiB]u8 = undefined;
    var writer: std.Io.Writer = .fixed(&text_buffer);
    try write_table_rows(table_state.rows.items, &writer);
    try std.testing.expectEqualStrings(
        "row-1\t{\"par\":4,\"name\":\"Winner\"}\nrow-3\t{\"par\":5}\n",
        writer.buffered(),
    );
}
