const std = @import("std");
const stdx = @import("stdx");
const Io = std.Io;
const http = std.http;
const syncdb_compaction = @import("syncdb_compaction");
const DB = syncdb_compaction.Db;
const cli_auth = @import("./cli/auth.zig");
const cli_databases = @import("./cli/databases.zig");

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
    databases: struct {
        server_url: []const u8 = syncdb_compaction.databases.default_server_url,
    },
    version: void,

    pub const help =
        \\Usage: syncdb-compaction <command>
        \\
        \\Commands:
        \\  auth       Sign in or check your saved credentials.
        \\  databases  List the logged-in user's databases from syncdb-server.
        \\  help       Show this help.
        \\
        \\Options for 'databases':
        \\  --server-url=<url>  Base URL for syncdb-server (default: http://localhost:3001).
        \\
        \\Run 'syncdb-compaction auth --help' for authentication commands.
        \\
    ;
};

// Keep command dispatch together with the buffers each command borrows.
// rule-exception: function-length
pub fn main(init: std.process.Init) !void {
    const arena: std.mem.Allocator = init.arena.allocator();

    const db = try DB.init(arena, init.environ_map);
    defer db.deinit();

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
