import { expect, test } from 'vitest';
import { applyEdits } from '../../src/core/proposal';

test('applies sequential edits', () =>
  expect(applyEdits('a\nb\nc\n', [{ oldText: 'b', newText: 'B' }, { oldText: 'B\nc', newText: 'X' }]))
    .toEqual({ ok: true, text: 'a\nX\n' }));
test('not found', () =>
  expect(applyEdits('a\n', [{ oldText: 'z', newText: 'y' }])).toEqual({ ok: false, error: 'old_text not found (edit 1)' }));
test('ambiguous', () =>
  expect(applyEdits('x\nx\n', [{ oldText: 'x', newText: 'y' }]))
    .toEqual({ ok: false, error: 'old_text matches 2 places (edit 1); include more surrounding text' }));
test('empty oldText', () =>
  expect(applyEdits('a', [{ oldText: '', newText: 'y' }])).toEqual({ ok: false, error: 'old_text must not be empty (edit 1)' }));
test('error index is 1-based per edit', () =>
  expect(applyEdits('a\n', [{ oldText: 'a', newText: 'b' }, { oldText: 'a', newText: 'c' }]))
    .toEqual({ ok: false, error: 'old_text not found (edit 2)' }));
test('CRLF in oldText/newText is normalized', () =>
  expect(applyEdits('a\nb\n', [{ oldText: 'a\r\nb', newText: 'c\r\nd' }])).toEqual({ ok: true, text: 'c\nd\n' }));
test('replacement is literal ($ not special)', () =>
  expect(applyEdits('a', [{ oldText: 'a', newText: '$&$1' }])).toEqual({ ok: true, text: '$&$1' }));
