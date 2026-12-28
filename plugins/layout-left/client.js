// Sample plugin: adds a layout with the tree growing to the left.
// Layouts registered with api.registerLayout are removed automatically when the plugin is turned off. See
// plugins/README.md for how to write one.
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

export default function (api) {
  let GAP_X = 64, GAP_Y = 12, GAP_F = 0; // Node spacing (opts of run contains the display settings)
  // Space before child i, with extra space beside children that have children of their own
  const gap = (list, i) => (i ? GAP_Y + (list[i - 1].children.length || list[i].children.length ? GAP_F : 0) : 0);
  const size = (v) => {
    v.kh = v.children.reduce((s, c, i) => s + size(c) + gap(v.children, i), 0);
    return (v.sh = Math.max(v.h, v.kh));
  };
  const place = (v, right, top) => {
    v.dir = 'left';
    v.x = right - v.w;
    v.y = top + (v.sh - v.h) / 2;
    let y = top + (v.sh - v.kh) / 2;
    v.children.forEach((c, i) => { y += gap(v.children, i); place(c, right - v.w - GAP_X, y); y += c.sh; });
  };
  api.registerLayout({
    id: 'left', name: t('Left-facing tree'),
    run(root, opts = {}) { GAP_X = opts.gapX ?? 64; GAP_Y = opts.gapY ?? 12; GAP_F = opts.gapFamily ?? 0; size(root); place(root, 0, -root.sh / 2); root.dir = 'center'; },
  });
}
