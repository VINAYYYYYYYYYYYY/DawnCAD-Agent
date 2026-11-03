import type { ReactNode } from 'react';

/**
 * A deliberately small JSON highlighter: at most four tokens (SPEC §2.5).
 * Keys use the accent text, strings the stamp, punctuation construction and
 * everything else (numbers, booleans, null, whitespace) the primary ink.
 */
const JSON_TOKEN =
  /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|[{}[\],:]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g;

export function highlightJson(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let index = 0;
  for (const match of text.matchAll(JSON_TOKEN)) {
    const start = match.index ?? 0;
    if (start > last) nodes.push(text.slice(last, start));
    const token = match[0];
    const after = text.slice(start + token.length);
    let className = 'json-default';
    if (token.startsWith('"')) {
      className = /^\s*:/.test(after) ? 'json-key' : 'json-string';
    } else if (/^[{}[\],:]$/.test(token)) {
      className = 'json-punctuation';
    }
    nodes.push(
      <span className={className} key={index}>
        {token}
      </span>,
    );
    index += 1;
    last = start + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export interface JsonPayloadProps {
  value: unknown;
  className?: string;
}

export function JsonPayload({ value, className }: JsonPayloadProps) {
  const text = JSON.stringify(value, null, 2) ?? 'null';
  return (
    <pre className={['logs-json', className ?? ''].filter(Boolean).join(' ')}>
      {highlightJson(text)}
    </pre>
  );
}
