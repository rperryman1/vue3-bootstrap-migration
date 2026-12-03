#!/usr/bin/env node
/**
 * migrate-sass-colors: replaces Sass's deprecated darken() and lighten() with color.adjust() from the
 * sass:color module, and adds @use "sass:color" to each file or <style> block that needs it.
 * color.adjust($c, $lightness: ...) is what darken() and lighten() always did, so the colors don't change.
 * Node 18+, no dependencies.
 *
 *   node migrate-sass-colors.mjs <file-or-dir>...           dry run: prints what would change
 *   node migrate-sass-colors.mjs --write <file-or-dir>...   applies the "fix" items in place
 *
 *   darken($c, 10%)        →  color.adjust($c, $lightness: -10%)
 *   lighten($c, $amount)   →  color.adjust($c, $lightness: $amount)
 *
 * Reads .scss and .sass files, and <style lang="scss|sass"> blocks in .vue files.
 * "review" items are only reported. Line numbers refer to the file as it was before the run.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'out']);
const EXTENSIONS = new Set(['.scss', '.sass', '.vue']);

// The sign of the lightness change each function makes.
const FUNCTIONS = { darken: -1, lighten: 1 };

// A call, not `$darken`, `color.darken`, `my-darken(` or `-darken(` (a plain CSS function).
const CALL = /(?<![\w$.%@#\\-])(darken|lighten)\(/g;
const DEFINITION = /@function\s+(darken|lighten)(?![\w-])/g;

const short = text => {
  const flat = String(text).replace(/\s+/g, ' ').trim();

  return flat.length > 80 ? `${flat.slice(0, 77)}...` : flat;
};

function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }

  return index => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }

    return lo + 1;
  };
}

// ─── Reading Sass ────────────────────────────────────────────────────────────

/**
 * Returns `text` with comments, string contents and unquoted url() contents replaced by spaces, so
 * positions still line up. Interpolation inside strings (`"#{...}"`) is kept: it is Sass code.
 */
function maskSass(text, indented = false) {
  const out = text.split('');
  const n = text.length;
  const blank = (from, to) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  const lineEnd = i => {
    const nl = text.indexOf('\n', i);

    return nl < 0 ? n : nl;
  };
  const url = /url\(\s*(?=[^'"$\s)])(?:#\{[^}]*\}|[^()'"\s])*\s*\)/iy;

  // In the indented syntax a comment that starts its line also takes the more-indented lines below it.
  const indentedComment = i => {
    const indent = text.slice(text.lastIndexOf('\n', i - 1) + 1, i);
    if (!/^[ \t]*$/.test(indent)) return -1;
    let end = lineEnd(i);
    while (end < n) {
      const next = lineEnd(end + 1);
      const line = text.slice(end + 1, next).replace(/\r$/, '');
      if (line.trim() && /^[ \t]*/.exec(line)[0].length <= indent.length) break;
      end = next;
    }

    return end;
  };

  // Scans code from i. Inside an interpolation it stops at the closing brace.
  const code = (i, interpolation) => {
    let depth = 0;
    while (i < n) {
      const c = text[i];
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '/' && (text[i + 1] === '*' || text[i + 1] === '/')) {
        let end = indented ? indentedComment(i) : -1;
        if (end < 0 && text[i + 1] === '/') end = lineEnd(i);
        if (end < 0) {
          const close = text.indexOf('*/', i + 2);
          end = close >= 0 ? close + 2 : indented ? lineEnd(i) : n;
        }
        blank(i, end);
        i = end;
        continue;
      }
      if (c === '"' || c === "'") {
        i = string(i);
        continue;
      }
      if ((c === 'u' || c === 'U') && !/[\w-]/.test(text[i - 1] ?? '')) {
        url.lastIndex = i;
        if (url.test(text)) {
          blank(i + 4, url.lastIndex - 1);
          i = url.lastIndex;
          continue;
        }
      }
      if (interpolation) {
        if (c === '{') depth++;
        else if (c === '}') {
          if (!depth) return i;
          depth--;
        }
      }
      i++;
    }

    return i;
  };

  const string = i => {
    const quote = text[i];
    let j = i + 1;
    let seg = j;
    while (j < n) {
      const c = text[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === quote || c === '\n') {
        blank(seg, j);
        return c === quote ? j + 1 : j;
      }
      if (c === '#' && text[j + 1] === '{') {
        blank(seg, j);
        j = code(j + 2, true) + 1;
        seg = j;
        continue;
      }
      j++;
    }
    blank(seg, n);

    return n;
  };

  code(0, false);

  return out.join('');
}

function skipString(text, i) {
  const quote = text[i];
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') j++;
    else if (c === quote) return j + 1;
    else if (c === '\n') return j;
    else if (c === '#' && text[j + 1] === '{') j = skipBraces(text, j + 2) - 1;
  }

  return text.length;
}

// `i` is just after an opening brace. Returns the index after its closing brace.
function skipBraces(text, i) {
  let depth = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '"' || c === "'") i = skipString(text, i) - 1;
    else if (c === '{') depth++;
    else if (c === '}') {
      if (!depth) return i + 1;
      depth--;
    }
  }

  return text.length;
}

/**
 * Splits the arguments of the call whose `(` is at `open`. Returns { args, end } with `end` just after
 * the closing paren, or null if the call doesn't close before the statement ends.
 */
function readArgs(text, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') {
      i++;
    } else if (c === '"' || c === "'") {
      i = skipString(text, i) - 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      if (close < 0) return null;
      i = close + 1;
    } else if (c === '(' || c === '[' || c === '{') {
      depth++;
    } else if (c === ')' || c === ']' || c === '}') {
      if (depth) {
        depth--;
      } else {
        if (c !== ')') return null;
        args.push(text.slice(start, i));
        return { args, end: i + 1 };
      }
    } else if (!depth && c === ',') {
      args.push(text.slice(start, i));
      start = i + 1;
    } else if (!depth && c === ';') {
      return null;
    }
  }

  return null;
}

// True when `expr` is one parenthesized group, like `($a + $b)`.
function isWrapped(expr) {
  if (!expr.startsWith('(') || !expr.endsWith(')')) return false;
  const call = readArgs(expr, 0);

  return call !== null && call.end === expr.length;
}

const NUMBER = /^([+-]?)(\d*\.?\d+(?:e[+-]?\d+)?)(%?)$/i;

/**
 * The $lightness value for an amount. A plain number gets its sign flipped and a % unit (darken()
 * read unitless amounts as percentages); anything else is negated with a unary minus.
 */
function lightness(amount, sign) {
  const num = NUMBER.exec(amount);
  if (num) {
    const [, s, digits] = num;
    if (Number(digits) === 0) return '0%';
    const negative = (s === '-') !== (sign < 0);

    return `${negative ? '-' : ''}${digits}%`;
  }
  if (sign > 0) return amount;
  if (/^\$[\w-]+$/.test(amount)) return `-${amount}`;
  if (/^-\$[\w-]+$/.test(amount)) return amount.slice(1);

  // `-fn(...)` would call a CSS function named "-fn", and `-ns.$x` doesn't parse: wrap them.
  return isWrapped(amount) ? `-${amount}` : `-(${amount})`;
}

/**
 * Converts the arguments of one darken()/lighten() call.
 * Returns { text } with the new call, or { problem } when it has to be done by hand.
 */
function convertCall(name, rawArgs, prefix) {
  const args = rawArgs.map(arg => arg.trim());
  if (args.length > 1 && args[args.length - 1] === '') args.pop();
  if (args.some(arg => arg.endsWith('...'))) return { problem: 'passes an argument list (...): rewrite it as color.adjust() by hand' };

  let color;
  let amount;
  const positional = [];
  for (const arg of args) {
    const keyword = /^\$([\w-]+)\s*:\s*([\s\S]*)$/.exec(arg);
    if (!keyword) positional.push(arg);
    else if (keyword[1] === 'color') color = keyword[2].trim();
    else if (keyword[1] === 'amount') amount = keyword[2].trim();
    else return { problem: `unknown argument $${keyword[1]}` };
  }
  if (positional.length > 2) return { problem: `${positional.length} arguments: it takes a color and an amount` };
  if (positional[0] !== undefined) {
    if (color !== undefined) return { problem: 'the color is passed twice' };
    color = positional[0];
  }
  if (positional[1] !== undefined) {
    if (amount !== undefined) return { problem: 'the amount is passed twice' };
    amount = positional[1];
  }
  if (!color || !amount) return { problem: 'needs both a color and an amount' };

  return { text: `${prefix}adjust(${color}, $lightness: ${lightness(amount, FUNCTIONS[name])})` };
}

// ─── @use "sass:color" ───────────────────────────────────────────────────────

const defaultNamespace = url => url.replace(/^sass:/, '').split('/').pop().replace(/\.(?:scss|sass|css)$/, '');

// The @use rules in `text`, with the namespace each one takes.
function usedModules(text, mask) {
  const uses = [];
  for (const m of mask.matchAll(/@use(?![\w-])/g)) {
    const rule = /^\s*(["'])([^"']*)\1(?:\s+as\s+([\w-]+|\*))?/.exec(text.slice(m.index + 4));
    if (rule) uses.push({ url: rule[2], ns: rule[3] ?? defaultNamespace(rule[2]) });
  }

  return uses;
}

/**
 * Where to add a @use rule: after the @charset / @use / @forward rules at the top, or else just before
 * the first other statement. Sass requires @use to come before everything except those and comments.
 */
function useInsertion(text, indented, rule, prefix) {
  const mask = maskSass(text, indented);
  const n = mask.length;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lineStart = pos => mask.lastIndexOf('\n', pos - 1) + 1;
  const indentAt = pos => /^[ \t]*/.exec(text.slice(lineStart(pos)))[0];
  const space = /\s*/y;
  const atRule = /@(?:charset|use|forward)(?![\w-])/y;
  let i = 0;
  let first = -1;
  let lastEnd = -1;
  for (;;) {
    space.lastIndex = i;
    space.test(mask);
    i = space.lastIndex;
    atRule.lastIndex = i;
    if (!atRule.test(mask)) break;
    if (first < 0) first = i;
    let depth = 0;
    let j = atRule.lastIndex;
    for (; j < n; j++) {
      const c = mask[j];
      if (c === '(') depth++;
      else if (c === ')') depth--;
      else if (depth <= 0 && (indented ? c === '\n' : c === ';')) break;
    }
    i = indented ? j : Math.min(j + 1, n);
    lastEnd = i;
  }

  if (lastEnd >= 0) {
    const indent = indentAt(first);
    // A converted call in a `@use ... with (...)` needs sass:color loaded above it.
    if (mask.slice(0, lastEnd).includes(`${prefix}adjust(`)) return { at: lineStart(first), text: indent + rule + eol };
    const nl = mask.indexOf('\n', lastEnd);
    if (nl < 0) return { at: n, text: eol + indent + rule };
    if (mask.slice(lastEnd, nl).trim()) return { at: lastEnd, text: ` ${rule}` };

    return { at: nl + 1, text: indent + rule + eol };
  }

  return { at: lineStart(i), text: indentAt(i) + rule + eol + eol };
}

// ─── Migration ───────────────────────────────────────────────────────────────

/**
 * Migrates one stylesheet (a whole file or the body of one <style> block).
 *   indented: the .sass indented syntax
 *   line:     the line number of the first character, for reporting
 *   skip:     function names the project defines itself, which are left alone
 */
function migrateSass(source, { indented = false, line = 1, skip = new Set() } = {}) {
  const mask = maskSass(source, indented);
  const lineOf = lineIndex(source);
  const at = index => line + lineOf(index) - 1;
  const fixes = [];
  const reviews = [];
  const definitions = [];

  for (const m of mask.matchAll(DEFINITION)) definitions.push({ name: m[1], line: at(m.index) });
  const ownNames = new Set([...skip, ...definitions.map(d => d.name)]);

  const uses = usedModules(source, mask);
  const existing = uses.find(use => use.url === 'sass:color');
  let namespace = 'color';
  if (existing) namespace = existing.ns === '*' ? '' : existing.ns;
  else if (uses.some(use => use.ns === 'color')) namespace = 'sass-color';
  const prefix = namespace ? `${namespace}.` : '';

  const calls = [];
  for (const m of mask.matchAll(CALL)) {
    const before = mask.slice(Math.max(0, m.index - 40), m.index);
    if (/@(?:include|mixin|function)\s+$/.test(before)) continue;
    if (indented && /(?:^|\n)[ \t]*[+=][ \t]*$/.test(before)) continue;
    if (ownNames.has(m[1])) continue;
    calls.push({ name: m[1], start: m.index, open: m.index + m[0].length - 1 });
  }

  // Right to left, so a call nested in another one's arguments is converted first and the
  // positions of earlier calls stay valid.
  let output = source;
  let converted = 0;
  for (const call of calls.reverse()) {
    const original = readArgs(source, call.open);
    const current = readArgs(output, call.open);
    const from = original ? source.slice(call.start, original.end) : `${call.name}(`;
    if (!original || !current) {
      reviews.push({ line: at(call.start), pos: call.start, rule: call.name, message: `${short(source.slice(call.start, call.start + 60))}: couldn't find the end of the call` });
      continue;
    }
    const result = convertCall(call.name, current.args, prefix);
    if (result.problem) {
      reviews.push({ line: at(call.start), pos: call.start, rule: call.name, message: `${short(from)}: ${result.problem}` });
      continue;
    }
    output = output.slice(0, call.start) + result.text + output.slice(current.end);
    fixes.push({ line: at(call.start), pos: call.start, rule: call.name, from, to: result.text });
    converted++;
  }

  if (converted && !existing) {
    const quote = /@(?:use|import)\s+'/.test(source) && !/@(?:use|import)\s+"/.test(source) ? "'" : '"';
    const rule = `@use ${quote}sass:color${quote}${namespace === 'color' ? '' : ` as ${namespace}`}${indented ? '' : ';'}`;
    const insert = useInsertion(output, indented, rule, prefix);
    const insertLine = line + lineIndex(output)(insert.at) - 1;
    output = output.slice(0, insert.at) + insert.text + output.slice(insert.at);
    fixes.push({ line: insertLine, pos: -1, rule: '@use', from: '', to: rule, addsUse: true });
  }

  for (const d of definitions) {
    reviews.push({ line: d.line, rule: d.name, message: `defines its own ${d.name}(): calls to ${d.name}() were left alone. Rename it, or replace it with color.adjust()` });
  }

  const byLine = (a, b) => (a.line - b.line) || ((a.pos ?? 0) - (b.pos ?? 0));

  return { output, fixes: fixes.sort(byLine), reviews: reviews.sort(byLine), definitions };
}

const STYLE_BLOCK = /(<style\b([^>]*)>)([\s\S]*?)<\/style\s*>/gi;

function migrateVue(source, options) {
  const lineOf = lineIndex(source);
  const fixes = [];
  const reviews = [];
  const definitions = [];
  let output = '';
  let last = 0;
  for (const m of source.matchAll(STYLE_BLOCK)) {
    const [, open, attrs, body] = m;
    const lang = /\blang\s*=\s*["']?(\w+)/i.exec(attrs)?.[1]?.toLowerCase();
    if ((lang !== 'scss' && lang !== 'sass') || /\bsrc\s*=/i.test(attrs)) continue;
    const bodyStart = m.index + open.length;
    const result = migrateSass(body, { ...options, indented: lang === 'sass', line: lineOf(bodyStart) });
    output += source.slice(last, bodyStart) + result.output;
    last = bodyStart + body.length;
    fixes.push(...result.fixes);
    reviews.push(...result.reviews);
    definitions.push(...result.definitions);
  }

  return { output: output + source.slice(last), fixes, reviews, definitions };
}

/**
 * Migrates a .scss, .sass or .vue file. `skip` lists darken/lighten functions the project defines itself.
 */
function migrateSource(source, { filename = 'x.scss', skip } = {}) {
  const ext = path.extname(filename).toLowerCase();
  if (ext === '.vue') return migrateVue(source, { skip });

  return migrateSass(source, { indented: ext === '.sass', skip });
}

// ─── Build config ────────────────────────────────────────────────────────────

const CONFIG_FILE = /^(?:vite|vue|nuxt|webpack|quasar)\.config\.[cm]?[jt]s$/;

function projectRoot(input) {
  let dir = fs.statSync(input).isDirectory() ? input : path.dirname(input);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/**
 * Sass code that the build prepends to every <style> block and every .scss file imported from
 * JavaScript (Vite's css.preprocessorOptions.scss.additionalData, sass-loader's additionalData).
 * It can break the @use rules added here, so it is reported.
 */
function checkBuildConfig(inputs) {
  const roots = new Set(inputs.map(input => projectRoot(path.resolve(input))).filter(Boolean));
  const notes = [];
  for (const root of roots) {
    for (const name of fs.readdirSync(root).filter(f => CONFIG_FILE.test(f))) {
      const file = path.join(root, name);
      const text = fs.readFileSync(file, 'utf8');
      const lineOf = lineIndex(text);
      const value = /\b(?:additionalData|prependData|data)\s*:\s*(`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g;
      for (const m of text.matchAll(value)) {
        const where = `${path.relative(process.cwd(), file) || file}:${lineOf(m.index)}`;
        if (/@import\b/.test(m[1])) {
          notes.push(`${where}  ${short(m[0])}\n    Sass puts this before each <style> block and each .scss file imported from JavaScript, and @use must come before @import.\n    Change the @import to @use "<same path>" as *; or the @use "sass:color" added there fails with "@use rules must be written before any other rules".`);
        } else if (/sass:color/.test(m[1])) {
          notes.push(`${where}  ${short(m[0])}\n    This already loads sass:color into each <style> block, so the @use "sass:color" added to those blocks loads it twice, which Sass rejects.\n    Remove it from here, or remove the added lines from the .vue files.`);
        }
      }
    }
  }

  return notes;
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

function collectFiles(inputs) {
  const files = [];
  const walk = target => {
    if (fs.statSync(target).isDirectory()) {
      fs.readdirSync(target).forEach(entry => {
        if (!entry.startsWith('.') && !SKIP_DIRS.has(entry)) walk(path.join(target, entry));
      });
    } else if (EXTENSIONS.has(path.extname(target).toLowerCase())) {
      files.push(target);
    }
  };
  inputs.forEach(input => walk(path.resolve(input)));

  return files;
}

function pathReporter(inputs) {
  const roots = inputs.map(input => path.resolve(input)).filter(input => fs.statSync(input).isDirectory());

  return file => {
    const fromCwd = path.relative(process.cwd(), file);
    if (fromCwd && !fromCwd.startsWith('..') && !path.isAbsolute(fromCwd)) return fromCwd;
    const root = roots.find(r => !path.relative(r, file).startsWith('..'));

    return root ? path.relative(root, file) : file;
  };
}

function run(argv, log = console.log) {
  const write = argv.includes('--write');
  const inputs = argv.filter(arg => !arg.startsWith('--'));
  if (!inputs.length || argv.includes('--help')) {
    log('Usage: node migrate-sass-colors.mjs [--write] <file-or-dir>...');
    log('  Replaces darken() / lighten() with color.adjust() in .scss, .sass and .vue <style> blocks.');
    log('  Without --write nothing is changed: the planned fixes and the review items are printed.');
    return inputs.length ? 0 : 1;
  }

  const missing = inputs.filter(input => !fs.existsSync(input));
  if (missing.length) {
    log(`Path not found: ${missing.join(', ')}`);
    return 1;
  }

  const files = collectFiles(inputs);
  const sources = new Map(files.map(file => [file, fs.readFileSync(file, 'utf8')]));
  const rel = pathReporter(inputs);

  // A darken() or lighten() the project defines itself replaces Sass's, so its calls stay.
  const skip = new Set();
  files.forEach(file => migrateSource(sources.get(file), { filename: file }).definitions.forEach(d => skip.add(d.name)));

  let fixCount = 0;
  let reviewCount = 0;
  let changedFiles = 0;
  let addedUse = false;
  files.forEach(file => {
    const source = sources.get(file);
    const { output, fixes, reviews } = migrateSource(source, { filename: file, skip });
    if (!fixes.length && !reviews.length) return;

    log(`\n${rel(file)}`);
    const items = fixes.map(f => ({ kind: 'fix', ...f })).concat(reviews.map(r => ({ kind: 'review', ...r })));
    items.sort((a, b) => (a.line - b.line) || ((a.pos ?? 0) - (b.pos ?? 0))).forEach(item => {
      let detail = item.message;
      if (item.kind === 'fix') detail = item.addsUse ? `adds ${item.to}` : `${short(item.from)}  →  ${short(item.to)}`;
      log(`  ${item.kind.padEnd(7)}${String(item.line).padStart(5)}  ${item.rule.padEnd(8)} ${detail}`);
    });

    if (fixes.some(f => f.addsUse)) addedUse = true;
    fixCount += fixes.filter(f => !f.addsUse).length;
    reviewCount += reviews.length;
    if (output !== source) {
      changedFiles++;
      if (write) fs.writeFileSync(file, output);
    }
  });

  const notes = addedUse ? checkBuildConfig(inputs) : [];
  if (notes.length) {
    log('\nBuild config: check before building');
    notes.forEach(note => log(`  ${note}`));
  }

  log('');
  log(write
    ? `Replaced ${fixCount} call(s) in ${changedFiles} file(s). ${reviewCount} item(s) need a manual review.`
    : `Dry run: ${fixCount} call(s) in ${changedFiles} file(s) would be replaced (rerun with --write). ${reviewCount} item(s) need a manual review.`);

  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}

export { migrateSass, migrateSource, maskSass, lightness, checkBuildConfig, run };
