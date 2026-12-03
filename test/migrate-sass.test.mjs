import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrateSource, lightness, alpha, run, sassStatements, ruleLoads, convertVueImports, convertConfigImports } from '../migrate-sass.mjs';

// Temporary projects, removed when the file's tests finish.
const tempDirs = [];
const tempDir = prefix => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);

  return dir;
};
after(() => tempDirs.forEach(dir => fs.rmSync(dir, { recursive: true, force: true })));

const migrate = (source, filename = 'x.scss', skip) => migrateSource(source, { filename, skip });
const body = source => migrate(source).output.replace(/^@use "sass:color";\n(?:@use "sass:math";\n)?\n?/, '');

// Dart Sass is optional: `npm install --save-dev sass` turns on the compile checks at the end.
let sass = null;
try {
  const mod = await import('sass');
  sass = mod.compileString ? mod : mod.default;
} catch {
  sass = null;
}

describe('darken() / lighten() → color.adjust()', () => {
  test('darken negates the amount, lighten keeps it', () => {
    assert.strictEqual(body('a { b: darken($c, 10%); }'), 'a { b: color.to-gamut(color.adjust($c, $lightness: -10%), $method: clip); }');
    assert.strictEqual(body('a { b: lighten($c, 7.5%); }'), 'a { b: color.to-gamut(color.adjust($c, $lightness: 7.5%), $method: clip); }');
  });

  test('amounts', () => {
    assert.strictEqual(lightness('10', -1), '-10%', 'unitless numbers were percentages');
    assert.strictEqual(lightness('.5', 1), '.5%');
    assert.strictEqual(lightness('-5%', -1), '5%');
    assert.strictEqual(lightness('+5%', 1), '5%');
    assert.strictEqual(lightness('0', -1), '0%');
    assert.strictEqual(lightness('$x', -1), '-$x');
    assert.strictEqual(lightness('-$x', -1), '$x');
    assert.strictEqual(lightness('-$x', 1), '-$x');
    assert.strictEqual(lightness('$a + $b', -1), '-($a + $b)');
    assert.strictEqual(lightness('($a + $b)', -1), '-($a + $b)');
    assert.strictEqual(lightness('($a) + ($b)', -1), '-(($a) + ($b))');
    assert.strictEqual(lightness('math.div($a, 2)', -1), '-(math.div($a, 2))', '-math.div() would not parse');
    assert.strictEqual(lightness('percentage(.1)', -1), '-(percentage(.1))', '-percentage() is a CSS function');
    assert.strictEqual(lightness('vars.$amount', -1), '-(vars.$amount)');
  });

  test('nested calls', () => {
    const { output, fixes } = migrate('a { b: darken(lighten($c, 5%), 10%); }');

    assert.strictEqual(output.split('\n').pop(), 'a { b: color.to-gamut(color.adjust(color.to-gamut(color.adjust($c, $lightness: 5%), $method: clip), $lightness: -10%), $method: clip); }');
    assert.deepStrictEqual(fixes.map(f => f.from), ['', 'darken(lighten($c, 5%), 10%)', 'lighten($c, 5%)']);
  });

  test('keyword arguments, trailing comma and multi-line calls', () => {
    assert.strictEqual(body('a { b: darken($amount: 5%, $color: $c); }'), 'a { b: color.to-gamut(color.adjust($c, $lightness: -5%), $method: clip); }');
    assert.strictEqual(body('a { b: darken($c, $amount: 5%); }'), 'a { b: color.to-gamut(color.adjust($c, $lightness: -5%), $method: clip); }');
    assert.strictEqual(body('a { b: lighten($c, 5%,); }'), 'a { b: color.to-gamut(color.adjust($c, $lightness: 5%), $method: clip); }');
    assert.strictEqual(body('a { b: darken(\n  map-get($m, "x"),\n  10%\n); }'), 'a { b: color.to-gamut(color.adjust(map-get($m, "x"), $lightness: -10%), $method: clip); }');
  });

  test('arguments with strings, interpolation and comments', () => {
    assert.strictEqual(body('a { b: darken(map-get($m, "a,b"), 1%); }'), 'a { b: color.to-gamut(color.adjust(map-get($m, "a,b"), $lightness: -1%), $method: clip); }');
    assert.strictEqual(body('a { b: darken(#{$c}, /* x, y */ 1%); }'), 'a { b: color.to-gamut(color.adjust(#{$c}, $lightness: -(/* x, y */ 1%)), $method: clip); }');
  });

  test('converts calls inside string interpolation', () => {
    assert.strictEqual(
      body(`a { b: url("data:image/svg+xml,<svg fill='#{darken($c, 10%)}'/>"); }`),
      `a { b: url("data:image/svg+xml,<svg fill='#{color.to-gamut(color.adjust($c, $lightness: -10%), $method: clip)}'/>"); }`
    );
  });

  test('leaves alone what is not a Sass darken() call', () => {
    const source = [
      '// darken($a, 10%)',
      '/* lighten($a, 10%) */',
      'a { content: "darken($a, 1%)"; }',
      'a { b: my-darken($a, 1%); c: $darken; d: -darken(1); e: ns.darken(1); f: url(http://x/darken(1)); }',
      '@include darken($a, 1%);',
      '@mixin lighten($a) {}',
      'a { b: darken ($a, 1%); }'
    ].join('\n');
    const { output, fixes, reviews } = migrate(source);

    assert.strictEqual(output, source);
    assert.deepStrictEqual(fixes, []);
    assert.deepStrictEqual(reviews, []);
  });

  test('reports calls it cannot convert', () => {
    const { output, fixes, reviews } = migrate('a { b: darken($args...); c: darken($c); d: lighten($c, 1%, 2%); e: darken($c, $amt: 1%); }');

    assert.deepStrictEqual(fixes, []);
    assert.strictEqual(output, 'a { b: darken($args...); c: darken($c); d: lighten($c, 1%, 2%); e: darken($c, $amt: 1%); }');
    assert.deepStrictEqual(reviews.map(r => r.message), [
      'darken($args...): passes an argument list (...): convert it by hand',
      'darken($c): missing $amount',
      'lighten($c, 1%, 2%): 3 arguments: it takes $color and $amount',
      'darken($c, $amt: 1%): unknown argument $amt'
    ]);
  });

  test('a project function named darken() is left alone', () => {
    const own = migrate('@function darken($c, $a) { @return $c; }\na { b: darken($c, 1%); }');

    assert.deepStrictEqual(own.fixes, []);
    assert.match(own.reviews[0].message, /defines its own darken\(\)/);

    const elsewhere = migrate('a { b: darken($c, 1%); c: lighten($c, 1%); }', 'x.scss', new Set(['darken']));
    assert.deepStrictEqual(elsewhere.fixes.map(f => f.rule), ['@use', 'lighten']);
  });

  test('running twice changes nothing more', () => {
    const once = migrate('@use "sass:math";\na { b: darken($c, 10%); }').output;
    const twice = migrate(once);

    assert.strictEqual(twice.output, once);
    assert.deepStrictEqual(twice.fixes, []);
  });

  test('reports the original line of each call', () => {
    const { fixes } = migrate('// top\n\na {\n  b: darken($c, 1%);\n  c: lighten($c, 1%);\n}\n');

    assert.deepStrictEqual(fixes.map(f => [f.rule, f.line]), [['@use', 3], ['darken', 4], ['lighten', 5]]);
  });
});

describe('the other color-functions deprecations', () => {
  test('saturate() and desaturate() → $saturation', () => {
    assert.strictEqual(body('a { b: saturate($c, 10); d: desaturate($c, $d); }'), 'a { b: color.change($c, $saturation: math.clamp(0%, color.channel($c, "saturation", $space: hsl) + 10%, 100%)); d: color.change($c, $saturation: math.clamp(0%, color.channel($c, "saturation", $space: hsl) - $d, 100%)); }');
  });

  test('one-argument saturate() is the CSS filter and stays', () => {
    const { output, fixes, reviews } = migrate('a { filter: saturate(150%); b: saturate($amount); }');

    assert.strictEqual(output, 'a { filter: saturate(150%); b: saturate($amount); }');
    assert.deepStrictEqual([fixes, reviews], [[], []]);
  });

  test('adjust-hue() → $hue, with the amount as written', () => {
    assert.strictEqual(body('a { b: adjust-hue($c, 30deg); d: adjust_hue($c, $degrees: -15); }'), 'a { b: color.adjust($c, $hue: 30deg); d: color.adjust($c, $hue: -15); }');
  });

  test('opacify(), fade-in(), transparentize() and fade-out() → $alpha, unitless', () => {
    assert.strictEqual(
      body('a { b: opacify($c, .1); d: fade-in($c, 0.2); e: transparentize($c, .3); f: fade_out($c, $o); g: transparentize($color: $c, $amount: 1); }'),
      'a { b: color.adjust($c, $alpha: .1); d: color.adjust($c, $alpha: 0.2); e: color.adjust($c, $alpha: -.3); f: color.adjust($c, $alpha: -$o); g: color.adjust($c, $alpha: -1); }'
    );
    assert.strictEqual(alpha('0', -1), '0');
    assert.strictEqual(alpha('-.5', -1), '.5');
  });

  test('a % alpha amount is reported, not converted', () => {
    const { output, reviews } = migrate('a { b: transparentize($c, 50%); }');

    assert.strictEqual(output, 'a { b: transparentize($c, 50%); }');
    assert.match(reviews[0].message, /takes a number from 0 to 1 and color\.adjust\(\) reads \$alpha: 50% as 0\.5/);
  });

  test('red() and the other channel getters → color.channel(), rounded for red, green and blue', () => {
    assert.strictEqual(
      migrate('$r: red($c); $g: green($color: $c); $b: blue($c); $h: hue($c); $s: saturation($c); $l: lightness($c);').output,
      '@use "sass:color";\n@use "sass:math";\n\n$r: math.round(color.channel($c, "red", $space: rgb)); $g: math.round(color.channel($c, "green", $space: rgb)); $b: math.round(color.channel($c, "blue", $space: rgb)); $h: color.channel($c, "hue", $space: hsl); $s: color.channel($c, "saturation", $space: hsl); $l: color.channel($c, "lightness", $space: hsl);'
    );
    assert.strictEqual(body('a { b: rgba(red($c), green($c), blue($c), .5); color: red; }'), 'a { b: rgba(math.round(color.channel($c, "red", $space: rgb)), math.round(color.channel($c, "green", $space: rgb)), math.round(color.channel($c, "blue", $space: rgb)), .5); color: red; }');
    assert.strictEqual(migrate('$h: hue($c);').output, '@use "sass:color";\n\n$h: color.channel($c, "hue", $space: hsl);');
  });

  test('color.red() and the other module getters → color.channel()', () => {
    assert.strictEqual(
      migrate('@use "sass:color";\n$r: color.red($c) + color.whiteness($c) + color.blackness($c); $x: color.adjust($c, $hue: 1);').output,
      '@use "sass:color";\n@use "sass:math";\n$r: math.round(color.channel($c, "red", $space: rgb)) + color.channel($c, "whiteness", $space: hwb) + color.channel($c, "blackness", $space: hwb); $x: color.adjust($c, $hue: 1);'
    );
    assert.strictEqual(migrate('@use "sass:color" as c;\n$r: c.hue($c);').output, '@use "sass:color" as c;\n$r: c.channel($c, "hue", $space: hsl);');
    assert.strictEqual(migrate("@use 'sass:color' as *;\n$r: red($c);").output, "@use 'sass:color' as *;\n@use 'sass:math';\n$r: math.round(channel($c, \"red\", $space: rgb));");
  });

  test('reuses an existing @use "sass:math" and its namespace, or picks another when "math" is taken', () => {
    assert.strictEqual(migrate('@use "sass:math" as m;\n$r: red($c);').output, '@use "sass:math" as m;\n@use "sass:color";\n$r: m.round(color.channel($c, "red", $space: rgb));');
    assert.strictEqual(migrate('@use "sass:math" as *;\n$r: red($c);').output, '@use "sass:math" as *;\n@use "sass:color";\n$r: round(color.channel($c, "red", $space: rgb));');
    assert.strictEqual(
      migrate('@use "lib/math";\na { b: saturate($c, 5%); }').output,
      '@use "lib/math";\n@use "sass:color";\n@use "sass:math" as sass-math;\na { b: color.change($c, $saturation: sass-math.clamp(0%, color.channel($c, "saturation", $space: hsl) + 5%, 100%)); }'
    );
  });

  test('a namespaced getter from another module stays', () => {
    const source = '@use "theme/palette" as color;\n$r: color.red($c);';
    assert.deepStrictEqual(migrate(source).fixes, []);
    assert.strictEqual(migrate('$r: theme.red($c);').output, '$r: theme.red($c);');
  });

  test('a project function named red() is left alone', () => {
    const { output, reviews } = migrate('@function red($x) { @return $x; }\n$r: red($c); $g: green($c);');

    assert.strictEqual(output, '@use "sass:color";\n@use "sass:math";\n\n@function red($x) { @return $x; }\n$r: red($c); $g: math.round(color.channel($c, "green", $space: rgb));');
    assert.match(reviews[0].message, /defines its own red\(\)/);
  });
});

describe('@use "sass:color"', () => {
  test('added before the first rule', () => {
    assert.strictEqual(
      migrate('// Buttons\n$x: 1;\na { b: darken($c, 1%); }\n').output,
      '// Buttons\n@use "sass:color";\n\n$x: 1;\na { b: color.to-gamut(color.adjust($c, $lightness: -1%), $method: clip); }\n'
    );
  });

  test('added after the @use, @forward and @charset rules already at the top', () => {
    assert.strictEqual(
      migrate('@charset "UTF-8";\n@use "sass:math";\n@use "theme" with (\n  $a: 1\n);\n\n// Buttons\na { b: darken($c, 1%); }\n').output,
      '@charset "UTF-8";\n@use "sass:math";\n@use "theme" with (\n  $a: 1\n);\n@use "sass:color";\n\n// Buttons\na { b: color.to-gamut(color.adjust($c, $lightness: -1%), $method: clip); }\n'
    );
  });

  test('added before @import, which @use must precede', () => {
    assert.strictEqual(
      migrate("@import 'vars';\na { b: darken($c, 1%); }").output,
      "@use 'sass:color';\n\n@import 'vars';\na { b: color.to-gamut(color.adjust($c, $lightness: -1%), $method: clip); }"
    );
  });

  test('added above a @use whose configuration calls darken()', () => {
    assert.strictEqual(
      migrate('@use "theme" with ($x: darken(#fff, 10%));\na { b: lighten($c, 1%); }').output,
      '@use "sass:color";\n@use "theme" with ($x: color.to-gamut(color.adjust(#fff, $lightness: -10%), $method: clip));\na { b: color.to-gamut(color.adjust($c, $lightness: 1%), $method: clip); }'
    );
  });

  test('reuses an existing @use "sass:color" and its namespace', () => {
    assert.strictEqual(migrate('@use "sass:color";\na { b: darken($c, 1%); }').output, '@use "sass:color";\na { b: color.to-gamut(color.adjust($c, $lightness: -1%), $method: clip); }');
    assert.strictEqual(migrate('@use "sass:color" as c;\na { b: darken($c, 1%); }').output, '@use "sass:color" as c;\na { b: c.to-gamut(c.adjust($c, $lightness: -1%), $method: clip); }');
    assert.strictEqual(migrate("@use 'sass:color' as *;\na { b: darken($c, 1%); }").output, "@use 'sass:color' as *;\na { b: to-gamut(adjust($c, $lightness: -1%), $method: clip); }");
  });

  test('picks another namespace when "color" is taken', () => {
    assert.strictEqual(
      migrate('@use "abstracts/color";\na { b: darken($c, 1%); }').output,
      '@use "abstracts/color";\n@use "sass:color" as sass-color;\na { b: sass-color.to-gamut(sass-color.adjust($c, $lightness: -1%), $method: clip); }'
    );
  });

  test('not added when nothing was converted', () => {
    assert.strictEqual(migrate('a { b: darken($args...); }').output, 'a { b: darken($args...); }');
  });

  test('keeps CRLF line endings', () => {
    assert.strictEqual(
      migrate('$x: 1;\r\na { b: darken($c, 1%); }\r\n').output,
      '@use "sass:color";\r\n\r\n$x: 1;\r\na { b: color.to-gamut(color.adjust($c, $lightness: -1%), $method: clip); }\r\n'
    );
  });
});

describe('indented syntax and .vue files', () => {
  test('.sass: no semicolon, and multi-line comments are skipped', () => {
    const { output } = migrate('// note\n  still darken(a, 1%) the note\n.a\n  color: darken($c, 10%)\n  +darken(1)\n', 'x.sass');

    assert.strictEqual(output, '// note\n  still darken(a, 1%) the note\n@use "sass:color"\n\n.a\n  color: color.to-gamut(color.adjust($c, $lightness: -10%), $method: clip)\n  +darken(1)\n');
  });

  test('.vue: only scss and sass style blocks, each with its own @use', () => {
    const source = [
      '<template><div class="a" /></template>',
      '<style lang="scss" scoped>',
      '.a { color: darken($c, 10%); }',
      '</style>',
      '<style>',
      '.b { color: darken(red, 1%); }',
      '</style>',
      '<style lang="scss" src="./x.scss"></style>',
      "<style lang='sass'>",
      '.c',
      '  color: lighten($c, 3%)',
      '</style>',
      ''
    ].join('\n');
    const { output, fixes } = migrate(source, 'X.vue');

    assert.strictEqual(output, [
      '<template><div class="a" /></template>',
      '<style lang="scss" scoped>',
      '@use "sass:color";',
      '',
      '.a { color: color.to-gamut(color.adjust($c, $lightness: -10%), $method: clip); }',
      '</style>',
      '<style>',
      '.b { color: darken(red, 1%); }',
      '</style>',
      '<style lang="scss" src="./x.scss"></style>',
      "<style lang='sass'>",
      '@use "sass:color"',
      '',
      '.c',
      '  color: color.to-gamut(color.adjust($c, $lightness: 3%), $method: clip)',
      '</style>',
      ''
    ].join('\n'));
    assert.deepStrictEqual(fixes.map(f => [f.rule, f.line]), [['@use', 3], ['darken', 3], ['@use', 10], ['lighten', 11]]);
  });
});

describe('CLI', () => {
  const project = files => {
    const dir = tempDir('sass-colors-');
    Object.entries(files).forEach(([name, text]) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    });

    return dir;
  };

  test('dry run changes nothing; --write applies', () => {
    const dir = project({
      'package.json': '{}',
      'src/a.scss': 'a { b: darken($c, 10%); }\n',
      'src/B.vue': '<style lang="scss">\n.b { c: lighten($c, 1%); }\n</style>\n',
      'node_modules/x/y.scss': 'a { b: darken($c, 10%); }\n'
    });
    const lines = [];

    run([path.join(dir, 'src')], line => lines.push(line));
    assert.strictEqual(fs.readFileSync(path.join(dir, 'src/a.scss'), 'utf8'), 'a { b: darken($c, 10%); }\n');
    assert.match(lines.join('\n'), /Dry run: 2 call\(s\) in 2 file\(s\)/);

    run(['--write', dir], () => {});
    assert.strictEqual(fs.readFileSync(path.join(dir, 'src/a.scss'), 'utf8'), '@use "sass:color";\n\na { b: color.to-gamut(color.adjust($c, $lightness: -10%), $method: clip); }\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'src/B.vue'), 'utf8'), '<style lang="scss">\n@use "sass:color";\n\n.b { c: color.to-gamut(color.adjust($c, $lightness: 1%), $method: clip); }\n</style>\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'node_modules/x/y.scss'), 'utf8'), 'a { b: darken($c, 10%); }\n');
  });

  test('a darken() defined in one file is left alone in every file', () => {
    const dir = project({
      'src/_functions.scss': '@function darken($c, $a) { @return $c; }\n',
      'src/a.scss': 'a { b: darken($c, 10%); c: lighten($c, 1%); }\n'
    });
    run(['--write', dir], () => {});

    assert.strictEqual(fs.readFileSync(path.join(dir, 'src/a.scss'), 'utf8'), '@use "sass:color";\n\na { b: darken($c, 10%); c: color.to-gamut(color.adjust($c, $lightness: 1%), $method: clip); }\n');
  });

  test('warns when the build prepends @import to every style block', () => {
    const dir = project({
      'package.json': '{}',
      'vite.config.js': 'export default { css: { preprocessorOptions: { scss: { additionalData: `@import "@/styles/vars";` } } } };\n',
      'src/B.vue': '<style lang="scss">\n.b { c: darken($c, 1%); }\n</style>\n'
    });
    const lines = [];
    run([path.join(dir, 'src')], line => lines.push(line));

    assert.match(lines.join('\n'), /vite\.config\.js:1 {2}additionalData: `@import "@\/styles\/vars";`/);
    assert.match(lines.join('\n'), /Change the @import to @use "<same path>" as \*;/);
  });
});

describe('@import → @use: reading stylesheets', () => {
  test('top-level statements and nested @import rules', () => {
    const text = '// c\n@use "sass:math";\n$x: 1;\n@import "a", "b";\n.a { @import "nested"; b: c; }\n.d-#{$x} { e: f }\n@media print { @import "p" }\n';
    const { top, nested } = sassStatements(text, false);

    assert.deepStrictEqual(top.map(s => s.kind), ['use', 'variable', 'import', 'other', 'other', 'other']);
    assert.deepStrictEqual(nested.map(s => text.slice(s.start, s.end)), ['@import "nested";', '@import "p" ']);
  });

  test('indented syntax', () => {
    const text = '@import a\n$x: 1\n.a\n  @import b\n';
    const { top, nested } = sassStatements(text, true);

    assert.deepStrictEqual(top.map(s => s.kind), ['import', 'variable', 'other']);
    assert.deepStrictEqual(nested.map(s => text.slice(s.start, s.end)), ['@import b']);
  });

  test('the URLs a rule loads', () => {
    assert.deepStrictEqual(ruleLoads('@import "a", \'b\' screen, url(c.css);').loads, [
      { url: 'a', quote: '"', media: '' },
      { url: 'b', quote: "'", media: 'screen' },
      { url: 'url(c.css)', quote: '', media: '', css: true }
    ]);
    assert.deepStrictEqual(ruleLoads('@use "theme" as t with ($a: "x, y");').loads, [{ url: 'theme', quote: '"', media: '' }]);
  });
});

describe('@import → @use: .vue blocks and build config', () => {
  const app = (files = {}) => {
    const dir = tempDir('sass-imports-test-');
    const all = {
      'package.json': '{}',
      'src/styles/_variables.scss': '$primary: #123;\n',
      'src/styles/_mixins.scss': '@mixin m {}\n',
      'src/components/x.css': '',
      ...files
    };
    Object.entries(all).forEach(([name, text]) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    });

    return { dir, ctx: { root: dir, srcDir: path.join(dir, 'src'), nodeModules: path.join(dir, 'node_modules') } };
  };
  const convert = (block, lang = 'scss') => {
    const { dir, ctx } = app();
    const file = path.join(dir, 'src/components/X.vue');

    return convertVueImports(`<template><a /></template>\n<style lang="${lang}">\n${block}</style>\n`, file, ctx);
  };
  const blockOf = result => /<style[^>]*>\n([\s\S]*)<\/style>/.exec(result.output)[1];

  test('@import of app files at the top becomes @use "…" as *', () => {
    const result = convert('// tokens\n@import "@/styles/variables";\n@import \'../styles/mixins\', "~@/styles/variables";\n.a { color: $primary; }\n');

    assert.strictEqual(blockOf(result), '// tokens\n@use "@/styles/variables" as *;\n@use \'../styles/mixins\' as *;\n@use "~@/styles/variables" as *;\n.a { color: $primary; }\n');
    assert.deepStrictEqual(result.fixes.map(f => f.line), [4, 5]);
    assert.deepStrictEqual(result.reviews, []);
  });

  test('keeps package imports, and the app imports after them', () => {
    const result = convert('@import "~bootstrap/scss/functions";\n@import "@/styles/variables";\n');

    assert.strictEqual(blockOf(result), '@import "~bootstrap/scss/functions";\n@import "@/styles/variables";\n');
    assert.match(result.reviews[0].message, /Bootstrap 5 still build their Sass with @import/);
    assert.match(result.reviews[1].message, /comes after an @import of a package/);
  });

  test('keeps an @import after rules or variables, and nested ones', () => {
    const afterRule = convert('.a { b: c; }\n@import "@/styles/variables";\n');
    assert.match(afterRule.reviews[0].message, /comes after other rules/);

    const afterVariable = convert('$x: 1;\n@import "@/styles/variables";\n');
    assert.match(afterVariable.reviews[0].message, /use @use "…" with \(…\)/);

    const nested = convert('.dark { @import "@/styles/variables"; }\n');
    assert.match(nested.reviews[0].message, /@include meta\.load-css/);
    assert.deepStrictEqual([afterRule.fixes, afterVariable.fixes, nested.fixes], [[], [], []]);
  });

  test('plain CSS imports stay, and block @use after them', () => {
    const result = convert('@import "x.css";\n@import url(foo.css);\n@import "@/styles/variables";\n');

    assert.strictEqual(blockOf(result), '@import "x.css";\n@import url(foo.css);\n@import "@/styles/variables";\n');
    assert.match(result.reviews[0].message, /comes after a plain CSS @import/);
  });

  test('a file it cannot find stays', () => {
    const result = convert('@import "@/styles/nope";\n');
    assert.match(result.reviews[0].message, /can't find the file it loads/);
  });

  test('indented syntax', () => {
    assert.strictEqual(blockOf(convert('@import @/styles/variables\n.a\n  color: $primary\n', 'sass')), '@use "@/styles/variables" as *\n.a\n  color: $primary\n');
  });

  test('additionalData with only @/ imports becomes @use', () => {
    const { output, fixes, data } = convertConfigImports("export default { css: { preprocessorOptions: { scss: { additionalData: '@import \"@/styles/variables\"; @import \"@/styles/mixins\";' } } } };\n");

    assert.strictEqual(output, "export default { css: { preprocessorOptions: { scss: { additionalData: '@use \"@/styles/variables\" as *; @use \"@/styles/mixins\" as *;' } } } };\n");
    assert.strictEqual(fixes.length, 1);
    assert.deepStrictEqual(data, { before: '@import "@/styles/variables"; @import "@/styles/mixins";', after: '@use "@/styles/variables" as *; @use "@/styles/mixins" as *;' });
  });

  test('additionalData that loads a package, or is built in JavaScript, stays', () => {
    const bootstrap = convertConfigImports('const c = { additionalData: `@import "~bootstrap/scss/functions";\\n@import "@/styles/variables";` };');
    assert.strictEqual(bootstrap.fixes.length, 0);
    assert.match(bootstrap.reviews[0].message, /silenceDeprecations/);

    const built = convertConfigImports('const c = { additionalData: `@import "${dir}/vars";` };');
    assert.match(built.reviews[0].message, /built from JavaScript/);
  });
});

describe('@import → @use: --imports', () => {
  const project = files => {
    const dir = tempDir('sass-imports-run-');
    Object.entries(files).forEach(([name, text]) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    });

    return dir;
  };
  const files = () => ({
    'package.json': '{}',
    'vite.config.js': "export default { css: { preprocessorOptions: { scss: { additionalData: '@import \"@/styles/variables\";' } } } };\n",
    'src/styles/_variables.scss': '$primary: #123;\n',
    'src/styles/_buttons.scss': '.btn { color: $primary; }\n',
    'src/styles/main.scss': '@import "variables";\n@import "buttons";\n',
    'src/styles/print.scss': '@import "@/styles/variables";\n.p { color: $primary; }\n',
    'src/styles/vendor.scss': '@import "~bootstrap/scss/functions";\n@import "variables";\n',
    'src/components/Card.vue': '<template><a /></template>\n<style lang="scss" scoped>\n@import "@/styles/variables";\n.card { color: $primary; }\n</style>\n'
  });
  const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');

  // Stands in for sass-migrator: turns each @import in the entry files into @use … as *.
  const fakeMigrator = (calls, edit) => ({
    version: 'fake',
    run: (cwd, args) => {
      calls.push(args);
      args.filter(a => !a.startsWith('-') && a !== 'module').forEach(entry => {
        const file = path.join(cwd, entry);
        let text = fs.readFileSync(file, 'utf8').replace(/@import ("[^"]+");/g, '@use $1 as *;');
        if (edit) text = edit(entry, text);
        fs.writeFileSync(file, text);
      });

      return { status: 0, output: '' };
    }
  });
  // Stands in for Dart Sass: anything containing BROKEN fails to compile.
  const fakeSass = {
    info: 'dart-sass\t1.99.0',
    compile: file => {
      const text = fs.readFileSync(file, 'utf8');
      if (text.includes('BROKEN')) throw Object.assign(new Error('x'), { sassMessage: 'Undefined variable.' });
      return { css: 'same' };
    },
    compileString: text => {
      if (text.includes('BROKEN')) throw Object.assign(new Error('x'), { sassMessage: 'Undefined variable.' });
      return { css: 'same' };
    }
  };
  const clean = () => '';

  test('dry run: runs sass-migrator on a copy and changes nothing', () => {
    const dir = project(files());
    const calls = [];
    const lines = [];
    const code = run(['--imports', dir], line => lines.push(line), { migrator: fakeMigrator(calls), sass: fakeSass, git: clean });
    const out = lines.join('\n');

    assert.strictEqual(code, 0);
    assert.deepStrictEqual(calls, [['module', '--migrate-deps', 'src/styles/main.scss', 'src/styles/print.scss']]);
    assert.match(out, /skipped {2}src\/styles\/vendor\.scss {2}loads ~bootstrap\/scss\/functions from a package\. Left as it is/);
    assert.match(out, /migrated src\/styles\/main\.scss/);
    assert.match(out, /fix {8}3 {2}@import {8}@import "@\/styles\/variables"; {2}→ {2}@use "@\/styles\/variables" as \*;/);
    assert.match(out, /additionalData/);
    assert.match(out, /Compiled with Dart Sass 1\.99\.0 before and after: 4 of 4 give the same CSS/);
    assert.match(out, /Dry run: 4 change\(s\)/);
    assert.deepStrictEqual(Object.keys(files()).map(name => read(dir, name)), Object.values(files()));
  });

  test('--write applies, with @/ paths kept', () => {
    const dir = project(files());
    const code = run(['--imports', '--write', dir], () => {}, { migrator: fakeMigrator([]), sass: fakeSass, git: clean });

    assert.strictEqual(code, 0);
    assert.strictEqual(read(dir, 'src/styles/main.scss'), '@use "variables" as *;\n@use "buttons" as *;\n');
    assert.strictEqual(read(dir, 'src/styles/print.scss'), '@use "@/styles/variables" as *;\n.p { color: $primary; }\n');
    assert.strictEqual(read(dir, 'src/styles/vendor.scss'), files()['src/styles/vendor.scss']);
    assert.match(read(dir, 'src/components/Card.vue'), /<style lang="scss" scoped>\n@use "@\/styles\/variables" as \*;\n/);
    assert.match(read(dir, 'vite.config.js'), /additionalData: '@use "@\/styles\/variables" as \*;'/);
  });

  test('--include-packages hands package trees to sass-migrator and keeps ~ paths', () => {
    const dir = project(files());
    const calls = [];
    run(['--imports', '--write', '--include-packages', dir, '--', '--forward=all'], () => {}, { migrator: fakeMigrator(calls), sass: false, git: clean });

    assert.deepStrictEqual(calls[0], ['module', '--migrate-deps', `--load-path=${path.join(dir, 'node_modules')}`, '--forward=all', 'src/styles/main.scss', 'src/styles/print.scss', 'src/styles/vendor.scss']);
    assert.strictEqual(read(dir, 'src/styles/vendor.scss'), '@use "~bootstrap/scss/functions" as *;\n@use "variables" as *;\n');
  });

  test('refuses to write when a stylesheet stops compiling', () => {
    const dir = project(files());
    const lines = [];
    const breakMain = (entry, text) => (entry.endsWith('main.scss') ? `${text}BROKEN\n` : text);
    const code = run(['--imports', '--write', dir], line => lines.push(line), { migrator: fakeMigrator([], breakMain), sass: fakeSass, git: clean });

    assert.strictEqual(code, 1);
    assert.match(lines.join('\n'), /broken {4}src\/styles\/main\.scss: no longer compiles: Undefined variable\./);
    assert.match(lines.join('\n'), /Nothing was written: 1 stylesheet/);
    assert.strictEqual(read(dir, 'src/styles/main.scss'), files()['src/styles/main.scss']);

    run(['--imports', '--write', '--force', dir], () => {}, { migrator: fakeMigrator([], breakMain), sass: fakeSass, git: clean });
    assert.match(read(dir, 'src/styles/main.scss'), /BROKEN/);
  });

  test('refuses --write with uncommitted changes', () => {
    const dir = project(files());
    const lines = [];
    const code = run(['--imports', '--write', dir], line => lines.push(line), { migrator: fakeMigrator([]), sass: false, git: () => ' M src/a.scss\n' });

    assert.strictEqual(code, 1);
    assert.match(lines.join('\n'), /Commit or stash your changes first/);
  });

  test('stops when sass-migrator is missing or fails', () => {
    const dir = project(files());
    const missing = [];
    assert.strictEqual(run(['--imports', dir], line => missing.push(line), { migrator: false, sass: false, git: clean }), 1);
    assert.match(missing.join('\n'), /npm install --save-dev sass-migrator/);

    const failed = [];
    const failing = { version: 'fake', run: () => ({ status: 64, output: 'Error: Could not find Sass file at "x".\n' }) };
    assert.strictEqual(run(['--imports', '--write', dir], line => failed.push(line), { migrator: failing, sass: false, git: clean }), 1);
    assert.match(failed.join('\n'), /failed, so nothing was changed:\n {2}Error: Could not find Sass file/);
    assert.strictEqual(read(dir, 'src/styles/main.scss'), files()['src/styles/main.scss']);
  });

  test('sass-migrator gets LF line endings, and CRLF files get CRLF back', () => {
    const crlf = Object.fromEntries(Object.entries(files()).map(([name, text]) => [name, text.replace(/\n/g, '\r\n')]));
    const dir = project(crlf);
    const seen = [];
    const addLine = (entry, text) => {
      seen.push(text.includes('\r'));
      return `// migrated\n${text}`;
    };
    run(['--imports', '--write', dir], () => {}, { migrator: fakeMigrator([], addLine), sass: fakeSass, git: clean });

    assert.deepStrictEqual(seen, [false, false]);
    assert.strictEqual(read(dir, 'src/styles/main.scss'), '// migrated\r\n@use "variables" as *;\r\n@use "buttons" as *;\r\n');
  });

  test('the compile check puts additionalData in front of entry stylesheets, as the build does', () => {
    const dir = project(files());
    const compiled = [];
    const recording = { ...fakeSass, compileString: (text, options) => { compiled.push([text, options?.url && path.basename(fileURLToPath(options.url))]); return { css: 'same' }; } };
    run(['--imports', dir], () => {}, { migrator: fakeMigrator([]), sass: recording, git: clean });

    assert.ok(compiled.some(([text, file]) => file === 'main.scss' && text.startsWith('@import "@/styles/variables";\n@import "variables";')));
    assert.ok(compiled.some(([text, file]) => file === 'main.scss' && text.startsWith('@use "@/styles/variables" as *;\n@use "variables" as *;')));
  });
});

// sass-migrator and Dart Sass are optional: `npm install` in this repo turns these on.
const realTools = sass && fs.existsSync(new URL('../node_modules/sass-migrator/package.json', import.meta.url));

describe('@import → @use with the real sass-migrator and Dart Sass', { skip: !realTools && 'install sass and sass-migrator to run these' }, () => {
  // A Vite app with no node_modules of its own, so the script uses this repo's copies. CRLF line endings,
  // as a Windows checkout has them.
  const app = extra => {
    const dir = tempDir('sass-imports-real-');
    const all = {
      'package.json': '{ "name": "app" }',
      'vite.config.js': 'export default { css: { preprocessorOptions: { scss: { additionalData: `@import "@/styles/variables";` } } } };\n',
      'src/styles/_variables.scss': '$primary: #007bff !default;\n$spacer: 1rem !default;\n$radius: .25rem;\n\n@function rem($px) {\n  @return calc($px / 16px * 1rem);\n}\n',
      'src/styles/_mixins.scss': '@mixin card($pad: $spacer) {\n  padding: $pad;\n  border-radius: $radius;\n  color: $primary;\n}\n',
      'src/styles/components/_buttons.scss': '.btn {\n  background: $primary;\n  margin: rem(8px);\n  @include card;\n}\n',
      'src/styles/main.scss': '@import "variables";\n@import "mixins";\n@import "components/buttons";\n\n.app {\n  @include card(2 * $spacer);\n}\n',
      'src/App.vue': '<template><div /></template>\n\n<style lang="scss">\n@import "@/styles/variables";\n@import "@/styles/mixins";\n\n.a {\n  @include card;\n}\n</style>\n',
      'src/Plain.vue': '<template><p /></template>\n\n<style lang="scss" scoped>\n.p { margin: $spacer; }\n</style>\n',
      ...extra
    };
    Object.entries(all).forEach(([name, text]) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text.replace(/\n/g, '\r\n'));
    });

    return dir;
  };
  const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');

  test('migrates the stylesheets, .vue blocks and additionalData, and the CSS stays the same', () => {
    const dir = app();
    const lines = [];
    const code = run(['--imports', '--write', dir], line => lines.push(line), { git: () => '' });
    const out = lines.join('\n');

    assert.strictEqual(code, 0, out);
    assert.match(out, /Compiled with Dart Sass [\d.]+ \(this script's copy: the app has none installed\) before and after: 3 of 3 give the same CSS/);
    assert.strictEqual(read(dir, 'src/styles/_mixins.scss'), '@use "variables";\r\n\r\n@mixin card($pad: variables.$spacer) {\r\n  padding: $pad;\r\n  border-radius: variables.$radius;\r\n  color: variables.$primary;\r\n}\r\n');
    assert.strictEqual(read(dir, 'src/styles/main.scss'), '@use "variables";\r\n@use "mixins";\r\n@use "components/buttons";\r\n\r\n.app {\r\n  @include mixins.card(2 * variables.$spacer);\r\n}\r\n');
    assert.match(read(dir, 'src/styles/components/_buttons.scss'), /^@use "\.\.\/mixins";\r\n@use "\.\.\/variables";\r\n/);
    assert.match(read(dir, 'src/App.vue'), /@use "@\/styles\/variables" as \*;\r\n@use "@\/styles\/mixins" as \*;/);
    assert.match(read(dir, 'vite.config.js'), /additionalData: `@use "@\/styles\/variables" as \*;`/);
  });

  test('refuses when additionalData loads a module an entry stylesheet configures', () => {
    const theme = '$spacer: 2rem;\n$primary: #6f42c1;\n@import "variables";\n@import "mixins";\n\n.theme {\n  @include card;\n}\n';
    const dir = app({ 'src/styles/theme.scss': theme });
    const lines = [];
    const code = run(['--imports', '--write', dir], line => lines.push(line), { git: () => '' });
    const out = lines.join('\n');

    assert.strictEqual(code, 1, out);
    assert.match(out, /broken {4}src\/styles\/theme\.scss: no longer compiles: This module was already loaded, so it can't be configured using "with"\. \(src\/styles\/theme\.scss:1\)/);
    assert.match(out, /@forward "<module>" with \(\.\.\.\) and/);
    assert.strictEqual(read(dir, 'src/styles/theme.scss'), theme.replace(/\n/g, '\r\n'));
  });
});

describe('Dart Sass', { skip: !sass && 'install sass to run these' }, () => {
  const compile = (source, syntax = 'scss') => {
    const warnings = [];
    const warn = (message, { deprecationType }) => warnings.push(`${deprecationType?.id}: ${message.split('\n')[0]}`);
    const css = sass.compileString(source, { syntax, logger: { warn } }).css;

    return { css, warnings };
  };

  // Colors whose results go past black, white, 0% or 100% saturation, which the old functions
  // clamped, and colors with fractional channels, which red(), green() and blue() rounded.
  const COLORS = '#333, #007bff, #f8f9fa, #000, #fff, rgba(0, 123, 255, .5), hsl(200, 50%, 95%), red, rgb(10.4, 84.15, 159.88), hsla(300, 80%, 2%, .3), hsl(120, 100%, 99%)';

  test('the converted file compiles to the same CSS with no deprecation warnings', () => {
    const source = `@use "sass:map";
@use "sass:math";
@use "sass:color";
$amount: 12%;
$colors: ${COLORS};
$theme: (primary: darken(#007bff, 10%), light: lighten(#343a40, 60));
@each $c in $colors {
  @each $a in 0%, 7.5%, 10, 50%, 100% {
    .x {
      a: darken($c, $a);
      b: lighten($c, $a);
      c: darken(lighten($c, 5%), $a);
      d: darken($color: $c, $amount: math.div($amount, 2));
      e: lighten($c, $amount);
      f: darken($c, $amount + 1%);
      g: url("data:image/svg+xml,fill='#{darken($c, 10%)}'");
      h: saturate($c, $a);
      i: desaturate($c, $a);
    }
  }
  .hue { a: adjust-hue($c, 30deg); b: adjust-hue($c, -45); c: adjust-hue($c, 400deg); }
  @each $o in 0, .1, .5, 1 {
    .o { a: opacify($c, $o); b: fade-in($c, $o); c: transparentize($c, $o); d: fade-out($c, $o); }
  }
  .ch { r: red($c); g: green($c); b: blue($c); h: hue($c); s: saturation($c); l: lightness($c); }
  .m { r: color.red($c); w: color.whiteness($c); k: color.blackness($c); }
}
.t { a: map.get($theme, primary); b: map.get($theme, light); filter: saturate(150%); }
`;
    const migrated = migrate(source).output;
    const before = compile(source);
    const after = compile(migrated);

    assert.strictEqual(after.css, before.css);
    // Only the unitless 10 in the loop, which color.adjust() wants written as 10%.
    assert.deepStrictEqual([...new Set(after.warnings)].sort(), [
      'function-units: $lightness: Passing a number without unit % (-10) is deprecated.',
      'function-units: $lightness: Passing a number without unit % (10) is deprecated.'
    ]);
  });

  test('the @use "sass:color" and "sass:math" rules it adds compile', () => {
    const source = `$colors: ${COLORS};
$yiq-threshold: 150;
@function contrast($c) {
  $yiq: (red($c) * 299 + green($c) * 587 + blue($c) * 114) * .001;
  @if $yiq >= $yiq-threshold { @return #000; }
  @return #fff;
}
@each $c in $colors {
  .x { a: contrast($c); b: saturate(darken($c, 40%), 30%); c: desaturate($c, 60%); d: rgba(red($c), green($c), blue($c), .5); }
}
`;
    const { output } = migrate(source);
    const before = compile(source);
    const after = compile(output);

    assert.match(output, /^@use "sass:color";\n@use "sass:math";\n\n\$colors/);
    assert.strictEqual(after.css, before.css);
    assert.deepStrictEqual(after.warnings, []);
  });

  test('indented syntax compiles', () => {
    const source = '.a\n  color: darken(#007bff, 10%)\n  background: lighten(#333, 20%)\n';
    assert.strictEqual(compile(migrate(source, 'x.sass').output, 'indented').css, compile(source, 'indented').css);
  });
});
