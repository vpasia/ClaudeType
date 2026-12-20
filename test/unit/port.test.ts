import { expect, test } from 'vitest';
import { portForWorkspace } from '../../src/core/port';

test('port is stable and in range', () => {
  expect(portForWorkspace('C:\\Proj')).toBe(portForWorkspace('c:/proj'));
  const p = portForWorkspace('/home/a/x');
  expect(p).toBeGreaterThanOrEqual(47000);
  expect(p).toBeLessThan(48000);
});

test('uses FNV-1a 32-bit over the normalized path', () => {
  // fnv1a32('') = 0x811c9dc5 = 2166136261; 2166136261 % 1000 = 261
  expect(portForWorkspace('')).toBe(47261);
  // fnv1a32('a') = 0xe40c292c = 3826002220; % 1000 = 220
  expect(portForWorkspace('A')).toBe(47220);
});
