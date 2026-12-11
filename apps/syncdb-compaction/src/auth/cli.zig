const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const http = std.http;
const auth_callback_server = @import("./auth-callback-server.zig");

const KiB = stdx.KiB;

pub const OAuth2Config = struct {
    authorization_endpoint: []const u8,
    token_endpoint: []const u8,
    client_id: []const u8,
    redirect_uri: ?[]const u8,
    scope: ?[]const u8,
    // "client_secret" is not used in the "Authorization Code with PKCE" flow.
    // But we'll keep it if we need to implement the "client credentials grant"
    // flow for a server usage in the future
    client_secret: ?[]const u8,
};

pub const OAuth2Token = struct {
    access_token: []const u8,
    token_type: []const u8 = "Bearer",
    expires_in: ?i64 = null,
    refresh_token: ?[]const u8 = null,
    scope: ?[]const u8 = null,

    // Not part of token response
    issued_at: i64 = 0,

    pub fn is_expired(self: *const OAuth2Token, io: std.Io) bool {
        if (self.expires_in) |expires| {
            const now = std.Io.Timestamp.now(io, .real).toSeconds();
            const elapsed = now - self.issued_at;
            return elapsed >= expires;
        }
        return false;
    }
};

pub const PKCE = struct {
    code_verifier: [128]u8,
    code_challenge: [43]u8,

    pub fn init(io: std.Io) PKCE {
        var self: PKCE = undefined;

        // Generate 128-character code verifier (64 random bytes, hex-encoded)
        // RFC 7636 requires 43-128 characters
        const rng_impl: std.Random.IoSource = .{ .io = io };
        const secure_rand = rng_impl.interface();

        var random_bytes: [64]u8 = undefined;
        secure_rand.bytes(&random_bytes);

        self.code_verifier = std.fmt.bytesToHex(random_bytes, .lower);

        var hash: [32]u8 = undefined;
        std.crypto.hash.sha2.Sha256.hash(&self.code_verifier, &hash, .{});

        const encoder = std.base64.url_safe_no_pad.Encoder;
        _ = encoder.encode(&self.code_challenge, &hash);

        return self;
    }
};

//  ------------------------------------------------------------------------
//  Actions
//  ------------------------------------------------------------------------
fn write_authorization_url(
    config: OAuth2Config,
    writer: *std.Io.Writer,
    state: ?[]const u8,
    pkce: ?*const PKCE,
) !void {
    try writer.writeAll(config.authorization_endpoint);
    try writer.writeAll("?response_type=code");
    try writer.writeAll("&client_id=");
    try writer.writeAll(config.client_id);

    if (config.redirect_uri) |ru| {
        try writer.writeAll("&redirect_uri=");
        try write_url_encoded(writer, ru);
    }

    if (config.scope) |scope| {
        try writer.writeAll("&scope=");
        try write_url_encoded(writer, scope);
    }

    if (state) |s| {
        try writer.writeAll("&state=");
        try write_url_encoded(writer, s);
    }

    if (pkce) |p| {
        try writer.writeAll("&code_challenge=");
        try writer.writeAll(&p.code_challenge);
        try writer.writeAll("&code_challenge_method=S256");
    }

    return;
}

fn write_url_encoded(
    writer: *std.Io.Writer,
    str: []const u8,
) !void {
    for (str) |c| {
        switch (c) {
            'A'...'Z', 'a'...'z', '0'...'9', '-', '_', '.', '~' => {
                try writer.writeByte(c);
            },
            ' ' => {
                try writer.writeByte('+');
            },
            else => {
                try writer.writeAll("%");
                var hex_buf: [2]u8 = undefined;
                _ = try std.fmt.bufPrint(&hex_buf, "{X:0>2}", .{c});
                try writer.writeAll(&hex_buf);
            },
        }
    }
}

fn write_token_exchange_body(
    config: OAuth2Config,
    writer: *std.Io.Writer,
    code: []const u8,
    pkce: ?*const PKCE,
) !void {
    try writer.writeAll("grant_type=authorization_code");
    try writer.writeAll("&code=");
    try writer.writeAll(code);
    try writer.writeAll("&client_id=");
    try writer.writeAll(config.client_id);

    if (config.redirect_uri) |uri| {
        try writer.writeAll("&redirect_uri=");
        try write_url_encoded(writer, uri);
    }

    if (pkce) |p| {
        try writer.writeAll("&code_verifier=");
        try write_url_encoded(writer, &p.code_verifier);
    }
}

fn write_token_refresh_body(
    config: OAuth2Config,
    writer: *std.Io.Writer,
    refresh_token: []const u8,
) !void {
    try writer.writeAll("grant_type=refresh_token");
    try writer.writeAll("&client_id=");
    try write_url_encoded(writer, config.client_id);

    try writer.writeAll("&refresh_token=");
    try write_url_encoded(writer, refresh_token);

    if (config.client_secret) |secret| {
        try writer.writeAll("&client_secret=");
        try write_url_encoded(writer, secret);
    }
}

fn exchange_authorization_code(
    config: OAuth2Config,
    code: []const u8,
    pkce: ?*const PKCE,
    io: std.Io,
    token_allocator: std.mem.Allocator,
) !OAuth2Token {
    var scratch_buffer: [16 * KiB]u8 = undefined;
    var scratch_allocator = std.heap.FixedBufferAllocator.init(&scratch_buffer);

    var client = std.http.Client{ .allocator = scratch_allocator.allocator(), .io = io };
    defer client.deinit();

    // Build request body
    var body_buffer: [1 * KiB]u8 = undefined;
    var body_writer: std.Io.Writer = .fixed(&body_buffer);
    try write_token_exchange_body(config, &body_writer, code, pkce);
    const body = body_writer.buffered();

    // Make POST request to token endpoint
    const token_endpoint = try std.Uri.parse(config.token_endpoint);
    var req = try client.request(.POST, token_endpoint, .{
        .extra_headers = &.{
            .{ .name = "Content-Type", .value = "application/x-www-form-urlencoded" },
        },
    });
    defer req.deinit();

    req.transfer_encoding = .{ .content_length = body.len };
    try req.sendBodyComplete(body);

    var redirect_buffer: [1 * KiB]u8 = undefined;
    var response = try req.receiveHead(&redirect_buffer);

    const received_body = try response.reader(&.{}).allocRemaining(
        scratch_allocator.allocator(),
        .limited(16 * KiB),
    );

    if (response.head.status != .ok) {
        std.debug.print("Token exchange failed: {d}\n{s}\n", .{
            @backingInt(response.head.status),
            received_body,
        });
        return error.StatusNotOk;
    }

    var token = try std.json.parseFromSliceLeaky(
        OAuth2Token,
        token_allocator,
        received_body,
        .{
            .allocate = .alloc_always,
            .ignore_unknown_fields = true,
        },
    );
    token.issued_at = std.Io.Timestamp.now(io, .real).toSeconds();

    assert(token.issued_at != 0);
    return token;
}

fn exchange_refresh_token(
    config: OAuth2Config,
    refresh_token: []const u8,
    io: std.Io,
    token_allocator: std.mem.Allocator,
) !OAuth2Token {
    var scratch_buffer: [16 * KiB]u8 = undefined;
    var scratch_allocator = std.heap.FixedBufferAllocator.init(&scratch_buffer);

    var client = std.http.Client{ .allocator = scratch_allocator.allocator(), .io = io };
    defer client.deinit();

    // Build request body
    var body_buffer: [1 * KiB]u8 = undefined;
    var body_writer: std.Io.Writer = .fixed(&body_buffer);
    try write_token_refresh_body(config, &body_writer, refresh_token);
    const body = body_writer.buffered();

    // Make POST request to token endpoint
    const token_endpoint = try std.Uri.parse(config.token_endpoint);
    var req = try client.request(.POST, token_endpoint, .{
        .extra_headers = &.{
            .{ .name = "Content-Type", .value = "application/x-www-form-urlencoded" },
        },
    });
    defer req.deinit();

    req.transfer_encoding = .{ .content_length = body.len };
    try req.sendBodyComplete(body);

    var redirect_buffer: [1 * KiB]u8 = undefined;
    var response = try req.receiveHead(&redirect_buffer);

    const received_body = try response.reader(&.{}).allocRemaining(
        scratch_allocator.allocator(),
        .limited(16 * KiB),
    );

    if (response.head.status != .ok) {
        std.debug.print("Token exchange failed: {d}\n{s}\n", .{
            @backingInt(response.head.status),
            received_body,
        });
        return error.StatusNotOk;
    }

    var token = try std.json.parseFromSliceLeaky(
        OAuth2Token,
        token_allocator,
        received_body,
        .{
            .allocate = .alloc_always,
            .ignore_unknown_fields = true,
        },
    );
    token.issued_at = std.Io.Timestamp.now(io, .real).toSeconds();

    assert(token.issued_at != 0);
    return token;
}

test "authorization_url writer" {
    const io = std.testing.io;

    const config = OAuth2Config{
        .client_id = "my_client_id",
        .authorization_endpoint = "http://localhost:3002/authorize",
        .token_endpoint = "http://localhost:3002/token",
        .redirect_uri = "http://localhost:49173/callback",
        .scope = null,
        .client_secret = null,
    };
    const pkce = PKCE.init(io);

    var url_buffer: [4 * KiB]u8 = undefined;
    var url_writer: std.Io.Writer = .fixed(&url_buffer);
    try write_authorization_url(
        config,
        &url_writer,
        "random_state_123",
        &pkce,
    );
    const auth_url: []const u8 = url_writer.buffered();

    var expected_url_buf: [4096]u8 = undefined;
    const expected_url = try std.mem.print(
        &expected_url_buf,
        "http://localhost:3002/authorize?response_type=code&client_id={s}&redirect_uri=http%3A%2F%2Flocalhost%3A49173%2Fcallback&state={s}&code_challenge={s}&code_challenge_method=S256",
        .{
            config.client_id,
            "random_state_123",
            &pkce.code_challenge,
        },
    );

    try std.testing.expectEqualStrings(expected_url, auth_url);
}

fn write_authorization_header(
    token: OAuth2Token,
    writer: *std.Io.Writer,
) !void {
    try writer.writeAll(token.token_type);
    try writer.writeAll(" ");
    try writer.writeAll(token.access_token);
}

fn open_browser(io: std.Io, url: []const u8) !void {
    const argv: []const []const u8 = switch (@import("builtin").os.tag) {
        .linux => &.{ "xdg-open", url },
        .macos => &.{ "open", url },
        else => return error.UnsupportedPlatform,
    };

    var child = try std.process.spawn(io, .{
        .argv = argv,
        .stdin = .ignore,
        .stdout = .ignore,
        .stderr = .ignore,
    });

    switch (try child.wait(io)) {
        .exited => |code| {
            if (code != 0) return error.BrowserOpenFailed;
        },
        else => return error.BrowserOpenFailed,
    }
}

pub fn acquire_token(
    io: std.Io,
    db: anytype,
    token_buffer: *[2 * KiB]u8,
) !?OAuth2Token {
    // TODO: this is duplicated here and in main below, no bueno
    const config = OAuth2Config{
        .client_id = "my_client_id",
        .authorization_endpoint = "http://localhost:3002/authorize",
        .token_endpoint = "http://localhost:3002/token",
        .redirect_uri = "http://localhost:49173/callback",
        .scope = null,
        .client_secret = null,
    };

    var token_allocator = std.heap.FixedBufferAllocator.init(token_buffer);
    const token: OAuth2Token =
        try db.get_latest_auth_token(token_allocator.allocator()) orelse return null;
    if (!token.is_expired(io)) {
        return token;
    } else if (token.refresh_token != null) {
        const refreshed = try exchange_refresh_token(
            config,
            token.refresh_token.?,
            io,
            token_allocator.allocator(),
        );
        try db.insert_auth_token(refreshed);
        return refreshed;
    } else {
        return null;
    }
}
pub fn main(
    io: std.Io,
    db: anytype,
) !void {
    const config = OAuth2Config{
        .client_id = "my_client_id",
        .authorization_endpoint = "http://localhost:3002/authorize",
        .token_endpoint = "http://localhost:3002/token",
        .redirect_uri = "http://localhost:49173/callback",
        .scope = null,
        .client_secret = null,
    };
    const pkce = PKCE.init(io);

    // Step 1: Build authorization URL
    // 1.1: Generate state
    const rng_impl: std.Random.IoSource = .{ .io = io };
    const secure_rand = rng_impl.interface();
    var state_buf: [32]u8 = undefined;
    secure_rand.bytes(&state_buf);
    const state = std.fmt.bytesToHex(state_buf, .lower);

    // 1.2:  build authorization URL
    var url_buffer: [4 * KiB]u8 = undefined;
    var url_writer: std.Io.Writer = .fixed(&url_buffer);
    try write_authorization_url(config, &url_writer, &state, &pkce);
    const auth_url: []const u8 = url_writer.buffered();

    // Print the authorization URL to stdout so it appears in the debugger's
    // program-output stream rather than only in LLDB diagnostics.

    // Step2: Wait for callback
    // The actual code returned is 35bytes, however there is no rule in the
    // OAuth2 specification about the length. Therefore we have overcapacity
    // here.
    //
    //
    var code_buffer: [1 * KiB]u8 = undefined;
    var code: []u8 = &code_buffer;
    var result: anyerror!void = {};
    {
        var server = try auth_callback_server.bind(io, 49173);
        defer server.deinit(io);

        const server_thread = try std.Thread.spawn(
            .{},
            auth_callback_server.listen,
            .{ io, &server, &code, &state, &result },
        );
        defer server_thread.join();

        std.debug.print("Open this URL to sign in:\n{s}\n", .{auth_url});
        open_browser(io, auth_url) catch |err| {
            std.debug.print(
                "Could not open your browser ({s}). Open the URL above manually.\n",
                .{@errorName(err)},
            );
        };
    }
    _ = try result;
    std.debug.print("code: {s}\n", .{code});

    // Step 3: After callback, exchange code for token
    var token_buffer: [1 * KiB]u8 = undefined;
    var token_allocator = std.heap.FixedBufferAllocator.init(&token_buffer);
    const token = try exchange_authorization_code(
        config,
        code,
        &pkce,
        io,
        token_allocator.allocator(),
    );

    // Step 4: Store the refresh tokens in the database
    // TODO(max): implement this
    try db.insert_auth_token(token);

    // Step 4: Use token for API requests
    var auth_header_buffer: [4 * KiB]u8 = undefined;
    var auth_header_writer: std.Io.Writer = .fixed(&auth_header_buffer);
    try write_authorization_header(token, &auth_header_writer);
    const auth_header: []const u8 = auth_header_writer.buffered();
    std.debug.print("Auth Header:{s}\n", .{auth_header});

    // Authorization: Bearer access_token_12345
}
