import { diffLines } from 'diff';

export type LineKind = 'context' | 'added' | 'deleted';
export interface DisplayLine { kind: LineKind; text: string }
export interface OffsetRange { start: number; end: number }

/** A final line without '\n' is the same line as with it; display only, the written text is unaffected. */
function terminated(text: string): string {
  return text === '' || text.endsWith('\n') ? text : text + '\n';
}

export function buildDisplay(original: string, proposed: string): DisplayLine[] {
  const out: DisplayLine[] = [];
  for (const part of diffLines(terminated(original), terminated(proposed))) {
    if (part.value === '') { continue; }
    const kind: LineKind = part.added ? 'added' : part.removed ? 'deleted' : 'context';
    const texts = part.value.split('\n');
    if (texts[texts.length - 1] === '') { texts.pop(); }
    for (const text of texts) { out.push({ kind, text }); }
  }
  return out;
}

function mergeOffsets(offsets: number[]): OffsetRange[] {
  const ranges: OffsetRange[] = [];
  for (const o of offsets) {
    const last = ranges[ranges.length - 1];
    if (last && last.end === o) { last.end = o + 1; } else { ranges.push({ start: o, end: o + 1 }); }
  }
  return ranges;
}

/** Printable ASCII (U+0020..U+007E), excluding tab; works on UTF-16 code units. */
function isTypable(code: number): boolean {
  return code >= 0x20 && code <= 0x7e;
}

export class TypingModel {
  readonly displayText: string;
  readonly total: number;
  private readonly typable: number[] = [];
  private readonly autoFilled: number[] = [];
  private readonly deleted: OffsetRange[] = [];
  private readonly expected: string[] = [];
  private _typed = 0;
  private _errors = '';

  constructor(lines: DisplayLine[]) {
    this.displayText = lines.map(l => l.text).join('\n');
    let offset = 0;
    lines.forEach((line, i) => {
      const isLast = i === lines.length - 1;
      if (line.kind === 'deleted') {
        this.deleted.push({ start: offset, end: offset + line.text.length });
      } else if (line.kind === 'added') {
        // Filled in for the developer: indentation, trailing spaces/tabs (invisible when faded), tabs,
        // and anything outside printable ASCII (emoji, em dashes, accents: often not on the keyboard).
        const lead = line.text.length - line.text.trimStart().length;
        const end = line.text.replace(/[ \t]+$/, '').length;
        for (let c = 0; c < line.text.length; c++) {
          if (c < lead || c >= end || !isTypable(line.text.charCodeAt(c))) { this.autoFilled.push(offset + c); }
          else { this.typable.push(offset + c); }
        }
        if (!isLast) { this.typable.push(offset + line.text.length); }
      }
      offset += line.text.length + 1;
    });
    this.total = this.typable.length;
    this.expected = this.typable.map(o => this.displayText[o]);
  }

  get typed(): number { return this._typed; }
  get isComplete(): boolean { return this._typed === this.total; }
  get cursor(): number { return this.isComplete ? this.displayText.length : this.typable[this._typed]; }
  get errors(): string { return this._errors; }

  type(ch: string): 'ok' | 'wrong' {
    if (this._errors.length > 0 || this.isComplete || ch !== this.expected[this._typed]) {
      this._errors += ch;
      return 'wrong';
    }
    this._typed++;
    return 'ok';
  }

  backspace(): boolean {
    if (this._errors.length === 0) { return false; }
    this._errors = this._errors.slice(0, -1);
    return true;
  }

  /** Completes the cursor's display line, including its typable line break, and clears pending mistakes. */
  skipLine(): boolean {
    if (this.isComplete) { return false; }
    const nl = this.displayText.indexOf('\n', this.cursor);
    const end = nl === -1 ? this.displayText.length : nl;
    this._errors = '';
    while (this._typed < this.total && this.typable[this._typed] <= end) { this._typed++; }
    return true;
  }

  ghostRanges(): OffsetRange[] {
    const cursor = this.cursor;
    const offsets = [
      ...this.typable.slice(this._typed),
      ...this.autoFilled.filter(o => o > cursor),
    ].sort((a, b) => a - b);
    return mergeOffsets(offsets);
  }

  deletedRanges(): OffsetRange[] {
    return this.deleted.map(r => ({ ...r }));
  }
}
