const std = @import("std");
const assert = std.debug.assert;
const crdt = @import("crdt.zig");
const constants = @import("config").constants;

const PoolError = error{
    PoolExhausted,
};

const PoolSlotState = union(enum) {
    acquired,
    free_list_end,
    next_free: i32,
};

fn check_identity(table: []const u8, row_key: []const u8) !void {
    if (table.len > constants.crdt_table_name_byte_capacity) return error.TableNameTooLong;
    if (row_key.len > constants.crdt_row_key_byte_capacity) return error.RowKeyTooLong;
}

fn store_identity(slot: anytype, table: []const u8, row_key: []const u8) void {
    @memcpy(slot.table_name_storage[0..table.len], table);
    @memcpy(slot.row_key_storage[0..row_key.len], row_key);
    slot.table_name_bytes_count = table.len;
    slot.row_key_bytes_count = row_key.len;
}

fn store_bytes(storage: []u8, used: *usize, bytes: []const u8) []const u8 {
    assert(used.* <= storage.len);
    assert(bytes.len <= storage.len - used.*);
    const destination = storage[used.*..][0..bytes.len];
    @memcpy(destination, bytes);
    used.* += bytes.len;
    return destination;
}

pub const CRDTOperationPoolSlot = struct {
    table_name_storage: [constants.crdt_table_name_byte_capacity]u8 = undefined,
    table_name_bytes_count: usize = 0,

    row_key_storage: [constants.crdt_row_key_byte_capacity]u8 = undefined,
    row_key_bytes_count: usize = 0,

    field_key_storage: [constants.crdt_field_key_byte_capacity]u8 = undefined,
    field_key_bytes_count: usize = 0,

    json_value_storage: [constants.crdt_json_value_byte_capacity]u8 = undefined,
    json_value_bytes_count: usize = 0,

    operation: crdt.CRDTOperation,
    active_operation: ?std.meta.Tag(crdt.CRDTOperation),
    pool_state: PoolSlotState,

    fn init(self: *@This()) !void {
        defer assert(self.active_operation == null);

        self.table_name_bytes_count = 0;
        self.row_key_bytes_count = 0;
        self.field_key_bytes_count = 0;
        self.json_value_bytes_count = 0;
        self.operation = undefined;
        self.active_operation = null;
        self.pool_state = .acquired;
    }

    pub fn init_set_row_operation(
        self: *@This(),
        table: []const u8,
        row_key: []const u8,
        dot: crdt.Dot,
        fields: []const struct {
            field_key: []const u8,
            json_value: crdt.JsonValueBytes,
        },
    ) !void {
        assert(self.active_operation == null);
        assert(fields.len <= constants.crdt_fields_count_max);

        try check_identity(table, row_key);
        var keys_left = self.field_key_storage.len - self.field_key_bytes_count;
        var values_left = self.json_value_storage.len - self.json_value_bytes_count;
        for (fields) |field| {
            if (field.field_key.len > keys_left) return error.FieldKeyStorageTooSmall;
            if (field.json_value.len > values_left) return error.ValueStorageTooSmall;
            keys_left -= field.field_key.len;
            values_left -= field.json_value.len;
        }

        store_identity(self, table, row_key);
        const stored_dot = self.copy_dot(dot);

        self.operation = .{ .set_row = .{
            .table_name = self.table_name_storage[0..self.table_name_bytes_count],
            .row_key = self.row_key_storage[0..self.row_key_bytes_count],
            .fields = .{},
            .dot = stored_dot,
        } };
        self.active_operation = .set_row;

        for (fields) |field| {
            self.put_set_row_field(field.field_key, field.json_value);
        }

        assert(self.active_operation == .set_row);
        assert(self.operation == .set_row);
        assert(self.operation.set_row.table_name.len == table.len);
        assert(self.operation.set_row.row_key.len == row_key.len);
        assert(self.operation.set_row.fields.count <= fields.len);
        assert(std.mem.eql(u8, self.operation.set_row.table_name, table));
        assert(std.mem.eql(u8, self.operation.set_row.row_key, row_key));
        assert(std.meta.eql(self.operation.set_row.dot, dot));
    }

    fn put_set_row_field(
        self: *@This(),
        field_key: []const u8,
        json_value: crdt.JsonValueBytes,
    ) void {
        assert(self.active_operation == .set_row);

        const field_exists_before = self.operation.set_row.fields.contains(field_key);
        assert(field_exists_before or
            self.operation.set_row.fields.count < constants.crdt_fields_count_max);
        const fields_count_before = self.operation.set_row.fields.count;

        const stored_field_key = store_bytes(&self.field_key_storage, &self.field_key_bytes_count, field_key);
        const stored_json_value = store_bytes(&self.json_value_storage, &self.json_value_bytes_count, json_value);

        self.operation.set_row.fields.put(stored_field_key, stored_json_value);

        assert(self.active_operation == .set_row);
        assert(self.operation == .set_row);
        assert(self.operation.set_row.fields.get(field_key) != null);
        assert(std.mem.eql(u8, self.operation.set_row.fields.get(field_key).?, json_value));
        if (field_exists_before) {
            assert(self.operation.set_row.fields.count == fields_count_before);
        } else {
            assert(self.operation.set_row.fields.count == fields_count_before + 1);
        }
    }

    pub fn init_remove_row_operation(
        self: *@This(),
        table: []const u8,
        row_key: []const u8,
        tombstone: crdt.Tombstone,
    ) !void {
        assert(self.active_operation == null);
        tombstone.assert_valid();

        try check_identity(table, row_key);
        store_identity(self, table, row_key);

        self.operation = .{ .remove_row = .{
            .table_name = self.table_name_storage[0..self.table_name_bytes_count],
            .row_key = self.row_key_storage[0..self.row_key_bytes_count],
            .tombstone = tombstone,
        } };
        self.active_operation = .remove_row;

        assert(self.active_operation == .remove_row);
        assert(self.operation == .remove_row);
        assert(self.operation.remove_row.table_name.len == table.len);
        assert(self.operation.remove_row.row_key.len == row_key.len);
        assert(std.mem.eql(u8, self.operation.remove_row.table_name, table));
        assert(std.mem.eql(u8, self.operation.remove_row.row_key, row_key));
        assert(std.meta.eql(self.operation.remove_row.tombstone, tombstone));
    }

    fn copy_dot(self: *@This(), dot: crdt.Dot) crdt.Dot {
        _ = self;
        return dot;
    }

    fn reset(self: *@This()) void {
        if (self.active_operation) |tag| {
            switch (tag) {
                .set_row => {},
                .remove_row => {},
                .checkpoint_row => {},
            }
        }

        self.table_name_bytes_count = 0;
        self.row_key_bytes_count = 0;
        self.field_key_bytes_count = 0;
        self.json_value_bytes_count = 0;
        self.operation = undefined;
        self.active_operation = null;
        self.pool_state = .acquired;

        assert(self.active_operation == null);
    }
};

pub const ORMapRowPoolSlot = struct {
    table_name_storage: [constants.crdt_table_name_byte_capacity]u8 = undefined,
    table_name_bytes_count: usize = 0,

    row_key_storage: [constants.crdt_row_key_byte_capacity]u8 = undefined,
    row_key_bytes_count: usize = 0,

    field_key_storage: [constants.crdt_field_key_byte_capacity]u8 = undefined,
    field_key_bytes_count: usize = 0,

    json_value_storage: [constants.crdt_json_value_byte_capacity]u8 = undefined,
    json_value_bytes_count: usize = 0,

    row: crdt.ORMapRow,
    pool_state: PoolSlotState,

    fn init(self: *@This()) !void {
        const fields = crdt.RowFieldRegisters{};

        self.table_name_bytes_count = 0;
        self.row_key_bytes_count = 0;
        self.field_key_bytes_count = 0;
        self.json_value_bytes_count = 0;
        self.row = .{
            .table_name = self.table_name_storage[0..0],
            .row_key = self.row_key_storage[0..0],
            .fields = fields,
            .tombstone = .{ .dot = null, .version_vector = .{} },
        };
        self.pool_state = .acquired;

        assert(self.row.table_name.len == 0);
        assert(self.row.row_key.len == 0);
        assert(self.row.fields.count == 0);
        assert(!self.row.tombstone.is_active());
        assert(self.row.tombstone.version_vector.count == 0);
    }

    pub fn init_row(
        self: *@This(),
        table_name: []const u8,
        row_key: crdt.RowKey,
    ) !void {
        try check_identity(table_name, row_key);
        self.reset();
        store_identity(self, table_name, row_key);
        self.row.table_name = self.table_name_storage[0..table_name.len];
        self.row.row_key = self.row_key_storage[0..row_key.len];

        assert(self.row.table_name.len == table_name.len);
        assert(self.row.row_key.len == row_key.len);
        assert(std.mem.eql(u8, self.row.table_name, table_name));
        assert(std.mem.eql(u8, self.row.row_key, row_key));
        assert(self.row.fields.count == 0);
        assert(!self.row.tombstone.is_active());
        assert(self.row.tombstone.version_vector.count == 0);
    }

    pub fn put_field(
        self: *@This(),
        field_key: []const u8,
        json_value: crdt.JsonValueBytes,
        dot: crdt.Dot,
    ) !void {
        assert(self.row.table_name.len > 0);
        assert(self.row.row_key.len > 0);

        const client_index_before = self.row.fields.get_client_index(field_key, dot.client_id);
        const field_exists_before = client_index_before != null;
        assert(field_exists_before or self.row.fields.count < constants.crdt_fields_count_max);
        const fields_count_before = self.row.fields.count;

        if (field_key.len > self.field_key_storage.len - self.field_key_bytes_count) return error.FieldKeyStorageTooSmall;
        if (json_value.len > self.json_value_storage.len - self.json_value_bytes_count) return error.ValueStorageTooSmall;

        const stored_field_key = store_bytes(&self.field_key_storage, &self.field_key_bytes_count, field_key);
        const stored_json_value = store_bytes(&self.json_value_storage, &self.json_value_bytes_count, json_value);
        self.row.fields.put(stored_field_key, stored_json_value, dot);

        const client_index = self.row.fields.get_client_index(field_key, dot.client_id).?;
        const stored_dot = self.row.fields.field_dots[client_index];
        assert(stored_dot.version >= dot.version);
        if (stored_dot.version == dot.version) {
            assert(std.mem.eql(u8, self.row.fields.json_values[client_index], json_value));
        }
        if (field_exists_before) {
            assert(self.row.fields.count == fields_count_before);
        } else {
            assert(self.row.fields.count == fields_count_before + 1);
        }
    }

    pub fn put_tombstone_dot(self: *@This(), dot: crdt.Dot) void {
        assert(!self.row.tombstone.is_active());
        assert(self.row.tombstone.version_vector.count == 0);

        self.row.tombstone.dot = dot;

        assert(self.row.tombstone.is_active());
        assert(std.meta.eql(self.row.tombstone.dot.?, dot));
        assert(self.row.tombstone.version_vector.count == 0);
    }

    fn reset(self: *@This()) void {
        var fields = self.row.fields;
        fields.clear();

        var tombstone = self.row.tombstone;
        tombstone.dot = null;
        tombstone.version_vector = .{};

        self.table_name_bytes_count = 0;
        self.row_key_bytes_count = 0;
        self.field_key_bytes_count = 0;
        self.json_value_bytes_count = 0;
        self.row = .{
            .table_name = self.table_name_storage[0..0],
            .row_key = self.row_key_storage[0..0],
            .fields = fields,
            .tombstone = tombstone,
        };
        self.pool_state = .acquired;

        assert(self.row.table_name.len == 0);
        assert(self.row.row_key.len == 0);
        assert(self.row.fields.count == 0);
        assert(!self.row.tombstone.is_active());
        assert(self.row.tombstone.version_vector.count == 0);
    }
};

pub const CRDTOperationPool = SlotPoolType(CRDTOperationPoolSlot);
pub const ORMapRowPool = SlotPoolType(ORMapRowPoolSlot);

fn SlotPoolType(comptime Slot: type) type {
    return struct {
        allocator: std.mem.Allocator,
        slots: []Slot,
        free_head_index: ?i32,

        pub fn init(allocator: std.mem.Allocator, slot_count: i32) !@This() {
            assert(slot_count > 0);
            assert(slot_count < std.math.maxInt(i32));

            const slots = try allocator.alloc(
                Slot,
                @intCast(slot_count),
            );
            errdefer allocator.free(slots);

            var previous_index: ?i32 = null;
            for (slots, 0..) |*slot, index| {
                assert(index < @as(usize, @intCast(slot_count)));

                try slot.init();
                slot.pool_state = if (previous_index) |next_free|
                    .{ .next_free = next_free }
                else
                    .free_list_end;
                previous_index = @intCast(index);
            }

            const pool: @This() = .{
                .allocator = allocator,
                .slots = slots,
                .free_head_index = previous_index,
            };

            assert(pool.slots.len == @as(usize, @intCast(slot_count)));
            assert(pool.free_head_index != null);
            assert(pool.free_head_index.? == slot_count - 1);

            const free_head_slot = &pool.slots[@intCast(pool.free_head_index.?)];
            assert(free_head_slot.pool_state != .acquired);

            return pool;
        }

        pub fn deinit(self: *@This()) void {
            self.allocator.free(self.slots);
        }

        pub fn acquire(self: *@This()) !*Slot {
            const index = self.free_head_index orelse {
                return PoolError.PoolExhausted;
            };

            assert(index >= 0);
            assert(index < @as(i32, @intCast(self.slots.len)));

            const slot = &self.slots[@intCast(index)];
            self.free_head_index = switch (slot.pool_state) {
                .next_free => |next_free| next_free,
                .free_list_end => null,
                .acquired => unreachable,
            };
            slot.pool_state = .acquired;

            assert(slot.pool_state == .acquired);
            return slot;
        }
        pub fn release(self: *@This(), slot: *Slot) void {
            const index = self.index_of(slot);
            assert(slot.pool_state == .acquired);

            slot.reset();
            slot.pool_state = if (self.free_head_index) |next_free|
                .{ .next_free = next_free }
            else
                .free_list_end;
            self.free_head_index = index;

            assert(self.free_head_index != null);
            assert(self.free_head_index.? == index);
            assert(slot.pool_state != .acquired);
        }

        fn index_of(self: *@This(), slot: *Slot) i32 {
            const pool_start_address = @intFromPtr(self.slots.ptr);
            const pool_end_address = pool_start_address + self.slots.len * @sizeOf(Slot);
            const slot_address = @intFromPtr(slot);

            assert(slot_address >= pool_start_address);
            assert(slot_address < pool_end_address);

            const offset_bytes = slot_address - pool_start_address;
            assert(offset_bytes % @sizeOf(Slot) == 0);

            const index: i32 = @intCast(offset_bytes / @sizeOf(Slot));
            assert(index >= 0);
            assert(index < @as(i32, @intCast(self.slots.len)));
            assert(slot == &self.slots[@intCast(index)]);
            return index;
        }
    };
}

//  ------------------------------------------------------------------
//  Tests
//  ------------------------------------------------------------------
fn test_client_id(client_id_bytes: []const u8) crdt.ClientId.Bytes {
    assert(client_id_bytes.len <= @sizeOf(crdt.ClientId.Bytes));

    var client_id = @as([@sizeOf(crdt.ClientId.Bytes)]u8, @splat(0));
    @memcpy(client_id[0..client_id_bytes.len], client_id_bytes);
    return client_id;
}

test "pools initialize preallocated slots" {
    const allocator = std.testing.allocator;

    var operation_pool = try CRDTOperationPool.init(allocator, 2);
    defer operation_pool.deinit();
    const operation_slot = try operation_pool.acquire();
    try std.testing.expect(operation_slot.active_operation == null);
    operation_pool.release(operation_slot);

    var row_pool = try ORMapRowPool.init(allocator, 2);
    defer row_pool.deinit();
    const row_slot = try row_pool.acquire();
    try std.testing.expectEqual(@as(usize, 0), row_slot.row.fields.count);
    try std.testing.expectEqual(@as(usize, 0), row_slot.row.tombstone.version_vector.count);
    row_pool.release(row_slot);
}

test "operation pool marks acquired and free slots explicitly" {
    const allocator = std.testing.allocator;

    var operation_pool = try CRDTOperationPool.init(allocator, 2);
    defer operation_pool.deinit();

    const first_slot = try operation_pool.acquire();
    const second_slot = try operation_pool.acquire();
    try std.testing.expect(first_slot.pool_state == .acquired);
    try std.testing.expect(second_slot.pool_state == .acquired);
    try std.testing.expect(first_slot != second_slot);

    operation_pool.release(first_slot);
    try std.testing.expect(first_slot.pool_state == .free_list_end);
}

test "row pool marks acquired and free slots explicitly" {
    const allocator = std.testing.allocator;

    var row_pool = try ORMapRowPool.init(allocator, 2);
    defer row_pool.deinit();

    const first_slot = try row_pool.acquire();
    const second_slot = try row_pool.acquire();
    try std.testing.expect(first_slot.pool_state == .acquired);
    try std.testing.expect(second_slot.pool_state == .acquired);
    try std.testing.expect(first_slot != second_slot);

    row_pool.release(first_slot);
    try std.testing.expect(first_slot.pool_state == .free_list_end);
}

test "pool slots reserve operation storage" {
    var operation_slot: CRDTOperationPoolSlot = undefined;
    try operation_slot.init();
    try operation_slot.init_set_row_operation(
        "table",
        "row",
        .{ .client_id = test_client_id("client"), .version = 1 },
        &.{},
    );
    try std.testing.expectEqual(@as(usize, 0), operation_slot.operation.set_row.fields.count);

    operation_slot.reset();
    try operation_slot.init_remove_row_operation("table", "row", .{
        .dot = .{ .client_id = test_client_id("client"), .version = 1 },
        .version_vector = .{},
    });
    try std.testing.expectEqual(@as(usize, 0), operation_slot.operation.remove_row.tombstone.version_vector.count);

    var row_slot: ORMapRowPoolSlot = undefined;
    try row_slot.init();
    try row_slot.init_row("table", "row");
    try std.testing.expectEqual(@as(usize, 0), row_slot.row.fields.count);
    row_slot.put_tombstone_dot(.{ .client_id = test_client_id("client"), .version = 1 });
    try std.testing.expectEqual(@as(usize, 0), row_slot.row.tombstone.version_vector.count);
}

test "failed writes preserve the row and leave room for an exact-fit retry" {
    var slot: ORMapRowPoolSlot = undefined;
    try slot.init();
    try slot.init_row("users", "r");
    const dot = crdt.Dot{ .client_id = test_client_id("a"), .version = 1 };
    try slot.put_field("x", "1", dot);

    const value: *const [constants.crdt_json_value_byte_capacity]u8 = &@splat('1');
    const key: *const [constants.crdt_field_key_byte_capacity]u8 = &@splat('k');
    try std.testing.expectError(error.ValueStorageTooSmall, slot.put_field("y", value, dot));
    try std.testing.expectError(error.FieldKeyStorageTooSmall, slot.put_field(key, "2", dot));
    try slot.put_field(key[1..], value[1..], dot);
    const long_key: [constants.crdt_row_key_byte_capacity + 1]u8 = @splat('r');
    try std.testing.expectError(error.RowKeyTooLong, slot.init_row("other", &long_key));
    try std.testing.expectEqualStrings("users", slot.row.table_name);
    try std.testing.expectEqualStrings("r", slot.row.row_key);
    try std.testing.expectEqualStrings("1", slot.row.fields.get("x").?.value);
    try std.testing.expectEqualStrings(value[1..], slot.row.fields.get(key[1..]).?.value);
}

test "failed batches leave the operation slot available for retry" {
    var slot: CRDTOperationPoolSlot = undefined;
    try slot.init();
    const dot = crdt.Dot{ .client_id = test_client_id("a"), .version = 1 };
    const value: *const [constants.crdt_json_value_byte_capacity]u8 = &@splat('1');
    const key: *const [constants.crdt_field_key_byte_capacity]u8 = &@splat('k');
    try std.testing.expectError(error.ValueStorageTooSmall, slot.init_set_row_operation("users", "r", dot, &.{
        .{ .field_key = "x", .json_value = "1" },
        .{ .field_key = "y", .json_value = value },
    }));
    try std.testing.expect(slot.active_operation == null);
    try std.testing.expectError(error.FieldKeyStorageTooSmall, slot.init_set_row_operation("users", "r", dot, &.{
        .{ .field_key = "x", .json_value = "1" },
        .{ .field_key = key, .json_value = "2" },
    }));
    try std.testing.expect(slot.active_operation == null);
    try slot.init_set_row_operation("users", "r", dot, &.{.{ .field_key = key, .json_value = value }});
    try std.testing.expectEqualStrings(value, slot.operation.set_row.fields.get(key).?);
}

test "operation slot copies operation identity strings" {
    var operation_slot: CRDTOperationPoolSlot = undefined;
    try operation_slot.init();

    var table_name_buffer = [_]u8{ 't', 'a', 'b', 'l', 'e' };
    var row_key_buffer = [_]u8{ 'r', 'o', 'w', '-', '1' };
    var client_id_buffer = test_client_id("client");
    const expected_client_id = client_id_buffer;

    var field_key_buffer = [_]u8{ 't', 'i', 't', 'l', 'e' };
    var json_value_buffer = [_]u8{ '"', 'o', 'n', 'e', '"' };

    try operation_slot.init_set_row_operation(
        table_name_buffer[0..],
        row_key_buffer[0..],
        .{ .client_id = client_id_buffer, .version = 1 },
        &.{.{
            .field_key = field_key_buffer[0..],
            .json_value = json_value_buffer[0..],
        }},
    );

    @memset(field_key_buffer[0..], 'f');
    @memset(json_value_buffer[0..], 'v');
    @memset(table_name_buffer[0..], 'x');
    @memset(row_key_buffer[0..], 'y');
    @memset(&client_id_buffer, 'z');

    try std.testing.expectEqualStrings("table", operation_slot.operation.set_row.table_name);
    try std.testing.expectEqualStrings("row-1", operation_slot.operation.set_row.row_key);
    try std.testing.expectEqualStrings(
        "\"one\"",
        operation_slot.operation.set_row.fields.get("title").?,
    );
    try std.testing.expectEqualSlices(u8, &expected_client_id, &operation_slot.operation.set_row.dot.client_id);
}

test "row slot copies row identity strings" {
    var row_slot: ORMapRowPoolSlot = undefined;
    try row_slot.init();

    var table_name_buffer = [_]u8{ 't', 'a', 'b', 'l', 'e' };
    var row_key_buffer = [_]u8{ 'r', 'o', 'w', '-', '1' };

    var field_key_buffer = [_]u8{ 'a', 'g', 'e' };
    var json_value_buffer = [_]u8{ '3', '1' };

    try row_slot.init_row(table_name_buffer[0..], row_key_buffer[0..]);
    try row_slot.put_field(
        field_key_buffer[0..],
        json_value_buffer[0..],
        .{ .client_id = test_client_id("client"), .version = 1 },
    );

    @memset(field_key_buffer[0..], 'f');
    @memset(json_value_buffer[0..], 'v');
    @memset(table_name_buffer[0..], 'x');
    @memset(row_key_buffer[0..], 'y');

    try std.testing.expectEqualStrings("table", row_slot.row.table_name);
    try std.testing.expectEqualStrings("row-1", row_slot.row.row_key);
    try std.testing.expectEqualStrings("31", row_slot.row.fields.get("age").?.value);
}
