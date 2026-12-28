// The 3 standard layouts. A layout is a function that writes x, y, and dir into the display tree.
// Each input node v has { w, h, children[], node, depth }. The root node is placed near the origin.
// opts of run(root, opts) contains the node spacing of the display settings { gapX = between parent and child, gapY =
// between siblings, gapFamily = extra space around siblings with visible children } (px).
// To add a layout, write such a function in plugins/ and call registerLayout.
import { registerLayout } from '/app/core.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

// Spacing, set from the display settings on every run (64px between parent and child and 12px between siblings by
// default)
let GAP_X = 64, GAP_Y = 12, GAP_F = 0;
const setGaps = (opts = {}) => { GAP_X = Number.isFinite(opts.gapX) ? opts.gapX : 64; GAP_Y = Number.isFinite(opts.gapY) ? opts.gapY : 12; GAP_F = Number.isFinite(opts.gapFamily) ? opts.gapFamily : 0; };
// Space before sibling i of list. The extra space (GAP_F) goes beside siblings with visible children, where nodes with
// different parents meet. k scales the space between siblings, and kf the extra space.
const gapBefore = (list, i, k = 1, kf = 1) => (i ? GAP_Y * k + (list[i - 1].children.length || list[i].children.length ? GAP_F * kf : 0) : 0);
const gapSum = (list, k, kf) => list.reduce((s, _, i) => s + gapBefore(list, i, k, kf), 0);

// Horizontal tree: sh = height taken by the branch
function sizeH(v) { const kids = v.children.reduce((s, c) => s + sizeH(c), 0) + gapSum(v.children); v.sh = Math.max(v.h, kids); v.kh = kids; return v.sh; }
function placeH(v, x, top, sign) {
  v.dir = sign > 0 ? 'right' : 'left';
  v.x = sign > 0 ? x : x - v.w;
  v.y = top + (v.sh - v.h) / 2;
  const cx = sign > 0 ? x + v.w + GAP_X : x - v.w - GAP_X;
  let cy = top + (v.sh - v.kh) / 2;
  v.children.forEach((c, i) => { cy += gapBefore(v.children, i); placeH(c, cx, cy, sign); cy += c.sh; });
}
function column(list, x, sign) {
  list.forEach(sizeH);
  const total = list.reduce((s, c) => s + c.sh, 0) + gapSum(list, 1.6);
  let y = -total / 2;
  list.forEach((c, i) => { y += gapBefore(list, i, 1.6); placeH(c, x, y, sign); y += c.sh; });
}

registerLayout({
  id: 'mindmap', get name() { return t('Mind map (both sides)'); },
  run(root, opts) {
    setGaps(opts);
    root.x = -root.w / 2; root.y = -root.h / 2; root.dir = 'center';
    const right = [], left = [], auto = [];
    for (const c of root.children) (c.node.side === 'left' ? left : c.node.side === 'right' ? right : auto).push(c);
    // Branches without a side: the first half goes right and the rest left, balanced by their size
    auto.forEach(sizeH);
    const total = auto.reduce((s, c) => s + c.sh, 0);
    let acc = 0;
    const autoLeft = [];
    for (const c of auto) { if (acc < total / 2 || !right.length && !acc) { right.push(c); acc += c.sh; } else autoLeft.push(c); }
    left.push(...autoLeft.reverse()); // The left side goes from bottom to top, so that the map reads clockwise
    column(right, root.w / 2 + GAP_X * 1.3, 1);
    column(left, -root.w / 2 - GAP_X * 1.3, -1);
  },
});

registerLayout({
  id: 'right', get name() { return t('Right-facing tree'); },
  run(root, opts) { setGaps(opts); sizeH(root); placeH(root, 0, -root.sh / 2, 1); root.dir = 'center'; },
});

// Vertical tree (organization chart): sw = width taken by the branch.
// Parent and child (vertical) use 44/64 of gapX, and siblings (horizontal) 1.5 times gapY and gapFamily (44px and 18px
// by default, for a density like the horizontal tree)
const oy = () => GAP_X * 44 / 64;
function sizeV(v) { const kids = v.children.reduce((s, c) => s + sizeV(c), 0) + gapSum(v.children, 1.5, 1.5); v.sw = Math.max(v.w, kids); v.kw = kids; return v.sw; }
function placeV(v, left, y) {
  v.dir = 'down';
  v.x = left + (v.sw - v.w) / 2; v.y = y;
  let cx = left + (v.sw - v.kw) / 2;
  v.children.forEach((c, i) => { cx += gapBefore(v.children, i, 1.5, 1.5); placeV(c, cx, y + v.h + oy()); cx += c.sw; });
}
registerLayout({
  id: 'org', get name() { return t('Organization chart'); },
  run(root, opts) { setGaps(opts); sizeV(root); placeV(root, -root.sw / 2, 0); root.dir = 'center-down'; },
});
