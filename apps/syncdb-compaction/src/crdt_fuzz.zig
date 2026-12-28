const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const FRNG = @import("FRNG");
const syncdb_compaction = @import("syncdb_compaction");
const constants = @import("config").constants;

const crdt = syncdb_compaction.crdt;
const crdt_pools = syncdb_compaction.crdt_pools;
const KiB = stdx.KiB;

pub fn main(frng: *FRNG, arena: std.mem.Allocator) !void {
    std.log.info("fuzzer={s}", .{"crdt"});
    var row_pool = try crdt_pools.ORMapRowPool.init(arena, 2);
    var operation_pool = try crdt_pools.CRDTOperationPool.init(arena, 10);

    const table_name = try FRNG.bytes(frng, 10);
    const row_key = try FRNG.bytes(frng, 10);
    const row_slot = try row_pool.acquire();
    defer row_pool.release(row_slot);
    try row_slot.init_row(table_name, row_key);
    const compacted_row_slot = try row_pool.acquire();
    defer row_pool.release(compacted_row_slot);
    try compacted_row_slot.init_row(table_name, row_key);

    var iteration: i32 = 0;
    while (true) {
        iteration += 1;
        assert(iteration > 0);
        assert(iteration < 1_000_000);

        const client_index = try FRNG.int_inclusive(frng, u8, 3);
        var client_id_bytes: crdt.ClientId.Bytes = @splat(0);
        client_id_bytes[0] = client_index + 1;

        const fake_uuid = crdt.ClientId.to_string(client_id_bytes);
        const client_id = try crdt.ClientId.from_string(&fake_uuid);
        const dot: crdt.Dot = .{
            .client_id = client_id,
            .version = iteration,
        };

        const operation_slot = try operation_pool.acquire();
        defer operation_pool.release(operation_slot);
        const operation_kind = try FRNG.weighted(frng, .{
            .set_row = 9,
            .remove_row = 1,
            .checkpoint_row = 1,
        });
        switch (operation_kind) {
            .set_row => {
                const field_key = try FRNG.bytes(frng, 10);

                var json_value_buffer: [constants.crdt_json_value_byte_capacity]u8 =
                    undefined;
                const json_value = try random_json_value(frng, json_value_buffer[0..], 2);

                try operation_slot.init_set_row_operation(
                    table_name,
                    row_key,
                    dot,
                    &.{.{
                        .field_key = field_key,
                        .json_value = json_value,
                    }},
                );
            },
            .remove_row => try operation_slot.init_remove_row_operation(
                table_name,
                row_key,
                row_slot.row.tombstone_for_remove(dot),
            ),
            .checkpoint_row => {
                try compact_row(row_slot, compacted_row_slot, iteration);
                continue;
            },
        }

        apply_operation_to_rows(row_slot, compacted_row_slot, operation_slot.operation);
    }
}

/// The compacted row receives only the latest checkpoint and the operations
/// after it, so it must always match the row that received the full log.
fn compact_row(
    row_slot: *crdt_pools.ORMapRowPoolSlot,
    compacted_row_slot: *crdt_pools.ORMapRowPoolSlot,
    checkpoint_seen_server_version: i64,
) !void {
    assert(row_slot != compacted_row_slot);
    assert(checkpoint_seen_server_version >= 0);

    const checkpoint = row_slot.row.checkpoint_for_row(checkpoint_seen_server_version);
    try compacted_row_slot.init_row(row_slot.row.table_name, row_slot.row.row_key);
    // Applying the same checkpoint twice must not change the compacted row.
    crdt.apply_operation_to_row(&compacted_row_slot.row, checkpoint);
    apply_operation_to_rows(row_slot, compacted_row_slot, checkpoint);
}

fn apply_operation_to_rows(
    row_slot: *crdt_pools.ORMapRowPoolSlot,
    compacted_row_slot: *crdt_pools.ORMapRowPoolSlot,
    operation: crdt.CRDTOperation,
) void {
    assert(row_slot != compacted_row_slot);
    crdt.apply_operation_to_row(&row_slot.row, operation);
    crdt.apply_operation_to_row(&compacted_row_slot.row, operation);
    assert_rows_equivalent(&row_slot.row, &compacted_row_slot.row);
}

fn assert_rows_equivalent(row: *const crdt.ORMapRow, other_row: *const crdt.ORMapRow) void {
    row.assert_valid();
    other_row.assert_valid();

    assert(row.fields.count == other_row.fields.count);
    for (
        row.fields.field_keys[0..row.fields.count],
        row.fields.json_values[0..row.fields.count],
        row.fields.field_dots[0..row.fields.count],
    ) |field_key, json_value, dot| {
        const other_index = other_row.fields.get_client_index(field_key, dot.client_id).?;
        assert(std.meta.eql(other_row.fields.field_dots[other_index], dot));
        assert(std.mem.eql(u8, other_row.fields.json_values[other_index], json_value));
    }

    assert(std.meta.eql(row.tombstone.dot, other_row.tombstone.dot));
    const version_vector = row.tombstone.version_vector;
    assert(version_vector.count == other_row.tombstone.version_vector.count);
    for (
        version_vector.client_ids[0..version_vector.count],
        version_vector.client_versions[0..version_vector.count],
    ) |client_id, version| {
        assert(other_row.tombstone.version_vector.get(client_id).? == version);
    }
}

fn random_json_value(frng: *FRNG, out: []u8, depth: u8) ![]const u8 {
    assert(depth >= 0);
    assert(depth <= 4);
    const max_tag: u8 = if (depth == 0) 3 else 4;
    const tag = try FRNG.int_inclusive(frng, u8, max_tag);

    return switch (tag) {
        0 => try std.fmt.bufPrint(out, "null", .{}),
        1 => try std.fmt.bufPrint(out, "{}", .{try FRNG.int(frng, u32)}),
        2 => try std.fmt.bufPrint(out, "{s}", .{
            if (try FRNG.boolean(frng))
                "true"
            else
                "false",
        }),
        3 => blk: {
            const b = try FRNG.array(frng, 8);
            const hex = std.fmt.bytesToHex(b, .lower);
            break :blk try std.fmt.bufPrint(out, "\"{s}\"", .{hex[0..]});
        },
        else => blk: {
            var left_buf: [128]u8 = undefined;
            var right_buf: [128]u8 = undefined;
            const left = try random_json_value(frng, left_buf[0..], depth - 1);
            const right = try random_json_value(frng, right_buf[0..], depth - 1);

            break :blk try std.fmt.bufPrint(
                out,
                "{{\"{}\":{s},\"{}\":{s},\"ok\":{s}}}",
                .{
                    try FRNG.int(frng, u16),                         left,
                    try FRNG.int(frng, u16),                         right,
                    if (try FRNG.boolean(frng)) "true" else "false",
                },
            );
        },
    };
}
