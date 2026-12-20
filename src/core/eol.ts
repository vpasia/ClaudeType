export type Eol = '\r\n' | '\n';

export function normalizeEol(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

export function detectEol(text: string): Eol {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function withEol(lfText: string, eol: Eol): string {
  return eol === '\n' ? lfText : lfText.replace(/\n/g, eol);
}
