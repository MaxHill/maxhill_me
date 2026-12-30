const std = @import("std");
const assert = std.debug.assert;
const zqlite = @import("zqlite");
const auth = @import("o-auth/o-auth.zig");

conn: zqlite.Conn,

pub fn init(arena: std.mem.Allocator, env: *const std.process.Environ.Map) !@This() {
    const data_home = env.get("XDG_DATA_HOME") orelse blk: {
        const home = env.get("HOME") orelse return error.MissingHomeEnvironmentVariable;
        break :blk try std.fmt.allocPrint(arena, "{s}/.local/share", .{home});
    };
    // TODO(max): rename database
    const db_name = "test3.sqlite";
    const path = try std.fmt.allocPrintSentinel(arena, "{s}/{s}", .{ data_home, db_name }, 0);
    assert(!std.mem.startsWith(u8, path, "/" ++ db_name));

    const db = try open(path);
    errdefer db.deinit();

    try db.migrate();
    return db;
}

fn open(path: [:0]const u8) !@This() {
    assert(path.len > 0);
    assert(std.mem.findScalar(u8, path, 0) == null);
    const flags = zqlite.OpenFlags.Create | zqlite.OpenFlags.EXResCode;
    const conn = try zqlite.open(path, flags);
    // A newly opened connection must not report a previous write.
    assert(conn.changes() == 0);
    return .{ .conn = conn };
}

pub fn deinit(self: @This()) void {
    assert(zqlite.c.sqlite3_next_stmt(self.conn.conn, null) == null);
    assert(zqlite.c.sqlite3_get_autocommit(self.conn.conn) != 0);
    self.conn.close();
}

fn migrate(self: @This()) !void {
    const writes = zqlite.c.sqlite3_total_changes64(self.conn.conn);
    defer assert(zqlite.c.sqlite3_total_changes64(self.conn.conn) == writes);
    defer assert(zqlite.c.sqlite3_get_autocommit(self.conn.conn) != 0);

    //  Auth table
    //  ------------------------------------------------------------------------
    try self.conn.exec(
        \\ CREATE TABLE IF NOT EXISTS auth_tokens
        \\ (
        \\   stable_id INTEGER PRIMARY KEY CHECK (stable_id = 1),
        \\   access_token TEXT NOT NULL UNIQUE,
        \\   refresh_token TEXT UNIQUE,
        \\   token_type TEXT NOT NULL,
        \\   expires_in INTEGER NOT NULL,
        \\   issued_at INTEGER NOT NULL,
        \\   scope TEXT
        \\ )
    , .{});
    try self.validate_schema("auth_tokens", .{
        .{ "stable_id", "INTEGER" },
        .{ "access_token", "TEXT" },
        .{ "refresh_token", "TEXT" },
        .{ "token_type", "TEXT" },
        .{ "expires_in", "INTEGER" },
        .{ "issued_at", "INTEGER" },
        .{ "scope", "TEXT" },
    });
}

fn validate_schema(self: @This(), table_name: []const u8, comptime expected_columns: anytype) !void {
    assert(table_name.len > 0);
    comptime assert(expected_columns.len > 0);
    var columns = try self.conn.rows("SELECT * FROM pragma_table_info(?1) ORDER BY cid", .{table_name});
    defer columns.deinit();
    inline for (expected_columns) |expected| {
        const column = columns.next() orelse {
            if (columns.err) |failure| return failure;
            return error.MissingColumn;
        };
        if (!std.mem.eql(u8, column.text(1), expected[0]) or
            !std.ascii.eqlIgnoreCase(column.text(2), expected[1]))
        {
            return error.InvalidSchema;
        }
    }
    if (columns.next() != null) return error.InvalidSchema;
    if (columns.err) |failure| return failure;
}

pub fn insert_auth_token(self: @This(), token: auth.OAuth2Token) !void {
    token.assert_valid();
    // Every saved token must fit back into the caller's fixed read buffer.
    const size = token.access_token.len + token.token_type.len +
        (if (token.refresh_token) |refresh| refresh.len else 0) +
        (if (token.scope) |scope| scope.len else 0);
    if (size > auth.token_buffer_size) return error.TokenTooLarge;

    try self.conn.exec(
        \\INSERT INTO auth_tokens (
        \\  stable_id,
        \\  access_token, refresh_token, token_type,
        \\  expires_in, issued_at, scope
        \\) values (
        \\  1,
        \\  :access_token, :refresh_token, :token_type,
        \\  :expires_in, :issued_at, :scope
        \\)
        \\ ON CONFLICT(stable_id) DO UPDATE SET
        \\  access_token = excluded.access_token,
        \\  refresh_token = excluded.refresh_token,
        \\  token_type = excluded.token_type,
        \\  expires_in = excluded.expires_in,
        \\  issued_at = excluded.issued_at,
        \\  scope = excluded.scope;
    , .{
        .access_token = token.access_token,
        .refresh_token = token.refresh_token,
        .token_type = token.token_type,
        .expires_in = token.expires_in,
        .issued_at = token.issued_at,
        .scope = token.scope,
    });

    assert(self.conn.changes() == 1);
}

pub fn get_latest_auth_token(
    self: @This(),
    token_buffer: []u8,
) !?auth.OAuth2Token {
    assert(token_buffer.len >= auth.token_buffer_size);
    var token_buffer_allocator = std.heap.FixedBufferAllocator.init(token_buffer);
    var token_allocator = token_buffer_allocator.allocator();
    const query =
        \\ SELECT access_token, refresh_token, token_type,
        \\ expires_in, issued_at, scope
        \\ FROM auth_tokens
        \\ WHERE stable_id = 1;
    ;
    if (try self.conn.row(query, .{})) |row| {
        defer row.deinit();

        var token: auth.OAuth2Token = undefined;
        token.access_token = try token_allocator.dupe(u8, row.text(0));
        token.refresh_token = if (row.nullableText(1)) |refresh|
            try token_allocator.dupe(u8, refresh)
        else
            null;
        token.token_type = try token_allocator.dupe(u8, row.text(2));
        token.expires_in = row.nullableInt(3);
        token.issued_at = row.int(4);
        token.scope = if (row.nullableText(5)) |scope|
            try token_allocator.dupe(u8, scope)
        else
            null;

        // SQLite releases the row on return. Only the caller's storage survives.
        for ([_]?[]const u8{ token.access_token, token.refresh_token, token.token_type, token.scope }) |field| {
            const bytes = field orelse continue;
            if (bytes.len > 0) assert(token_buffer_allocator.ownsSlice(@constCast(bytes)));
        }
        return token;
    }

    return null;
}

//  ------------------------------------------------------------------------
//  Tests
//  ------------------------------------------------------------------------

test "an empty database returns no token and oversized writes preserve the saved token" {
    const db = try open(":memory:");
    defer db.deinit();
    try db.migrate();
    var buffer: [auth.token_buffer_size]u8 = undefined;
    try std.testing.expect(try db.get_latest_auth_token(&buffer) == null);

    const access_token: [auth.token_buffer_size - "Bearer".len - "scope".len]u8 = @splat('a');
    const token: auth.OAuth2Token = .{
        .access_token = &access_token,
        .scope = "scope",
        .expires_in = 3600,
        .issued_at = 100,
    };
    try db.insert_auth_token(token);
    var oversized = token;
    oversized.refresh_token = "x";
    try std.testing.expectError(error.TokenTooLarge, db.insert_auth_token(oversized));
    const saved = (try db.get_latest_auth_token(&buffer)) orelse return error.MissingAuthToken;
    try std.testing.expectEqualStrings(token.access_token, saved.access_token);
}

test "auth token round trip distinguishes missing and empty fields" {
    const db = try open(":memory:");
    defer db.deinit();
    try db.migrate();

    var buffer: [auth.token_buffer_size]u8 = undefined;
    for ([_]?[]const u8{ null, "" }, [_]?[]const u8{ "", null }) |refresh_token, scope| {
        const token: auth.OAuth2Token = .{
            .access_token = "access-token",
            .refresh_token = refresh_token,
            .scope = scope,
            .expires_in = 3600,
            .issued_at = 100,
        };
        try db.insert_auth_token(token);
        const saved = (try db.get_latest_auth_token(&buffer)) orelse return error.MissingAuthToken;
        try std.testing.expectEqualDeep(token, saved);
    }
}

test "repeating migration preserves the saved auth token" {
    const db = try open(":memory:");
    defer db.deinit();

    try db.migrate();
    const token: auth.OAuth2Token = .{
        .access_token = "O'Brien; -- Ғанима",
        .refresh_token = "refresh-token",
        .expires_in = 3600,
        .issued_at = 100,
        .scope = "read write",
    };
    try db.insert_auth_token(token);
    try db.migrate();

    var token_buffer: [auth.token_buffer_size]u8 = undefined;
    const saved_token = (try db.get_latest_auth_token(&token_buffer)) orelse
        return error.MissingAuthToken;
    try std.testing.expectEqualDeep(token, saved_token);
}

test "auth token insert requires migration" {
    const db = try open(":memory:");
    defer db.deinit();

    const token: auth.OAuth2Token = .{
        .access_token = "access-token",
        .expires_in = 3600,
        .issued_at = 100,
    };
    try std.testing.expectError(error.Error, db.insert_auth_token(token));
    try std.testing.expectEqual(@as(usize, 0), db.conn.changes());

    try db.migrate();
    try db.insert_auth_token(token);
    try std.testing.expectEqual(@as(usize, 1), db.conn.changes());
}
