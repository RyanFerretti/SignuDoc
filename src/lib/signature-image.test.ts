import assert from "node:assert/strict";
import { test } from "node:test";

import { findInk } from "./signature-image.ts";

function padWithInk(width: number, height: number, ink: [number, number][]) {
  const pixels = new Uint8ClampedArray(width * height * 4);

  for (const [x, y] of ink) {
    pixels[(y * width + x) * 4 + 3] = 255;
  }

  return pixels;
}

test("the ink of a drawing is found inside its empty pad", () => {
  const pixels = padWithInk(10, 6, [
    [3, 2],
    [7, 4],
  ]);

  assert.deepEqual(findInk(pixels, 10, 6), {
    bottom: 4,
    left: 3,
    right: 7,
    top: 2,
  });
});

test("ink that reaches the edges of the pad is all kept", () => {
  const pixels = padWithInk(4, 3, [
    [0, 0],
    [3, 2],
  ]);

  assert.deepEqual(findInk(pixels, 4, 3), {
    bottom: 2,
    left: 0,
    right: 3,
    top: 0,
  });
});

test("an empty pad has no ink", () => {
  assert.equal(findInk(padWithInk(4, 3, []), 4, 3), null);
});
