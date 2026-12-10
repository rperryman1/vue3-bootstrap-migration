# vue3-bootstrap-migration

Scripts for moving a Vue 2 + BootstrapVue app to Vue 3 + BootstrapVueNext. They need Node 18+ and have no dependencies.

| Script | What it does |
|---|---|
| `bs5-migrate.mjs` | The main codemod: Bootstrap 4 classes, BootstrapVue props, events, components and imports, Bootstrap's Sass variables, mixins and functions |
| `migrate-slots.mjs` | Converts Vue 2 slot syntax and the slots BootstrapVueNext renamed |
| `find-slots.mjs` | Read-only list of every slot change needed, as `file:line` |
| `migrate-to-vue3.mjs` | The remaining `<b-modal>` renames, plus a review list (`$bvModal`, old `v-model` components, `Vue.use(VeeValidate)`) |
| `migrate-typeahead.mjs` | Moves `vue-bootstrap-typeahead` usages to `vue3-bootstrap-typeahead`, plus a review list |
| `check-templates.mjs` | Compiles every `.vue` template and lists each error with its file and line |
| `migrate-sass.mjs` | Fixes two Dart Sass deprecations: color functions (`darken()`, `red()` and the rest) and, with `--imports`, `@import` → `@use` |

[docs/typeahead-vue2-vs-vue3.md](docs/typeahead-vue2-vs-vue3.md) compares the two typeahead packages.

## Run order

Run `migrate-slots.mjs` **before** `bs5-migrate.mjs`, and commit between steps. `bs5-migrate.mjs` refuses to run with uncommitted changes.

1. See the slot changes, with your app committed:

   ```bash
   node find-slots.mjs ../my-app/src
   ```

2. Convert the slots, then commit in your app:

   ```bash
   node migrate-slots.mjs --write ../my-app/src
   ```

3. Run the main codemod, then commit in your app:

   ```bash
   node bs5-migrate.mjs ../my-app --write
   ```

4. Apply the remaining `<b-modal>` renames:

   ```bash
   node migrate-to-vue3.mjs --write ../my-app/src
   ```

5. If the app uses `vue-bootstrap-typeahead`, convert it:

   ```bash
   node migrate-typeahead.mjs --write ../my-app/src
   ```

6. List the slot changes left to do by hand:

   ```bash
   node find-slots.mjs --manual ../my-app/src
   ```

7. Check that every template compiles, after running `npm install` in your app:

   ```bash
   node check-templates.mjs ../my-app
   ```

`migrate-sass.mjs` doesn't depend on the other steps, so you can run it at any point. Fix the color functions first and commit, then move `@import` to `@use`:

```bash
node migrate-sass.mjs --write ../my-app/src
```

```bash
node migrate-sass.mjs --imports --write ../my-app
```

Without `--write`, the `migrate` scripts and `bs5-migrate.mjs` only report what they would change. `find-slots.mjs` never changes files.

### Why slots go first

On the same sample, `bs5-migrate.mjs` on its own currently differs from `migrate-slots.mjs` here:

| Vue 2 | `bs5-migrate.mjs` | `migrate-slots.mjs` |
|---|---|---|
| Two elements with `slot="header"` | Two `<template #header>`, which Vue 3 rejects | Merged into one template |
| `<div slot-scope="x">` with no `slot` attribute | Left unchanged, not reported | Converted |
| `v-for` with `:slot="name"` | Left unchanged, reported | Converted, with the loop moved to the template |
| `$scopedSlots` | Reported | Converted |
| `$slots.x.length`, `$slots.x` passed as a value | Not reported | Reported |

## bs5-migrate.mjs

Reads `.vue`, `.html`, `.js` / `.ts` and `.css` / `.scss` / `.sass` files and writes `bs5-migration-report.md`, with what it changed and a list of what to do by hand. `--diff` prints every changed line. `--write` refuses to run with uncommitted changes (`--force` overrides that).

`--write` also leaves `.bs5-migrate.json` in the project. Running the script again later, for a newer version's fixes, is safe. It sees that file and skips the Sass breakpoint shift (`media-breakpoint-down(md)` → `lg`), the one edit that must only happen once, and the report says so. Every other edit leaves already-migrated code as it is. If you threw the first run's changes away and the code is back on Bootstrap 4, delete `.bs5-migrate.json` before running again.

### Bootstrap 5 CSS

Besides the renamed and removed classes (`ml-*` → `ms-*`, `float-left` → `float-start`, `custom-select` → `form-select`, `badge-*`, `jumbotron` and the rest), it handles classes that kept their name but changed in Bootstrap 5. The Sass rules were checked against the sources of Bootstrap 4.6.2 and 5.3.

**Fixed automatically:**

| Bootstrap 4 | Bootstrap 5 | Why |
|---|---|---|
| `<select class="form-control">` | `form-select` | `.form-control` on a select loses its arrow |
| `<label>` | `<label class="form-label">` | Labels lost their `.5rem` bottom margin. Labels with `form-check-label`, `col-form-label`, `btn`, `input-group-text`, `sr-only` or a bottom margin class are left alone, and so are labels with a bound `:class` |
| `<small class="form-text">` | `+ d-block` | `.form-text` no longer sets `display: block` |
| `<a class="text-primary">` (also `router-link`, `b-link`) | `link-primary` | `.text-*` no longer darkens links on hover |
| `text-muted` | `text-body-secondary` | Deprecated in 5.3 |
| `text-black-50`, `text-white-50` | `text-black text-opacity-50`, `text-white text-opacity-50` | Deprecated in 5.3 |
| `var(--primary)`, `var(--breakpoint-md)`, `var(--font-family-monospace)`, also in `style` attributes and JavaScript strings | `var(--bs-primary)`, `var(--bs-breakpoint-md)`, `var(--bs-font-monospace)` | Bootstrap 4's 28 `:root` variables. One your project defines itself (`--primary: …`) stays as it is |
| `sr-only sr-only-focusable` | `visually-hidden-focusable` | `.visually-hidden` would keep a skip link hidden while it has focus |
| `bs-tooltip-left`, `bs-popover-right` | `bs-tooltip-start`, `bs-popover-end` | |
| CSS `.tooltip .arrow`, `.popover .arrow` (also nested) | `.tooltip-arrow`, `.popover-arrow` | A bare `.arrow` is your own class and stays |
| CSS `[x-placement^=top]` | `[data-popper-placement^=top]` | Popper 2 |
| CSS `a.text-right`, `.btn.close` | `a.text-end`, `.btn.btn-close` | Classes inside compound selectors are renamed too |
| `collapse width`, CSS `.collapsing.width` | `collapse collapse-horizontal` | Horizontal collapses |
| `carousel-item-left` / `-right` | `carousel-item-start` / `-end` | |
| `$yiq-text-dark`, `$label-margin-bottom`, `$enable-responsive-font-sizes` and 8 more | `$color-contrast-dark`, `$form-label-margin-bottom`, `$enable-rfs`, … | Renamed variables |
| `@include hover`, `hover-focus`, `plain-hover-focus`, `hover-focus-active` | `&:hover`, `&:hover, &:focus`, … | Removed mixins. A mixin your project defines with the same name is left alone |
| `@include sr-only`, `border-left-radius`, `caret(right)`, `responsive-font-size` | `visually-hidden`, `border-start-radius`, `caret(end)`, `font-size` | Renamed mixins |
| `media-breakpoint-only(xl)` | `media-breakpoint-up(xl)` | `xl` has an upper bound now |
| `breakpoint-max(md)` | `breakpoint-max(lg)` | Same shift as `media-breakpoint-down()` |
| `@import` of `variables` followed by `mixins` | `+ variables-dark` and `maps` in between | Partial builds need both since 5.2 / 5.3 |
| `button-size()` / `pagination-size()` with 5 arguments | The 4th (`$line-height`) dropped | Bootstrap 5 removed it, so 5 arguments fail to compile |
| `make-col-ready($grid-gutter-width)` | `make-col-ready()` | It takes no arguments now: columns get their gutter from the row |
| `font-size($size, false)` | `font-size($size)` | `$important` was removed |

**Reported for review:**

- `.custom-control-label::before` / `::after` rules, which are left as they are: Bootstrap 5 draws checks on `.form-check-input`, so renaming them would style nothing.
- `.navbar` elements whose first child isn't a container, `order-6` to `order-12`, every negative margin class, and `data-toggle="buttons"`.
- `.close` rules: `.btn-close` is an SVG background image, so `color` and `font-size` no longer change it.
- Every other Bootstrap 4 variable and mixin that Bootstrap 5.3 doesn't have, with a hint, plus the deprecated `alert-variant()` and `list-group-item-variant()`, and `$text-muted`.
- `$theme-colors`, `$colors`, `$grays`, `$spacers` and `$form-validation-states` overrides, which Bootstrap 5 no longer merges with its defaults, and a `$grid-breakpoints` without `xxl`.
- `button-variant()` with three or more positional arguments, and imports of partials Bootstrap 5 removed (`custom-forms`, `input-group`, `mixins/hover`, `utilities/spacing`, …).
- Color functions and maths on the 117 Bootstrap 4 variables that are CSS `var()`s in 5.3 (`darken($dropdown-bg, 5%)`, `$card-border-width * 2`, `-$input-border-radius`), with the Sass variable that holds the same value (`$body-bg`, `$border-width`, …). These fail to compile or give invalid CSS. `calc()` and plain use are fine, and variables your project sets itself are skipped.
- `make-col-ready()` with a custom gutter (the argument is dropped; set the gutter on the row), and `font-size()` / `rfs()` with `$important: true`.

The report also lists optional Sass settings that bring back Bootstrap 4's gutters, link underlines, navbar and breadcrumb padding, and badge size, which no class rename can restore. `.navbar-dark`, `.dropdown-menu-dark`, `.btn-close-white` and `.carousel-dark` are left alone: they still work in 5.3, and `data-bs-theme="dark"` would also darken what's inside them. `migrate-sass.mjs` handles the Dart Sass deprecations separately.

### BootstrapVueNext 1.4

The component rules follow BootstrapVueNext 1.4, checked against its type definitions. Releases before 1.0 named some props differently.

**Fixed automatically:**

| BootstrapVue | BootstrapVueNext | Why |
|---|---|---|
| `<b-dropdown right>`, `dropup`, `dropright`, `dropleft` (also `<b-nav-item-dropdown>`) | `placement="bottom-end"`, `top-start`, `right-start`, `left-start` | Direction props are gone |
| `<b-tabs v-model="i">`, `:value` / `@input` | `v-model:index`, `:index` / `@update:index` | `v-model` is now the active tab's id |
| `<b-carousel>` `value` / `@input` | `model-value` / `@update:model-value` | |
| `@change` on `<b-form-checkbox>`, `-radio`, their groups, `<b-form-select>`, `<b-form-rating>`, `<b-pagination>` | `@update:model-value` | `change` is no longer emitted, so the handler got the browser's event (or never ran) |
| `<b-navbar type="dark">` | `class="navbar-dark"` | No `type` prop: the text went dark on a dark background |
| `<b-sidebar>` | `<b-offcanvas body-scrolling>`, plus `no-backdrop` unless it had `backdrop` | The offcanvas has a backdrop and locks scrolling by default |
| `<b-toast no-auto-hide>` | `no-auto-hide` removed | Toasts stay open by default |
| `<b-card img-left>`, `<b-card-img bottom>`, `<b-img center>` | `img-placement="start"`, `placement="bottom"`, `class="d-block mx-auto"` | |
| BootstrapVue's aliases: `<b-btn>`, `<b-input>`, `<b-select>`, `<b-textarea>`, `<b-checkbox>`, `<b-radio>`, `<b-dd>`, `<b-dd-item>`, `<b-nav-item-dd>`, `<b-file>`, `<b-tags>`, `<b-datepicker>`, … (39 in all) | `<b-button>`, `<b-form-input>`, `<b-form-select>`, `<b-form-textarea>`, `<b-form-checkbox>`, `<b-form-radio>`, `<b-dropdown>`, `<b-dropdown-item>`, `<b-nav-item-dropdown>`, … | Also in imports (`BBtn` → `BButton`). Done first, so every other rule applies to them |
| `this.$refs.tip.$emit('open')` / `'close'` on a `<b-tooltip>` / `<b-popover>`, `$refs.carousel.setSlide(i)` / `.start()`, `$refs.input.select()` (also `setSelectionRange`, `checkValidity`, …) | `.show()` / `.hide()`, `.slideTo(i)` / `.resume()`, `$refs.input.element.select()` | Refs whose component the SFC's template shows, in scripts and event handlers |
| `<b-img-lazy>`, `<b-card-img-lazy>`, `<b-card-sub-title>`, `<b-button-close>` | `<b-img lazy>`, `<b-card-img lazy>`, `<b-card-subtitle>`, `<b-close-button>` | Also in imports |
| `hide-goto-end-buttons`, `hide-ellipsis` (`<b-pagination>`), `label-sr-only` (`<b-form-group>`), `link-classes` (`<b-nav-item>`), `title-link-attributes` (`<b-tab>`), `stars` (`<b-form-rating>`), `sub-title` (`<b-card>`) | `no-goto-end-buttons`, `no-ellipsis`, `label-visually-hidden`, `link-class`, `title-link-attrs`, `length`, `subtitle` | Renamed props |
| `<b-table>` `selected-variant`, `sort-direction`, `table-variant` | `selection-variant`, `initial-sort-direction`, `variant` | |
| `<b-table>` `filter-debounce`, `filter-included-fields`, `tbody-tr-attr` (also `<b-table-lite>`), `<b-thead head-variant>`, `<b-tfoot foot-variant>` | `debounce`, `filterable`, `tbody-tr-attrs`, `variant` | |
| `<b-card-header>`, `-footer`, `-body`, `<b-card-title>`, `<b-card-sub-title>`, `<b-card-text>`: `header`, `header-tag`, `header-bg-variant`, `body-text-variant`, `title-tag`, `text-tag`, … | `text`, `tag`, `bg-variant`, `text-variant`, …, and `header-class` / `footer-class` / `body-class` merged into `class` | The card parts dropped their prefixes |
| `<b-sidebar>` `no-enforce-focus`, `no-slide`, `close-label`, `sidebar-class`, `bg-variant="dark"`, `text-variant="light"` | `no-trap`, `no-animation`, `header-close-label`, `class`, `class="bg-dark text-light"` | The offcanvas has no variant props |
| `<b-alert dismiss-label>`, `<b-alert fade>`, `<b-collapse appear>`, `<b-dropdown-group header-classes>`, `<b-button-group aria-role>`, `<b-skeleton-table hide-header>` | `close-label`, removed (alerts fade by default), `initial-animation`, `header-class`, `role`, `no-header` | |
| `<b-avatar badge-top badge-left>` | `badge-placement="top-start"` | |
| `<b-card overlay>` | `img-placement="overlay"` | |
| `<b-popover content>`, `custom-class`, `container="app"` (the last two also on `<b-tooltip>`) | `body`, `class`, `teleport-to="#app"` | `teleport-to` takes a CSS selector |
| `<b-tooltip>` / `<b-popover>` `placement="topleft"`, `boundary="window"`, `boundary="scrollParent"` (also on dropdowns) | `placement="top-start"`, `boundary="viewport"`, removed (the default) | Floating UI names; string literals in bound values too |
| `<b-form-select :options="{ a: 'Apple' }">` (also checkbox and radio groups, datalists) | `:options="[{ value: 'a', text: 'Apple' }]"` | Options are arrays only. Objects that aren't plain strings are reported |
| `<b-toast static>` | `<b-toast>` | BootstrapVueNext toasts render in place |
| `<b-table :items="loadRows">`, where `loadRows` is a method or function in the SFC | `:provider="loadRows"` | Reported too: the provider's arguments changed |
| Table field `{ key: 'name.first' }`, or `'name.first'` in a `fields` array | `{ key: 'name.first', accessor: (item) => item.name?.first }` | BootstrapVueNext reads `item[key]`, so a nested key showed nothing |
| Table field `formatter: (value, key, item) => …`, `formatter(value) {…}`, `formatter: fmt` | `formatter: ({ value, key, item }) => …`, `formatter({ value }) {…}`, `formatter: ({ value, key, item }) => fmt(value, key, item)` | The formatter gets one object. In TypeScript the parameter is typed `any` |
| `<b-icon-dice1>`, `icon="grid3x3-gap"`, `BIconLink45deg` | `bi-dice-1`, `bi-grid-3x3-gap`, `bi-link-45deg` | The 48 names bootstrap-icons writes with a hyphen; `cloud-haze1` becomes `bi-cloud-haze` and is reported |
| `<b-carousel>` `label-next`, `label-prev`, `label-goto-slide`, `@sliding-start`, `@sliding-end` | `controls-next-text`, `controls-prev-text`, `indicators-button-label`, `@slide`, `@slid` | |
| Slots `#modal-*`, `#dismiss`, `#toast-title`, `#emptyfiltered`, `#row-details` | `#*`, `#close`, `#title`, `#empty-filtered`, `#row-expansion` | On the components that renamed them |
| `<b-table>` slot data `toggleDetails`, `detailsShowing` | `toggleExpansion`, `expansionShowing` | `{ toggleDetails }` becomes `{ toggleExpansion: toggleDetails }`, so the slot's code is unchanged |

**Reported for review:** bound direction props on dropdowns, `@change` on `<b-form-input>` (it now gets the browser's event), `<b-toast>` auto-hiding (set the `v-model` to a number of milliseconds), `toaster`, `<b-carousel>` handlers (they now get a `BvCarouselEvent`), and `<b-pagination-nav>` and `<b-toaster>`, which BootstrapVueNext doesn't have. `<b-form-datepicker>`, `<b-calendar>` and `<b-form-timepicker>` are reported with their replacements, `<b-date-picker>` and `<b-time-field>`, whose values are `@internationalized/date` objects rather than strings. The report's setup snippet wraps App.vue in `<BApp>`, which `useModal()` and `useToast()` need.

Also reported, each with what to do instead:

- Raw-HTML props (`html`, `*-html`, `html-field`) on every component but `<b-modal>`, whose ones `migrate-to-vue3.mjs` converts.
- The Vue Router 4 link props `append`, `event` and `exact-path-active-class`, as well as `exact` and `exact-path`.
- Props with no replacement: `<b-table table-class>` (only `<b-table-lite>` keeps it), `<b-dropdown block popper-opts toggle-tag>`, `<b-form-rating icon-*>`, `<b-table no-sort-reset sort-compare-locale filter-ignored-fields tbody-transition-*>`, `<b-sidebar z-index backdrop-variant no-close-on-route-change>`, `<b-popover disabled fallback-placement variant>`, `<b-avatar icon badge-offset>`, `<b-form-input no-wheel>`, `<b-button-close content text-variant>`, `<b-skeleton type height>` and a few more.
- `<b-form-rating>`'s `#icon-empty`, `#icon-full` and `#icon-half` slots: the default slot draws every star.
- Events that are gone: `<b-table @sort-changed @refreshed>`, `<b-tabs @changed>`, and `@enabled` / `@disabled` on tooltips and popovers. `@row-selected` now gets one row at a time; the selected rows are `v-model:selected-items`.
- `v-b-tooltip` / `v-b-popover` modifiers the directive ignores (`.d500`, `.o10`, `.topleft`, `.nofade`, `.html`, `.v-danger`, a `:container` argument), with the value to pass instead, e.g. `{ delay: 500, placement: 'top-start' }`.
- Sidebars without `bg-variant` / `text-variant`: BootstrapVue made them `bg-light text-dark`.
- `<b-toast>` in a template: BootstrapVue moved it into a toaster at the top right, BootstrapVueNext renders it where it is (wrap it in a `.toast-container`, or use `useToast()`).
- Table field formatters given as a method name (`formatter: 'fmt'`): BootstrapVueNext takes functions only.
- `:options` objects that aren't plain strings.
- `v-b-scrollspy`: it watches the direct children with an id of the content element, and ignores BootstrapVue's offset and method modifiers.
- Elements other than columns directly inside a `.row` or `<b-row>`: Bootstrap 5 gives them `width: 100%`, so they span the row. Your own components, `w-100` row breaks and elements with a bound `:class` are left out.
- BootstrapVue's Sass variables (`$b-*`, `$bv-*`), which BootstrapVueNext doesn't read.
- portal-vue's `<portal>`, `<portal-target>` and imports: Vue 3 has `<Teleport>`.
- `$refs.tabs.activateTab()`, `nextTab()`, … (`BTabs` has no methods; use `v-model:index`), and `$emit('enable' | 'disable')` on tooltip and popover refs.
- Vue Test Utils' `createLocalVue()` and `localVue.use(BootstrapVue)`: plugins go in `mount(C, { global: { plugins: [createBootstrap()] } })`.

### BootstrapVue classes in your CSS

BootstrapVue rendered classes of its own that BootstrapVueNext doesn't, so CSS rules aimed at them stop matching without an error. Selectors are renamed where BootstrapVueNext renders an equivalent:

| BootstrapVue | BootstrapVueNext |
|---|---|
| `.b-sidebar`, `-header`, `-body`, `-backdrop`, `.b-sidebar-right` | `.offcanvas`, `-header`, `-body`, `-backdrop`, `.offcanvas-end` |
| `.b-toast .toast`, `.b-toast`, `.b-toaster` | `.toast`, `.toast`, `.toast-container` |
| `.b-tooltip`, `.b-popover` | `.tooltip`, `.popover` |
| `.b-rating`, `.b-rating-star`, `.b-rating-value` | `.b-form-rating`, `.b-form-rating-item`, `.rating-value-text` |
| `.b-dropdown-text`, `.b-table-caption-top`, `.card-img-left` / `-right` | `.dropdown-item-text`, `.caption-top`, `.card-img-start` / `-end` |
| `.b-skeleton`, `-animate-wave`, `-animate-fade` | `.placeholder`, `.placeholder-wave`, `.placeholder-glow` |

The rest are reported with what to target instead: variant classes (`.b-toast-danger`, `.b-tooltip-dark`), toaster positions, `.b-sidebar-outer` / `-footer`, `.b-table-details` and the selection classes, `.b-form-tags-field`, `.b-dropdown-form`, `.b-custom-control-lg`, `.media-aside`, the calendar and time classes, and the icon animations. Only selectors change: markup naming these classes is left alone.

### Deep selectors and Bootstrap's JavaScript

- `.a >>> .b`, `.a /deep/ .b`, `.a::v-deep .b` and `::v-deep(.b)` become `.a :deep(.b)`, Vue 3's form (the old ones are deprecated). `::v-deep` around nested Sass rules is reported, and comments are left alone.
- `[data-toggle]`, `[data-dismiss]`, `[data-ride]`, `[data-spy]` and `[data-slide]` selectors in script strings become `[data-bs-*]`, to match the markup.
- Reported: `import $ from 'jquery'`, jQuery plugin calls (`$('#m').modal('show')`, `.tooltip()`, …), and imports of Bootstrap's own JavaScript (`bootstrap`, `bootstrap/dist/js/*`, `bootstrap/js/dist/*`), which BootstrapVueNext doesn't need. The report suggests removing `jquery` from package.json, so these would break.

### Setup and Vue 3 templates

`createBootstrap()` doesn't register components or directives the way `Vue.use(BootstrapVue)` did, so the report shows the `unplugin-vue-components` setup with `BootstrapVueNextResolver`, and installs it. It also warns about a Vue older than 3.5.13 and about a `portal-vue` that your own code may still use.

Vue 3 renamed the transition classes `.x-enter` / `.x-leave` to `.x-enter-from` / `.x-leave-from`. Selectors are renamed where the stylesheet has the same transition's `-active` or `-to` classes, and `<transition enter-class leave-class>` becomes `enter-from-class` / `leave-from-class`.

Three more Vue 3 template changes:

- A `<template v-for>` whose children carry the key doesn't compile in Vue 3. When every child has the same key, it moves to the `<template>`; different keys are reported.
- `is` on a plain element needs a `vue:` prefix: `<tr is="my-row">` becomes `<tr is="vue:my-row">`. A bound `:is` there is reported.
- `v-if` next to `v-for` now runs first, so it is reported when it uses the loop's variables.

## migrate-slots.mjs

Scans `.vue`, `.html`, `.js` and `.ts` files, skipping `node_modules` and `dist`. It works on its own, so you can copy it into any project.

```bash
node migrate-slots.mjs ../my-app/src
```

```bash
node migrate-slots.mjs --write ../my-app/src
```

**Fixed automatically:**

| Vue 2 | Vue 3 |
|---|---|
| `<div slot-scope="x">` | `<template v-slot="x"><div>` |
| `<template slot-scope="x">` / `<template scope="x">` | `<template v-slot="x">` |
| `<span slot="name">` (+ `slot-scope="x"`) | `<template v-slot:name="x"><span>` |
| `<i :slot="expr">` | `<template v-slot:[expr]><i>` |
| `slot="default"` without a scope | Attribute removed (it already is default content) |
| Several elements with `slot="name"` (Vue 2 combined them) | Merged into one `<template v-slot:name>`, in their original order |
| `this.$scopedSlots` | `this.$slots` |
| `<b-modal>` slots | `modal-title` → `title`, `modal-header` → `header`, `modal-header-close` → `header-close`, `modal-footer` → `footer`, `modal-ok` → `ok`, `modal-cancel` → `cancel`, `modal-backdrop` → `backdrop` |
| `<b-alert>` / `<b-toast>` / `<b-table>` slots | `dismiss` → `close`, `toast-title` → `title`, `emptyfiltered` → `empty-filtered`, `row-details` → `row-expansion` (also on `<b-table-lite>`) |

`v-if` / `v-else` on a slot element without a scope moves to the `<template v-slot>`, so the slot doesn't exist when the condition is false. With `slot-scope` it stays on the element, because it may read the slot data. `v-for` moves to the template when the slot name is dynamic, because the name may read the loop variable.

**Reported for review:**

- `$slots.x` used as a VNode array, in scripts or templates (`$slots.x.length`, `$slots.x[0]`, `v-for="n in $slots.x"`, `this.$slots.x || []`): Vue 3 slots are functions, so call `$slots.x?.()`. Calls and conditions like `v-if="$slots.x"` aren't reported.
- Render functions and JSX: `scopedSlots` in `h()` data or JSX, `slot:` in `h()` data, functional components' `context.slots()`, and `slot=` in JSX or quoted template strings.
- Slot data that changed in BootstrapVueNext: `close` → `hide` on `<b-collapse>`, `columns` on `<b-table>`'s `table-colgroup`, `dropAllowed` on `<b-form-file>`'s `drop-placeholder`, and `inputHandlers` on `<b-form-tags>`.
- Template cases that need a decision:
  - a slot inside a plain `<template v-if>`;
  - a slot under a native HTML element (probably a web-component `slot` attribute);
  - a component that already has its own `v-slot`;
  - duplicate scoped or dynamic slots;
  - a scoped default slot next to loose children (Vue 3 rejects that);
  - a `v-if` / `v-else` chain mixing a slot with other content (Vue 3 rejects that);
  - a slot written with escaped quotes (`slot=\"x\"`) in a template string;
  - `<template lang="pug">`.

The BootstrapVue slot lists come from BootstrapVueNext's migration guide, so a change the guide doesn't mention won't be found. Slots on your own components aren't checked for renames. Line numbers refer to the files before the run, and running it twice is safe. It parses tags itself rather than using a full Vue parser, so check the output of unusual templates.

## find-slots.mjs

Only reports: it can't change any files. It uses the same rules as `migrate-slots.mjs`, so keep the two in the same folder. Every row is `file:line`.

```bash
node find-slots.mjs ../my-app/src
```

```bash
node find-slots.mjs --manual ../my-app/src
```

- `auto` rows are what `migrate-slots.mjs --write` would change.
- `manual` rows are changes you make yourself, shown with the source line.
- `--manual` shows only the `manual` rows.

It ends with totals by type. Some `manual` rows can be false alarms, such as slot-like text inside an ordinary string, so check them against the source line.

## migrate-to-vue3.mjs

Needs `migrate-slots.mjs` next to it, because it uses that script's template slot conversion.

```bash
node migrate-to-vue3.mjs ../my-app/src
```

```bash
node migrate-to-vue3.mjs --write ../my-app/src
```

**Fixed automatically** (`fix` lines):

| Change | Example |
|---|---|
| Template slots | The same conversion as `migrate-slots.mjs` |
| `<b-modal>` props | `hide-header-close` → `no-header-close`, `hide-footer` → `no-footer`, `hide-header` → `no-header`, `hide-backdrop` → `no-backdrop`, `no-enforce-focus` → `no-trap`, `title-sr-only` → `title-visually-hidden`, `auto-focus-button` → `focus` |
| `<b-modal>` v-model | `:visible` → `:model-value`, `:visible.sync` → `v-model`, `@change` → `@update:model-value` |
| Modal event code | `'headerclose'` → `'close'`, `BvModalEvent` → `BvTriggerableEvent` |

Prop renames only apply on `<b-modal>` / `<BModal>`.

#### Why not just `color.adjust()`

Sass's warning suggests `color.adjust($c, $lightness: -10%)` for `darken($c, 10%)`, which is also what `sass-migrator color` writes. The CSS isn't always the same:

- `darken()` and `lighten()` stopped at black and white, but `color.adjust()` doesn't. `darken(#333, 30%)` was `black`, while `color.adjust(#333, $lightness: -30%)` is `hsl(0, 0%, -10%)`. `color.to-gamut(…, $method: clip)` brings that back to `black`, and it leaves colors already in range alone.
- `saturate()` and `desaturate()` stopped at 0% and 100% saturation. Clipping an out-of-range saturation gives a different color, so the saturation is clamped instead, which repeats the color expression.
- `red()`, `green()` and `blue()` returned whole numbers, and `color.channel()` doesn't: `red(mix(#fff, #000, 33%))` was `84`, not `84.15`. That matters in contrast calculations like Bootstrap 4's `color-yiq()`. `hue()`, `saturation()`, `lightness()`, `whiteness()` and `blackness()` weren't rounded, so they stay as plain `color.channel()`.

The tests compile the old and new code with Dart Sass and compare the CSS, using colors that hit those limits. For a color written in the newer CSS syntax, such as `hwb(100 20% 30%)` or `lab()`, a result at a limit can come out in different notation (`black` instead of `hwb(none 0% 100%)`). It is the same color.

**Reported for review** (`review` lines, never changed):

- Removed `<b-modal>` props: `static`, `return-focus`, `ignore-enforce-focus-selector`, `header-close-content`, `title-html`, `ok-title-html`, `cancel-title-html`, `header-tag`, `footer-tag`, `aria-label`, `no-stacking`. Each line names the replacement.
- `$bvModal.show/hide/msgBoxOk/msgBoxConfirm`, `$root.$emit('bv::show::modal')` and `$root.$on('bv::modal::...')`, and `.vueTarget`.
- `Vue.use(VeeValidate)`.
- Components still on the Vue 2 `v-model` contract (`value` prop + `$emit('input')`, or a `model` option), plus every place they're used with `v-model`.

It doesn't update modal defaults set outside a `<b-modal>` tag: `Vue.use(BootstrapVue, { BModal: {...} })`, objects passed with `v-bind`, or `msgBox` options.

## migrate-typeahead.mjs

Needs `migrate-slots.mjs` and `migrate-to-vue3.mjs` next to it, because it uses their helpers. Run it after `migrate-slots.mjs`, which converts the old `slot="suggestion"` syntax it expects.

```bash
node migrate-typeahead.mjs ../my-app/src
```

```bash
node migrate-typeahead.mjs --write ../my-app/src
```

The two packages share no code, so where it can, it keeps the Vue 2 behavior rather than just renaming things. [docs/typeahead-vue2-vs-vue3.md](docs/typeahead-vue2-vs-vue3.md) explains each difference. It finds the component by its import name and the names it's registered under, including global registration in another file, and leaves the tag name as it is.

**Fixed automatically** (`fix` lines):

| Vue 2 | Vue 3 |
|---|---|
| `from 'vue-bootstrap-typeahead'`, plus its `src/` and `dist/*.js` paths | `from 'vue3-bootstrap-typeahead'` |
| `import '.../VueBootstrapTypeahead.css'` | Removed: the new package has no stylesheet |
| `data`, `maxMatches`, `minMatchingChars`, `serializer` | `items`, `maxItems`, `minInputLength`, `itemProjection` |
| `:serializer="s => s.name"` | `:item-projection="s => (s == null ? '' : s.name)"`, because it's also called on an empty model |
| `input-class="x"` | `input-class="form-control x"`, because the new prop replaces `form-control` |
| `size="lg"` | `form-control-lg` in `input-class` |
| `background-variant="dark" text-variant="white"` | `dropdown-item-class="dropdown-item bg-dark text-white"` |
| No `max-matches` | `:max-items="10"`, the old default |
| A list as wide as the input | `dropdown-menu-class="dropdown-menu w-100"` |
| `v-model` with string items | Adds `allow-new immediate`, so the model is still the typed text |
| `:value`, `@input` | `:model-value`, `@update:model-value` |
| `@hit="x = $event"` with no `v-model` | `v-model="x"` |
| `#suggestion="{ data, htmlText }"` | `#item="{ item: data, itemProjection, boldMatchText }"`, with `htmlText` replaced by an escaped expression |
| No suggestion slot | Adds an `#item` slot that escapes the row like Vue 2 did: the new component's own rows are unescaped HTML |

If you trust your items, you can delete the added `#item` slots.

**Reported for review** (`review` lines, never changed):

- `v-model` with object items: it now holds the picked item, so it can't also hold the search text. The line names the `@hit` target to use, when there is one.
- `@hit` that isn't a plain assignment, or that sits next to a text `v-model`.
- Data fetched from a watcher on the `v-model` value, or in `@input`: pass a function to `items`.
- A `serializer` that isn't a one-line arrow function: it must return `''` for `null`.
- `prepend` and `append`, as props or slots. The line gives the classes to use.
- A bound `size`, `background-variant` or `text-variant`, and `bg-*` hiding the keyboard selection.
- A typeahead inside a `<form>`: Enter no longer submits it.
- `$refs.x` on the component: `inputValue` and `$refs.input` are gone.
- `.vbst-item` and `.vbt-autcomplete-list` in `.vue` and script files, stylesheet imports in a `<style>` block, other deep imports, `Vue.component(...)`, `() => import(...)`, unpkg links, `v-bind="object"`, and `<template lang="pug">`.
- A `#suggestion` slot it can't rewrite, such as one passing its whole scope on with `v-bind`.

It doesn't change `package.json`, so swap the package yourself. Keep `vue` at 3.5.40 or newer and check that `npm ls vue` shows one copy: with a second copy the component shows no list and reports no error.

```bash
npm uninstall vue-bootstrap-typeahead
```

```bash
npm install vue3-bootstrap-typeahead
```

It doesn't read `.css` or `.scss` files, so search those for the old class names. Line numbers refer to the files before the run, and running it twice is safe.

## migrate-sass.mjs

Fixes two deprecations that Dart Sass 3 will turn into errors: the global color functions, and `@import`. It reads `.scss` and `.sass` files, plus `<style lang="scss">` and `<style lang="sass">` blocks in `.vue` files, and skips `node_modules`, `dist`, `build`, `coverage`, `out` and dot-directories. It works on its own, so you can copy it into any project.

### Color functions

Dart Sass 1.79 deprecated the global color functions listed below (the `color-functions` deprecation). The script replaces each call with `sass:color` code that gives the same CSS. That isn't always the plain `color.adjust()` Sass's warning suggests (see [Why not just `color.adjust()`](#why-not-just-coloradjust)).

```bash
node migrate-sass.mjs ../my-app/src
```

```bash
node migrate-sass.mjs --write ../my-app/src
```

**Fixed automatically** (`fix` lines):

| Before | After |
|---|---|
| `darken($c, 10%)` / `lighten($c, 10%)` | `color.to-gamut(color.adjust($c, $lightness: -10%), $method: clip)` / the same with `10%` |
| `desaturate($c, 10%)` / `saturate($c, 10%)` | `color.change($c, $saturation: math.clamp(0%, color.channel($c, "saturation", $space: hsl) - 10%, 100%))` / the same with `+ 10%` |
| `adjust-hue($c, 30deg)` | `color.adjust($c, $hue: 30deg)` |
| `transparentize($c, .2)` / `fade-out($c, .2)` | `color.adjust($c, $alpha: -.2)` |
| `opacify($c, .2)` / `fade-in($c, .2)` | `color.adjust($c, $alpha: .2)` |
| `red($c)` / `green($c)` / `blue($c)` | `math.round(color.channel($c, "red", $space: rgb))`, and so on |
| `hue($c)` / `saturation($c)` / `lightness($c)` | `color.channel($c, "hue", $space: hsl)`, and so on |
| `color.red($c)` … `color.whiteness($c)` / `color.blackness($c)` | `math.round(color.channel($c, "red", $space: rgb))` … `color.channel($c, "whiteness", $space: hwb)` (the `color-4-api` deprecation, same fix) |
| `darken($c, 10)` | `… $lightness: -10% …`: the unit Sass assumed is now written out (also for `saturate()` and `desaturate()`) |
| `darken($c, $amount)` | `… $lightness: -$amount …` |
| `darken($c, math.div($a, 2))` | `… $lightness: -(math.div($a, 2)) …`: `-math.div(…)` wouldn't parse |
| `darken($color: $c, $amount: 5%)` | `color.to-gamut(color.adjust($c, $lightness: -5%), $method: clip)` |
| `darken(lighten($c, 5%), 10%)` | Both calls, inner one first |

`saturate()` with one argument is CSS's filter function (`filter: saturate(150%)`), so it stays. `fade_out()` and `adjust_hue()` count as the same functions, as they do in Sass. `color.channel()` and `color.to-gamut()` need Dart Sass 1.79 or newer, the version that started the warnings.

It also adds `@use "sass:color";` to each file or `<style>` block it changes, and `@use "sass:math";` when it used `math.round()` or `math.clamp()`. They go after the `@use`, `@forward` and `@charset` rules already at the top, or before everything else when there are none, because Sass requires `@use` before any `@import`. If the file already loads `sass:color` or `sass:math`, its namespace is used (`as c` gives `c.adjust()`). If another module already takes the `color` or `math` namespace, the new rule is `@use "sass:color" as sass-color` or `@use "sass:math" as sass-math`.

It skips comments, plain strings, `@include darken(…)`, `-darken(…)`, `my-darken(…)`, `$darken`, and `x.red(…)` from any module other than the file's own `sass:color`, but converts calls inside `#{…}` interpolation. A `.sass` file gets `@use "sass:color"` with no semicolon.

**Reported for review** (`review` lines, never changed):

- Calls it can't read: `darken($args...)`, a missing amount, extra or unknown arguments.
- A `%` amount in `transparentize()`, `opacify()`, `fade-in()` or `fade-out()`: they take a number from 0 to 1, and `color.adjust()` reads `$alpha: 50%` as `0.5`, so write the number you meant.
- A project function with one of these names, such as `@function darken` or `@function red`: it overrides Sass's version, so calls to it are left alone in every file.
- A build config (`vite.config.*`, `vue.config.*`, `nuxt.config.*`, `webpack.config.*` or `quasar.config.*` next to the nearest `package.json`) whose Sass `additionalData` or `prependData` contains `@import`. The build puts that text before every `<style>` block and every `.scss` file imported from JavaScript, so the added `@use` would fail with "@use rules must be written before any other rules". Change the `@import "x"` there to `@use "x" as *`. The same section also flags an `additionalData` that already loads `sass:color` or `sass:math`, because Sass rejects loading them twice.

A variable lightness amount with no unit (`$step: 5`) stays as it is, and newer Dart Sass warns about it in `color.adjust()`: give the variable a `%`. Global functions that only the later `global-builtin` deprecation covers, such as `alpha()`, `opacity()`, `mix()`, `grayscale()`, `adjust-color()` and `map-get()`, aren't changed here. `--imports` changes them in `.scss` files, because `sass-migrator` does. Line numbers refer to the files before the run, and running it twice is safe.

### @import → @use (`--imports`)

`@import` can't simply be renamed. With `@use`, a file only sees what it loads itself, its members get a namespace, and variables set before an import have to be passed with `with (…)`. Sass's official [sass-migrator](https://sass-lang.com/documentation/cli/migrator/) works all of that out, so this mode runs it and adds the parts it doesn't cover. Install it in your app first, or run `npm install` in this repo; the script uses this repo's copy when the app has none:

```bash
npm install --save-dev sass-migrator
```

Pass the app folder (or `src`), and run it with your app committed. `--write` refuses to run with uncommitted changes, so that `git diff` shows exactly what changed:

```bash
node migrate-sass.mjs --imports ../my-app
```

```bash
node migrate-sass.mjs --imports --write ../my-app
```

What it does:

1. **Copies your stylesheets to a temporary folder** and runs `sass-migrator module --migrate-deps` there, on every `.scss` / `.sass` file that no other stylesheet loads. The migrator also converts the files those load. So a dry run never touches your files. `sass-migrator` can't resolve `@/` or `~` paths, so the copy uses relative paths instead, and the originals are put back afterwards. The copy also has LF line endings, because with CRLF `sass-migrator` leaves blank lines where it removed variables and writes its new lines with LF. Files that had CRLF get CRLF back.
2. **Skips any file tree that loads a package's Sass**, such as `~bootstrap/scss/…`, and says which. Bootstrap 5 still builds its Sass with `@import`, so its functions, variables and mixins don't work loaded one at a time with `@use`. Keep those `@import` rules, and silence the warning with `silenceDeprecations: ['import']` in your Sass options until Bootstrap supports `@use`. To let `sass-migrator` try anyway, pass `--include-packages`, which also gives it `node_modules` as a load path.
3. **Converts `@import` at the top of `.vue` `<style>` blocks** to `@use "…" as *`, which `sass-migrator` can't do. `as *` keeps `$primary` and every other name unprefixed. An `@import` stays and is reported when it:
   - loads a package, or comes after one;
   - comes after other rules or variables (`@use` must come first, and variables set before it may be configuration);
   - is nested inside a rule (use `meta.load-css()`);
   - loads a file the script can't find.

   Plain CSS imports (`url(…)`, `.css`, media queries) stay; they aren't deprecated.
4. **Converts `additionalData`** in `vite.config.*`, `vue.config.*`, `nuxt.config.*`, `webpack.config.*` or `quasar.config.*`, when every `@import` in it loads an `@/` file: `@import "@/styles/variables";` becomes `@use "@/styles/variables" as *;`. An `additionalData` that loads Bootstrap, or is built from JavaScript, is reported instead.
5. **Compiles before and after with your app's Dart Sass** (`sass` or `sass-embedded`, or this repo's copy if the app has none installed): every entry stylesheet and every `.vue` `<style>` block, each with `additionalData` in front as the build adds it, resolving `@/` and `~` as the build does. Each one is reported as same CSS, `changed` (it compiles, but the CSS differs, for example because `@use` loads a file once where `@import` repeated it), `broken`, or `unchecked` (it didn't compile on its own before either, such as a partial that relies on `additionalData`). **If anything is `broken`, `--write` writes nothing**; `--force` writes anyway.

Arguments after `--` go to `sass-migrator`, for example `--forward=all` or `--remove-prefix=app-`:

```bash
node migrate-sass.mjs --imports ../my-app -- --forward=all
```

`sass-migrator module` also moves global built-in functions to their modules (`map-get()` → `map.get()`, plus `@use "sass:map"`), which fixes the `global-builtin` deprecation in `.scss` files. Run the color-function fix first, or it turns `red()` into `color.red()`, which is itself deprecated.

A stylesheet that sets variables before importing the file that `additionalData` also loads (the usual way to theme an app) can't be migrated as it is. `sass-migrator` turns it into `@use "variables" with ($primary: …)`. Sass then rejects it, because `additionalData` has already loaded that module, so the compile check reports it as `broken` and `--write` writes nothing. Move those values into the module's own defaults, or into a file that does `@forward "variables" with (…)` and that `additionalData` loads instead, then run it again.

The compile check treats every entry stylesheet as imported from JavaScript, so it gets `additionalData`, and compiles a `<style lang="sass">` block without it. Build the app afterwards.

## Tests

The scripts have no dependencies. The tests use Vue's template compiler to check that converted templates are valid. Most `--imports` tests use stand-ins for `sass-migrator` and Dart Sass, so they check this script's own steps.

`sass` and `sass-migrator` are dev dependencies. When they're installed, more tests run: the color tests compile the converted Sass and compare it with the original, and the `--imports` tests migrate a sample app with the real `sass-migrator`. Without them, those tests are skipped.

```bash
npm install
```

```bash
npm test
```
