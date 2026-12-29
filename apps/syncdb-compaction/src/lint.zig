//! Source lint rules for Zig, ported from apps/syncdb-server/test/test_lint.ml.
//! Uses `std.zig.Ast` to inspect declarations without compiling them.

const std = @import("std");
const Ast = std.zig.Ast;
const Allocator = std.mem.Allocator;
const Io = std.Io;
const assert = std.debug.assert;

pub const max_function_lines: u32 = 70;
pub const min_assertions_per_function: u32 = 2;

const style_exclusions = [_][]const u8{
    "src/stdx/flags.zig", // TigerBeetle CLI parser
    "src/testing/FRNG.zig", // Matklad's fuzzing driver
};
const length_exception = "// rule-exception: function-length";

pub const LintError = struct {
    message: []const u8,
    filename: []const u8,
    start_line: u32,
    end_line: u32,

    pub fn deinit(self: LintError, gpa: Allocator) void {
        gpa.free(self.message);
        gpa.free(self.filename);
    }
};

const ForbiddenName = struct {
    name: []const u8,
    suggestion: []const u8,
};

const forbidden_names = [_]ForbiddenName{
    .{ .name = "buf", .suggestion = "buffer" },
    .{ .name = "cfg", .suggestion = "configuration" },
    .{ .name = "dest", .suggestion = "destination" },
    .{ .name = "dst", .suggestion = "destination" },
    .{ .name = "errs", .suggestion = "errors" },
    .{ .name = "fn", .suggestion = "function" },
    .{ .name = "fmt", .suggestion = "format" },
    .{ .name = "idx", .suggestion = "index" },
    .{ .name = "len", .suggestion = "length" },
    .{ .name = "msg", .suggestion = "message" },
    .{ .name = "num", .suggestion = "number" },
    .{ .name = "obj", .suggestion = "object" },
    .{ .name = "op", .suggestion = "operation" },
    .{ .name = "param", .suggestion = "parameter" },
    .{ .name = "params", .suggestion = "parameters" },
    .{ .name = "pos", .suggestion = "position" },
    .{ .name = "prev", .suggestion = "previous" },
    .{ .name = "ptr", .suggestion = "pointer" },
    .{ .name = "ref", .suggestion = "reference" },
    .{ .name = "req", .suggestion = "request" },
    .{ .name = "resp", .suggestion = "response" },
    .{ .name = "src", .suggestion = "source" },
    .{ .name = "tmp", .suggestion = "temporary" },
    .{ .name = "val", .suggestion = "value" },
};

/// Returns the preferred full name when `name` is a banned abbreviation.
pub fn suggestionForName(name: []const u8) ?[]const u8 {
    assert(name.len > 0);
    var lower_buffer: [128]u8 = undefined;
    if (name.len > lower_buffer.len) return null;
    const lower = std.ascii.lowerString(lower_buffer[0..name.len], name);
    assert(lower.len == name.len);
    for (forbidden_names) |entry| {
        if (std.mem.eql(u8, lower, entry.name)) return entry.suggestion;
    }
    return null;
}

fn formatNameError(gpa: Allocator, name: []const u8, suggestion: []const u8) ![]u8 {
    assert(name.len > 0);
    assert(suggestion.len > 0);
    if (std.ascii.eqlIgnoreCase(name, "ptr")) {
        return try gpa.dupe(u8, "ptr abbriviation is not allowed use full names like: \"pointer\"");
    }
    return try std.fmt.allocPrint(
        gpa,
        "\"{s}\" abbriviation is not allowed use full names like: \"{s}\"",
        .{ name, suggestion },
    );
}

fn nodeLineSpan(tree: Ast, node: Ast.Node.Index) struct { start_line: u32, end_line: u32, line_count: u32 } {
    const start = tree.tokenLocation(0, tree.firstToken(node));
    const end = tree.tokenLocation(0, tree.lastToken(node));
    assert(end.line >= start.line);
    const line_count: u32 = @intCast(end.line - start.line + 1);
    assert(line_count >= 1);
    return .{
        .start_line = @intCast(start.line + 1),
        .end_line = @intCast(end.line + 1),
        .line_count = line_count,
    };
}

fn appendError(
    gpa: Allocator,
    errors: *std.ArrayList(LintError),
    filename: []const u8,
    start_line: u32,
    end_line: u32,
    message: []u8,
) !void {
    assert(message.len > 0);
    assert(filename.len > 0);
    const owned_filename = try gpa.dupe(u8, filename);
    errdefer gpa.free(owned_filename);
    try errors.append(gpa, .{
        .message = message,
        .filename = owned_filename,
        .start_line = start_line,
        .end_line = end_line,
    });
}

fn checkName(
    gpa: Allocator,
    errors: *std.ArrayList(LintError),
    filename: []const u8,
    name: []const u8,
    start_line: u32,
    end_line: u32,
) !void {
    assert(name.len > 0);
    const suggestion = suggestionForName(name) orelse return;
    const message = try formatNameError(gpa, name, suggestion);
    errdefer gpa.free(message);
    try appendError(gpa, errors, filename, start_line, end_line, message);
}

const NameCase = enum { snake_case, capital_case, type_factory };

fn matches_name_case(name: []const u8, name_case: NameCase) bool {
    assert(name.len > 0);
    switch (name_case) {
        .type_factory => return matches_name_case(name, .capital_case) or matches_name_case(name, .snake_case),
        .snake_case => {
            if (!std.ascii.isLower(name[0])) return false;
            var separator = false;
            for (name[1..]) |byte| {
                if (byte == '_') {
                    if (separator) return false;
                    separator = true;
                } else {
                    if (!std.ascii.isLower(byte) and !std.ascii.isDigit(byte)) return false;
                    separator = false;
                }
            }
            return !separator;
        },
        .capital_case => {
            if (!std.ascii.isUpper(name[0])) return false;
            for (name[1..]) |byte| {
                if (!std.ascii.isAlphanumeric(byte)) return false;
            }
            return true;
        },
    }
}

fn check_name_case(
    gpa: Allocator,
    tree: Ast,
    errors: *std.ArrayList(LintError),
    filename: []const u8,
    name_token: Ast.TokenIndex,
    kind: []const u8,
    name_case: NameCase,
) !void {
    const spelling = tree.tokenSlice(name_token);
    assert(spelling.len != 0);
    assert(kind.len != 0);
    if (std.mem.eql(u8, spelling, "_")) return;
    const name = if (std.mem.startsWith(u8, spelling, "@\"")) spelling[2 .. spelling.len - 1] else spelling;
    if (name.len != 0 and matches_name_case(name, name_case)) return;
    const line: u32 = @intCast(tree.tokenLocation(0, name_token).line + 1);
    const message = try std.fmt.allocPrint(gpa, "{s} '{s}' must use {s}", .{
        kind, spelling,
        switch (name_case) {
            .snake_case => "snake_case",
            .capital_case => "CapitalCase",
            .type_factory => "CapitalCase or snake_case",
        },
    });
    errdefer gpa.free(message);
    try appendError(gpa, errors, filename, line, line, message);
}

fn nameIsAssertLike(name: []const u8) bool {
    assert(name.len > 0);
    if (std.mem.eql(u8, name, "assert")) return true;
    if (std.mem.startsWith(u8, name, "assert_")) return true;
    return false;
}

fn calleeIsAssertLike(tree: Ast, node: Ast.Node.Index) bool {
    var current = node;
    while (true) {
        switch (tree.nodeTag(current)) {
            .identifier => {
                const token = tree.nodeMainToken(current);
                assert(tree.tokenTag(token) == .identifier);
                return nameIsAssertLike(tree.tokenSlice(token));
            },
            .field_access => {
                const field_token = tree.nodeData(current).node_and_token[1];
                assert(tree.tokenTag(field_token) == .identifier);
                return nameIsAssertLike(tree.tokenSlice(field_token));
            },
            .grouped_expression => {
                current = tree.nodeData(current).node_and_token[0];
            },
            else => return false,
        }
    }
}

fn markAssertionsInNode(tree: Ast, root: Ast.Node.Index, assertions: *std.DynamicBitSetUnmanaged) void {
    const first_token = tree.firstToken(root);
    const last_token = tree.lastToken(root);
    assert(last_token >= first_token);

    var index: u32 = 0;
    while (index < tree.nodes.len) : (index += 1) {
        const node: Ast.Node.Index = @fromBackingInt(@intCast(index));
        const main_token = tree.nodeMainToken(node);
        if (main_token < first_token or main_token > last_token) continue;

        switch (tree.nodeTag(node)) {
            .builtin_call,
            .builtin_call_comma,
            .builtin_call_two,
            .builtin_call_two_comma,
            => {
                if (std.mem.eql(u8, tree.tokenSlice(main_token), "@assert")) {
                    assertions.set(index);
                }
            },
            .call,
            .call_comma,
            .call_one,
            .call_one_comma,
            => {
                const callee: Ast.Node.Index = switch (tree.nodeTag(node)) {
                    .call, .call_comma => tree.nodeData(node).node_and_extra[0],
                    .call_one, .call_one_comma => tree.nodeData(node).node_and_opt_node[0],
                    else => unreachable,
                };
                if (calleeIsAssertLike(tree, callee)) assertions.set(index);
            },
            else => {},
        }
    }
}

fn varDeclNameToken(tree: Ast, node: Ast.Node.Index) ?Ast.TokenIndex {
    const full = tree.fullVarDecl(node) orelse return null;
    const name_token = full.ast.mut_token + 1;
    if (name_token >= tree.tokens.len) return null;
    if (tree.tokenTag(name_token) != .identifier) return null;
    return name_token;
}

fn nodeContainsIdentifier(tree: Ast, node: Ast.Node.Index, identifier: []const u8) bool {
    assert(identifier.len > 0);
    const first_token = tree.firstToken(node);
    const last_token = tree.lastToken(node);
    assert(last_token >= first_token);

    var token = first_token;
    while (token <= last_token) : (token += 1) {
        if (tree.tokenTag(token) != .identifier) continue;
        if (std.mem.eql(u8, tree.tokenSlice(token), identifier)) return true;
    }
    return false;
}

fn fnProtoHasParameterTypeIdentifier(tree: Ast, fn_proto: *const Ast.full.FnProto, identifier: []const u8) bool {
    assert(identifier.len > 0);
    var param_iterator = fn_proto.iterate(&tree);
    while (param_iterator.next()) |parameter| {
        const type_node = parameter.type_expr orelse continue;
        if (nodeContainsIdentifier(tree, type_node, identifier)) return true;
    }
    return false;
}

fn functionSkipsAssertionFloor(tree: Ast, fn_proto: *const Ast.full.FnProto, function_name: []const u8) bool {
    assert(function_name.len > 0);
    if (std.mem.eql(u8, function_name, "main")) return true;
    if (fnProtoHasParameterTypeIdentifier(tree, fn_proto, "Smith")) return true;
    return false;
}

fn functionReturnsType(tree: Ast, fn_proto: *const Ast.full.FnProto) bool {
    const return_type_node = fn_proto.ast.return_type.unwrap() orelse return false;
    const first_token = tree.firstToken(return_type_node);
    const last_token = tree.lastToken(return_type_node);

    assert(last_token >= first_token);
    if (first_token != last_token) return false;
    return std.mem.eql(u8, tree.tokenSlice(first_token), "type");
}

fn nodeContainsNode(tree: Ast, outer: Ast.Node.Index, inner: Ast.Node.Index) bool {
    const outer_first_token = tree.firstToken(outer);
    const outer_last_token = tree.lastToken(outer);
    const inner_first_token = tree.firstToken(inner);
    const inner_last_token = tree.lastToken(inner);

    assert(outer_last_token >= outer_first_token);
    assert(inner_last_token >= inner_first_token);
    return outer_first_token <= inner_first_token and inner_last_token <= outer_last_token;
}

fn nodeIsInsideNodeWithTag(tree: Ast, child: Ast.Node.Index, node_tag: Ast.Node.Tag) bool {
    var index: u32 = 0;
    while (index < tree.nodes.len) : (index += 1) {
        const possible_parent: Ast.Node.Index = @fromBackingInt(@intCast(index));
        if (possible_parent == child) continue;
        if (tree.nodeTag(possible_parent) != node_tag) continue;
        if (nodeContainsNode(tree, possible_parent, child)) return true;
    }
    return false;
}

fn comptimeBlockCountsForAssertionDensity(tree: Ast, node: Ast.Node.Index) bool {
    assert(tree.nodeTag(node) == .@"comptime");
    if (nodeIsInsideNodeWithTag(tree, node, .fn_decl)) return false;
    if (nodeIsInsideNodeWithTag(tree, node, .test_decl)) return false;
    if (nodeIsInsideNodeWithTag(tree, node, .@"comptime")) return false;
    return true;
}

const AssertionDensity = struct {
    function_count: u32 = 0,
    // A method and its enclosing type factory can visit the same call node.
    assertions: std.DynamicBitSetUnmanaged,
};

fn hasLengthException(tree: Ast, node: Ast.Node.Index) bool {
    const start = tree.tokenStart(tree.firstToken(node));
    var lines = std.mem.splitBackwardsScalar(u8, tree.source[0..start], '\n');
    const indent = lines.next() orelse return false;
    if (std.mem.trim(u8, indent, " \t").len != 0) return false;
    const previous = lines.next() orelse return false;
    return std.mem.eql(u8, std.mem.trim(u8, previous, " \t\r"), length_exception);
}

fn checkFunction(
    gpa: Allocator,
    tree: Ast,
    errors: *std.ArrayList(LintError),
    filename: []const u8,
    node: Ast.Node.Index,
    assertion_density: *AssertionDensity,
) !void {
    assert(tree.nodeTag(node) == .fn_decl);
    const proto_node, const body_node = tree.nodeData(node).node_and_node;

    var proto_buffer: [1]Ast.Node.Index = undefined;
    const fn_proto = tree.fullFnProto(&proto_buffer, proto_node).?;

    const span = nodeLineSpan(tree, body_node);
    const function_name: ?[]const u8 = if (fn_proto.name_token) |token|
        tree.tokenSlice(token)
    else
        null;

    if (function_name) |name| {
        try checkName(gpa, errors, filename, name, span.start_line, span.end_line);
    }

    const returns_type = functionReturnsType(tree, &fn_proto);
    if (!returns_type and span.line_count > max_function_lines and !hasLengthException(tree, node)) {
        const hint = " For an exception, put `" ++ length_exception ++ "` directly above the declaration.";
        const message = if (function_name) |name|
            try std.fmt.allocPrint(
                gpa,
                "function \"{s}\" is too long ({d} lines). Maximum is {d} lines." ++ hint,
                .{ name, span.line_count, max_function_lines },
            )
        else
            try std.fmt.allocPrint(
                gpa,
                "function is too long ({d} lines). Maximum is {d} lines." ++ hint,
                .{ span.line_count, max_function_lines },
            );
        errdefer gpa.free(message);
        try appendError(gpa, errors, filename, span.start_line, span.end_line, message);
    }

    // Match the OCaml port: only named functions need the assertion density check.
    if (function_name) |name| {
        if (!functionSkipsAssertionFloor(tree, &fn_proto, name)) {
            assertion_density.function_count += 1;
            markAssertionsInNode(tree, body_node, &assertion_density.assertions);
        }
    }

    var param_iterator = fn_proto.iterate(&tree);
    while (param_iterator.next()) |parameter| {
        const name_token = parameter.name_token orelse continue;
        const name = tree.tokenSlice(name_token);
        const location = tree.tokenLocation(0, name_token);
        const line: u32 = @intCast(location.line + 1);
        try checkName(gpa, errors, filename, name, line, line);
    }
}

// The AST does not resolve aliases or know what an arbitrary call returns.
// An explicit `: type` annotation makes such declarations checkable.
fn initializer_name_case(tree: Ast, node: Ast.Node.Index) ?NameCase {
    var members: [2]Ast.Node.Index = undefined;
    if (tree.fullContainerDecl(&members, node) != null) return .capital_case;
    return switch (tree.nodeTag(node)) {
        .array_type,
        .array_type_sentinel,
        .optional_type,
        .ptr_type,
        .ptr_type_aligned,
        .ptr_type_sentinel,
        .ptr_type_bit_range,
        .error_set_decl,
        .error_union,
        .fn_proto,
        .fn_proto_one,
        .fn_proto_multi,
        .fn_proto_simple,
        => .capital_case,
        .grouped_expression => initializer_name_case(tree, tree.nodeData(node).node_and_token[0]),
        .identifier => blk: {
            const name = tree.tokenSlice(tree.nodeMainToken(node));
            for ([_][]const u8{ "true", "false", "undefined", "null" }) |value| {
                if (std.mem.eql(u8, name, value)) break :blk .snake_case;
            }
            break :blk if (std.zig.isPrimitive(name)) .capital_case else null;
        },
        .builtin_call, .builtin_call_comma, .builtin_call_two, .builtin_call_two_comma => blk: {
            const name = tree.tokenSlice(tree.nodeMainToken(node));
            for ([_][]const u8{ "@This", "@TypeOf", "@Struct", "@Union", "@Enum", "@Int", "@Tuple", "@Pointer", "@Fn", "@Type" }) |builtin_name| {
                if (std.mem.eql(u8, name, builtin_name)) break :blk .capital_case;
            }
            break :blk null;
        },
        .number_literal,
        .char_literal,
        .string_literal,
        .multiline_string_literal,
        .enum_literal,
        .error_value,
        .bool_not,
        .negation,
        .negation_wrap,
        .add,
        .sub,
        .mul,
        .div,
        .mod,
        .equal_equal,
        .bang_equal,
        .less_than,
        .less_or_equal,
        .greater_than,
        .greater_or_equal,
        .bool_and,
        .bool_or,
        => .snake_case,
        else => if (tree.fullStructInit(&members, node) != null or tree.fullArrayInit(&members, node) != null)
            .snake_case
        else
            null,
    };
}

fn checkVarDecl(
    gpa: Allocator,
    tree: Ast,
    errors: *std.ArrayList(LintError),
    filename: []const u8,
    node: Ast.Node.Index,
) !void {
    const name_token = varDeclNameToken(tree, node) orelse return;
    const name = tree.tokenSlice(name_token);
    const span = nodeLineSpan(tree, node);
    try checkName(gpa, errors, filename, name, span.start_line, span.end_line);

    const declaration = tree.fullVarDecl(node).?;
    const name_case: NameCase = if (declaration.ast.type_node.unwrap()) |type_node| blk: {
        const type_name = tree.tokenSlice(tree.firstToken(type_node));
        break :blk if (tree.firstToken(type_node) == tree.lastToken(type_node) and
            std.mem.eql(u8, type_name, "type")) .capital_case else .snake_case;
    } else if (declaration.ast.init_node.unwrap()) |initializer|
        initializer_name_case(tree, initializer) orelse return
    else
        return;
    try check_name_case(gpa, tree, errors, filename, name_token, "variable", name_case);
}

fn checkContainerField(
    gpa: Allocator,
    tree: Ast,
    errors: *std.ArrayList(LintError),
    filename: []const u8,
    node: Ast.Node.Index,
) !void {
    const field = tree.fullContainerField(node) orelse return;
    if (field.ast.tuple_like) return;
    const name_token = field.ast.main_token;
    if (tree.tokenTag(name_token) != .identifier) return;
    const name = tree.tokenSlice(name_token);
    const span = nodeLineSpan(tree, node);
    try checkName(gpa, errors, filename, name, span.start_line, span.end_line);
}

/// Lint a full Zig source buffer. Parse errors are reported as lint errors.
pub fn lintSource(
    gpa: Allocator,
    filename: []const u8,
    source: [:0]const u8,
    errors: *std.ArrayList(LintError),
) !void {
    assert(filename.len > 0);

    var tree = try Ast.parse(gpa, source, .{ .mode = .zig });
    defer tree.deinit(gpa);

    if (tree.errors.len > 0) {
        const message = try std.fmt.allocPrint(
            gpa,
            "failed to parse Zig source ({d} parse error(s))",
            .{tree.errors.len},
        );
        errdefer gpa.free(message);
        try appendError(gpa, errors, filename, 1, 1, message);
        return;
    }

    for (style_exclusions) |path| {
        if (std.mem.eql(u8, filename, path)) return;
    }

    var assertion_density: AssertionDensity = .{
        .assertions = try .initEmpty(gpa, tree.nodes.len),
    };
    defer assertion_density.assertions.deinit(gpa);

    var index: u32 = 0;
    while (index < tree.nodes.len) : (index += 1) {
        const node: Ast.Node.Index = @fromBackingInt(@intCast(index));
        switch (tree.nodeTag(node)) {
            .fn_decl => try checkFunction(gpa, tree, errors, filename, node, &assertion_density),
            .fn_proto, .fn_proto_one, .fn_proto_multi, .fn_proto_simple => {
                var buffer: [1]Ast.Node.Index = undefined;
                const prototype = tree.fullFnProto(&buffer, node).?;
                if (prototype.name_token) |name_token| {
                    const name_case: NameCase = if (functionReturnsType(tree, &prototype)) .type_factory else .snake_case;
                    try check_name_case(gpa, tree, errors, filename, name_token, "function", name_case);
                }
            },
            .@"comptime" => {
                if (comptimeBlockCountsForAssertionDensity(tree, node)) {
                    markAssertionsInNode(tree, node, &assertion_density.assertions);
                }
            },
            .global_var_decl,
            .local_var_decl,
            .simple_var_decl,
            .aligned_var_decl,
            => try checkVarDecl(gpa, tree, errors, filename, node),
            .container_field,
            .container_field_init,
            .container_field_align,
            => try checkContainerField(gpa, tree, errors, filename, node),
            else => {},
        }
    }

    const assertion_count_min = assertion_density.function_count * min_assertions_per_function;
    const assertion_count = assertion_density.assertions.count();
    if (assertion_count < assertion_count_min) {
        const message = try std.fmt.allocPrint(
            gpa,
            "source has {d} assertion-like calls across {d} checked functions. " ++
                "Minimum is {d} total ({d} per function average).",
            .{
                assertion_count,
                assertion_density.function_count,
                assertion_count_min,
                min_assertions_per_function,
            },
        );
        errdefer gpa.free(message);
        try appendError(gpa, errors, filename, 1, 1, message);
    }
}

pub fn lintFile(gpa: Allocator, io: Io, path: []const u8, errors: *std.ArrayList(LintError)) !void {
    assert(path.len > 0);
    const source = try Io.Dir.cwd().readFileAllocOptions(
        io,
        path,
        gpa,
        .limited(16 * 1024 * 1024),
        .of(u8),
        0,
    );
    defer gpa.free(source);
    try lintSource(gpa, path, source, errors);
}

pub fn freeErrors(gpa: Allocator, errors: *std.ArrayList(LintError)) void {
    for (errors.items) |item| item.deinit(gpa);
    errors.deinit(gpa);
}

fn expectMessageContains(errors: []const LintError, needle: []const u8) !void {
    assert(needle.len > 0);
    for (errors) |item| {
        if (std.mem.indexOf(u8, item.message, needle) != null) return;
    }
    std.debug.print("expected a lint message containing: {s}\n", .{needle});
    for (errors) |item| {
        std.debug.print("  - {s}\n", .{item.message});
    }
    return error.TestExpectedEqual;
}

test "name validator rejects banned abbreviations" {
    try std.testing.expect(suggestionForName("arg") == null);
    try std.testing.expect(suggestionForName("args") == null);
    try std.testing.expect(suggestionForName("err") == null);
    try std.testing.expect(suggestionForName("buf") != null);
    try std.testing.expect(suggestionForName("buffer") == null);
    try std.testing.expect(suggestionForName("IDX") != null);
    try std.testing.expect(suggestionForName("length") == null);
}

test "lint reports short functions without enough assertions" {
    const source =
        \\pub fn add(left: i32, right: i32) i32 {
        \\    return left + right;
        \\}
    ;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    try lintSource(std.testing.allocator, "synthetic.zig", source, &errors);
    try std.testing.expect(errors.items.len >= 1);
    try expectMessageContains(errors.items, "source has 0 assertion-like calls across 1 checked functions");
}

test "lint accepts functions that meet the assertion floor" {
    const source =
        \\const std = @import("std");
        \\pub fn add(left: i32, right: i32) i32 {
        \\    std.debug.assert(true);
        \\    std.debug.assert(left != right or left == right);
        \\    return left + right;
        \\}
    ;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    try lintSource(std.testing.allocator, "synthetic.zig", source, &errors);
    try std.testing.expectEqual(@as(usize, 0), errors.items.len);
}

test "lint counts top-level comptime assertions toward density" {
    const source =
        \\const std = @import("std");
        \\comptime {
        \\    std.debug.assert(true);
        \\    std.debug.assert(@sizeOf(usize) > 0);
        \\}
        \\pub fn value() i32 {
        \\    return 1;
        \\}
    ;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    try lintSource(std.testing.allocator, "synthetic.zig", source, &errors);
    try std.testing.expectEqual(@as(usize, 0), errors.items.len);
}

test "lint skips assertion floor for test declarations" {
    const source =
        \\const std = @import("std");
        \\test "basic add functionality" {
        \\    try std.testing.expect(true);
        \\}
    ;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    try lintSource(std.testing.allocator, "synthetic.zig", source, &errors);
    try std.testing.expectEqual(@as(usize, 0), errors.items.len);
}

test "lint reports banned parameter names" {
    const source =
        \\const std = @import("std");
        \\pub fn use(buf: []u8) void {
        \\    std.debug.assert(buf.len >= 0);
        \\    std.debug.assert(true);
        \\    _ = buf;
        \\}
    ;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    try lintSource(std.testing.allocator, "synthetic.zig", source, &errors);
    try expectMessageContains(errors.items, "\"buf\" abbriviation");
}

test "lint ignores stdlib len field access" {
    const source =
        \\const std = @import("std");
        \\pub fn count(items: []const u8) u32 {
        \\    std.debug.assert(items.len > 0);
        \\    std.debug.assert(items.len >= 1);
        \\    return @as(u32, items.len);
        \\}
    ;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    try lintSource(std.testing.allocator, "synthetic.zig", source, &errors);
    try std.testing.expectEqual(@as(usize, 0), errors.items.len);
}

test "lint skips assertion floor for Zig entry points" {
    const source =
        \\const std = @import("std");
        \\pub fn main(init: std.process.Init) !void {
        \\    _ = init;
        \\}
    ;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    try lintSource(std.testing.allocator, "synthetic.zig", source, &errors);
    try std.testing.expectEqual(@as(usize, 0), errors.items.len);
}

test "lint skips assertion floor for fuzz callbacks" {
    const source =
        \\const std = @import("std");
        \\fn check_fuzz_case(context: void, smith: *std.testing.Smith) !void {
        \\    _ = context;
        \\    _ = smith;
        \\}
    ;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    try lintSource(std.testing.allocator, "synthetic.zig", source, &errors);
    try std.testing.expectEqual(@as(usize, 0), errors.items.len);
}

test "lint reports functions that exceed the line limit" {
    var source_list: std.ArrayList(u8) = .empty;
    defer source_list.deinit(std.testing.allocator);

    const marker = "// rule-exception: function-length\n";
    try source_list.appendSlice(std.testing.allocator, marker);
    try source_list.appendSlice(std.testing.allocator, "pub fn longFunction() void {\n");
    try source_list.appendSlice(std.testing.allocator, "    std.debug.assert(true);\n");
    try source_list.appendSlice(std.testing.allocator, "    std.debug.assert(true);\n");
    var line_index: u32 = 0;
    while (line_index < max_function_lines) : (line_index += 1) {
        try source_list.appendSlice(std.testing.allocator, "    _ = 1;\n");
    }
    try source_list.appendSlice(std.testing.allocator, "}\n");
    try source_list.append(std.testing.allocator, 0);

    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    const source = source_list.items[0 .. source_list.items.len - 1 :0];
    try lintSource(std.testing.allocator, "synthetic.zig", source[marker.len..], &errors);
    try expectMessageContains(errors.items, "is too long");
    try expectMessageContains(errors.items, "// rule-exception: function-length");

    var marked: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &marked);
    try lintSource(std.testing.allocator, "synthetic.zig", source, &marked);
    try std.testing.expectEqual(1, marked.items.len);
    try expectMessageContains(marked.items, "function 'longFunction' must use snake_case");
}

test "vendored style exclusions match exact paths and still report parse errors" {
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);
    const source = "fn badName() void {}";
    try lintSource(std.testing.allocator, "src/stdx/flags.zig", source, &errors);
    try lintSource(std.testing.allocator, "src/testing/FRNG.zig", source, &errors);
    try std.testing.expectEqual(0, errors.items.len);
    try lintSource(std.testing.allocator, "src/cli/flags.zig", source, &errors);
    try expectMessageContains(errors.items, "must use snake_case");
    try lintSource(std.testing.allocator, "src/stdx/flags.zig", "fn broken(", &errors);
    try expectMessageContains(errors.items, "failed to parse");
}

test "lint skips the type factory line limit and counts nested assertions once" {
    var source_list: std.ArrayList(u8) = .empty;
    defer source_list.deinit(std.testing.allocator);

    try source_list.appendSlice(std.testing.allocator, "const std = @import(\"std\");\n");
    try source_list.appendSlice(std.testing.allocator, "fn make_pool(comptime Slot: type) type {\n");
    try source_list.appendSlice(std.testing.allocator, "    std.debug.assert(@sizeOf(Slot) > 0);\n");
    try source_list.appendSlice(std.testing.allocator, "    return struct {\n");
    try source_list.appendSlice(std.testing.allocator, "        pub fn check() void {\n");
    try source_list.appendSlice(std.testing.allocator, "            std.debug.assert(true);\n");
    try source_list.appendSlice(std.testing.allocator, "            std.debug.assert(@sizeOf(Slot) >= 0);\n");
    try source_list.appendSlice(std.testing.allocator, "        }\n");
    var line_index: u32 = 0;
    while (line_index < max_function_lines) : (line_index += 1) {
        try source_list.appendSlice(std.testing.allocator, "        // returned struct documentation line\n");
    }
    try source_list.appendSlice(std.testing.allocator, "    };\n");
    try source_list.appendSlice(std.testing.allocator, "}\n");
    try source_list.append(std.testing.allocator, 0);

    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);

    try lintSource(
        std.testing.allocator,
        "synthetic.zig",
        source_list.items[0 .. source_list.items.len - 1 :0],
        &errors,
    );
    try std.testing.expectEqual(1, errors.items.len);
    try expectMessageContains(errors.items, "source has 3 assertion-like calls across 2 checked functions");
}

test "lint checks function and variable naming conventions" {
    const source =
        \\const bad_type = enum { ready };
        \\const BAD_VALUE = 40 + 2;
        \\const explicit_type: type = make_type();
        \\const GoodType = struct {};
        \\const GoodAlias: type = GoodType;
        \\const good_value = GoodType{};
        \\const external_alias = other.member;
        \\extern fn ExternalFunction() void;
        \\extern fn SlotPoolType() type;
        \\extern fn make_pool() type;
        \\extern fn badFactory() type;
        \\fn badFunction() void {
        \\    const UpperLocal: bool = true;
        \\    assert(UpperLocal);
        \\    assert(true);
        \\}
    ;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(std.testing.allocator, &errors);
    try lintSource(std.testing.allocator, "synthetic.zig", source, &errors);
    try expectMessageContains(errors.items, "function 'badFunction' must use snake_case");
    try expectMessageContains(errors.items, "function 'ExternalFunction' must use snake_case");
    try expectMessageContains(errors.items, "function 'badFactory' must use CapitalCase or snake_case");
    try expectMessageContains(errors.items, "variable 'bad_type' must use CapitalCase");
    try expectMessageContains(errors.items, "variable 'BAD_VALUE' must use snake_case");
    try expectMessageContains(errors.items, "variable 'UpperLocal' must use snake_case");
    try expectMessageContains(errors.items, "variable 'explicit_type' must use CapitalCase");
    try std.testing.expectEqual(@as(usize, 7), errors.items.len);
}

test "lint project sources" {
    const io = std.testing.io;
    var src_dir = Io.Dir.cwd().openDir(io, "src", .{ .iterate = true }) catch |err| {
        // Allow running the synthetic unit tests above from a scratch cwd.
        if (err == error.FileNotFound) return;
        return err;
    };
    defer src_dir.close(io);

    const gpa = std.testing.allocator;
    var errors: std.ArrayList(LintError) = .empty;
    defer freeErrors(gpa, &errors);

    var walker = try src_dir.walk(gpa);
    defer walker.deinit();
    while (try walker.next(io)) |entry| {
        if (entry.kind != .file) continue;
        if (!std.mem.endsWith(u8, entry.path, ".zig")) continue;
        if (std.mem.eql(u8, entry.path, "lint.zig")) continue;

        const path = try std.fmt.allocPrint(gpa, "src/{s}", .{entry.path});
        defer gpa.free(path);
        try lintFile(gpa, io, path, &errors);
    }

    if (errors.items.len > 0) {
        for (errors.items) |item| {
            std.debug.print(
                "{s}:{d}:1: error: {s}\n",
                .{ item.filename, item.start_line, item.message },
            );
            if (item.end_line != item.start_line) {
                std.debug.print(
                    "{s}:{d}:1: note: lint span ends here\n",
                    .{ item.filename, item.end_line },
                );
            }
        }
        return error.LintFailed;
    }
}
