//! Read-only client for syncdb-server's existing subprocess simulator protocol.
const std = @import("std");
const assert = std.debug.assert;
const compaction = @import("syncdb_compaction");
const protocol = compaction.sync_protocol;
const TableState = compaction.TableState;

const Client = struct {
    db_name: []const u8,
    client_id: []const u8,
    cursor: i64 = -1,
    tables: [2]TableState,

    fn receive(self: *Client, arena: std.mem.Allocator, body: []const u8) !void {
        assert(self.client_id.len > 0);
        assert(self.cursor >= -1);
        const response = protocol.parse_response(arena, body, .{
            .client_id = self.client_id,
            .base_server_version = self.cursor,
            .tenant_id = null,
        }) catch |failure| switch (failure) {
            error.InvalidSyncResponse, error.ResponseIntegrityFailed => return,
            else => return failure,
        };
        for (response.operations) |operation| {
            for (&self.tables) |*table| try table.apply_operation_json(operation);
        }
        self.cursor = response.latestServerVersion;
    }

    fn handle(
        self: *Client,
        arena: std.mem.Allocator,
        message: std.json.Value,
        writer: *std.Io.Writer,
    ) !bool {
        assert(self.db_name.len > 0);
        assert(self.tables.len == 2);
        if (message != .array or message.array.items.len == 0) return error.InvalidMessage;
        const items = message.array.items;
        const kind = items[0].string;
        if (std.mem.eql(u8, kind, "Close_msg")) return false;
        if (std.mem.eql(u8, kind, "Send_sync_request_msg")) {
            try writer.writeAll("[\"SyncRequest\",");
            try protocol.write_empty_request(writer, .{
                .tenant_id = "sim-user",
                .db_name = self.db_name,
                .client_id = self.client_id,
                .last_seen_server_version = self.cursor,
            });
            try writer.writeAll("]\n");
        } else if (std.mem.eql(u8, kind, "Receive_sync_response_msg")) {
            try self.receive(arena, items[1].string);
            try writer.writeAll("[\"Ack\"]\n");
        } else if (std.mem.eql(u8, kind, "Query_msg")) {
            const target = if (items[1] == .array)
                items[1].array.items[0].string
            else
                items[1].string;
            const table = if (std.mem.eql(u8, target, "users"))
                &self.tables[0]
            else if (std.mem.eql(u8, target, "posts"))
                &self.tables[1]
            else
                return error.InvalidTable;
            try writer.writeAll("[\"Snapshot\",");
            try table.write_json(writer);
            try writer.writeAll("]\n");
        } else return error.UnsupportedMessage;
        try writer.flush();
        return true;
    }
};

pub fn main(init: std.process.Init) !void {
    const gpa = std.heap.page_allocator;
    const arguments = try init.minimal.args.toSlice(init.arena.allocator());
    if (arguments.len != 3) return error.ExpectedDatabaseAndClientId;
    var client: Client = .{
        .db_name = arguments[1],
        .client_id = arguments[2],
        .tables = undefined,
    };
    client.tables[0] = try TableState.init(gpa, .{ .table_name = "users", .row_capacity = 1 });
    defer client.tables[0].deinit();
    client.tables[1] = try TableState.init(gpa, .{ .table_name = "posts", .row_capacity = 1 });
    defer client.tables[1].deinit();
    const input_buffer = try gpa.alloc(u8, protocol.response_limit_bytes);
    defer gpa.free(input_buffer);
    var reader = std.Io.File.stdin().reader(init.io, input_buffer);
    var output_buffer: [4096]u8 = undefined;
    var output = std.Io.File.stdout().writer(init.io, &output_buffer);
    while (try reader.interface.takeDelimiter('\n')) |line| {
        var scratch = std.heap.ArenaAllocator.init(gpa);
        defer scratch.deinit();
        const message = try std.json.parseFromSliceLeaky(
            std.json.Value,
            scratch.allocator(),
            line,
            .{ .parse_numbers = false },
        );
        if (!try client.handle(scratch.allocator(), message, &output.interface)) return;
    }
}
