import { EN } from './en.js';

/** The locale to format dates with. */
export const locale = () => 'en-US';

const fill = (template, params) => template.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(params, name) ? String(params[name]) : whole));

/**
 * The interface text for `source`, with `{name}` replaced by a value from
 * `params`. `source` is the English string itself; en.js holds only the wording
 * that changes with a number, so the source is the default.
 */
export function t(source, params = {}) {
  const entry = EN[source];
  if (typeof entry === 'function') return entry(params);
  return fill(entry ?? source, params);
}

/** Marks a text for translation where it is defined; translate it with t() where it is shown. */
export const mark = source => source;
