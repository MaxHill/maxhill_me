const std = @import("std");
const stdx = @import("stdx");
const assert = std.debug.assert;
const http = std.http;
const auth_callback_server = @import("./auth-callback-server.zig");

const KiB = stdx.KiB;

// TODO: rename AuthInit to something more fitting
const AuthInit = struct { arena: std.mem.Allocator, io: std.Io };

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

pub const OAuth2Client = struct {
    config: OAuth2Config,
    allocator: std.mem.Allocator,

    pub fn init(allocator: std.mem.Allocator, config: OAuth2Config) @This() {
        return .{ .allocator = allocator, .config = config };
    }

    pub fn write_authorization_url(
        self: *const OAuth2Client,
        writer: *std.Io.Writer,
        state: ?[]const u8,
        pkce: ?*const PKCE,
    ) !void {
        try writer.writeAll(self.config.authorization_endpoint);
        try writer.writeAll("?response_type=code");
        try writer.writeAll("&client_id=");
        try writer.writeAll(self.config.client_id);

        if (self.config.redirect_uri) |ru| {
            try writer.writeAll("&redirect_uri=");
            try writeUrlEncoded(writer, ru);
        }

        if (self.config.scope) |scope| {
            try writer.writeAll("&scope=");
            try writeUrlEncoded(writer, scope);
        }

        if (state) |s| {
            try writer.writeAll("&state=");
            try writeUrlEncoded(writer, s);
        }

        if (pkce) |p| {
            try writer.writeAll("&code_challenge=");
            try writer.writeAll(&p.code_challenge);
            try writer.writeAll("&code_challenge_method=S256");
        }

        return;
    }

    fn writeUrlEncoded(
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

    pub fn write_token_exchange_body(self: *const OAuth2Client, writer: *std.Io.Writer, code: []const u8, pkce: ?*const PKCE) !void {
        try writer.writeAll("grant_type=authorization_code");
        try writer.writeAll("&code=");
        try writer.writeAll(code);
        try writer.writeAll("&client_id=");
        try writer.writeAll(self.config.client_id);

        if (self.config.redirect_uri) |uri| {
            try writer.writeAll("&redirect_uri=");
            try writeUrlEncoded(writer, uri);
        }

        if (pkce) |p| {
            try writer.writeAll("&code_verifier=");
            try writeUrlEncoded(writer, &p.code_verifier);
        }
    }

    const TokenResponse = struct {
        access_token: []const u8,
        token_type: []const u8 = "Bearer",
        expires_in: ?i64 = null,
        refresh_token: ?[]const u8 = null,
        scope: ?[]const u8 = null,
    };

    pub fn exchangeAuthorizationCode(self: *const OAuth2Client, code: []const u8, pkce: ?*const PKCE, io: std.Io) !std.json.Parsed(TokenResponse) {
        var client = std.http.Client{ .allocator = self.allocator, .io = io };
        defer client.deinit();

        // Build request body
        var body_buffer: [1 * KiB]u8 = undefined;
        var body_writer: std.Io.Writer = .fixed(&body_buffer);
        try self.write_token_exchange_body(&body_writer, code, pkce);
        const body = body_writer.buffered();

        // Make POST request to token endpoint
        const token_endpoint = try std.Uri.parse(self.config.token_endpoint);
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
            self.allocator,
            .limited(16 * KiB),
        );
        defer self.allocator.free(received_body);

        if (response.head.status != .ok) {
            std.debug.print("Token exchange failed: {d}\n{s}\n", .{
                @backingInt(response.head.status),
                received_body,
            });
            return error.StatusNotOk;
        }

        // Own the strings independently of received_body. The caller must deinit the result.
        return std.json.parseFromSlice(
            TokenResponse,
            self.allocator,
            received_body,
            .{ .allocate = .alloc_always },
        );
    }
};

test "authorization_url writer" {
    const io = std.testing.io;
    const allocator = std.testing.allocator;

    const config = OAuth2Config{
        .client_id = "my_client_id",
        .authorization_endpoint = "http://localhost:3002/authorize",
        .token_endpoint = "http://localhost:3002/token",
        .redirect_uri = "http://localhost:9999/callback",
        .scope = null,
        .client_secret = null,
    };
    const pkce = PKCE.init(io);
    var client = OAuth2Client.init(allocator, config);

    var url_buffer: [4 * KiB]u8 = undefined;
    var url_writer: std.Io.Writer = .fixed(&url_buffer);
    try client.write_authorization_url(
        &url_writer,
        "random_state_123",
        &pkce,
    );
    const auth_url: []const u8 = url_writer.buffered();

    var expected_url_buf: [4096]u8 = undefined;
    const expected_url = try std.mem.print(
        &expected_url_buf,
        "http://localhost:3002/authorize?response_type=code&client_id={s}&redirect_uri=http%3A%2F%2Flocalhost%3A9999%2Fcallback&state={s}&code_challenge={s}&code_challenge_method=S256",
        .{
            config.client_id,
            "random_state_123",
            &pkce.code_challenge,
        },
    );

    try std.testing.expectEqualStrings(expected_url, auth_url);
}

pub const OAuth2Token = struct {
    access_token: []const u8,
    token_type: []const u8,
    expires_in: ?i64,
    refresh_token: ?[]const u8,
    scope: ?[]const u8,
    issued_at: i64,
    allocator: std.mem.Allocator,

    pub fn init(io: std.Io, allocator: std.mem.Allocator, access_token: []const u8, token_type: []const u8) !OAuth2Token {
        const owned_access_token = try allocator.dupe(u8, access_token);
        errdefer allocator.free(owned_access_token);

        const owned_token_type = try allocator.dupe(u8, token_type);
        errdefer allocator.free(owned_token_type);

        return .{
            .access_token = owned_access_token,
            .token_type = owned_token_type,
            .expires_in = null,
            .refresh_token = null,
            .scope = null,
            .issued_at = std.Io.Timestamp.now(io, std.Io.Clock.real).toMilliseconds(),
            .allocator = allocator,
        };
    }

    pub fn deinit(self: OAuth2Token) void {
        self.allocator.free(self.access_token);
        self.allocator.free(self.token_type);
        if (self.refresh_token) |value| self.allocator.free(value);
        if (self.scope) |value| self.allocator.free(value);
    }

    pub fn isExpired(self: *const OAuth2Token) bool {
        if (self.expires_in) |expires| {
            const now = std.time.timestamp();
            const elapsed = now - self.issued_at;
            return elapsed >= expires;
        }
        return false;
    }

    pub fn getAuthorizationHeader(self: *const OAuth2Token) ![]const u8 {
        var buffer: std.ArrayList(u8) = .empty;
        defer buffer.deinit(self.allocator);

        try buffer.appendSlice(self.allocator, self.token_type);
        try buffer.appendSlice(self.allocator, " ");
        try buffer.appendSlice(self.allocator, self.access_token);

        return buffer.toOwnedSlice(self.allocator);
    }
};

// https://whit3rabbit.github.io/zig-bbq-cookbook/04-specialized/11-network-web/12-oauth2-authentication.html
pub fn main(init: AuthInit) !void {
    // var api_client = try AuthApiClient.init(init, "http://localhost:3002");
    // defer api_client.deinit();
    //
    // const response = try api_client.fetch_jwks();
    // defer init.arena.free(response);
    // std.debug.print("Body:\n{s}\n", .{response});

    const config = OAuth2Config{
        .client_id = "my_client_id",
        .authorization_endpoint = "http://localhost:3002/authorize",
        .token_endpoint = "http://localhost:3002/token",
        .redirect_uri = "http://localhost:9999/callback",
        .scope = null,
        .client_secret = null,
    };
    const pkce = PKCE.init(init.io);
    var client = OAuth2Client.init(init.arena, config);

    // Step 1: Build authorization URL
    // 1.1: Generate state
    const rng_impl: std.Random.IoSource = .{ .io = init.io };
    const secure_rand = rng_impl.interface();
    var state_buf: [32]u8 = undefined;
    secure_rand.bytes(&state_buf);
    const state = std.fmt.bytesToHex(state_buf, .lower);

    // 1.2:  build authorization URL
    var url_buffer: [4 * KiB]u8 = undefined;
    var url_writer: std.Io.Writer = .fixed(&url_buffer);
    try client.write_authorization_url(&url_writer, &state, &pkce);
    const auth_url: []const u8 = url_writer.buffered();

    // Print the authorization URL to stdout so it appears in the debugger's
    // program-output stream rather than only in LLDB diagnostics.
    var stdout_buffer: [1 * KiB]u8 = undefined;
    var stdout_file_writer: std.Io.File.Writer = .init(.stdout(), init.io, &stdout_buffer);
    const stdout_writer = &stdout_file_writer.interface;
    try stdout_writer.print("{s}\n", .{auth_url});
    try stdout_writer.flush();

    // Step2: Wait for callback
    // The actual code returned is 35bytes, however there is no rule in the
    // OAuth2 specification about the length. Therefore we have overcapacity
    // here.
    var code_buffer: [1 * KiB]u8 = undefined;
    var code: []u8 = &code_buffer;
    try auth_callback_server.listen(init.io, 9999, &code, &state);
    std.debug.print("code returned={s}", .{code});

    // Step 3: After callback, exchange code for token
    //   TODO(max): We should pass a separate scratch/result approach: parse within
    //   operation-local storage, copy only retained credential fields into
    //   the caller’s result arena, then discard all operation storage.
    //
    // The below makes the reslut be backed by json_buffer.
    // const raw_json = "...";
    // var json_buffer: [1 * KiB]u8 = undefined;
    // var fba = std.heap.FixedBufferAllocator.init(&json_buffer);
    // const Resp = struct {};
    // const result = try std.json.parseFromSlice(Resp, fba.allocator(), raw_json, .{});

    const token_response = try client.exchangeAuthorizationCode(code, &pkce, init.io);
    defer token_response.deinit(); // TODO(max): fix this lifetime

    // TODO(max); Remove allocation here by having a better lifetime management
    // for access_token and token_type
    const token = try OAuth2Token.init(
        init.io,
        init.arena,
        token_response.value.access_token,
        token_response.value.token_type,
    );
    defer token.deinit();

    // Step 4: Store the refresh tokens in the database
    // TODO(max): implement this
    //

    // Step 4: Use token for API requests
    const auth_header = try token.getAuthorizationHeader();
    std.debug.print("Auth Header:{s}\n", .{auth_header});
    // defer allocator.free(auth_header);
    // // Authorization: Bearer access_token_12345
}
