import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { migrateSource, lightness, run } from '../migrate-sass-colors.mjs';

const migrate = (source, filename = 'x.scss', skip) => migrateSource(source, { filename, skip });
const body = source => migrate(source).output.replace(/^@use "sass:color";\n\n?/, '');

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
    assert.strictEqual(body('a { b: darken($c, 10%); }'), 'a { b: color.adjust($c, $lightness: -10%); }');
    assert.strictEqual(body('a { b: lighten($c, 7.5%); }'), 'a { b: color.adjust($c, $lightness: 7.5%); }');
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

    assert.strictEqual(output.split('\n').pop(), 'a { b: color.adjust(color.adjust($c, $lightness: 5%), $lightness: -10%); }');
    assert.deepStrictEqual(fixes.map(f => f.from), ['', 'darken(lighten($c, 5%), 10%)', 'lighten($c, 5%)']);
  });

  test('keyword arguments, trailing comma and multi-line calls', () => {
    assert.strictEqual(body('a { b: darken($amount: 5%, $color: $c); }'), 'a { b: color.adjust($c, $lightness: -5%); }');
    assert.strictEqual(body('a { b: darken($c, $amount: 5%); }'), 'a { b: color.adjust($c, $lightness: -5%); }');
    assert.strictEqual(body('a { b: lighten($c, 5%,); }'), 'a { b: color.adjust($c, $lightness: 5%); }');
    assert.strictEqual(body('a { b: darken(\n  map-get($m, "x"),\n  10%\n); }'), 'a { b: color.adjust(map-get($m, "x"), $lightness: -10%); }');
  });

  test('arguments with strings, interpolation and comments', () => {
    assert.strictEqual(body('a { b: darken(map-get($m, "a,b"), 1%); }'), 'a { b: color.adjust(map-get($m, "a,b"), $lightness: -1%); }');
    assert.strictEqual(body('a { b: darken(#{$c}, /* x, y */ 1%); }'), 'a { b: color.adjust(#{$c}, $lightness: -(/* x, y */ 1%)); }');
  });

  test('converts calls inside string interpolation', () => {
    assert.strictEqual(
      body(`a { b: url("data:image/svg+xml,<svg fill='#{darken($c, 10%)}'/>"); }`),
      `a { b: url("data:image/svg+xml,<svg fill='#{color.adjust($c, $lightness: -10%)}'/>"); }`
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
      'darken($args...): passes an argument list (...): rewrite it as color.adjust() by hand',
      'darken($c): needs both a color and an amount',
      'lighten($c, 1%, 2%): 3 arguments: it takes a color and an amount',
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

describe('@use "sass:color"', () => {
  test('added before the first rule', () => {
    assert.strictEqual(
      migrate('// Buttons\n$x: 1;\na { b: darken($c, 1%); }\n').output,
      '// Buttons\n@use "sass:color";\n\n$x: 1;\na { b: color.adjust($c, $lightness: -1%); }\n'
    );
  });

  test('added after the @use, @forward and @charset rules already at the top', () => {
    assert.strictEqual(
      migrate('@charset "UTF-8";\n@use "sass:math";\n@use "theme" with (\n  $a: 1\n);\n\n// Buttons\na { b: darken($c, 1%); }\n').output,
      '@charset "UTF-8";\n@use "sass:math";\n@use "theme" with (\n  $a: 1\n);\n@use "sass:color";\n\n// Buttons\na { b: color.adjust($c, $lightness: -1%); }\n'
    );
  });

  test('added before @import, which @use must precede', () => {
    assert.strictEqual(
      migrate("@import 'vars';\na { b: darken($c, 1%); }").output,
      "@use 'sass:color';\n\n@import 'vars';\na { b: color.adjust($c, $lightness: -1%); }"
    );
  });

  test('added above a @use whose configuration calls darken()', () => {
    assert.strictEqual(
      migrate('@use "theme" with ($x: darken(#fff, 10%));\na { b: lighten($c, 1%); }').output,
      '@use "sass:color";\n@use "theme" with ($x: color.adjust(#fff, $lightness: -10%));\na { b: color.adjust($c, $lightness: 1%); }'
    );
  });

  test('reuses an existing @use "sass:color" and its namespace', () => {
    assert.strictEqual(migrate('@use "sass:color";\na { b: darken($c, 1%); }').output, '@use "sass:color";\na { b: color.adjust($c, $lightness: -1%); }');
    assert.strictEqual(migrate('@use "sass:color" as c;\na { b: darken($c, 1%); }').output, '@use "sass:color" as c;\na { b: c.adjust($c, $lightness: -1%); }');
    assert.strictEqual(migrate("@use 'sass:color' as *;\na { b: darken($c, 1%); }").output, "@use 'sass:color' as *;\na { b: adjust($c, $lightness: -1%); }");
  });

  test('picks another namespace when "color" is taken', () => {
    assert.strictEqual(
      migrate('@use "abstracts/color";\na { b: darken($c, 1%); }').output,
      '@use "abstracts/color";\n@use "sass:color" as sass-color;\na { b: sass-color.adjust($c, $lightness: -1%); }'
    );
  });

  test('not added when nothing was converted', () => {
    assert.strictEqual(migrate('a { b: darken($args...); }').output, 'a { b: darken($args...); }');
  });

  test('keeps CRLF line endings', () => {
    assert.strictEqual(
      migrate('$x: 1;\r\na { b: darken($c, 1%); }\r\n').output,
      '@use "sass:color";\r\n\r\n$x: 1;\r\na { b: color.adjust($c, $lightness: -1%); }\r\n'
    );
  });
});

describe('indented syntax and .vue files', () => {
  test('.sass: no semicolon, and multi-line comments are skipped', () => {
    const { output } = migrate('// note\n  still darken(a, 1%) the note\n.a\n  color: darken($c, 10%)\n  +darken(1)\n', 'x.sass');

    assert.strictEqual(output, '// note\n  still darken(a, 1%) the note\n@use "sass:color"\n\n.a\n  color: color.adjust($c, $lightness: -10%)\n  +darken(1)\n');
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
      '.a { color: color.adjust($c, $lightness: -10%); }',
      '</style>',
      '<style>',
      '.b { color: darken(red, 1%); }',
      '</style>',
      '<style lang="scss" src="./x.scss"></style>',
      "<style lang='sass'>",
      '@use "sass:color"',
      '',
      '.c',
      '  color: color.adjust($c, $lightness: 3%)',
      '</style>',
      ''
    ].join('\n'));
    assert.deepStrictEqual(fixes.map(f => [f.rule, f.line]), [['@use', 3], ['darken', 3], ['@use', 10], ['lighten', 11]]);
  });
});

describe('CLI', () => {
  const project = files => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sass-colors-'));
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
    assert.strictEqual(fs.readFileSync(path.join(dir, 'src/a.scss'), 'utf8'), '@use "sass:color";\n\na { b: color.adjust($c, $lightness: -10%); }\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'src/B.vue'), 'utf8'), '<style lang="scss">\n@use "sass:color";\n\n.b { c: color.adjust($c, $lightness: 1%); }\n</style>\n');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'node_modules/x/y.scss'), 'utf8'), 'a { b: darken($c, 10%); }\n');
  });

  test('a darken() defined in one file is left alone in every file', () => {
    const dir = project({
      'src/_functions.scss': '@function darken($c, $a) { @return $c; }\n',
      'src/a.scss': 'a { b: darken($c, 10%); c: lighten($c, 1%); }\n'
    });
    run(['--write', dir], () => {});

    assert.strictEqual(fs.readFileSync(path.join(dir, 'src/a.scss'), 'utf8'), '@use "sass:color";\n\na { b: darken($c, 10%); c: color.adjust($c, $lightness: 1%); }\n');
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

describe('Dart Sass', { skip: !sass && 'install sass to run these' }, () => {
  const compile = (source, syntax = 'scss') => {
    const warnings = [];
    const css = sass.compileString(source, { syntax, logger: { warn: message => warnings.push(message.split('\n')[0]) } }).css;

    return { css, warnings };
  };

  test('the converted file compiles to the same CSS with no deprecation warnings', () => {
    const source = `@use "sass:math";
$amount: 12%;
$colors: #333, #007bff, #f8f9fa, #000, #fff, rgba(0, 123, 255, .5), hsl(200, 50%, 95%), red;
$theme: (primary: darken(#007bff, 10%), light: lighten(#343a40, 60));
@each $c in $colors {
  @each $a in 0%, 7.5%, 10, 50%, 100% {
    .x {
      a: darken($c, $a);
      b: lighten($c, $a);
      c: darken(lighten($c, 5%), $a);
      d: darken($color: $c, $amount: math.div($amount, 2));
      e: lighten($c, -$amount);
      f: darken($c, $amount + 1%);
      g: url("data:image/svg+xml,fill='#{darken($c, 10%)}'");
    }
  }
}
.t { a: map-get($theme, primary); b: map-get($theme, light); }
`;
    const migrated = migrate(source).output;
    const before = compile(source);
    const after = compile(migrated);

    assert.strictEqual(after.css, before.css);
    assert.deepStrictEqual(after.warnings.filter(w => !/map-get/.test(w)), []);
  });

  test('indented syntax compiles', () => {
    const source = '.a\n  color: darken(#007bff, 10%)\n  background: lighten(#333, 20%)\n';
    assert.strictEqual(compile(migrate(source, 'x.sass').output, 'indented').css, compile(source, 'indented').css);
  });
});
