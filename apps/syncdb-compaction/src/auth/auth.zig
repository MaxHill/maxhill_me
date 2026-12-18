const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const http = std.http;
const auth_callback_server = @import("./auth-callback-server.zig");

const KiB = stdx.KiB;

// The actual code returned is 35bytes, however there is no rule in the
// OAuth2 specification about the length. Therefore we have overcapacity
// here.
pub const code_buffer_size = 1 * KiB;
pub const token_buffer_size = 2 * KiB;
pub const url_buffer_size = 4 * KiB;
pub const buffer_size = token_buffer_size + code_buffer_size * url_buffer_size;
pub const scratch_buffer_min_size = 16 * KiB;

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

    pub fn init(secure_rand: std.Random) PKCE {
        var self: PKCE = undefined;

        // Generate 128-character code verifier (64 random bytes, hex-encoded)
        // RFC 7636 requires 43-128 characters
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
    // TODO(max): We should not pass the allocator here, but rather the buffer.
    token_allocator: std.mem.Allocator,
    scratch_buffer: []u8,
) !OAuth2Token {
    assert(scratch_buffer.len >= scratch_buffer_min_size);
    var scratch_allocator = std.heap.FixedBufferAllocator.init(scratch_buffer);

    var client = std.http.Client{ .allocator = scratch_allocator.allocator(), .io = io };
    defer client.deinit();

    // Build request body
    var body_buffer: [1 * KiB]u8 = undefined;
    var body_writer: std.Io.Writer = .fixed(&body_buffer);
    try write_token_exchange_body(config, &body_writer, code, pkce);
    const body = body_writer.buffered();

    // Make POST request to token endpoint
    const token_endpoint = try std.Uri.parse(config.token_endpoint);
    var request = try client.request(.POST, token_endpoint, .{
        .extra_headers = &.{
            .{ .name = "Content-Type", .value = "application/x-www-form-urlencoded" },
        },
    });
    defer request.deinit();

    request.transfer_encoding = .{ .content_length = body.len };
    try request.sendBodyComplete(body);

    var redirect_buffer: [1 * KiB]u8 = undefined;
    var response = try request.receiveHead(&redirect_buffer);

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
    scratch_buffer: []u8,
) !OAuth2Token {
    assert(scratch_buffer.len >= scratch_buffer_min_size);
    var scratch_allocator = std.heap.FixedBufferAllocator.init(scratch_buffer);

    var client = std.http.Client{ .allocator = scratch_allocator.allocator(), .io = io };
    defer client.deinit();

    // Build request body
    var body_buffer: [1 * KiB]u8 = undefined;
    var body_writer: std.Io.Writer = .fixed(&body_buffer);
    try write_token_refresh_body(config, &body_writer, refresh_token);
    const body = body_writer.buffered();

    // Make POST request to token endpoint
    const token_endpoint = try std.Uri.parse(config.token_endpoint);
    var request = try client.request(.POST, token_endpoint, .{
        .extra_headers = &.{
            .{ .name = "Content-Type", .value = "application/x-www-form-urlencoded" },
        },
    });
    defer request.deinit();

    request.transfer_encoding = .{ .content_length = body.len };
    try request.sendBodyComplete(body);

    var redirect_buffer: [1 * KiB]u8 = undefined;
    var response = try request.receiveHead(&redirect_buffer);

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
    var prng = std.Random.DefaultPrng.init(0);

    const config = OAuth2Config{
        .client_id = "my_client_id",
        .authorization_endpoint = "http://localhost:3002/authorize",
        .token_endpoint = "http://localhost:3002/token",
        .redirect_uri = "http://localhost:49173/callback",
        .scope = null,
        .client_secret = null,
    };
    const pkce = PKCE.init(prng.random());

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
    config: OAuth2Config,
    buffer: []u8,
    scratch_buffer: []u8,
) !?OAuth2Token {
    assert(buffer.len >= token_buffer_size);
    assert(scratch_buffer.len >= scratch_buffer_min_size);
    const token_buffer = buffer[0..token_buffer_size];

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
            scratch_buffer,
        );
        try db.insert_auth_token(refreshed);
        return refreshed;
    } else {
        return null;
    }
}

const User = struct {
    email: []u8,

    pub fn assert_valid(self: @This()) void {
        assert(self.email.len > 4);
    }
};
fn fetch_user_information(
    access_token: []const u8,
    io: std.Io,
    scratch_buffer: []u8,
    user_buffer: []u8,
) !User {
    assert(user_buffer.len >= @sizeOf(User));
    var user_allocator = std.heap.FixedBufferAllocator.init(user_buffer);

    assert(scratch_buffer.len >= scratch_buffer_min_size);
    var scratch_allocator = std.heap.FixedBufferAllocator.init(scratch_buffer);

    var client = std.http.Client{
        .allocator = scratch_allocator.allocator(),
        .io = io,
    };
    defer client.deinit();

    // Auth Header
    // TODO(max): use writer instead of allocating
    const authorization = try std.fmt.allocPrint(
        scratch_allocator.allocator(),
        "Bearer {s}",
        .{access_token},
    );
    defer scratch_allocator.allocator().free(authorization);

    // Make POST request to token endpoint
    const me_endpoint = try std.Uri.parse("http://localhost:3002/me");
    var request = try client.request(
        .GET,
        me_endpoint,
        .{ .headers = .{ .authorization = .{ .override = authorization } } },
    );
    defer request.deinit();

    try request.sendBodiless();

    var redirect_buffer: [1 * KiB]u8 = undefined;
    var response = try request.receiveHead(&redirect_buffer);

    const received_body = try response.reader(&.{}).allocRemaining(
        scratch_allocator.allocator(),
        .limited(16 * KiB),
    );

    if (response.head.status != .ok) {
        std.debug.print("Request to /me failed: {d}\n{s}\n", .{
            @backingInt(response.head.status),
            received_body,
        });
        return error.StatusNotOk;
    }

    const user = try std.json.parseFromSliceLeaky(
        User,
        user_allocator.allocator(),
        received_body,
        .{
            .allocate = .alloc_always,
            .ignore_unknown_fields = true,
        },
    );

    user.assert_valid();
    return user;
}

//  ------------------------------------------------------------------------
//  CLI specific functions
//  ------------------------------------------------------------------------
pub fn cli_display_current_user(
    access_token: []const u8,
    io: std.Io,
    scratch_buffer: []u8,
    user_buffer: []u8,
) !void {
    const user = fetch_user_information(
        access_token,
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

pub fn cli_login(
    io: std.Io,
    db: anytype,
    config: OAuth2Config,
    secure_rand: std.Random,
    buffer: []u8,
    scratch_buffer: []u8,
) !void {
    assert(buffer.len >= token_buffer_size + code_buffer_size + url_buffer_size);
    assert(scratch_buffer.len >= scratch_buffer_min_size);

    var offset: usize = 0;

    const token_buffer = buffer[offset..][0..token_buffer_size];
    offset += token_buffer_size;

    const code_buffer = buffer[offset..][0..code_buffer_size];
    offset += code_buffer_size;

    const url_buffer = buffer[offset..][0..url_buffer_size];
    offset += url_buffer_size;

    const pkce = PKCE.init(secure_rand);

    // Step 1: Build authorization URL
    // 1.1: Generate state
    var state_buf: [32]u8 = undefined;
    secure_rand.bytes(&state_buf);
    const state = std.fmt.bytesToHex(state_buf, .lower);

    // 1.2:  build authorization URL
    var url_writer: std.Io.Writer = .fixed(url_buffer);
    try write_authorization_url(config, &url_writer, &state, &pkce);
    const auth_url: []const u8 = url_writer.buffered();

    // Step2: Wait for callback
    var code: []u8 = code_buffer;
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

    // Step 3: After callback, exchange code for token
    var token_allocator = std.heap.FixedBufferAllocator.init(token_buffer);
    const token = try exchange_authorization_code(
        config,
        code,
        &pkce,
        io,
        token_allocator.allocator(),
        scratch_buffer,
    );

    // Step 4: Store the refresh tokens in the database
    try db.insert_auth_token(token);

    // Step 4: Use token for API requests
    // var auth_header_buffer: [4 * KiB]u8 = undefined;
    // var auth_header_writer: std.Io.Writer = .fixed(&auth_header_buffer);
    // try write_authorization_header(token, &auth_header_writer);
    // const auth_header: []const u8 = auth_header_writer.buffered();
    // std.debug.print("Auth Header:{s}\n", .{auth_header});
    std.debug.print("Auth successfull\n", .{});
}
