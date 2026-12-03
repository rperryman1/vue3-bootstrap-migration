#!/usr/bin/env node
/**
 * migrate-sass: fixes two Dart Sass deprecations. Node 18+, no dependencies of its own.
 *
 *   node migrate-sass.mjs <file-or-dir>...                     color functions, dry run
 *   node migrate-sass.mjs --write <file-or-dir>...             color functions, applied in place
 *   node migrate-sass.mjs --imports <dir> [-- <args>]          @import → @use, dry run
 *   node migrate-sass.mjs --imports --write <dir> [-- <args>]  @import → @use, applied in place
 *
 * Color functions (color-functions deprecation): the global color functions Dart Sass deprecated
 * become sass:color calls that give the same CSS, and @use "sass:color" (and "sass:math" when needed)
 * is added to each file or <style> block that needs it.
 *
 *   darken($c, 10%)           →  color.to-gamut(color.adjust($c, $lightness: -10%), $method: clip)
 *                                also lighten(). darken() stopped at black and lighten() at white;
 *                                color.adjust() doesn't, and to-gamut() brings the color back.
 *   desaturate($c, 10%)       →  color.change($c, $saturation: math.clamp(0%,
 *                                  color.channel($c, "saturation", $space: hsl) - 10%, 100%))
 *                                also saturate($c, …), which stopped at 0% and 100% too
 *   adjust-hue($c, 30deg)     →  color.adjust($c, $hue: 30deg)
 *   transparentize($c, .2)    →  color.adjust($c, $alpha: -.2)           also fade-out(), opacify(), fade-in()
 *   red($c)                   →  color.channel($c, "red", $space: rgb)   also green(), blue(), hue(),
 *                                                                        saturation(), lightness()
 *   color.red($c)             →  color.channel($c, "red", $space: rgb)   also whiteness(), blackness()
 *
 * Reads .scss and .sass files, and <style lang="scss|sass"> blocks in .vue files.
 *
 * @import (import deprecation), with --imports: runs Sass's official sass-migrator ("module"
 * migrator, which your app must have installed) on a temporary copy of the project's stylesheets, then
 * converts @import in .vue <style> blocks and in the build config's additionalData, which the
 * migrator doesn't read. With your app's Dart Sass it compiles every entry stylesheet and <style> block
 * before and after, and --write refuses to write if anything that compiled before no longer does.
 * Arguments after -- go to sass-migrator.
 *
 * "review" items are only reported. Line numbers refer to the file as it was before the run.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'out']);
const EXTENSIONS = new Set(['.scss', '.sass', '.vue']);

// The adjusting functions: the channel each one changes, which way, and the unit a plain number gets
// ('%': unitless amounts were percentages; '': a number from 0 to 1; null: kept as written).
const ADJUSTERS = {
  darken: { channel: 'lightness', sign: -1, unit: '%' },
  lighten: { channel: 'lightness', sign: 1, unit: '%' },
  saturate: { channel: 'saturation', sign: 1, unit: '%' },
  desaturate: { channel: 'saturation', sign: -1, unit: '%' },
  'adjust-hue': { channel: 'hue', sign: 1, unit: null },
  opacify: { channel: 'alpha', sign: 1, unit: '' },
  'fade-in': { channel: 'alpha', sign: 1, unit: '' },
  transparentize: { channel: 'alpha', sign: -1, unit: '' },
  'fade-out': { channel: 'alpha', sign: -1, unit: '' }
};

// Functions that become color.channel(), with the space each channel is read in. The global ones
// are the color-functions deprecation; color.red() and the rest are the color-4-api one.
const GETTERS = { red: 'rgb', green: 'rgb', blue: 'rgb', hue: 'hsl', saturation: 'hsl', lightness: 'hsl', whiteness: 'hwb', blackness: 'hwb' };
const GLOBAL_GETTERS = ['red', 'green', 'blue', 'hue', 'saturation', 'lightness'];

// Sass treats - and _ in names as the same character: fade_out() is fade-out().
const canonical = name => name.replace(/_/g, '-');
const namePattern = name => name.replace(/-/g, '[-_]');
const GLOBAL_NAMES = [...Object.keys(ADJUSTERS), ...GLOBAL_GETTERS].map(namePattern).join('|');

// A global call or a namespaced getter (`color.red(`), not `$darken`, `my-darken(` or `-darken(`
// (a plain CSS function).
const CALL = new RegExp(`(?<![\\w$.%@#\\\\-])(?:([\\w-]+)\\.(${Object.keys(GETTERS).join('|')})|(${GLOBAL_NAMES}))\\(`, 'g');
const DEFINITION = new RegExp(`@function\\s+(${GLOBAL_NAMES})(?![\\w-])`, 'g');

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
 * The color.adjust() value for an amount. A plain number gets its sign flipped and `unit`; anything
 * else is negated with a unary minus. Returns null for a % amount when `unit` is '' (alpha).
 */
function adjustment(amount, sign, unit) {
  const num = unit === null ? null : NUMBER.exec(amount);
  if (num) {
    const [, s, digits, percent] = num;
    if (percent && !unit) return null;
    if (Number(digits) === 0) return `0${unit}`;
    const negative = (s === '-') !== (sign < 0);

    return `${negative ? '-' : ''}${digits}${unit}`;
  }
  if (sign > 0) return amount;
  if (/^\$[\w-]+$/.test(amount)) return `-${amount}`;
  if (/^-\$[\w-]+$/.test(amount)) return amount.slice(1);

  // `-fn(...)` would call a CSS function named "-fn", and `-ns.$x` doesn't parse: wrap them.
  return isWrapped(amount) ? `-${amount}` : `-(${amount})`;
}

// darken() and lighten() read a unitless amount as a percentage.
const lightness = (amount, sign) => adjustment(amount, sign, '%');
// transparentize() and opacify() take a number from 0 to 1, which $alpha reads the same way.
const alpha = (amount, sign) => adjustment(amount, sign, '');

/**
 * Matches call arguments to parameter names, Sass-style: positional first, then keywords.
 * Returns { values } keyed by name, or { problem }.
 */
function bindArgs(rawArgs, params) {
  const args = rawArgs.map(arg => arg.trim());
  if (args.length > 1 && args[args.length - 1] === '') args.pop();
  if (args.length === 1 && args[0] === '') args.pop();
  if (args.some(arg => arg.endsWith('...'))) return { problem: 'passes an argument list (...): convert it by hand' };

  const values = {};
  const positional = [];
  for (const arg of args) {
    const keyword = /^\$([\w-]+)\s*:\s*([\s\S]*)$/.exec(arg);
    if (!keyword) positional.push(arg);
    else if (params.includes(canonical(keyword[1]))) values[canonical(keyword[1])] = keyword[2].trim();
    else return { problem: `unknown argument $${keyword[1]}` };
  }
  if (positional.length > params.length) {
    return { problem: `${positional.length} arguments: it takes ${params.map(p => `$${p}`).join(' and ')}` };
  }
  for (const [i, value] of positional.entries()) {
    if (values[params[i]] !== undefined) return { problem: `$${params[i]} is passed twice` };
    values[params[i]] = value;
  }
  const missing = params.filter(p => !values[p]);
  if (missing.length) return { problem: `missing ${missing.map(p => `$${p}`).join(' and ')}` };

  return { values };
}

/**
 * Converts one call. `name` is canonical. Returns { text } with the new call (and math: true when it
 * uses sass:math), { problem } when it has to be done by hand, or { keep: true } when it isn't the Sass
 * function at all.
 */
function convertCall(name, rawArgs, prefix, mathPrefix = 'math.') {
  if (GETTERS[name]) {
    const bound = bindArgs(rawArgs, ['color']);
    if (bound.problem) return bound;
    const channel = `${prefix}channel(${bound.values.color}, "${name}", $space: ${GETTERS[name]})`;

    // red(), green() and blue() rounded to a whole number: red(mix(#fff, #000, 33%)) was 84, not 84.15.
    return GETTERS[name] === 'rgb' ? { text: `${mathPrefix}round(${channel})`, math: true } : { text: channel };
  }

  // saturate() with one argument is the CSS filter function, which Sass passes through.
  if (name === 'saturate' && rawArgs.length === 1 && !/^\s*\$color\s*:/.test(rawArgs[0])) return { keep: true };

  const fn = ADJUSTERS[name];
  const amountParam = name === 'adjust-hue' ? 'degrees' : 'amount';
  const bound = bindArgs(rawArgs, ['color', amountParam]);
  if (bound.problem) return bound;
  const { color } = bound.values;
  const value = adjustment(bound.values[amountParam], fn.sign, fn.unit);
  if (value === null) {
    return { problem: `the amount is a percentage, but ${name}() takes a number from 0 to 1 and color.adjust() reads $alpha: 50% as 0.5. Write it as a number from 0 to 1` };
  }

  // darken(), lighten(), saturate() and desaturate() kept lightness and saturation between 0% and 100%,
  // and color.adjust() doesn't: darken(#333, 30%) was black, but color.adjust() gives lightness -10%.
  // Out-of-range lightness is always outside the RGB gamut and clipping it gives black or white, the
  // same color, so to-gamut() is enough there. Out-of-range saturation clips to a different color, so
  // the saturation is clamped instead.
  if (fn.channel === 'lightness') {
    return { text: `${prefix}to-gamut(${prefix}adjust(${color}, $lightness: ${value}), $method: clip)` };
  }
  if (fn.channel === 'saturation') {
    const negative = value.startsWith('-');
    let offset = negative ? value.slice(1) : value;
    if (!NUMBER.test(offset) && !/^(?:[\w-]+\.)?\$[\w-]+$/.test(offset) && !isWrapped(offset)) offset = `(${offset})`;
    const current = `${prefix}channel(${color}, "saturation", $space: hsl)`;

    return { text: `${prefix}change(${color}, $saturation: ${mathPrefix}clamp(0%, ${current} ${negative ? '-' : '+'} ${offset}, 100%))`, math: true };
  }

  return { text: `${prefix}adjust(${color}, $${fn.channel}: ${value})` };
}

// ─── @use "sass:color" and "sass:math" ───────────────────────────────────────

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
 * Where to add @use rules: after the @charset / @use / @forward rules at the top, or else just before
 * the first other statement. Sass requires @use to come before everything except those and comments.
 */
function useInsertion(text, indented, rules, prefix) {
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

  const lines = indent => rules.map(rule => indent + rule + eol).join('');
  if (lastEnd >= 0) {
    const indent = indentAt(first);
    // A converted call in a `@use ... with (...)` needs the modules loaded above it.
    const calls = new RegExp(`(?<![\\w.$-])${prefix.replace('.', '\\.')}(?:adjust|change|channel|to-gamut)\\(`);
    if (calls.test(mask.slice(0, lastEnd))) return { at: lineStart(first), text: lines(indent) };
    const nl = mask.indexOf('\n', lastEnd);
    if (nl < 0) return { at: n, text: rules.map(rule => eol + indent + rule).join('') };
    if (mask.slice(lastEnd, nl).trim()) return { at: lastEnd, text: rules.map(rule => ` ${rule}`).join('') };

    return { at: nl + 1, text: lines(indent) };
  }

  return { at: lineStart(i), text: lines(indentAt(i)) + eol };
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

  for (const m of mask.matchAll(DEFINITION)) definitions.push({ name: canonical(m[1]), line: at(m.index) });
  const ownNames = new Set([...[...skip].map(canonical), ...definitions.map(d => d.name)]);

  const uses = usedModules(source, mask);
  const existing = uses.find(use => use.url === 'sass:color');
  let namespace = 'color';
  if (existing) namespace = existing.ns === '*' ? '' : existing.ns;
  else if (uses.some(use => use.ns === 'color')) namespace = 'sass-color';
  const prefix = namespace ? `${namespace}.` : '';
  const existingMath = uses.find(use => use.url === 'sass:math');
  let mathNamespace = 'math';
  if (existingMath) mathNamespace = existingMath.ns === '*' ? '' : existingMath.ns;
  else if (namespace === 'math' || uses.some(use => use.ns === 'math')) mathNamespace = 'sass-math';
  const mathPrefix = mathNamespace ? `${mathNamespace}.` : '';

  const calls = [];
  for (const m of mask.matchAll(CALL)) {
    const [written, ns, getter, global] = m;
    const call = { written: written.slice(0, -1), start: m.index, open: m.index + written.length - 1 };
    if (getter) {
      // Only color.red() and the like from this file's own @use "sass:color".
      if (!existing || existing.ns === '*' || ns !== existing.ns) continue;
      calls.push({ ...call, name: getter });
      continue;
    }
    const before = mask.slice(Math.max(0, m.index - 40), m.index);
    if (/@(?:include|mixin|function)\s+$/.test(before)) continue;
    if (indented && /(?:^|\n)[ \t]*[+=][ \t]*$/.test(before)) continue;
    if (ownNames.has(canonical(global))) continue;
    calls.push({ ...call, name: canonical(global) });
  }

  // Right to left, so a call nested in another one's arguments is converted first and the
  // positions of earlier calls stay valid.
  let output = source;
  let converted = 0;
  let usesMath = false;
  for (const call of calls.reverse()) {
    const original = readArgs(source, call.open);
    const current = readArgs(output, call.open);
    const from = original ? source.slice(call.start, original.end) : `${call.written}(`;
    if (!original || !current) {
      reviews.push({ line: at(call.start), pos: call.start, rule: call.written, message: `${short(source.slice(call.start, call.start + 60))}: couldn't find the end of the call` });
      continue;
    }
    const result = convertCall(call.name, current.args, prefix, mathPrefix);
    if (result.keep) continue;
    if (result.problem) {
      reviews.push({ line: at(call.start), pos: call.start, rule: call.written, message: `${short(from)}: ${result.problem}` });
      continue;
    }
    output = output.slice(0, call.start) + result.text + output.slice(current.end);
    fixes.push({ line: at(call.start), pos: call.start, rule: call.written, from, to: result.text });
    converted++;
    if (result.math) usesMath = true;
  }

  const quote = /@(?:use|import)\s+'/.test(source) && !/@(?:use|import)\s+"/.test(source) ? "'" : '"';
  const useRule = (module, ns) => `@use ${quote}sass:${module}${quote}${ns === module ? '' : ` as ${ns || '*'}`}${indented ? '' : ';'}`;
  const rules = [];
  if (converted && !existing) rules.push(useRule('color', namespace));
  if (usesMath && !existingMath) rules.push(useRule('math', mathNamespace));
  if (rules.length) {
    const insert = useInsertion(output, indented, rules, prefix);
    const insertLine = line + lineIndex(output)(insert.at) - 1;
    output = output.slice(0, insert.at) + insert.text + output.slice(insert.at);
    rules.forEach(rule => fixes.push({ line: insertLine, pos: -1, rule: '@use', from: '', to: rule, addsUse: true }));
  }

  for (const d of definitions) {
    reviews.push({ line: d.line, rule: d.name, message: `defines its own ${d.name}(): calls to ${d.name}() were left alone. Rename it, or replace its calls with the sass:color functions` });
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
 * Migrates a .scss, .sass or .vue file. `skip` lists the deprecated color functions the project defines itself.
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
          notes.push(`${where}  ${short(m[0])}\n    Sass puts this before each <style> block and each .scss file imported from JavaScript, and @use must come before @import.\n    Change the @import to @use "<same path>" as *; or the @use rules added there fail with "@use rules must be written before any other rules".`);
        } else if (/sass:(?:color|math)/.test(m[1])) {
          const module = /sass:color/.test(m[1]) ? 'sass:color' : 'sass:math';
          notes.push(`${where}  ${short(m[0])}\n    This already loads ${module} into each <style> block, so a @use "${module}" added to those blocks loads it twice, which Sass rejects.\n    Remove it from here, or remove the added lines from the .vue files.`);
        }
      }
    }
  }

  return notes;
}

function configFiles(root) {
  return fs.readdirSync(root).filter(f => CONFIG_FILE.test(f)).map(f => path.join(root, f));
}

// ─── @import → @use ──────────────────────────────────────────────────────────

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ALIAS = /^~?@\//;
const PACKAGE_ADVICE = "packages such as Bootstrap 5 still build their Sass with @import, so keep this @import until the package supports @use, and silence the warning with silenceDeprecations: ['import'] in your Sass options";

const toPosix = p => p.split(path.sep).join('/');
const isInside = (file, dir) => {
  const rel = path.relative(dir, file);

  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// The file Sass loads for `base`: partials, extensions and index files, as Sass looks for them.
function findStylesheet(base) {
  const dir = path.dirname(base);
  const name = path.basename(base);
  const candidates = [];
  if (/\.(?:scss|sass|css)$/i.test(name)) {
    candidates.push(base, path.join(dir, `_${name}`));
  } else {
    for (const ext of ['.scss', '.sass', '.css']) candidates.push(path.join(dir, `_${name}${ext}`), path.join(dir, `${name}${ext}`));
    for (const ext of ['.scss', '.sass', '.css']) candidates.push(path.join(base, `_index${ext}`), path.join(base, `index${ext}`));
  }

  return candidates.find(file => fs.existsSync(file) && fs.statSync(file).isFile()) ?? null;
}

function statementKind(text) {
  if (/^@import(?![\w-])/.test(text)) return 'import';
  if (/^@(?:use|forward|charset)(?![\w-])/.test(text)) return 'use';
  if (/^\$[\w-]+\s*:/.test(text)) return 'variable';

  return 'other';
}

// The index just after the brace that closes the one at `open`.
function closeBrace(mask, open) {
  let depth = 0;
  for (let i = open; i < mask.length; i++) {
    if (mask[i] === '{') depth++;
    else if (mask[i] === '}' && --depth === 0) return i + 1;
  }

  return mask.length;
}

/**
 * Splits a stylesheet into its top-level statements ({ kind, start, end }: import, use, variable or
 * other) and finds the @import rules nested inside other rules.
 */
function sassStatements(text, indented) {
  const mask = maskSass(text, indented);
  const n = mask.length;
  const top = [];
  const nested = [];

  if (indented) {
    for (let pos = 0; pos < n;) {
      const nl = mask.indexOf('\n', pos);
      const end = nl < 0 ? n : nl;
      const line = mask.slice(pos, end);
      const indent = /^[ \t]*/.exec(line)[0].length;
      const body = line.slice(indent).trimEnd();
      if (body && indent) {
        if (statementKind(body) === 'import') nested.push({ start: pos + indent, end: pos + indent + body.length });
      } else if (body) {
        top.push({ kind: statementKind(body), start: pos, end: pos + body.length });
      }
      pos = end + 1;
    }

    return { top, nested };
  }

  let i = 0;
  while (i < n) {
    while (i < n && /\s/.test(mask[i])) i++;
    if (i >= n) break;
    const start = i;
    let end = n;
    let paren = 0;
    for (let j = i; j < n; j++) {
      const c = mask[j];
      if (c === '(') {
        paren++;
      } else if (c === ')') {
        paren--;
      } else if (c === '{' && mask[j - 1] === '#') {
        j = closeBrace(mask, j) - 1;
      } else if (paren <= 0 && c === ';') {
        end = j + 1;
        break;
      } else if (paren <= 0 && c === '{') {
        end = closeBrace(mask, j);
        for (const m of mask.slice(j, end).matchAll(/@import(?![\w-])/g)) {
          const at = j + m.index;
          const semi = mask.indexOf(';', at);
          const brace = mask.indexOf('}', at);
          const stop = [semi < 0 ? n : semi + 1, brace < 0 ? n : brace].reduce((a, b) => Math.min(a, b));
          nested.push({ start: at, end: stop });
        }
        break;
      } else if (c === '}') {
        end = j + 1;
        break;
      }
    }
    top.push({ kind: statementKind(mask.slice(start, start + 40)), start, end });
    i = end;
  }

  return { top, nested };
}

// The URLs one @import, @use or @forward rule loads: { rule, loads: [{ url, quote, media }] }.
function ruleLoads(ruleText) {
  const at = /^@(import|use|forward)(?![\w-])/.exec(ruleText);
  if (!at) return { rule: null, loads: [] };
  const raw = ruleText.slice(at[0].length).replace(/;\s*$/, '').trim();
  const parts = at[1] === 'import' ? (readArgs(`(${raw})`, 0)?.args ?? [raw]) : [raw];
  const loads = parts.map(part => part.trim()).filter(Boolean).map(part => {
    const quoted = /^(["'])((?:\\.|(?!\1)[^\\])*)\1\s*([\s\S]*)$/.exec(part);
    if (quoted) return { url: quoted[2], quote: quoted[1], media: at[1] === 'import' ? quoted[3].trim() : '' };
    if (/^url\(/i.test(part)) return { url: part, quote: '', media: '', css: true };
    const bare = /^(\S+)\s*([\s\S]*)$/.exec(part);

    return { url: bare[1], quote: '', media: at[1] === 'import' ? bare[2].trim() : '' };
  });

  return { rule: at[1], loads };
}

/**
 * What a load points at: css (a plain CSS @import, which isn't deprecated), builtin (sass:*),
 * project (a stylesheet of the app, with its file), package (node_modules) or missing.
 */
function classifyLoad(load, fromDir, ctx) {
  const { url } = load;
  if (load.css || load.media || /^(?:[a-z]+:)?\/\//i.test(url) || /\.css$/i.test(url)) return { kind: 'css' };
  if (url.startsWith('sass:')) return { kind: 'builtin' };
  if (ALIAS.test(url)) {
    const file = findStylesheet(path.join(ctx.srcDir, url.replace(ALIAS, '')));

    return file ? { kind: 'project', file } : { kind: 'missing' };
  }
  if (url.startsWith('~')) return { kind: 'package' };
  const local = findStylesheet(path.resolve(fromDir, url));
  if (local && !isInside(local, ctx.nodeModules)) return { kind: 'project', file: local };
  if (local || findStylesheet(path.join(ctx.nodeModules, url))) return { kind: 'package' };

  return { kind: 'missing' };
}

// Every load in a stylesheet, with the statement it is in.
function stylesheetLoads(text, indented) {
  const { top, nested } = sassStatements(text, indented);

  return [...top.filter(s => s.kind === 'import' || s.kind === 'use'), ...nested]
    .map(s => ({ ...s, ...ruleLoads(text.slice(s.start, s.end)) }))
    .filter(s => s.rule);
}

// Replaces the quoted URLs of @import, @use and @forward rules for which `fn` returns a new one.
function mapUrls(text, indented, fn) {
  const edits = [];
  for (const s of stylesheetLoads(text, indented)) {
    const ruleText = text.slice(s.start, s.end);
    for (const m of ruleText.matchAll(/(["'])((?:\\.|(?!\1)[^\\])*)\1/g)) {
      const next = fn(m[2]);
      const start = s.start + m.index + 1;
      if (next != null && next !== m[2]) edits.push({ start, end: start + m[2].length, text: next });
    }
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);

  return out;
}

function projectStylesheets(dir) {
  const files = [];
  const walk = target => {
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      const p = path.join(target, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name)) walk(p);
      } else if (/\.(?:scss|sass|css)$/i.test(entry.name)) {
        files.push(p);
      }
    }
  };
  walk(dir);

  return files;
}

/**
 * Converts the @import rules at the top of each <style lang="scss|sass"> block to @use "…" as *,
 * which keeps every name the block uses unprefixed. An @import stays, with a review item, when it
 * loads a package, comes after other rules or variables, or is nested.
 */
function convertVueImports(source, file, ctx) {
  const lineOf = lineIndex(source);
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const fixes = [];
  const reviews = [];
  const blocks = [];
  let output = '';
  let last = 0;

  for (const m of source.matchAll(STYLE_BLOCK)) {
    const [, open, attrs, body] = m;
    const lang = /\blang\s*=\s*["']?(\w+)/i.exec(attrs)?.[1]?.toLowerCase();
    if ((lang !== 'scss' && lang !== 'sass') || /\bsrc\s*=/i.test(attrs)) continue;
    const indented = lang === 'sass';
    const bodyStart = m.index + open.length;
    const at = index => lineOf(bodyStart + index);
    const { top, nested } = sassStatements(body, indented);
    const edits = [];
    let blocked = null;

    for (const s of top) {
      if (s.kind === 'other') blocked ??= 'comes after other rules, and @use must come first, which would move the imported CSS above them: convert it by hand';
      if (s.kind === 'variable') blocked ??= 'comes after variable declarations, which may configure the imported file: use @use "…" with (…)';
      if (s.kind !== 'import') continue;

      const ruleText = body.slice(s.start, s.end);
      const { loads } = ruleLoads(ruleText);
      const kinds = loads.map(load => classifyLoad(load, path.dirname(file), ctx).kind);
      if (kinds.every(kind => kind === 'css')) {
        blocked ??= 'comes after a plain CSS @import, and @use must come before every @import';
        continue;
      }
      const item = { line: at(s.start), pos: bodyStart + s.start, rule: '@import' };
      if (kinds.includes('package')) {
        reviews.push({ ...item, message: `${short(ruleText)}: ${PACKAGE_ADVICE}` });
        blocked ??= 'comes after an @import of a package, which the imported file may rely on';
      } else if (kinds.includes('missing') || kinds.includes('css')) {
        const why = kinds.includes('missing') ? "can't find the file it loads" : 'mixes plain CSS and Sass imports';
        reviews.push({ ...item, message: `${short(ruleText)}: ${why}, so it was left as it is` });
        blocked ??= 'comes after an @import that was left as it is';
      } else if (blocked) {
        reviews.push({ ...item, message: `${short(ruleText)}: ${blocked}` });
      } else {
        const text = loads.map(load => `@use ${load.quote || '"'}${load.url}${load.quote || '"'} as *${indented ? '' : ';'}`).join(eol);
        edits.push({ start: s.start, end: s.end, text });
        fixes.push({ ...item, from: ruleText, to: text });
      }
    }
    for (const s of nested) {
      reviews.push({
        line: at(s.start),
        pos: bodyStart + s.start,
        rule: '@import',
        message: `${short(body.slice(s.start, s.end))}: @use can't be nested. If the file only adds CSS, use @include meta.load-css("…") with @use "sass:meta"; otherwise move it to the top`
      });
    }

    let after = body;
    for (const e of edits.sort((a, b) => b.start - a.start)) after = after.slice(0, e.start) + e.text + after.slice(e.end);
    blocks.push({ line: at(0), indented, before: body, after });
    output += source.slice(last, bodyStart) + after;
    last = bodyStart + body.length;
  }

  return { output: output + source.slice(last), fixes, reviews, blocks };
}

const unescapeJs = literal => literal.slice(1, -1).replace(/\\(.)/g, (_, c) => ({ n: '\n', t: '\t', r: '\r' })[c] ?? c);

/**
 * Converts additionalData / prependData in a build config when every @import in it loads an app
 * file through the @/ alias. Returns the Sass code before and after, for the compile check.
 */
function convertConfigImports(text) {
  const lineOf = lineIndex(text);
  const fixes = [];
  const reviews = [];
  const edits = [];
  let data = null;
  const value = /\b(?:additionalData|prependData|data)\s*:\s*(`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")/g;

  for (const m of text.matchAll(value)) {
    const literal = m[1];
    const start = m.index + m[0].length - literal.length;
    const item = { line: lineOf(m.index), pos: m.index, rule: 'additionalData' };
    data ??= { before: unescapeJs(literal), after: unescapeJs(literal) };
    if (!/@import\b/.test(literal)) continue;

    const imports = [...literal.matchAll(/@import\s+(["'])([^"'\\]+)\1\s*;/g)];
    const count = literal.match(/@import\b/g).length;
    if (literal.startsWith('`') && literal.includes('${')) {
      reviews.push({ ...item, message: `${short(m[0])}: built from JavaScript, so it was left as it is. Change each @import "x" to @use "x" as *` });
    } else if (imports.length !== count) {
      reviews.push({ ...item, message: `${short(m[0])}: couldn't read every @import in it. Change each @import "x" to @use "x" as *` });
    } else if (imports.some(i => !ALIAS.test(i[2]))) {
      reviews.push({ ...item, message: `${short(m[0])}: ${PACKAGE_ADVICE}. Change the @/ imports to @use "@/…" as * once nothing is @imported before them` });
    } else {
      const next = literal.replace(/@import\s+(["'])([^"'\\]+)\1\s*;/g, '@use $1$2$1 as *;');
      edits.push({ start, end: start + literal.length, text: next });
      fixes.push({ ...item, from: literal, to: next });
      if (data.before === unescapeJs(literal)) data.after = unescapeJs(next);
    }
  }

  let output = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) output = output.slice(0, e.start) + e.text + output.slice(e.end);

  return { output, fixes, reviews, data };
}

// sass-migrator from the app's node_modules (or this folder's), run with the current Node.
function findMigrator(root) {
  for (const base of [root, SCRIPT_DIR]) {
    const dir = path.join(base, 'node_modules', 'sass-migrator');
    const pkgFile = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgFile)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.['sass-migrator'];
    if (!bin) continue;
    const script = path.join(dir, bin);

    return {
      version: pkg.version,
      run: (cwd, args) => {
        const r = spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });

        return { status: r.status ?? 1, output: [r.stdout, r.stderr, r.error?.message].filter(Boolean).join('') };
      }
    };
  }

  return null;
}

// Dart Sass (sass or sass-embedded) for the compile check: the app's own, else the one next to this script.
function loadSass(root) {
  for (const base of [root, SCRIPT_DIR]) {
    const require = createRequire(path.join(base, 'package.json'));
    for (const name of ['sass', 'sass-embedded']) {
      try {
        return { sass: require(name), own: base === root };
      } catch {
        // try the next one
      }
    }
  }

  return null;
}

function gitStatus(dir) {
  try {
    return execSync('git status --porcelain', { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  } catch {
    return null;
  }
}

/**
 * Compiles stylesheets the way the app's build resolves them: @/ is the src folder and ~ is
 * node_modules. Errors come back as text, with temporary paths shown as project paths.
 */
function sassCompiler(sass, { srcDir, nodeModules, tmp, root }) {
  const importer = {
    findFileUrl(url) {
      if (ALIAS.test(url)) return pathToFileURL(path.join(srcDir, url.replace(ALIAS, '')));
      if (url.startsWith('~')) return pathToFileURL(path.join(nodeModules, url.slice(1)));

      return null;
    }
  };
  const silent = { warn() {}, debug() {} };
  const options = dirs => ({ loadPaths: [...dirs, nodeModules], importers: [importer], logger: silent });
  // `shifted`: a file compiled with `prefixLines` lines in front of it, for its error line numbers.
  const attempt = (fn, shifted = null, prefixLines = 0) => {
    try {
      return { css: fn().css };
    } catch (error) {
      const message = String(error.sassMessage ?? error.message).split('\n')[0];
      const url = error.span?.url;
      let where = '';
      if (url && String(url).startsWith('file:')) {
        const file = fileURLToPath(url);
        const line = error.span.start.line + 1 - (file === shifted ? prefixLines : 0);
        where = ` (${toPosix(path.relative(tmp && isInside(file, tmp) ? tmp : root, file))}:${line})`;
      }

      return { error: message + where };
    }
  };

  return {
    // `prefix` is the build's additionalData, which it puts in front of each stylesheet imported from JS.
    file: (file, prefix = '') => (prefix
      ? attempt(() => sass.compileString(prefix + fs.readFileSync(file, 'utf8'), { ...options([]), url: pathToFileURL(file) }), file, prefix.split('\n').length - 1)
      : attempt(() => sass.compile(file, options([])))),
    string: (source, dir, indented) => attempt(() => sass.compileString(source, { ...options([dir]), syntax: indented ? 'indented' : 'scss' }))
  };
}

/**
 * The --imports mode. Returns the exit code.
 *   migrator: { version, run(cwd, args) } (default: the app's sass-migrator; false: none)
 *   sass:     a Dart Sass module, or false to skip the compile check (default: the app's)
 *   git:      dir → `git status --porcelain` output, or null outside git
 */
function migrateImports(inputs, { write = false, force = false, includePackages = false, migratorArgs = [], log = console.log, migrator, sass, git = gitStatus } = {}) {
  const root = projectRoot(path.resolve(inputs[0]));
  if (!root) {
    log(`No package.json found at or above ${inputs[0]}.`);
    return 1;
  }
  if (write && !force) {
    const status = git(root);
    if (status && status.trim()) {
      log('Commit or stash your changes first: --write changes many files, and git is how you review and undo them. (--force writes anyway.)');
      return 1;
    }
  }

  const ctx = { root, srcDir: path.join(root, 'src'), nodeModules: path.join(root, 'node_modules') };
  const rel = file => toPosix(path.relative(root, file));
  const resolved = inputs.map(input => path.resolve(input));
  const inInputs = file => resolved.some(r => file === r || isInside(file, r));
  const stylesheets = projectStylesheets(root);
  const sources = new Map(stylesheets.map(file => [file, fs.readFileSync(file, 'utf8')]));

  // Which stylesheets load which, to find the entry files: those no other stylesheet loads.
  const deps = new Map();
  for (const file of stylesheets.filter(f => !/\.css$/i.test(f))) {
    const loads = stylesheetLoads(sources.get(file), file.endsWith('.sass'));
    deps.set(file, loads.flatMap(s => s.loads.map(load => ({ url: load.url, ...classifyLoad(load, path.dirname(file), ctx) }))));
  }
  const loaded = new Set([...deps.values()].flat().filter(d => d.kind === 'project').map(d => d.file));
  const roots = [...deps.keys()].filter(file => !loaded.has(file) && inInputs(file));

  // A tree that loads a package, or a file the script can't find, isn't given to sass-migrator.
  const blocker = start => {
    const seen = new Set();
    const stack = [start];
    while (stack.length) {
      const file = stack.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      for (const d of deps.get(file) ?? []) {
        if (d.kind === 'missing' || (d.kind === 'package' && !includePackages)) return { ...d, via: file };
        if (d.kind === 'project') stack.push(d.file);
      }
    }

    return null;
  };
  const entries = [];
  const skipped = [];
  for (const file of roots) {
    const b = blocker(file);
    if (b) skipped.push({ file, ...b });
    else entries.push(file);
  }

  const tool = entries.length ? (migrator === undefined ? findMigrator(root) : migrator || null) : null;
  if (entries.length && !tool) {
    log('sass-migrator is not installed in the app or next to this script. Install it in your app, then run this again:');
    log('');
    log('  npm install --save-dev sass-migrator');
    return 1;
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sass-imports-'));
  try {
    // The copy uses paths sass-migrator can resolve: @/ becomes a relative path and ~pkg becomes pkg.
    // It also gets LF line endings: with CRLF, sass-migrator leaves blank lines where it removed
    // declarations and writes the lines it adds with LF. CRLF files get CRLF back.
    const prepared = new Map();
    const restore = new Map();
    const crlf = new Set();
    for (const file of stylesheets) {
      const r = rel(file);
      const dest = path.join(tmp, r);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      let text = sources.get(file);
      if (text.includes('\r\n')) {
        crlf.add(r);
        text = text.replace(/\r\n/g, '\n');
      }
      if (!/\.css$/i.test(file)) {
        const back = new Map();
        text = mapUrls(text, file.endsWith('.sass'), url => {
          let next = null;
          if (ALIAS.test(url)) {
            next = toPosix(path.relative(path.dirname(dest), path.join(tmp, rel(ctx.srcDir), url.replace(ALIAS, ''))));
            if (!next.startsWith('.')) next = `./${next}`;
          } else if (url.startsWith('~')) {
            next = url.slice(1);
          }
          if (next) back.set(next, url);

          return next;
        });
        if (back.size) restore.set(r, back);
      }
      prepared.set(r, text);
      fs.writeFileSync(dest, text);
    }

    if (tool) {
      const args = ['module', '--migrate-deps', ...(includePackages ? [`--load-path=${ctx.nodeModules}`] : []), ...migratorArgs, ...entries.map(rel)];
      const result = tool.run(tmp, args);
      if (result.status !== 0) {
        log(`sass-migrator ${tool.version} failed, so nothing was changed:`);
        log(result.output.trim().split('\n').map(line => `  ${line}`).join('\n'));
        return 1;
      }
    }

    // What the migrator changed, with the original @/ and ~ paths and line endings put back.
    const changed = [];
    const mostlyCrlf = crlf.size > stylesheets.length / 2;
    for (const file of projectStylesheets(tmp)) {
      const r = toPosix(path.relative(tmp, file));
      let text = fs.readFileSync(file, 'utf8');
      if (prepared.get(r) === text) continue;
      const back = restore.get(r);
      if (back) text = mapUrls(text, r.endsWith('.sass'), url => back.get(url) ?? null);
      const original = sources.get(path.join(root, ...r.split('/')));
      if (original === undefined ? mostlyCrlf : crlf.has(r)) text = text.replace(/\r?\n/g, '\r\n');
      fs.writeFileSync(file, text);
      if (text !== original) changed.push({ rel: r, text, created: original === undefined });
    }

    const vue = collectFiles(inputs).filter(f => f.endsWith('.vue')).map(file => {
      const source = fs.readFileSync(file, 'utf8');

      return { file, source, ...convertVueImports(source, file, ctx) };
    });
    const configs = configFiles(root).map(file => {
      const source = fs.readFileSync(file, 'utf8');

      return { file, source, ...convertConfigImports(source) };
    });

    // ── Report
    if (tool) log(`sass-migrator ${tool.version}: migrated ${entries.length} entry file(s) and the files they load.`);
    else log('No stylesheet to give sass-migrator.');
    for (const s of skipped) {
      const via = s.via === s.file ? '' : ` through ${rel(s.via)}`;
      const why = s.kind === 'missing' ? "which the script can't find, so sass-migrator couldn't either" : `from a package. Left as it is: ${PACKAGE_ADVICE}. Pass --include-packages to let sass-migrator try anyway`;
      log(`  skipped  ${rel(s.file)}  loads ${s.url}${via} ${why}`);
    }
    for (const c of changed) log(`  ${c.created ? 'created ' : 'migrated'} ${c.rel}`);

    let fixCount = changed.length;
    let reviewCount = 0;
    for (const r of [...vue, ...configs]) {
      if (!r.fixes.length && !r.reviews.length) continue;
      log(`\n${rel(r.file)}`);
      const items = r.fixes.map(f => ({ kind: 'fix', ...f })).concat(r.reviews.map(x => ({ kind: 'review', ...x })));
      items.sort((a, b) => (a.line - b.line) || (a.pos - b.pos)).forEach(item => {
        const detail = item.kind === 'fix' ? `${short(item.from)}  →  ${short(item.to)}` : item.message;
        log(`  ${item.kind.padEnd(7)}${String(item.line).padStart(5)}  ${item.rule.padEnd(14)} ${detail}`);
      });
      fixCount += r.fixes.length;
      reviewCount += r.reviews.length;
    }

    // ── Compile check
    const found = sass === undefined ? loadSass(root) : sass && { sass, own: true };
    const compiler = found?.sass;
    let broken = [];
    log('');
    if (!compiler) {
      log("Not compiled: Dart Sass (sass or sass-embedded) isn't installed in the app or next to this script, so build it after --write to check.");
    } else {
      const version = (String(compiler.info ?? '').split('\t')[1] ?? '') + (found.own ? '' : " (this script's copy: the app has none installed)");
      const before = sassCompiler(compiler, { ...ctx, root });
      const after = sassCompiler(compiler, { ...ctx, srcDir: path.join(tmp, rel(ctx.srcDir)), tmp, root });
      const data = configs.find(c => c.data)?.data ?? { before: '', after: '' };
      // The build puts additionalData in front of each entry stylesheet as well as each <style> block.
      const rootPrefix = (file, side) => (path.extname(file) === '.scss' && data[side] ? `${data[side]}\n` : '');
      const checks = roots.map(file => ({
        name: rel(file),
        before: before.file(file, rootPrefix(file, 'before')),
        after: after.file(path.join(tmp, rel(file)), rootPrefix(file, 'after'))
      }));
      for (const v of vue) {
        const dir = path.dirname(v.file);
        const tmpDir = path.join(tmp, rel(dir));
        fs.mkdirSync(tmpDir, { recursive: true });
        for (const block of v.blocks) {
          const prefix = side => (block.indented || !data[side] ? '' : `${data[side]}\n`);
          checks.push({
            name: `${rel(v.file)} <style> line ${block.line}`,
            before: before.string(prefix('before') + block.before, dir, block.indented),
            after: after.string(prefix('after') + block.after, tmpDir, block.indented)
          });
        }
      }
      const status = c => {
        if (c.before.error) return 'unchecked';
        if (c.after.error) return 'broken';

        return c.before.css === c.after.css ? 'ok' : 'changed';
      };
      checks.forEach(c => { c.status = status(c); });
      broken = checks.filter(c => c.status === 'broken');
      const ok = checks.filter(c => c.status === 'ok').length;
      log(`Compiled with Dart Sass ${version} before and after: ${ok} of ${checks.length} give the same CSS.`);
      for (const c of checks.filter(x => x.status !== 'ok')) {
        const detail = {
          broken: `no longer compiles: ${c.after.error}`,
          changed: 'compiles, but the CSS is different: check what moved',
          unchecked: `didn't compile before either, so it wasn't checked (${c.before.error})`
        }[c.status];
        log(`  ${c.status.padEnd(9)} ${c.name}: ${detail}`);
        if (c.status === 'broken' && data.after && /already loaded, so it can't be configured/.test(c.after.error)) {
          log('            The build config\'s additionalData loads that module into this stylesheet before its own @use ... with (...) can.');
          log('            Move those values into the module\'s own defaults, or into a file that does @forward "<module>" with (...) and');
          log('            load that file from additionalData instead.');
        }
      }
    }

    log('');
    if (!write) {
      log(`Dry run: ${fixCount} change(s) would be made (rerun with --write). ${reviewCount} item(s) need a manual review.`);
      return 0;
    }
    if (broken.length && !force) {
      log(`Nothing was written: ${broken.length} stylesheet(s) would stop compiling. Fix the cause or the review items, or pass --force to write anyway.`);
      return 1;
    }
    for (const c of changed) {
      const dest = path.join(root, ...c.rel.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, c.text);
    }
    for (const r of [...vue, ...configs]) if (r.output !== r.source) fs.writeFileSync(r.file, r.output);
    log(`Made ${fixCount} change(s). ${reviewCount} item(s) need a manual review.`);

    return 0;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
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

function run(argv, log = console.log, options = {}) {
  const dash = argv.indexOf('--');
  const own = dash < 0 ? argv : argv.slice(0, dash);
  const write = own.includes('--write');
  const inputs = own.filter(arg => !arg.startsWith('--'));
  if (!inputs.length || own.includes('--help')) {
    log('Usage: node migrate-sass.mjs [--write] <file-or-dir>...');
    log('  Replaces deprecated Sass color functions (darken(), red(), ...) with sass:color code that gives the same CSS, in .scss, .sass and .vue <style> blocks.');
    log('Usage: node migrate-sass.mjs --imports [--write] [--include-packages] [--force] <app-or-src-dir> [-- <sass-migrator args>]');
    log("  Moves @import to @use with your app's sass-migrator, plus .vue <style> blocks and the build config's additionalData.");
    log('Without --write nothing is changed: the planned fixes and the review items are printed.');
    return inputs.length ? 0 : 1;
  }

  const missing = inputs.filter(input => !fs.existsSync(input));
  if (missing.length) {
    log(`Path not found: ${missing.join(', ')}`);
    return 1;
  }

  if (own.includes('--imports')) {
    return migrateImports(inputs, {
      write,
      force: own.includes('--force'),
      includePackages: own.includes('--include-packages'),
      migratorArgs: dash < 0 ? [] : argv.slice(dash + 1),
      log,
      ...options
    });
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
      log(`  ${item.kind.padEnd(7)}${String(item.line).padStart(5)}  ${item.rule.padEnd(14)} ${detail}`);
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

export {
  migrateSass,
  migrateSource,
  maskSass,
  lightness,
  alpha,
  convertCall,
  checkBuildConfig,
  sassStatements,
  ruleLoads,
  convertVueImports,
  convertConfigImports,
  migrateImports,
  run
};
