import { describe, expect, test } from 'vitest';
import { buildDisplay, TypingModel } from '../../src/core/typingModel';

describe('typingModel', () => {
  test('context and added lines', () => {
    const lines = buildDisplay('a\nc\n', 'a\nb\nc\n');
    expect(lines).toEqual([{ kind: 'context', text: 'a' }, { kind: 'added', text: 'b' }, { kind: 'context', text: 'c' }]);
  });
  test('missing trailing newline on the original does not mark the last line changed', () => {
    expect(buildDisplay('a\nb', 'a\nb\nc\n')).toEqual([
      { kind: 'context', text: 'a' }, { kind: 'context', text: 'b' }, { kind: 'added', text: 'c' }]);
  });
  test('missing trailing newline on the proposal does not mark the last line changed', () => {
    expect(buildDisplay('a\nb\n', 'z\na\nb')).toEqual([
      { kind: 'added', text: 'z' }, { kind: 'context', text: 'a' }, { kind: 'context', text: 'b' }]);
  });
  test('changed line = deleted + added', () => {
    expect(buildDisplay('x = 1\n', 'x = 2\n')).toEqual([{ kind: 'deleted', text: 'x = 1' }, { kind: 'added', text: 'x = 2' }]);
  });
  test('leading whitespace auto-filled, newline typed', () => {
    const m = new TypingModel([{ kind: 'added', text: '  ab' }, { kind: 'context', text: 'z' }]);
    expect(m.total).toBe(3);
    expect(m.cursor).toBe(2);
    expect(m.type('b')).toBe('wrong');
    expect(m.typed).toBe(0);
    expect(m.errors).toBe('b');
    expect(m.type('a')).toBe('wrong');
    expect(m.errors).toBe('ba');
    expect(m.backspace()).toBe(true);
    expect(m.backspace()).toBe(true);
    expect(m.backspace()).toBe(false);
    expect(m.errors).toBe('');
    expect(m.type('a')).toBe('ok');
    expect(m.type('b')).toBe('ok');
    expect(m.type('\n')).toBe('ok');
    expect(m.isComplete).toBe(true);
    expect(m.cursor).toBe(m.displayText.length);
  });
  test('whitespace-only added line needs only Enter', () => {
    const m = new TypingModel([{ kind: 'added', text: '    ' }, { kind: 'added', text: 'x' }]);
    expect(m.total).toBe(2);
  });
  test('last line has no typable newline', () => {
    expect(new TypingModel([{ kind: 'added', text: 'ab' }]).total).toBe(2);
  });
  test('tabs auto-filled', () => {
    expect(new TypingModel([{ kind: 'added', text: 'a\tb' }]).total).toBe(2);
  });
  test('deletion-only proposal has nothing to type', () => {
    const m = new TypingModel(buildDisplay('a\nb\n', 'a\n'));
    expect(m.total).toBe(0);
    expect(m.isComplete).toBe(true);
    expect(m.deletedRanges()).toEqual([{ start: 2, end: 3 }]);
  });
  test('backspace never removes correctly typed chars', () => {
    const m = new TypingModel([{ kind: 'added', text: 'ab' }]);
    m.type('a');
    expect(m.backspace()).toBe(false);
    expect(m.typed).toBe(1);
  });
  test('wrong Enter is a red error too', () => {
    const m = new TypingModel([{ kind: 'added', text: 'ab' }]);
    expect(m.type('\n')).toBe('wrong');
    expect(m.errors).toBe('\n');
  });
  test('emoji (astral) chars are auto-filled; the ASCII around them completes the line', () => {
    const m = new TypingModel([{ kind: 'added', text: 'x = "\u{1F680}"' }, { kind: 'context', text: 'y' }]);
    expect(m.total).toBe(7);
    for (const ch of 'x = ""\n') { expect(m.type(ch)).toBe('ok'); }
    expect(m.isComplete).toBe(true);
    expect(m.errors).toBe('');
  });
  test('non-ASCII BMP chars (em dash) are auto-filled', () => {
    const m = new TypingModel([{ kind: 'added', text: 'a \u2014 b' }]);
    expect(m.total).toBe(4);
    for (const ch of 'a  b') { expect(m.type(ch)).toBe('ok'); }
    expect(m.isComplete).toBe(true);
  });
  test('trailing whitespace on an added line is auto-filled', () => {
    const m = new TypingModel([{ kind: 'added', text: 'ab \t ' }, { kind: 'context', text: 'z' }]);
    expect(m.total).toBe(3);
    for (const ch of 'ab\n') { expect(m.type(ch)).toBe('ok'); }
    expect(m.isComplete).toBe(true);
  });
  test('ghost ranges shrink as you type', () => {
    const m = new TypingModel([{ kind: 'added', text: 'ab' }]);
    expect(m.ghostRanges()).toEqual([{ start: 0, end: 2 }]);
    m.type('a');
    expect(m.ghostRanges()).toEqual([{ start: 1, end: 2 }]);
  });

  test('skipLine completes the current line and its newline', () => {
    const m = new TypingModel([{ kind: 'added', text: 'abc' }, { kind: 'added', text: 'de' }]);
    m.type('a');
    expect(m.skipLine()).toBe(true);
    expect(m.typed).toBe(4);
    expect(m.cursor).toBe(4);
  });
  test('skipLine from the line break skips only the line break', () => {
    const m = new TypingModel([{ kind: 'added', text: 'ab' }, { kind: 'added', text: 'cd' }]);
    m.type('a'); m.type('b');
    m.skipLine();
    expect(m.cursor).toBe(3);
    expect(m.typed).toBe(3);
  });
  test('skipLine lands on the next added line past context and deleted lines', () => {
    const m = new TypingModel([
      { kind: 'added', text: 'ab' }, { kind: 'context', text: 'ctx' },
      { kind: 'deleted', text: 'old' }, { kind: 'added', text: '  xy' },
    ]);
    m.skipLine();
    expect(m.cursor).toBe(13);
  });
  test('skipLine clears pending mistakes', () => {
    const m = new TypingModel([{ kind: 'added', text: 'ab' }, { kind: 'added', text: 'c' }]);
    m.type('z'); m.type('q');
    m.skipLine();
    expect(m.errors).toBe('');
    expect(m.cursor).toBe(3);
  });
  test('skipLine on the last line completes; further skips are no-ops', () => {
    const m = new TypingModel([{ kind: 'added', text: 'ab' }]);
    expect(m.skipLine()).toBe(true);
    expect(m.isComplete).toBe(true);
    expect(m.skipLine()).toBe(false);
    expect(m.errors).toBe('');
  });
  test('skipLine with nothing to type is a no-op', () => {
    const m = new TypingModel(buildDisplay('a\nb\n', 'a\n'));
    expect(m.skipLine()).toBe(false);
  });
});
