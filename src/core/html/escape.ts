/**
 * Tagged HTML template and explicit SafeHtml brand for server-rendered Core
 * desk slots (ADR 0033).
 *
 * Every interpolated primitive is HTML-escaped automatically; nested `SafeHtml`
 * values produced by `html` or `raw` compose without double-escaping.
 */

const safeHtmlBrand: unique symbol = Symbol('safeHtml')

export interface SafeHtml {
  readonly [safeHtmlBrand]: true
  readonly html: string
}

const ESCAPE_TABLE: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replaceAll(/[&<>"']/g, (char) => ESCAPE_TABLE[char] ?? char)
}

export function isSafeHtml(value: unknown): value is SafeHtml {
  return (
    typeof value === 'object' &&
    value !== null &&
    'html' in value &&
    typeof (value as { html: unknown }).html === 'string' &&
    safeHtmlBrand in value
  )
}

export function raw(markup: string): SafeHtml {
  return { [safeHtmlBrand]: true, html: markup }
}

export const EMPTY_HTML: SafeHtml = raw('')

export type HtmlPart = SafeHtml | string | number | boolean | null | undefined | readonly HtmlPart[]

function renderPart(part: HtmlPart): string {
  if (part === null || part === undefined || part === false || part === true) return ''
  if (Array.isArray(part)) return part.map(renderPart).join('')
  if (isSafeHtml(part)) return part.html
  return escapeHtml(String(part))
}

export function html(strings: TemplateStringsArray, ...values: readonly HtmlPart[]): SafeHtml {
  let out = strings[0] ?? ''
  for (let index = 0; index < values.length; index += 1) {
    out += renderPart(values[index])
    out += strings[index + 1] ?? ''
  }
  return raw(out)
}

export function joinHtml(parts: readonly SafeHtml[], separator = ''): SafeHtml {
  return raw(parts.map((part) => part.html).join(separator))
}
