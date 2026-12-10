import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { compile } from '@vue/compiler-dom';
import { migrateSource, mapClassToken } from '../bs5-migrate.mjs';

// The migrated template must be valid for the Vue 3 compiler.
const compileErrors = template => {
  const errors = [];
  compile(template, { onError: e => errors.push(e.message), onWarn: () => {} });

  return errors;
};

const migrate = (source, filename = 'x.vue', projectMixins) => migrateSource(source, { filename, projectMixins });
const html = source => migrate(source, 'x.html').output;
const scss = source => migrate(source, 'x.scss').output;
const messages = (source, filename) => migrate(source, filename).flags.map(f => f.msg);

describe('class renames that depend on the element', () => {
  test('.form-control on a <select> becomes .form-select, with its size', () => {
    assert.strictEqual(html('<select class="form-control form-control-sm" v-model="x"></select>'), '<select class="form-select form-select-sm" v-model="x"></select>');
    assert.strictEqual(html('<select class="custom-select form-control"></select>'), '<select class="form-select"></select>');
    assert.strictEqual(html('<input class="form-control">'), '<input class="form-control">');
    assert.strictEqual(html('<Select class="form-control"></Select>'), '<Select class="form-control"></Select>', 'a component named Select is not a <select>');
  });

  test('plain labels get .form-label, which keeps Bootstrap 4\'s bottom margin', () => {
    assert.strictEqual(html('<label for="a">Name</label>'), '<label for="a" class="form-label">Name</label>');
    assert.strictEqual(html('<label class="font-weight-bold">Name</label>'), '<label class="form-label fw-bold">Name</label>');
    for (const cls of ['form-check-label', 'custom-control-label', 'col-sm-2 col-form-label', 'sr-only', 'mb-0', 'btn btn-primary', 'input-group-text']) {
      assert.strictEqual(html(`<label class="${cls}">x</label>`).includes('"form-label'), false, cls);
    }
    assert.strictEqual(html('<label :class="cls">x</label>'), '<label :class="cls">x</label>', 'a bound class is left alone');
  });

  test('.form-text on an inline element gets d-block', () => {
    assert.strictEqual(html('<small class="form-text text-muted">Help</small>'), '<small class="form-text text-body-secondary d-block">Help</small>');
    assert.strictEqual(html('<div class="form-text">Help</div>'), '<div class="form-text">Help</div>');
    assert.strictEqual(html('<small class="form-text d-inline">Help</small>'), '<small class="form-text d-inline">Help</small>');
  });

  test('.text-{variant} on links becomes .link-{variant}', () => {
    assert.strictEqual(html('<a href="#" class="text-danger small">x</a>'), '<a href="#" class="link-danger small">x</a>');
    assert.strictEqual(html('<router-link to="/" class="text-primary">x</router-link>'), '<router-link to="/" class="link-primary">x</router-link>');
    assert.strictEqual(html('<a class="btn text-primary">x</a>'), '<a class="btn text-primary">x</a>');
    assert.strictEqual(html('<span class="text-primary">x</span>'), '<span class="text-primary">x</span>');
    assert.strictEqual(html('<a class="text-muted">x</a>'), '<a class="text-body-secondary">x</a>');
  });
});

describe('class renames and flags', () => {
  test('.sr-only.sr-only-focusable becomes .visually-hidden-focusable alone', () => {
    assert.strictEqual(html('<a class="sr-only sr-only-focusable" href="#main">Skip</a>'), '<a class="visually-hidden-focusable" href="#main">Skip</a>');
    assert.strictEqual(html('<span class="sr-only">x</span>'), '<span class="visually-hidden">x</span>');
  });

  test('tooltip and popover placement classes', () => {
    assert.deepStrictEqual(['bs-tooltip-left', 'bs-popover-right', 'bs-tooltip-top'].map(c => mapClassToken(c)?.to), ['bs-tooltip-start', 'bs-popover-end', undefined]);
  });

  test('order-6 to order-12 and negative margins are flagged and kept', () => {
    const { output, flags } = migrate('<div class="order-md-7 mt-n2 order-3 ml-n1">x</div>', 'x.html');

    assert.strictEqual(output, '<div class="order-md-7 mt-n2 order-3 ms-n1">x</div>');
    assert.deepStrictEqual(flags.map(f => f.msg.split(':')[0]), [
      '.order-md-7 is gone in Bootstrap 5, which only has order-0 to order-5, order-first and order-last',
      '.mt-n2',
      '.ms-n1',
    ]);
  });

  test('data-toggle="buttons" is flagged and not renamed; other data-* attributes are', () => {
    const { output, flags } = migrate('<div class="btn-group" data-toggle="buttons"><button data-toggle="button" class="btn">x</button></div>', 'x.html');

    assert.strictEqual(output, '<div class="btn-group" data-toggle="buttons"><button data-bs-toggle="button" class="btn">x</button></div>');
    assert.match(flags[0].msg, /^data-toggle="buttons": Bootstrap 5 has no buttons plugin/);
  });
});

describe('navbars without a container', () => {
  const navbar = inner => messages(`<nav class="navbar navbar-light">${inner}</nav>`, 'x.html').filter(m => m.startsWith('.navbar'));

  test('flags content that is not wrapped in a container', () => {
    assert.strictEqual(navbar('\n  <a class="navbar-brand" href="#">Brand</a>\n').length, 1);
    assert.strictEqual(navbar('Brand').length, 1);
  });

  test('accepts containers, and gives components and <template> the benefit of the doubt', () => {
    for (const inner of ['<div class="container-fluid"><a class="navbar-brand">B</a></div>', '<!-- c -->\n<div class="container-lg">x</div>', '<b-container fluid>x</b-container>', '<my-content></my-content>', '<template v-if="x"><a>B</a></template>', '<div :class="wrap">x</div>', '']) {
      assert.deepStrictEqual(navbar(inner), [], inner);
    }
  });
});

describe('templates still compile', () => {
  test('a form, a navbar and links', () => {
    const { output } = migrate(`<template>
  <div>
    <nav class="navbar"><div class="container"><a class="navbar-brand text-primary" href="#">B</a></div></nav>
    <form>
      <div class="form-group">
        <label for="e">Email</label>
        <input id="e" class="form-control">
        <small class="form-text text-muted">Help</small>
      </div>
      <select class="form-control"><option>a</option></select>
      <a class="sr-only sr-only-focusable" href="#m">Skip</a>
    </form>
  </div>
</template>`);
    const template = output.replace(/^<template>|<\/template>$/g, '');

    assert.match(template, /<label for="e" class="form-label">/);
    assert.deepStrictEqual(compileErrors(template), []);
  });
});

describe('CSS selectors', () => {
  test('renames classes in compound selectors, not file names or numbers', () => {
    assert.strictEqual(scss('a.text-right, .btn.close:hover { background: url(img/close.png) no-repeat .5rem; }'), 'a.text-end, .btn.btn-close:hover { background: url(img/close.png) no-repeat .5rem; }');
    assert.strictEqual(scss('@import "theme.close";\n.x { @extend .float-left; }'), '@import "theme.close";\n.x { @extend .float-start; }');
  });

  test('.close is renamed with a note about its background image', () => {
    assert.match(messages('.close { color: red; }', 'x.css')[0], /^Selector \.close → \.btn-close: \.btn-close draws an SVG background image/);
  });

  test('.custom-control-label::before / ::after rules are left as they are and flagged', () => {
    const css = `.custom-control-input:checked ~ .custom-control-label::before { background: red; }
.custom-switch .custom-control-label:after { left: 0; }
.custom-control-label { cursor: pointer; }
.custom-control-label {
  font-weight: 700;
  &:hover::before { border-color: red; }
}`;
    const { output, flags } = migrate(css, 'x.scss');

    assert.strictEqual(output, css.replace('.custom-control-label { cursor', '.form-check-label { cursor'));
    assert.deepStrictEqual(flags.map(f => f.line), [1, 2, 4]);
    assert.match(flags[0].msg, /draws checkboxes, radios and switches on \.form-check-input itself/);
  });

  test('tooltip and popover arrows, Popper 2 placement attributes', () => {
    assert.strictEqual(scss('.tooltip .arrow::before { a: b; }'), '.tooltip .tooltip-arrow::before { a: b; }');
    assert.strictEqual(scss('.bs-popover-auto[x-placement^="top"] > .arrow { a: b; }'), '.bs-popover-auto[data-popper-placement^="top"] > .popover-arrow { a: b; }');
    assert.strictEqual(scss('.popover {\n  .arrow { a: b; }\n}'), '.popover {\n  .popover-arrow { a: b; }\n}');
    assert.strictEqual(scss('.bs-tooltip-left .arrow { a: b; }'), '.bs-tooltip-start .tooltip-arrow { a: b; }');
    assert.strictEqual(scss('.slider .arrow { a: b; }'), '.slider .arrow { a: b; }', 'your own .arrow stays');
  });

  test('select.form-control', () => {
    assert.strictEqual(scss('select.form-control-lg { a: b; }'), 'select.form-select-lg { a: b; }');
  });
});

describe('Sass variables', () => {
  test('renamed variables', () => {
    assert.strictEqual(scss('$yiq-text-dark: #111;\n$label-margin-bottom: .25rem;\n.a { margin: $label-margin-bottom; }'), '$color-contrast-dark: #111;\n$form-label-margin-bottom: .25rem;\n.a { margin: $form-label-margin-bottom; }');
    assert.strictEqual(scss('$enable-responsive-font-sizes: true;'), '$enable-rfs: true;');
  });

  test('removed variables are flagged; similar names are not', () => {
    const flags = messages('$close-color: red;\n$custom-select-bg: #fff;\n$my-close-color: red;\n$yiq-contrasted-threshold: 150;\n.a { color: $text-muted; }', 'x.scss');

    assert.deepStrictEqual(flags.map(m => m.split(' ')[0]), ['$close-color', '$custom-select-bg', '$yiq-contrasted-threshold', '$text-muted']);
    assert.match(flags[2], /\$min-contrast-ratio/);
  });

  test('map overrides that no longer merge with the defaults', () => {
    const flags = source => messages(source, 'x.scss');

    assert.match(flags('$theme-colors: ("brand": #123);')[0], /^\$theme-colors: Bootstrap 4 merged this with its defaults/);
    assert.deepStrictEqual(flags('$theme-colors: map-merge($theme-colors, ("brand": #123));'), []);
    assert.match(flags('$grid-breakpoints: (xs: 0, sm: 576px, md: 768px, lg: 992px, xl: 1200px);')[0], /^\$grid-breakpoints has no xxl/);
    assert.deepStrictEqual(flags('$grid-breakpoints: (xs: 0, sm: 576px, md: 768px, lg: 992px, xl: 1200px, xxl: 1400px);'), []);
  });
});

describe('Sass mixins and functions', () => {
  test('hover mixins become selectors', () => {
    assert.strictEqual(scss('.a { @include hover-focus { color: red; } @include hover() { x: y; } }'), '.a { &:hover, &:focus { color: red; } &:hover { x: y; } }');
    assert.strictEqual(migrate('.a\n  +plain-hover-focus\n    color: red\n', 'x.sass').output, '.a\n  &, &:hover, &:focus\n    color: red\n');
  });

  test('mixins the project defines itself are left alone', () => {
    const source = '.a { @include hover { x: y; } @include size(2px); }';

    assert.strictEqual(migrate(source, 'x.scss', ['hover', 'size']).output, source);
    assert.deepStrictEqual(migrate(source, 'x.scss', ['hover', 'size']).flags, []);
  });

  test('sr-only next to sr-only-focusable becomes visually-hidden-focusable alone', () => {
    assert.strictEqual(scss('.skip { @include sr-only; @include sr-only-focusable; }'), '.skip { @include visually-hidden-focusable; }');
    assert.strictEqual(scss('.skip {\n  @include sr-only-focusable;\n  @include sr-only();\n}'), '.skip {\n  @include visually-hidden-focusable;\n}');
    assert.strictEqual(scss('.hide { @include sr-only; }'), '.hide { @include visually-hidden; }');
  });

  test('renamed mixins and caret directions', () => {
    assert.strictEqual(scss('.a { @include border-top-left-radius(2px); @include caret(right); @include responsive-font-size(2rem); }'), '.a { @include border-top-start-radius(2px); @include caret(end); @include font-size(2rem); }');
    assert.strictEqual(scss('.a { border-top-left-radius: 2px; }'), '.a { border-top-left-radius: 2px; }', 'the CSS property stays');
  });

  test('removed and deprecated mixins are flagged', () => {
    const flags = messages('.a { @include float-left; @include list-group-item-variant(primary, red, blue); @include button-variant(red, red, blue); @include button-variant(red, red, $hover-background: blue); }', 'x.scss');

    assert.deepStrictEqual(flags.map(m => m.split(':')[0]), ['@include float-left', '@include list-group-item-variant', 'button-variant()']);
  });

  test('breakpoints: only(xl) has no upper bound, breakpoint-max() shifts like media-breakpoint-down()', () => {
    assert.strictEqual(scss('@include media-breakpoint-only(xl) { a { b: c } }'), '@include media-breakpoint-up(xl) { a { b: c } }');
    assert.strictEqual(scss('@include media-breakpoint-only(lg) { a { b: c } }'), '@include media-breakpoint-only(lg) { a { b: c } }');
    assert.strictEqual(scss('.a { width: breakpoint-max(md); }'), '.a { width: breakpoint-max(lg); }');
    assert.match(messages('.a { width: breakpoint-max(xl); }', 'x.scss')[0], /^breakpoint-max\(xl…\): in Bootstrap 4 this had no upper bound/);
  });

  test('Sass\'s own scale-color() is not Bootstrap\'s and stays', () => {
    assert.strictEqual(scss('.a { color: scale-color($c, $lightness: 10%); }'), '.a { color: scale-color($c, $lightness: 10%); }');
  });
});

describe('partial Bootstrap builds', () => {
  test('adds variables-dark and maps between variables and the rest', () => {
    const source = `@import "~bootstrap/scss/functions";
@import "~bootstrap/scss/variables"; // core
$theme-colors: map-merge($theme-colors, ("brand": #123));
@import "~bootstrap/scss/mixins";
@import "~bootstrap/scss/root";
`;
    const output = scss(source);

    assert.strictEqual(output, `@import "~bootstrap/scss/functions";
@import "~bootstrap/scss/variables"; // core
@import "~bootstrap/scss/variables-dark";
$theme-colors: map-merge($theme-colors, ("brand": #123));
@import "~bootstrap/scss/maps";
@import "~bootstrap/scss/mixins";
@import "~bootstrap/scss/root";
`);
    assert.strictEqual(scss(output), output, 'a second run changes nothing');
  });

  test('keeps the path style, line endings and .sass syntax', () => {
    assert.strictEqual(scss('@import "../node_modules/bootstrap/scss/_variables.scss";\r\n  @import "../node_modules/bootstrap/scss/_mixins.scss";\r\n'),
      '@import "../node_modules/bootstrap/scss/_variables.scss";\r\n@import "../node_modules/bootstrap/scss/_variables-dark.scss";\r\n  @import "../node_modules/bootstrap/scss/_maps.scss";\r\n  @import "../node_modules/bootstrap/scss/_mixins.scss";\r\n');
    assert.strictEqual(migrate('@import bootstrap/scss/variables\n@import bootstrap/scss/mixins\n', 'x.sass').output,
      '@import bootstrap/scss/variables\n@import bootstrap/scss/variables-dark\n@import bootstrap/scss/maps\n@import bootstrap/scss/mixins\n');
  });

  test('flags when nothing follows variables, and leaves full builds alone', () => {
    assert.match(messages('@import "bootstrap/scss/functions";\n@import "bootstrap/scss/variables";\n', 'x.scss')[0], /^Partial Bootstrap build: Bootstrap 5\.3 needs variables-dark and maps/);
    const full = '$primary: red;\n@import "bootstrap/scss/bootstrap";\n';

    assert.strictEqual(scss(full), full);
  });

  test('flags partials Bootstrap 5 removed', () => {
    const flags = messages('@import "bootstrap/scss/custom-forms";\n@import "bootstrap/scss/mixins/hover";\n@import "bootstrap/scss/utilities/spacing";\n@import "bootstrap/scss/utilities/api";\n', 'x.scss');

    assert.deepStrictEqual(flags.map(m => m.split(':')[0]), ['@import custom-forms', '@import mixins/hover', '@import utilities/spacing']);
  });
});

describe('.vue files', () => {
  test('converts the template and a scss <style> block', () => {
    const { output } = migrate(`<template>
  <label>Name</label>
</template>
<style lang="scss" scoped>
.x { @include hover { color: red; } }
.y.float-left { a: b; }
</style>
`);

    assert.strictEqual(output, `<template>
  <label class="form-label">Name</label>
</template>
<style lang="scss" scoped>
.x { &:hover { color: red; } }
.y.float-start { a: b; }
</style>
`);
  });
});
