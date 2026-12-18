const std = @import("std");
const stdx = @import("stdx");
const Io = std.Io;
const assert = std.debug.assert;
const http = std.http;
const zqlite = @import("zqlite");
const syncdb_compaction = @import("syncdb_compaction");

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
        try self.conn.exec("create table if not exists test (name text)", .{});
        // IF NOT EXISTS does not validate a table left by an earlier run.
        const column = try self.conn.row("pragma table_info(test)", .{}) orelse
            return error.MissingNameColumn;
        defer column.deinit();
        assert(std.mem.eql(u8, column.text(1), "name"));
        assert(std.ascii.eqlIgnoreCase(column.text(2), "text"));

        //  Auth table
        //  ------------------------------------------------------------------------
        //  TODO(max): Not sure we need the auto-incrementing id here.
        //  I added it so i would be able to get the latest credentials
        try self.conn.exec(
            \\create table if not exists auth_tokens
            \\(
            \\  access_token TEXT UNIQUE PRIMARY KEY,
            \\  refresh_token TEXT UNIQUE,
            \\  token_type TEXT NOT NULL,
            \\  expires_in INTEGER NOT NULL,
            \\  issued_at INTEGER NOT NULL,
            \\  scope TEXT
            \\ )
        , .{});
    }

    pub fn insert_names(
        self: @This(),
        names: (struct { []const u8, []const u8 }),
    ) !void {
        assert(names[0].len > 0);
        assert(names[1].len > 0);
        assert(std.unicode.utf8ValidateSlice(names[0]));
        assert(std.unicode.utf8ValidateSlice(names[1]));
        try self.conn.exec("insert into test (name) values (?1), (?2)", names);
        assert(self.conn.changes() == 2);
    }

    pub fn insert_auth_token(self: @This(), token: syncdb_compaction.auth.OAuth2Token) !void {
        // TODO(max): Assert token validity
        try self.conn.exec(
            \\insert into auth_tokens (
            \\  access_token, refresh_token, token_type,
            \\  expires_in, issued_at, scope
            \\) values (
            \\  :access_token, :refresh_token, :token_type,
            \\  :expires_in, :issued_at, :scope
            \\)
        , .{
            .access_token = token.access_token,
            .refresh_token = token.refresh_token,
            .token_type = token.token_type,
            .expires_in = token.expires_in,
            .issued_at = token.issued_at,
            .scope = token.scope,
        });
        // TODO(max): update the below assertion
        assert(self.conn.changes() == 1);
    }

    pub fn get_latest_auth_token(
        self: @This(),
        token_allocator: std.mem.Allocator,
    ) !?syncdb_compaction.auth.OAuth2Token {
        if (try self.conn.row("select * from auth_tokens order by issued_at desc limit 1;", .{})) |row| {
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

        // TODO(max): dont return
        return null;
        // TODO(max): update the below assertion
        // const changes = self.conn.changes();
        // assert(changes == 0);
    }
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
        "{s}/test.sqlite",
        .{data_home},
        0, // null-terminated because that's what DB.init requires
    );
    var db = try Db.init(db_path);
    defer db.deinit();

    try db.migrate();
    try db.insert_names(.{ "Leto", "Ghanima" });

    // In order to do I/O operations need an `Io` instance.
    const io = init.io;

    // Accessing command line arguments:
    var arguments = try init.minimal.args.iterateAllocator(arena);
    // Program is the first argument and should always be there
    assert(arguments.next() != null);

    const argument = arguments.next() orelse "help";
    if (std.mem.eql(u8, argument, "auth")) {
        try auth_sub_command(io, db, &arguments);
    } else if (std.mem.eql(u8, argument, "help")) {
        std.debug.print(
            \\Usage: syncdb-compaction <command>
            \\
            \\Commands:
            \\  auth    Sign in or check your saved credentials.
            \\  help    Show this help.
            \\
            \\Run 'syncdb-compaction auth help' for authentication commands.
            \\
        , .{});
    }
    std.debug.print("\n", .{});

    // Stdout is for the actual output of your application, for example if you
    // are implementing gzip, then only the compressed bytes should be sent to
    // stdout, not any debugging messages.
    var stdout_buffer: [1024]u8 = undefined;
    var stdout_file_writer: Io.File.Writer = .init(.stdout(), io, &stdout_buffer);
    const stdout_writer = &stdout_file_writer.interface;

    try stdout_writer.flush(); // Don't forget to flush!
}

fn auth_sub_command(io: std.Io, db: anytype, arguments: *std.process.Args.Iterator) !void {
    // TODO(max): maybe these should be passed from main?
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

    const sub_command = arguments.next() orelse "help";
    if (std.mem.eql(u8, sub_command, "status")) {
        const token = try syncdb_compaction.auth.acquire_token(
            io,
            db,
            config,
            &buffer,
            &scratch_buffer,
        );

        if (token) |t| {
            try syncdb_compaction.auth.cli_display_current_user(
                t.access_token,
                io,
                &scratch_buffer,
                &buffer,
            );
        } else {
            // TODO(max): return an error code
            std.debug.print("Not logged in\n", .{});
        }
    } else if (std.mem.eql(u8, sub_command, "login")) {
        try syncdb_compaction.auth.cli_login(
            io,
            db,
            config,
            secure_rand,
            &buffer,
            &scratch_buffer,
        );
    } else if (std.mem.eql(u8, sub_command, "help")) {
        std.debug.print(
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
        , .{});
    }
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
