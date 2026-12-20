import { normalizeEol } from './eol';

export interface TextEdit {
  oldText: string;
  newText: string;
}

export type Proposal =
  | { kind: 'create'; path: string; content: string }
  | { kind: 'edit'; path: string; edits: TextEdit[] };

export type ApplyResult = { ok: true; text: string } | { ok: false; error: string };

export function applyEdits(original: string, edits: TextEdit[]): ApplyResult {
  let text = normalizeEol(original);
  for (let i = 0; i < edits.length; i++) {
    const n = i + 1;
    const oldText = normalizeEol(edits[i].oldText);
    const newText = normalizeEol(edits[i].newText);
    if (oldText === '') {
      return { ok: false, error: `old_text must not be empty (edit ${n})` };
    }
    let count = 0;
    let first = -1;
    for (let pos = text.indexOf(oldText); pos !== -1; pos = text.indexOf(oldText, pos + oldText.length)) {
      if (count === 0) {
        first = pos;
      }
      count++;
    }
    if (count === 0) {
      return { ok: false, error: `old_text not found (edit ${n})` };
    }
    if (count > 1) {
      return { ok: false, error: `old_text matches ${count} places (edit ${n}); include more surrounding text` };
    }
    text = text.slice(0, first) + newText + text.slice(first + oldText.length);
  }
  return { ok: true, text };
}
