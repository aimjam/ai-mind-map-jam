// Pinned images: shows the image between the text and the note of a node whose image link is pinned (linkPinned).
// An example of using frames (api.embed): it first reserves the size (of the image if loaded, otherwise a provisional
// one),
// then loads and draws it once visible. The drawn result is reused for the same image and size settings.
// Size: normally within the maximum width and height for linked images on the Display tab. The tag EMBED_TAG.width of a
// node sets its width
// (also changed by dragging the lower-right corner, and reset by a double-click).
// The 🖼 mark and the large view on a click are part of the app (app/views/mapview.js, app/imageview.js).
// In maps where this plugin is off, pinned images do not appear on nodes, but 🖼 still opens the large view.
import { imageInfo, loadImage, fitSize, openImageViewer } from '/app/imageview.js';
import { linkIsImage } from '/shared/model.js';
import { textFor } from '/shared/t.js';

const { t } = textFor(import.meta.url);

export default function (api) {
  const { h, S, select, displaySettings } = api;
  // Available size: the chosen width, with the height in proportion, or the maximum width and height of the Display tab
  const limits = (width) => { const ds = displaySettings(); return width ? { w: width, h: 100000 } : { w: Math.max(40, +ds.imgWidth || 240), h: Math.max(40, +ds.imgHeight || 240) }; };
  api.embed({
    id: 'pinned-image',
    resizable: true,
    match: (n) => !!n.linkPinned && !!n.link && displaySettings().links !== false && linkIsImage(n.link),
    // Fingerprint: link and size limit (a change of either redraws). The frame system adds the width
    // (EMBED_TAG.width) itself
    key: (n) => { const l = limits(); return n.link + '|' + l.w + 'x' + l.h; },
    // Reserved size: that of the image if loaded, otherwise a provisional one
    size: (n, { width } = {}) => { const info = imageInfo(n.link), l = limits(width); return info ? fitSize(info.w, info.h, l.w, l.h) : { w: Math.min(160, l.w), h: Math.min(96, l.h) }; },
    render: async (n, box, { width }) => {
      const info = await loadImage(n.link), l = limits(width);
      // A chosen width can also enlarge the image beyond its original size
      const s = width ? { w: width, h: Math.round(info.h * (width / info.w)) } : fitSize(info.w, info.h, l.w, l.h);
      box.append(h('span', { class: 'nimg', title: t('Pinned image. Click to enlarge or drag the bottom-right corner to resize.'),
        onclick: (e) => { e.stopPropagation(); if (!(S.ui.selection || []).includes(n.id)) select([n.id]); openImageViewer(n.link, { title: n.text }); } },
        h('img', { src: info.src, alt: '', draggable: 'false', style: { width: s.w + 'px', height: s.h + 'px' } })));
    },
  });
}
