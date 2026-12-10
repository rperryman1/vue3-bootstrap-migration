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

// Output of one template element, without the <template> wrapper.
const tpl = source => migrate(`<template>${source}</template>`).output.replace(/^<template>|<\/template>$/g, '');
const tplFlags = source => messages(`<template>${source}</template>`);

describe('BootstrapVueNext 1.4 props and models', () => {
  test('dropdown direction props become placement', () => {
    assert.strictEqual(tpl('<b-dropdown right text="A"></b-dropdown>'), '<b-dropdown text="A" placement="bottom-end"></b-dropdown>');
    assert.strictEqual(tpl('<b-dropdown dropup right></b-dropdown>'), '<b-dropdown placement="top-end"></b-dropdown>');
    assert.strictEqual(tpl('<b-dropdown dropright></b-dropdown>'), '<b-dropdown placement="right-start"></b-dropdown>');
    assert.strictEqual(tpl('<BNavItemDropdown dropleft></BNavItemDropdown>'), '<BNavItemDropdown placement="left-start"></BNavItemDropdown>');
    assert.strictEqual(tpl('<b-dropdown :right="r"></b-dropdown>'), '<b-dropdown :right="r"></b-dropdown>');
    assert.match(tplFlags('<b-dropdown :right="r"></b-dropdown>')[0], /bind placement instead \("bottom-end"/);
  });

  test('b-tabs binds the tab index, which BootstrapVueNext calls index', () => {
    assert.strictEqual(tpl('<b-tabs v-model="i"></b-tabs>'), '<b-tabs v-model:index="i"></b-tabs>');
    assert.strictEqual(tpl('<b-tabs :value="i" @input="i = $event"></b-tabs>'), '<b-tabs :index="i" @update:index="i = $event"></b-tabs>');
    assert.strictEqual(tpl('<b-tabs :value.sync="i"></b-tabs>'), '<b-tabs v-model:index="i"></b-tabs>');
  });

  test('@change becomes @update:model-value where BootstrapVueNext no longer emits change', () => {
    assert.strictEqual(tpl('<b-form-checkbox v-model="c" @change="on"></b-form-checkbox>'), '<b-form-checkbox v-model="c" @update:model-value="on"></b-form-checkbox>');
    assert.strictEqual(tpl('<b-pagination v-model="p" @change="go"></b-pagination>'), '<b-pagination v-model="p" @update:model-value="go"></b-pagination>');
    assert.strictEqual(tpl('<b-form-select v-model="c" @change="a" @update:model-value="b"></b-form-select>'), '<b-form-select v-model="c" @change="a" @update:model-value="b"></b-form-select>', 'never two listeners for one event');
    assert.match(tplFlags('<b-form-select v-model="c" @change="a" @update:model-value="b"></b-form-select>')[0], /merge the two handlers/);
    assert.strictEqual(tpl('<b-form-input v-model="c" @change="on"></b-form-input>'), '<b-form-input v-model="c" @change="on"></b-form-input>');
    assert.match(tplFlags('<b-form-input v-model="c" @change="on"></b-form-input>')[0], /browser's change event/);
  });

  test('renamed props', () => {
    assert.strictEqual(tpl('<b-pagination hide-goto-end-buttons hide-ellipsis></b-pagination>'), '<b-pagination no-goto-end-buttons no-ellipsis></b-pagination>');
    assert.strictEqual(tpl('<b-form-group label-sr-only></b-form-group>'), '<b-form-group label-visually-hidden></b-form-group>');
    assert.strictEqual(tpl('<b-nav-item link-classes="a"></b-nav-item>'), '<b-nav-item link-class="a"></b-nav-item>');
    assert.strictEqual(tpl('<b-tab :title-link-attributes="x"></b-tab>'), '<b-tab :title-link-attrs="x"></b-tab>');
    assert.strictEqual(tpl('<b-table selected-variant="info" sort-direction="desc" table-variant="dark"></b-table>'), '<b-table selection-variant="info" initial-sort-direction="desc" variant="dark"></b-table>');
    assert.strictEqual(tpl('<b-form-rating stars="10"></b-form-rating>'), '<b-form-rating length="10"></b-form-rating>');
    assert.strictEqual(tpl('<b-card sub-title="s" sub-title-tag="h6"></b-card>'), '<b-card subtitle="s" subtitle-tag="h6"></b-card>');
    assert.strictEqual(tpl('<b-carousel v-model="s" label-next="N" @sliding-end="done"></b-carousel>'), '<b-carousel v-model="s" controls-next-text="N" @slid="done"></b-carousel>');
    assert.match(tplFlags('<b-carousel @sliding-end="done"></b-carousel>')[0], /BvCarouselEvent/);
  });

  test('image positions become placement', () => {
    assert.strictEqual(tpl('<b-card img-left img-src="a"></b-card>'), '<b-card img-placement="start" img-src="a"></b-card>');
    assert.strictEqual(tpl('<b-card-img src="a" bottom></b-card-img>'), '<b-card-img src="a" placement="bottom"></b-card-img>');
    assert.strictEqual(tpl('<b-img src="a" center></b-img>'), '<b-img src="a" class="d-block mx-auto"></b-img>');
    assert.strictEqual(tpl('<b-card img-left img-bottom></b-card>'), '<b-card img-left img-bottom></b-card>');
    assert.match(tplFlags('<b-card img-left img-bottom></b-card>')[0], /img-placement="top \| bottom \| start \| end"/);
  });

  test('navbar type, sidebar backdrop and toast auto-hide', () => {
    assert.strictEqual(tpl('<b-navbar type="dark" variant="dark"></b-navbar>'), '<b-navbar variant="dark" class="navbar-dark"></b-navbar>');
    assert.strictEqual(tpl('<b-navbar type="light"></b-navbar>'), '<b-navbar></b-navbar>');
    assert.strictEqual(tpl('<b-sidebar id="s" right></b-sidebar>'), '<b-offcanvas id="s" placement="end" no-backdrop body-scrolling></b-offcanvas>');
    assert.strictEqual(tpl('<b-sidebar backdrop></b-sidebar>'), '<b-offcanvas body-scrolling></b-offcanvas>');
    assert.strictEqual(tpl('<b-sidebar :backdrop="dim"></b-sidebar>'), '<b-offcanvas :no-backdrop="!(dim)" body-scrolling></b-offcanvas>');
    assert.strictEqual(tpl('<b-toast v-model="t" no-auto-hide static></b-toast>'), '<b-toast v-model="t"></b-toast>');
    assert.deepStrictEqual(tplFlags('<b-toast v-model="t" no-auto-hide static></b-toast>'), []);
    const flags = tplFlags('<b-toast v-model="t" auto-hide-delay="3000" toaster="b-toaster-top-right"></b-toast>');
    assert.match(flags[0], /v-model to a number of milliseconds to keep auto-hiding, and remove auto-hide-delay/);
    assert.match(flags[1], /toaster: gone; <BApp> places toasts/);
  });
});

describe('BootstrapVueNext 1.4 components and slots', () => {
  test('renamed components, in templates and imports', () => {
    assert.strictEqual(tpl('<b-card-sub-title>s</b-card-sub-title>'), '<b-card-subtitle>s</b-card-subtitle>');
    assert.strictEqual(tpl('<BButtonClose @click="x"></BButtonClose>'), '<BCloseButton @click="x"></BCloseButton>');
    assert.strictEqual(tpl('<b-img-lazy src="a"></b-img-lazy>'), '<b-img src="a" lazy></b-img>');
    assert.strictEqual(tpl('<b-card-img-lazy src="a" top />'), '<b-card-img src="a" placement="top" lazy />');
    assert.match(tplFlags('<b-img-lazy src="a" offset="300"></b-img-lazy>')[0], /offset: gone/);
    const { output } = migrate("import { BImg, BImgLazy, BCardSubTitle, BButtonClose } from 'bootstrap-vue'\n", 'x.js');
    assert.strictEqual(output, "import { BImg, BCardSubtitle, BCloseButton } from 'bootstrap-vue-next'\n");
  });

  test('components that exist again, and ones that do not', () => {
    assert.deepStrictEqual(tplFlags('<b-aspect aspect="16:9"></b-aspect>'), []);
    assert.match(tplFlags('<b-form-datepicker v-model="d"></b-form-datepicker>')[0], /<b-date-picker>.*CalendarDate/);
    assert.match(tplFlags('<b-form-timepicker v-model="d"></b-form-timepicker>')[0], /<b-time-field>/);
    assert.match(tplFlags('<b-pagination-nav></b-pagination-nav>')[0], /not in BootstrapVueNext/);
    assert.match(tplFlags('<b-toaster name="t"></b-toaster>')[0], /<BApp> places toasts/);
    assert.match(messages("import { BAspect, BToaster } from 'bootstrap-vue'\n", 'x.js')[0], /^BToaster does not exist/);
  });

  test('renamed slots, on the component that renamed them', () => {
    assert.strictEqual(tpl('<b-modal><template #modal-backdrop>x</template></b-modal>'), '<b-modal><template #backdrop>x</template></b-modal>');
    assert.strictEqual(tpl('<b-alert><template #dismiss>x</template></b-alert>'), '<b-alert><template #close>x</template></b-alert>');
    assert.strictEqual(tpl('<b-toast><template v-slot:toast-title>x</template></b-toast>'), '<b-toast><template v-slot:title>x</template></b-toast>');
    assert.strictEqual(tpl('<b-table><template #emptyfiltered>x</template></b-table>'), '<b-table><template #empty-filtered>x</template></b-table>');
    assert.strictEqual(tpl('<b-card><template #dismiss>x</template></b-card>'), '<b-card><template #dismiss>x</template></b-card>');
  });

  test('table row details are row expansion, slot data included', () => {
    const output = tpl(`<b-table :items="i">
  <template #row-details="{ item, toggleDetails }"><b @click="toggleDetails">{{ item.a }}</b></template>
  <template #cell(a)="row"><b @click="row.toggleDetails()">{{ row.detailsShowing }}</b></template>
  <template #cell(b)="{ toggleDetails: td, detailsShowing }"><b @click="td">{{ detailsShowing }}</b></template>
</b-table>`);
    assert.strictEqual(output, `<b-table :items="i">
  <template #row-expansion="{ item, toggleExpansion: toggleDetails }"><b @click="toggleDetails">{{ item.a }}</b></template>
  <template #cell(a)="row"><b @click="row.toggleExpansion()">{{ row.expansionShowing }}</b></template>
  <template #cell(b)="{ toggleExpansion: td, expansionShowing: detailsShowing }"><b @click="td">{{ detailsShowing }}</b></template>
</b-table>`);
    assert.deepStrictEqual(compileErrors(output), []);
    assert.strictEqual(tpl('<my-table><template #cell(a)="row">{{ row.toggleDetails }}</template></my-table>'), '<my-table><template #cell(a)="row">{{ row.toggleDetails }}</template></my-table>');
  });

  test('the converted components compile', () => {
    const output = tpl(`<div>
  <b-navbar type="dark"><b-nav-item-dropdown right text="M"><b-dropdown-item>a</b-dropdown-item></b-nav-item-dropdown></b-navbar>
  <b-tabs v-model="i"><b-tab title="A">a</b-tab></b-tabs>
  <b-sidebar id="s" right>s</b-sidebar>
  <b-card img-right img-src="a" sub-title="s"><b-card-img-lazy src="b" bottom /></b-card>
  <b-form-checkbox v-model="c" @change="on">c</b-form-checkbox>
</div>`);
    assert.deepStrictEqual(compileErrors(output), []);
  });
});

describe('Bootstrap 5 classes with no 1:1 name', () => {
  test('.collapse.width is .collapse-horizontal, in markup and selectors', () => {
    assert.strictEqual(html('<div class="collapse width" id="c"></div>'), '<div class="collapse collapse-horizontal" id="c"></div>');
    assert.strictEqual(html('<div class="width"></div>'), '<div class="width"></div>');
    assert.strictEqual(scss('.collapsing.width { a: b; } .width.collapse { a: b; } .width { a: b; }'), '.collapsing.collapse-horizontal { a: b; } .collapse-horizontal.collapse { a: b; } .width { a: b; }');
  });

  test('carousel item directions', () => {
    assert.strictEqual(scss('.carousel-item-left.active, .carousel-item-right { a: b; }'), '.carousel-item-start.active, .carousel-item-end { a: b; }');
  });
});

describe('Sass on variables that are CSS variables in 5.3', () => {
  test('color functions and maths are flagged with the Sass variable to use', () => {
    const flags = messages('.a { color: darken($dropdown-bg, 5%); margin: $card-border-width * 2; padding: -$input-border-radius; }', 'x.scss');
    assert.strictEqual(flags.length, 3);
    assert.match(flags[0], /^\$dropdown-bg is a CSS var\(\) in Bootstrap 5\.3, so Sass color functions on it fail to compile: use \$body-bg/);
    assert.match(flags[1], /^\$card-border-width .* maths .*: use \$border-width, which holds the same value, or calc\(\)/);
    assert.match(flags[2], /^\$input-border-radius .*: use \$border-radius/);
    assert.match(messages('.a { background: rgba($card-cap-bg, .5); }', 'x.scss')[0], /use a Sass color of your own/);
  });

  test('plain use, calc() and interpolation are fine', () => {
    assert.deepStrictEqual(messages('.a { border: $card-border-width solid $card-border-color; width: calc(100% - $card-border-width); height: calc(1rem + #{$input-border-radius}); }', 'x.scss'), []);
  });

  test('variables the project sets itself are real values', () => {
    assert.deepStrictEqual(messages('$dropdown-bg: #fff;\n.a { color: darken($dropdown-bg, 5%); }', 'x.scss'), []);
    const { flags } = migrateSource('.a { color: darken($dropdown-bg, 5%); }', { filename: 'x.scss', projectVars: ['dropdown-bg'] });
    assert.deepStrictEqual(flags, []);
  });
});

describe('Sass mixin arguments Bootstrap 5 dropped', () => {
  test('button-size() and pagination-size() lose $line-height', () => {
    assert.strictEqual(scss('.a { @include button-size($y, $x, $fs, $lh, $r); }'), '.a { @include button-size($y, $x, $fs, $r); }');
    assert.strictEqual(scss('.a { @include pagination-size(1rem, 2rem, $fs, $line-height: 1.5, $border-radius: 0); }'), '.a { @include pagination-size(1rem, 2rem, $fs, $border-radius: 0); }');
    assert.strictEqual(scss('.a { @include button-size($y, $x, $fs, $r); }'), '.a { @include button-size($y, $x, $fs, $r); }');
  });

  test('make-col-ready() takes no gutter', () => {
    assert.strictEqual(scss('.a { @include make-col-ready($grid-gutter-width); }'), '.a { @include make-col-ready(); }');
    assert.deepStrictEqual(messages('.a { @include make-col-ready($grid-gutter-width); }', 'x.scss'), []);
    assert.strictEqual(scss('.a { @include make-col-ready(10px); }'), '.a { @include make-col-ready(); }');
    assert.match(messages('.a { @include make-col-ready(10px); }', 'x.scss')[0], /^make-col-ready\(10px\): the argument was dropped/);
  });

  test('font-size() and rfs() lose $important', () => {
    assert.strictEqual(scss('.a { @include font-size(2rem, false); @include rfs(2rem, padding); }'), '.a { @include font-size(2rem); @include rfs(2rem, padding); }');
    assert.strictEqual(scss('.a { @include rfs(2rem, true); }'), '.a { @include rfs(2rem, true); }');
    assert.match(messages('.a { @include rfs(2rem, true); }', 'x.scss')[0], /dropped the \$important argument/);
  });
});

const flagsOf = (source, filename = 'x.vue') => migrate(source, filename).flags;

describe('BootstrapVue classes in your CSS', () => {
  test('renamed where BootstrapVueNext renders an equivalent class', () => {
    assert.strictEqual(
      scss('.b-sidebar.b-sidebar-right .b-sidebar-body { a: b; } .b-popover .popover-body { a: b; } .b-rating .b-rating-star { a: b; }'),
      '.offcanvas.offcanvas-end .offcanvas-body { a: b; } .popover .popover-body { a: b; } .b-form-rating .b-form-rating-item { a: b; }',
    );
    assert.strictEqual(scss('.b-table-caption-top caption, .card-img-left, .b-skeleton-animate-wave { a: b; }'), '.caption-top caption, .card-img-start, .placeholder-wave { a: b; }');
  });

  test('.b-toast wrapped .toast; BootstrapVueNext renders .toast alone', () => {
    assert.strictEqual(scss('.b-toast .toast { a: b; } .b-toast > .toast { a: b; } .b-toast .toast-header { a: b; }'), '.toast { a: b; } .toast { a: b; } .toast .toast-header { a: b; }');
  });

  test('classes with no equivalent are flagged and left', () => {
    const source = '.b-toaster.b-toaster-top-right { a: b; }\n.b-toast-danger .toast-header { a: b; }\n.b-table-details td { a: b; }';
    assert.strictEqual(scss(source), '.toast-container.b-toaster-top-right { a: b; }\n.b-toast-danger .toast-header { a: b; }\n.b-table-details td { a: b; }');
    const flags = flagsOf(source, 'x.scss');
    assert.deepStrictEqual(flags.map(f => [f.line, f.rule]), [[1, 'bv-css'], [2, 'bv-css'], [3, 'bv-css']]);
    assert.match(flags[2].msg, /set details-td-class on <b-table>/);
  });

  test('markup and declarations are left alone', () => {
    assert.strictEqual(html('<div class="b-sidebar b-toast"></div>'), '<div class="b-sidebar b-toast"></div>');
    assert.strictEqual(scss('.a { content: ".b-sidebar"; }'), '.a { content: ".b-sidebar"; }');
  });
});

describe('More BootstrapVueNext props', () => {
  test('card parts drop their prefixes, and their class props merge into class', () => {
    assert.strictEqual(
      tpl('<b-card-header header="Hi" header-tag="h5" header-bg-variant="dark" header-class="x" class="y"></b-card-header>'),
      '<b-card-header text="Hi" tag="h5" bg-variant="dark" class="y x"></b-card-header>',
    );
    assert.strictEqual(tpl('<b-card-body :sub-title="s" body-text-variant="muted"></b-card-body>'), '<b-card-body :subtitle="s" text-variant="muted"></b-card-body>');
    assert.strictEqual(tpl('<b-card-title title="T" title-tag="h2"></b-card-title>'), '<b-card-title text="T" tag="h2"></b-card-title>');
    assert.strictEqual(tpl('<b-card-sub-title sub-title="S"></b-card-sub-title>'), '<b-card-subtitle text="S"></b-card-subtitle>');
    assert.strictEqual(tpl('<b-card-text text-tag="div"></b-card-text>'), '<b-card-text tag="div"></b-card-text>');
  });

  test('table, alert, collapse, dropdown group and button group renames', () => {
    assert.strictEqual(
      tpl('<b-table filter-debounce="300" :filter-included-fields="f" :tbody-tr-attr="fn" />'),
      '<b-table debounce="300" :filterable="f" :tbody-tr-attrs="fn" />',
    );
    assert.strictEqual(tpl('<b-thead head-variant="dark"></b-thead><b-tfoot foot-variant="light"></b-tfoot>'), '<b-thead variant="dark"></b-thead><b-tfoot variant="light"></b-tfoot>');
    assert.strictEqual(tpl('<b-alert dismiss-label="Shut" fade>x</b-alert>'), '<b-alert close-label="Shut">x</b-alert>');
    assert.strictEqual(tpl('<b-collapse id="c" appear>x</b-collapse>'), '<b-collapse id="c" initial-animation>x</b-collapse>');
    assert.strictEqual(tpl('<b-dropdown-group header-classes="h">x</b-dropdown-group>'), '<b-dropdown-group header-class="h">x</b-dropdown-group>');
    assert.strictEqual(tpl('<b-button-group aria-role="toolbar">x</b-button-group>'), '<b-button-group role="toolbar">x</b-button-group>');
  });

  test('<b-sidebar> props become offcanvas props and classes', () => {
    assert.strictEqual(
      tpl('<b-sidebar bg-variant="dark" text-variant="light" no-enforce-focus no-slide close-label="Shut" sidebar-class="w-50">x</b-sidebar>'),
      '<b-offcanvas no-trap no-animation header-close-label="Shut" class="w-50 bg-dark text-light" no-backdrop body-scrolling>x</b-offcanvas>',
    );
    assert.match(tplFlags('<b-sidebar>x</b-sidebar>').join('\n'), /was bg-light text-dark by default; add class="bg-light text-dark"/);
    assert.doesNotMatch(tplFlags('<b-sidebar bg-variant="dark" text-variant="light">x</b-sidebar>').join('\n'), /by default/);
    // :class is already there, so :sidebar-class is flagged rather than duplicated.
    const out = tpl('<b-sidebar :class="a" :sidebar-class="b">x</b-sidebar>');
    assert.match(out, /:sidebar-class="b"/);
    assert.deepStrictEqual(compileErrors(out), []);
    assert.deepStrictEqual(compileErrors(tpl('<b-sidebar class="a" :sidebar-class="b">x</b-sidebar>')), []);
  });

  test('<b-avatar> badge corner and <b-popover> props', () => {
    assert.strictEqual(tpl('<b-avatar badge badge-top badge-left></b-avatar>'), '<b-avatar badge badge-placement="top-start"></b-avatar>');
    assert.strictEqual(tpl('<b-avatar badge badge-left></b-avatar>'), '<b-avatar badge badge-placement="bottom-start"></b-avatar>');
    assert.match(tplFlags('<b-avatar badge :badge-top="t"></b-avatar>')[0], /uses badge-placement/);
    assert.strictEqual(
      tpl('<b-popover target="t" content="Hi" custom-class="wide" container="app"></b-popover>'),
      '<b-popover target="t" body="Hi" teleport-to="#app" class="wide"></b-popover>',
    );
  });

  test('dropped props are flagged', () => {
    const flags = tplFlags('<b-dropdown block :popper-opts="o" text="x">x</b-dropdown>');
    assert.match(flags[0], /^<b-dropdown> block: no block prop/);
    assert.match(flags[1], /floating-middleware/);
    assert.match(tplFlags('<b-table no-sort-reset sort-compare-locale="de" />')[0], /^<b-table> no-sort-reset: gone/);
    assert.match(tplFlags('<b-sidebar z-index="2000">x</b-sidebar>')[0], /^<b-sidebar> z-index: gone/);
    assert.match(tplFlags('<b-tooltip target="t" variant="danger"></b-tooltip>')[0], /^<b-tooltip> variant: gone/);
    assert.match(tplFlags('<b-table table-class="x" />')[0], /^<b-table> table-class: not a <b-table> prop/);
    assert.deepStrictEqual(tplFlags('<b-table-lite table-class="x" />'), []);
    assert.match(tplFlags('<b-form-rating v-model="r"><template #icon-full>*</template></b-form-rating>')[0], /^<b-form-rating> slot icon-full: gone/);
  });

  test('<b-card overlay> is img-placement="overlay"', () => {
    assert.strictEqual(tpl('<b-card overlay img-src="a.png">x</b-card>'), '<b-card img-placement="overlay" img-src="a.png">x</b-card>');
    assert.match(tplFlags('<b-card overlay img-top img-src="a.png">x</b-card>')[0], /uses img-placement="overlay" instead/);
  });

  test('raw-HTML props are flagged on every component but <b-modal>', () => {
    assert.match(tplFlags('<b-card header-html="<b>x</b>"></b-card>')[0], /^<b-card> header-html: BootstrapVueNext has no raw-HTML props; put the markup in the matching slot/);
    assert.match(tplFlags('<b-form-select :options="o" html-field="h" />')[0], /options are text only/);
    assert.match(tplFlags('<b-progress-bar :label-html="l" />')[0], /:label-html/);
    assert.deepStrictEqual(tplFlags('<b-modal title-html="<b>x</b>"></b-modal>'), []);
    assert.deepStrictEqual(tplFlags('<div v-html="x"></div>'), []);
  });

  test('Vue Router 4 link props', () => {
    const flags = flagsOf('<template><b-link to="/a" append event="dblclick" exact-path-active-class="e">x</b-link></template>');
    assert.deepStrictEqual(flags.map(f => f.rule), ['router', 'router', 'router']);
    assert.match(flags[0].msg, /^append on <b-link>: Vue Router 4 removed append/);
  });

  test('events BootstrapVueNext no longer emits are flagged', () => {
    assert.match(tplFlags('<b-table :items="i" @sort-changed="s" />')[0], /^<b-table> @sort-changed: gone: use @sorted/);
    assert.match(tplFlags('<b-tabs @changed="c"></b-tabs>')[0], /^<b-tabs> @changed: gone/);
    assert.match(tplFlags('<b-tooltip target="t" @disabled="d"></b-tooltip>')[0], /@disabled: gone/);
  });
});

describe('v-b-tooltip / v-b-popover modifiers', () => {
  test('modifiers BootstrapVueNext reads pass without a flag', () => {
    assert.deepStrictEqual(tplFlags('<span v-b-tooltip.hover.noninteractive.right title="x">x</span><b-button v-b-toggle.c1>x</b-button>'), []);
  });

  test('the rest are flagged with the value to use instead', () => {
    assert.strictEqual(
      tplFlags('<span v-b-tooltip.hover.html.v-danger.d500.topleft title="x">x</span>')[0],
      "v-b-tooltip.hover.html.v-danger.d500.topleft: BootstrapVueNext's directive ignores .html .v-danger .d500 .topleft; pass { delay: 500, placement: 'top-start' } in its value instead; .html .v-danger have no equivalent (there is no raw-HTML or variant option).",
    );
    assert.match(tplFlags('<span v-b-popover:app.click.noninteractive="x">x</span>')[0], /noninteractive: true .*the :app container is gone too/);
  });
});

describe("jQuery and Bootstrap's JavaScript", () => {
  test('imports and jQuery plugin calls are flagged on their line', () => {
    const source = "import $ from 'jquery';\nimport 'bootstrap';\nimport 'bootstrap/dist/css/bootstrap.css';\n$('#m').modal('show');\nconst theme = 'bootstrap';\n";
    assert.deepStrictEqual(flagsOf(source, 'x.js').map(f => [f.line, f.rule]), [[1, 'bootstrap-js'], [2, 'bootstrap-js'], [4, 'bootstrap-js']]);
  });

  test('[data-toggle] selectors in strings follow the data-bs-* rename', () => {
    const { output } = migrate("document.querySelectorAll('[data-toggle=\"tooltip\"], [data-dismiss]');\nconst t = '[data-target]';\n", 'x.js');
    assert.strictEqual(output, "document.querySelectorAll('[data-bs-toggle=\"tooltip\"], [data-bs-dismiss]');\nconst t = '[data-target]';\n");
  });
});

describe('Vue 3 deep selectors', () => {
  test('>>>, /deep/ and ::v-deep become :deep()', () => {
    assert.strictEqual(scss('.a >>> .b { x: 1; }\n.c /deep/ .d .e,\n.f >>> .g { x: 1; }'), '.a :deep(.b) { x: 1; }\n.c :deep(.d .e),\n.f :deep(.g) { x: 1; }');
    assert.strictEqual(scss('::v-deep .h { x: 1; }\n.i::v-deep(.j) { x: 1; }\n.k {\n  &::v-deep .l { x: 1; }\n}'), ':deep(.h) { x: 1; }\n.i:deep(.j) { x: 1; }\n.k {\n  & :deep(.l) { x: 1; }\n}');
  });

  test('comments and declarations are left; ::v-deep around nested rules is flagged', () => {
    assert.strictEqual(scss('/* a >>> b */\n// c >>> d\n.n { background: url(/deep/x.png); }'), '/* a >>> b */\n// c >>> d\n.n { background: url(/deep/x.png); }');
    const source = '.k {\n  ::v-deep {\n    .m { x: 1; }\n  }\n}';
    assert.strictEqual(scss(source), source);
    assert.deepStrictEqual(flagsOf(source, 'x.scss').map(f => [f.line, f.rule]), [[2, 'vue3']]);
  });
});

describe('Icon names and deprecated text colours (1.4.0)', () => {
  test('BootstrapVue icon names that bootstrap-icons hyphenates are renamed', () => {
    const out = html('<b-icon-dice1></b-icon-dice1><BIconGrid3x3Gap /><b-icon icon="link45deg"></b-icon><b-icon :icon="ok ? \'wifi2\' : \'check2\'"></b-icon>');
    assert.match(out, /bi-dice-1/);
    assert.match(out, /bi-grid-3x3-gap/);
    assert.match(out, /bi-link-45deg/);
    assert.match(out, /'wifi-2'/);
    assert.match(out, /'check2'/);
  });

  test('cloud-haze1 becomes bi-cloud-haze and is flagged', () => {
    const r = migrate('<b-icon-cloud-haze1></b-icon-cloud-haze1>', 'x.html');
    assert.match(r.output, /bi-cloud-haze"/);
    assert.match(r.flags[0].msg, /cloud-haze1 is not in bootstrap-icons/);
  });

  test('text-black-50 / text-white-50 use text-opacity-50', () => {
    assert.match(html('<p class="text-white-50">x</p>'), /class="text-white text-opacity-50"/);
  });
});

describe('Third review (1.4.0)', () => {
  test('table fields: nested keys get an accessor, formatters take one object', () => {
    const src = [
      'const fields = [',
      "  { key: 'name.first', label: 'First' },",
      "  { key: 'amount', formatter: (value, key, item) => value.toFixed(2) },",
      "  { key: 'date', formatter: fmtDate },",
      "  { key: 'x', formatter: 'fmtX' },",
      "  'address.city',",
      '];',
    ].join('\n');
    const r = migrate(src, 'x.js');
    assert.match(r.output, /key: 'name\.first', accessor: \(item\) => item\.name\?\.first, label/);
    assert.match(r.output, /formatter: \(\{ value, key, item \}\) => value\.toFixed/);
    assert.match(r.output, /formatter: \(\{ value, key, item \}\) => fmtDate\(value, key, item\)/);
    assert.match(r.output, /\{ key: 'address\.city', accessor: \(item\) => item\.address\?\.city \}/);
    assert.match(r.flags[0].msg, /formatter 'fmtX': BootstrapVueNext takes a function only/);
    assert.match(migrate(src, 'x.ts').output, /accessor: \(item: any\) =>/);
  });

  test('objects that are not table fields are left alone', () => {
    const src = "const nav = [{ key: 'nav.home', to: '/' }];\nconst chart = { formatter: (v, ctx) => v };";
    assert.strictEqual(migrate(src, 'x.js').output, src);
  });

  test('a method bound to :items becomes :provider', () => {
    const sfc = '<template><b-table :items="loadRows"></b-table><b-table :items="rows"></b-table></template>\n<script>\nexport default { methods: {\n  loadRows(ctx) { return [] },\n} }\n</script>';
    const r = migrate(sfc);
    assert.match(r.output, /<b-table :provider="loadRows"><\/b-table><b-table :items="rows">/);
    assert.ok(r.flags.some(f => /the callback argument is gone/.test(f.msg)));
  });

  test('template toasts are flagged; static is removed', () => {
    assert.ok(tplFlags('<b-toast v-model="t" no-auto-hide></b-toast>').some(m => /renders it where it is in the template/.test(m)));
  });

  test('Popper placement and boundary values', () => {
    assert.strictEqual(tpl('<b-tooltip placement="topleft" boundary="window"></b-tooltip>'), '<b-tooltip placement="top-start" boundary="viewport"></b-tooltip>');
    assert.strictEqual(tpl('<b-dropdown boundary="scrollParent"></b-dropdown>'), '<b-dropdown></b-dropdown>');
    assert.strictEqual(tpl(`<b-popover :placement="up ? 'topright' : 'bottom'"></b-popover>`), `<b-popover :placement="up ? 'top-end' : 'bottom'"></b-popover>`);
  });

  test('options given as an object', () => {
    assert.strictEqual(tpl(`<b-form-select :options="{ a: 'Apple', 2: 'Two' }"></b-form-select>`),
      `<b-form-select :options="[{ value: 'a', text: 'Apple' }, { value: '2', text: 'Two' }]"></b-form-select>`);
    assert.match(tplFlags('<b-form-radio-group :options="{ a: label }"></b-form-radio-group>')[0], /array only/);
  });

  test('non-column children of a row are flagged once per row', () => {
    const flags = tplFlags('<b-row><div class="d-flex">a</div><b-form-group></b-form-group><b-col>c</b-col><my-col></my-col></b-row><div class="row"><template v-for="x in xs"><div class="col-6"></div></template><div class="w-100"></div></div>');
    assert.strictEqual(flags.length, 1);
    assert.match(flags[0], /<div> \(and 1 more\) directly inside a \.row/);
  });

  test('portal-vue is flagged', () => {
    assert.match(tplFlags('<portal to="x">a</portal>')[0], /Teleport/);
    assert.match(messages("import PortalVue from 'portal-vue'", 'x.js')[0], /portal-vue/);
  });

  test('Bootstrap 4 CSS variables are --bs-*, unless the project defines them', () => {
    assert.strictEqual(scss('a { color: var(--primary); font-family: var(--font-family-monospace); max-width: var(--breakpoint-md); }'),
      'a { color: var(--bs-primary); font-family: var(--bs-font-monospace); max-width: var(--bs-breakpoint-md); }');
    assert.strictEqual(scss(':root { --primary: red; }\na { color: var(--primary); }'), ':root { --primary: red; }\na { color: var(--primary); }');
    assert.match(migrate("getComputedStyle(el).getPropertyValue('--danger')", 'x.js').output, /'--bs-danger'/);
    assert.strictEqual(tpl('<p style="color: var(--success)"></p>'), '<p style="color: var(--bs-success)"></p>');
  });

  test("BootstrapVue's Sass variables are flagged", () => {
    const flags = flagsOf('$b-table-sort-icon-bg-width: 1rem;\n.x { width: $b-avatar-size; }', 'x.scss');
    assert.match(flags[0].msg, /BootstrapVue setting that BootstrapVueNext doesn't read/);
    assert.match(flags[1].msg, /undefined once bootstrap-vue's Sass is gone/);
  });

  test('v-b-scrollspy is flagged', () => {
    assert.match(tplFlags('<nav v-b-scrollspy:content.20></nav>')[0], /\.20 is ignored/);
  });

  test('Vue 3 transition classes', () => {
    assert.strictEqual(scss('.fade-enter-active { a: b; }\n.fade-enter, .fade-leave-to { c: d; }\n.btn-enter { e: f; }'),
      '.fade-enter-active { a: b; }\n.fade-enter-from, .fade-leave-to { c: d; }\n.btn-enter { e: f; }');
    assert.strictEqual(tpl('<transition enter-class="a" leave-class="b"></transition>'), '<transition enter-from-class="a" leave-from-class="b"></transition>');
  });
});

describe('Fourth review (1.5.0)', () => {
  test("BootstrapVue's aliases become the full names, and the usual rules apply", () => {
    assert.strictEqual(tpl('<b-btn block>x</b-btn><BDd text="x"><BDdItem>a</BDdItem></BDd>'),
      '<b-button class="w-100">x</b-button><BDropdown text="x"><BDropdownItem>a</BDropdownItem></BDropdown>');
    assert.strictEqual(tpl('<b-input v-model="a" lazy></b-input>'), '<b-form-input v-model.lazy="a"></b-form-input>');
    assert.match(migrate("import { BBtn, BInput as I } from 'bootstrap-vue';\nexport default { components: { BBtn, I } };", 'x.js').output,
      /import \{ BButton, BFormInput as I \} from 'bootstrap-vue-next';\nexport default \{ components: \{ BButton, I \} \};/);
  });

  test('template ref methods that changed', () => {
    const sfc = `<template><b-carousel ref="car"></b-carousel><b-tabs ref="tabs"></b-tabs><b-input ref="inp"></b-input><b-tooltip ref="tip"></b-tooltip><b-button @click="$refs.car.setSlide(2)">x</b-button></template>
<script>
export default { methods: { a() { this.$refs.tip.$emit('open'); this.$refs.car.start(); this.$refs.tabs.nextTab(); this.$refs.inp.select(); this.$refs.other.start(); } } };
</script>`;
    const r = migrate(sfc);
    assert.match(r.output, /\$refs\.car\.slideTo\(2\)/);
    assert.match(r.output, /this\.\$refs\.tip\.show\(\); this\.\$refs\.car\.resume\(\); this\.\$refs\.tabs\.nextTab\(\); this\.\$refs\.inp\.element\.select\(\); this\.\$refs\.other\.start\(\)/);
    assert.ok(r.flags.some(f => /BTabs has no methods/.test(f.msg)));
  });

  test('<template v-for> keys move up when the children share one', () => {
    assert.strictEqual(tpl('<template v-for="x in xs"><div :key="x.id">a</div><span :key="x.id">b</span></template>'),
      '<template v-for="x in xs" :key="x.id"><div>a</div><span>b</span></template>');
    const flags = tplFlags('<template v-for="y in ys"><p :key="y.a">a</p><p :key="y.b">b</p></template>');
    assert.match(flags[0], /keys differ here/);
    assert.deepStrictEqual(compileErrors(tpl('<template v-for="x in xs"><div :key="x.id">a</div></template>')), []);
  });

  test('v-if next to v-for, and is on plain elements', () => {
    assert.match(tplFlags('<li v-for="(z, i) in zs" v-if="z.ok" :key="i"></li>')[0], /runs v-if before v-for/);
    assert.deepStrictEqual(tplFlags('<li v-for="z in zs" v-if="show" :key="z"></li>'), []);
    assert.strictEqual(tpl('<table><tr is="my-row"></tr></table>'), '<table><tr is="vue:my-row"></tr></table>');
  });

  test('Vue Test Utils: createLocalVue and localVue.use are flagged', () => {
    const msgs = messages("const localVue = createLocalVue();\nlocalVue.use(BootstrapVue);", 'x.spec.js');
    assert.ok(msgs.some(m => /removed createLocalVue/.test(m)));
    assert.ok(msgs.some(m => /BootstrapVue plugins are gone/.test(m)));
  });
});

describe('Running again on a migrated project', () => {
  const SCSS = '.a { @include media-breakpoint-down(md) { b: c; } }\n';

  test('a re-run skips the breakpoint shift', () => {
    assert.match(migrate(SCSS, 'x.scss').output, /media-breakpoint-down\(lg\)/);
    assert.strictEqual(migrateSource(SCSS, { filename: 'x.scss', rerun: true }).output, SCSS);
  });

  test("table slot data isn't renamed twice", () => {
    const once = tpl('<b-table><template #row-details="{ item, toggleDetails }">x</template></b-table>');
    assert.match(once, /\{ item, toggleExpansion: toggleDetails \}/);
    assert.strictEqual(tpl(once), once);
  });

  test('the CLI skips the shift when .bs5-migrate.json is there, and keeps its history', async () => {
    const { execFileSync } = await import('node:child_process');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const script = new URL('../bs5-migrate.mjs', import.meta.url);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs5-migrate-'));
    try {
      const file = path.join(dir, 'x.scss');
      fs.writeFileSync(file, SCSS);
      execFileSync(process.execPath, [script.pathname.replace(/^\/(\w:)/, '$1'), dir, '--write'], { stdio: 'pipe' });
      assert.match(fs.readFileSync(file, 'utf8'), /media-breakpoint-down\(lg\)/);
      const first = JSON.parse(fs.readFileSync(path.join(dir, '.bs5-migrate.json'), 'utf8'));
      fs.writeFileSync(path.join(dir, 'y.scss'), '.ml-3 { a: b; }\n');

      const out = execFileSync(process.execPath, [script.pathname.replace(/^\/(\w:)/, '$1'), dir, '--write'], { stdio: 'pipe' }).toString();
      assert.match(fs.readFileSync(file, 'utf8'), /media-breakpoint-down\(lg\)/);
      const marker = JSON.parse(fs.readFileSync(path.join(dir, '.bs5-migrate.json'), 'utf8'));
      assert.strictEqual(marker.firstDate, first.date);
      assert.deepStrictEqual(marker.files, ['x.scss', 'y.scss']);
      assert.match(fs.readFileSync(path.join(dir, 'bs5-migration-report.md'), 'utf8'), /breakpoint shift was skipped/);
      assert.match(out, /files scanned/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
