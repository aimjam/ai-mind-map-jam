// Checks whether the link target of a node or a file in the Files view is text, and reads it for the preview.
import { findNode } from '../../shared/model.js';
import { isLocalTextFile, readLocalText } from '../../server/core/text-preview.js';
import { textFor, localizedError } from '../../shared/t.js';

const { t } = textFor(import.meta.url);

function forScreen(ctx) {
  if (ctx.actor !== 'user') throw localizedError(t('Preview linked files in the browser'));
}

export default function (api) {
  /** With an id, the link of that node. Without one (a file in the Files view), whether the place may be opened */
  const allowed = (doc, { id, link }) => (id ? findNode(doc, id)?.node?.link === link : api.core.openable(link));
  api.tool({
    name: 'read_link', description: t('Read a local text file for display on the screen. id is the node with the link, or omit it for a file in the folder of a reference or link.'),
    params: { id: { type: 'string' }, link: { type: 'string' } }, required: ['link'],
    run: (doc, { id, link }, ctx) => {
      forScreen(ctx);
      if (!allowed(doc, { id, link })) throw localizedError(t('Check the file link on this node'));
      return { text: readLocalText(link) };
    },
  });
  api.tool({
    name: 'classify_links', description: t('Check which node links refer to local text or Markdown files.'),
    params: { targets: { type: 'array', items: { type: 'object' }, maxItems: 32 } }, required: ['targets'],
    run: (doc, { targets }, ctx) => {
      forScreen(ctx);
      return (targets || []).slice(0, 32).filter((t) => allowed(doc, t) && isLocalTextFile(t.link)).map((t) => t.id);
    },
  });
}
