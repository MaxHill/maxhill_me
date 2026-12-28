/// CRDT.zig
///
/// A CRDT is a Conflict-free Replicated Data Type.
///
/// A CRDT is a data structure that replicas can update independently.
/// Later, those replicas can merge their changes deterministically.
///
/// This file implements an operation-based CRDT, also called a CmRDT.
/// The primary data is a log of operations, similar to a write-ahead log.
///
/// Applying those operations produces an OR-Map, or Observed-Remove Map.
/// Each field in the map uses Last-Write-Wins conflict resolution.
///
/// A dot is essential to both the OR-Map and Last-Write-Wins rules.
/// The merge rules use dots to identify operations. A dot is a pair:
///     { client_id, version }
/// The `client_id` identifies the replica that created the operation.
/// For a tombstone, it identifies the replica that observed the delete.
///
/// The `version` is that replica's Lamport clock value at the time.
/// Together, the `client_id` and `version` give each operation a stable
/// identity across replicas.
///
/// Deletes use tombstones. A tombstone records that a replica observed a
/// delete for a field. This lets other replicas merge the delete with writes
/// they may have seen in a different order.
///
/// Compaction keeps the log bounded. A checkpoint replaces the operations
/// for one row with the row state those operations fold into. It keeps each
/// field's contenders and the tombstone with their original dots, so
/// applying the checkpoint merges like replaying the operations it replaced.
///
/// Read more about the theory here:
/// https://inria.hal.science/inria-00609399/document
///
const std = @import("std");
const assert = std.debug.assert;
const constants = @import("config").constants;

comptime {
    // Client IDs are protocol-shaped and must remain 16 bytes.
    assert(@sizeOf(ClientId.Bytes) == 16);
}

pub const JsonValueBytes = []const u8;

pub const ClientId = struct {
    pub const Bytes = [16]u8;

    pub fn from_bytes(client_id_bytes: []const u8) !Bytes {
        if (client_id_bytes.len != @sizeOf(Bytes)) return error.InvalidClientIdLength;
        var client_id: Bytes = undefined;
        @memcpy(&client_id, client_id_bytes);
        return client_id;
    }

    /// Parses a UUID in canonical 8-4-4-4-12 hexadecimal form.
    pub fn from_string(client_id_string: []const u8) !Bytes {
        if (client_id_string.len != 36) return error.InvalidClientIdString;
        if (client_id_string[8] != '-' or client_id_string[13] != '-' or
            client_id_string[18] != '-' or client_id_string[23] != '-')
        {
            return error.InvalidClientIdString;
        }
        var client_id: Bytes = undefined;
        var byte_index: usize = 0;
        var high_nibble: ?u8 = null;
        for (client_id_string) |char| {
            if (char == '-') continue;
            const nibble: u8 = switch (char) {
                '0'...'9' => char - '0',
                'a'...'f' => char - 'a' + 10,
                'A'...'F' => char - 'A' + 10,
                else => return error.InvalidClientIdString,
            };
            if (high_nibble) |high| {
                client_id[byte_index] = (high << 4) | nibble;
                byte_index += 1;
                high_nibble = null;
            } else {
                high_nibble = nibble;
            }
        }
        return client_id;
    }

    /// Formats a client ID as a lowercase canonical UUID.
    pub fn to_string(client_id: Bytes) [36]u8 {
        const hex = "0123456789abcdef";
        var result: [36]u8 = undefined;
        var source_index: usize = 0;
        for (0..36) |target_index| {
            if (target_index == 8 or target_index == 13 or target_index == 18 or target_index == 23) {
                result[target_index] = '-';
            } else {
                const byte = client_id[source_index / 2];
                result[target_index] = if (source_index % 2 == 0) hex[byte >> 4] else hex[byte & 0x0f];
                source_index += 1;
            }
        }
        return result;
    }
};

pub const Dot = struct {
    client_id: ClientId.Bytes,
    version: i32,

    fn assert_valid(dot: Dot) void {
        assert(!std.mem.allEqual(u8, &dot.client_id, 0));
        assert(dot.version >= 0);
    }

    fn compare(self: @This(), other_dot: Dot) std.math.Order {
        self.assert_valid();
        other_dot.assert_valid();

        const version_order = std.math.order(self.version, other_dot.version);
        return switch (version_order) {
            .eq => std.mem.order(u8, &self.client_id, &other_dot.client_id),
            else => version_order,
        };
    }
};

pub const SetRowOperationFields = struct {
    field_keys: [constants.crdt_fields_count_max][]const u8 = undefined,
    json_values: [constants.crdt_fields_count_max]JsonValueBytes = undefined,
    count: usize = 0,

    pub fn get(self: *const @This(), field_key: []const u8) ?JsonValueBytes {
        assert_field_key_valid(field_key);
        assert(self.count <= constants.crdt_fields_count_max);
        for (self.field_keys[0..self.count], self.json_values[0..self.count]) |entry_key, json_value| {
            if (std.mem.eql(u8, entry_key, field_key)) return json_value;
        }
        return null;
    }

    pub fn contains(self: *const @This(), field_key: []const u8) bool {
        assert_field_key_valid(field_key);
        return self.get(field_key) != null;
    }

    pub fn put(self: *@This(), field_key: []const u8, json_value: JsonValueBytes) void {
        assert_field_key_valid(field_key);
        assert(self.count <= constants.crdt_fields_count_max);
        for (self.field_keys[0..self.count], self.json_values[0..self.count]) |entry_key, *entry_value| {
            if (std.mem.eql(u8, entry_key, field_key)) {
                entry_value.* = json_value;
                return;
            }
        }

        assert(self.count < constants.crdt_fields_count_max);
        self.field_keys[self.count] = field_key;
        self.json_values[self.count] = json_value;
        self.count += 1;
        assert(self.count <= constants.crdt_fields_count_max);
    }
};

pub const VersionVector = struct {
    client_ids: [constants.crdt_tombstone_vectors_count_max]ClientId.Bytes = undefined,
    client_versions: [constants.crdt_tombstone_vectors_count_max]i32 = undefined,
    count: usize = 0,

    pub fn get(self: *const @This(), client_id: ClientId.Bytes) ?i32 {
        assert(!std.mem.allEqual(u8, &client_id, 0));
        assert(self.count <= constants.crdt_tombstone_vectors_count_max);
        for (self.client_ids[0..self.count], self.client_versions[0..self.count]) |entry_client_id, entry_client_version| {
            if (std.mem.eql(u8, &entry_client_id, &client_id)) return entry_client_version;
        }
        return null;
    }

    pub fn contains(self: *const @This(), client_id: ClientId.Bytes) bool {
        assert(!std.mem.allEqual(u8, &client_id, 0));
        return self.get(client_id) != null;
    }

    pub fn put_client_version_max(self: *@This(), client_id: ClientId.Bytes, version: i32) void {
        assert(!std.mem.allEqual(u8, &client_id, 0));
        assert(version >= 0);
        assert(self.count <= constants.crdt_tombstone_vectors_count_max);
        for (self.client_ids[0..self.count], self.client_versions[0..self.count]) |entry_client_id, *entry_version| {
            if (std.mem.eql(u8, &entry_client_id, &client_id)) {
                entry_version.* = @max(entry_version.*, version);
                return;
            }
        }

        assert(self.count < constants.crdt_tombstone_vectors_count_max);
        self.client_ids[self.count] = client_id;
        self.client_versions[self.count] = version;
        self.count += 1;
        assert(self.count <= constants.crdt_tombstone_vectors_count_max);
    }
};

pub const RowKey = []const u8;
pub const CRDTOperation = union(enum) {
    set_row: struct {
        table_name: []const u8,
        row_key: RowKey,
        fields: SetRowOperationFields,
        dot: Dot,
    },
    remove_row: struct {
        table_name: []const u8,
        row_key: []const u8,
        tombstone: Tombstone,
    },
    /// Covers the row's operations before `checkpoint_seen_server_version`.
    /// The server publishes it with a dot that is not a client dot. That dot
    /// must not date fields or the tombstone, so the operation omits it.
    checkpoint_row: struct {
        table_name: []const u8,
        row_key: RowKey,
        checkpoint_seen_server_version: i64,
        fields: RowFieldRegisters,
        tombstone: Tombstone,
    },

    fn assert_valid(operation: CRDTOperation) void {
        switch (operation) {
            .set_row => |set_row| {
                assert(set_row.table_name.len > 0);
                assert(set_row.row_key.len > 0);
                assert(set_row.fields.count <= constants.crdt_fields_count_max);
                for (set_row.fields.field_keys[0..set_row.fields.count]) |field_key| {
                    assert_field_key_valid(field_key);
                }
                set_row.dot.assert_valid();
            },
            .remove_row => |remove_row| {
                assert(remove_row.table_name.len > 0);
                assert(remove_row.row_key.len > 0);
                assert(remove_row.tombstone.is_active());
                remove_row.tombstone.assert_valid();
            },
            .checkpoint_row => |checkpoint_row| {
                assert(checkpoint_row.table_name.len > 0);
                assert(checkpoint_row.row_key.len > 0);
                assert(checkpoint_row.checkpoint_seen_server_version >= 0);
                assert(checkpoint_row.fields.count <= constants.crdt_fields_count_max);
                checkpoint_row.tombstone.assert_valid();
                for (
                    checkpoint_row.fields.field_keys[0..checkpoint_row.fields.count],
                    checkpoint_row.fields.field_dots[0..checkpoint_row.fields.count],
                ) |field_key, dot| {
                    assert_field_key_valid(field_key);
                    dot.assert_valid();
                    // A folded row never keeps a contender its tombstone observed.
                    assert(!checkpoint_row.tombstone.observes(dot));
                }
            },
        }
    }
};

pub const LWWRegister = struct {
    value: JsonValueBytes,
    dot: Dot,
};

pub const Tombstone = struct {
    dot: ?Dot,
    version_vector: VersionVector = .{},

    fn merge_tombstone(self: *@This(), tombstone: Tombstone) void {
        self.assert_valid();
        tombstone.assert_valid();
        defer self.assert_valid();

        if (tombstone.dot) |dot| {
            if (self.dot == null or dot.compare(self.dot.?) == .gt) self.dot = dot;
            for (tombstone.version_vector.client_ids[0..tombstone.version_vector.count], tombstone.version_vector.client_versions[0..tombstone.version_vector.count]) |client_id, version| {
                self.version_vector.put_client_version_max(client_id, version);
            }
        }
    }

    pub fn observes(tombstone: Tombstone, dot: Dot) bool {
        tombstone.assert_valid();
        dot.assert_valid();

        const observed_version = tombstone.version_vector.get(dot.client_id) orelse return false;
        return dot.version <= observed_version;
    }

    pub fn is_active(tombstone: Tombstone) bool {
        return tombstone.dot != null;
    }

    pub fn assert_valid(tombstone: Tombstone) void {
        if (tombstone.dot) |dot| {
            dot.assert_valid();
            assert_version_vector_valid(tombstone.version_vector);
        } else {
            assert(tombstone.version_vector.count == 0);
        }
    }
};

// Each slot retains one client's newest contender for a field. Capacity bounds
// contender slots, not just visible field names.
pub const RowFieldRegisters = struct {
    field_keys: [constants.crdt_fields_count_max][]const u8 = undefined,
    json_values: [constants.crdt_fields_count_max]JsonValueBytes = undefined,
    field_dots: [constants.crdt_fields_count_max]Dot = undefined,
    count: usize = 0,

    pub fn get_index(self: *const @This(), field_key: []const u8) ?usize {
        assert(field_key.len > 0);
        assert(self.count <= constants.crdt_fields_count_max);
        var winner: ?usize = null;
        for (self.field_keys[0..self.count], 0..self.count) |entry_key, index| {
            if (std.mem.eql(u8, entry_key, field_key) and
                (winner == null or self.field_dots[index].compare(self.field_dots[winner.?]) == .gt))
            {
                winner = index;
            }
        }
        return winner;
    }

    pub fn get_client_index(self: *const @This(), field_key: []const u8, client_id: ClientId.Bytes) ?usize {
        assert(field_key.len > 0);
        assert(self.count <= constants.crdt_fields_count_max);
        for (self.field_keys[0..self.count], self.field_dots[0..self.count], 0..self.count) |key, dot, index| {
            if (std.mem.eql(u8, key, field_key) and std.meta.eql(dot.client_id, client_id)) return index;
        }
        return null;
    }

    pub fn get(self: *const @This(), field_key: []const u8) ?LWWRegister {
        assert(field_key.len > 0);
        assert(self.count <= constants.crdt_fields_count_max);
        if (self.get_index(field_key)) |index| {
            assert(index < self.count);
            return .{ .value = self.json_values[index], .dot = self.field_dots[index] };
        }
        return null;
    }

    pub fn contains(self: *const @This(), field_key: []const u8) bool {
        assert(field_key.len > 0);
        assert(self.count <= constants.crdt_fields_count_max);
        return self.get_index(field_key) != null;
    }

    pub fn put(self: *@This(), field_key: []const u8, json_value: JsonValueBytes, dot: Dot) void {
        assert(field_key.len > 0);
        assert(self.count <= constants.crdt_fields_count_max);

        dot.assert_valid();

        for (self.field_keys[0..self.count], self.json_values[0..self.count], self.field_dots[0..self.count]) |entry_key, *entry_value, *entry_dot| {
            if (std.mem.eql(u8, entry_key, field_key) and std.meta.eql(entry_dot.client_id, dot.client_id)) {
                switch (dot.compare(entry_dot.*)) {
                    .gt => {
                        entry_value.* = json_value;
                        entry_dot.* = dot;
                    },
                    .eq => assert(std.mem.eql(u8, entry_value.*, json_value)),
                    .lt => {},
                }
                return;
            }
        }

        assert(self.count < constants.crdt_fields_count_max);
        self.field_keys[self.count] = field_key;
        self.json_values[self.count] = json_value;
        self.field_dots[self.count] = dot;
        self.count += 1;
        assert(self.count <= constants.crdt_fields_count_max);
    }

    pub fn remove(self: *@This(), field_key: []const u8) bool {
        assert(field_key.len > 0);
        assert(self.count <= constants.crdt_fields_count_max);

        const index = self.get_index(field_key) orelse return false;
        self.remove_index(index);
        return true;
    }

    fn remove_index(self: *@This(), index: usize) void {
        assert(index < self.count);

        var shift_index = index;
        while (shift_index + 1 < self.count) : (shift_index += 1) {
            self.field_keys[shift_index] = self.field_keys[shift_index + 1];
            self.json_values[shift_index] = self.json_values[shift_index + 1];
            self.field_dots[shift_index] = self.field_dots[shift_index + 1];
        }

        self.count -= 1;
        assert(self.count <= constants.crdt_fields_count_max);
    }

    pub fn clear(self: *@This()) void {
        assert(self.count <= constants.crdt_fields_count_max);
        self.count = 0;
    }
};

pub const ORMapRow = struct {
    table_name: []const u8,
    row_key: RowKey,
    fields: RowFieldRegisters,
    tombstone: Tombstone,

    pub fn tombstone_for_remove(row: *const @This(), dot: Dot) Tombstone {
        row.assert_valid();
        dot.assert_valid();

        var version_vector: VersionVector = .{};
        for (
            row.tombstone.version_vector.client_ids[0..row.tombstone.version_vector.count],
            row.tombstone.version_vector.client_versions[0..row.tombstone.version_vector.count],
        ) |client_id, version| {
            version_vector.put_client_version_max(client_id, version);
        }
        for (row.fields.field_dots[0..row.fields.count]) |field_dot| {
            version_vector.put_client_version_max(field_dot.client_id, field_dot.version);
        }

        return .{ .dot = dot, .version_vector = version_vector };
    }

    /// Folds the row into one operation that can replace its operation log.
    pub fn checkpoint_for_row(row: *const @This(), checkpoint_seen_server_version: i64) CRDTOperation {
        row.assert_valid();
        assert(checkpoint_seen_server_version >= 0);

        // The row drops contenders its tombstone observes when it applies an
        // operation, so its registers and tombstone already are the folded state.
        const operation: CRDTOperation = .{ .checkpoint_row = .{
            .table_name = row.table_name,
            .row_key = row.row_key,
            .checkpoint_seen_server_version = checkpoint_seen_server_version,
            .fields = row.fields,
            .tombstone = row.tombstone,
        } };
        operation.assert_valid();
        return operation;
    }

    pub fn assert_valid(row: ORMapRow) void {
        assert(row.table_name.len > 0);
        assert(row.row_key.len > 0);
        assert(row.fields.count <= constants.crdt_fields_count_max);
        for (
            row.fields.field_keys[0..row.fields.count],
            row.fields.field_dots[0..row.fields.count],
        ) |field_key, dot| {
            assert_field_key_valid(field_key);
            dot.assert_valid();
        }
        row.tombstone.assert_valid();
    }

    const UserRowView = struct {
        row: *const ORMapRow,

        pub fn get(self: @This(), field_key: []const u8) ?JsonValueBytes {
            assert(field_key.len > 0);
            if (std.mem.eql(u8, field_key, "_key")) return self.row.row_key;
            if (self.row.fields.get(field_key)) |field| return field.value;
            return null;
        }
    };

    pub fn user_row_view(self: *const @This()) UserRowView {
        return .{ .row = self };
    }
};

pub fn apply_operation_to_row(row: *ORMapRow, operation: CRDTOperation) void {
    operation.assert_valid();
    row.assert_valid();
    assert_operation_targets_row(row, operation);
    assert_capacity_for_operation(row, operation);
    defer row.assert_valid();

    switch (operation) {
        .set_row => |set_row_operation| {
            if (row.tombstone.is_active()) {
                const seen_version = row.tombstone.version_vector
                    .get(set_row_operation.dot.client_id);
                if (seen_version != null and
                    set_row_operation.dot.version <= seen_version.?)
                {
                    return;
                }
            }

            for (
                set_row_operation.fields.field_keys[0..set_row_operation.fields.count],
                set_row_operation.fields.json_values[0..set_row_operation.fields.count],
            ) |field_key, json_value| {
                update_field(
                    .{
                        .field_key = field_key,
                        .json_value = json_value,
                        .dot = set_row_operation.dot,
                    },
                    row,
                );
            }
        },
        .remove_row => |remove_row_operation| {
            row.tombstone.merge_tombstone(remove_row_operation.tombstone);
            remove_fields_observed_by_tombstone(row);
        },
        .checkpoint_row => |checkpoint_row_operation| {
            row.tombstone.merge_tombstone(checkpoint_row_operation.tombstone);
            remove_fields_observed_by_tombstone(row);

            const fields = checkpoint_row_operation.fields;
            for (
                fields.field_keys[0..fields.count],
                fields.json_values[0..fields.count],
                fields.field_dots[0..fields.count],
            ) |field_key, json_value, dot| {
                if (row.tombstone.observes(dot)) continue;
                update_field(
                    .{
                        .field_key = field_key,
                        .json_value = json_value,
                        .dot = dot,
                    },
                    row,
                );
            }
        },
    }
}

fn remove_fields_observed_by_tombstone(row: *ORMapRow) void {
    row.assert_valid();
    defer row.assert_valid();

    var index: usize = 0;
    while (index < row.fields.count) {
        if (row.tombstone.observes(row.fields.field_dots[index])) {
            row.fields.remove_index(index);
            // Do not increment, a new index shifted into this index
        } else {
            index += 1;
        }
    }
}

fn assert_operation_targets_row(row: *const ORMapRow, operation: CRDTOperation) void {
    row.assert_valid();
    operation.assert_valid();

    switch (operation) {
        .set_row => |set_row_operation| {
            assert(std.mem.eql(u8, row.table_name, set_row_operation.table_name));
            assert(std.mem.eql(u8, row.row_key, set_row_operation.row_key));
        },
        .remove_row => |remove_row_operation| {
            assert(std.mem.eql(u8, row.table_name, remove_row_operation.table_name));
            assert(std.mem.eql(u8, row.row_key, remove_row_operation.row_key));
        },
        .checkpoint_row => |checkpoint_row_operation| {
            assert(std.mem.eql(u8, row.table_name, checkpoint_row_operation.table_name));
            assert(std.mem.eql(u8, row.row_key, checkpoint_row_operation.row_key));
        },
    }
}

const FieldUpdate = struct { field_key: []const u8, json_value: JsonValueBytes, dot: Dot };

fn update_field(field_update: FieldUpdate, row: *ORMapRow) void {
    assert_field_key_valid(field_update.field_key);
    field_update.dot.assert_valid();
    row.assert_valid();
    defer row.assert_valid();

    // Keep the newest write from each client; get() selects the visible winner.
    row.fields.put(field_update.field_key, field_update.json_value, field_update.dot);
}

//  ------------------------------------------------------------------
//  Assert helpers
//  ------------------------------------------------------------------
fn assert_capacity_for_operation(row: *const ORMapRow, operation: CRDTOperation) void {
    row.assert_valid();
    operation.assert_valid();

    switch (operation) {
        .set_row => |set_row_operation| {
            var missing_fields_count: @TypeOf(row.fields.count) = 0;
            for (set_row_operation.fields.field_keys[0..set_row_operation.fields.count]) |field_key| {
                if (row.fields.get_client_index(field_key, set_row_operation.dot.client_id) == null) missing_fields_count += 1;
            }
            assert(constants.crdt_fields_count_max >= row.fields.count + missing_fields_count);
        },
        .remove_row => |remove_row_operation| {
            var missing_version_vector_entries_count: usize = 0;
            const remove_version_vector = remove_row_operation.tombstone.version_vector;
            for (remove_version_vector.client_ids[0..remove_version_vector.count]) |client_id| {
                if (!row.tombstone.version_vector.contains(client_id)) missing_version_vector_entries_count += 1;
            }
            assert(constants.crdt_tombstone_vectors_count_max >= row.tombstone.version_vector.count + missing_version_vector_entries_count);
        },
        .checkpoint_row => |checkpoint_row_operation| {
            const checkpoint_fields = checkpoint_row_operation.fields;
            var missing_fields_count: @TypeOf(row.fields.count) = 0;
            for (
                checkpoint_fields.field_keys[0..checkpoint_fields.count],
                checkpoint_fields.field_dots[0..checkpoint_fields.count],
            ) |field_key, dot| {
                if (row.fields.get_client_index(field_key, dot.client_id) == null) missing_fields_count += 1;
            }
            assert(constants.crdt_fields_count_max >= row.fields.count + missing_fields_count);

            var missing_version_vector_entries_count: usize = 0;
            const checkpoint_version_vector = checkpoint_row_operation.tombstone.version_vector;
            for (checkpoint_version_vector.client_ids[0..checkpoint_version_vector.count]) |client_id| {
                if (!row.tombstone.version_vector.contains(client_id)) missing_version_vector_entries_count += 1;
            }
            assert(constants.crdt_tombstone_vectors_count_max >= row.tombstone.version_vector.count + missing_version_vector_entries_count);
        },
    }
}
fn assert_version_vector_valid(version_vector: VersionVector) void {
    for (version_vector.client_ids[0..version_vector.count], version_vector.client_versions[0..version_vector.count]) |client_id, version| {
        assert(!std.mem.allEqual(u8, &client_id, 0));
        assert(version >= 0);
    }
}

fn assert_field_key_valid(field_key: []const u8) void {
    assert(field_key.len > 0);
    assert(!std.mem.eql(u8, field_key, "_key"));
}

//  ------------------------------------------------------------------
//  Tests
//  ------------------------------------------------------------------
fn test_client_id(client_id_bytes: []const u8) ClientId.Bytes {
    assert(client_id_bytes.len <= @sizeOf(ClientId.Bytes));

    var client_id = @as([@sizeOf(ClientId.Bytes)]u8, @splat(0));
    @memcpy(client_id[0..client_id_bytes.len], client_id_bytes);
    return client_id;
}

test "remove only observed winner preserves concurrent contender" {
    const a = test_client_id("a");
    const b = test_client_id("b");
    var row = ORMapRow{
        .table_name = "users",
        .row_key = "r",
        .fields = .{},
        .tombstone = .{ .dot = null },
    };
    var values = SetRowOperationFields{};
    values.put("name", "\"A\"");
    apply_operation_to_row(&row, .{ .set_row = .{
        .table_name = "users",
        .row_key = "r",
        .fields = values,
        .dot = .{ .client_id = a, .version = 1 },
    } });
    values.put("name", "\"B\"");
    apply_operation_to_row(&row, .{ .set_row = .{
        .table_name = "users",
        .row_key = "r",
        .fields = values,
        .dot = .{ .client_id = b, .version = 1 },
    } });
    var tombstone = Tombstone{ .dot = .{ .client_id = b, .version = 2 } };
    tombstone.version_vector.put_client_version_max(b, 1);
    apply_operation_to_row(&row, .{ .remove_row = .{
        .table_name = "users",
        .row_key = "r",
        .tombstone = tombstone,
    } });
    try std.testing.expect(row.fields.get("name") != null);
    try std.testing.expectEqualStrings("\"A\"", row.fields.get("name").?.value);
}

test "remove_row removes adjacent observed fields" {
    const client_a = test_client_id("client_a");
    const remover = test_client_id("remover");

    var row = ORMapRow{
        .table_name = "users",
        .row_key = "row-1",
        .fields = .{},
        .tombstone = .{ .dot = null, .version_vector = .{} },
    };

    row.fields.put("name", "\"Max\"", .{ .client_id = client_a, .version = 1 });
    row.fields.put("age", "42", .{ .client_id = client_a, .version = 2 });
    row.fields.put("city", "\"London\"", .{ .client_id = client_a, .version = 3 });

    var tombstone = Tombstone{
        .dot = .{ .client_id = remover, .version = 1 },
        .version_vector = .{},
    };
    tombstone.version_vector.put_client_version_max(client_a, 3);

    apply_operation_to_row(&row, .{ .remove_row = .{
        .table_name = "users",
        .row_key = "row-1",
        .tombstone = tombstone,
    } });

    try std.testing.expectEqual(@as(usize, 0), row.fields.count);
}

test "RowFieldRegisters put get remove and clear" {
    var fields = RowFieldRegisters{};
    const client_id = test_client_id("client_1");
    const first_dot = Dot{ .client_id = client_id, .version = 1 };
    const second_dot = Dot{ .client_id = client_id, .version = 2 };
    const third_dot = Dot{ .client_id = client_id, .version = 3 };

    fields.put("name", "\"max\"", first_dot);
    fields.put("age", "31", second_dot);

    try std.testing.expect(fields.contains("name"));
    try std.testing.expect(fields.contains("age"));
    try std.testing.expectEqualStrings("\"max\"", fields.get("name").?.value);
    try std.testing.expectEqualStrings("31", fields.get("age").?.value);

    fields.put("name", "\"maxwell\"", third_dot);
    try std.testing.expectEqualStrings("\"maxwell\"", fields.get("name").?.value);
    try std.testing.expectEqual(@as(i32, 3), fields.get("name").?.dot.version);

    try std.testing.expect(fields.remove("name"));
    try std.testing.expect(!fields.contains("name"));
    try std.testing.expect(fields.contains("age"));

    try std.testing.expect(fields.remove("age"));
    try std.testing.expect(!fields.remove("missing"));
    fields.clear();
    try std.testing.expectEqual(@as(usize, 0), fields.count);
}

test "ClientId parses and formats canonical UUID strings" {
    const client_id = try ClientId.from_string("0d676a81-7600-4afb-95ff-e6925cffb955");
    try std.testing.expectEqualSlices(u8, &.{
        0x0d, 0x67, 0x6a, 0x81, 0x76, 0x00, 0x4a, 0xfb,
        0x95, 0xff, 0xe6, 0x92, 0x5c, 0xff, 0xb9, 0x55,
    }, &client_id);

    const formatted = ClientId.to_string(client_id);
    try std.testing.expectEqualStrings("0d676a81-7600-4afb-95ff-e6925cffb955", &formatted);

    const uppercase = try ClientId.from_string("0D676A81-7600-4AFB-95FF-E6925CFFB955");
    try std.testing.expectEqualSlices(u8, &client_id, &uppercase);
}

test "ClientId.from_string rejects malformed UUID strings" {
    try std.testing.expectError(error.InvalidClientIdString, ClientId.from_string("too short"));
    try std.testing.expectError(error.InvalidClientIdString, ClientId.from_string("0d676a81_7600-4afb-95ff-e6925cffb955"));
    try std.testing.expectError(error.InvalidClientIdString, ClientId.from_string("0d676a81-7600-4afb-95ff-e6925cffb95g"));
}

test "to_user_row" {
    var fields = RowFieldRegisters{};
    fields.put("name", "\"max\"", .{ .client_id = test_client_id("client_1"), .version = 1 });
    fields.put("age", "31", .{ .client_id = test_client_id("client_1"), .version = 0 });

    const row_key = "key-1";
    const row = ORMapRow{
        .table_name = "test",
        .row_key = row_key,
        .fields = fields,
        .tombstone = .{ .dot = null, .version_vector = .{} },
    };

    const user_row = row.user_row_view();
    try std.testing.expectEqualStrings("\"max\"", user_row.get("name").?);
    try std.testing.expectEqualStrings("31", user_row.get("age").?);
    try std.testing.expectEqualStrings(row_key, user_row.get("_key").?);
}

test "apply_operation_to_row applies set_row set and remove_row to same row" {
    var row = ORMapRow{
        .table_name = "test",
        .row_key = "key-1",
        .fields = .{},
        .tombstone = .{ .dot = null, .version_vector = .{} },
    };

    var set_row_fields = SetRowOperationFields{};
    set_row_fields.put("name", "\"max\"");
    set_row_fields.put("age", "31");

    apply_operation_to_row(&row, .{ .set_row = .{
        .table_name = "test",
        .row_key = "key-1",
        .fields = set_row_fields,
        .dot = .{ .client_id = test_client_id("client_1"), .version = 1 },
    } });

    try std.testing.expectEqual(@as(usize, 2), row.fields.count);
    try std.testing.expectEqualStrings("\"max\"", row.fields.get("name").?.value);
    try std.testing.expectEqualStrings("31", row.fields.get("age").?.value);

    var patch_fields = SetRowOperationFields{};
    patch_fields.put("name", "\"maxwell\"");
    apply_operation_to_row(&row, .{ .set_row = .{
        .table_name = "test",
        .row_key = "key-1",
        .fields = patch_fields,
        .dot = .{ .client_id = test_client_id("client_1"), .version = 2 },
    } });

    try std.testing.expectEqualStrings("\"maxwell\"", row.fields.get("name").?.value);
    try std.testing.expectEqual(@as(i32, 2), row.fields.get("name").?.dot.version);

    var remove_version_vector = VersionVector{};
    remove_version_vector.put_client_version_max(test_client_id("client_1"), 2);

    apply_operation_to_row(&row, .{ .remove_row = .{
        .table_name = "test",
        .row_key = "key-1",
        .tombstone = .{
            .dot = .{ .client_id = test_client_id("client_1"), .version = 3 },
            .version_vector = remove_version_vector,
        },
    } });

    try std.testing.expectEqual(@as(usize, 0), row.fields.count);
    try std.testing.expect(row.tombstone.is_active());
}

test "checkpoint replay matches every four-step history of two clients and two fields" {
    const Action = enum { a_x, b_x, a_y, b_y, a_remove, b_remove, a_remove_local, b_remove_local, checkpoint };
    const actions = std.enums.values(Action);
    const clients = [_]ClientId.Bytes{ test_client_id("a"), test_client_id("b") };
    const values = [_][]const u8{ "1", "2", "3", "4" };
    const empty = ORMapRow{ .table_name = "users", .row_key = "r", .fields = .{}, .tombstone = .{ .dot = null } };

    // Each base-nine digit picks one action. Shorter histories are checked as prefixes.
    for (0..std.math.pow(usize, actions.len, values.len)) |history| {
        var remaining = history;
        var full = empty;
        var compacted = empty;
        var last_write = [_]i32{ 0, 0 };
        for (values, 1..) |value, step| {
            const action = actions[remaining % actions.len];
            remaining /= actions.len;
            errdefer std.debug.print("history {d}, step {d}: {t}\n", .{ history, step, action });
            if (action == .checkpoint) {
                const checkpoint = compacted.checkpoint_for_row(@intCast(step));
                compacted = empty;
                apply_operation_to_row(&compacted, checkpoint);
            } else {
                const client = @backingInt(action) % 2;
                const dot = Dot{ .client_id = clients[client], .version = @intCast(step) };
                const operation: CRDTOperation = switch (action) {
                    .a_x, .b_x, .a_y, .b_y => blk: {
                        last_write[client] = dot.version;
                        var fields = SetRowOperationFields{};
                        fields.put(if (action == .a_x or action == .b_x) "x" else "y", value);
                        break :blk .{ .set_row = .{ .table_name = "users", .row_key = "r", .fields = fields, .dot = dot } };
                    },
                    .a_remove, .b_remove, .a_remove_local, .b_remove_local => blk: {
                        var tombstone = Tombstone{ .dot = dot };
                        if (action == .a_remove or action == .b_remove) {
                            tombstone = full.tombstone_for_remove(dot);
                        } else if (last_write[client] > 0) {
                            tombstone.version_vector.put_client_version_max(dot.client_id, last_write[client]);
                        }
                        break :blk .{ .remove_row = .{ .table_name = "users", .row_key = "r", .tombstone = tombstone } };
                    },
                    .checkpoint => unreachable,
                };
                apply_operation_to_row(&full, operation);
                apply_operation_to_row(&compacted, operation);
            }

            try std.testing.expectEqual(full.tombstone.dot, compacted.tombstone.dot);
            try std.testing.expectEqual(full.fields.count, compacted.fields.count);
            for (clients) |client_id| {
                try std.testing.expectEqual(full.tombstone.version_vector.get(client_id), compacted.tombstone.version_vector.get(client_id));
                for ([_][]const u8{ "x", "y" }) |key| {
                    const expected = full.fields.get_client_index(key, client_id);
                    const actual = compacted.fields.get_client_index(key, client_id);
                    try std.testing.expectEqual(expected != null, actual != null);
                    if (expected) |index| {
                        try std.testing.expectEqual(full.fields.field_dots[index], compacted.fields.field_dots[actual.?]);
                        try std.testing.expectEqualStrings(full.fields.json_values[index], compacted.fields.json_values[actual.?]);
                    }
                }
            }
        }
    }
}

test "checkpoint_row compacts a row log into an equivalent row" {
    const a = test_client_id("a");
    const b = test_client_id("b");
    const c = test_client_id("c");
    var source = ORMapRow{
        .table_name = "users",
        .row_key = "r",
        .fields = .{},
        .tombstone = .{ .dot = null },
    };

    var name_from_a = SetRowOperationFields{};
    name_from_a.put("name", "\"A\"");
    const set_city_from_c = blk: {
        var city_from_c = SetRowOperationFields{};
        city_from_c.put("city", "\"Lund\"");
        break :blk CRDTOperation{ .set_row = .{
            .table_name = "users",
            .row_key = "r",
            .fields = city_from_c,
            .dot = .{ .client_id = c, .version = 1 },
        } };
    };
    apply_operation_to_row(&source, .{ .set_row = .{
        .table_name = "users",
        .row_key = "r",
        .fields = name_from_a,
        .dot = .{ .client_id = a, .version = 1 },
    } });
    var name_from_b = SetRowOperationFields{};
    name_from_b.put("name", "\"B\"");
    apply_operation_to_row(&source, .{ .set_row = .{
        .table_name = "users",
        .row_key = "r",
        .fields = name_from_b,
        .dot = .{ .client_id = b, .version = 2 },
    } });
    apply_operation_to_row(&source, set_city_from_c);
    var tombstone = Tombstone{ .dot = .{ .client_id = c, .version = 3 } };
    tombstone.version_vector.put_client_version_max(c, 1);
    apply_operation_to_row(&source, .{ .remove_row = .{
        .table_name = "users",
        .row_key = "r",
        .tombstone = tombstone,
    } });

    var compacted = ORMapRow{
        .table_name = "users",
        .row_key = "r",
        .fields = .{},
        .tombstone = .{ .dot = null },
    };
    apply_operation_to_row(&compacted, source.checkpoint_for_row(4));

    try std.testing.expectEqualStrings("\"B\"", compacted.fields.get("name").?.value);
    try std.testing.expect(!compacted.fields.contains("city"));
    try std.testing.expect(std.meta.eql(source.tombstone, compacted.tombstone));

    // The checkpoint tombstone still drops a replayed write it observed.
    apply_operation_to_row(&compacted, set_city_from_c);
    try std.testing.expect(!compacted.fields.contains("city"));

    // A remove that observed only the winner reveals the kept contender.
    var remove_b = Tombstone{ .dot = .{ .client_id = b, .version = 5 } };
    remove_b.version_vector.put_client_version_max(b, 2);
    apply_operation_to_row(&compacted, .{ .remove_row = .{
        .table_name = "users",
        .row_key = "r",
        .tombstone = remove_b,
    } });
    try std.testing.expect(compacted.fields.get("name") != null);
    try std.testing.expectEqualStrings("\"A\"", compacted.fields.get("name").?.value);
}

test "checkpoint_row merges into a row with concurrent writes" {
    const a = test_client_id("a");
    const c = test_client_id("c");
    const d = test_client_id("d");

    var checkpointed = ORMapRow{
        .table_name = "users",
        .row_key = "r",
        .fields = .{},
        .tombstone = .{ .dot = null },
    };
    checkpointed.fields.put("name", "\"A\"", .{ .client_id = a, .version = 2 });
    checkpointed.tombstone = .{ .dot = .{ .client_id = a, .version = 3 } };
    checkpointed.tombstone.version_vector.put_client_version_max(c, 1);
    const checkpoint = checkpointed.checkpoint_for_row(4);

    var row = ORMapRow{
        .table_name = "users",
        .row_key = "r",
        .fields = .{},
        .tombstone = .{ .dot = null },
    };
    row.fields.put("name", "\"D\"", .{ .client_id = d, .version = 5 });
    row.fields.put("age", "31", .{ .client_id = c, .version = 1 });
    row.fields.put("city", "\"Lund\"", .{ .client_id = c, .version = 2 });

    apply_operation_to_row(&row, checkpoint);
    apply_operation_to_row(&row, checkpoint);

    try std.testing.expectEqualStrings("\"D\"", row.fields.get("name").?.value);
    try std.testing.expect(row.fields.get_client_index("name", a) != null);
    try std.testing.expect(!row.fields.contains("age"));
    try std.testing.expectEqualStrings("\"Lund\"", row.fields.get("city").?.value);
    try std.testing.expectEqual(@as(usize, 3), row.fields.count);
    try std.testing.expect(row.tombstone.is_active());
}
