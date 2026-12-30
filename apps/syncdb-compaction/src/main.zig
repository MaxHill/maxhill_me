const std = @import("std");
const stdx = @import("stdx");
const Io = std.Io;
const http = std.http;
const syncdb_compaction = @import("syncdb_compaction");
const DB = syncdb_compaction.db;
const cli_auth = @import("./cli/auth.zig");
const cli_database = @import("./cli/database.zig");

const KiB = stdx.KiB;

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
    database: struct {
        server_url: []const u8 = syncdb_compaction.databases.default_server_url,

        pub const help =
            \\Usage: syncdb-compaction database [--server-url=<url>]
            \\
            \\List the logged-in user's databases from syncdb-server.
            \\
            \\Options:
            \\  --server-url=<url>  Base URL for syncdb-server (default: http://localhost:3001).
            \\
            \\Examples:
            \\  syncdb-compaction database
            \\  syncdb-compaction database --server-url=http://localhost:3001
            \\
        ;
    },
    version: void,

    pub const help =
        \\Usage: syncdb-compaction <command>
        \\
        \\Commands:
        \\  auth       Sign in or check your saved credentials.
        \\  database   List the logged-in user's databases from syncdb-server.
        \\  help       Show this help.
        \\
        \\Run 'syncdb-compaction auth --help' for authentication commands.
        \\Run 'syncdb-compaction database --help' for database options.
        \\
    ;
};

// Keep command dispatch together with the buffers each command borrows.
// rule-exception: function-length
pub fn main(init: std.process.Init) !void {
    const arena: std.mem.Allocator = init.arena.allocator();
    const io = init.io;

    // Accessing command line arguments:
    var flags = stdx.Flags.init(arena);
    defer flags.deinit(arena);

    const cli_args = flags.parse(CLIArgs, init.minimal.args);
    switch (cli_args) {
        .version => std.debug.print("0.0.0", .{}),
        .database => |database_args| try cli_database.list(io, arena, init.environ_map, database_args.server_url),
        .auth => |auth_args| switch (auth_args) {
            .status => try cli_auth.status(io, arena, init.environ_map),
            .login => try cli_auth.login(io, arena, init.environ_map),
        },
    }

    // var stdout_buffer: [1024]u8 = undefined;
    // var stdout_file_writer: Io.File.Writer = .init(.stdout(), io, &stdout_buffer);
    // const stdout_writer = &stdout_file_writer.interface;
    //
    // try stdout_writer.flush(); // Don't forget to flush!
}
