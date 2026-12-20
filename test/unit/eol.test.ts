import { expect, test } from 'vitest';
import { detectEol, normalizeEol, withEol } from '../../src/core/eol';

test('normalizeEol converts CRLF to LF', () => expect(normalizeEol('a\r\nb\r\n')).toBe('a\nb\n'));
test('detectEol finds CRLF', () => expect(detectEol('a\r\nb')).toBe('\r\n'));
test('detectEol defaults to LF', () => expect(detectEol('a\nb')).toBe('\n'));
test('withEol converts LF to CRLF', () => expect(withEol('a\nb\n', '\r\n')).toBe('a\r\nb\r\n'));
