const std = @import("std");
const stdx = @import("stdx");
const Io = std.Io;
const assert = std.debug.assert;
const http = std.http;
const zqlite = @import("zqlite");
const syncdb_compaction = @import("syncdb_compaction");
const cli_auth = @import("./cli/auth.zig");
const cli_databases = @import("./cli/databases.zig");
const cli_rows = @import("./cli/rows.zig");

const KiB = stdx.KiB;

const Db = struct {
    conn: zqlite.Conn,

    pub fn init(path: [:0]const u8) !@This() {
        assert(path.len > 0);
        const flags = zqlite.OpenFlags.Create | zqlite.OpenFlags.EXResCode;
        const conn = try zqlite.open(path, flags);
        // A newly opened connection must not report a previous write.
        assert(conn.changes() == 0);
        return .{ .conn = conn };
    }
    pub fn deinit(self: @This()) void {
        self.conn.close();
    }

    pub fn migrate(self: @This()) !void {
        //  Auth table
        //  ------------------------------------------------------------------------
        //  TODO(max): Not sure we need the auto-incrementing id here.
        //  I added it so i would be able to get the latest credentials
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

    pub fn insert_names(
        self: @This(),
        names: (struct { []const u8, []const u8 }),
    ) !void {
        assert(names[0].len > 0);
        assert(names[1].len > 0);
        assert(std.unicode.utf8ValidateSlice(names[0]));
        assert(std.unicode.utf8ValidateSlice(names[1]));
        try self.conn.exec("INSERT INTO test (name) VALUES (?1), (?2)", names);
        assert(self.conn.changes() == 2);
    }

    pub fn insert_auth_token(self: @This(), token: syncdb_compaction.auth.OAuth2Token) !void {
        token.assert_valid();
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
        token_allocator: std.mem.Allocator,
    ) !?syncdb_compaction.auth.OAuth2Token {
        // TODO(max): assert token_allocator capacity > token_size
        const query =
            \\ SELECT access_token, refresh_token, token_type,
            \\ expires_in, issued_at, scope
            \\ FROM auth_tokens
            \\ WHERE stable_id = 1;
        ;
        if (try self.conn.row(query, .{})) |row| {
            defer row.deinit();

            var token: syncdb_compaction.auth.OAuth2Token = undefined;
            token.access_token = try token_allocator.dupe(u8, row.text(0));
            token.refresh_token = try token_allocator.dupe(u8, row.text(1));
            token.token_type = try token_allocator.dupe(u8, row.text(2));
            token.expires_in = row.nullableInt(3);
            token.issued_at = row.int(4);
            token.scope = try token_allocator.dupe(u8, row.text(5));

            return token;
        }

        assert(self.conn.changes() == 1);
        return null;
    }
};

const CLIArgs = union(enum) {
    auth: union(enum) {
        login: void,
        status: void,

        pub const help =
            \\Usage: syncdb-compaction auth <command>
            \\
            \\Commands:
            \\  login     Open your browser to sign in and save credentials locally.
            \\  status    Get the saved token. Refresh it if it has expired and can be refreshed.
            \\  help      Show this help.
            \\
            \\Examples:
            \\  syncdb-compaction auth login
            \\  syncdb-compaction auth status
            \\
            \\The local auth app must run at http://localhost:3002 for login or token refresh.
            \\Login receives the browser callback at http://localhost:49173/callback.
            \\Credentials are stored in $XDG_DATA_HOME/test.sqlite.
            \\If XDG_DATA_HOME is unset, the path is $HOME/.local/share/test.sqlite.
            \\
        ;
    },
    databases: struct {
        server_url: []const u8 = syncdb_compaction.databases.default_server_url,
    },
    rows: struct {
        tenant_id: []const u8,
        db_name: []const u8,
        table: []const u8,
        server_url: []const u8 = syncdb_compaction.sync.default_server_url,
    },
    version: void,

    pub const help =
        \\Usage: syncdb-compaction <command>
        \\
        \\Commands:
        \\  auth       Sign in or check your saved credentials.
        \\  databases  List the logged-in user's databases from syncdb-server.
        \\  rows       Sync a database into memory and print a table's rows.
        \\  help       Show this help.
        \\
        \\Options for 'databases':
        \\  --server-url=<url>  Base URL for syncdb-server (default: http://localhost:3001).
        \\
        \\Options for 'rows':
        \\  --tenant-id=<id>    Tenant id of the database.
        \\  --db-name=<name>    Database name.
        \\  --table=<name>      Table name to display.
        \\  --server-url=<url>  Base URL for syncdb-server (default: http://localhost:3001).
        \\
        \\Run 'syncdb-compaction auth --help' for authentication commands.
        \\
    ;
};

pub fn main(init: std.process.Init) !void {
    const arena: std.mem.Allocator = init.arena.allocator();

    var env = init.environ_map;
    const data_home = env.get("XDG_DATA_HOME") orelse blk: {
        const home = env.get("HOME") orelse return error.MissingHomeEnvironmentVariable;
        break :blk try std.fmt.allocPrint(arena, "{s}/.local/share", .{home});
    };

    const db_path = try std.fmt.allocPrintSentinel(
        arena,
        // TODO(max): rename database
        "{s}/test3.sqlite",
        .{data_home},
        0, // null-terminated because that's what DB.init requires
    );
    var db = try Db.init(db_path);
    defer db.deinit();

    try db.migrate();
    try db.insert_names(.{ "Leto", "Ghanima" });

    // In order to do I/O operations need an `Io` instance.
    const io = init.io;

    // Auth initialization
    const rng_impl: std.Random.IoSource = .{ .io = io };
    const secure_rand = rng_impl.interface();

    var buffer: [syncdb_compaction.auth.buffer_size]u8 = undefined;
    var scratch_buffer: [syncdb_compaction.auth.scratch_buffer_min_size]u8 = undefined;

    const config = syncdb_compaction.auth.OAuth2Config{
        // TODO(max): have a real client-id
        .client_id = "my_client_id",
        .authorization_endpoint = "http://localhost:3002/authorize",
        .token_endpoint = "http://localhost:3002/token",
        .redirect_uri = "http://localhost:49173/callback",
        .scope = null,
        .client_secret = null,
    };

    // Accessing command line arguments:
    var flags = stdx.Flags.init(arena);
    defer flags.deinit(arena);

    const cli_args = flags.parse(CLIArgs, init.minimal.args);

    switch (cli_args) {
        .version => std.debug.print("0.0.0", .{}),
        .databases => |databases_args| {
            const output_buffer = try arena.alloc(
                u8,
                syncdb_compaction.databases.output_buffer_size,
            );
            const database_scratch_buffer = try arena.alloc(
                u8,
                syncdb_compaction.databases.scratch_buffer_min_size,
            );
            try cli_databases.list_main(
                io,
                db,
                config,
                databases_args.server_url,
                output_buffer,
                database_scratch_buffer,
            );
        },
        .rows => |rows_args| {
            try cli_rows.rows_main(
                io,
                db,
                config,
                secure_rand,
                rows_args.server_url,
                rows_args.tenant_id,
                rows_args.db_name,
                rows_args.table,
                arena,
                &scratch_buffer,
            );
        },
        .auth => |auth_args| switch (auth_args) {
            .status => try cli_auth.status_main(
                io,
                db,
                config,
                &buffer,
                &scratch_buffer,
            ),
            .login => try cli_auth.login_main(
                io,
                db,
                config,
                secure_rand,
                &buffer,
                &scratch_buffer,
            ),
        },
    }

    var stdout_buffer: [1024]u8 = undefined;
    var stdout_file_writer: Io.File.Writer = .init(.stdout(), io, &stdout_buffer);
    const stdout_writer = &stdout_file_writer.interface;

    try stdout_writer.flush(); // Don't forget to flush!
}

//  ------------------------------------------------------------------------
//  Tests
//  ------------------------------------------------------------------------

test "migration is idempotent and inserts preserve UTF-8 and SQL punctuation" {
    const db = try Db.init(":memory:");
    defer db.deinit();
    try db.migrate();
    try db.migrate();
    try db.insert_names(.{ "O'Brien", "Ғанима" });
    try std.testing.expectEqual(@as(usize, 2), db.conn.changes());

    var rows = try db.conn.rows("select name from test order by rowid", .{});
    defer rows.deinit();
    const first = rows.next() orelse return error.MissingFirstName;
    try std.testing.expectEqualStrings("O'Brien", first.text(0));
    const second = rows.next() orelse return error.MissingSecondName;
    try std.testing.expectEqualStrings("Ғанима", second.text(0));
    try std.testing.expect(rows.next() == null);
    if (rows.err) |failure| return failure;
}

test "insert before migration fails without writing rows" {
    const db = try Db.init(":memory:");
    defer db.deinit();
    if (db.insert_names(.{ "Leto", "Ghanima" })) |_| {
        return error.ExpectedMissingTableError;
    } else |_| {}
    try std.testing.expectEqual(@as(usize, 0), db.conn.changes());
    try db.migrate();
    try db.insert_names(.{ "Leto", "Ghanima" });
    try std.testing.expectEqual(@as(usize, 2), db.conn.changes());
}
