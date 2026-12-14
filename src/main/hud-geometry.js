'use strict';

// The HUD window's sizes, by name, and the arithmetic that keeps it centred on
// where the user left it.
//
// The sizes are named constants the renderer selects between, never a
// measurement it reports. The old bug was a feedback loop: the renderer
// measured itself, the window was set to that, and reading it back on a
// fractionally scaled display returned a value one pixel larger, which was
// then set again. Choosing between fixed numbers cannot accumulate.
//
//   rest    the idle island: a dot and the language
//   active  held, writing…, and errors
//   wide    done: the first words of what was pasted

const HUD_WIDTH = { rest: 68, active: 196, wide: 300 };
const HUD_HEIGHT = 42;
const FORMS = Object.keys(HUD_WIDTH);

/** How much wider a form is than rest, on each side. Growth is centred, so
 *  the resting island's midpoint stays exactly where the user put it. */
function grow(form) {
  return (HUD_WIDTH[form] - HUD_WIDTH.rest) / 2;
}

/** The window's left edge for a form, given where the resting island sits. */
function xFor(form, restX) {
  return restX - grow(form);
}

/** The inverse: the resting island's left edge, given a window in some form. */
function restXFrom(form, x) {
  return x + grow(form);
}

/** Every reposition goes through here. Passing the size explicitly on each
 *  move is the fix: `setPosition` is the call that inflates. */
function boundsAt(x, y, form) {
  return { x, y, width: HUD_WIDTH[form], height: HUD_HEIGHT };
}

/**
 * Has the window actually grown, or is this just the rounding?
 *
 * `getBounds` reports the enclosing DIP rectangle, so at 150% it comes back a
 * couple of pixels larger than the size that was set (164x42 reads as 166x44)
 * every time. The rounding is bounded by the scale factor; real inflation ran
 * to +300px, so anything past a few pixels is unambiguous.
 */
const SIZE_SLACK = 6;

function isInflated(b, form) {
  return b.width > HUD_WIDTH[form] + SIZE_SLACK || b.height > HUD_HEIGHT + SIZE_SLACK;
}

module.exports = { HUD_WIDTH, HUD_HEIGHT, FORMS, SIZE_SLACK, grow, xFor, restXFrom, boundsAt, isInflated };
