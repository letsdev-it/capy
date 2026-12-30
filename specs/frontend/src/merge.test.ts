import { merge } from './merge';

describe('merge', () => {
  it('preserves line endings and merges adjacent independent edits', () => {
    expect(merge('a\r\nb\r\nc', 'A\r\nb\r\nc', 'a\r\nB\r\nc')).toEqual([
      { text: 'A\r\nB\r\nc' },
    ]);
  });

  it('does not duplicate identical edits', () => {
    expect(merge('a\nb\n', 'a\nx\nb\n', 'a\nx\nb\n')).toEqual([
      { text: 'a\nx\nb\n' },
    ]);
  });

  it('returns alternatives for conflicting replacements', () => {
    expect(merge('a\nb\nc\n', 'a\nx\nc\n', 'a\ny\nc\n')).toEqual([
      { text: 'a\n' },
      { base: 'b\n', local: 'x\n', remote: 'y\n' },
      { text: 'c\n' },
    ]);
  });

  it('reports competing insertions and preserves independent boundary insertions', () => {
    expect(merge('a\n', 'x\na\n', 'y\na\n')).toEqual([
      { base: '', local: 'x\n', remote: 'y\n' },
      { text: 'a\n' },
    ]);
    expect(merge('a\nb\n', 'x\na\nb\n', 'A\nb\n')).toEqual([
      { text: 'x\nA\nb\n' },
    ]);
    expect(merge('a\nb\n', 'a\nx\nb\n', 'A\nb\n')).toEqual([
      { text: 'A\nx\nb\n' },
    ]);
  });

  it('handles deletions, empty input, and unterminated final lines', () => {
    expect(merge('', '', '')).toEqual([]);
    expect(merge('a\nb', 'b', 'a\nB')).toEqual([{ text: 'B' }]);
    expect(merge('a', '', 'A')).toEqual([
      { base: 'a', local: '', remote: 'A' },
    ]);
    expect(merge('', 'x', 'x')).toEqual([{ text: 'x' }]);
  });

  it('groups transitively overlapping replacements', () => {
    expect(merge('a\nb\nc\nd\n', 'X\nc\nY\n', 'a\nZ\nd\n')).toEqual([
      { base: 'a\nb\nc\n', local: 'X\nc\n', remote: 'a\nZ\n' },
      { text: 'Y\n' },
    ]);
  });
});
