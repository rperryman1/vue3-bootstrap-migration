#!/usr/bin/env node
/**
 * bs5-migrate: codemod from BootstrapVue (Bootstrap 4, Vue 2) to BootstrapVueNext (Bootstrap 5, Vue 3).
 *
 *   node bs5-migrate.mjs <project-dir | file> [options]
 *
 *   --write             apply the changes. Without it nothing in the project changes except the report.
 *   --diff              print every changed line
 *   --icons=font|keep   font (default): turn <b-icon> into bootstrap-icons <i class="bi bi-…">
 *                       keep: leave icons alone and list them in the report
 *   --report=<file>     report path (default: <project-dir>/bs5-migration-report.md)
 *   --ignore=a,b        more directory names to skip (node_modules, dist, build, coverage, out and
 *                       dot-directories are always skipped)
 *   --force             write even with uncommitted git changes
 *
 * After a --write run, .bs5-migrate.json marks the project as migrated. A later run (for a newer
 * version's fixes) then skips the Sass breakpoint shift, the one edit that must only happen once.
 *
 * It rewrites .vue, .html, .js/.ts(x) and .css/.scss/.sass files: Bootstrap 4 classes, BootstrapVue
 * props, events and components, Vue 2 slot / .sync / .native syntax, imports and Sass helpers.
 * Whatever it cannot change safely goes into the report with file and line.
 * Node 18+, no dependencies.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const VERSION = '1.5.0';

// ─── Bootstrap 4 → 5 classes ─────────────────────────────────────────────────

// keep: the Bootstrap 5 replacement is a set of utilities rather than a renamed component, so the
// old class stays next to them as a hook for your own CSS (Bootstrap 5 no longer styles it).
// selector: false: renamed in markup, but your CSS rules for the old class are flagged instead of
// renamed, because the new class is a general utility that is used elsewhere too.
// cssNote: CSS rules for the old class are renamed and flagged with this note.
const CLASS_EXACT = {
  'text-muted': { to: 'text-body-secondary' },
  'text-black-50': { to: 'text-black text-opacity-50' },
  'text-white-50': { to: 'text-white text-opacity-50' },
  'dropright': { to: 'dropend' },
  'dropleft': { to: 'dropstart' },
  'carousel-item-left': { to: 'carousel-item-start' },
  'carousel-item-right': { to: 'carousel-item-end' },
  'no-gutters': { to: 'g-0' },
  'form-group': { to: 'mb-3', keep: true },
  'form-row': { to: 'row g-2', keep: true },
  'custom-select': { to: 'form-select' },
  'custom-select-sm': { to: 'form-select-sm' },
  'custom-select-lg': { to: 'form-select-lg' },
  'custom-control': { to: 'form-check' },
  'custom-checkbox': { to: '' },
  'custom-radio': { to: '' },
  'custom-switch': { to: 'form-switch' },
  'custom-control-inline': { to: 'form-check-inline' },
  'custom-control-input': { to: 'form-check-input' },
  'custom-control-label': { to: 'form-check-label' },
  'custom-range': { to: 'form-range' },
  'form-control-file': { to: 'form-control', selector: false },
  'form-control-range': { to: 'form-range' },
  'badge-pill': { to: 'rounded-pill', selector: false },
  'sr-only': { to: 'visually-hidden' },
  'sr-only-focusable': { to: 'visually-hidden-focusable' },
  'font-weight-bold': { to: 'fw-bold' },
  'font-weight-bolder': { to: 'fw-bolder' },
  'font-weight-normal': { to: 'fw-normal' },
  'font-weight-light': { to: 'fw-light' },
  'font-weight-lighter': { to: 'fw-lighter' },
  'font-italic': { to: 'fst-italic' },
  'text-monospace': { to: 'font-monospace' },
  'close': {
    to: 'btn-close',
    note: '.btn-close draws its own icon: remove the &times; content inside it.',
    cssNote: '.btn-close draws an SVG background image, so color, font-size and text-shadow no longer change it: use opacity, filter or the --bs-btn-close-* variables.',
  },
  'btn-block': { to: 'w-100', keep: true },
  'rounded-sm': { to: 'rounded-1' },
  'rounded-lg': { to: 'rounded-3' },
  'embed-responsive': { to: 'ratio' },
  'embed-responsive-item': { to: '' },
  'thead-dark': { to: 'table-dark', selector: false },
  'thead-light': { to: 'table-light', selector: false },
  'jumbotron': { to: 'p-5 mb-4 bg-light rounded-3', keep: true },
  'jumbotron-fluid': { to: 'rounded-0', keep: true },
  'media': { to: 'd-flex', keep: true },
  'media-body': { to: 'flex-grow-1', keep: true },
};

// Classes Bootstrap 5 removed without a drop-in replacement, with a hint.
const FILE_INPUT = 'use a plain <input type="file" class="form-control">.';
const CLASS_MANUAL = {
  'form-inline': 'lay the form out with row/col or d-flex utilities.',
  'input-group-prepend': 'move its children directly into .input-group.',
  'input-group-append': 'move its children directly into .input-group.',
  'custom-file': FILE_INPUT,
  'custom-file-input': FILE_INPUT,
  'custom-file-label': FILE_INPUT,
  'card-deck': 'use .row.row-cols-* with .col wrappers, or .card-group.',
  'card-columns': 'use the grid or a masonry layout.',
  'text-hide': 'hide the text another way.',
  'text-justify': 'use text-align: justify in your own CSS.',
  'pre-scrollable': 'use max-height + overflow-y: auto in your own CSS.',
  'btn-group-toggle': 'use .btn-check inputs.',
};

// Utility families: [what an added class is, what already sets the same thing]. An added utility
// is skipped when the element already sets that property, and a later one replaces an earlier one.
const FAMILIES = [
  [/^mb-/, /^(m|my|mb)-/],
  [/^p-/, /^p[xytbse]?-/],
  [/^g-/, /^g[xy]?-/],
  [/^w-/, /^w-/],
  [/^bg-/, /^bg-/],
  [/^rounded-\d/, /^rounded(-\d|$)/],
  [/^d-/, /^d-/],
  [/^flex-grow-/, /^flex-grow-/],
];

const VARIANT = 'primary|secondary|success|danger|warning|info|light|dark';
const VARIANT_RE = new RegExp(`^badge-(${VARIANT})$`);
const negativeNote = cls => `.${cls}: negative margins need $enable-negative-margins: true in Bootstrap 5.`;

// Returns { to, keep?, note?, cssNote?, selector? } for a rename ({ to: tok, note } when the class
// stays but needs a note), { flag } for manual work, or null.
function mapClassToken(tok) {
  if (Object.hasOwn(CLASS_EXACT, tok)) return CLASS_EXACT[tok];
  if (Object.hasOwn(CLASS_MANUAL, tok)) return { flag: `.${tok} is gone in Bootstrap 5: ${CLASS_MANUAL[tok]}` };
  let m;
  // ml-3 → ms-3, pr-md-0 → pe-md-0, ml-auto → ms-auto. A bare "ml-" is a prefix built on at runtime.
  if ((m = /^([mp])([lr])-((?:sm|md|lg|xl)-)?(n?[0-5]|auto)?$/.exec(tok))) {
    const to = `${m[1]}${m[2] === 'l' ? 's' : 'e'}-${m[3] ?? ''}${m[4] ?? ''}`;
    return { to, note: m[4]?.startsWith('n') ? negativeNote(to) : undefined };
  }
  if (/^m[tbxy]?-((?:sm|md|lg|xl)-)?n[1-5]$/.test(tok)) return { to: tok, note: negativeNote(tok) };
  if ((m = /^order-((?:sm|md|lg|xl)-)?([6-9]|1[0-2])$/.exec(tok))) {
    return { flag: `.${tok} is gone in Bootstrap 5, which only has order-0 to order-5, order-first and order-last: renumber, or use order-last.` };
  }
  if ((m = /^bs-(tooltip|popover)-(left|right)$/.exec(tok))) return { to: `bs-${m[1]}-${m[2] === 'left' ? 'start' : 'end'}` };
  if ((m = /^(float|text)-((?:sm|md|lg|xl)-)?(left|right)$/.exec(tok))) return { to: `${m[1]}-${m[2] ?? ''}${m[3] === 'left' ? 'start' : 'end'}` };
  if ((m = /^(border|rounded)-(left|right)(-0)?$/.exec(tok))) return { to: `${m[1]}-${m[2] === 'left' ? 'start' : 'end'}${m[3] ?? ''}` };
  if ((m = /^dropdown-menu-((?:sm|md|lg|xl)-)?(left|right)$/.exec(tok))) return { to: `dropdown-menu-${m[1] ?? ''}${m[2] === 'left' ? 'start' : 'end'}` };
  if ((m = VARIANT_RE.exec(tok))) return { to: `text-bg-${m[1]}`, selector: false };
  if ((m = /^embed-responsive-(\d+)by(\d+)$/.exec(tok))) return { to: `ratio-${m[1]}x${m[2]}` };
  if (/^(float|badge|dropdown-menu)-((sm|md|lg|xl)-)?$/.test(tok)) {
    return { flag: `"${tok}…" builds a class at runtime: check its values (left/right → start/end, badge-* → text-bg-*).` };
  }
  return null;
}

// BootstrapVue's own classes (from its CSS and the markup it rendered). BootstrapVueNext doesn't
// render them, so CSS rules aimed at them stop matching. In selectors they are renamed where
// BootstrapVueNext renders an equivalent class and flagged otherwise; markup is left alone.
const BV_CLASS_RENAMES = {
  'b-sidebar': 'offcanvas',
  'b-sidebar-header': 'offcanvas-header',
  'b-sidebar-body': 'offcanvas-body',
  'b-sidebar-backdrop': 'offcanvas-backdrop',
  'b-sidebar-right': 'offcanvas-end',
  'b-toast': 'toast',
  'b-toaster': 'toast-container',
  'b-tooltip': 'tooltip',
  'b-popover': 'popover',
  'b-rating': 'b-form-rating',
  'b-rating-star': 'b-form-rating-item',
  'b-rating-value': 'rating-value-text',
  'b-dropdown-text': 'dropdown-item-text',
  'b-table-caption-top': 'caption-top',
  'card-img-left': 'card-img-start',
  'card-img-right': 'card-img-end',
  'b-skeleton': 'placeholder',
  'b-skeleton-animate-wave': 'placeholder-wave',
  'b-skeleton-animate-fade': 'placeholder-glow',
};
const BV_CLASS_FLAGS = [
  [new RegExp(`^b-(toast|tooltip|popover)-(${VARIANT})$|^b-toast-solid$`), 'BootstrapVueNext has no variant classes here: give the component a class of your own and target that.'],
  [/^b-toaster-/, 'BootstrapVueNext places toasts in a .toast-container positioned with utilities (top-0 end-0 …): target .toast-container.'],
  [/^b-sidebar-outer$/, "BootstrapVueNext's offcanvas has no outer wrapper: move these styles to .offcanvas."],
  [/^b-sidebar-footer$/, 'the offcanvas footer has no class of its own: set footer-class on <b-offcanvas> and target that.'],
  [/^b-table-details$/, 'the row-expansion row has no class of its own: set details-td-class on <b-table> and target that.'],
  [/^(b-table-(select-range|selectable-no-click|selecting)|bg-b-table-default)$/, "BootstrapVueNext doesn't render it; check what the table looks like and re-target the rule."],
  [/^b-rating-/, "BootstrapVueNext's rating renders .b-form-rating-item stars: style those, or draw your own in its default slot."],
  [/^b-form-tags-field$/, 'BootstrapVueNext names this wrapper .b-from-tags-field (sic): target .b-form-tags-input, the input itself, if you can.'],
  [/^b-dropdown-form$/, 'set form-class on <b-dropdown-form> and target that.'],
  [/^b-skeleton-/, "BootstrapVueNext's placeholders use Bootstrap 5's .placeholder classes: re-target the rule."],
  [/^b-custom-control-(sm|lg)$/, 'Bootstrap 5 has no checkbox / radio sizes: size .form-check-input in your own CSS.'],
  [/^media-aside(-right)?$/, 'Bootstrap 5 dropped the media object: target your own d-flex markup.'],
  [/^(b-calendar|b-time)(-|$)|^b-form-btn-label-control$/, '<b-date-picker> / <b-time-field> render different markup: re-target the rule.'],
  [/^b-icon-animation-|^b-iconstack$/, 'bootstrap-icons are a font: animate or stack .bi elements with your own CSS.'],
  [/^bv-d-xs-down-none$/, "BootstrapVue's internal class: use d-none d-sm-block in the markup."],
];

// { to } or { flag, rule } for a BootstrapVue class in a selector, or null.
function mapBvClass(tok) {
  if (Object.hasOwn(BV_CLASS_RENAMES, tok)) return { to: BV_CLASS_RENAMES[tok] };
  const hit = BV_CLASS_FLAGS.find(([re]) => re.test(tok));
  return hit ? { flag: `.${tok} is BootstrapVue's own class, which BootstrapVueNext doesn't render: ${hit[1]}`, rule: 'bv-css' } : null;
}

const familyOf = cls => FAMILIES.findIndex(([added]) => added.test(cls));

// Maps every class in a space-separated list, keeping the surrounding whitespace.
function mapClassList(str, ctx) {
  const core = str.trim();
  if (!core) return str;
  const lead = str.slice(0, str.indexOf(core));
  const trail = str.slice(lead.length + core.length);
  const parts = core.split(/(\s+)/);
  const plan = parts.filter((_, i) => i % 2 === 0).map(tok => ({ tok, r: mapClassToken(tok) }));
  // .collapse.width (a horizontal collapse) is .collapse-horizontal in Bootstrap 5.
  if (plan.some(p => p.tok === 'collapse' || p.tok === 'collapsing')) plan.filter(p => p.tok === 'width').forEach(p => (p.r = { to: 'collapse-horizontal' }));
  if (!plan.some(p => p.r)) return str;
  // .sr-only.sr-only-focusable is .visually-hidden-focusable alone: Bootstrap 5's .visually-hidden
  // would keep the element hidden while it has focus.
  if (plan.some(p => p.tok === 'sr-only-focusable')) plan.filter(p => p.tok === 'sr-only').forEach(p => (p.r = { to: '' }));

  // Classes that stay as written, and the utility families they already set.
  const own = plan.filter(p => !p.r || p.r.flag || p.r.keep || p.r.to === p.tok).map(p => p.tok);
  const ownFamilies = new Set(FAMILIES.flatMap(([, sets], f) => (own.some(c => sets.test(c)) ? [f] : [])));
  const added = [];
  for (const p of plan) {
    if (!p.r) continue;
    if (p.r.flag) {
      ctx.flag('bs5-css', p.r.flag);
      continue;
    }
    if (p.r.note) ctx.flag('bs5-css', p.r.note);
    if (p.r.to === p.tok) continue;
    p.out = p.r.keep ? [{ cls: p.tok }] : [];
    for (const cls of p.r.to.split(' ').filter(Boolean)) {
      const family = familyOf(cls);
      if (family >= 0 && ownFamilies.has(family)) continue;
      added.filter(e => family >= 0 && e.family === family).forEach(e => (e.dropped = true));
      const entry = { cls, family };
      added.push(entry);
      p.out.push(entry);
    }
  }

  const seen = new Set(own);
  let changed = false;
  let removed = false;
  plan.forEach((p, i) => {
    if (!p.out) return;
    const classes = p.out.filter(e => !e.dropped && (e.cls === p.tok || !seen.has(e.cls))).map(e => e.cls);
    classes.forEach(c => seen.add(c));
    const out = classes.join(' ');
    if (out === p.tok) return;
    ctx.change(`class ${p.tok} → ${out || '(removed)'}`);
    parts[i * 2] = out;
    changed = true;
    if (!out) removed = true;
  });
  if (!changed) return str;
  const body = removed ? parts.filter((p, i) => i % 2 === 0 && p).join(' ') : parts.join('');
  return lead + body + trail;
}

// ─── Bootstrap 4 → 5 Sass ────────────────────────────────────────────────────
// Checked against the Sass sources of Bootstrap 4.6.2 and 5.3.

// Variables Bootstrap 5 renamed without changing what they do.
const SASS_VAR_RENAMES = {
  'yiq-text-dark': 'color-contrast-dark',
  'yiq-text-light': 'color-contrast-light',
  'enable-prefers-reduced-motion-media-query': 'enable-reduced-motion',
  'enable-pointer-cursor-for-buttons': 'enable-button-pointers',
  'enable-responsive-font-sizes': 'enable-rfs',
  'label-margin-bottom': 'form-label-margin-bottom',
  'form-check-inline-margin-x': 'form-check-inline-margin-end',
  'breadcrumb-item-padding': 'breadcrumb-item-padding-x',
  'blockquote-small-color': 'blockquote-footer-color',
  'blockquote-small-font-size': 'blockquote-footer-font-size',
  'rounded-pill': 'border-radius-pill',
};

// Every other Bootstrap 4 variable that Bootstrap 5.3 no longer has, with a hint. Overriding one
// silently does nothing in Bootstrap 5, and reading one fails to compile.
const SASS_VAR_REMOVED = [
  [/^custom-(select|control|checkbox|radio|switch|file|range|forms)/, 'was removed: Bootstrap 5 rebuilt the custom forms as .form-select, .form-check, .form-switch, .form-range and .form-control[type=file], with $form-select-*, $form-check-*, $form-switch-* and $form-range-* variables under new names.'],
  [/^yiq-contrasted-threshold$/, 'was removed: Bootstrap 5 uses $min-contrast-ratio, a WCAG contrast ratio (default 4.5), not a 0–255 brightness threshold, so pick a new value.'],
  [/^(theme-color-interval|(alert|table)-(bg|border|color)-level)$/, 'was removed with theme-color-level(): Bootstrap 5 mixes colors by percentage ($alert-bg-scale, $table-bg-scale, tint-color(), shade-color()).'],
  [/^display[1-4]-(size|weight)$/, 'was removed: use the $display-font-sizes map and $display-font-weight.'],
  [/^embed-responsive-aspect-ratios$/, 'is now $aspect-ratios, a map of name → percentage ("16x9": calc(9 / 16 * 100%)).'],
  [/^(jumbotron-(bg|color|padding)|card-columns-(count|gap|margin)|card-deck-margin|pre-scrollable-max-height|form-group-margin-bottom|form-grid-gutter-width|btn-block-spacing-y|nav-divider-(color|margin-y))$/, 'was removed along with the component it styled.'],
  [/^close-(color|font-size|font-weight|text-shadow)$/, 'was removed: the close button is now .btn-close, styled by $btn-close-color, $btn-close-bg, $btn-close-opacity and related variables.'],
  [/^table-(dark-[\w-]+|head-(bg|color))$/, 'was removed: use the .table-dark / .table-light variants, or table-variant().'],
  [/^table-cell-padding(-sm)?$/, 'was split into $table-cell-padding-y / -x (and -y-sm / -x-sm).'],
  [/^(input|input-btn|btn)-line-height-(sm|lg)$/, 'was removed: small and large controls use the normal line height in Bootstrap 5.'],
  [/^(form-check-input-(gutter|margin-x|margin-y)|form-check-inline-input-margin-x)$/, 'was removed: checks were rebuilt; see $form-check-padding-start, $form-check-input-width and $form-check-inline-margin-end.'],
  [/^badge-(pill-[\w-]+|focus-width|transition)$/, 'was removed: .badge-pill and the badge hover/focus styles are gone.'],
  [/^enable-print-styles$/, 'was removed: the .d-print-* classes are always generated.'],
  [/^enable-hover-media-query$/, 'was removed (it had no effect since Bootstrap 4.0).'],
  [/^emphasized-link-hover-darken-percentage$/, 'was removed: .text-* utilities no longer darken links on hover; the .link-* classes do ($link-shade-percentage).'],
  [/^(kbd-box-shadow|pagination-line-height|navbar-nav-scroll-max-height|print-page-size|print-body-min-width)$/, 'was removed in Bootstrap 5.'],
  [/^(displays|overflows|positions|sizes|user-selects)$/, 'was removed: Bootstrap 5 generates utilities from the $utilities map (ignore this if the variable is your own).'],
  [/^text-muted$/, 'is deprecated in Bootstrap 5.3: it is now var(--bs-secondary-color), so setting it no longer changes .text-muted and Sass color functions on it fail. Use $body-secondary-color.'],
];

// Maps Bootstrap 4 merged with its defaults (map-merge) and Bootstrap 5 replaces outright.
const SASS_MERGED_MAPS = ['theme-colors', 'colors', 'grays', 'spacers', 'form-validation-states'];

// Bootstrap 4 variables that are CSS variables (var(--bs-…)) in Bootstrap 5.3, by the Sass variable
// with the same value ('' where there is none). Sass color functions and maths on them break.
const SASS_CSS_VARS = {
  'body-color': 'input-color input-plaintext-color dropdown-color dropdown-link-color popover-body-color modal-content-color list-group-color list-group-action-active-color kbd-bg',
  'body-bg': 'table-bg input-bg nav-tabs-link-active-bg dropdown-bg pagination-bg card-bg tooltip-color popover-bg modal-content-bg list-group-bg thumbnail-bg kbd-color',
  'body-emphasis-color': 'table-color nav-tabs-link-active-color tooltip-bg list-group-action-hover-color',
  'body-secondary-color': 'table-caption-color input-placeholder-color nav-link-disabled-color pagination-disabled-color toast-header-color list-group-disabled-color list-group-action-color figure-caption-color breadcrumb-divider-color breadcrumb-active-color',
  'body-secondary-bg': 'input-disabled-bg pagination-disabled-bg popover-header-bg progress-bg list-group-action-active-bg',
  'body-tertiary-color': 'dropdown-link-disabled-color',
  'body-tertiary-bg': 'input-group-addon-bg dropdown-link-hover-bg pagination-hover-bg list-group-hover-bg',
  'border-width': 'hr-border-width table-border-width input-btn-border-width nav-tabs-border-width dropdown-border-width pagination-border-width card-border-width popover-border-width toast-border-width modal-content-border-width alert-border-width list-group-border-width thumbnail-border-width',
  'border-color': 'table-border-color input-border-color nav-tabs-border-color pagination-border-color pagination-hover-border-color pagination-disabled-border-color modal-header-border-color list-group-border-color thumbnail-border-color',
  'border-color-translucent': 'dropdown-border-color card-border-color popover-border-color popover-arrow-outer-color toast-border-color modal-content-border-color',
  'border-radius': 'btn-border-radius input-border-radius nav-tabs-border-radius nav-pills-border-radius dropdown-border-radius card-border-radius tooltip-border-radius toast-border-radius badge-border-radius alert-border-radius progress-border-radius list-group-border-radius thumbnail-border-radius',
  'border-radius-sm': 'btn-border-radius-sm input-border-radius-sm pagination-border-radius-sm',
  'border-radius-lg': 'btn-border-radius-lg input-border-radius-lg pagination-border-radius-lg popover-border-radius modal-content-border-radius',
  'box-shadow': 'dropdown-box-shadow popover-box-shadow toast-box-shadow modal-content-box-shadow-sm-up',
  'box-shadow-sm': 'modal-content-box-shadow-xs thumbnail-box-shadow',
  'box-shadow-inset': 'input-box-shadow progress-box-shadow',
  'link-color': 'pagination-color',
  'link-hover-color': 'pagination-hover-color',
  'font-family-sans-serif': 'font-family-base',
  '': 'table-active-bg table-hover-bg nav-tabs-link-hover-border-color nav-tabs-link-active-border-color navbar-light-color navbar-light-hover-color navbar-light-active-color navbar-light-disabled-color navbar-light-toggler-border-color card-cap-bg toast-background-color toast-header-background-color',
};
const CSS_VAR_SASS = new Map(Object.entries(SASS_CSS_VARS).flatMap(([sass, names]) => names.split(' ').map(n => [n, sass])));
// Functions that need a real color or number. Others (calc, min, max, clamp, map-get…) pass var() through.
const SASS_COLOR_FNS = /^(?:color\.[\w-]+|darken|lighten|saturate|desaturate|adjust-hue|complement|invert|grayscale|mix|rgba?|hsla?|fade-in|fade-out|opacify|transparentize|scale-color|adjust-color|change-color|red|green|blue|hue|saturation|lightness|alpha|opacity|tint-color|shade-color|shift-color|color-contrast|luminance|to-rgb)$/;
const SASS_MATH_FNS = /^(?:math\.[\w-]+|divide|percentage|round|ceil|floor|abs|unit|unitless|comparable)$/;
const CSS_MATH_FNS = /^(?:calc|clamp|min|max)$/;

// Mixins Bootstrap 5 renamed, same arguments.
const SASS_MIXIN_RENAMES = {
  'sr-only': 'visually-hidden',
  'sr-only-focusable': 'visually-hidden-focusable',
  'border-left-radius': 'border-start-radius',
  'border-right-radius': 'border-end-radius',
  'border-top-left-radius': 'border-top-start-radius',
  'border-top-right-radius': 'border-top-end-radius',
  'border-bottom-left-radius': 'border-bottom-start-radius',
  'border-bottom-right-radius': 'border-bottom-end-radius',
  'caret-left': 'caret-start',
  'caret-right': 'caret-end',
  'responsive-font-size': 'font-size',
};

// Bootstrap 4's hover mixins, as the selectors they wrapped their content in.
const SASS_HOVER_MIXINS = {
  'hover': '&:hover',
  'hover-focus': '&:hover, &:focus',
  'plain-hover-focus': '&, &:hover, &:focus',
  'hover-focus-active': '&:hover, &:focus, &:active',
};

const SASS_MIXIN_REMOVED = {
  'float-left': 'removed: write float: left (the .float-start class still exists).',
  'float-right': 'removed: write float: right (the .float-end class still exists).',
  'float-none': 'removed: write float: none.',
  'text-hide': 'removed: hide the text another way.',
  'invisible': 'removed: write visibility: hidden / visible.',
  'img-retina': 'removed: use image-set() or srcset.',
  'nav-divider': 'removed: use a border, or a .dropdown-divider element.',
  'form-control-focus': 'removed: copy the focus styles you need from $input-focus-border-color and $input-focus-box-shadow.',
  'bg-variant': 'removed: set background-color, or use the .bg-* utilities.',
  'bg-gradient-variant': 'removed: use .bg-gradient with a .bg-* class.',
  'text-emphasis-variant': 'removed: set color, or use the .text-* / .link-* utilities.',
  'badge-variant': 'removed with the .badge-* colors: use .text-bg-*, or set color and background-color.',
  'table-row-variant': 'replaced by table-variant($state, $background), which sets the table CSS variables.',
  'size': 'removed: write width and height.',
  'make-container-max-widths': 'removed: Bootstrap 5 sets max-widths in the container classes; use make-container() with your own media queries.',
  'alert-variant': 'deprecated in Bootstrap 5.3 (removed in 6): alert colors are CSS variables now; set --bs-alert-color, --bs-alert-bg, --bs-alert-border-color and --bs-alert-link-color instead.',
  'list-group-item-variant': 'deprecated in Bootstrap 5.3 (removed in 6): list group variants are CSS variables now; set --bs-list-group-color, --bs-list-group-bg, --bs-list-group-border-color and the --bs-list-group-action-* / --bs-list-group-active-* variables instead.',
};

// Bootstrap 4 partials that Bootstrap 5 does not have.
const BS_PARTIALS_REMOVED = {
  'code': 'merged into reboot: remove this import.',
  'custom-forms': 'merged into forms: import forms instead.',
  'input-group': 'moved to forms/input-group, which forms imports: import forms instead.',
  'jumbotron': 'the jumbotron was removed: remove this import.',
  'media': 'the media object was removed: remove this import.',
  'print': 'print styles were removed: remove this import.',
};
const BS5_MIXIN_FILES = new Set(['alert', 'backdrop', 'banner', 'border-radius', 'box-shadow', 'breakpoints', 'buttons', 'caret', 'clearfix', 'color-mode', 'color-scheme', 'container', 'deprecate', 'forms', 'gradients', 'grid', 'image', 'list-group', 'lists', 'pagination', 'reset-text', 'resize', 'table-variants', 'text-truncate', 'transition', 'utilities', 'visually-hidden']);

// ─── BootstrapVue → BootstrapVueNext ─────────────────────────────────────────
// These tables follow BootstrapVueNext 1.4, checked against its type definitions and components.
// Releases before 1.0 named some props differently.

// BootstrapVue's v-model prop and event per component, and BootstrapVueNext's model when it is not
// modelValue / update:modelValue (b-tabs: modelValue is now the active tab's id, the index is "index").
const BVN_MODEL = {
  'b-modal': ['visible', 'change'],
  'b-sidebar': ['visible', 'change'],
  'b-toast': ['visible', 'change'],
  'b-collapse': ['visible', 'input'],
  'b-alert': ['show', 'input'],
  'b-tooltip': ['show'],
  'b-popover': ['show'],
  'b-tabs': ['value', 'input', 'index'],
  'b-carousel': ['value', 'input'],
  'b-form-input': ['value', 'input'],
  'b-form-textarea': ['value', 'input'],
  'b-form-select': ['value', 'input'],
  'b-form-spinbutton': ['value', 'input'],
  'b-form-tags': ['value', 'input'],
  'b-form-rating': ['value', 'input'],
  'b-form-file': ['value', 'input'],
  'b-pagination': ['value', 'input'],
  'b-pagination-nav': ['value', 'input'],
  'b-form-checkbox': ['checked', 'input'],
  'b-form-checkbox-group': ['checked', 'input'],
  'b-form-radio': ['checked', 'input'],
  'b-form-radio-group': ['checked', 'input'],
};
// On these the model event is only ever the v-model event, so it is always renamed. On form
// controls @input is renamed only next to a hand-bound model prop (:value + @input).
const MODEL_EVENT_ALWAYS = new Set(['b-modal', 'b-sidebar', 'b-toast', 'b-collapse', 'b-alert', 'b-tabs', 'b-carousel', 'b-pagination']);

const BVN_PROP_RENAMES = {
  'b-modal': { 'hide-footer': 'no-footer', 'hide-header': 'no-header', 'hide-header-close': 'no-header-close', 'hide-backdrop': 'no-backdrop' },
  'b-pagination': { 'hide-goto-end-buttons': 'no-goto-end-buttons', 'hide-ellipsis': 'no-ellipsis' },
  'b-form-group': { 'label-sr-only': 'label-visually-hidden' },
  'b-nav-item': { 'link-classes': 'link-class' },
  'b-tab': { 'title-link-attributes': 'title-link-attrs' },
  'b-table': {
    'selected-variant': 'selection-variant', 'sort-direction': 'initial-sort-direction', 'table-variant': 'variant',
    'tbody-tr-attr': 'tbody-tr-attrs', 'filter-debounce': 'debounce', 'filter-included-fields': 'filterable',
  },
  'b-table-lite': { 'table-variant': 'variant', 'tbody-tr-attr': 'tbody-tr-attrs' },
  'b-table-simple': { 'table-variant': 'variant' },
  'b-thead': { 'head-variant': 'variant' },
  'b-tfoot': { 'foot-variant': 'variant' },
  'b-form-rating': { stars: 'length' },
  'b-card': { 'sub-title': 'subtitle', 'sub-title-tag': 'subtitle-tag', 'sub-title-text-variant': 'subtitle-text-variant' },
  // The card parts dropped their header- / footer- / body- / title- prefixes.
  'b-card-header': { header: 'text', 'header-tag': 'tag', 'header-bg-variant': 'bg-variant', 'header-border-variant': 'border-variant', 'header-text-variant': 'text-variant' },
  'b-card-footer': { footer: 'text', 'footer-tag': 'tag', 'footer-bg-variant': 'bg-variant', 'footer-border-variant': 'border-variant', 'footer-text-variant': 'text-variant' },
  'b-card-body': {
    'body-tag': 'tag', 'body-bg-variant': 'bg-variant', 'body-border-variant': 'border-variant', 'body-text-variant': 'text-variant',
    'sub-title': 'subtitle', 'sub-title-tag': 'subtitle-tag', 'sub-title-text-variant': 'subtitle-text-variant',
  },
  'b-card-title': { title: 'text', 'title-tag': 'tag' },
  'b-card-sub-title': { 'sub-title': 'text', 'sub-title-tag': 'tag', 'sub-title-text-variant': 'text-variant' },
  'b-card-text': { 'text-tag': 'tag' },
  'b-carousel': { 'label-next': 'controls-next-text', 'label-prev': 'controls-prev-text', 'label-goto-slide': 'indicators-button-label' },
  'b-alert': { 'dismiss-label': 'close-label' },
  'b-collapse': { appear: 'initial-animation' },
  'b-dropdown-group': { 'header-classes': 'header-class' },
  'b-button-group': { 'aria-role': 'role' },
  'b-sidebar': { 'no-enforce-focus': 'no-trap', 'no-slide': 'no-animation', 'close-label': 'header-close-label' },
  'b-skeleton-table': { 'hide-header': 'no-header' },
  'b-popover': { content: 'body' },
};

// Props that put classes on the component's own element: BootstrapVueNext takes these as class.
const BVN_CLASS_PROPS = {
  'b-card-header': 'header-class',
  'b-card-footer': 'footer-class',
  'b-card-body': 'body-class',
  'b-sidebar': 'sidebar-class',
  'b-popover': 'custom-class',
  'b-tooltip': 'custom-class',
};

// Props BootstrapVueNext dropped, with what to do instead. Raw-HTML props (html, *-html, html-field)
// and the Vue Router link props are checked on every component further down.
const POPPER_OPTS = 'Popper options are gone: pass Floating UI middleware with floating-middleware.';
const POPOVER_GONE = {
  disabled: 'gone: keep it from showing with v-model or manual.',
  variant: 'gone: give it a class (or body-class / title-class) and style that.',
  'fallback-placement': 'gone: Floating UI flips it on its own (no-flip turns that off).',
};
const RATING_ICON = 'gone (no icon components): draw the star in the default slot, which gets { isFilled, isHalf }.';
const SORT_LOCALE = 'gone: sort with your own sort-compare function (an Intl.Collator, for example).';
const TBODY_TRANSITION = "gone: BootstrapVueNext's table body has no transition.";
const BVN_PROPS_GONE = {
  'b-dropdown': {
    block: 'no block prop: make the dropdown and its toggle full width with classes (toggle-class="w-100").',
    'popper-opts': POPPER_OPTS,
    'toggle-tag': 'gone: the toggle is always a <button>.',
  },
  'b-nav-item-dropdown': { 'popper-opts': POPPER_OPTS },
  'b-dropdown-form': {
    inline: 'Bootstrap 5 removed inline forms: lay the form out with flex utilities.',
    disabled: 'gone: disable the controls inside the form.',
  },
  'b-form-input': { 'no-wheel': 'gone: to stop the mouse wheel changing a number, add @wheel="$event.target.blur()".' },
  'b-form-file': { 'no-drop-placeholder': 'gone.', 'no-traverse': 'gone: check how dropped folders are handled.' },
  'b-avatar': {
    icon: 'gone (no icon components): put an icon in the default slot, e.g. <i class="bi bi-person"></i>.',
    'badge-offset': 'gone: position the badge with CSS.',
  },
  'b-button-close': {
    content: 'gone: .btn-close draws its own ×.',
    'text-variant': 'gone: for a white × add class="btn-close-white" (or data-bs-theme="dark" on a parent).',
  },
  'b-popover': POPOVER_GONE,
  'b-tooltip': POPOVER_GONE,
  'b-form-rating': { 'icon-empty': RATING_ICON, 'icon-full': RATING_ICON, 'icon-half': RATING_ICON, 'icon-clear': 'gone: use the #icon-clear slot.' },
  'b-table': {
    'table-class': "not a <b-table> prop in BootstrapVueNext, which sets the table's classes itself: use class, which lands on the <table> unless responsive or sticky-header wraps it.",
    'no-sort-reset': 'gone: check how header clicks change the sorting in BootstrapVueNext.',
    'sort-compare-locale': SORT_LOCALE,
    'sort-compare-options': SORT_LOCALE,
    'filter-ignored-fields': 'gone: list the fields to search in filterable instead.',
    'tbody-transition-props': TBODY_TRANSITION,
    'tbody-transition-handlers': TBODY_TRANSITION,
  },
  'b-table-lite': { 'tbody-transition-props': TBODY_TRANSITION, 'tbody-transition-handlers': TBODY_TRANSITION },
  'b-tbody': { 'tbody-transition-props': TBODY_TRANSITION, 'tbody-transition-handlers': TBODY_TRANSITION },
  'b-sidebar': {
    'z-index': 'gone: set z-index (or --bs-offcanvas-zindex) in CSS.',
    'backdrop-variant': 'gone: style .offcanvas-backdrop (Sass: $offcanvas-backdrop-bg).',
    'no-close-on-route-change': 'gone: check whether it should close on route changes, and hide it in a router hook if so.',
    tag: 'gone.',
    'header-tag': 'gone.',
    'footer-tag': 'gone.',
  },
  'b-skeleton': {
    type: 'gone: use <b-placeholder-button> for type="button"; the other types are plain placeholders.',
    height: 'gone: set the height with style.',
  },
  'b-skeleton-table': { 'table-props': 'gone.' },
};

// Slots BootstrapVueNext dropped.
const RATING_SLOT = 'gone: draw every star in the default slot, which gets { isFilled, isHalf }.';
const BVN_SLOTS_GONE = {
  'b-form-rating': { 'icon-empty': RATING_SLOT, 'icon-full': RATING_SLOT, 'icon-half': RATING_SLOT },
};

// Events BootstrapVueNext no longer emits.
const BVN_EVENTS_GONE = {
  'b-table': {
    'sort-changed': 'gone: use @sorted, or watch v-model:sort-by (an array of { key, order }, not { sortBy, sortDesc }).',
    refreshed: 'gone: run that code once your items provider has returned.',
  },
  'b-tabs': { changed: 'gone: watch the data you render the tabs from.' },
  'b-tooltip': { enabled: 'gone.', disabled: 'gone.' },
  'b-popover': { enabled: 'gone.', disabled: 'gone.' },
};

// BootstrapVue emitted change with the new value. BootstrapVueNext emits only update:modelValue, so a
// @change handler would get the browser's change event instead (and never run on b-pagination).
const CHANGE_TO_MODEL = { change: 'update:model-value' };
const BVN_EVENT_RENAMES = {
  'b-form-input': { update: 'update:model-value' },
  'b-form-textarea': { update: 'update:model-value' },
  'b-form-checkbox': CHANGE_TO_MODEL,
  'b-form-checkbox-group': CHANGE_TO_MODEL,
  'b-form-radio': CHANGE_TO_MODEL,
  'b-form-radio-group': CHANGE_TO_MODEL,
  'b-form-select': CHANGE_TO_MODEL,
  'b-form-rating': CHANGE_TO_MODEL,
  'b-pagination': CHANGE_TO_MODEL,
  'b-carousel': { 'sliding-start': 'slide', 'sliding-end': 'slid' },
};

// Slots BootstrapVueNext renamed. migrate-slots.mjs renames these too, while converting Vue 2 slots.
const BVN_SLOT_RENAMES = {
  'b-modal': {
    'modal-header-close': 'header-close', 'modal-header': 'header', 'modal-title': 'title', 'modal-footer': 'footer',
    'modal-ok': 'ok', 'modal-cancel': 'cancel', 'modal-backdrop': 'backdrop',
  },
  'b-alert': { dismiss: 'close' },
  'b-toast': { 'toast-title': 'title' },
  'b-table': { emptyfiltered: 'empty-filtered', 'row-details': 'row-expansion' },
  'b-table-lite': { 'row-details': 'row-expansion' },
};

const BVN_TAG_RENAMES = {
  'b-sidebar': 'b-offcanvas',
  'b-form-row': 'b-row',
  'b-skeleton': 'b-placeholder',
  'b-skeleton-table': 'b-placeholder-table',
  'b-skeleton-wrapper': 'b-placeholder-wrapper',
  'b-card-sub-title': 'b-card-subtitle',
  'b-button-close': 'b-close-button',
  'b-img-lazy': 'b-img',
  'b-card-img-lazy': 'b-card-img',
};

const NO_DATEPICKER = 'not in BootstrapVueNext: use <b-date-picker> (needs @internationalized/date; its v-model is a CalendarDate object, not a "YYYY-MM-DD" string, and its props differ), or <b-form-input type="date">.';
const NO_TIMEPICKER = 'not in BootstrapVueNext: use <b-time-field> (needs @internationalized/date; its v-model is a Time object, not an "HH:mm:ss" string, and its props differ), or <b-form-input type="time">.';
const NO_MEDIA = 'Bootstrap 5 dropped the media object: use d-flex with flex-shrink-0 / flex-grow-1 ms-3.';
const BVN_NOT_PORTED = {
  'b-jumbotron': 'Bootstrap 5 dropped the jumbotron: use <div class="p-5 mb-4 bg-light rounded-3">.',
  'b-media': NO_MEDIA,
  'b-media-body': NO_MEDIA,
  'b-media-aside': NO_MEDIA,
  'b-embed': 'use <div class="ratio ratio-16x9"><iframe …></iframe></div>.',
  'b-calendar': NO_DATEPICKER,
  'b-form-datepicker': NO_DATEPICKER,
  'b-form-timepicker': NO_TIMEPICKER,
  'b-time': NO_TIMEPICKER,
  'b-pagination-nav': 'not in BootstrapVueNext: use <b-pagination> and change the route in @update:model-value, or render the router links yourself.',
  'b-toaster': 'not in BootstrapVueNext: <BApp> places toasts; create them with useToast().create({ …, position: \'top-end\' }).',
  'b-iconstack': 'no equivalent: stack bootstrap-icons with CSS.',
  'b-skeleton-img': 'no direct equivalent: use <b-placeholder> or CSS.',
  'b-skeleton-icon': 'no direct equivalent: use <b-placeholder> or CSS.',
  'b-input-group-addon': 'removed: put <b-input-group-text> directly inside <b-input-group>.',
};

const LINK_TAGS = new Set(['router-link', 'b-link', 'b-button', 'b-nav-item', 'b-dropdown-item', 'b-breadcrumb-item', 'b-list-group-item', 'b-badge', 'b-card-link', 'b-navbar-brand', 'b-avatar']);
const EXACT_GONE = 'Vue Router 4 removed exact matching; use exact-active-class or compare route.path.';
const LINK_PROPS_GONE = {
  exact: EXACT_GONE,
  'exact-path': EXACT_GONE,
  append: 'Vue Router 4 removed append; build the full path in to.',
  event: 'Vue Router 4 removed event; navigate from your own handler with router.push().',
  'exact-path-active-class': 'Vue Router 4 has no exact-path matching; use exact-active-class.',
};
const ICON_EXTRAS = new Set(['animation', 'rotate', 'flip-h', 'flip-v', 'scale', 'shift-h', 'shift-v', 'stacked', 'width', 'height']);

// Script imports from 'bootstrap-vue'.
// BootstrapVue's short aliases. BootstrapVueNext has none of them but BInput, so they are renamed to
// the full names first, and every other rule then applies to them too.
const BV_ALIASES = {
  'b-btn': 'b-button', 'b-btn-close': 'b-button-close', 'b-btn-group': 'b-button-group', 'b-btn-toolbar': 'b-button-toolbar',
  'b-check': 'b-form-checkbox', 'b-checkbox': 'b-form-checkbox', 'b-check-group': 'b-form-checkbox-group', 'b-checkbox-group': 'b-form-checkbox-group',
  'b-radio': 'b-form-radio', 'b-radio-group': 'b-form-radio-group', 'b-input': 'b-form-input', 'b-textarea': 'b-form-textarea',
  'b-select': 'b-form-select', 'b-select-option': 'b-form-select-option', 'b-select-option-group': 'b-form-select-option-group',
  'b-datalist': 'b-form-datalist', 'b-datepicker': 'b-form-datepicker', 'b-timepicker': 'b-form-timepicker', 'b-file': 'b-form-file',
  'b-spinbutton': 'b-form-spinbutton', 'b-tag': 'b-form-tag', 'b-tags': 'b-form-tags', 'b-rating': 'b-form-rating',
  'b-form-feedback': 'b-form-invalid-feedback', 'b-form-fieldset': 'b-form-group',
  'b-dd': 'b-dropdown', 'b-dd-divider': 'b-dropdown-divider', 'b-dd-form': 'b-dropdown-form', 'b-dd-group': 'b-dropdown-group',
  'b-dd-header': 'b-dropdown-header', 'b-dd-item': 'b-dropdown-item', 'b-dd-item-btn': 'b-dropdown-item-button',
  'b-dd-item-button': 'b-dropdown-item-button', 'b-dd-text': 'b-dropdown-text', 'b-dropdown-item-btn': 'b-dropdown-item-button',
  'b-nav-dd': 'b-nav-item-dropdown', 'b-nav-dropdown': 'b-nav-item-dropdown', 'b-nav-item-dd': 'b-nav-item-dropdown', 'b-nav-toggle': 'b-navbar-toggle',
};

const IMPORT_RENAMES = {
  BSidebar: 'BOffcanvas', BFormRow: 'BRow', BSkeleton: 'BPlaceholder', BSkeletonTable: 'BPlaceholderTable', BSkeletonWrapper: 'BPlaceholderWrapper',
  BCardSubTitle: 'BCardSubtitle', BButtonClose: 'BCloseButton', BImgLazy: 'BImg', BCardImgLazy: 'BCardImg',
};
const IMPORT_PLUGIN = /^(BootstrapVue|BootstrapVueIcons|IconsPlugin|\w+Plugin)$/;
const IMPORT_ICON = /^BIcon(?!stack$)\w*$/;
const IMPORT_ADDON = /^BInputGroup(Prepend|Append)$/;
const IMPORT_NOT_PORTED = /^(BJumbotron|BMedia\w*|BEmbed|BCalendar|BFormDatepicker|BFormTimepicker|BTime|BIconstack|BSkeletonImg|BSkeletonIcon|BInputGroupAddon|BPaginationNav|BToaster|VBVisible|VBHover)$/;

// Usages that need hand work, checked in scripts and in template expressions.
const CODE_FLAGS = [
  [/\bcreateLocalVue\(/g, 'vue3', 'Vue Test Utils 2 removed createLocalVue: pass plugins to each mount, mount(C, { global: { plugins: [createBootstrap()] } }); stubs, mocks and provide move under global too.'],
  [/\b(?:from\s*|import\s*|require\(\s*)(['"])portal-vue\1/g, 'vue3', "portal-vue: Vue 3 has <Teleport> built in, and the report suggests removing portal-vue; replace <portal> / <portal-target> and drop this import."],
  [/\bnew Vue\(/g, 'plugin-setup', 'Vue 3 entry: createApp(App).use(createBootstrap()).mount(…) replaces new Vue(…); see the setup snippet.'],
  [/\$bvModal\.msgBox(?:Ok|Confirm)\b/g, 'programmatic', '$bvModal.msgBox*: use await useModal().create({ body, title, okOnly }).show(), with <BApp> around the app.'],
  [/\$bvModal\.(?:show|hide)\b/g, 'programmatic', '$bvModal.show/hide(id): call show()/hide() on a template ref, or bind v-model on the <b-modal>.'],
  [/\$bvToast\b/g, 'programmatic', '$bvToast: use useToast().create({ body, title, variant }), with <BApp> around the app.'],
  [/\$root\.\$(?:emit|on|once|off)\(\s*['"`]bv::/g, 'programmatic', 'bv:: root events are gone (Vue 3 has no event bus): use template refs, v-model or the BootstrapVueNext composables.'],
  [/\.\$(?:on|off|once)\((?!\s*['"`]bv::)/g, 'vue3', 'Vue 3 removed $on/$off/$once: use emits/props, or a small emitter such as mitt.'],
  [/\$listeners\b/g, 'vue3', '$listeners was merged into $attrs in Vue 3.'],
  [/\$scopedSlots\b/g, 'vue3', '$scopedSlots is $slots in Vue 3.'],
  [/\bVue\.filter\(/g, 'vue3', 'Vue 3 removed filters: use methods or computed properties.'],
  [/^[ \t]*filters\s*:\s*\{/gm, 'vue3', 'Vue 3 removed the filters option: move these to methods.'],
  [/\bVue\.component\(\s*['"][^'"]*['"]\s*,\s*B[A-Z]\w*/g, 'plugin-setup', 'Global BootstrapVue registration: in Vue 3 use app.component(), or auto-import with unplugin-vue-components + BootstrapVueNextResolver.'],
  [/(['"])bootstrap-vue\/(?!dist\/)[^'"]*\1/g, 'plugin-setup', 'Deep import from bootstrap-vue: there is no matching path in bootstrap-vue-next.'],
  [/(?<![\w$.])(?:\$|jQuery)\([^;\n]*?\.(?:modal|tooltip|popover|collapse|dropdown|tab|toast|carousel|scrollspy|alert|button)\(/g, 'bootstrap-js', "jQuery Bootstrap plugin call: Bootstrap 5 has no jQuery plugins. Use the BootstrapVueNext component (v-model or a template ref), or Bootstrap 5's own API (e.g. Modal.getOrCreateInstance(el).show())."],
  [/\b(?:from\s*|import\s*|require\(\s*)(['"])jquery\1/g, 'bootstrap-js', "jQuery: Bootstrap 5 doesn't use it, and the report suggests removing it from package.json; keep it only if this code still needs it."],
  [/\b(?:from\s*|import\s*|require\(\s*)(['"])bootstrap(?:\/dist\/js\/[\w.-]+|\/js\/dist\/[\w/.-]+)?\1/g, 'bootstrap-js', "Bootstrap's own JavaScript: BootstrapVueNext doesn't need it. Remove it, unless markup outside your components uses data-bs-* attributes or code calls Bootstrap's API (bootstrap.Modal …)."],
];

// ─── String and attribute helpers ────────────────────────────────────────────

const toKebab = s => s.replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase();
const toPascal = s => s.split('-').map(p => p[0].toUpperCase() + p.slice(1)).join('');
const sameCase = (orig, kebab) => (/^[A-Z]/.test(orig) ? toPascal(kebab) : kebab);
const BV_ALIAS_IMPORTS = Object.fromEntries(Object.entries(BV_ALIASES).map(([a, b]) => [toPascal(a), toPascal(b)]));
const BV_ALIAS_TAG_RE = new RegExp(`<(/?)(${Object.keys(BV_ALIASES).flatMap(a => [a, toPascal(a)]).join('|')})(?=[\\s/>])`, 'g');
const bindPrefix = name => (name.startsWith('v-bind:') ? 'v-bind:' : ':');
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isClassProp = prop => prop === 'class' || prop.endsWith('-class');
const isComponentTag = name => name === 'component' || /^[A-Z]/.test(name) || name.includes('-');
// Quote for string literals added to an expression, so the attribute never holds both kinds.
const litQuote = expr => (expr.includes('"') ? '"' : "'");

function findQuoteEnd(code, start) {
  const q = code[start];
  let j = start + 1;
  while (j < code.length && code[j] !== q) j += code[j] === '\\' ? 2 : 1;
  return j;
}

function findTemplateEnd(code, start) {
  let j = start + 1;
  while (j < code.length && code[j] !== '`') {
    if (code[j] === '\\') j += 2;
    else if (code[j] === '$' && code[j + 1] === '{') j = findExprEnd(code, j + 2) + 1;
    else j++;
  }
  return j;
}

function findExprEnd(code, start) {
  let depth = 1;
  let j = start;
  while (j < code.length) {
    const c = code[j];
    if (c === '"' || c === "'") j = findQuoteEnd(code, j) + 1;
    else if (c === '`') j = findTemplateEnd(code, j) + 1;
    else {
      if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return j;
      j++;
    }
  }
  return code.length;
}

// Runs fn over the static text of every string and template literal in a JS expression.
function mapStringLiterals(code, fn) {
  let out = '';
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    if (c === '"' || c === "'") {
      const end = findQuoteEnd(code, i);
      out += c + fn(code.slice(i + 1, end)) + (end < code.length ? c : '');
      i = end + 1;
    } else if (c === '`') {
      let j = i + 1;
      let chunk = j;
      out += '`';
      while (j < code.length && code[j] !== '`') {
        if (code[j] === '\\') {
          j += 2;
        } else if (code[j] === '$' && code[j + 1] === '{') {
          const close = findExprEnd(code, j + 2);
          out += fn(code.slice(chunk, j)) + '${' + mapStringLiterals(code.slice(j + 2, close), fn) + '}';
          j = close + 1;
          chunk = j;
        } else {
          j++;
        }
      }
      out += fn(code.slice(chunk, j)) + (j < code.length ? '`' : '');
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

function hasFilter(expr) {
  return /(^|[^|])\|(?!\|)/.test(mapStringLiterals(expr, () => ''));
}

// Class values stored under keys such as class, tdClass, thClass, bodyClass (BTable fields, render
// functions). The value runs to the next , ; or newline outside brackets, so functions are covered too.
const CLASS_KEY_RE = /(?:\b[A-Za-z_$][\w$]*Class(?:es)?|\bclass(?:Name)?|(['"])[\w-]*[cC]lass\1)\s*:\s*/g;

function findValueEnd(code, start) {
  let depth = 0;
  let j = start;
  while (j < code.length) {
    const c = code[j];
    if (c === '"' || c === "'") j = findQuoteEnd(code, j) + 1;
    else if (c === '`') j = findTemplateEnd(code, j) + 1;
    else {
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c) && depth-- === 0) return j;
      else if (',;\n'.includes(c) && depth === 0) return j;
      j++;
    }
  }
  return j;
}

// Maps class values in code; onKey(offset) may return text to insert before a key (flag markers).
function mapKeyedClasses(code, ctx, onKey = () => '') {
  let out = '';
  let last = 0;
  for (const m of code.matchAll(CLASS_KEY_RE)) {
    if (m.index < last) continue;
    const start = m.index + m[0].length;
    const end = findValueEnd(code, start);
    const value = code.slice(start, end);
    const mapped = mapStringLiterals(value, s => mapClassList(s, ctx));
    out += code.slice(last, m.index) + onKey() + m[0] + mapped;
    last = end;
  }
  return out + code.slice(last);
}

const ATTR_SRC = String.raw`\s+[^\s"'<>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>\x60]+))?`;
const TAG_RE = new RegExp(String.raw`<([A-Za-z][\w.:-]*)((?:${ATTR_SRC})*)(\s*)(\/?)>`, 'g');
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

function parseAttrs(src) {
  const re = /(\s+)([^\s"'<>\/=]+)(?:(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const attrs = [];
  let m;
  while ((m = re.exec(src))) {
    const quote = m[4] !== undefined ? '"' : m[5] !== undefined ? "'" : '';
    attrs.push({ raw: m[0], ws: m[1], name: m[2], eq: m[3], value: m[4] ?? m[5] ?? m[6], quote });
  }
  return attrs;
}

function serializeAttr(a) {
  if (a.removed) return '';
  if (!a.dirty) return a.raw;
  if (a.value === undefined) return a.ws + a.name;
  const q = a.quote && !a.value.includes(a.quote) ? a.quote : a.value.includes('"') ? "'" : '"';
  return `${a.ws}${a.name}${a.eq ?? '='}${q}${a.value}${q}`;
}

function attrInfo(name) {
  let m = /^(?::|v-bind:)([^.]+)((?:\.[\w-]+)*)$/.exec(name);
  if (m) return { kind: 'bind', prop: toKebab(m[1]), mods: m[2] ? m[2].slice(1).split('.') : [] };
  m = /^(?:@|v-on:)([^.]+)((?:\.[\w-]+)*)$/.exec(name);
  if (m) return { kind: 'on', event: m[1], mods: m[2] ? m[2].slice(1).split('.') : [] };
  if (/^(v-|#)/.test(name)) return { kind: 'dir', mods: [] };
  return { kind: 'static', prop: toKebab(name), mods: [] };
}

function renameEvent(a, to) {
  a.name = a.name.replace(/^(@|v-on:)[^.]*/, (_, p) => p + to);
  a.dirty = true;
}

class Tag {
  constructor(name, attrSrc, trail, self) {
    Object.assign(this, { name, newName: name, attrs: parseAttrs(attrSrc), trail, self, after: '' });
  }

  get live() {
    return this.attrs.filter(a => !a.removed);
  }

  byProp(prop) {
    return this.live.filter(a => {
      const i = attrInfo(a.name);
      return (i.kind === 'static' || i.kind === 'bind') && i.prop === prop;
    });
  }

  byEvent(event) {
    return this.live.filter(a => {
      const i = attrInfo(a.name);
      return i.kind === 'on' && i.event === event;
    });
  }

  has(prop) {
    return this.byProp(prop).length > 0;
  }

  remove(a) {
    a.removed = true;
  }

  add(name, value) {
    this.attrs.push({ ws: ' ', name, value, quote: '', dirty: true });
  }

  addClass(cls, first = false) {
    const a = this.live.find(x => x.name === 'class' && x.value !== undefined);
    if (!a) return this.add('class', cls);
    const have = a.value.split(/\s+/).filter(Boolean);
    const extra = cls.split(' ').filter(c => !have.includes(c));
    a.value = (first ? [...extra, ...have] : [...have, ...extra]).join(' ');
    a.dirty = true;
  }

  addStyle(css) {
    const a = this.live.find(x => x.name === 'style' && x.value !== undefined);
    if (!a) return this.add('style', css);
    a.value = `${a.value.replace(/[\s;]*$/, '')}; ${css}`;
    a.dirty = true;
  }

  get changed() {
    return this.newName !== this.name || this.after !== '' || this.attrs.some(a => a.dirty || a.removed);
  }

  toString() {
    return `<${this.newName}${this.attrs.map(serializeAttr).join('')}${this.trail}${this.self ? '/' : ''}>${this.after}`;
  }
}

function findElementEnd(src, from, name) {
  const re = new RegExp(`<(/?)${escapeRe(name)}(?=[\\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>`, 'g');
  re.lastIndex = from;
  let depth = 1;
  let m;
  while ((m = re.exec(src))) {
    if (m[1]) {
      if (--depth === 0) return { start: m.index, end: m.index + m[0].length };
    } else if (!m[0].endsWith('/>')) {
      depth++;
    }
  }
  return null;
}

const NESTING_SRC = String.raw`<!--[\s\S]*?-->|<\/([A-Za-z][\w.:-]*)\s*>|${TAG_RE.source}`;

// Names of the elements still open at src[index], outermost first.
function openElements(src, index) {
  const re = new RegExp(NESTING_SRC, 'g');
  const stack = [];
  let m;
  while ((m = re.exec(src)) && m.index < index) {
    if (m[1]) {
      const i = stack.lastIndexOf(m[1]);
      if (i >= 0) stack.length = i;
    } else if (m[2] && !m[5] && !VOID_TAGS.has(m[2].toLowerCase())) {
      stack.push(m[2]);
    }
  }
  return stack;
}

// Vue 3 takes <template #name> only as a direct child of a component: says why a slot can't go where
// it is, or returns null.
function slotProblem(open, name) {
  const [parent, grand] = [open.at(-1), open.at(-2)];
  if (parent && isComponentTag(parent)) return null;
  if (parent === 'template' && grand && isComponentTag(grand)) {
    return `slot="${name}" sits inside a <template> wrapper: Vue 3 needs it directly under <${grand}>; write <template #${name}> there by hand, moving the wrapper's v-if / v-for onto it.`;
  }
  return `slot="${name}" is not on a direct child of a component, so it never filled a slot: delete the attribute, or move the element directly under the component inside <template #${name}>.`;
}

// Removes src[start, end); when that leaves an empty line, removes the line too.
function cutRange(src, start, end) {
  const lineStart = src.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = src.indexOf('\n', end);
  if (lineEnd === -1) lineEnd = src.length;
  if (/^[ \t]*$/.test(src.slice(lineStart, start)) && /^[ \t\r]*$/.test(src.slice(end, lineEnd))) {
    return src.slice(0, lineStart) + src.slice(lineEnd + 1);
  }
  return src.slice(0, start) + src.slice(end);
}

// ─── Per-file context: changes and flags ─────────────────────────────────────
// A flag is recorded where it is found by inserting a private-use marker into the text. The markers
// ride along through later edits, so line numbers are read from the final text.

const S_OPEN = '';
const S_CLOSE = '';
const SENTINEL_RE = /(\d+)/g;

class FileCtx {
  constructor(rel, opts) {
    this.rel = rel;
    this.opts = opts;
    // Function names declared in an SFC's scripts, and whether its template has a <b-table>.
    this.functions = new Set();
    this.refs = new Map();
    this.hasTable = false;
    this.flags = [];
    this.changes = new Map();
  }

  flag(rule, msg) {
    this.flags.push({ rule, msg });
    return `${S_OPEN}${this.flags.length - 1}${S_CLOSE}`;
  }

  change(label) {
    this.changes.set(label, (this.changes.get(label) ?? 0) + 1);
  }

  // For edits made inside a tag or expression: flags are collected and placed in front of it.
  scoped() {
    const pending = [];
    return { pending, opts: this.opts, functions: this.functions, refs: this.refs, flag: (rule, msg) => pending.push(this.flag(rule, msg)), change: label => this.change(label) };
  }
}

// ─── Templates ───────────────────────────────────────────────────────────────

// Bootstrap 5 gives every direct child of a .row width: 100% and gutter padding (.row > *), so a
// child without a column class now spans the row. One flag per row, at its first such child.
// Components of your own, <template> (looked through), w-100 row breaks and bound classes are
// given the benefit of the doubt.
const ROW_SKIP_TAGS = new Set(['template', 'slot', 'transition', 'transition-group', 'component', 'br', 'wbr', 'script', 'style', 'b-col']);
// Vue 3 wants the key of a <template v-for> on the <template>, and refuses to compile keys on its
// children. Identical keys on every child element move up; different ones are flagged.
function templateForKeys(src, fc) {
  const keyOf = attrs => attrs.find(a => /^(?::|v-bind:)?key$/.test(a.name));
  let from = 0;
  for (;;) {
    TAG_RE.lastIndex = from;
    let m;
    while ((m = TAG_RE.exec(src)) && !(m[1] === 'template' && /\sv-for\s*=/.test(m[2]) && !keyOf(parseAttrs(m[2])))) {}
    TAG_RE.lastIndex = 0;
    if (!m) return src;
    const open = m.index;
    const start = open + m[0].length;
    const close = findElementEnd(src, start, 'template');
    from = start;
    if (!close) continue;
    const children = [];
    const re = new RegExp(NESTING_SRC, 'g');
    re.lastIndex = start;
    let depth = 0;
    let c;
    while ((c = re.exec(src)) && c.index < close.start) {
      if (c[1]) depth--;
      else if (c[2]) {
        if (depth === 0) children.push({ index: c.index, text: c[0], attrs: parseAttrs(c[3] ?? '') });
        if (!c[5] && !VOID_TAGS.has(c[2].toLowerCase())) depth++;
      }
    }
    const keys = children.map(ch => keyOf(ch.attrs));
    if (!keys.some(Boolean)) continue;
    const same = keys.every(k => k && k.name === keys[0].name && k.value === keys[0].value);
    if (!same) {
      const flag = fc.flag('vue3', '<template v-for>: Vue 3 wants the key on the <template>, not on its children, whose keys differ here; move one key up by hand.');
      src = src.slice(0, open) + flag + src.slice(open);
      from = start + flag.length;
      continue;
    }
    let out = src.slice(0, open) + m[0].replace(/(\s*\/?>)$/, ` ${keys[0].name}="${keys[0].value}"$1`);
    let last = start;
    children.forEach((ch, i) => {
      out += src.slice(last, ch.index) + ch.text.replace(keys[i].raw, '');
      last = ch.index + ch.text.length;
    });
    src = out + src.slice(last);
    fc.change('<template v-for> key moved from its children to the <template> (Vue 3)');
  }
}

function rowChildren(src, fc) {
  if (!/\brow\b|<(?:b-row|BRow|b-form-row|BFormRow)\b/.test(src)) return src;
  const re = new RegExp(NESTING_SRC, 'g');
  const stack = [];
  const rows = [];
  let m;
  while ((m = re.exec(src))) {
    if (m[1]) {
      const i = stack.map(e => e.name).lastIndexOf(m[1]);
      if (i >= 0) stack.length = i;
      continue;
    }
    if (!m[2]) continue;
    const name = m[2];
    const kebab = toKebab(name);
    const attrs = parseAttrs(m[3] ?? '');
    const cls = (attrs.find(a => a.name === 'class')?.value ?? '').split(/\s+/);
    const host = stack.at(-1)?.rowHost;
    if (host && !ROW_SKIP_TAGS.has(kebab) && !(isComponentTag(name) && !kebab.startsWith('b-'))
      && !cls.some(c => /^col(-|$)/.test(c) || c === 'w-100')
      && !attrs.some(a => /^(?::|v-bind:)class$|^v-bind$/.test(a.name) || (a.name === 'type' && a.value === 'hidden'))) {
      host.push({ index: m.index, name });
    }
    const isRow = kebab === 'b-row' || kebab === 'b-form-row' || cls.includes('row') || cls.includes('form-row');
    const entry = { name, rowHost: isRow ? [] : kebab === 'template' ? stack.at(-1)?.rowHost : null };
    if (isRow) rows.push(entry.rowHost);
    if (!m[5] && !VOID_TAGS.has(name.toLowerCase())) stack.push(entry);
  }
  const inserts = rows.filter(r => r.length).map(r => [r[0].index, fc.flag('bs5-css',
    `<${r[0].name}>${r.length > 1 ? ` (and ${r.length - 1} more)` : ''} directly inside a .row: Bootstrap 5 gives every child of a row width: 100% and gutter padding, so it now spans the row. Give it a column class (col-auto keeps it content-sized), or move it out of the row.`)]);
  for (const [at, text] of inserts.sort((a, b) => b[0] - a[0])) src = src.slice(0, at) + text + src.slice(at);
  return src;
}

function transformTemplate(src, fc) {
  if (!src.includes('<')) return src;
  src = src.replace(BV_ALIAS_TAG_RE, (all, slash, name) => {
    const to = BV_ALIASES[toKebab(name)];
    if (!slash) fc.change(`<${toKebab(name)}> → <${to}> (BootstrapVue alias)`);
    return `<${slash}${sameCase(name, to)}`;
  });
  src = unwrapInputGroupAddons(src, fc);
  src = wrapSlotElements(src, fc);
  src = renameClosingTags(src, fc.opts);
  src = src.replace(TAG_RE, (all, name, attrSrc, trail, self, offset, whole) =>
    processTag(all, name, attrSrc, trail, self === '/', fc, () => openElements(whole, offset), { src: whole, end: offset + all.length }));
  src = tableSlotData(src, fc);
  src = rowChildren(src, fc);
  src = templateForKeys(src, fc);
  return src.replace(/\{\{([\s\S]*?)\}\}/g, (all, expr) =>
    (hasFilter(expr) ? fc.flag('vue3', 'Vue 3 removed filters ({{ value | filter }}): call a method instead.') : '') + all);
}

// <b-table> slot data, renamed with row details → row expansion. A destructured name keeps its
// local name ({ toggleDetails } → { toggleExpansion: toggleDetails }); row.toggleDetails is renamed
// inside the slot.
const TABLE_SLOT_DATA = { toggleDetails: 'toggleExpansion', detailsShowing: 'expansionShowing' };
function tableSlotData(src, fc) {
  if (!/\b(toggleDetails|detailsShowing)\b/.test(src)) return src;
  const re = new RegExp(TAG_RE.source, 'g');
  let m;
  while ((m = re.exec(src))) {
    const [all, name, attrSrc, trail, self] = m;
    if (name !== 'template' || self) continue;
    const parent = toKebab(openElements(src, m.index).at(-1) ?? '');
    if (parent !== 'b-table' && parent !== 'b-table-lite') continue;
    const attrs = parseAttrs(attrSrc);
    const slot = attrs.find(a => /^(#|v-slot)/.test(a.name) && a.value !== undefined);
    if (!slot) continue;
    const scope = slot.value.trim();
    const end = m.index + all.length;
    if (scope.startsWith('{')) {
      // A name after a colon is a local name ({ toggleExpansion: toggleDetails }) and stays.
      const value = slot.value.replace(/(?<!:\s*)\b(toggleDetails|detailsShowing)\b(\s*:)?/g, (_, key, colon) =>
        (colon ? TABLE_SLOT_DATA[key] + colon : `${TABLE_SLOT_DATA[key]}: ${key}`));
      if (value === slot.value) continue;
      Object.assign(slot, { value, dirty: true });
      const tag = `<${name}${attrs.map(serializeAttr).join('')}${trail}>`;
      src = src.slice(0, m.index) + tag + src.slice(end);
      re.lastIndex = m.index + tag.length;
    } else if (/^[A-Za-z_$][\w$]*$/.test(scope)) {
      const close = findElementEnd(src, end, 'template');
      if (!close) continue;
      const inner = src.slice(end, close.start);
      const renamed = inner.replace(new RegExp(`(?<![\\w$.])(${escapeRe(scope)}\\s*\\.\\s*)(toggleDetails|detailsShowing)\\b`, 'g'), (_, obj, key) => obj + TABLE_SLOT_DATA[key]);
      if (renamed === inner) continue;
      src = src.slice(0, end) + renamed + src.slice(close.start);
    } else {
      continue;
    }
    fc.change('<b-table> slot data toggleDetails / detailsShowing → toggleExpansion / expansionShowing');
  }
  return src;
}

// <b-input-group-prepend> / -append: Bootstrap 5 input groups take their addons as direct children.
function unwrapInputGroupAddons(src, fc) {
  const re = new RegExp(`<(b-input-group-(?:prepend|append)|BInputGroup(?:Prepend|Append))(?=[\\s/>])((?:${ATTR_SRC})*)(\\s*)(\\/?)>`, 'g');
  let m;
  while ((m = re.exec(src))) {
    const [open, name, attrSrc, trail, self] = m;
    const start = m.index;
    const t = new Tag(name, attrSrc, trail, self === '/');
    const isText = t.live.filter(a => toKebab(a.name) === 'is-text');
    const rest = t.live.filter(a => toKebab(a.name) !== 'is-text');
    if (self) {
      src = cutRange(src, start, start + open.length);
      re.lastIndex = start;
      continue;
    }
    const close = findElementEnd(src, start + open.length, name);
    const structural = rest.every(a => /^(v-if|v-else-if|v-else|v-for|:key|key)$/.test(a.name));
    if (!close || (!isText.length && !structural)) {
      const why = close ? `${rest.map(a => a.name).join(', ')} would be lost` : 'no closing tag found';
      const s = fc.flag('bs5-css', `<${name}>: Bootstrap 5 has no prepend/append wrapper; move its children into the input group by hand (${why}).`);
      src = src.slice(0, start) + s + src.slice(start);
      re.lastIndex = start + s.length + open.length;
      continue;
    }
    if (isText.length) {
      isText.forEach(a => t.remove(a));
      t.newName = sameCase(name, 'b-input-group-text');
    } else if (rest.length) {
      t.newName = 'template';
    }
    if (t.newName !== name) {
      const inner = src.slice(start + open.length, close.start);
      src = src.slice(0, start) + t.toString() + inner + `</${t.newName}>` + src.slice(close.end);
      re.lastIndex = start + 1;
    } else {
      // Dedent the children to where the wrapper was, then drop the wrapper's tags.
      const inner = src.slice(start + open.length, close.start);
      const indent = /[ \t]*$/.exec(src.slice(src.lastIndexOf('\n', start - 1) + 1, start))[0].length;
      const lines = inner.split('\n');
      const depths = lines.slice(1).filter(l => l.trim()).map(l => /^[ \t]*/.exec(l)[0].length);
      const extra = depths.length ? Math.min(...depths) - indent : 0;
      const dedented = extra > 0 ? lines.map((l, i) => (i ? l.slice(Math.min(extra, /^[ \t]*/.exec(l)[0].length)) : l)).join('\n') : inner;
      const closeStart = start + open.length + dedented.length;
      src = src.slice(0, start + open.length) + dedented + src.slice(close.start);
      src = cutRange(src, closeStart, closeStart + (close.end - close.start));
      src = cutRange(src, start, start + open.length);
      re.lastIndex = start;
    }
    fc.change(isText.length ? '<b-input-group-prepend/append is-text> → <b-input-group-text>' : '<b-input-group-prepend/append> unwrapped');
  }
  return src;
}

// <div slot="footer" slot-scope="x" v-if="y"> → <template v-if="y" #footer="x"><div>…</div></template>.
// v-if / v-else-if / v-else move to the <template>, so the slot itself stays conditional as in Vue 2.
function wrapSlotElements(src, fc) {
  const re = new RegExp(TAG_RE.source, 'g');
  let m;
  while ((m = re.exec(src))) {
    const [all, name, attrSrc, trail, self] = m;
    if (name === 'template' || !/\s(:|v-bind:)?slot\s*=/.test(attrSrc)) continue;
    if (src.lastIndexOf('<!--', m.index) > src.lastIndexOf('-->', m.index)) continue;
    const t = new Tag(name, attrSrc, trail, self === '/');
    const slot = t.live.find(a => a.name === 'slot' && a.value !== undefined);
    const scope = t.live.find(a => a.name === 'slot-scope');
    const bound = t.live.find(a => /^(:|v-bind:)slot$/.test(a.name));
    const cond = t.live.filter(a => /^v-(if|else-if|else)$/.test(a.name));
    let problem = null;
    if (bound) problem = 'dynamic :slot: use <template #[name]> in Vue 3.';
    else if (!slot) continue;
    else if (!/^[\w$-]+(\([^.\s()]*\))?$/.test(slot.value)) problem = `slot="${slot.value}": wrap it in <template #…> by hand (names with "." need dynamic slot syntax).`;
    else if (cond.length && t.live.some(a => a.name === 'v-for')) problem = `slot="${slot.value}" with v-for and v-if / v-else: wrap it in <template #${slot.value}> by hand.`;
    else problem = slotProblem(openElements(src, m.index), slot.value);
    const close = !problem && !self && !VOID_TAGS.has(name.toLowerCase()) ? findElementEnd(src, m.index + all.length, name) : null;
    if (!problem && !self && !VOID_TAGS.has(name.toLowerCase()) && !close) problem = `slot="${slot.value}": no closing tag found; wrap it in <template #${slot.value}> by hand.`;
    if (problem) {
      const s = fc.flag('slots', problem);
      src = src.slice(0, m.index) + s + src.slice(m.index);
      re.lastIndex = m.index + s.length + all.length;
      continue;
    }
    t.remove(slot);
    if (scope) t.remove(scope);
    cond.forEach(a => t.remove(a));
    const q = scope?.value.includes('"') ? "'" : '"';
    const open = `<template${cond.map(a => ` ${a.raw.trim()}`).join('')} #${slot.value}${scope ? `=${q}${scope.value}${q}` : ''}>`;
    const tag = t.toString();
    if (close) {
      src = src.slice(0, m.index) + open + tag + src.slice(m.index + all.length, close.end) + '</template>' + src.slice(close.end);
    } else {
      src = src.slice(0, m.index) + open + tag + '</template>' + src.slice(m.index + all.length);
    }
    re.lastIndex = m.index + open.length + tag.length;
    fc.change('slot="…" on an element → <template #…>');
  }
  return src;
}

function renameClosingTags(src, opts) {
  for (const [from, to] of Object.entries(BVN_TAG_RENAMES)) {
    src = src.replace(new RegExp(`</(${from}|${toPascal(from)})(\\s*)>`, 'g'), (_, n, ws) => `</${sameCase(n, to)}${ws}>`);
  }
  if (opts.icons === 'font') src = src.replace(/<\/(b-icon(?:-[\w-]+)?|BIcon(?!stack\b)\w*)\s*>/g, '</i>');
  return src;
}

function processTag(all, name, attrSrc, trail, self, fc, ancestors, pos) {
  const t = new Tag(name, attrSrc, trail, self);
  t.ancestors = ancestors;
  t.pos = pos;
  const ctx = fc.scoped();
  const kebab = toKebab(name);
  componentRules(t, kebab, ctx);
  elementRules(t, kebab, ctx);
  genericRules(t, ctx);
  return ctx.pending.join('') + (t.changed ? t.toString() : all);
}

// Elements whose Bootstrap 5 class depends on the tag they are on. Runs before the class renames.
const INLINE_TAGS = new Set(['small', 'span', 'em', 'strong', 'i', 'b', 'a', 'label', 'code', 'abbr', 'cite', 'mark', 'u', 's', 'sub', 'sup']);
const LINK_COMPONENTS = new Set(['router-link', 'nuxt-link', 'b-link']);
// Labels with these classes are spaced by their own component (or hidden), so they get no .form-label.
const LABEL_SKIP = /^(form-label|form-check-label|col-form-label(-sm|-lg)?|input-group-text|btn(-.+)?|sr-only(-focusable)?|visually-hidden(-focusable)?|custom-.+|form-check.*|form-switch|nav-link|navbar-text|dropdown-item(-text)?|list-group-item.*|page-link|badge|m[by]?-.+)$/;
const NAVBAR_MSG = '.navbar: Bootstrap 5 navbars have no side padding of their own and expect a .container or .container-fluid inside. Wrap the navbar\'s content in <div class="container-fluid">, or set $navbar-padding-x: 1rem.';

function swapClasses(a, re, to, label, ctx) {
  const value = a.value.replace(re, to);
  if (value === a.value) return;
  Object.assign(a, { value, dirty: true });
  ctx.change(label);
}

function elementRules(t, kebab, ctx) {
  const cls = t.live.find(a => a.name === 'class' && a.value !== undefined);
  const list = cls ? cls.value.split(/\s+/).filter(Boolean) : [];
  const bound = t.live.some(a => /^(:|v-bind:)class$/.test(a.name));
  // Vue 3 reads is on a plain element as a customized built-in element unless it starts with vue:.
  if (!isComponentTag(t.name)) {
    for (const a of t.live) {
      const info = attrInfo(a.name);
      if (info.prop !== 'is' || info.kind === 'on' || info.kind === 'dir') continue;
      if (info.kind === 'static' && a.value && !a.value.startsWith('vue:')) {
        Object.assign(a, { value: `vue:${a.value}`, dirty: true });
        ctx.change('<tr is="x"> → is="vue:x" (Vue 3)');
      } else if (info.kind === 'bind') {
        ctx.flag('vue3', `<${t.name} ${a.name}>: on a plain element Vue 3 needs the component name prefixed with "vue:".`);
      }
    }
  }
  // Vue 3 renamed the transition's enter-class / leave-class to enter-from-class / leave-from-class.
  if (kebab === 'transition' || kebab === 'transition-group') {
    for (const a of t.live) {
      const m = /^(:|v-bind:)?(enter|leave)-class$/.exec(a.name);
      if (!m) continue;
      Object.assign(a, { name: `${m[1] ?? ''}${m[2]}-from-class`, dirty: true });
      ctx.change('<transition> enter-class / leave-class → enter-from-class / leave-from-class (Vue 3)');
    }
  }
  // Bootstrap 5 styles selects with .form-select; .form-control on a <select> loses the arrow.
  if (t.name === 'select' && cls) {
    swapClasses(cls, /(^|\s)form-control(-sm|-lg)?(?=\s|$)/g, '$1form-select$2', '<select class="form-control"> → form-select', ctx);
  }
  // Bootstrap 4 gave every <label> margin-bottom: .5rem; Bootstrap 5 only gives it to .form-label.
  if (t.name === 'label' && !bound && !list.some(c => LABEL_SKIP.test(c))) {
    t.addClass('form-label', true);
    ctx.change('<label> + form-label (labels lost their bottom margin)');
  }
  // .form-text no longer sets display: block, so on an inline element its top margin did nothing.
  if (INLINE_TAGS.has(t.name) && list.includes('form-text') && !bound && !list.some(c => /^d-/.test(c))) {
    t.addClass('d-block');
    ctx.change('inline .form-text + d-block');
  }
  // .text-primary etc. no longer darken links on hover; the .link-* classes do.
  if ((t.name === 'a' || LINK_COMPONENTS.has(kebab)) && cls && !list.some(c => /^btn(-|$)/.test(c))) {
    swapClasses(cls, new RegExp(`(^|\\s)text-(${VARIANT})(?=\\s|$)`, 'g'), '$1link-$2', 'link .text-* → .link-* (hover color)', ctx);
  }
  if (!isComponentTag(t.name) && list.includes('navbar') && !t.self && t.pos && lacksContainer(t.pos.src, t.pos.end, t.name)) {
    ctx.flag('bs5-css', NAVBAR_MSG);
  }
}

// True when a navbar's first child is plain content rather than a container. Components, <template>
// and children with a bound class are given the benefit of the doubt.
function lacksContainer(src, from, name) {
  const close = findElementEnd(src, from, name);
  if (!close) return false;
  const inner = src.slice(from, close.start).replace(SENTINEL_RE, '').replace(/<!--[\s\S]*?-->/g, '').trimStart();
  if (!inner) return false;
  const m = new RegExp(`^${TAG_RE.source}`).exec(inner);
  if (!m) return true;
  if (m[1] === 'template' || isComponentTag(m[1])) return false;
  const attrs = parseAttrs(m[2]);
  if (attrs.some(a => /^(:|v-bind:)class$/.test(a.name))) return false;
  const classes = attrs.find(a => a.name === 'class')?.value?.split(/\s+/) ?? [];
  return !classes.some(c => /^container(-fluid|-sm|-md|-lg|-xl|-xxl)?$/.test(c));
}

function genericRules(t, ctx) {
  const isComponent = isComponentTag(t.name);
  for (const a of t.live) {
    const info = attrInfo(a.name);
    if (info.kind === 'on' && info.mods.includes('native')) {
      a.name = a.name.replace('.native', '');
      a.dirty = true;
      ctx.change('@event.native → @event');
    }
    if (info.kind === 'bind' && info.mods.includes('sync')) {
      const rest = info.mods.filter(x => x !== 'sync');
      a.name = `v-model:${info.prop}${rest.length ? '.' + rest.join('.') : ''}`;
      a.dirty = true;
      ctx.change(':prop.sync → v-model:prop');
    }
    if (a.value === undefined) continue;
    if (info.kind === 'bind' || (info.kind === 'static' && info.prop === 'style')) {
      const v = info.kind === 'static' ? mapCssVars(a.value, ctx) : mapStringLiterals(a.value, s => mapCssVars(s, ctx, true));
      if (v !== a.value) Object.assign(a, { value: v, dirty: true });
    }
    if (info.kind === 'static' && isClassProp(info.prop)) {
      const v = mapClassList(a.value, ctx);
      if (v !== a.value) Object.assign(a, { value: v, dirty: true });
    } else if (info.kind !== 'static') {
      const v = info.kind === 'bind' && isClassProp(info.prop)
        ? mapStringLiterals(a.value, s => mapClassList(s, ctx))
        : mapKeyedClasses(a.value, ctx);
      if (v !== a.value) Object.assign(a, { value: v, dirty: true });
      if (info.kind === 'bind' && hasFilter(a.value)) ctx.flag('vue3', `Vue 3 removed filters (${a.name}="… | filter"): call a method instead.`);
      for (const [re, rule, msg] of CODE_FLAGS) {
        re.lastIndex = 0;
        if (re.test(a.value)) ctx.flag(rule, msg);
      }
    }
  }
  for (const a of t.live) {
    const m = /^v-b-(visible|hover)\b/.exec(a.name);
    if (m) ctx.flag('not-ported', `v-b-${m[1]}: not in BootstrapVueNext; use VueUse's ${m[1] === 'visible' ? 'useElementVisibility' : 'useElementHover'}.`);
    tooltipModifiers(a, ctx);
    scrollspy(a, ctx);
    if (attrInfo(a.name).kind === 'on' && a.value) {
      const v = refCalls(a.value, ctx);
      if (v !== a.value) Object.assign(a, { value: v, dirty: true });
    }
  }
  // Vue 3 evaluates v-if before v-for on the same element, so v-if can't see the loop variables.
  const vFor = t.live.find(a => a.name === 'v-for');
  const vIf = t.live.find(a => a.name === 'v-if');
  if (vFor && vIf && vFor.value && vIf.value) {
    const vars = (/^\s*\(?([^)]*?)\)?\s+(?:in|of)\s/.exec(vFor.value)?.[1] ?? '').split(/[\s,{}[\]:]+/).filter(n => /^[A-Za-z_$][\w$]*$/.test(n));
    if (vars.some(n => new RegExp(`(?<![\\w$.])${escapeRe(n)}(?![\\w$])`).test(vIf.value))) {
      ctx.flag('vue3', `<${t.name} v-for v-if>: Vue 3 runs v-if before v-for, so v-if="${vIf.value}" can't see ${vars.join(', ')}. Filter the list in a computed property, or move v-for to a <template> around the element.`);
    }
  }
  if (t.name === 'template') {
    convertTemplateSlot(t, ctx);
    // Slots BootstrapVueNext renamed.
    for (const a of t.live) {
      const m = /^(#|v-slot:)([\w-]+)$/.exec(a.name);
      const parent = m ? toKebab(t.ancestors().at(-1) ?? '') : '';
      const gone = m && BVN_SLOTS_GONE[parent];
      if (gone && Object.hasOwn(gone, m[2])) ctx.flag('verify-props', `<${parent}> slot ${m[2]}: ${gone[m[2]]}`);
      const table = BVN_SLOT_RENAMES[parent];
      if (!table || !Object.hasOwn(table, m[2])) continue;
      a.name = m[1] + table[m[2]];
      a.dirty = true;
      ctx.change(`<${parent}> slot ${m[2]} → ${table[m[2]]}`);
    }
  }
  // Bootstrap's own JavaScript API (data-toggle etc.) on plain elements is data-bs-* in Bootstrap 5.
  if (!isComponent && t.live.some(a => /^(:|v-bind:)?data-(toggle|dismiss|ride|spy|slide|slide-to)$/.test(a.name))) {
    // Bootstrap 5 has no buttons plugin, so data-toggle="buttons" is flagged and left as it is.
    const buttons = t.live.find(a => a.name === 'data-toggle' && a.value === 'buttons');
    const classes = t.live.find(a => a.name === 'class')?.value?.split(/\s+/) ?? [];
    if (buttons && !classes.includes('btn-group-toggle')) {
      ctx.flag('bs5-css', 'data-toggle="buttons": Bootstrap 5 has no buttons plugin; use <input type="checkbox|radio" class="btn-check"> followed by <label class="btn">.');
    }
    for (const a of t.live) {
      if (a === buttons) continue;
      const m = /^(:|v-bind:)?data-(toggle|target|dismiss|ride|slide|slide-to|parent|spy|offset|placement|content|trigger|container|backdrop|keyboard|interval|boundary|display|reference|html|delay|animation|focus)$/.exec(a.name);
      if (!m) continue;
      a.name = `${m[1] ?? ''}data-bs-${m[2]}`;
      a.dirty = true;
      ctx.change('data-* → data-bs-*');
    }
  }
}

// Modifiers BootstrapVueNext's v-b-tooltip / v-b-popover read. It ignores the others, so BootstrapVue's
// .d500, .o10, .topleft, .nofade, .html and .v-danger silently stop working.
const TOOLTIP_MODIFIERS = new Set(['hover', 'focus', 'click', 'manual', 'top', 'bottom', 'left', 'right', 'show', 'inline', 'realtime', 'lazy', 'interactive', 'body', 'child']);
const TOOLTIP_PLACEMENTS = {
  topleft: 'top-start', topright: 'top-end', bottomleft: 'bottom-start', bottomright: 'bottom-end',
  lefttop: 'left-start', leftbottom: 'left-end', righttop: 'right-start', rightbottom: 'right-end', auto: 'auto',
};

function tooltipModifiers(a, ctx) {
  const m = /^v-b-(tooltip|popover)(?::([\w-]+))?((?:\.[\w-]+)*)$/.exec(a.name);
  if (!m) return;
  const [, kind, arg, modSrc] = m;
  const ignored = [];
  const options = [];
  const gone = [];
  for (const mod of modSrc.split('.').filter(Boolean)) {
    // Tooltips are non-interactive by default in BootstrapVueNext.
    if (TOOLTIP_MODIFIERS.has(mod) || (mod === 'noninteractive' && kind === 'tooltip')) continue;
    ignored.push(`.${mod}`);
    let n;
    if ((n = /^d(\d+)$/.exec(mod))) options.push(`delay: ${n[1]}`);
    else if ((n = /^d([sh])(\d+)$/.exec(mod))) options.push(`delay: { ${n[1] === 's' ? 'show' : 'hide'}: ${n[2]} }`);
    else if ((n = /^o(-?\d+)$/.exec(mod))) options.push(`offset: ${n[1]}`);
    else if (TOOLTIP_PLACEMENTS[mod]) options.push(`placement: '${TOOLTIP_PLACEMENTS[mod]}'`);
    else if (mod === 'window' || mod === 'viewport') options.push("boundary: 'viewport'");
    else if (mod === 'nofade') options.push('noFade: true');
    else if (mod === 'noninteractive') options.push('noninteractive: true');
    else gone.push(`.${mod}`);
  }
  if (!ignored.length && !arg) return;
  const parts = [];
  if (ignored.length) parts.push(`BootstrapVueNext's directive ignores ${ignored.join(' ')}`);
  if (options.length) parts.push(`pass { ${options.join(', ')} } in its value instead`);
  if (gone.length) parts.push(`${gone.join(' ')} ${gone.length > 1 ? 'have' : 'has'} no equivalent (there is no raw-HTML or variant option)`);
  if (arg) parts.push(`the :${arg} container is gone too (use .body / .child, or teleportTo in the value)`);
  ctx.flag('verify-props', `${a.name}: ${parts.join('; ')}.`);
}

// BootstrapVueNext's v-b-scrollspy takes the content element as its argument or value and watches
// that element's direct children with an id (IntersectionObserver); BootstrapVue's offset and
// method modifiers and options are ignored.
// Template ref methods that changed, for refs whose component the SFC's template shows.
const REF_METHODS = {
  'b-carousel': { setSlide: 'slideTo', start: 'resume' },
  'b-form-input': Object.fromEntries(['select', 'setSelectionRange', 'setRangeText', 'setCustomValidity', 'checkValidity', 'reportValidity'].map(m => [m, `element.${m}`])),
};
REF_METHODS['b-form-textarea'] = REF_METHODS['b-form-input'];
const TAB_METHODS = /^(?:activateTab|nextTab|previousTab|firstTab|lastTab)$/;
const REF_RE = String.raw`(\$refs(?:\.([\w$]+)|\[\s*['"]([\w$-]+)['"]\s*\])\??\.)`;

function refCalls(src, ctx) {
  const refs = ctx.refs;
  if (!refs?.size || !src.includes('$refs')) return src;
  const flag = (rule, msg) => ctx.flag(rule, msg) ?? '';
  src = src.replace(new RegExp(String.raw`${REF_RE}\$emit\(\s*(['"])(open|close|enable|disable)\4\s*\)`, 'g'), (all, pre, n1, n2, q, ev) => {
    const tag = refs.get(n1 ?? n2);
    if (tag !== 'b-tooltip' && tag !== 'b-popover') return all;
    if (ev === 'enable' || ev === 'disable') return flag('verify-props', `$refs.${n1 ?? n2}.$emit('${ev}'): gone; keep the ${tag.slice(2)} from showing with v-model or manual instead.`) + all;
    ctx.change(`$refs.x.$emit('${ev}') → ${ev === 'open' ? 'show' : 'hide'}() (<${tag}>)`);
    return `${pre}${ev === 'open' ? 'show' : 'hide'}()`;
  });
  return src.replace(new RegExp(String.raw`${REF_RE}([\w$]+)(?=\s*\()`, 'g'), (all, pre, n1, n2, method) => {
    const tag = refs.get(n1 ?? n2);
    if (tag === 'b-tabs' && TAB_METHODS.test(method)) {
      return flag('verify-props', `$refs.${n1 ?? n2}.${method}(): BTabs has no methods; bind v-model:index and set the index instead.`) + all;
    }
    const to = REF_METHODS[tag]?.[method];
    if (!to) return all;
    ctx.change(`$refs.x.${method}() → ${to}() (<${tag}>)`);
    return pre + to;
  });
}

// ref="name" → the component's kebab name (aliases resolved), from the template of an SFC.
function templateRefs(sfc) {
  const refs = new Map();
  const tpl = sfc.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '');
  for (const m of tpl.matchAll(TAG_RE)) {
    const ref = parseAttrs(m[2]).find(a => a.name === 'ref' && a.value);
    if (!ref) continue;
    const kebab = toKebab(m[1]);
    refs.set(ref.value, BV_ALIASES[kebab] ?? kebab);
  }
  return refs;
}

function scrollspy(a, ctx) {
  const m = /^v-b-scrollspy(?::([\w-]+))?((?:\.[\w-]+)*)$/.exec(a.name);
  if (!m) return;
  const parts = [];
  if (m[2]) parts.push(`${m[2].slice(1).split('.').map(x => `.${x}`).join(' ')} ${m[2].split('.').length > 2 ? 'are' : 'is'} ignored (tune rootMargin in the value instead)`);
  if (!m[1] && !a.value) parts.push("with no element it watches nothing (BootstrapVue used the page): pass the content element's id as the argument");
  if (/\b(?:offset|method|throttle)\s*:/.test(a.value ?? '')) parts.push('offset, method and throttle in the value are ignored');
  ctx.flag('verify-props', `${a.name}: BootstrapVueNext watches the direct children with an id of the content element (the argument or value)${parts.length ? `; ${parts.join('; ')}` : ''}. Check the nav still highlights.`);
}

function convertTemplateSlot(t, ctx) {
  const slot = t.live.find(a => a.name === 'slot' && a.value !== undefined);
  const scope = t.live.find(a => (a.name === 'slot-scope' || a.name === 'scope') && a.value !== undefined);
  if (t.live.some(a => /^(:|v-bind:)slot$/.test(a.name))) {
    ctx.flag('slots', 'dynamic :slot: use <template #[name]> in Vue 3.');
    return;
  }
  if (!slot && !scope) return;
  const name = slot ? slot.value : 'default';
  if (!/^[\w$-]+(\([^.\s()]*\))?$/.test(name)) {
    ctx.flag('slots', `slot="${name}": convert to v-slot by hand (names with "." need dynamic slot syntax).`);
    return;
  }
  const problem = slotProblem(t.ancestors(), name);
  if (problem) {
    ctx.flag('slots', problem);
    return;
  }
  const target = slot ?? scope;
  Object.assign(target, { name: `#${name}`, value: scope?.value, quote: scope?.quote ?? '', eq: scope?.eq, dirty: true });
  if (slot && scope) t.remove(scope);
  ctx.change('slot / slot-scope → #slot');
}

function componentRules(t, kebab, ctx) {
  if (kebab === 'b-icon' || kebab.startsWith('b-icon-')) return convertIcon(t, kebab, ctx);
  if (POPPER_TAGS.has(kebab)) popperValues(t, kebab, ctx);
  if (OPTION_TAGS.has(kebab)) optionsObject(t, ctx);
  if (BVN_NOT_PORTED[kebab]) ctx.flag('not-ported', `<${t.name}>: ${BVN_NOT_PORTED[kebab]}`);
  if (BVN_MODEL[kebab]) convertModel(t, kebab, ctx);
  for (const [from, to] of Object.entries(BVN_PROP_RENAMES[kebab] ?? {})) renameProp(t, from, to, kebab, ctx);
  for (const [from, to] of Object.entries(BVN_EVENT_RENAMES[kebab] ?? {})) {
    for (const a of t.byEvent(from)) {
      if (t.live.some(x => attrInfo(x.name).kind === 'on' && toKebab(attrInfo(x.name).event) === to)) {
        ctx.flag('verify-props', `<${t.name}> @${from}: BootstrapVueNext emits @${to} instead, which this element already listens to; merge the two handlers.`);
        continue;
      }
      renameEvent(a, to);
      ctx.change(`<${kebab}> @${from} → @${to}`);
    }
  }
  if (BVN_CLASS_PROPS[kebab]) classPropToClass(t, BVN_CLASS_PROPS[kebab], kebab, ctx);
  for (const [prop, msg] of Object.entries(BVN_PROPS_GONE[kebab] ?? {})) {
    for (const a of t.byProp(prop)) ctx.flag('verify-props', `<${t.name}> ${a.name}: ${msg}`);
  }
  for (const [event, msg] of Object.entries(BVN_EVENTS_GONE[kebab] ?? {})) {
    for (const a of t.byEvent(event)) ctx.flag('verify-props', `<${t.name}> ${a.name}: ${msg}`);
  }
  // BootstrapVueNext dropped every raw-HTML prop (migrate-to-vue3.mjs converts the modal's).
  if (kebab.startsWith('b-') && kebab !== 'b-modal') {
    for (const a of t.live) {
      const { kind, prop } = attrInfo(a.name);
      if ((kind !== 'static' && kind !== 'bind') || !/^(html|html-field|[\w-]+-html)$/.test(prop)) continue;
      const instead = prop === 'html-field' ? 'options are text only (render the child components yourself for markup)' : 'put the markup in the matching slot';
      ctx.flag('verify-props', `<${t.name}> ${a.name}: BootstrapVueNext has no raw-HTML props; ${instead}.`);
    }
  }
  if (BVN_TAG_RENAMES[kebab]) {
    t.newName = sameCase(t.name, BVN_TAG_RENAMES[kebab]);
    ctx.change(`<${kebab}> → <${BVN_TAG_RENAMES[kebab]}>`);
  }
  if (LINK_TAGS.has(kebab)) {
    for (const [prop, msg] of Object.entries(LINK_PROPS_GONE)) {
      for (const a of t.byProp(prop)) ctx.flag('router', `${a.name} on <${t.name}>: ${msg}`);
    }
  }
  switch (kebab) {
    case 'b-button':
      propToClass(t, 'block', 'w-100', kebab, ctx);
      break;
    case 'b-row':
      propToClass(t, 'no-gutters', 'g-0', kebab, ctx);
      break;
    case 'b-form-row':
      t.addClass('g-2');
      break;
    case 'b-img':
    case 'b-img-lazy':
      propToClass(t, 'left', 'float-start', kebab, ctx);
      propToClass(t, 'right', 'float-end', kebab, ctx);
      propToClass(t, 'center', 'd-block mx-auto', kebab, ctx);
      if (kebab === 'b-img-lazy') lazyImage(t, kebab, ctx);
      break;
    case 'b-card-img':
    case 'b-card-img-lazy':
      sidesToPlacement(t, '', 'placement', kebab, ctx);
      if (kebab === 'b-card-img-lazy') lazyImage(t, kebab, ctx);
      break;
    case 'b-card':
      cardOverlay(t, ctx);
      sidesToPlacement(t, 'img-', 'img-placement', kebab, ctx);
      break;
    case 'b-form-input':
    case 'b-form-textarea':
      inputModifiers(t, kebab, ctx);
      if (t.byEvent('change').length) {
        ctx.flag('verify-props', `<${t.name}> @change: BootstrapVueNext passes the browser's change event, not the value; use $event.target.value, or v-model.lazy with @update:model-value.`);
      }
      break;
    case 'b-sidebar': {
      sidebarPlacement(t, ctx);
      sidebarBackdrop(t, ctx);
      const look = sidebarVariants(t, ctx);
      ctx.flag('verify-props', `<b-sidebar> is now <b-offcanvas>: check width, shadow and the default slot.${look.length ? ` BootstrapVue's sidebar was ${look.join(' ')} by default; add class="${look.join(' ')}" to keep that look.` : ''}`);
      break;
    }
    case 'b-avatar':
      avatarBadge(t, ctx);
      break;
    case 'b-dropdown':
    case 'b-nav-item-dropdown':
      dropdownPlacement(t, kebab, ctx);
      break;
    case 'b-navbar':
      navbarType(t, ctx);
      break;
    case 'b-toast':
      toastRules(t, ctx);
      break;
    case 'b-carousel':
      if (t.byEvent('slide').length || t.byEvent('slid').length) {
        ctx.flag('verify-props', `<${t.name}> @slide / @slid (were @sliding-start / @sliding-end): the handler now gets a BvCarouselEvent; the slide index is its .to.`);
      }
      break;
    case 'b-skeleton':
    case 'b-skeleton-table':
    case 'b-skeleton-wrapper':
      ctx.flag('verify-props', `<${t.name}> is now <${t.newName}>: check its props (animation, width, rows/columns).`);
      break;
    case 'b-table':
    case 'b-table-lite':
      tableProvider(t, ctx);
      tableFlags(t, ctx);
      break;
    case 'b-alert':
      for (const a of t.byProp('fade')) {
        if (isStaticTrue(a)) {
          t.remove(a);
          ctx.change('<b-alert> fade removed (BootstrapVueNext alerts fade by default)');
        } else {
          ctx.flag('verify-props', `<${t.name}> ${a.name}: gone; BootstrapVueNext alerts fade unless no-fade is set.`);
        }
      }
      for (const ev of ['dismissed', 'dismiss-count-down']) {
        if (t.byEvent(ev).length) ctx.flag('verify-props', `<b-alert @${ev}>: check the event name and the countdown API in BootstrapVueNext.`);
      }
      break;
    case 'b-collapse':
      if (t.has('accordion')) ctx.flag('verify-props', '<b-collapse accordion>: use <b-accordion> / <b-accordion-item>.');
      break;
    case 'b-tooltip':
    case 'b-popover':
      if (t.has('triggers')) ctx.flag('verify-props', `<${t.name} triggers>: BootstrapVueNext uses different trigger props (e.g. click, manual); check yours.`);
      // container was an element id; teleport-to takes a CSS selector.
      for (const a of t.byProp('container')) {
        if (attrInfo(a.name).kind === 'static' && a.value) {
          Object.assign(a, { name: 'teleport-to', value: a.value.startsWith('#') ? a.value : `#${a.value}`, dirty: true });
          ctx.change(`<${kebab}> container → teleport-to`);
        } else {
          ctx.flag('verify-props', `<${t.name}> ${a.name}: use teleport-to, which takes a CSS selector ("#id"), instead.`);
        }
      }
      break;
    case 'b-form':
      if (t.has('inline')) ctx.flag('bs5-css', '<b-form inline>: Bootstrap 5 removed inline forms; use the grid or flex utilities.');
      break;
    case 'b-form-file':
      ctx.flag('verify-props', '<b-form-file>: BootstrapVueNext rebuilt this for Bootstrap 5, which has no custom file input; check how it looks and its placeholder, browse-text and file-name-formatter.');
      break;
    case 'b-card-group':
      if (t.has('deck') || t.has('columns')) ctx.flag('bs5-css', '<b-card-group deck/columns>: Bootstrap 5 removed card decks and columns; use the grid (row-cols-*).');
      break;
    case 'portal':
    case 'mounting-portal':
      ctx.flag('vue3', `<${t.name}> (portal-vue): use Vue 3's <Teleport to="#id"> instead.`);
      break;
    case 'portal-target':
      ctx.flag('vue3', `<${t.name}> (portal-vue): replace it with an element that has an id, and point <Teleport to="#id"> at it.`);
      break;
    case 'b-modal':
      if (t.has('static')) ctx.flag('verify-props', '<b-modal static>: BootstrapVueNext teleports modals; check teleport-disabled / teleport-to.');
      break;
  }
}

function convertModel(t, kebab, ctx) {
  const [prop, event, model = 'model-value'] = BVN_MODEL[kebab];
  const vModel = model === 'model-value' ? 'v-model' : `v-model:${model}`;
  let manual = false;
  for (const a of t.byProp(prop)) {
    const info = attrInfo(a.name);
    if (info.kind === 'static') {
      if (a.value === undefined) Object.assign(a, { name: `:${model}`, value: 'true' });
      else a.name = model;
    } else if (info.mods.includes('sync')) {
      a.name = vModel;
    } else {
      a.name = bindPrefix(a.name) + model;
      manual = true;
    }
    a.dirty = true;
    ctx.change(`<${kebab}> ${prop} → ${model}`);
  }
  // In Vue 3 v-model binds modelValue: where the model is another prop, v-model names it.
  if (model !== 'model-value') {
    for (const a of t.live.filter(x => /^v-model(\.|$)/.test(x.name))) {
      a.name = a.name.replace(/^v-model/, vModel);
      a.dirty = true;
      ctx.change(`<${kebab}> v-model → ${vModel}`);
    }
  }
  if (event && (manual || MODEL_EVENT_ALWAYS.has(kebab))) {
    for (const a of t.byEvent(event)) {
      renameEvent(a, `update:${model}`);
      ctx.change(`<${kebab}> @${event} → @update:${model}`);
    }
  }
}

function renameProp(t, from, to, kebab, ctx) {
  for (const a of t.byProp(from)) {
    const info = attrInfo(a.name);
    a.name = (info.kind === 'bind' ? bindPrefix(a.name) : '') + to + (info.mods.length ? '.' + info.mods.join('.') : '');
    a.dirty = true;
    ctx.change(`<${kebab}> ${from} → ${to}`);
  }
}

// A prop that set classes on the component's own element (sidebar-class, custom-class…) → class.
function classPropToClass(t, prop, kebab, ctx) {
  for (const a of t.byProp(prop)) {
    if (attrInfo(a.name).kind === 'static') {
      t.remove(a);
      if (a.value?.trim()) t.addClass(a.value.trim());
    } else if (!t.live.some(x => /^(:|v-bind:)class$/.test(x.name))) {
      Object.assign(a, { name: ':class', dirty: true });
    } else {
      ctx.flag('verify-props', `<${t.name}> ${a.name}: gone; merge it into :class.`);
      continue;
    }
    ctx.change(`<${kebab}> ${prop} → class`);
  }
}

function propToClass(t, prop, cls, kebab, ctx) {
  for (const a of t.byProp(prop)) {
    if (attrInfo(a.name).kind === 'static' && (a.value === undefined || a.value === '' || a.value === 'true')) {
      t.remove(a);
      t.addClass(cls);
      ctx.change(`<${kebab}> ${prop} → class="${cls}"`);
    } else {
      ctx.flag('verify-props', `<${t.name}> ${a.name}: bound value; add class "${cls}" with :class instead.`);
    }
  }
}

function inputModifiers(t, kebab, ctx) {
  const mods = [];
  for (const p of ['trim', 'number', 'lazy']) {
    for (const a of t.byProp(p)) {
      if (attrInfo(a.name).kind === 'static' && a.value === undefined) mods.push([p, a]);
      else ctx.flag('verify-props', `<${t.name}> ${a.name}: use the v-model.${p} modifier instead.`);
    }
  }
  if (!mods.length) return;
  const vm = t.live.find(a => /^v-model(\.|$)/.test(a.name));
  if (!vm) {
    ctx.flag('verify-props', `<${t.name}> ${mods.map(([p]) => p).join('/')}: BootstrapVueNext uses v-model modifiers (v-model.trim etc.).`);
    return;
  }
  vm.name = ['v-model', ...new Set([...vm.name.split('.').slice(1), ...mods.map(([p]) => p)])].join('.');
  vm.dirty = true;
  mods.forEach(([, a]) => t.remove(a));
  ctx.change(`<${kebab}> trim/number/lazy → v-model modifiers`);
}

function sidebarPlacement(t, ctx) {
  for (const a of t.byProp('right')) {
    if (attrInfo(a.name).kind === 'static') {
      Object.assign(a, { name: 'placement', value: 'end', eq: '=', dirty: true });
    } else {
      const q = litQuote(a.value);
      Object.assign(a, { name: bindPrefix(a.name) + 'placement', value: `(${a.value}) ? ${q}end${q} : ${q}start${q}`, dirty: true });
    }
    ctx.change('<b-sidebar> right → placement="end"');
  }
}

// A boolean prop set to true in the template: bare, "", "true" or its own name.
const isStaticTrue = a => attrInfo(a.name).kind === 'static' && (a.value === undefined || a.value === '' || a.value === 'true' || toKebab(a.value) === attrInfo(a.name).prop);

// BootstrapVue's sidebar had no backdrop unless asked for, and never stopped the page scrolling.
// BootstrapVueNext's offcanvas has a backdrop and locks scrolling by default.
function sidebarBackdrop(t, ctx) {
  const backdrop = t.byProp('backdrop');
  for (const a of backdrop) {
    if (attrInfo(a.name).kind === 'static') t.remove(a);
    else Object.assign(a, { name: `${bindPrefix(a.name)}no-backdrop`, value: `!(${a.value})`, dirty: true });
  }
  if (!backdrop.length && !t.has('no-backdrop')) t.add('no-backdrop');
  if (!t.has('body-scrolling')) t.add('body-scrolling');
  ctx.change('<b-sidebar> → <b-offcanvas body-scrolling>, plus no-backdrop unless it had backdrop');
}

// BootstrapVue's sidebar was bg-light text-dark unless bg-variant / text-variant said otherwise.
// BootstrapVueNext's offcanvas has neither prop: set values become classes, and the defaults it
// would have used are returned for the review note.
function sidebarVariants(t, ctx) {
  const defaults = [];
  for (const [prop, prefix, def] of [['bg-variant', 'bg', 'light'], ['text-variant', 'text', 'dark']]) {
    const attrs = t.byProp(prop);
    if (!attrs.length) defaults.push(`${prefix}-${def}`);
    for (const a of attrs) {
      if (attrInfo(a.name).kind === 'static' && a.value) {
        t.remove(a);
        t.addClass(`${prefix}-${a.value}`);
        ctx.change(`<b-sidebar> ${prop} → class="${prefix}-${a.value}"`);
      } else {
        ctx.flag('verify-props', `<${t.name}> ${a.name}: gone; bind the ${prefix}-* class with :class instead.`);
      }
    }
  }
  return defaults;
}

// <b-card overlay> laid the body over the image; BootstrapVueNext's img-placement has an "overlay" value.
function cardOverlay(t, ctx) {
  const [a, ...more] = t.byProp('overlay');
  if (!a) return;
  if (more.length || t.has('img-placement') || Object.keys(IMG_SIDES).some(side => t.has(`img-${side}`)) || !isStaticTrue(a)) {
    ctx.flag('verify-props', `<${t.name}> ${a.name}: BootstrapVueNext uses img-placement="overlay" instead.`);
    return;
  }
  Object.assign(a, { name: 'img-placement', value: 'overlay', eq: '=', dirty: true });
  ctx.change('<b-card> overlay → img-placement="overlay"');
}

// <b-avatar badge-top badge-left> → badge-placement. Both default to BootstrapVue's corner, bottom-end.
function avatarBadge(t, ctx) {
  const attrs = [...t.byProp('badge-top'), ...t.byProp('badge-left')];
  if (!attrs.length) return;
  if (t.has('badge-placement') || !attrs.every(isStaticTrue)) {
    ctx.flag('verify-props', `<${t.name}> ${attrs.map(a => a.name).join(' ')}: BootstrapVueNext uses badge-placement ("top-start", "top-end", "bottom-start" or "bottom-end") instead.`);
    return;
  }
  const placement = `${t.has('badge-top') ? 'top' : 'bottom'}-${t.has('badge-left') ? 'start' : 'end'}`;
  attrs.forEach(a => t.remove(a));
  t.add('badge-placement', placement);
  ctx.change('<b-avatar> badge-top / badge-left → badge-placement');
}

// BootstrapVue's dropdown direction props → BootstrapVueNext's placement (a Floating UI placement).
const DROPDOWN_DIRECTIONS = ['dropup', 'dropright', 'dropleft', 'right'];
function dropdownPlacement(t, kebab, ctx) {
  const attrs = DROPDOWN_DIRECTIONS.flatMap(p => t.byProp(p));
  if (!attrs.length) return;
  const on = p => attrs.some(a => attrInfo(a.name).prop === p);
  const side = on('dropup') ? 'top' : on('dropright') ? 'right' : on('dropleft') ? 'left' : 'bottom';
  const placement = `${side}-${on('right') && (side === 'top' || side === 'bottom') ? 'end' : 'start'}`;
  if (t.has('placement') || !attrs.every(isStaticTrue)) {
    ctx.flag('verify-props', `<${t.name}> ${attrs.map(a => a.name).join(' ')}: BootstrapVueNext has no direction props; bind placement instead ("${placement}" when these are true, "bottom-start" by default).`);
    return;
  }
  attrs.forEach(a => t.remove(a));
  t.add('placement', placement);
  ctx.change(`<${kebab}> right / dropup / dropright / dropleft → placement`);
}

// <b-navbar type="dark"> added .navbar-dark; BootstrapVueNext's navbar has no type prop.
function navbarType(t, ctx) {
  for (const a of t.byProp('type')) {
    if (attrInfo(a.name).kind === 'static' && (a.value === 'dark' || a.value === 'light')) {
      t.remove(a);
      if (a.value === 'dark') t.addClass('navbar-dark');
      ctx.change(a.value === 'dark' ? '<b-navbar type="dark"> → class="navbar-dark"' : '<b-navbar type="light"> removed (navbars are light by default)');
    } else {
      ctx.flag('verify-props', `<${t.name}> ${a.name}: BootstrapVueNext's navbar has no type prop; bind :class="{ 'navbar-dark': … }" instead.`);
    }
  }
}

// BootstrapVue hid a toast after auto-hide-delay (5 s) unless no-auto-hide. BootstrapVueNext keeps it
// open while its model is true, and counts down only when the model is a number of milliseconds.
function toastRules(t, ctx) {
  const noAutoHide = t.byProp('no-auto-hide');
  noAutoHide.filter(isStaticTrue).forEach(a => {
    t.remove(a);
    ctx.change('<b-toast> no-auto-hide removed (BootstrapVueNext toasts stay open by default)');
  });
  if (!noAutoHide.some(isStaticTrue)) {
    ctx.flag('verify-props', `<${t.name}>: BootstrapVue hid toasts after auto-hide-delay (default 5000 ms); BootstrapVueNext keeps one open while its v-model is true. Set the v-model to a number of milliseconds to keep auto-hiding${t.has('auto-hide-delay') ? ', and remove auto-hide-delay' : ''}.`);
  }
  for (const p of ['toaster', 'append-toast']) {
    for (const a of t.byProp(p)) ctx.flag('verify-props', `<${t.name}> ${a.name}: gone; <BApp> places toasts (useToast().create({ position: 'top-end' })).`);
  }
  // BootstrapVue moved a toast into a toaster unless it was static; BootstrapVueNext renders it in place.
  const stat = t.byProp('static');
  stat.filter(isStaticTrue).forEach(a => {
    t.remove(a);
    ctx.change('<b-toast> static removed (BootstrapVueNext toasts render in place)');
  });
  if (!stat.some(isStaticTrue)) {
    ctx.flag('verify-props', `<${t.name}>: BootstrapVue moved this toast into a toaster at the top right; BootstrapVueNext renders it where it is in the template. Wrap it in <div class="toast-container position-fixed top-0 end-0 p-3">, or create it with useToast().create().`);
  }
}

// <b-img-lazy> / <b-card-img-lazy> → <b-img lazy> / <b-card-img lazy>, which use loading="lazy".
function lazyImage(t, kebab, ctx) {
  t.add('lazy');
  ctx.change(`<${kebab}> → lazy prop`);
  const gone = ['blank-src', 'blank-width', 'blank-height', 'offset', 'show'].flatMap(p => t.byProp(p));
  if (gone.length) ctx.flag('verify-props', `<${t.newName}> ${gone.map(a => a.name).join(' ')}: gone; lazy images now use the browser's loading="lazy".`);
}

// Image position booleans (img-left on <b-card>, left on <b-card-img>) → one placement prop.
const IMG_SIDES = { top: 'top', bottom: 'bottom', left: 'start', start: 'start', right: 'end', end: 'end' };
function sidesToPlacement(t, prefix, target, kebab, ctx) {
  const attrs = Object.keys(IMG_SIDES).flatMap(side => t.byProp(prefix + side));
  if (!attrs.length) return;
  if (attrs.length > 1 || t.has(target) || !isStaticTrue(attrs[0])) {
    ctx.flag('verify-props', `<${t.name}> ${attrs.map(a => a.name).join(' ')}: BootstrapVueNext uses ${target}="top | bottom | start | end" instead.`);
    return;
  }
  const side = IMG_SIDES[attrInfo(attrs[0].name).prop.slice(prefix.length)];
  Object.assign(attrs[0], { name: target, value: side, eq: '=', dirty: true });
  ctx.change(`<${kebab}> ${prefix}top / bottom / left / right → ${target}`);
}

// Popper 1 values Floating UI doesn't know: placement="topleft" → "top-start", boundary="window" →
// "viewport", boundary="scrollParent" → the default (clippingAncestors).
const POPPER_TAGS = new Set(['b-tooltip', 'b-popover', 'b-dropdown', 'b-nav-item-dropdown']);
const BOUNDARIES = { window: 'viewport', scrollParent: 'clippingAncestors' };
function popperValues(t, kebab, ctx) {
  const props = kebab === 'b-tooltip' || kebab === 'b-popover' ? [['placement', TOOLTIP_PLACEMENTS], ['boundary', BOUNDARIES]] : [['boundary', BOUNDARIES]];
  for (const [prop, table] of props) {
    for (const a of t.byProp(prop)) {
      if (a.value === undefined) continue;
      if (attrInfo(a.name).kind === 'static') {
        const to = Object.hasOwn(table, a.value) ? table[a.value] : a.value;
        if (to === a.value) continue;
        if (to === 'clippingAncestors') {
          t.remove(a);
          ctx.change(`<${kebab}> boundary="scrollParent" removed (the default)`);
          continue;
        }
        ctx.change(`<${kebab}> ${prop}="${a.value}" → "${to}"`);
        Object.assign(a, { value: to, dirty: true });
      } else {
        const v = mapStringLiterals(a.value, s => (Object.hasOwn(table, s) ? table[s] : s));
        if (v === a.value) continue;
        Object.assign(a, { value: v, dirty: true });
        ctx.change(`<${kebab}> :${prop} values → Floating UI names`);
      }
    }
  }
}

// BootstrapVue also took options as an object ({ value: text }); BootstrapVueNext takes arrays only.
// An inline object of plain strings is converted, anything else is flagged.
const OPTION_TAGS = new Set(['b-form-select', 'b-form-checkbox-group', 'b-form-radio-group', 'b-form-datalist']);
function optionsObject(t, ctx) {
  for (const a of t.byProp('options')) {
    const expr = (a.value ?? '').trim();
    if (attrInfo(a.name).kind !== 'bind' || !expr.startsWith('{')) continue;
    const q = litQuote(a.value);
    const items = [];
    const entries = expr.endsWith('}') ? expr.slice(1, -1).split(',').filter(s => s.trim()) : [];
    const ok = entries.length > 0 && entries.every(e => {
      const m = /^\s*(?:([A-Za-z_$][\w$]*|\d+)|(['"])([^'"]*)\2)\s*:\s*(['"])([^'"]*)\4\s*$/.exec(e);
      if (m) items.push(`{ value: ${q}${m[1] ?? m[3]}${q}, text: ${q}${m[5]}${q} }`);
      return Boolean(m);
    });
    if (ok) {
      Object.assign(a, { value: `[${items.join(', ')}]`, dirty: true });
      ctx.change(`<${toKebab(t.name)}> :options object → array`);
    } else {
      ctx.flag('verify-props', `<${t.name}> ${a.name}: BootstrapVueNext takes options as an array only: [{ value, text }, …].`);
    }
  }
}

// :items bound to a function was BootstrapVue's items provider; BootstrapVueNext has a provider prop.
function tableProvider(t, ctx) {
  for (const a of t.byProp('items')) {
    const name = (a.value ?? '').trim();
    if (attrInfo(a.name).kind !== 'bind' || !ctx.functions?.has(name) || t.has('provider')) continue;
    Object.assign(a, { name: `${bindPrefix(a.name)}provider`, dirty: true });
    ctx.change('<b-table> :items="provider function" → :provider');
    ctx.flag('table', `<${t.name}> :provider="${name}" (was :items): the provider now gets one context { currentPage, perPage, filter, sortBy, signal } (sortBy is an array of { key, order }) and returns the items or a Promise of them; the callback argument is gone. Refresh it with the table ref's refresh().`);
  }
}

function tableFlags(t, ctx) {
  if (t.has('sort-by') || t.has('sort-desc')) {
    ctx.flag('table', '<b-table> sorting: BootstrapVueNext binds v-model:sort-by as an array of { key, order: "asc" | "desc" }; sort-desc is gone.');
  }
  if (t.has('selectable') || t.byEvent('row-selected').length) {
    ctx.flag('table', '<b-table selectable>: the selection API changed: bind the selected rows with v-model:selected-items. @row-selected now gets one row at a time (and @row-unselected fires on deselect), not the array of selected rows.');
  }
  if (['api-url', 'no-provider-paging', 'no-provider-sorting', 'no-provider-filtering', 'no-local-sorting'].some(p => t.has(p))) {
    ctx.flag('table', '<b-table> provider props: items-provider functions moved to a separate provider prop; check paging, sorting and filtering.');
  }
  if (t.has('sort-compare')) ctx.flag('table', '<b-table sort-compare>: check how your BootstrapVueNext version customises sorting.');
}

// BootstrapVue icon names that bootstrap-icons writes with a hyphen before the number
// (dice1 → dice-1, grid3x3-gap → grid-3x3-gap). Checked against bootstrap-icons 1.13.
const ICON_HYPHEN = /^(arrow90deg-(down|left|right|up)|badge[348][dk]|credit-card2-(back|front)|diagram[23]|dice[1-6]|grid(1x2|3x2|3x3)(-gap)?|link45deg|reception[0-4]|signpost2|wifi[12])(-fill)?$/;
function iconName(name, ctx) {
  if (name === 'cloud-haze1') {
    ctx.flag('icons', 'cloud-haze1 is not in bootstrap-icons: bi-cloud-haze is the closest; check it.');
    return 'cloud-haze';
  }
  if (!ICON_HYPHEN.test(name)) return name;
  const to = name.replace(/([a-z])(\d)/, '$1-$2');
  ctx.change(`icon ${name} → ${to}`);
  return to;
}

function convertIcon(t, kebab, ctx) {
  if (ctx.opts.icons !== 'font') {
    ctx.flag('icons', `<${t.name}>: BootstrapVueNext has no icon components; use bootstrap-icons or unplugin-icons.`);
    return;
  }
  const staticCls = ['bi'];
  const dynCls = [];
  if (kebab === 'b-icon') {
    const [a] = t.byProp('icon');
    if (!a) {
      ctx.flag('icons', '<b-icon> without an icon prop: convert it by hand.');
      return;
    }
    if (attrInfo(a.name).kind === 'bind') {
      const q = litQuote(a.value);
      dynCls.push(`${q}bi-${q} + (${mapStringLiterals(a.value, s => iconName(s, ctx))})`);
    } else {
      staticCls.push(`bi-${iconName(a.value, ctx)}`);
    }
    t.remove(a);
  } else {
    staticCls.push(`bi-${iconName(kebab.slice(7), ctx)}`);
  }
  for (const a of t.byProp('variant')) {
    if (attrInfo(a.name).kind === 'bind') {
      const q = litQuote(a.value);
      dynCls.push(`${q}text-${q} + (${a.value})`);
    } else {
      staticCls.push(`text-${a.value}`);
    }
    t.remove(a);
  }
  for (const a of t.byProp('font-scale')) {
    if (attrInfo(a.name).kind === 'static') {
      t.remove(a);
      t.addStyle(`font-size: ${a.value}em`);
    } else {
      ctx.flag('icons', `<${t.name}> ${a.name}: set font-size yourself; font-scale has no equivalent on <i>.`);
    }
  }
  const extras = t.live.filter(a => ICON_EXTRAS.has(attrInfo(a.name).prop));
  if (extras.length) ctx.flag('icons', `<${t.name}> ${extras.map(a => a.name).join(', ')}: no bootstrap-icons equivalent; use CSS transforms or animations.`);
  if (dynCls.length) {
    const bound = t.live.find(a => /^(:|v-bind:)class$/.test(a.name));
    const value = bound ? `[${dynCls.join(', ')}, ${bound.value}]` : dynCls.length === 1 ? dynCls[0] : `[${dynCls.join(', ')}]`;
    if (value.includes('"') && value.includes("'")) {
      ctx.flag('icons', `<${t.name}>: convert this icon by hand (mixed quotes in its bindings).`);
      return;
    }
    if (bound) Object.assign(bound, { value, dirty: true });
    else t.add(':class', value);
  }
  t.newName = 'i';
  t.addClass(staticCls.join(' '), true);
  if (!t.live.some(a => /^(:|v-bind:)?(aria-label|aria-hidden|title)$/.test(a.name))) t.add('aria-hidden', 'true');
  if (t.self) {
    t.self = false;
    t.trail = t.trail.replace(/[ \t]+$/, '');
    t.after = '</i>';
  }
  ctx.change(`<${kebab.startsWith('b-icon-') ? 'b-icon-*' : 'b-icon'}> → <i class="bi …">`);
}

// ─── Scripts ─────────────────────────────────────────────────────────────────

// ─── Bootstrap 4 CSS variables ───────────────────────────────────────────────
// Bootstrap 4's :root variables are --bs-* in 5.3 (--primary → --bs-primary). A variable the project
// defines itself (--primary: …, setProperty('--primary', …)) is its own and stays.
const BS4_CSS_VARS = 'blue|indigo|purple|pink|red|orange|yellow|green|teal|cyan|white|gray|gray-dark|primary|secondary|success|info|warning|danger|light|dark|breakpoint-(?:xs|sm|md|lg|xl)|font-family-(?:sans-serif|monospace)';
const bsCssVar = name => `--bs-${name.replace(/^font-family-/, 'font-')}`;
const CSS_VAR_USE_RE = new RegExp(`(var\\(\\s*)--(${BS4_CSS_VARS})(?![\\w-])`, 'g');
const CSS_VAR_EXACT_RE = new RegExp(`^--(${BS4_CSS_VARS})$`);

// var(--primary) → var(--bs-primary). exact: a string that is just "--primary" (getPropertyValue).
function mapCssVars(text, ctx, exact = false) {
  const own = ctx.opts.projectCssProps ?? new Set();
  const m = exact ? CSS_VAR_EXACT_RE.exec(text) : null;
  if (m && !own.has(m[1])) {
    ctx.change(`--${m[1]} → ${bsCssVar(m[1])}`);
    return bsCssVar(m[1]);
  }
  return text.replace(CSS_VAR_USE_RE, (all, pre, name) => {
    if (own.has(name)) return all;
    ctx.change(`var(--${name}) → var(${bsCssVar(name)})`);
    return pre + bsCssVar(name);
  });
}

function findProjectCssProps(sources) {
  const re = new RegExp(`(?<!var\\(\\s*)--(${BS4_CSS_VARS})['"\`]?\\s*[:,]`, 'g');
  return new Set(sources.flatMap(({ original }) => [...original.matchAll(re)].map(m => m[1])));
}

// ─── Table fields ────────────────────────────────────────────────────────────

// The open { and [ around each index in `at`, outermost first.
function bracketParents(code, at) {
  const want = [...at].sort((a, b) => a - b);
  const out = new Map();
  const stack = [];
  let w = 0;
  for (let i = 0; i < code.length && w < want.length; i++) {
    while (w < want.length && want[w] <= i) out.set(want[w++], [...stack]);
    const c = code[i];
    if (c === '"' || c === "'") i = findQuoteEnd(code, i);
    else if (c === '`') i = findTemplateEnd(code, i);
    else if (c === '/' && code[i + 1] === '/') i = code.indexOf('\n', i) < 0 ? code.length : code.indexOf('\n', i);
    else if (c === '/' && code[i + 1] === '*') i = code.indexOf('*/', i + 2) < 0 ? code.length : code.indexOf('*/', i + 2) + 1;
    else if (c === '{' || c === '[') stack.push(i);
    else if ((c === '}' || c === ']') && stack.length) stack.pop();
  }
  return out;
}

const fieldsArray = (code, open) => code[open] === '[' && /fields\b[^;\n{}]*?[:=]\s*$/i.test(code.slice(Math.max(0, open - 120), open));
const FIELD_OPTS = /\b(?:sortable|formatter|thClass|tdClass|thStyle|thAttr|tdAttr|stickyColumn|isRowHeader|headerTitle|headerAbbr|sortDirection|sortByFormatted|filterByFormatted)\s*[:(]/;

// The text of the table field object around an index, or null when it doesn't look like one: an
// object with a key, in an array named …fields, or with table-only options (label too, when the SFC
// has a <b-table>).
function fieldObject(code, stack, fc) {
  const open = stack?.at(-1);
  if (open === undefined || code[open] !== '{') return null;
  const obj = code.slice(open, findExprEnd(code, open + 1) + 1);
  if (!/\bkey\s*:/.test(obj)) return null;
  const parent = stack.at(-2);
  return (parent !== undefined && fieldsArray(code, parent)) || FIELD_OPTS.test(obj) || (fc.hasTable && /\blabel\s*:/.test(obj)) ? obj : null;
}

const NESTED_KEY = String.raw`[A-Za-z_$][\w$]*(?:\.(?:[A-Za-z_$][\w$]*|\d+))+`;
const accessorFor = (key, any) => {
  const [first, ...rest] = key.split('.');
  return `accessor: (item${any}) => item.${first}${rest.map(p => (/^\d+$/.test(p) ? `?.[${p}]` : `?.${p}`)).join('')}`;
};

// BootstrapVueNext reads a field's key as item[key] (a nested 'a.b' key shows nothing: it needs an
// accessor) and calls formatter with one { value, key, item } object.
function tableFields(src, fc, ts) {
  const any = ts ? ': any' : '';
  const hits = [
    ...[...src.matchAll(new RegExp(String.raw`\bkey\s*:\s*(['"])(${NESTED_KEY})\1`, 'g'))].map(m => ({ m, kind: 'key' })),
    ...[...src.matchAll(new RegExp(String.raw`(['"])(${NESTED_KEY})\1`, 'g'))].map(m => ({ m, kind: 'string' })),
    ...[...src.matchAll(/\bformatter(?=\s*[:(])/g)].map(m => ({ m, kind: 'formatter' })),
  ];
  if (!hits.length) return src;
  const parents = bracketParents(src, hits.map(h => h.m.index));
  const edits = [];
  for (const { m, kind } of hits) {
    const stack = parents.get(m.index);
    const end = m.index + m[0].length;
    if (kind === 'string') {
      // fields: ['name.first'] → fields: [{ key: 'name.first', accessor: … }]
      const open = stack?.at(-1);
      if (open === undefined || !fieldsArray(src, open) || !/[[,]\s*$/.test(src.slice(open, m.index))) continue;
      edits.push([m.index, end, `{ key: ${m[0]}, ${accessorFor(m[2], any)} }`]);
      fc.change('table field with a nested key + accessor');
      continue;
    }
    const obj = fieldObject(src, stack, fc);
    if (!obj) continue;
    if (kind === 'key') {
      if (/\baccessor\s*:/.test(obj)) continue;
      edits.push([end, end, `, ${accessorFor(m[2], any)}`]);
      fc.change('table field with a nested key + accessor');
      continue;
    }
    const rest = src.slice(end);
    let r;
    if ((r = /^\s*:\s*(['"])([\w$]+)\1/.exec(rest))) {
      edits.push([m.index, m.index, fc.flag('table', `Table field formatter '${r[2]}': BootstrapVueNext takes a function only; write formatter: ({ value, key, item }) => this.${r[2]}(value, key, item).`)]);
      continue;
    }
    const params = (list, at, len) => {
      const ps = list.split(',').map(s => s.trim()).filter(Boolean);
      if (!ps.length || ps.length > 3 || ps.some(p => /[:=.{[]/.test(p))) return false;
      const names = ps.map((p, i) => (p === ['value', 'key', 'item'][i] ? p : `${['value', 'key', 'item'][i]}: ${p}`));
      edits.push([at, at + len, `({ ${names.join(', ')} }${any})`]);
      return true;
    };
    let done = false;
    if ((r = /^(\s*:\s*(?:async\s+)?(?:function\b\s*[\w$]*\s*)?|\s*)\(([^()]*)\)(?=\s*(?:=>|\{))/.exec(rest))) {
      done = params(r[2], end + r[1].length, r[2].length + 2);
    } else if ((r = /^(\s*:\s*(?:async\s+)?)([A-Za-z_$][\w$]*)(?=\s*=>)/.exec(rest))) {
      done = params(r[2], end + r[1].length, r[2].length);
    } else if ((r = /^(\s*:\s*)((?:this\.)?[A-Za-z_$][\w$]*)(?=\s*(?:[,}]|$))/m.exec(rest))) {
      edits.push([end + r[1].length, end + r[0].length, `({ value, key, item }${any}) => ${r[2]}(value, key, item)`]);
      done = true;
    }
    if (done) fc.change('table field formatter (value, key, item) → ({ value, key, item })');
    else edits.push([m.index, m.index, fc.flag('table', 'Table field formatter: BootstrapVueNext calls it with one object, ({ value, key, item }), instead of (value, key, item); update it.')]);
  }
  for (const [start, stop, text] of edits.sort((a, b) => b[0] - a[0])) src = src.slice(0, start) + text + src.slice(stop);
  return src;
}

// Names of functions declared in an SFC's scripts: <script setup> functions and Options API methods.
const NOT_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'with']);
function scriptFunctions(sfc) {
  const names = new Set();
  for (const [, , body] of sfc.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    for (const m of body.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/g)) names.add(m[1] ?? m[2]);
    const mi = /\bmethods\s*:\s*\{/.exec(body);
    if (!mi) continue;
    const start = mi.index + mi[0].length;
    const block = body.slice(start, findExprEnd(body, start));
    for (const m of block.matchAll(/^[ \t]*(?:async\s+)?([A-Za-z_$][\w$]*)\s*(?:\([^()]*\)\s*\{|:\s*(?:async\s*)?(?:function\b|\([^()]*\)\s*=>))/gm)) {
      if (!NOT_NAMES.has(m[1])) names.add(m[1]);
    }
  }
  return names;
}

function transformScript(src, fc, ts = false) {
  const { opts } = fc;
  src = src.replace(/(['"])bootstrap-vue\/dist\/bootstrap-vue(?:\.min)?\.css\1/g, (_, q) => {
    fc.change('bootstrap-vue.css → bootstrap-vue-next.css');
    return `${q}bootstrap-vue-next/dist/bootstrap-vue-next.css${q}`;
  });
  src = src.replace(/(['"])bootstrap-vue\/dist\/bootstrap-vue-icons(?:\.min)?\.css\1/g, (m, q) => {
    if (opts.icons !== 'font') return fc.flag('icons', 'bootstrap-vue-icons.css: BootstrapVueNext has no icons; use bootstrap-icons or unplugin-icons.') + m;
    fc.change('bootstrap-vue-icons.css → bootstrap-icons.css');
    return `${q}bootstrap-icons/font/bootstrap-icons.css${q}`;
  });
  src = src.replace(/(['"])bootstrap-vue\/nuxt\1/g, (_, q) => {
    fc.change('bootstrap-vue/nuxt → @bootstrap-vue-next/nuxt');
    return fc.flag('plugin-setup', 'The Nuxt module is now @bootstrap-vue-next/nuxt; its options differ from bootstrap-vue/nuxt.') + `${q}@bootstrap-vue-next/nuxt${q}`;
  });

  const renames = new Map();
  const unregister = [];
  const plugins = [];
  src = src.replace(/import\s+(?:(\w+)\s*,\s*)?\{([^}]*)\}\s*from\s*(['"])bootstrap-vue\3(;?)/g, (all, def, specs, q, semi) => {
    const flags = [];
    const kept = [];
    if (def) {
      plugins.push(def);
      flags.push(fc.flag('plugin-setup', `Removed the default import ${def} (the BootstrapVue plugin): register BootstrapVueNext with app.use(createBootstrap()).`));
    }
    for (const spec of specs.split(',').map(s => s.trim()).filter(Boolean)) {
      const [written, alias] = spec.split(/\s+as\s+/);
      // BootstrapVue's aliases (BBtn, BInput…) are imported under their full names.
      const orig = BV_ALIAS_IMPORTS[written] ?? written;
      if (orig !== written) {
        fc.change(`import ${written} → ${orig}`);
        if (!alias) renames.set(written, IMPORT_RENAMES[orig] ?? orig);
      }
      if (IMPORT_RENAMES[orig]) {
        kept.push(alias ? `${IMPORT_RENAMES[orig]} as ${alias}` : IMPORT_RENAMES[orig]);
        if (!alias) renames.set(orig, IMPORT_RENAMES[orig]);
        fc.change(`import ${orig} → ${IMPORT_RENAMES[orig]}`);
      } else if (IMPORT_PLUGIN.test(orig)) {
        plugins.push(alias ?? orig);
        flags.push(fc.flag('plugin-setup', `Removed ${orig} from the import: register BootstrapVueNext with app.use(createBootstrap()).`));
      } else if ((opts.icons === 'font' && IMPORT_ICON.test(orig)) || IMPORT_ADDON.test(orig)) {
        unregister.push(alias ?? orig);
        fc.change(`import ${IMPORT_ADDON.test(orig) ? orig : 'BIcon*'} removed (converted in templates)`);
      } else {
        if (IMPORT_NOT_PORTED.test(orig) || IMPORT_ICON.test(orig)) {
          flags.push(fc.flag('not-ported', `${orig} does not exist in bootstrap-vue-next: replace its usages, then drop it from this import.`));
        }
        kept.push(orig === written ? spec : alias ? `${orig} as ${alias}` : orig);
      }
    }
    fc.change("import from 'bootstrap-vue' → 'bootstrap-vue-next'");
    // BImgLazy → BImg can meet an existing BImg; a name imported twice is a syntax error.
    kept.splice(0, kept.length, ...new Set(kept));
    if (!kept.length) return flags.join('');
    const multiline = specs.includes('\n');
    const indent = multiline ? (/\n([ \t]*)\S/.exec(specs)?.[1] ?? '  ') : '';
    const comma = /,\s*$/.test(specs) ? ',' : '';
    const list = multiline ? `{\n${indent}${kept.join(`,\n${indent}`)}${comma}\n}` : `{ ${kept.join(', ')} }`;
    return `${flags.join('')}import ${list} from ${q}bootstrap-vue-next${q}${semi}`;
  });
  src = src.replace(/import\s+(\w+)\s+from\s*(['"])bootstrap-vue\2;?/g, (_, def) => {
    plugins.push(def);
    fc.change("import from 'bootstrap-vue' removed");
    return fc.flag('plugin-setup', `Removed import ${def} from 'bootstrap-vue' (the plugin): register BootstrapVueNext with app.use(createBootstrap()).`);
  });
  src = src.replace(/import\s+\*\s+as\s+\w+\s+from\s*(['"])bootstrap-vue\1/g, m =>
    fc.flag('plugin-setup', "Namespace import from 'bootstrap-vue': import the components you use from 'bootstrap-vue-next'.") + m);

  for (const [from, to] of renames) src = src.replace(new RegExp(`\\b${from}\\b`, 'g'), to);
  if (unregister.length) {
    const hit = new RegExp(`(^|[^\\w$])(${unregister.map(escapeRe).join('|')})([^\\w$]|$)`);
    src = src.replace(/(\bcomponents\s*:\s*\{)([^{}]*)(\})/g, (all, open, inner, close) => {
      const entries = inner.split(',');
      const kept = entries.filter(e => !hit.test(e));
      if (kept.length === entries.length) return all;
      return open + kept.join(',').replace(/\s*$/, '') + /\s*$/.exec(inner)[0] + close;
    });
  }

  const pluginNames = ['BootstrapVue', 'BootstrapVueIcons', 'IconsPlugin', '\\w+Plugin', ...plugins.map(escapeRe)];
  src = src.replace(new RegExp(`\\b(?:Vue|app|localVue)\\.use\\(\\s*(?:${pluginNames.join('|')})\\b`, 'g'), m =>
    fc.flag('plugin-setup', 'BootstrapVue plugins are gone: use app.use(createBootstrap()) from bootstrap-vue-next (see the setup snippet above).') + m);

  // Selectors for Bootstrap's data attributes follow the data-bs-* rename made in templates.
  src = mapStringLiterals(src, s => s.replace(/\[\s*data-(toggle|dismiss|ride|spy|slide|slide-to)(?=\s*[\]=~|^$*])/g, (all, name) => {
    fc.change('[data-*] selector in a string → [data-bs-*]');
    return all.replace(`data-${name}`, `data-bs-${name}`);
  }));

  src = mapStringLiterals(src, s => mapCssVars(s, fc, true));
  src = tableFields(src, fc, ts);
  src = refCalls(src, fc);

  // Flags raised inside a value are placed in front of its key.
  const keyCtx = fc.scoped();
  src = mapKeyedClasses(src, keyCtx, () => keyCtx.pending.splice(0).join(''));

  for (const [re, rule, msg] of CODE_FLAGS) src = src.replace(re, m => fc.flag(rule, msg) + m);
  return src.replace(/(['"])bootstrap-vue\1/g, m =>
    fc.flag('plugin-setup', "Remaining reference to 'bootstrap-vue' (require, config, transpileDependencies…): update or remove it.") + m);
}

// ─── Styles ──────────────────────────────────────────────────────────────────

// Start of the selector-list item (or declaration) around src[index].
function selectorStart(src, index) {
  let i = index - 1;
  while (i >= 0 && !'{};,'.includes(src[i])) i--;
  return i + 1;
}

// True when src[index] is in a selector rather than a declaration or at-rule: the next { } or ; is a {.
function inSelector(src, index) {
  let i = index;
  while (i < src.length && !'{};'.includes(src[i])) i++;
  return src[i] === '{' && !/^\s*@/.test(src.slice(selectorStart(src, index), index));
}

// Body of the block whose { is at src[open].
function blockBody(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

// Selectors of the blocks still open at src[index], outermost first (for nested Sass).
function enclosingSelectors(src, index) {
  const stack = [];
  let start = 0;
  for (let i = 0; i < index; i++) {
    if (src[i] === '{') {
      stack.push(src.slice(start, i));
      start = i + 1;
    } else if (src[i] === '}') {
      stack.pop();
      start = i + 1;
    } else if (src[i] === ';') {
      start = i + 1;
    }
  }
  return stack;
}

// Bootstrap 4 drew custom checkboxes, radios and switches with .custom-control-label::before and
// ::after. Bootstrap 5 draws them on .form-check-input, so such a rule renamed to .form-check-label
// would style nothing. True when the selector around src[index] is one of those rules.
const PSEUDO_TAIL = String.raw`(?:(?::(?!:)[\w-]+(?:\([^)]*\))?)|\.[\w-]+|\[[^\]]*\])*::?(?:before|after)\b`;
const LABEL_PSEUDO_RE = new RegExp(String.raw`\.custom-control-label` + PSEUDO_TAIL);
const NESTED_PSEUDO_RE = new RegExp(String.raw`(^|[\s;{}])&` + PSEUDO_TAIL);

function drawsCheckPseudo(src, index) {
  const start = selectorStart(src, index);
  let end = index;
  while (end < src.length && !'{};,'.includes(src[end])) end++;
  const text = src.slice(start, end);
  if (!/\.custom-control-label(?![\w-])/.test(text)) return false;
  if (LABEL_PSEUDO_RE.test(text)) return true;
  if (!/\.custom-control-label\s*$/.test(text)) return false;
  let open = end;
  while (open < src.length && !'{};'.includes(src[open])) open++;
  return src[open] === '{' && NESTED_PSEUDO_RE.test(blockBody(src, open));
}

const CHECK_PSEUDO_MSG = 'Selector .custom-control-label::before / ::after: Bootstrap 5 draws checkboxes, radios and switches on .form-check-input itself, so ::before / ::after styles on the label do nothing. Left unchanged: rewrite them for .form-check-input (e.g. .form-check-input:checked { background-color: …; border-color: … }) and rename anything else in the rule to .form-check-label.';

// Vue 2's deep selectors (>>>, /deep/, ::v-deep) are deprecated in Vue 3, which takes the part of the
// selector that reaches into child components as :deep(…).
const DEEP_RE = /(>>>|\/deep\/|::v-deep)(\()?/g;

function inComment(src, index) {
  if (src.lastIndexOf('/*', index) > src.lastIndexOf('*/', index)) return true;
  return /(^|[^:])\/\//.test(src.slice(src.lastIndexOf('\n', index) + 1, index));
}

function deepSelectors(src, fc) {
  let out = '';
  let last = 0;
  for (const m of src.matchAll(DEEP_RE)) {
    const at = m.index;
    if (at < last || inComment(src, at) || !inSelector(src, at)) continue;
    let end = at + m[0].length;
    // ::v-deep(.x) is :deep(.x) under its old name.
    if (m[2]) {
      out += src.slice(last, at) + ':deep(';
      last = end;
      fc.change('::v-deep(…) → :deep(…)');
      continue;
    }
    // As a combinator it applies to the rest of the selector, up to the next { or ,.
    let depth = 0;
    while (end < src.length && (depth > 0 || !'{,'.includes(src[end]))) {
      if (src[end] === '(') depth++;
      else if (src[end] === ')') depth--;
      end++;
    }
    const rest = src.slice(at + m[0].length, end);
    const inner = rest.trim();
    if (!inner) {
      out += src.slice(last, at) + fc.flag('vue3', `${m[1]} with nothing after it (nested rules): Vue 3 uses :deep(<selector>); wrap the nested selectors in :deep() by hand.`);
      last = at;
      continue;
    }
    let start = at;
    while (start > last && /[ \t]/.test(src[start - 1])) start--;
    const before = src.slice(selectorStart(src, at), at).trim();
    out += src.slice(last, before ? start : at) + (before ? ' ' : '') + `:deep(${inner})` + rest.slice(rest.trimEnd().length);
    last = end;
    fc.change(`${m[1]} → :deep()`);
  }
  return out + src.slice(last);
}

function transformStyle(src, fc, lang) {
  src = deepSelectors(src, fc);
  src = mapCssVars(src, fc);
  // Vue 3 transitions: .fade-enter / .fade-leave → .fade-enter-from / .fade-leave-from, where the
  // stylesheet has that transition's -active or -to classes.
  src = src.replace(/(?<![\w$@.\-\\])\.([A-Za-z_][\w-]*?)-(enter|leave)(?![\w-])/g, (all, name, phase, offset, whole) => {
    if (!inSelector(whole, offset) || !new RegExp(`\\.${escapeRe(name)}-(?:enter|leave)-(?:active|to)(?![\\w-])`).test(whole)) return all;
    fc.change('.x-enter / .x-leave → .x-enter-from / .x-leave-from (Vue 3 transitions)');
    return `.${name}-${phase}-from`;
  });
  // Tooltip and popover arrows: .tooltip .arrow → .tooltip .tooltip-arrow, also in nested Sass.
  // A bare .arrow outside a tooltip or popover is your own class and stays.
  src = src.replace(/(?<![\w$@.\-\\])\.arrow(?![\w-])/g, (all, offset, whole) => {
    if (!inSelector(whole, offset)) return all;
    const context = [...enclosingSelectors(whole, offset), whole.slice(selectorStart(whole, offset), offset)].join(' ');
    const kind = [...context.matchAll(/\.(?:bs-|b-)?(tooltip|popover)(?!\w)/g)].at(-1)?.[1];
    if (!kind) return all;
    fc.change(`selector .arrow → .${kind}-arrow`);
    return `.${kind}-arrow`;
  });
  src = src.replace(/\[\s*x-placement(?=[\s\]^$*~|=])/g, () => {
    fc.change('[x-placement] → [data-popper-placement] (Popper 2)');
    return '[data-popper-placement';
  });
  // .collapse.width (a horizontal collapse) → .collapse.collapse-horizontal.
  src = src.replace(/(\.(?:collapse|collapsing))\.width(?![\w-])|\.width(?=\.(?:collapse|collapsing)(?![\w-]))/g, (all, pre, offset, whole) => {
    if (!inSelector(whole, offset)) return all;
    fc.change('selector .collapse.width → .collapse.collapse-horizontal');
    return `${pre ?? ''}.collapse-horizontal`;
  });
  src = src.replace(/(?<![\w-])select\.form-control(-sm|-lg)?(?![\w-])/g, (_, size = '') => {
    fc.change('selector select.form-control → select.form-select');
    return `select.form-select${size}`;
  });

  // BootstrapVue wrapped each .toast in a .b-toast; BootstrapVueNext renders the .toast alone.
  src = src.replace(/\.b-toast(?:\s*>\s*|\s+)\.toast(?![\w-])/g, (all, offset, whole) => {
    if (!inSelector(whole, offset)) return all;
    fc.change('selector .b-toast .toast → .toast');
    return '.toast';
  });

  // Selectors aimed at renamed Bootstrap classes follow the rename. Classes kept as hooks stay.
  // A class right after a word, ] or ) (a.text-right, .btn.close) counts only in a selector, so file
  // names and numbers in declarations are left alone. BootstrapVue's own classes count only there.
  src = src.replace(/(?<![$@.\-\\])\.(-?[A-Za-z_][\w-]*)/g, (all, tok, offset, whole) => {
    if (/[\w\])*]/.test(whole[offset - 1] ?? '') && !inSelector(whole, offset)) return all;
    const r = mapClassToken(tok) ?? (inSelector(whole, offset) ? mapBvClass(tok) : null);
    if (!r || r.keep || r.to === tok) return all;
    if (r.flag) return fc.flag(r.rule ?? 'bs5-css', `Selector ${r.flag}`) + all;
    if (/^custom-(control|checkbox|radio|switch)/.test(tok) && drawsCheckPseudo(whole, offset)) {
      return (tok === 'custom-control-label' ? fc.flag('bs5-css', CHECK_PSEUDO_MSG) : '') + all;
    }
    if (r.selector === false) {
      return fc.flag('bs5-css', `Selector .${tok}: the markup now uses .${r.to}, a general utility that this rule should not restyle everywhere; re-target it.`) + all;
    }
    const to = r.to.split(' ').filter(Boolean);
    if (to.length !== 1) return fc.flag('bs5-css', `Selector .${tok}: Bootstrap 5 has no single class for this; re-target the rule.`) + all;
    fc.change(`selector .${tok} → .${to[0]}`);
    return (r.cssNote ? fc.flag('bs5-css', `Selector .${tok} → .${to[0]}: ${r.cssNote}`) : '') + `.${to[0]}`;
  });
  if (lang !== 'scss' && lang !== 'sass') return src;
  return transformSass(src, fc, lang);
}

// Top-level arguments of the call whose ( is at src[open].
function callArgs(src, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') {
      if (--depth === 0) {
        args.push(src.slice(start, i));
        return args.filter(a => a.trim());
      }
    } else if (c === ',' && depth === 1) {
      args.push(src.slice(start, i));
      start = i + 1;
    }
  }
  return args.filter(a => a.trim());
}

// Range of the call whose ( is at src[open]: its ) and its raw top-level arguments.
function callRange(src, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') {
      if (--depth === 0) {
        args.push(src.slice(start, i));
        return { close: i, args: args.length === 1 && !args[0].trim() ? [] : args };
      }
    } else if (c === ',' && depth === 1) {
      args.push(src.slice(start, i));
      start = i + 1;
    }
  }
  return null;
}

// Rewrites the arguments of each call matched by re (ending in its "("): fn(match, args) returns the
// new argument list, or null to leave the call alone.
function rewriteCalls(src, re, fn) {
  for (const m of [...src.matchAll(re)].reverse()) {
    const open = m.index + m[0].length - 1;
    const range = callRange(src, open);
    if (!range) continue;
    const args = fn(m, range.args);
    if (args) src = src.slice(0, open + 1) + args.join(',') + src.slice(range.close);
  }
  return src;
}

// Names of the functions whose calls enclose src[index], innermost first, within one statement.
function enclosingCalls(src, index) {
  const names = [];
  let depth = 0;
  for (let i = index - 1; i >= 0; i--) {
    const c = src[i];
    if (c === ';' || c === '{' || c === '}') break;
    if (c === ')') depth++;
    else if (c === '(') {
      if (depth) depth--;
      else names.push(/([\w.-]*)$/.exec(src.slice(Math.max(0, i - 40), i))[1]);
    }
  }
  return names;
}

// How a Bootstrap 5.3 CSS-variable value is used at src[index, end): 'color' (in a color function),
// 'math' (in maths or a math function), or null when var() passes through fine.
function cssVarUse(src, index, end) {
  const calls = enclosingCalls(src, index);
  if (calls.some(n => CSS_MATH_FNS.test(n))) return null;
  if (calls.some(n => SASS_COLOR_FNS.test(n))) return 'color';
  if (calls.some(n => SASS_MATH_FNS.test(n))) return 'math';
  const before = src.slice(Math.max(0, index - 3), index);
  const after = src.slice(end, end + 3);
  if (/[*/%+]\s*$/.test(before) || /(^|[\s(,:])-\s*$/.test(before)) return 'math';
  if (/^\s*([*/%+]|-\s)/.test(after)) return 'math';
  return null;
}

const BV_SASS_VARS = 'b-avatar-badge-font-size-scale b-avatar-font-size-scale b-avatar-size b-avatar-size-lg b-avatar-size-sm b-custom-checkbox-indicator-border-radius-lg b-custom-checkbox-indicator-border-radius-sm b-custom-control-gutter-lg b-custom-control-gutter-sm b-custom-control-indicator-bg-size-lg b-custom-control-indicator-bg-size-sm b-custom-control-indicator-size-lg b-custom-control-indicator-size-sm b-custom-file-border-radius-lg b-custom-file-border-radius-sm b-custom-file-font-size-lg b-custom-file-font-size-sm b-custom-file-height-inner-lg b-custom-file-height-inner-sm b-custom-file-height-lg b-custom-file-height-sm b-custom-file-line-height-lg b-custom-file-line-height-sm b-custom-file-padding-x-lg b-custom-file-padding-x-sm b-custom-file-padding-y-lg b-custom-file-padding-y-sm b-custom-radio-indicator-border-radius-lg b-custom-radio-indicator-border-radius-sm b-custom-switch-indicator-border-radius-lg b-custom-switch-indicator-border-radius-sm b-custom-switch-indicator-size-lg b-custom-switch-indicator-size-sm b-custom-switch-width-lg b-custom-switch-width-sm b-icon-animation-cylon-duration b-icon-animation-cylon-vertical-duration b-icon-animation-fade-duration b-icon-animation-spin-duration b-icon-animation-spin-pulse-duration b-icon-animation-spin-reverse-duration b-icon-animation-spin-reverse-pulse-duration b-icon-animation-throb-duration b-icon-vertical-offset b-popover-bg-level b-popover-border-level b-popover-color-level b-sidebar-header-font-size b-sidebar-header-padding-x b-sidebar-header-padding-y b-sidebar-transition-duration b-sidebar-width b-sidebar-zindex b-skeleton-animate-wave-background b-skeleton-animate-wave-color b-skeleton-animation-duration b-skeleton-background-color b-skeleton-btn-width b-skeleton-loading-cursor b-skeleton-text-spacing b-table-busy-opacity b-table-sort-icon-bg-ascending b-table-sort-icon-bg-dark-ascending b-table-sort-icon-bg-dark-descending b-table-sort-icon-bg-dark-not-sorted b-table-sort-icon-bg-descending b-table-sort-icon-bg-height b-table-sort-icon-bg-not-sorted b-table-sort-icon-bg-width b-table-stacked-gap b-table-stacked-heading-width b-table-sticky-header-max-height b-toast-background-opacity b-toast-bg-level b-toast-border-level b-toast-color-level b-toaster-offset-bottom b-toaster-offset-left b-toaster-offset-right b-toaster-offset-top b-toaster-zindex b-tooltip-bg-level bv-enable-popover-variants bv-enable-table-stacked bv-enable-table-sticky bv-enable-tooltip-variants';
const BV_SASS_VAR_RE = new RegExp(`\\$(${BV_SASS_VARS.split(' ').join('|')})(?![\\w-])`, 'g');

function transformSass(src, fc, lang) {
  const own = fc.opts.projectMixins ?? new Set();
  const sass = lang === 'sass';
  // BootstrapVue's own Sass settings ($b-*, $bv-*): BootstrapVueNext reads none of them.
  src = src.replace(BV_SASS_VAR_RE, (all, name, offset, whole) => {
    const assign = /^[ \t]*$/.test(whole.slice(whole.lastIndexOf('\n', offset - 1) + 1, offset)) && /^[ \t]*:(?!:)/.test(whole.slice(offset + all.length));
    return fc.flag('scss', assign
      ? `$${name}: a BootstrapVue setting that BootstrapVueNext doesn't read; delete it.`
      : `$${name}: a BootstrapVue variable, undefined once bootstrap-vue's Sass is gone; use a value or a variable of your own.`) + all;
  });
  // @include name, or +name in the indented syntax.
  const include = names => new RegExp(String.raw`(@include\s+${sass ? String.raw`|^[ \t]*\+` : ''})(${names.map(escapeRe).join('|')})(?![\w-])`, 'gm');

  src = src.replace(/(?<![\w-])theme-color\(\s*\)/g, () => {
    fc.change('theme-color() → $primary');
    return '$primary';
  });
  src = src.replace(/(?<![\w-])theme-color\(/g, () => {
    fc.change('theme-color(…) → map-get($theme-colors, …)');
    return 'map-get($theme-colors, ';
  });
  src = src.replace(/(?<![\w-])theme-color-level\(/g, m => fc.flag('scss', 'theme-color-level() was removed: use tint-color() / shade-color().') + m);
  src = src.replace(/(?<![\w-])color-yiq\(/g, () => {
    fc.change('color-yiq() → color-contrast()');
    return 'color-contrast(';
  });
  src = src.replace(/(?<![\w$.-])(gray|color)\(\s*(["'][\w-]+["'])\s*\)/g, (_, fn, key) => {
    fc.change(`${fn}() → map-get()`);
    return `map-get(${fn === 'gray' ? '$grays' : '$colors'}, ${key})`;
  });

  // Bootstrap 4's media-breakpoint-down(md) and breakpoint-max(md) meant "below lg"; Bootstrap 5's
  // mean "below md". xl had no upper bound in Bootstrap 4, and has one (xxl) in Bootstrap 5.
  // A re-run on a migrated project (opts.rerun) skips this: the code already has the Bootstrap 5 meaning.
  if (!fc.opts.rerun) {
    const next = { xs: 'sm', sm: 'md', md: 'lg', lg: 'xl' };
    const shift = (m, pre, bp) => {
      if (bp === 'xl') return fc.flag('scss', `${m.trim()}…): in Bootstrap 4 this had no upper bound; pick the Bootstrap 5 breakpoint you mean (xxl is < 1400px).`) + m;
      fc.change('media-breakpoint-down/between, breakpoint-max(): upper bound shifted to the Bootstrap 5 meaning');
      return pre + next[bp];
    };
    src = src.replace(/(media-breakpoint-down\(\s*)(xs|sm|md|lg|xl)\b/g, shift);
    src = src.replace(/(media-breakpoint-between\(\s*[\w-]+\s*,\s*)(xs|sm|md|lg|xl)\b/g, shift);
    src = src.replace(/((?<![\w-])breakpoint-max\(\s*)(xs|sm|md|lg|xl)\b/g, shift);
    src = src.replace(/media-breakpoint-only(\(\s*xl\s*[,)])/g, (_, rest) => {
      fc.change('media-breakpoint-only(xl) → media-breakpoint-up(xl) (xl has an upper bound in Bootstrap 5)');
      return `media-breakpoint-up${rest}`;
    });
  }

  // Mixins. Ones your project defines itself are left alone.
  for (const [name, selector] of Object.entries(SASS_HOVER_MIXINS)) {
    if (own.has(name)) continue;
    const label = `@include ${name} → ${selector}`;
    if (sass) {
      src = src.replace(new RegExp(String.raw`^([ \t]*)(?:@include[ \t]+|\+)${name}(?:[ \t]*\([ \t]*\))?[ \t]*$`, 'gm'), (_, indent) => {
        fc.change(label);
        return indent + selector;
      });
    } else {
      src = src.replace(new RegExp(String.raw`@include\s+${name}(?:\s*\(\s*\))?(\s*)\{`, 'g'), (_, ws) => {
        fc.change(label);
        return `${selector}${ws || ' '}{`;
      });
    }
  }
  if (!sass && !own.has('sr-only')) {
    // @include sr-only + sr-only-focusable → visually-hidden-focusable alone: visually-hidden would
    // keep the element hidden while it has focus.
    const SR_ONLY = String.raw`(?:^[ \t]*)?@include\s+sr-only\s*(?:\(\s*\))?\s*;[ \t]*(?:\r?\n)?`;
    const FOCUSABLE = String.raw`@include\s+sr-only-focusable\b`;
    src = src.replace(new RegExp(`${SR_ONLY}(?=[^{}]*${FOCUSABLE})`, 'gm'), () => {
      fc.change('@include sr-only dropped next to sr-only-focusable');
      return '';
    });
    src = src.replace(new RegExp(`(${FOCUSABLE}[^{}]*?)${SR_ONLY}`, 'gm'), (_, before) => {
      fc.change('@include sr-only dropped next to sr-only-focusable');
      return before;
    });
  }
  src = src.replace(include(Object.keys(SASS_MIXIN_RENAMES)), (all, pre, name) => {
    if (own.has(name)) return all;
    fc.change(`@include ${name} → ${SASS_MIXIN_RENAMES[name]}`);
    return pre + SASS_MIXIN_RENAMES[name];
  });
  src = src.replace(/(@include\s+caret\(\s*(?:\$direction\s*:\s*)?)(left|right)\b/g, (_, pre, dir) => {
    fc.change('caret(left / right) → caret(start / end)');
    return pre + (dir === 'left' ? 'start' : 'end');
  });
  src = src.replace(include(Object.keys(SASS_MIXIN_REMOVED)), (all, pre, name) =>
    (own.has(name) ? '' : fc.flag('scss', `@include ${name}: ${SASS_MIXIN_REMOVED[name]}`)) + all);
  src = src.replace(/@include\s+button-variant\s*\(/g, (m, offset, whole) => {
    const args = callArgs(whole, offset + m.length - 1);
    if (own.has('button-variant') || args.length < 3 || /^\s*\$[\w-]+\s*:/.test(args[2])) return m;
    return fc.flag('scss', 'button-variant(): Bootstrap 5 added $color as the third parameter, before $hover-background, so positional arguments shift; name them ($hover-background: …).') + m;
  });

  // button-size() and pagination-size() lost their $line-height parameter, the 4th of 5.
  src = rewriteCalls(src, /@include\s+(button-size|pagination-size)\s*\(/g, (m, args) => {
    if (own.has(m[1])) return null;
    const named = args.findIndex(a => /^\s*\$line-height\s*:/.test(a));
    const drop = named >= 0 ? named : args.length === 5 && !args.some(a => /^\s*\$[\w-]+\s*:/.test(a)) ? 3 : -1;
    if (drop < 0) return null;
    fc.change(`${m[1]}(): $line-height argument dropped (Bootstrap 5 removed it)`);
    return args.filter((_, i) => i !== drop).map((a, i) => (i ? a : a.replace(/^\s+/, '')));
  });
  // make-col-ready() takes no gutter: columns get their padding from the row's --bs-gutter-x.
  src = rewriteCalls(src, /@include\s+make-col-ready\s*\(/g, (m, args) => {
    if (own.has('make-col-ready') || !args.length) return null;
    fc.change('make-col-ready($gutter) → make-col-ready() (Bootstrap 5 takes the gutter from the row)');
    if (args.every(a => /^\s*(\$gutter\s*:\s*)?\$grid-gutter-width\s*$/.test(a))) return [];
    return [fc.flag('scss', `make-col-ready(${args.join(',').trim()}): the argument was dropped; Bootstrap 5 columns take their gutter from the row, so set it there (make-row($gutter), or a .g-* class).`)];
  });
  // font-size() and rfs() lost $important: rfs's second parameter is now the property to set.
  src = rewriteCalls(src, /@include\s+(font-size|rfs)\s*\(/g, (m, args) => {
    if (own.has(m[1]) || args.length < 2 || !/^\s*(\$important\s*:\s*)?(true|false)\s*$/.test(args[1])) return null;
    if (/false/.test(args[1])) {
      fc.change(`${m[1]}($size, false) → ${m[1]}($size)`);
      return [args[0]];
    }
    const mark = fc.flag('scss', `${m[1]}($size, true): Bootstrap 5 dropped the $important argument (rfs() now takes the property to set there); remove it and get the !important another way.`);
    return [mark + args[0], ...args.slice(1)];
  });

  // Variables that are CSS variables in Bootstrap 5.3: color functions and maths on them break.
  const assigned = new Set([...(fc.opts.projectVars ?? []), ...[...src.matchAll(/^[ \t]*\$([\w-]+)[ \t]*:(?!:)/gm)].map(m => m[1])]);
  src = src.replace(/(?<![\w$])\$([\w-]+)(?![\w-])(?!\s*:(?!:))/g, (all, name, offset, whole) => {
    if (!CSS_VAR_SASS.has(name) || assigned.has(name)) return all;
    const use = cssVarUse(whole, offset, offset + all.length);
    if (!use) return all;
    const sassVar = CSS_VAR_SASS.get(name);
    const fix = sassVar ? `use $${sassVar}, which holds the same value${use === 'math' ? ', or calc()' : ''}` : `use a Sass ${use === 'color' ? 'color' : 'value'} of your own${use === 'math' ? ', or calc()' : ''}`;
    const what = use === 'color' ? 'Sass color functions on it fail to compile' : 'Sass maths on it fails to compile or gives invalid CSS';
    return fc.flag('scss', `$${name} is a CSS var() in Bootstrap 5.3, so ${what}: ${fix}.`) + all;
  });

  // Variables.
  src = src.replace(new RegExp(String.raw`\$(${Object.keys(SASS_VAR_RENAMES).map(escapeRe).join('|')})(?![\w-])`, 'g'), (_, name) => {
    fc.change(`$${name} → $${SASS_VAR_RENAMES[name]}`);
    return `$${SASS_VAR_RENAMES[name]}`;
  });
  src = src.replace(/(?<![\w$-])\$([\w-]+)/g, (all, name) => {
    const hint = SASS_VAR_REMOVED.find(([re]) => re.test(name))?.[1];
    return hint ? fc.flag('scss', `$${name} ${hint}`) + all : all;
  });
  const valueEnd = sass ? '[^\\n]*' : '[^;]*';
  src = src.replace(new RegExp(String.raw`^([ \t]*)\$(${[...SASS_MERGED_MAPS, 'grid-breakpoints'].join('|')})[ \t]*:(?!:)(${valueEnd})`, 'gm'), (all, indent, name, value) => {
    if (new RegExp(String.raw`\$${name}(?![\w-])`).test(value)) return all;
    let msg;
    if (name === 'grid-breakpoints') {
      if (/\bxxl\b/.test(value)) return all;
      msg = '$grid-breakpoints has no xxl: Bootstrap 5\'s $container-max-widths has an xxl entry, and without a matching breakpoint every .container gets max-width: 1320px at all screen widths. Add xxl: 1400px, or override $container-max-widths without xxl too.';
    } else {
      msg = `$${name}: Bootstrap 4 merged this with its defaults; Bootstrap 5 replaces the whole map, so set before Bootstrap's variables it drops the default entries. Import Bootstrap's functions and variables first, then write $${name}: map-merge($${name}, (…)) before importing maps.`;
    }
    return indent + fc.flag('scss', msg) + all.slice(indent.length);
  });

  // Imports.
  src = src.replace(/@import\s+(['"])~?bootstrap-vue\/[^'"]*\1;?/g, m =>
    fc.flag('scss', "BootstrapVue's Sass is gone: remove this import; load bootstrap-vue-next/dist/bootstrap-vue-next.css from your entry file.") + m);
  return bootstrapPartials(src, fc, sass);
}

// @import of one Bootstrap Sass partial: quote, path up to scss/, partial (variables, mixins/_hover), .scss.
const BS_IMPORT_RE = /@import\s+(['"]?)([^'"\s;,]*?\bbootstrap\/scss\/)([\w/-]+?)(\.scss)?\1(?=[\s;,]|$)[ \t]*;?/g;
const partialName = p => p.replace(/(^|\/)_/g, '$1');

// Partial Bootstrap builds: flags partials Bootstrap 5 removed, and adds the variables-dark and maps
// partials that Bootstrap 5.2 / 5.3 need between variables and everything else.
function bootstrapPartials(src, fc, sass) {
  src = src.replace(BS_IMPORT_RE, (all, q, prefix, part) => {
    const name = partialName(part);
    let hint = BS_PARTIALS_REMOVED[name];
    if (!hint && name.startsWith('mixins/') && !BS5_MIXIN_FILES.has(name.slice(7))) hint = `Bootstrap 5 has no ${name}: import mixins instead (see the notes on the mixins it defined).`;
    if (!hint && name.startsWith('utilities/') && name !== 'utilities/api') hint = 'Bootstrap 5 builds utilities with the utilities API: import utilities and utilities/api instead.';
    return hint ? fc.flag('scss', `@import ${name}: ${hint}`) + all : all;
  });

  const imports = [...src.matchAll(BS_IMPORT_RE)].map(m => ({ m, name: partialName(m[3]) }));
  if (imports.some(i => /^bootstrap(-grid|-utilities|-reboot)?$/.test(i.name))) return src;
  const vars = imports.find(i => i.name === 'variables');
  if (!vars) return src;
  const missing = ['variables-dark', 'maps'].filter(n => !imports.some(i => i.name === n));
  if (!missing.length) return src;
  const later = imports.find(i => i.m.index > vars.m.index && !['functions', 'variables', 'variables-dark', 'maps'].includes(i.name));
  const at = vars.m.index;
  if (!later) {
    const s = fc.flag('scss', `Partial Bootstrap build: Bootstrap 5.3 needs ${missing.join(' and ')} imported after variables, before mixins, root, utilities or any component. Add ${missing.length > 1 ? 'them' : 'it'} where this build goes on.`);
    return src.slice(0, at) + s + src.slice(at);
  }
  const [stmt, q, prefix, part, ext = ''] = vars.m;
  const underscore = /(^|\/)_[^/]*$/.test(part) ? '_' : '';
  const semi = stmt.trimEnd().endsWith(';') ? ';' : '';
  const line = name => `@import ${q}${prefix}${underscore}${name}${ext}${q}${semi}`;
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const lineStart = i => src.lastIndexOf('\n', i - 1) + 1;
  const indentAt = i => /^[ \t]*/.exec(src.slice(lineStart(i)))[0];
  // On its own line when the import has one (flag markers aside), otherwise next to it.
  if (missing.includes('maps')) {
    const i = later.m.index;
    const ls = lineStart(i);
    src = /^[ \t]*$/.test(src.slice(ls, i).replace(SENTINEL_RE, ''))
      ? src.slice(0, ls) + indentAt(i) + line('maps') + eol + src.slice(ls)
      : src.slice(0, i) + line('maps') + ' ' + src.slice(i);
  }
  if (missing.includes('variables-dark')) {
    const i = at + stmt.length;
    let end = src.indexOf('\n', i);
    if (end === -1) end = src.length;
    if (src[end - 1] === '\r') end--;
    src = /^\s*(\/\/.*)?$/.test(src.slice(i, end))
      ? src.slice(0, end) + eol + indentAt(at) + line('variables-dark') + src.slice(end)
      : src.slice(0, i) + ' ' + line('variables-dark') + src.slice(i);
  }
  fc.change(`partial Bootstrap build: + ${missing.join(', ')} (needed since 5.2 / 5.3)`);
  return src;
}

// ─── Files ───────────────────────────────────────────────────────────────────

function transformSfc(src, fc) {
  const pug = /<template\b[^>]*\blang\s*=\s*["']pug["']/i.test(src);
  fc.functions = scriptFunctions(src);
  fc.refs = templateRefs(src);
  fc.hasTable = /<(?:b-table|BTable)\b/.test(src);
  const tpl = s => (pug ? s : transformTemplate(s, fc));
  const block = /(<(script|style)\b([^>]*)>)([\s\S]*?)(<\/\2\s*>)/gi;
  let out = pug ? fc.flag('skipped', 'Pug template: not converted, migrate it by hand.') : '';
  let last = 0;
  let m;
  while ((m = block.exec(src))) {
    const [all, open, kind, attrs, body, close] = m;
    out += tpl(src.slice(last, m.index));
    let next = body;
    if (kind.toLowerCase() === 'script') {
      const type = /\btype\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? '';
      if (/x-template/i.test(type)) next = tpl(body);
      else if (!/\bsrc\s*=/i.test(attrs) && (!type || /javascript|module|babel|typescript/i.test(type))) next = transformScript(body, fc, /\blang\s*=\s*["']tsx?["']/i.test(attrs));
    } else {
      const lang = /\blang\s*=\s*["'](\w+)["']/i.exec(attrs)?.[1]?.toLowerCase() ?? 'css';
      if (['css', 'scss', 'sass'].includes(lang)) next = transformStyle(body, fc, lang);
      else if (body.trim()) out += fc.flag('skipped', `<style lang="${lang}">: not converted.`);
    }
    out += open + next + close;
    last = m.index + all.length;
  }
  return out + tpl(src.slice(last));
}

const SCRIPT_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.jsx', '.tsx']);
const STYLE_EXTS = new Set(['.css', '.scss', '.sass']);
const SFC_EXTS = new Set(['.vue', '.html', '.htm']);

function transformFile(src, ext, fc) {
  if (SFC_EXTS.has(ext)) return transformSfc(src, fc);
  if (SCRIPT_EXTS.has(ext)) return transformScript(src, fc, /^\.[mc]?tsx?$/.test(ext));
  return transformStyle(src, fc, ext.slice(1));
}

function resolveSentinels(out, fc) {
  const placed = [];
  let line = 1;
  let last = 0;
  for (const m of out.matchAll(SENTINEL_RE)) {
    for (let i = last; i < m.index; i++) if (out.charCodeAt(i) === 10) line++;
    last = m.index;
    placed.push({ ...fc.flags[+m[1]], line });
  }
  const text = out.replace(SENTINEL_RE, '');
  const lines = text.split(/\r?\n/);
  for (const f of placed) f.text = (lines[f.line - 1] ?? '').trim().slice(0, 160);
  return { text, flags: placed };
}

function* walk(dir, ignore, skip) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!e.name.startsWith('.') && !ignore.has(e.name)) yield* walk(p, ignore, skip);
      continue;
    }
    const ext = path.extname(e.name).toLowerCase();
    if (!SFC_EXTS.has(ext) && !SCRIPT_EXTS.has(ext) && !STYLE_EXTS.has(ext)) continue;
    if (/\.min\.|\.d\.[mc]?ts$/.test(e.name) || skip.has(path.resolve(p))) continue;
    yield p;
  }
}

function gitStatus(dir) {
  try {
    return execSync('git status --porcelain', { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  } catch {
    return null;
  }
}

function lineDiff(a, b) {
  const A = a.split(/\r?\n/);
  const B = b.split(/\r?\n/);
  let s = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length;
  let eb = B.length;
  while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) {
    ea--;
    eb--;
  }
  const a2 = A.slice(s, ea);
  const b2 = B.slice(s, eb);
  const n = a2.length;
  const k = b2.length;
  if (n * k > 4e6) return [...a2.map((t, i) => ['-', s + i + 1, t]), ...b2.map((t, i) => ['+', s + i + 1, t])];
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(k + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = k - 1; j >= 0; j--) dp[i][j] = a2[i] === b2[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n || j < k) {
    if (i < n && j < k && a2[i] === b2[j]) {
      i++;
      j++;
    } else if (i < n && (j === k || dp[i + 1][j] >= dp[i][j + 1])) {
      ops.push(['-', s + i + 1, a2[i++]]);
    } else {
      ops.push(['+', s + j + 1, b2[j++]]);
    }
  }
  return ops;
}

// ─── Report ──────────────────────────────────────────────────────────────────

const RULES = [
  ['plugin-setup', 'Setup and imports', 'Entry file, plugin registration, imports and config that still mention BootstrapVue.'],
  ['programmatic', '$bvModal, $bvToast and bv:: events', 'These are the useModal() / useToast() composables in BootstrapVueNext. They need <BApp> around App.vue\'s template (see the setup snippet).'],
  ['not-ported', 'Not in BootstrapVueNext', 'No equivalent component. Rebuild with plain markup and utilities, or another library. These imports were left in place so the build points at them.'],
  ['table', 'BTable', 'Sorting, selection and provider APIs changed.'],
  ['verify-props', 'Props and events to check', 'Renamed or reworked in BootstrapVueNext: compare with the component docs for your version.'],
  ['bs5-css', 'Bootstrap 5 markup', 'Classes and layouts Bootstrap 5 removed or restructured.'],
  ['bv-css', 'BootstrapVue classes in your CSS', "Rules aimed at classes BootstrapVue rendered (.b-sidebar-*, .b-toast-*, .b-table-*…) that BootstrapVueNext doesn't render, so they no longer match."],
  ['bootstrap-js', "jQuery and Bootstrap's JavaScript", "Bootstrap 5 dropped jQuery, and BootstrapVueNext doesn't need Bootstrap's own JavaScript."],
  ['icons', 'Icons', 'What the bootstrap-icons conversion could not carry over.'],
  ['slots', 'Slot syntax', 'Vue 3 only supports v-slot / #name.'],
  ['vue3', 'Vue 3', 'Vue 2 APIs that Vue 3 removed.'],
  ['router', 'Vue Router 4', 'Vue Router 4 dropped exact, exact-path, append, event and exact-path-active-class on links.'],
  ['scss', 'Sass', 'Functions, mixin arguments and variables Bootstrap 5 removed or renamed.'],
  ['skipped', 'Skipped', 'Not converted at all.'],
];

const mdText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const mdCode = s => (s.includes('`') ? `\`\` ${s} \`\`` : `\`${s}\``);

function analyzePackage(dir, iconsUsed) {
  const file = path.join(dir, 'package.json');
  if (!fs.existsSync(file)) return null;
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const remove = ['bootstrap-vue', 'portal-vue', 'popper.js', 'jquery'].filter(d => deps[d]);
  const add = ['bootstrap@^5.3', 'bootstrap-vue-next'];
  if (iconsUsed) add.push('bootstrap-icons');
  if (deps.nuxt) add.push('@bootstrap-vue-next/nuxt');
  // createBootstrap() registers no components; unplugin-vue-components imports them where used.
  const bundler = deps.nuxt ? 'nuxt' : deps.vite ? 'vite' : deps['@vue/cli-service'] || deps.webpack ? 'webpack' : 'vite';
  const addDev = bundler !== 'nuxt' && !deps['unplugin-vue-components'] ? ['unplugin-vue-components'] : [];
  return { remove, add, addDev, bundler, vue: deps.vue };
}

function buildReport({ baseDir, opts, results, pkg, iconsUsed }) {
  const changed = results.filter(r => r.text !== r.original);
  const flags = results.flatMap(r => r.flags.map(f => ({ ...f, file: r.rel })));
  const edits = changed.reduce((n, r) => n + [...r.changes.values()].reduce((a, b) => a + b, 0), 0);
  const L = [];
  L.push('# Bootstrap 5 migration report', '');
  L.push(`bs5-migrate ${VERSION}, ${new Date().toISOString().slice(0, 10)}, on ${mdCode(baseDir)}.`, '');
  L.push(opts.write ? 'The changes below were written to disk.' : '**Dry run:** no project files were changed. Run again with `--write` to apply.', '');
  L.push('## Summary', '');
  L.push(`- Files scanned: ${results.length}`);
  L.push(`- Files ${opts.write ? 'changed' : 'that would change'}: ${changed.length} (${edits} automatic edits)`);
  L.push(`- Items to review by hand: ${flags.length} in ${new Set(flags.map(f => f.file)).size} files`, '');
  if (opts.rerun) L.push('A re-run on a project already migrated (.bs5-migrate.json), so the Sass breakpoint shift was skipped.', '');

  L.push('## Next steps', '');
  if (pkg) {
    if (pkg.remove.length) L.push('```bash', `npm uninstall ${pkg.remove.join(' ')}`, '```', '');
    L.push('```bash', `npm install ${pkg.add.join(' ')}`, '```', '');
    if (pkg.addDev.length) L.push('```bash', `npm install -D ${pkg.addDev.join(' ')}`, '```', '');
    if (pkg.remove.includes('jquery')) L.push('Keep jquery if something other than Bootstrap 4 uses it.', '');
    if (pkg.remove.includes('portal-vue')) L.push("portal-vue is for Vue 2: if your own code uses <portal> / <portal-target>, replace them with Vue 3's <Teleport>.", '');
    const v = /^\D*(\d+)\.(\d+)/.exec(pkg.vue ?? '');
    if (v && (+v[1] < 3 || (+v[1] === 3 && +v[2] < 5))) L.push(`package.json lists Vue ${pkg.vue}: BootstrapVueNext 1.4 needs Vue ^3.5.13.`, '');
  }
  L.push('Register BootstrapVueNext (1.x) in the Vue 3 entry file:', '');
  L.push('```js', "import { createApp } from 'vue'", "import { createBootstrap } from 'bootstrap-vue-next'", "import 'bootstrap/dist/css/bootstrap.css'", "import 'bootstrap-vue-next/dist/bootstrap-vue-next.css'");
  if (iconsUsed) L.push("import 'bootstrap-icons/font/bootstrap-icons.css'");
  L.push("import App from './App.vue'", '', "createApp(App).use(createBootstrap()).mount('#app')", '```', '');
  if (pkg?.bundler !== 'nuxt') {
    L.push("Unlike Vue.use(BootstrapVue), createBootstrap() registers no components or directives: until they are registered, every `<b-*>` tag and `v-b-*` directive fails to resolve. Let unplugin-vue-components import them where they are used:", '');
    L.push('```js', '// vite.config.js', "import Components from 'unplugin-vue-components/vite'", "import { BootstrapVueNextResolver } from 'bootstrap-vue-next/resolvers'", '', 'export default defineConfig({', '  plugins: [vue(), Components({ resolvers: [BootstrapVueNextResolver()] })],', '})', '```', '');
    if (pkg?.bundler === 'webpack') L.push('With webpack (Vue CLI), add the same plugin from unplugin-vue-components/webpack to the webpack plugins. Its releases after 29.1 are ESM only, so a CommonJS vue.config.js needs 29.1 or earlier.', '');
  }
  L.push('Then wrap App.vue\'s template in `<BApp>`. It renders the modals and toasts that useModal() and useToast() create, and replaces BootstrapVue\'s `<b-toaster>`:', '');
  L.push('```vue', '<template>', '  <BApp>', '    <!-- your app -->', '  </BApp>', '</template>', '```', '');
  L.push('### Optional: keep Bootstrap 4\'s spacing', '');
  L.push('Bootstrap 5 changed some defaults that no class rename can bring back. If you build Bootstrap from Sass, these settings restore the Bootstrap 4 values. Set them before importing Bootstrap:', '');
  L.push('```scss',
    '$grid-gutter-width: 30px;          // gutters were 30px, now 1.5rem',
    '$link-decoration: none;            // links were underlined only on hover',
    '$link-hover-decoration: underline;',
    '$navbar-padding-x: 1rem;           // navbars had side padding without a .container',
    '$breadcrumb-padding-y: .75rem;     // breadcrumbs had padding, a background and rounded corners',
    '$breadcrumb-padding-x: 1rem;',
    '$breadcrumb-bg: #e9ecef;',
    '$breadcrumb-border-radius: .25rem;',
    '$badge-padding-y: .25em;           // badges were smaller',
    '$badge-padding-x: .4em;',
    '$enable-negative-margins: true;    // .mt-n1 and the other negative margins',
    '$enable-rfs: false;                // headings did not shrink on small screens',
    '```', '');
  L.push('These two go in your own CSS, and work with the compiled CSS too:', '');
  L.push('```css',
    '.row > * { position: relative; }               /* columns were position: relative */',
    '.btn-block + .btn-block { margin-top: .5rem; } /* stacked block buttons had a gap; the script keeps .btn-block on them */',
    '```', '');

  L.push('## Review by hand', '');
  if (!flags.length) L.push('Nothing flagged.', '');
  for (const [rule, title, help] of RULES) {
    const items = flags.filter(f => f.rule === rule);
    if (!items.length) continue;
    L.push(`### ${title} (${items.length})`, '', mdText(help), '');
    for (const f of items) L.push(`- ${mdCode(`${f.file}:${f.line}`)} ${mdText(f.msg)}${f.text ? `<br>${mdCode(f.text)}` : ''}`);
    L.push('');
  }

  L.push('## Automatic changes', '');
  const totals = new Map();
  for (const r of changed) for (const [k, n] of r.changes) totals.set(k, (totals.get(k) ?? 0) + n);
  if (totals.size) {
    L.push('| Change | Count |', '| --- | --- |');
    for (const [k, n] of [...totals].sort((a, b) => b[1] - a[1])) L.push(`| ${mdCode(k)} | ${n} |`);
    L.push('', '| File | Edits |', '| --- | --- |');
    for (const r of changed) L.push(`| ${mdCode(r.rel)} | ${[...r.changes.values()].reduce((a, b) => a + b, 0)} |`);
  } else {
    L.push('None.');
  }
  L.push('');
  L.push('## Not handled by this script', '');
  L.push('- The Vue 2 → 3 core migration: `createApp`, lifecycle renames, `v-model` on your own components, Vue Router 4, Vuex. Use `@vue/compat` and the Vue 3 migration guide.');
  L.push('- Pug templates, JSX / render-function markup (only object keys such as `class:` and `tdClass:` are converted), and templates kept in JS strings.');
  L.push('- Class names assembled at runtime. The ones with a visible Bootstrap 4 prefix are flagged above.');
  L.push('- Look and feel: Bootstrap 5 adjusted colors for contrast, redrew form controls, and stopped nested tables inheriting styles. Check every page.');
  L.push('- `.navbar-dark`, `.dropdown-menu-dark`, `.btn-close-white` and `.carousel-dark`: they still work in Bootstrap 5.3 but are deprecated in favour of `data-bs-theme="dark"`, which also darkens the elements inside. Left as they are.');
  L.push('');
  return L.join('\n');
}

// ─── CLI ─────────────────────────────────────────────────────────────────────

const HELP = `bs5-migrate ${VERSION}: BootstrapVue (Bootstrap 4) → BootstrapVueNext (Bootstrap 5)

  node bs5-migrate.mjs <project-dir | file> [--write] [--diff] [--icons=font|keep]
                       [--report=<file>] [--ignore=a,b] [--force]

Without --write it is a dry run: it prints what would change and writes the report.`;

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function parseArgs(argv) {
  const opts = { write: false, diff: false, force: false, icons: 'font', report: null, ignore: new Set(['node_modules', 'dist', 'build', 'coverage', 'out']) };
  let target = null;
  for (const a of argv) {
    if (a === '--write') opts.write = true;
    else if (a === '--diff') opts.diff = true;
    else if (a === '--force') opts.force = true;
    else if (a.startsWith('--icons=')) opts.icons = a.slice(8);
    else if (a.startsWith('--report=')) opts.report = a.slice(9);
    else if (a.startsWith('--ignore=')) a.slice(9).split(',').filter(Boolean).forEach(d => opts.ignore.add(d));
    else if (a === '-h' || a === '--help') {
      console.log(HELP);
      process.exit(0);
    } else if (a.startsWith('-')) fail(`Unknown option ${a}\n\n${HELP}`);
    else if (target) fail('Give a single project directory or file.');
    else target = a;
  }
  if (!target) fail(HELP);
  if (!['font', 'keep'].includes(opts.icons)) fail('--icons must be font or keep.');
  return { target, opts };
}

function main() {
  const { target, opts } = parseArgs(process.argv.slice(2));
  const root = path.resolve(target);
  if (!fs.existsSync(root)) fail(`Not found: ${root}`);
  const isFile = fs.statSync(root).isFile();
  const baseDir = isFile ? path.dirname(root) : root;
  const reportPath = path.resolve(opts.report ?? path.join(baseDir, 'bs5-migration-report.md'));
  const marker = path.join(baseDir, '.bs5-migrate.json');
  const color = process.stdout.isTTY;
  const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);

  let previous = null;
  if (fs.existsSync(marker)) {
    try {
      previous = JSON.parse(fs.readFileSync(marker, 'utf8'));
    } catch {
      previous = {};
    }
    opts.rerun = true;
    const when = [previous.version && `bs5-migrate ${previous.version}`, previous.date?.slice(0, 10)].filter(Boolean).join(', ');
    console.warn(paint(33, `${marker} shows this project was already migrated${when ? ` (${when})` : ''}: this run skips the Sass breakpoint shift, which must only happen once. If the code is back on Bootstrap 4, delete that file first.`));
  }
  if (opts.write && !opts.force) {
    const git = gitStatus(baseDir);
    if (git === null) console.warn(paint(33, 'Not a git repository: make a backup before writing.'));
    else if (git.trim()) fail('There are uncommitted git changes. Commit or stash them first so you can review and revert the codemod (or pass --force).');
  }

  const skip = new Set([fileURLToPath(import.meta.url), reportPath].map(p => path.resolve(p)));
  const files = isFile ? [root] : [...walk(root, opts.ignore, skip)];
  const sources = files.map(file => ({ file, original: fs.readFileSync(file, 'utf8') }));
  opts.projectMixins = findProjectMixins(sources);
  opts.projectVars = findProjectVars(sources);
  opts.projectCssProps = findProjectCssProps(sources);
  const results = [];
  let iconsUsed = false;
  console.log(`bs5-migrate ${VERSION}: ${opts.write ? 'writing changes in' : 'dry run on'} ${baseDir}\n`);
  for (const { file, original } of sources) {
    const rel = path.relative(baseDir, file).split(path.sep).join('/');
    if (original.includes(S_OPEN) || original.includes(S_CLOSE)) {
      console.warn(`  skipped ${rel}: contains private-use characters this script uses as markers`);
      continue;
    }
    const fc = new FileCtx(rel, opts);
    let out;
    try {
      out = transformFile(original, path.extname(file).toLowerCase(), fc);
    } catch (e) {
      console.error(paint(31, `  failed ${rel}: ${e.message}`));
      continue;
    }
    const { text, flags } = resolveSentinels(out, fc);
    if ([...fc.changes.keys()].some(k => k.includes('<i class="bi'))) iconsUsed = true;
    results.push({ rel, original, text, flags, changes: fc.changes });
    if (text === original && !flags.length) continue;
    const edits = [...fc.changes.values()].reduce((a, b) => a + b, 0);
    const status = [text !== original ? `${edits} edits` : '', flags.length ? paint(33, `${flags.length} to review`) : ''].filter(Boolean).join(', ');
    console.log(`  ${rel.padEnd(48)} ${status}`);
    if (opts.diff && text !== original) {
      for (const [op, n, t] of lineDiff(original, text)) console.log(paint(op === '-' ? 31 : 32, `      ${op}${String(n).padStart(5)} | ${t}`));
    }
    if (opts.write && text !== original) fs.writeFileSync(file, text);
  }

  const changed = results.filter(r => r.text !== r.original);
  const flagCount = results.reduce((n, r) => n + r.flags.length, 0);
  const pkg = analyzePackage(baseDir, iconsUsed);
  fs.writeFileSync(reportPath, buildReport({ baseDir, opts, results, pkg, iconsUsed }));
  if (opts.write && changed.length) {
    const files = [...new Set([...(Array.isArray(previous?.files) ? previous.files : []), ...changed.map(r => r.rel)])];
    const first = previous ? { firstVersion: previous.firstVersion ?? previous.version, firstDate: previous.firstDate ?? previous.date } : {};
    fs.writeFileSync(marker, JSON.stringify({ tool: 'bs5-migrate', version: VERSION, date: new Date().toISOString(), ...first, files }, null, 2) + '\n');
  }
  console.log(`\n${results.length} files scanned, ${changed.length} ${opts.write ? 'changed' : 'would change'}, ${flagCount} items to review by hand.`);
  console.log(`Report: ${reportPath}`);
  if (!opts.write) console.log('Dry run: nothing in the project was changed. Add --write to apply.');
}

// Mixins the project defines itself: calls to them are never renamed, converted or flagged.
// Sass variables the project assigns itself: its own values are real colors and numbers.
function findProjectVars(sources) {
  const names = new Set();
  for (const { file, original } of sources) {
    if (!['.scss', '.sass', '.vue'].includes(path.extname(file).toLowerCase())) continue;
    for (const m of original.matchAll(/^[ \t]*\$([\w-]+)[ \t]*:(?!:)/gm)) names.add(m[1]);
  }
  return names;
}

function findProjectMixins(sources) {
  const names = new Set();
  for (const { file, original } of sources) {
    const ext = path.extname(file).toLowerCase();
    if (!['.scss', '.sass', '.vue'].includes(ext)) continue;
    for (const m of original.matchAll(/@mixin\s+([\w-]+)/g)) names.add(m[1]);
    if (ext === '.sass') for (const m of original.matchAll(/^[ \t]*=([\w-]+)/gm)) names.add(m[1]);
  }
  return names;
}

// Migrates one file's text: { output, flags: [{ rule, msg, line, text }], changes: { label: count } }.
// rerun: the project was migrated before, so the Sass breakpoint shift is skipped.
function migrateSource(source, { filename = 'x.vue', icons = 'font', projectMixins = [], projectVars = [], projectCssProps = [], rerun = false } = {}) {
  const cssProps = new Set([...projectCssProps, ...findProjectCssProps([{ original: source }])]);
  const fc = new FileCtx(filename, { icons, rerun, projectMixins: new Set(projectMixins), projectVars: new Set(projectVars), projectCssProps: cssProps });
  const { text, flags } = resolveSentinels(transformFile(source, path.extname(filename).toLowerCase(), fc), fc);
  return { output: text, flags, changes: Object.fromEntries(fc.changes) };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();

export { migrateSource, mapClassToken };
