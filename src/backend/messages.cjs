'use strict';

const fill = (template, params) => template.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(params, name) ? String(params[name]) : whole));

/**
 * The message for `source`, with `{name}` replaced by a value from `params`.
 * The English string is used exactly as written.
 */
function t(source, params = {}) {
  return fill(source, params);
}

/** Marks a text for translation where it is defined; translate it with t() where it is used. */
const mark = source => source;

module.exports = { t, mark };
