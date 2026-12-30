//! The purpose of `flags` is to define standard behavior for parsing CLI arguments and provide
//! a specific parsing library, implementing this behavior.
//!
//! These are TigerBeetle CLI guidelines:
//!
//!    - The main principle is robustness --- make operator errors harder to make.
//!    - For production usage, avoid defaults.
//!    - Thoroughly validate options.
//!    - In particular, check that no options are repeated.
//!    - Use only long options (`--addresses`).
//!    - Exception: `-h/--help` is allowed.
//!    - Use `--key=value` syntax for an option with an argument.
//!      Don't use `--key value`, as that can be ambiguous (e.g., `--key --verbose`).
//!    - Use subcommand syntax when appropriate.
//!    - Use positional arguments when appropriate.
//!
//! Design choices for this particular `flags` library:
//!
//! - Be a 80% solution. Parsing arguments is a surprisingly vast topic: auto-generated help,
//!   bash completions, typo correction. Rather than providing a definitive solution, `flags`
//!   is just one possible option. It is ok to re-implement arg parsing in a different way, as long
//!   as the CLI guidelines are observed.
//!
//! - No auto-generated help. Zig doesn't expose doc comments through `@typeInfo`, so its hard to
//!   implement auto-help nicely. Additionally, fully hand-crafted `--help` message can be of
//!   higher quality.
//!
//! - Fatal errors. It might be "cleaner" to use `try` to propagate the error to the caller, but
//!   during early CLI parsing, it is much simpler to terminate the process directly and save the
//!   caller the hassle of propagating errors. The `fatal` function is public, to allow the caller
//!   to run additional validation or parsing using the same error reporting mechanism.
//!
//! - Concise DSL. Most cli parsing is done for ad-hoc tools like benchmarking, where the ability to
//!   quickly add a new argument is valuable. As this is a 80% solution, production code may use
//!   more verbose approach if it gives better UX.
//!
//! - Caller manages ArgsIterator. ArgsIterator owns the backing memory of the args, so we let the
//!   caller to manage the lifetime. The caller should be skipping program name.

const std = @import("std");
const builtin = @import("builtin");
const assert = std.debug.assert;

const Allocator = std.mem.Allocator;

arena: std.heap.ArenaAllocator,

const Flags = @This();

pub fn init(gpa: Allocator) Flags {
    return .{
        .arena = std.heap.ArenaAllocator.init(gpa),
    };
}

pub fn deinit(flags: *Flags, gpa: Allocator) void {
    assert(std.meta.eql(flags.arena.child_allocator, gpa));
    flags.arena.deinit();
    flags.* = undefined;
}

/// Format and print an error message to stderr, then exit with an exit code of 1.
pub fn fatal(comptime fmt_string: []const u8, args: anytype) noreturn {
    std.debug.print("error: " ++ fmt_string ++ "\n", args);
    // NB: this status must match vsr.FatalReason.cli, but it would be wrong for flags to depend on
    // vsr. The right way would be to parametrize flags by this behavior, and let the caller inject
    // the implementation of fatal function, but let's be pragmatic here and just match the behavior
    // manually.
    std.process.exit(1);
}

fn oom(_: error{OutOfMemory}) noreturn {
    fatal("error: out of memory when parsing cli", .{});
}

/// Parse CLI arguments for subcommands specified as Zig `struct` or `union(enum)`:
///
/// ```
/// const CLIArgs = union(enum) {
///    start: struct { addresses: []const u8, replica: u32 },
///    format: struct {
///        verbose: bool = false,
///        @"--": void,
///        path: []const u8,
///    },
///
///    pub const help =
///        \\ tigerbeetle start --addresses=<addresses> --replica=<replica>
///        \\ tigerbeetle format [--verbose] <path>
/// }
///
/// const cli_args = parse_commands(&args, CLIArgs);
/// ```
///
/// `@"--"` field is treated specially, it delineates positional arguments.
///
/// If `pub const help` declaration is present, it is used to implement `-h/--help` argument.
///
/// Value parsing can be customized on per-type basis via `parse_flag_value` customization point.
pub fn parse(flags: *Flags, comptime CLIArgs: type, process_args: std.process.Args) CLIArgs {
    comptime assert(CLIArgs != void);

    const arena = flags.arena.allocator();

    var args = std.process.Args.Iterator.initAllocator(process_args, arena) catch |err| oom(err);
    if (!args.skip()) fatal("executable name missing", .{});

    return parse_flags(arena, &args, CLIArgs);
}

fn show_help_if_requested(comptime Command: type, arg: []const u8) void {
    if (!@hasDecl(Command, "help")) return;
    if (std.mem.eql(u8, arg, "-h") or std.mem.eql(u8, arg, "--help")) {
        std.Io.File.stdout().writeStreamingAll(std.Options.debug_io, Command.help) catch
            std.process.exit(1);
        std.process.exit(0);
    }
}

fn parse_commands(
    arena: Allocator,
    args: *std.process.Args.Iterator,
    comptime Commands: type,
) Commands {
    comptime assert(@typeInfo(Commands) == .@"union");
    comptime assert(@typeInfo(Commands).@"union".field_names.len >= 2);

    const first_arg = args.next() orelse fatal(
        "subcommand required, expected {s}",
        .{comptime fields_to_comma_list(Commands)},
    );

    show_help_if_requested(Commands, first_arg);
    const info = comptime @typeInfo(Commands).@"union";
    inline for (info.field_names, info.field_types) |field_name, field_type| {
        comptime assert(std.mem.indexOfScalar(u8, field_name, '_') == null);
        if (std.mem.eql(u8, first_arg, field_name)) {
            return @unionInit(Commands, field_name, parse_flags(arena, args, field_type));
        }
    }
    fatal("unknown subcommand: '{s}'", .{first_arg});
}

const StructField = struct {
    name: [:0]const u8,
    type: type,
    default_value_ptr: ?*const anyopaque,

    fn default_value(comptime field: StructField) ?field.type {
        const pointer = field.default_value_ptr orelse return null;
        return @as(*const field.type, @ptrCast(@alignCast(pointer))).*;
    }
};

fn struct_fields(comptime T: type) [@typeInfo(T).@"struct".field_names.len]StructField {
    const info = @typeInfo(T).@"struct";
    assert(info.field_names.len == info.field_types.len);
    assert(info.field_names.len == info.field_attrs.len);
    var fields: [info.field_names.len]StructField = undefined;
    for (info.field_names, info.field_types, info.field_attrs, &fields) |name, field_type, attrs, *field| {
        field.* = .{ .name = name, .type = field_type, .default_value_ptr = attrs.default_value_ptr };
    }
    return fields;
}

fn parse_flags(arena: Allocator, args: *std.process.Args.Iterator, comptime CLIArgs: type) CLIArgs {
    @setEvalBranchQuota(5_000);

    if (CLIArgs == void) {
        if (args.next()) |arg| {
            fatal("unexpected argument: '{s}'", .{arg});
        }
        return {};
    }

    if (@typeInfo(CLIArgs) == .@"union") {
        return parse_commands(arena, args, CLIArgs);
    }

    assert(@typeInfo(CLIArgs) == .@"struct");

    const fields = comptime struct_fields(CLIArgs);
    comptime var fields_named, var fields_positional: []const StructField =
        for (fields, 0..) |field, index| {
            if (std.mem.eql(u8, field.name, "--")) {
                assert(field.type == void);
                const positional_count = fields.len - index - 1;
                if (positional_count == 0) @panic("expected positional fields");

                break .{
                    fields[0..index].*,
                    fields[index + 1 ..],
                };
            }
        } else .{
            fields[0..fields.len].*,
            &.{},
        };

    comptime var field_extended: ?StructField = null;
    if (fields_positional.len == 1 and fields_positional[0].type == []const []const u8) {
        field_extended = fields_positional[0];
        fields_positional = fields_positional[1..];
        assert(fields_positional.len == 0);
    }

    var arg_extended: if (field_extended == null) void else std.ArrayList([]const u8) =
        if (field_extended == null) {} else .empty;

    comptime {
        assert(
            fields.len == fields_named.len +
                fields_positional.len +
                @intFromBool(field_extended != null) +
                if (field_extended != null or fields_positional.len > 0) 1 else 0, // The @"--"
        );
        if (field_extended != null) assert(fields_positional.len == 0);

        // When parsing named arguments, we must consider longer arguments first, such that
        // `--foo-bar=92` is not confused for a misspelled `--foo=92`. Using `std.sort` for
        // comptime-only values does not work, so open-code insertion sort, and comptime assert
        // order during the actual parsing.
        for (fields_named[0..], 0..) |*field_right, i| {
            for (fields_named[0..i]) |*field_left| {
                if (field_left.name.len < field_right.name.len) {
                    std.mem.swap(StructField, field_left, field_right);
                }
            }
        }

        for (fields_named) |field| {
            switch (@typeInfo(field.type)) {
                .bool => {
                    // Boolean flags must have a default.
                    assert(field.default_value() != null);
                    assert(field.default_value().? == false);
                },
                .optional => |optional| {
                    // Optional flags must have a default.
                    assert(field.default_value() != null);
                    assert(field.default_value().? == null);

                    assert_valid_value_type(optional.child);
                },
                else => {
                    assert_valid_value_type(field.type);
                },
            }
        }

        var optional_tail: bool = false;
        for (fields_positional) |field| {
            if (field.default_value() == null) {
                if (optional_tail) @panic("optional positional arguments must be trailing");
            } else {
                optional_tail = true;
            }
            switch (@typeInfo(field.type)) {
                .optional => |optional| {
                    // optional flags should have a default
                    assert(field.default_value() != null);
                    assert(field.default_value().? == null);
                    assert_valid_value_type(optional.child);
                },
                else => {
                    assert_valid_value_type(field.type);
                },
            }
        }
    }

    var counts: std.enums.EnumFieldStruct(std.meta.FieldEnum(CLIArgs), u32, 0) = .{};
    var result: CLIArgs = undefined;
    var parsed_positional = false;
    next_arg: while (args.next()) |arg| {
        show_help_if_requested(CLIArgs, arg);
        comptime var field_len_prev = std.math.maxInt(usize);
        inline for (fields_named) |field| {
            const flag = comptime flag_name(field);

            comptime assert(field_len_prev >= field.name.len);
            field_len_prev = field.name.len;
            if (std.mem.startsWith(u8, arg, flag)) {
                if (parsed_positional) {
                    fatal("unexpected trailing option: '{s}'", .{arg});
                }

                @field(counts, field.name) += 1;
                const flag_value = parse_flag(field.type, flag, arg);
                @field(result, field.name) = flag_value;
                continue :next_arg;
            }
        }

        if (fields_positional.len > 0) {
            assert(field_extended == null);
            counts.@"--" += 1;
            switch (counts.@"--" - 1) {
                inline 0...fields_positional.len - 1 => |field_index| {
                    const field = fields_positional[field_index];
                    const flag = comptime flag_name_positional(field);

                    if (arg.len == 0) fatal("{s}: empty argument", .{flag});
                    // Prevent ambiguity between a flag and positional argument value. We could add
                    // support for bare ` -- ` as a disambiguation mechanism once we have a real
                    // use-case.
                    if (arg[0] == '-') fatal("unexpected argument: '{s}'", .{arg});
                    parsed_positional = true;

                    @field(result, field.name) =
                        parse_value(field.type, flag, arg);
                    continue :next_arg;
                },
                else => {}, // Fall-through to the unexpected argument error.
            }
        } else {
            if (field_extended != null) {
                if (std.mem.eql(u8, arg, "--")) {
                    break;
                } else {
                    fatal("unexpected argument: '{s}'; expected '-- ...'", .{arg});
                }
            }
        }

        fatal("unexpected argument: '{s}'", .{arg});
    }
    if (field_extended != null) {
        while (args.next()) |arg| {
            arg_extended.append(arena, arg) catch |err| oom(err);
        }
    }

    assert(args.next() == null);

    inline for (fields_named) |field| {
        const flag = flag_name(field);
        switch (@field(counts, field.name)) {
            0 => if (field.default_value()) |default| {
                @field(result, field.name) = default;
            } else {
                fatal("{s}: argument is required", .{flag});
            },
            1 => {},
            else => fatal("{s}: duplicate argument", .{flag}),
        }
    }

    if (fields_positional.len > 0) {
        assert(field_extended == null);
        assert(counts.@"--" <= fields_positional.len);
        inline for (fields_positional, 0..) |field, field_index| {
            if (field_index >= counts.@"--") {
                const flag = comptime flag_name_positional(field);
                if (field.default_value()) |default| {
                    @field(result, field.name) = default;
                } else {
                    fatal("{s}: argument is required", .{flag});
                }
            }
        }
    }

    if (field_extended) |field| {
        assert(fields_positional.len == 0);
        @field(result, field.name) = arg_extended.items;
    }

    return result;
}

fn assert_valid_value_type(comptime T: type) void {
    comptime {
        if (T == []const u8 or T == [:0]const u8 or @typeInfo(T) == .int) return;
        if (@hasDecl(T, "parse_flag_value")) return;

        if (@typeInfo(T) == .@"enum") {
            const info = @typeInfo(T).@"enum";
            assert(info.mode == .exhaustive);
            assert(info.field_names.len >= 2);
            return;
        }

        @compileError("flags: unsupported type: " ++ @typeName(T));
    }
}

/// Parse, e.g., `--cluster=123` into `123` integer
fn parse_flag(comptime T: type, flag: []const u8, arg: [:0]const u8) T {
    assert(flag[0] == '-' and flag[1] == '-');

    if (T == bool) {
        if (std.mem.eql(u8, arg, flag)) {
            // Bool argument may not have a value.
            return true;
        }
    }

    const value = parse_flag_split_value(flag, arg);
    assert(value.len > 0);
    return parse_value(T, flag, value);
}

/// Splits the value part from a `--arg=value` syntax.
fn parse_flag_split_value(flag: []const u8, arg: [:0]const u8) [:0]const u8 {
    assert(flag[0] == '-' and flag[1] == '-');
    assert(std.mem.startsWith(u8, arg, flag));

    const value = arg[flag.len..];
    if (value.len == 0) {
        fatal("{s}: expected value separator '='", .{flag});
    }
    if (value[0] != '=') {
        fatal(
            "{s}: expected value separator '=', but found '{c}' in '{s}'",
            .{ flag, value[0], arg },
        );
    }
    if (value.len == 1) fatal("{s}: argument requires a value", .{flag});
    return value[1..];
}

fn parse_value(comptime T: type, flag: []const u8, value: [:0]const u8) T {
    assert((flag[0] == '-' and flag[1] == '-') or flag[0] == '<');
    assert(value.len > 0);

    const V = switch (@typeInfo(T)) {
        .optional => |optional| optional.child,
        else => T,
    };

    if (V == []const u8 or V == [:0]const u8) return value;
    if (V == bool) return parse_value_bool(flag, value);
    if (@typeInfo(V) == .int) return parse_value_int(V, flag, value);
    if (@hasDecl(V, "parse_flag_value")) {
        // Contracts:
        // - Input string is guaranteed to be not empty.
        // - Output diagnostic must point to statically-allocated data.
        // - Diagnostic must start with a lower case letter.
        // - Diagnostic must end with a ':' (it will be concatenated with original input).
        // - (static_diagnostic != null) iff error.InvalidFlagValue is returned.
        const parse_flag_value: fn (
            string: []const u8,
            static_diagnostic: *?[]const u8,
        ) error{InvalidFlagValue}!V = V.parse_flag_value;

        var diagnostic: ?[]const u8 = null;
        if (parse_flag_value(value, &diagnostic)) |result| {
            assert(diagnostic == null);
            return result;
        } else |err| switch (err) {
            error.InvalidFlagValue => {
                const message = diagnostic.?;
                assert(std.ascii.isLower(message[0]));
                assert(message[message.len - 1] == ':');
                fatal("{s}: {s} '{s}'", .{ flag, message, value });
            },
        }
    }
    if (@typeInfo(V) == .@"enum") return parse_value_enum(V, flag, value);
    comptime unreachable;
}

/// Parse string value into an integer, providing a nice error message for the user.
fn parse_value_int(comptime T: type, flag: []const u8, value: [:0]const u8) T {
    assert((flag[0] == '-' and flag[1] == '-') or flag[0] == '<');

    // Support only unsigned integers, as a conservative choice.
    comptime assert(@typeInfo(T).int.signedness == .unsigned);
    return parse_unsigned(T, value) catch |err| {
        switch (err) {
            error.Overflow => fatal(
                "{s}: value exceeds {d}-bit {s} integer: '{s}'",
                .{ flag, @typeInfo(T).int.bits, @tagName(@typeInfo(T).int.signedness), value },
            ),
            error.InvalidCharacter => fatal(
                "{s}: expected an integer value, but found '{s}' (invalid digit)",
                .{ flag, value },
            ),
            error.LeadingZero => fatal(
                "{s}: leading zero disallowed: '{s}'",
                .{ flag, value },
            ),
        }
    };
}

fn parse_unsigned(comptime T: type, value: []const u8) error{ InvalidCharacter, LeadingZero, Overflow }!T {
    if (value.len == 0) return error.InvalidCharacter;
    for (value, 0..) |c, index| {
        if (std.ascii.isDigit(c)) continue;
        if (c != '_' or index == 0 or index + 1 == value.len or
            !std.ascii.isDigit(value[index - 1]) or !std.ascii.isDigit(value[index + 1]))
            return error.InvalidCharacter;
    }
    if (value.len > 1 and value[0] == '0') return error.LeadingZero;
    return std.fmt.parseInt(T, value, 10);
}

fn parse_value_bool(flag: []const u8, value: [:0]const u8) bool {
    return switch (parse_value_enum(
        enum {
            true,
            false,
        },
        flag,
        value,
    )) {
        .true => true,
        .false => false,
    };
}

fn parse_value_enum(comptime E: type, flag: []const u8, value: [:0]const u8) E {
    assert((flag[0] == '-' and flag[1] == '-') or flag[0] == '<');
    comptime assert(@typeInfo(E).@"enum".mode == .exhaustive);

    return std.meta.stringToEnum(E, value) orelse fatal(
        "{s}: expected one of {s}, but found '{s}'",
        .{ flag, comptime fields_to_comma_list(E), value },
    );
}

fn fields_to_comma_list(comptime E: type) []const u8 {
    comptime {
        const names = switch (@typeInfo(E)) {
            .@"union" => |info| info.field_names,
            .@"enum" => |info| info.field_names,
            else => unreachable,
        };
        const field_count = names.len;
        assert(field_count >= 2);

        var result: []const u8 = "";

        for (names, 0..) |field_name, field_index| {
            const separator = switch (field_index) {
                0 => "",
                else => ", ",
                field_count - 1 => if (field_count == 2) " or " else ", or ",
            };
            result = result ++ separator ++ "'" ++ field_name ++ "'";
        }
        return result;
    }
}

fn flag_name(comptime field: StructField) []const u8 {
    return comptime blk: {
        assert(!std.mem.eql(u8, field.name, "-"));
        assert(!std.mem.eql(u8, field.name, "--"));

        var result: []const u8 = "--";
        var index = 0;
        while (std.mem.indexOfScalar(u8, field.name[index..], '_')) |i| {
            result = result ++ field.name[index..][0..i] ++ "-";
            index = index + i + 1;
        }
        result = result ++ field.name[index..];
        break :blk result;
    };
}

test flag_name {
    const field = comptime struct_fields(struct { statsd: bool })[0];
    try std.testing.expectEqualStrings(flag_name(field), "--statsd");
}

fn flag_name_positional(comptime field: StructField) []const u8 {
    comptime assert(std.mem.indexOfScalar(u8, field.name, '_') == null);
    return "<" ++ field.name ++ ">";
}

/// Fuzz parse_flag_value function:
///
/// - Check that ok cases return a value.
/// - Check that err cases return an error with a properly formatted diagnostics.
/// - Check that the diagnostic contains specified substring
/// - Random tests with the input alphabet seeded from explicit cases.
/// - Random tests with uniform input.
pub fn parse_flag_value_fuzz(
    comptime T: type,
    parse_flag_value: fn ([]const u8, *?[]const u8) error{InvalidFlagValue}!T,
    cases: struct {
        ok: []const struct { []const u8, T },
        err: []const struct { []const u8, []const u8 },
    },
) !void {
    comptime assert(T.parse_flag_value == parse_flag_value);

    const string_size_max = 32;
    const gpa = std.testing.allocator;
    var prng = std.Random.DefaultPrng.init(0);
    const random = prng.random();

    for (cases.ok) |case| {
        const string, const want = case;
        assert(string.len > 0);

        var diagnostic: ?[]const u8 = null;
        const got = try parse_flag_value(string, &diagnostic);
        assert(diagnostic == null);
        try std.testing.expectEqual(want, got);
    }

    for (cases.err) |case| {
        const string, const want_message = case;
        assert(string.len > 0); // Empty value are rejected early.

        var diagnostic: ?[]const u8 = null;
        if (parse_flag_value(string, &diagnostic)) |value| {
            const value_fmt = if (std.meta.hasMethod(T, "format")) "{f}" else "{}";
            std.debug.print("expected an error, got value: input='{s}', value=" ++ value_fmt, .{
                string,
                value,
            });
            return error.TestUnexpectedResult;
        } else |err| switch (err) {
            error.InvalidFlagValue => {
                try parse_flag_value_check_diagnostic(string, diagnostic);
                if (std.mem.find(u8, diagnostic.?, want_message) == null) {
                    std.debug.print(
                        "expected diagnostic to contain substring='{s}' diagnostic='{s}'",
                        .{ want_message, diagnostic.? },
                    );
                    return error.TestUnexpectedResult;
                }
            },
        }
    }

    var corpus: std.ArrayList(u8) = .empty;
    defer corpus.deinit(gpa);
    for (cases.ok) |case| try corpus.appendSlice(gpa, case[0]);
    for (cases.err) |case| try corpus.appendSlice(gpa, case[0]);
    for (0..5) |_| try corpus.append(gpa, random.int(u8));
    const alphabet = unique_bytes(corpus.items);

    var string_buffer: [string_size_max]u8 = undefined;
    for (0..1000) |_| {
        const string_size = random.intRangeAtMost(usize, 1, string_size_max);
        const string = string_buffer[0..string_size];
        assert(string.len > 0);
        if (random.boolean()) {
            for (string) |*c| c.* = alphabet[random.uintLessThan(usize, alphabet.len)];
        } else {
            random.bytes(string);
        }

        var diagnostic: ?[]const u8 = null;
        if (parse_flag_value(string, &diagnostic)) |_| {
            assert(diagnostic == null);
        } else |err| switch (err) {
            error.InvalidFlagValue => try parse_flag_value_check_diagnostic(string, diagnostic),
        }
    }
}

fn unique_bytes(bytes: []u8) []const u8 {
    var present: [256]bool = @splat(false);
    var count: usize = 0;
    for (bytes) |byte| {
        if (present[byte]) continue;
        present[byte] = true;
        bytes[count] = byte;
        count += 1;
    }
    return bytes[0..count];
}

fn parse_flag_value_check_diagnostic(string: []const u8, diagnostic: ?[]const u8) !void {
    const message = diagnostic orelse {
        std.debug.print("expected a diagnostic: string='{s}'", .{string});
        return error.TestUnexpectedResult;
    };
    if (!(message.len > 0 and
        std.ascii.isLower(message[0]) and
        message[message.len - 1] == ':'))
    {
        std.debug.print("wrong diagnostic format: string='{s}' diagnostic='{s}'", .{
            string,
            message,
        });
        return error.TestUnexpectedResult;
    }
}

// CLI parsing makes a liberal use of `fatal`, so testing it within the process is impossible. We
// test it out of process by:
//   - using Zig compiler to build this very file as an executable in a temporary directory,
//   - running the following main with various args and capturing stdout, stderr, and the exit code.
//   - asserting that the captured values are correct.
// For production builds, don't include the main function.
// This is `if __name__ == "__main__":` at comptime!
pub const main =
    if (@import("root") != @This()) {} else struct {
        // Exercise the custom value parser with a byte-size fixture.
        const ByteSize = struct {
            value: u64,

            pub fn parse_flag_value(input: []const u8, diagnostic: *?[]const u8) error{InvalidFlagValue}!ByteSize {
                const end = for (input, 0..) |c, index| {
                    if (!std.ascii.isDigit(c) and c != '_') break index;
                } else input.len;
                const count = parse_unsigned(u64, input[0..end]) catch |err| {
                    diagnostic.* = switch (err) {
                        error.Overflow => "value exceeds 64-bit unsigned integer:",
                        else => "expected a size, but found:",
                    };
                    return error.InvalidFlagValue;
                };
                const unit = input[end..];
                const factor: u64 = if (unit.len == 0) 1 else if (std.ascii.eqlIgnoreCase(unit, "KiB"))
                    1 << 10
                else if (std.ascii.eqlIgnoreCase(unit, "MiB"))
                    1 << 20
                else if (std.ascii.eqlIgnoreCase(unit, "GiB"))
                    1 << 30
                else if (std.ascii.eqlIgnoreCase(unit, "TiB"))
                    1 << 40
                else {
                    diagnostic.* = "invalid unit in size, needed KiB, MiB, GiB or TiB:";
                    return error.InvalidFlagValue;
                };
                const value = std.math.mul(u64, count, factor) catch {
                    diagnostic.* = "size in bytes exceeds 64-bit unsigned integer:";
                    return error.InvalidFlagValue;
                };
                return .{ .value = value };
            }
        };

        const CLIArgs = union(enum) {
            empty,
            prefix: struct {
                foo: u8 = 0,
                foo_bar: u8 = 0,
                opt: bool = false,
                option: bool = false,
            },
            positional: struct {
                flag: bool = false,

                @"--": void,
                p1: []const u8,
                p2: []const u8,
                p3: ?u32 = null,
                p4: ?u32 = null,
            },
            extended: struct {
                flag: bool = false,
                @"--": void,
                rest: []const []const u8,
            },
            required: struct {
                foo: u8,
                bar: u8,
            },
            values: struct {
                int: u32 = 0,
                size: ByteSize = .{ .value = 0 },
                boolean: bool = false,
                path: []const u8 = "not-set",
                optional: ?[]const u8 = null,
                choice: enum { marlowe, shakespeare } = .marlowe,
            },
            subcommand: union(enum) {
                pub const help =
                    \\subcommand help
                    \\
                ;

                c1: struct {
                    a: bool = false,
                    pub const help = "c1 help\n";
                },
                c2: struct { b: bool = false },
            },

            pub const help =
                \\ flags-test-program [flags]
                \\
            ;
        };

        fn main(process_init: std.process.Init) !void {
            const gpa = process_init.gpa;

            var flags = Flags.init(gpa);
            defer flags.deinit(gpa);

            const cli_args = flags.parse(CLIArgs, process_init.minimal.args);

            var stdout = std.Io.File.stdout().writerStreaming(process_init.io, &.{});
            const out_stream = &stdout.interface;
            switch (cli_args) {
                .empty => try out_stream.print("empty\n", .{}),
                .prefix => |values| {
                    try out_stream.print("foo: {}\n", .{values.foo});
                    try out_stream.print("foo-bar: {}\n", .{values.foo_bar});
                    try out_stream.print("opt: {}\n", .{values.opt});
                    try out_stream.print("option: {}\n", .{values.option});
                },
                .positional => |values| {
                    try out_stream.print("p1: {s}\n", .{values.p1});
                    try out_stream.print("p2: {s}\n", .{values.p2});
                    try out_stream.print("p3: {?}\n", .{values.p3});
                    try out_stream.print("p4: {?}\n", .{values.p4});
                    try out_stream.print("flag: {}\n", .{values.flag});
                },
                .extended => |values| {
                    try out_stream.print("flag: {}\n", .{values.flag});
                    for (values.rest) |arg| try out_stream.print("arg: {s}\n", .{arg});
                },
                .required => |required| {
                    try out_stream.print("foo: {}\n", .{required.foo});
                    try out_stream.print("bar: {}\n", .{required.bar});
                },
                .values => |values| {
                    try out_stream.print("int: {}\n", .{values.int});
                    try out_stream.print("size: {}\n", .{values.size.value});
                    try out_stream.print("boolean: {}\n", .{values.boolean});
                    try out_stream.print("path: {s}\n", .{values.path});
                    try out_stream.print("optional: {?s}\n", .{values.optional});
                    try out_stream.print("choice: {s}\n", .{@tagName(values.choice)});
                },
                .subcommand => |values| {
                    switch (values) {
                        .c1 => |c1| try out_stream.print("c1.a: {}\n", .{c1.a}),
                        .c2 => |c2| try out_stream.print("c2.b: {}\n", .{c2.b}),
                    }
                },
            }
        }
    }.main;

test "flags" {
    const module_path = "src/stdx";

    const T = struct {
        const T = @This();

        gpa: std.mem.Allocator,
        tmp_dir: std.testing.TmpDir,
        output_buf: std.ArrayList(u8),
        flags_exe_buf: *[std.Io.Dir.max_path_bytes]u8,
        flags_exe: []const u8,

        fn init(gpa: std.mem.Allocator) !T {
            // TODO: Avoid std.posix.getenv() as it currently causes a linker error on windows.
            // See: https://github.com/ziglang/zig/issues/8456
            const zig_exe = try std.testing.environ.getAlloc(gpa, "ZIG_EXE"); // Set by build.zig
            defer gpa.free(zig_exe);

            var tmp_dir = std.testing.tmpDir(.{});
            errdefer tmp_dir.cleanup();

            const tmp_dir_path = try std.Io.Dir.path.join(gpa, &.{
                ".zig-cache",
                "tmp",
                &tmp_dir.sub_path,
            });
            defer gpa.free(tmp_dir_path);

            var output_buf: std.ArrayList(u8) = .empty;
            errdefer output_buf.deinit(gpa);

            const flags_exe_buf = try gpa.create([std.Io.Dir.max_path_bytes]u8);
            errdefer gpa.destroy(flags_exe_buf);

            { // Compile this file as an executable!
                const path_relative = try std.Io.Dir.path.join(gpa, &.{
                    module_path,
                    @src().file,
                });
                defer gpa.free(path_relative);

                const this_file = flags_exe_buf[0..try std.Io.Dir.cwd().realPathFile(
                    std.testing.io,
                    path_relative,
                    flags_exe_buf,
                )];
                const argv = [_][]const u8{ zig_exe, "build-exe", this_file };
                const exec_result = try std.process.run(gpa, std.testing.io, .{
                    .argv = &argv,
                    .cwd = .{ .path = tmp_dir_path },
                });
                defer gpa.free(exec_result.stdout);
                defer gpa.free(exec_result.stderr);

                if (exec_result.term.exited != 0) {
                    std.debug.print("{s}{s}", .{ exec_result.stdout, exec_result.stderr });
                    return error.FailedToCompile;
                }
            }

            const flags_exe = flags_exe_buf[0..try tmp_dir.dir.realPathFile(
                std.testing.io,
                "flags" ++ comptime builtin.target.exeFileExt(),
                flags_exe_buf,
            )];

            const sanity_check = try std.Io.Dir.openFileAbsolute(std.testing.io, flags_exe, .{});
            sanity_check.close(std.testing.io);

            return .{
                .gpa = gpa,
                .tmp_dir = tmp_dir,
                .output_buf = output_buf,
                .flags_exe_buf = flags_exe_buf,
                .flags_exe = flags_exe,
            };
        }

        fn deinit(t: *T) void {
            t.gpa.destroy(t.flags_exe_buf);
            t.output_buf.deinit(t.gpa);
            t.tmp_dir.cleanup();
            t.* = undefined;
        }

        fn check(t: *T, cli: []const []const u8, want: []const u8) !void {
            const argv = try t.gpa.alloc([]const u8, cli.len + 1);
            defer t.gpa.free(argv);

            argv[0] = t.flags_exe;
            for (argv[1..], 0..) |*arg, i| {
                arg.* = cli[i];
            }
            if (cli.len > 0) {
                assert(argv[argv.len - 1].ptr == cli[cli.len - 1].ptr);
            }

            const exec_result = try std.process.run(t.gpa, std.testing.io, .{
                .argv = argv,
            });
            defer t.gpa.free(exec_result.stdout);
            defer t.gpa.free(exec_result.stderr);

            t.output_buf.clearRetainingCapacity();

            if (exec_result.term.exited != 0) {
                try t.output_buf.print(t.gpa, "status: {}\n", .{exec_result.term.exited});
            }
            if (exec_result.stdout.len > 0) {
                try t.output_buf.print(t.gpa, "stdout:\n{s}", .{exec_result.stdout});
            }
            if (exec_result.stderr.len > 0) {
                try t.output_buf.print(t.gpa, "stderr:\n{s}", .{exec_result.stderr});
            }

            try std.testing.expectEqualStrings(want, t.output_buf.items);
        }
    };

    var t = try T.init(std.testing.allocator);
    defer t.deinit();

    // Test-cases are roughly in the source order of the corresponding features.

    try t.check(&.{"empty"},
        \\stdout:
        \\empty
        \\
    );

    try t.check(&.{},
        \\status: 1
        \\stderr:
        \\error: subcommand required, expected 'empty', 'prefix', 'positional', 'extended', 'required', 'values', or 'subcommand'
        \\
    );

    try t.check(&.{"-h"},
        \\stdout:
        \\ flags-test-program [flags]
        \\
    );

    try t.check(&.{"--help"},
        \\stdout:
        \\ flags-test-program [flags]
        \\
    );

    try t.check(&.{""},
        \\status: 1
        \\stderr:
        \\error: unknown subcommand: ''
        \\
    );

    try t.check(&.{"bogus"},
        \\status: 1
        \\stderr:
        \\error: unknown subcommand: 'bogus'
        \\
    );

    try t.check(&.{"--int=92"},
        \\status: 1
        \\stderr:
        \\error: unknown subcommand: '--int=92'
        \\
    );

    try t.check(&.{ "empty", "--help" },
        \\status: 1
        \\stderr:
        \\error: unexpected argument: '--help'
        \\
    );

    try t.check(&.{ "prefix", "--foo=92" },
        \\stdout:
        \\foo: 92
        \\foo-bar: 0
        \\opt: false
        \\option: false
        \\
    );

    try t.check(&.{ "prefix", "--foo-bar=92" },
        \\stdout:
        \\foo: 0
        \\foo-bar: 92
        \\opt: false
        \\option: false
        \\
    );

    try t.check(&.{ "prefix", "--foo-baz=92" },
        \\status: 1
        \\stderr:
        \\error: --foo: expected value separator '=', but found '-' in '--foo-baz=92'
        \\
    );

    try t.check(&.{ "prefix", "--opt" },
        \\stdout:
        \\foo: 0
        \\foo-bar: 0
        \\opt: true
        \\option: false
        \\
    );

    try t.check(&.{ "prefix", "--option" },
        \\stdout:
        \\foo: 0
        \\foo-bar: 0
        \\opt: false
        \\option: true
        \\
    );

    try t.check(&.{ "prefix", "--optx" },
        \\status: 1
        \\stderr:
        \\error: --opt: expected value separator '=', but found 'x' in '--optx'
        \\
    );

    try t.check(&.{ "positional", "x", "y" },
        \\stdout:
        \\p1: x
        \\p2: y
        \\p3: null
        \\p4: null
        \\flag: false
        \\
    );

    try t.check(&.{ "positional", "x", "y", "1" },
        \\stdout:
        \\p1: x
        \\p2: y
        \\p3: 1
        \\p4: null
        \\flag: false
        \\
    );

    try t.check(&.{ "positional", "x", "y", "1", "2" },
        \\stdout:
        \\p1: x
        \\p2: y
        \\p3: 1
        \\p4: 2
        \\flag: false
        \\
    );

    try t.check(&.{"positional"},
        \\status: 1
        \\stderr:
        \\error: <p1>: argument is required
        \\
    );

    try t.check(&.{ "positional", "x" },
        \\status: 1
        \\stderr:
        \\error: <p2>: argument is required
        \\
    );

    try t.check(&.{ "positional", "x", "y", "z" },
        \\status: 1
        \\stderr:
        \\error: <p3>: expected an integer value, but found 'z' (invalid digit)
        \\
    );

    try t.check(&.{ "positional", "x", "y", "1", "2", "3" },
        \\status: 1
        \\stderr:
        \\error: unexpected argument: '3'
        \\
    );

    try t.check(&.{ "positional", "" },
        \\status: 1
        \\stderr:
        \\error: <p1>: empty argument
        \\
    );

    try t.check(&.{ "positional", "x", "--flag" },
        \\status: 1
        \\stderr:
        \\error: unexpected trailing option: '--flag'
        \\
    );

    try t.check(&.{ "positional", "x", "--flag", "y" },
        \\status: 1
        \\stderr:
        \\error: unexpected trailing option: '--flag'
        \\
    );

    try t.check(&.{ "positional", "--flag", "x", "y" },
        \\stdout:
        \\p1: x
        \\p2: y
        \\p3: null
        \\p4: null
        \\flag: true
        \\
    );

    try t.check(&.{ "positional", "--", "x", "y" },
        \\status: 1
        \\stderr:
        \\error: unexpected argument: '--'
        \\
    );

    try t.check(&.{ "positional", "--flak", "x", "y" },
        \\status: 1
        \\stderr:
        \\error: unexpected argument: '--flak'
        \\
    );

    try t.check(&.{ "required", "--foo=1", "--bar=2" },
        \\stdout:
        \\foo: 1
        \\bar: 2
        \\
    );

    try t.check(&.{ "required", "--surprise" },
        \\status: 1
        \\stderr:
        \\error: unexpected argument: '--surprise'
        \\
    );

    try t.check(&.{ "required", "--foo=1" },
        \\status: 1
        \\stderr:
        \\error: --bar: argument is required
        \\
    );

    try t.check(&.{ "required", "--foo=1", "--bar=2", "--foo=3" },
        \\status: 1
        \\stderr:
        \\error: --foo: duplicate argument
        \\
    );

    try t.check(&.{
        "values",
        "--int=92",
        "--size=1GiB",
        "--boolean",
        "--path=/home",
        "--optional=some",
        "--choice=shakespeare",
    },
        \\stdout:
        \\int: 92
        \\size: 1073741824
        \\boolean: true
        \\path: /home
        \\optional: some
        \\choice: shakespeare
        \\
    );

    try t.check(&.{"values"},
        \\stdout:
        \\int: 0
        \\size: 0
        \\boolean: false
        \\path: not-set
        \\optional: null
        \\choice: marlowe
        \\
    );

    try t.check(&.{ "values", "--boolean=true" },
        \\stdout:
        \\int: 0
        \\size: 0
        \\boolean: true
        \\path: not-set
        \\optional: null
        \\choice: marlowe
        \\
    );

    try t.check(&.{ "values", "--boolean=false" },
        \\stdout:
        \\int: 0
        \\size: 0
        \\boolean: false
        \\path: not-set
        \\optional: null
        \\choice: marlowe
        \\
    );

    try t.check(&.{ "values", "--boolean=foo" },
        \\status: 1
        \\stderr:
        \\error: --boolean: expected one of 'true' or 'false', but found 'foo'
        \\
    );

    try t.check(&.{ "values", "--int" },
        \\status: 1
        \\stderr:
        \\error: --int: expected value separator '='
        \\
    );

    try t.check(&.{ "values", "--int:" },
        \\status: 1
        \\stderr:
        \\error: --int: expected value separator '=', but found ':' in '--int:'
        \\
    );

    try t.check(&.{ "values", "--int=" },
        \\status: 1
        \\stderr:
        \\error: --int: argument requires a value
        \\
    );

    try t.check(&.{ "values", "--int=-92" },
        \\status: 1
        \\stderr:
        \\error: --int: expected an integer value, but found '-92' (invalid digit)
        \\
    );

    try t.check(&.{ "values", "--int=092" },
        \\status: 1
        \\stderr:
        \\error: --int: leading zero disallowed: '092'
        \\
    );

    try t.check(&.{ "values", "--int=_92" },
        \\status: 1
        \\stderr:
        \\error: --int: expected an integer value, but found '_92' (invalid digit)
        \\
    );

    try t.check(&.{ "values", "--int=92_" },
        \\status: 1
        \\stderr:
        \\error: --int: expected an integer value, but found '92_' (invalid digit)
        \\
    );

    try t.check(&.{ "values", "--int=92" },
        \\stdout:
        \\int: 92
        \\size: 0
        \\boolean: false
        \\path: not-set
        \\optional: null
        \\choice: marlowe
        \\
    );

    try t.check(&.{ "values", "--int=900_200" },
        \\stdout:
        \\int: 900200
        \\size: 0
        \\boolean: false
        \\path: not-set
        \\optional: null
        \\choice: marlowe
        \\
    );

    try t.check(&.{ "values", "--int=XCII" },
        \\status: 1
        \\stderr:
        \\error: --int: expected an integer value, but found 'XCII' (invalid digit)
        \\
    );

    try t.check(&.{ "values", "--int=44444444444444444444" },
        \\status: 1
        \\stderr:
        \\error: --int: value exceeds 32-bit unsigned integer: '44444444444444444444'
        \\
    );

    try t.check(&.{ "values", "--int=-0" },
        \\status: 1
        \\stderr:
        \\error: --int: expected an integer value, but found '-0' (invalid digit)
        \\
    );

    try t.check(&.{ "values", "--int=+0" },
        \\status: 1
        \\stderr:
        \\error: --int: expected an integer value, but found '+0' (invalid digit)
        \\
    );

    try t.check(&.{ "values", "--size=-0" },
        \\status: 1
        \\stderr:
        \\error: --size: expected a size, but found: '-0'
        \\
    );

    try t.check(&.{ "values", "--size=+0" },
        \\status: 1
        \\stderr:
        \\error: --size: expected a size, but found: '+0'
        \\
    );

    try t.check(&.{ "values", "--size=_1000KiB" },
        \\status: 1
        \\stderr:
        \\error: --size: expected a size, but found: '_1000KiB'
        \\
    );

    try t.check(&.{ "values", "--size=1000_KiB" },
        \\status: 1
        \\stderr:
        \\error: --size: expected a size, but found: '1000_KiB'
        \\
    );

    try t.check(&.{ "values", "--size=1_000KiB" },
        \\stdout:
        \\int: 0
        \\size: 1024000
        \\boolean: false
        \\path: not-set
        \\optional: null
        \\choice: marlowe
        \\
    );

    try t.check(&.{ "values", "--size=3MiB" },
        \\stdout:
        \\int: 0
        \\size: 3145728
        \\boolean: false
        \\path: not-set
        \\optional: null
        \\choice: marlowe
        \\
    );

    try t.check(&.{ "values", "--size=44444444444444444444" },
        \\status: 1
        \\stderr:
        \\error: --size: value exceeds 64-bit unsigned integer: '44444444444444444444'
        \\
    );

    try t.check(&.{ "values", "--size=100000000000000000" },
        \\stdout:
        \\int: 0
        \\size: 100000000000000000
        \\boolean: false
        \\path: not-set
        \\optional: null
        \\choice: marlowe
        \\
    );

    try t.check(&.{ "values", "--size=100000000000000000kib" },
        \\status: 1
        \\stderr:
        \\error: --size: size in bytes exceeds 64-bit unsigned integer: '100000000000000000kib'
        \\
    );

    try t.check(&.{ "values", "--size=3bogus" },
        \\status: 1
        \\stderr:
        \\error: --size: invalid unit in size, needed KiB, MiB, GiB or TiB: '3bogus'
        \\
    );

    try t.check(&.{ "values", "--size=MiB" },
        \\status: 1
        \\stderr:
        \\error: --size: expected a size, but found: 'MiB'
        \\
    );

    try t.check(&.{ "values", "--path=" },
        \\status: 1
        \\stderr:
        \\error: --path: argument requires a value
        \\
    );

    try t.check(&.{ "values", "--optional=" },
        \\status: 1
        \\stderr:
        \\error: --optional: argument requires a value
        \\
    );

    try t.check(&.{ "values", "--choice=molière" },
        \\status: 1
        \\stderr:
        \\error: --choice: expected one of 'marlowe' or 'shakespeare', but found 'molière'
        \\
    );

    try t.check(&.{"subcommand"},
        \\status: 1
        \\stderr:
        \\error: subcommand required, expected 'c1' or 'c2'
        \\
    );
    try t.check(&.{ "subcommand", "c1", "--a" },
        \\stdout:
        \\c1.a: true
        \\
    );
    try t.check(&.{ "subcommand", "c2", "--b" },
        \\stdout:
        \\c2.b: true
        \\
    );
    try t.check(&.{ "subcommand", "c1", "--b" },
        \\status: 1
        \\stderr:
        \\error: unexpected argument: '--b'
        \\
    );
    try t.check(&.{ "subcommand", "c2", "--a" },
        \\status: 1
        \\stderr:
        \\error: unexpected argument: '--a'
        \\
    );
    try t.check(&.{ "subcommand", "--help" },
        \\stdout:
        \\subcommand help
        \\
    );
    try t.check(&.{ "subcommand", "-h" },
        \\stdout:
        \\subcommand help
        \\
    );
    try t.check(&.{ "subcommand", "c1", "--help" },
        \\stdout:
        \\c1 help
        \\
    );

    try t.check(&.{"extended"},
        \\stdout:
        \\flag: false
        \\
    );
    try t.check(&.{ "extended", "--" },
        \\stdout:
        \\flag: false
        \\
    );
    try t.check(&.{ "extended", "--flag", "--" },
        \\stdout:
        \\flag: true
        \\
    );
    try t.check(&.{ "extended", "a" },
        \\status: 1
        \\stderr:
        \\error: unexpected argument: 'a'; expected '-- ...'
        \\
    );
    try t.check(&.{ "extended", "--", "a" },
        \\stdout:
        \\flag: false
        \\arg: a
        \\
    );
    try t.check(&.{ "extended", "--flag", "--", "a" },
        \\stdout:
        \\flag: true
        \\arg: a
        \\
    );
    try t.check(&.{ "extended", "--", "a", "b" },
        \\stdout:
        \\flag: false
        \\arg: a
        \\arg: b
        \\
    );
    try t.check(&.{ "extended", "--flag", "--", "a", "b" },
        \\stdout:
        \\flag: true
        \\arg: a
        \\arg: b
        \\
    );
    try t.check(&.{ "extended", "--", "--flag" },
        \\stdout:
        \\flag: false
        \\arg: --flag
        \\
    );
    try t.check(&.{ "extended", "--", "--", "--" },
        \\stdout:
        \\flag: false
        \\arg: --
        \\arg: --
        \\
    );
}
