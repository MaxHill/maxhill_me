import assert from "node:assert/strict";
import { type Repo, type Violation, violation } from "./repo.ts";

const SOURCE = /\.(css|astro|ts|html)$/u;
// Demo pages and the token documentation show raw values on purpose.
const EXEMPT = ["/examples/", "packages/css/fonts-src/", "apps/site/src/content/documentation/"];
const SCALE_TOKEN = /--color-(?:primary|neutral|constructive|destructive)-\d+\b/u;
const RAW_COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/iu;
// `--x:` in CSS or inline styles, `@property --x`, or `style.setProperty("--x", …)`.
const DEFINITION = new RegExp("(?:^|[\\s{;\"'`(])(--[\\w-]+)\\s*:|@property\\s+(--[\\w-]+)"
	+ "|setProperty\\(\\s*[\"'`](--[\\w-]+)", "gmu");
const MOTION_PROPERTIES = new Set(["transform", "opacity", "none"]);

type Declaration = { file: string; property: string; value: string };

function styleSources(repo: Repo): Map<string, string> {
	const sources = new Map<string, string>();
	for (const file of repo.files.filter((name) => SOURCE.test(name)
		&& /^(apps|packages)\//u.test(name) && !EXEMPT.some((part) => name.includes(part)))) {
		sources.set(file, repo.read(file).replace(/\/\*[\s\S]*?\*\//gu, ""));
	}
	assert(sources.size > 0, "No style sources found");
	assert([...sources.keys()].every((file) => !file.includes("node_modules")));
	return sources;
}

/** CSS declarations from .css files and Astro <style> blocks. */
function declarations(sources: Map<string, string>): Declaration[] {
	const found: Declaration[] = [];
	for (const [file, source] of sources) {
		const css = file.endsWith(".css") ? source : file.endsWith(".astro")
			? [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gu)].map((match) => match[1]).join()
			: "";
		for (const match of css.matchAll(/([\w-]+)\s*:\s*([^;{}]+)(?=[;}])/gu)) {
			found.push({ file, property: match[1].toLowerCase(), value: match[2].trim() });
		}
	}
	assert(found.length > 0, "No CSS declarations found");
	assert(found.every((item) => item.property.length > 0));
	return found;
}

/** DESIGN.md "Tokens, not one-off values": var(--x) without a fallback needs a --x somewhere. */
function checkUndefinedProperties(sources: Map<string, string>): Violation[] {
	const defined = new Set<string>();
	const used = new Map<string, Set<string>>();
	for (const [file, source] of sources) {
		for (const match of source.matchAll(DEFINITION)) {
			defined.add(match[1] ?? match[2] ?? match[3]);
		}
		// A name followed by `$` or `{` is built at runtime, such as `--color-${role}`.
		for (const match of source.matchAll(/var\(\s*(--[\w-]+)(?![\w$-]|\s*,|\{)/gu)) {
			used.set(match[1], (used.get(match[1]) ?? new Set()).add(file));
		}
	}
	const found = [...used].filter(([name]) => !defined.has(name)).map(([name, files]) =>
		violation("css-undefined-property", name, `var(${name}) has no fallback and ${name} is `
			+ `never defined, so the declaration is dropped. Use a token from @maxhill/css `
			+ `(packages/css/src) or add one there. Used in: ${[...files].join(", ")}`));
	assert(defined.size > 0);
	assert(found.length <= used.size);
	return found;
}

function checkDeclaration({ file, property, value }: Declaration): Violation | null {
	const key = `${file}:${property}:${value}`;
	const inTokenPackage = file.startsWith("packages/css/");
	if (!inTokenPackage && SCALE_TOKEN.test(value)) {
		return violation("css-scale-token", key, `${file}: \`${property}: ${value}\` uses a color `
			+ "scale step. Components use semantic tokens such as --color-primary-fill-loud.");
	}
	if (/radius$/u.test(property) && !/^(0|0px|var\(--radius-[\w-]+\))$/u.test(value)) {
		return violation("css-radius", key, `${file}: \`${property}: ${value}\`. Corners are `
			+ "square: use 0, var(--radius-box), or var(--radius-input).");
	}
	if (/^transition(-property)?$/u.test(property)) {
		const animated = value.split(",").map((part) => part.trim().split(/\s+/u)[0]);
		if (animated.some((name) => !MOTION_PROPERTIES.has(name) && !/^\d|^var\(/u.test(name))) {
			return violation("css-motion", key, `${file}: \`${property}: ${value}\`. Animate `
				+ "transform and opacity only; never `all`.");
		}
	}
	if (!inTokenPackage && !property.startsWith("mask") && !property.startsWith("--")
		&& RAW_COLOR.test(value.replace(/var\([^)]*\)/gu, ""))) {
		return violation("css-raw-color", key, `${file}: \`${property}: ${value}\` hard-codes a `
			+ "color or wraps a token in a color function (tokens are complete colors). Use a "
			+ "semantic --color-* token from @maxhill/css as is, or add one there.");
	}
	assert(key.length > 0);
	assert(property.length > 0);
	return null;
}

export function checkDesign(repo: Repo): Violation[] {
	const sources = styleSources(repo);
	const unique = new Map<string, Violation>();
	for (const found of declarations(sources).map(checkDeclaration)) {
		if (found) {
			unique.set(found.key, found);
		}
	}
	const found = [...checkUndefinedProperties(sources), ...unique.values()];
	assert(sources.size > 0);
	assert(found.every((item) => item.rule.startsWith("css-")));
	return found;
}
