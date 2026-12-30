import { parseFragment } from 'parse5';

const TEXT_TYPES = new Set(['text', 'search', 'tel', 'url', 'email', 'password']);
const NATIVE_TYPES = new Set([
  'button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden', 'image',
  'month', 'number', 'range', 'reset', 'submit', 'time', 'week',
]);
const REPLACEMENTS = {
  textarea: 'm-textarea',
  select: 'm-listbox or m-combobox with m-option',
};
const HOLE = 'maxhill-interpolation';

function propertyName(node) {
  if (node?.type !== 'MemberExpression') return undefined;
  return node.computed ? node.property.value : node.property.name;
}

function isHtmlSink(node) {
  const parent = node.parent;
  return (parent?.type === 'AssignmentExpression' && parent.right === node &&
    ['innerHTML', 'outerHTML'].includes(propertyName(parent.left))) ||
    (parent?.type === 'CallExpression' &&
      propertyName(parent.callee) === 'insertAdjacentHTML' && parent.arguments[1] === node);
}

// Decode JS escapes while retaining a cooked-character -> source-offset map.
// HTML parsing must see escaped quotes/newlines as the browser would, not JS source text.
function appendSource(result, raw, start) {
  const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };
  for (let index = 0; index < raw.length; index += 1) {
    const offset = index;
    let value = raw[index];
    if (value === '\\') {
      index += 1;
      const rest = raw.slice(index);
      const unicode = /^(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2}))/iu.exec(rest);
      if (unicode) {
        value = String.fromCodePoint(parseInt(unicode[1] ?? unicode[2] ?? unicode[3], 16));
        index += unicode[0].length - 1;
      } else if (raw[index] === '\n' || raw[index] === '\r') {
        if (raw[index] === '\r' && raw[index + 1] === '\n') index += 1;
        value = '';
      } else {
        value = escapes[raw[index]] ?? raw[index];
      }
    }
    result.text += value;
    for (let character = 0; character < value.length; character += 1) {
      result.offsets.push(start + offset);
    }
  }
}

function templateSource(node, source) {
  const result = { text: '', offsets: [] };
  // TemplateElement ranges include the opening ` / } and closing ${ / ` delimiters.
  for (const quasi of node.quasis) {
    const start = quasi.range[0] + 1;
    const end = quasi.range[1] - (quasi.tail ? 1 : 2);
    appendSource(result, source.slice(start, end), start);
    if (!quasi.tail) {
      result.text += HOLE;
      result.offsets.push(...Array(HOLE.length).fill(end));
    }
  }
  return result;
}

function replacementFor(tag, type) {
  if (tag !== 'input') return Object.hasOwn(REPLACEMENTS, tag) ? REPLACEMENTS[tag] : undefined;
  if (type === undefined || TEXT_TYPES.has(type)) return 'm-input';
  if (type === 'radio') return 'a labeled m-listbox variant="simple" mode="single-select" ' +
    'with m-option for the whole radio group';
  return NATIVE_TYPES.has(type) ? undefined : null;
}

const rule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'prefer shared web controls in component-backed clients' },
    schema: [],
    messages: {
      prefer: 'Use {{replacement}} instead of native {{tag}}; migrate bindings and events explicitly.',
      review: 'Review native input type: use m-input for text/search/tel/url/email/password; ' +
        'replace radio groups with a labeled m-listbox variant="simple" mode="single-select" ' +
        'and m-option children; ' +
        'keep unsupported native types. Dynamic types require manual review.',
    },
  },
  create(context) {
    const source = context.sourceCode;
    function report(tag, type, start, end) {
      const replacement = replacementFor(tag, type);
      if (replacement === undefined) return;
      context.report({
        loc: { start: source.getLocFromIndex(start), end: source.getLocFromIndex(end) },
        messageId: replacement === null ? 'review' : 'prefer',
        data: { tag, replacement },
      });
    }
    function markup(mapped) {
      const fragment = parseFragment(mapped.text, { sourceCodeLocationInfo: true });
      function walk(element) {
        // Script/style contents are raw text, not rendered controls.
        if (['script', 'style'].includes(element.tagName)) return;
        const location = element.sourceCodeLocation?.startTag;
        if (location) {
          const type = element.attrs.find((attribute) =>
            ['type', '.type', '?type'].includes(attribute.name));
          const dynamicAttributes = element.attrs.some((attribute) => attribute.name.includes(HOLE));
          report(element.tagName, dynamicAttributes ? HOLE : type?.value.toLowerCase(),
            mapped.offsets[location.startOffset],
            mapped.offsets[location.startOffset + element.tagName.length + 1]);
        }
        for (const child of element.childNodes ?? []) walk(child);
        if (element.content) walk(element.content);
      }
      walk(fragment);
    }
    return {
      TemplateLiteral(node) {
        const parent = node.parent;
        if (parent?.type === 'TaggedTemplateExpression' &&
          parent.tag.name !== 'html' && propertyName(parent.tag) !== 'html') return;
        const mapped = templateSource(node, source.text);
        if (parent?.type === 'TaggedTemplateExpression' || isHtmlSink(node) ||
          /^\s*</u.test(mapped.text) && />\s*$/u.test(mapped.text)) markup(mapped);
      },
      Literal(node) {
        if (typeof node.value !== 'string' || !isHtmlSink(node)) return;
        const mapped = { text: '', offsets: [] };
        appendSource(mapped, source.text.slice(node.range[0] + 1, node.range[1] - 1),
          node.range[0] + 1);
        markup(mapped);
      },
      CallExpression(node) {
        if (propertyName(node.callee) !== 'createElement' ||
          node.callee.object?.name !== 'document') return;
        const argument = node.arguments[0];
        if (typeof argument?.value !== 'string') return;
        const tag = argument.value.toLowerCase();
        report(tag, tag === 'input' ? HOLE : undefined, argument.range[0], argument.range[1]);
      },
      JSXOpeningElement(node) {
        const tag = node.name.name;
        const type = node.attributes.find((attribute) => attribute.name?.name === 'type');
        const dynamic = node.attributes.some((attribute) => attribute.type === 'JSXSpreadAttribute');
        const value = dynamic ? HOLE : type ? (typeof type.value?.value === 'string' ?
          type.value.value.toLowerCase() : HOLE) : undefined;
        report(tag, value, node.range[0], node.name.range[1]);
      },
    };
  },
};

export default { rules: { 'prefer-web-controls': rule } };
