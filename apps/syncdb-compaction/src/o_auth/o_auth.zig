// TODO(max): It's a bit ambigous that this and cli/auth.zig are named the same
// we should probably change this somehow
const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const http = std.http;
pub const auth_callback_server = @import("./auth-callback-server.zig");

const KiB = stdx.KiB;

// The actual code returned is 35bytes, however there is no rule in the
// OAuth2 specification about the length. Therefore we have overcapacity
// here.
pub const user_buffer_size = 1 * KiB;
pub const token_buffer_size = 2 * KiB;
pub const url_buffer_size = 4 * KiB;
pub const buffer_size = token_buffer_size + user_buffer_size * url_buffer_size;
pub const scratch_buffer_min_size = 16 * KiB;
pub const bearer_max_size = 2 * KiB;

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

    pub const dev = @This(){
        // TODO(max): have a real client-id
        .client_id = "my_client_id",
        .authorization_endpoint = "http://localhost:3002/authorize",
        .token_endpoint = "http://localhost:3002/token",
        .redirect_uri = "http://localhost:49173/callback",
        .scope = null,
        .client_secret = null,
    };

    pub fn assert_valid(self: @This()) void {
        assert(self.client_id.len > 0);
        // The authorization URL and code exchange body write the client ID as-is.
        for (self.client_id) |c| {
            assert(std.ascii.isAlphanumeric(c) or std.mem.findScalar(u8, "-_.~", c) != null);
        }
        // The authorization URL writer appends its own query string.
        assert(std.mem.findScalar(u8, self.authorization_endpoint, '?') == null);
        assert(is_http_endpoint(self.authorization_endpoint));
        assert(is_http_endpoint(self.token_endpoint));
        if (self.redirect_uri) |uri| assert(is_redirect_uri(uri));
        if (self.scope) |scope| assert(scope.len > 0);
        if (self.client_secret) |secret| assert(secret.len > 0);
    }

    fn is_redirect_uri(uri: []const u8) bool {
        const parsed = std.Uri.parse(uri) catch return false;
        return parsed.fragment == null;
    }

    fn is_http_endpoint(endpoint: []const u8) bool {
        const uri = std.Uri.parse(endpoint) catch return false;
        return (std.ascii.eqlIgnoreCase(uri.scheme, "http") or
            std.ascii.eqlIgnoreCase(uri.scheme, "https")) and
            uri.host != null and uri.fragment == null;
    }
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
        self.assert_valid();
        if (self.expires_in) |expires| {
            const now = std.Io.Timestamp.now(io, .real).toSeconds();
            const elapsed = now - self.issued_at;
            return elapsed >= expires;
        }
        return false;
    }

    pub fn assert_valid(self: @This()) void {
        assert(self.access_token.len > 0);
        assert(std.mem.eql(u8, self.token_type, "Bearer"));
        assert(self.expires_in != null);
        assert(self.expires_in.? > 0);
        assert(self.issued_at > 0);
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

        self.code_challenge = derive_challenge(&self.code_verifier);
        self.assert_valid();
        return self;
    }

    pub fn assert_valid(self: *const PKCE) void {
        // RFC 7636 permits only URI-unreserved characters in a verifier.
        for (self.code_verifier) |c| {
            assert(std.ascii.isAlphanumeric(c) or std.mem.findScalar(u8, "-_.~", c) != null);
        }
        assert(std.mem.eql(u8, &self.code_challenge, &derive_challenge(&self.code_verifier)));
    }

    fn derive_challenge(code_verifier: *const [128]u8) [43]u8 {
        var hash: [32]u8 = undefined;
        std.crypto.hash.sha2.Sha256.hash(code_verifier, &hash, .{});

        var challenge: [43]u8 = undefined;
        _ = std.base64.url_safe_no_pad.Encoder.encode(&challenge, &hash);
        return challenge;
    }
};

pub fn write_bearer_value(
    access_token: []const u8,
    writer: *std.Io.Writer,
) !void {
    try writer.writeAll("Bearer ");
    try writer.writeAll(access_token);
}

pub fn write_authorization_url(
    config: OAuth2Config,
    writer: *std.Io.Writer,
    state: ?[]const u8,
    pkce: ?*const PKCE,
) !void {
    config.assert_valid();
    if (pkce) |p| p.assert_valid();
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

pub fn exchange_authorization_code(
    config: OAuth2Config,
    code: []const u8,
    pkce: ?*const PKCE,
    io: std.Io,
    token_buffer: []u8,
    scratch_buffer: []u8,
) !OAuth2Token {
    config.assert_valid();
    if (pkce) |p| p.assert_valid();
    assert(token_buffer.len >= token_buffer_size);
    var token_allocator = std.heap.FixedBufferAllocator.init(token_buffer);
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
        token_allocator.allocator(),
        received_body,
        .{
            .allocate = .alloc_always,
            .ignore_unknown_fields = true,
        },
    );
    token.issued_at = std.Io.Timestamp.now(io, .real).toSeconds();

    token.assert_valid();
    return token;
}

pub fn exchange_refresh_token(
    config: OAuth2Config,
    refresh_token: []const u8,
    io: std.Io,
    token_buffer: []u8,
    scratch_buffer: []u8,
) !OAuth2Token {
    config.assert_valid();
    assert(token_buffer.len >= token_buffer_size);
    var token_allocator = std.heap.FixedBufferAllocator.init(token_buffer);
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
        token_allocator.allocator(),
        received_body,
        .{
            .allocate = .alloc_always,
            .ignore_unknown_fields = true,
        },
    );
    token.issued_at = std.Io.Timestamp.now(io, .real).toSeconds();

    token.assert_valid();
    assert(!token.is_expired(io));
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
    token.assert_valid();
    try writer.writeAll(token.token_type);
    try writer.writeAll(" ");
    try writer.writeAll(token.access_token);
}

pub fn open_browser(io: std.Io, url: []const u8) !void {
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
    config.assert_valid();
    assert(buffer.len >= token_buffer_size);
    assert(scratch_buffer.len >= scratch_buffer_min_size);
    const token_buffer = buffer[0..token_buffer_size];

    const token: OAuth2Token =
        try db.get_latest_auth_token(token_buffer) orelse return null;
    token.assert_valid();

    if (!token.is_expired(io)) {
        return token;
    } else if (token.refresh_token != null) {
        const refreshed_token = try exchange_refresh_token(
            config,
            token.refresh_token.?,
            io,
            buffer,
            scratch_buffer,
        );
        assert(!refreshed_token.is_expired(io));
        try db.insert_auth_token(refreshed_token);

        refreshed_token.assert_valid();
        return refreshed_token;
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

pub fn fetch_user_information(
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
    var authorization_buffer: [bearer_max_size]u8 = undefined;
    var authorization_writer: std.Io.Writer = .fixed(&authorization_buffer);
    try write_bearer_value(access_token, &authorization_writer);
    const authorization: []const u8 = authorization_writer.buffered();
    assert(authorization_writer.end > 0);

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
