import type { Encoded, Outcome } from './types';

/** Renders an encoded value as short, JavaScript-like text for reports. */
export function preview(value: Encoded | undefined, maxLength = 80): string {
  const text = render(value, 0);
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function render(value: Encoded | undefined, depth: number): string {
  if (value === undefined) return '(missing)';
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value !== 'object') return String(value);
  if (depth > 3) return '…';
  const next = (item: Encoded) => render(item, depth + 1);
  switch (value.$t) {
    case 'undefined':
      return 'undefined';
    case 'number':
      return value.v;
    case 'bigint':
      return `${value.v}n`;
    case 'symbol':
      return `Symbol(${value.v})`;
    case 'date':
      return value.v === null ? 'Invalid Date' : `Date(${new Date(value.v).toISOString()})`;
    case 'regexp':
      return `/${value.source}/${value.flags}`;
    case 'error':
      return `${value.name}: ${value.message}`;
    case 'array':
      return `[${value.v.map(next).join(', ')}]`;
    case 'object': {
      const body = Object.entries(value.v)
        .map(([key, item]) => `${/^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)}: ${next(item)}`)
        .join(', ');
      const inner = body ? `{ ${body} }` : '{}';
      return value.cls ? `${value.cls} ${inner}` : inner;
    }
    case 'map':
      return `Map { ${value.v.map(([k, v]) => `${next(k)} => ${next(v)}`).join(', ')} }`;
    case 'set':
      return `Set { ${value.v.map(next).join(', ')} }`;
    case 'bytes':
      return `${value.cls}(${Buffer.from(value.v, 'base64').byteLength} bytes)`;
    case 'function':
      return `[Function ${value.name || 'anonymous'}]`;
    case 'cycle':
      return '[Circular]';
    case 'accessor':
      return '[Getter]';
    case 'truncated':
      return '…';
    case 'redacted':
      return '[REDACTED]';
    case 'promise':
      return 'Promise';
    case 'live':
      return `<object from call #${value.id}>`;
    case 'callback':
      return 'callback';
  }
}

export function previewArgs(args: readonly Encoded[], maxLength = 80): string {
  return preview({ $t: 'array', v: [...args] }, maxLength + 2).replace(/^\[/, '').replace(/\]$/, '');
}

export function previewOutcome(outcome: Outcome, maxLength = 80): string {
  switch (outcome.kind) {
    case 'return':
      return preview(outcome.value, maxLength);
    case 'throw':
      return `throws ${preview(outcome.error, maxLength - 7)}`;
    case 'handle':
      return `${outcome.cls} object`;
    case 'skipped':
      return outcome.asked ? `calls the callback with (${previewArgs(outcome.asked.args, maxLength)})` : `(not run: ${outcome.reason})`;
  }
}
