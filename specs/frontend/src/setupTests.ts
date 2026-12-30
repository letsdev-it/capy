import '@testing-library/jest-dom';

// jsdom has no layout engine. ProseMirror measures the selection on focus.
if (!Range.prototype.getClientRects) {
  Object.assign(Range.prototype, {
    getClientRects: () => [],
    getBoundingClientRect: () => new DOMRect(),
  });
}
