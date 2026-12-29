const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const http = std.http;
const syncdb_compaction = @import("syncdb_compaction");
const o_auth = syncdb_compaction.o_auth;
const o_auth_callback_server = o_auth.auth_callback_server;
const DB = syncdb_compaction.db;

const KiB = stdx.KiB;

// The actual code returned is 35bytes, however there is no rule in the
// OAuth2 specification about the length. Therefore we have overcapacity
// here.
pub const user_buffer_size = 1 * KiB;
pub const token_buffer_size = 2 * KiB;
pub const url_buffer_size = 4 * KiB;
pub const buffer_size = token_buffer_size + user_buffer_size * url_buffer_size;
pub const scratch_buffer_min_size = 16 * KiB;

pub fn status(
    io: std.Io,
    gpa: std.mem.Allocator,
    environ_map: *std.process.Environ.Map,
) !void {
    const db = try DB.init(gpa, environ_map);
    defer db.deinit();

    var buffer: [buffer_size]u8 = undefined;
    var scratch_buffer: [scratch_buffer_min_size]u8 = undefined;

    // TODO(max): Make the config dynamic based on environment
    const config = o_auth.OAuth2Config.dev;

    try get_status(io, db, config, &scratch_buffer, &buffer);
}

pub fn login(
    io: std.Io,
    gpa: std.mem.Allocator,
    environ_map: *std.process.Environ.Map,
) !void {
    const db = try DB.init(gpa, environ_map);
    defer db.deinit();

    const rng_impl: std.Random.IoSource = .{ .io = io };
    const secure_rand = rng_impl.interface();

    var buffer: [buffer_size]u8 = undefined;
    var scratch_buffer: [scratch_buffer_min_size]u8 = undefined;

    // TODO(max): Make the config dynamic based on environment
    const config = o_auth.OAuth2Config.dev;

    try do_login(io, db, config, secure_rand, &scratch_buffer, &buffer);
}

fn get_status(
    io: std.Io,
    db: anytype,
    config: o_auth.OAuth2Config,
    scratch_buffer: []u8,
    buffer: []u8,
) !void {
    assert(buffer.len >= token_buffer_size + user_buffer_size + url_buffer_size);
    assert(scratch_buffer.len >= scratch_buffer_min_size);

    var offset: usize = 0;
    const token_buffer = buffer[offset..][0..token_buffer_size];
    offset += token_buffer_size;

    const user_buffer = buffer[offset..][0..user_buffer_size];
    offset += user_buffer_size;

    const token = o_auth.acquire_token(
        io,
        db,
        config,
        token_buffer,
        scratch_buffer,
    ) catch |e| {
        std.debug.print("Error fetching token: {any}\n", .{e});
        return e;
    } orelse {
        std.debug.print("Not logged in", .{});
        return;
    };

    const user = o_auth.fetch_user_information(
        token.access_token,
        io,
        scratch_buffer,
        user_buffer,
    ) catch |e| {
        std.debug.print("Error fetching user details: {any}\n", .{e});
        return e;
    };

    std.debug.print("Logged in as: {s}\n", .{user.email});
    return;
}

fn do_login(
    io: std.Io,
    db: anytype,
    config: o_auth.OAuth2Config,
    secure_rand: std.Random,
    buffer: []u8,
    scratch_buffer: []u8,
) !void {
    assert(buffer.len >= token_buffer_size + user_buffer_size + url_buffer_size);
    assert(scratch_buffer.len >= scratch_buffer_min_size);

    var offset: usize = 0;

    const token_buffer = buffer[offset..][0..token_buffer_size];
    offset += token_buffer_size;

    const code_buffer = buffer[offset..][0..user_buffer_size];
    offset += user_buffer_size;

    const url_buffer = buffer[offset..][0..url_buffer_size];
    offset += url_buffer_size;

    const pkce = o_auth.PKCE.init(secure_rand);

    // Step 1: Build authorization URL
    // 1.1: Generate state
    var state_buf: [32]u8 = undefined;
    secure_rand.bytes(&state_buf);
    const state = std.fmt.bytesToHex(state_buf, .lower);

    // 1.2:  build authorization URL
    var url_writer: std.Io.Writer = .fixed(url_buffer);
    try o_auth.write_authorization_url(config, &url_writer, &state, &pkce);
    const auth_url: []const u8 = url_writer.buffered();

    // Step2: Wait for callback
    var code: []u8 = code_buffer;
    var result: anyerror!void = {};
    {
        var server = try o_auth_callback_server.bind(io, 49173);
        defer server.deinit(io);

        const server_thread = try std.Thread.spawn(
            .{},
            o_auth_callback_server.listen,
            .{ io, &server, &code, &state, &result },
        );
        defer server_thread.join();

        std.debug.print("Open this URL to sign in:\n{s}\n", .{auth_url});
        o_auth.open_browser(io, auth_url) catch |err| {
            std.debug.print(
                "Could not open your browser ({s}). Open the URL above manually.\n",
                .{@errorName(err)},
            );
        };
    }
    _ = try result;

    // Step 3: After callback, exchange code for token
    const token = try o_auth.exchange_authorization_code(
        config,
        code,
        &pkce,
        io,
        token_buffer,
        scratch_buffer,
    );

    // Step 4: Store the refresh tokens in the database
    try db.insert_auth_token(token);

    std.debug.print("Auth successfull\n", .{});
    return;
}
