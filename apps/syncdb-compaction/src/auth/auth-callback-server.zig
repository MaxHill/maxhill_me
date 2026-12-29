const std = @import("std");
const stdx = @import("stdx");
const log = std.log;
const net = std.Io.net;
const Io = std.Io;
const Request = std.http.Server.Request;
const assert = std.debug.assert;

const KiB = stdx.KiB;

pub fn bind(io: Io, port: u16) !net.Server {
    assert(port > 9999);
    const loopback: net.IpAddress = .{ .ip4 = .loopback(port) };
    const server = try loopback.listen(io, .{ .reuse_address = true });
    assert(server.socket.address.eql(&loopback));
    return server;
}

pub fn listen(
    io: Io,
    server: *net.Server,
    code: *[]u8,
    state: *const [64]u8,
    result: *anyerror!void,
) void {
    for (state) |byte| assert(std.ascii.isDigit(byte) or (byte >= 'a' and byte <= 'f'));
    const buffer = code.*;
    assert(buffer.len > 0);
    while (true) {
        const stream = server.accept(io) catch |err| {
            log.err("failed to accept connection: {s}", .{@errorName(err)});
            result.* = err;
            return;
        };
        const captured = accept(stream, io, code, state) catch |err| {
            assert(code.ptr == buffer.ptr and code.len == buffer.len);
            result.* = err;
            return;
        };
        assert(code.ptr == buffer.ptr);
        if (captured) {
            assert(code.len > 0 and code.len <= buffer.len);
            break;
        }
        assert(code.len == buffer.len);
    }
}

fn accept(stream: net.Stream, io: Io, code: *[]u8, state: *const [64]u8) !bool {
    assert(code.len > 0);
    defer stream.close(io);

    var recv_buffer: [10 * KiB]u8 = undefined;
    var send_buffer: [100]u8 = undefined;
    var stream_reader = stream.reader(io, &recv_buffer);
    var stream_writer = stream.writer(io, &send_buffer);
    var server = std.http.Server.init(
        &stream_reader.interface,
        &stream_writer.interface,
    );

    while (server.reader.state == .ready) {
        var request = server.receiveHead() catch |err| switch (err) {
            error.HttpConnectionClosing, error.HttpRequestTruncated => return false,
            error.ReadFailed => switch (stream_reader.err.?) {
                error.ConnectionResetByPeer => return false,
                else => |cause| return cause,
            },
            else => return err,
        };

        switch (request.upgradeRequested()) {
            .other, .websocket => return false,
            .none => {
                const target = request.head.target;
                const query_start = std.mem.findScalar(u8, target, '?') orelse target.len;
                if (!std.mem.eql(u8, target[0..query_start], "/callback")) return false;

                const received_code, const received_state =
                    try parse_authorization_callback(target);
                if (!std.mem.eql(u8, received_state, state)) {
                    return error.InvalidState;
                }

                // The target borrows the request buffer, which respond may reuse.
                if (received_code.len > code.*.len) return error.CodeBufferTooSmall;
                @memcpy(code.*[0..received_code.len], received_code);
                try request.respond(
                    "Authentication successfull! \nBack to the terminal, nerd",
                    .{ .keep_alive = false },
                );
                code.* = code.*[0..received_code.len];
                return true;
            },
        }
    }
    return false;
}

pub fn parse_authorization_callback(target: []const u8) !struct { []const u8, []const u8 } {
    assert(target.len > 0);
    const index = std.mem.findScalar(u8, target, '?') orelse
        return error.NoQueryParameter;
    var code: ?[]const u8 = null;
    var state: ?[]const u8 = null;

    const query_string = target[index + 1 ..];
    var query_list = std.mem.splitScalar(u8, query_string, '&');
    while (query_list.next()) |parameter| {
        const equals = std.mem.findScalar(u8, parameter, '=') orelse
            parameter.len;
        const key = parameter[0..equals];
        const value = if (equals < parameter.len)
            parameter[equals + 1 ..]
        else
            "";

        if (std.mem.eql(u8, key, "state")) {
            if (state != null) return error.DuplicateState;
            state = value;
        } else if (std.mem.eql(u8, key, "code")) {
            if (code != null) return error.DuplicateCode;
            code = value;
        }
    }

    // State is ususally optional in OAuth2 but we require it here since it
    // provides protection against CSRF attacks.
    const received_state = state orelse return error.StateParameterNotFound;
    if (received_state.len == 0) return error.StateParameterHasNoValue;

    const received_code = code orelse return error.CodeParameterNotFound;
    if (received_code.len == 0) return error.CodeParameterHasNoValue;
    return .{ received_code, received_state };
}

test "interrupted requests and unsupported upgrades do not abort the next callback" {
    const io = std.testing.io;
    const address = try net.IpAddress.parse("127.0.0.1", 0);
    var server = try address.listen(io, .{});
    defer server.deinit(io);
    const state: [64]u8 = @splat('a');
    var buffer: [16]u8 = undefined;
    var code: []u8 = &buffer;

    {
        // Closing with unread data sends a TCP reset on Linux.
        const peer = try server.socket.address.connect(io, .{ .mode = .stream });
        const stream = try server.accept(io);
        var output = stream.writer(io, &.{});
        try output.interface.writeAll("unread");
        peer.close(io);
        try std.testing.expect(!try accept(stream, io, &code, &state));
    }
    for ([_][]const u8{ "websocket", "h2c" }) |protocol| {
        const peer = try server.socket.address.connect(io, .{ .mode = .stream });
        defer peer.close(io);
        var output = peer.writer(io, &.{});
        try output.interface.print("GET /callback HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: {s}\r\n\r\n", .{protocol});
        try output.interface.flush();
        try std.testing.expect(!try accept(try server.accept(io), io, &code, &state));
        try std.testing.expect(code.ptr == buffer[0..].ptr and code.len == buffer.len);
    }
    {
        const client = try server.socket.address.connect(io, .{ .mode = .stream });
        defer client.close(io);
        var writer = client.writer(io, &.{});
        try writer.interface.writeAll("GET /callback?code=partial");
    }
    const client = try server.socket.address.connect(io, .{ .mode = .stream });
    defer client.close(io);
    var writer = client.writer(io, &.{});
    try writer.interface.print("GET /callback?code=complete&state={s} HTTP/1.1\r\nHost: localhost\r\n\r\n", .{&state});
    try writer.interface.flush();
    var result: anyerror!void = {};
    listen(io, &server, &code, &state, &result);
    try result;
    try std.testing.expectEqualStrings("complete", code);
}

test "Parse errors" {
    try std.testing.expectError(
        error.NoQueryParameter,
        parse_authorization_callback("/callback"),
    );

    try std.testing.expectError(
        error.CodeParameterNotFound,
        parse_authorization_callback("/callback?param1=123&state=abc123"),
    );

    try std.testing.expectError(
        error.CodeParameterHasNoValue,
        parse_authorization_callback("/callback?code&state=abc123"),
    );

    try std.testing.expectError(
        error.CodeParameterHasNoValue,
        parse_authorization_callback("/callback?code=&state=abc123"),
    );
    try std.testing.expectError(
        error.CodeParameterHasNoValue,
        parse_authorization_callback("/callback?code=&other_query_param&state=abc123"),
    );

    try std.testing.expectError(
        error.StateParameterNotFound,
        parse_authorization_callback("/callback?code=abc123&other_query_param"),
    );
    try std.testing.expectError(
        error.StateParameterNotFound,
        parse_authorization_callback("/callback?param1=123"),
    );
    try std.testing.expectError(
        error.StateParameterHasNoValue,
        parse_authorization_callback("/callback?code=abc123&state"),
    );
    try std.testing.expectError(
        error.StateParameterHasNoValue,
        parse_authorization_callback("/callback?code=abc123&state="),
    );
    try std.testing.expectError(
        error.DuplicateCode,
        parse_authorization_callback("/callback?code=abc123&code=def456&state=abc123"),
    );
    try std.testing.expectError(
        error.DuplicateState,
        parse_authorization_callback("/callback?code=abc123&state=abc123&state=def456"),
    );
}

test "Parse code successfully" {
    var code, var state = try parse_authorization_callback("/callback?code=value&param=value&state=abc123");
    try std.testing.expectEqualStrings("value", code);
    try std.testing.expectEqualStrings("abc123", state);

    code, state = try parse_authorization_callback("/callback?code=value&state=abc123");
    try std.testing.expectEqualStrings("value", code);
    try std.testing.expectEqualStrings("abc123", state);

    code, state = try parse_authorization_callback("/callback?some_other_param&code=value&state=abc123");
    try std.testing.expectEqualStrings("value", code);
    try std.testing.expectEqualStrings("abc123", state);
}
