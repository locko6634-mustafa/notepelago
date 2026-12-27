// File path and first content of a new note. No DOM.
import { joinPath, safeName } from '../../notes/core/util.js';
import { LOOSE } from '../layout.js';

/**
 * A topic with a folder of its own gets the note there. Otherwise the note goes to the default folder
 * and names its island in the frontmatter.
 * @param {string} title
 * @param {{ key: string, label: string, folder?: string|null }} topic
 * @param {{ folder?: string, field?: string }} [defaults] folder: newNoteFolder setting, field: topicField of the graph
 * @returns {{ path: string, content: string } | null} null when the title leaves no usable file name
 */
export function newNoteFile(title, topic, { folder = '', field = 'island' } = {}) {
  const clean = title.replace(/\s+/g, ' ').trim();
  // a name cut at 120 characters can end inside an emoji; never write half a character to disk
  const name = safeName(clean).replace(/[\uD800-\uDBFF]$/, '').trim();
  if (!name) return null;
  const lines = [];
  if (!topic.folder && topic.key !== LOOSE) {
    const value = /["\\]/.test(topic.label) ? topic.key : topic.label;
    lines.push('---', `${field}: "${value}"`, '---');
  }
  lines.push(`# ${clean}`, '', '');
  return { path: joinPath(topic.folder || folder.replace(/^\/+|\/+$/g, ''), `${name}.md`), content: lines.join('\n') };
}
