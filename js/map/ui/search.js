// Search: title, other names, topic, tags, section headings and excerpt. No DOM.
// The full text is searched by the file layer; its notes are added below these.
import { locale } from '../../i18n/index.js';
import { fold } from '../../ui/format.js';

const words = (query) => fold(query).split(/\s+/).filter(Boolean);

function noteEntry(note, label) {
  return {
    note,
    title: fold(note.title),
    aliases: note.aliases.map(fold),
    tags: note.tags.map(fold),
    topic: fold(label),
    ideas: note.ideas.map((idea) => ({ title: idea.title, text: fold(idea.title) })),
    excerpt: fold(note.excerpt),
  };
}

/** Score of the most valuable field that contains the word; 0 if none does. */
function scoreWord(entry, word) {
  if (word.startsWith('#')) {       // a tag also finds the tags below it: #work, #work/plans
    const tag = word.slice(1);
    return tag && entry.tags.some((x) => x === tag || x.startsWith(`${tag}/`)) ? 50 : 0;
  }
  const at = entry.title.indexOf(word);
  if (at === 0) return 60;
  if (at > 0 && /[\s/_.-]/.test(entry.title[at - 1])) return 50;
  if (entry.aliases.some((alias) => alias.includes(word))) return 45;
  if (entry.topic.startsWith(word)) return 30;
  if (at > 0) return 28;            // in the middle of a word: "arı" also hides in "yarın"
  if (entry.topic.includes(word)) return 25;
  if (entry.tags.some((tag) => tag.includes(word))) return 22;
  if (entry.ideas.some((idea) => idea.text.includes(word))) return 20;
  return entry.excerpt.includes(word) ? 10 : 0;
}

/** Texts are folded once, on the first search; a new model gets a new search. */
export function createSearch(model) {
  let notes = null;
  let records = null;

  function findRecords(query) {
    const wanted = words(query);
    if (!wanted.length) return model.records;
    records ??= model.records.map((record) => ({ record, text: fold(`${record.title} ${record.date} ${record.excerpt}`) }));
    return records.filter((r) => wanted.every((w) => r.text.includes(w))).map((r) => r.record);
  }

  /** @returns {{ note: object, heading: string }[]} heading: only when the match came from a section heading */
  function findNotes(query) {
    const wanted = words(query);
    if (!wanted.length) return [];
    notes ??= model.notes.map((n) => noteEntry(n, model.topicByKey.get(n.topic)?.label ?? ''));
    const hits = [];
    for (const entry of notes) {
      const scores = wanted.map((w) => scoreWord(entry, w));
      if (scores.includes(0)) continue;
      const idea = scores.includes(20)
        ? entry.ideas.find((i) => wanted.some((w, k) => scores[k] === 20 && i.text.includes(w)))
        : null;
      hits.push({ note: entry.note, heading: idea?.title ?? '', score: scores.reduce((a, b) => a + b, 0) });
    }
    const age = (n) => n.age ?? Infinity;
    return hits.sort((a, b) => b.score - a.score || age(a.note) - age(b.note) || a.note.title.localeCompare(b.note.title, locale()));
  }

  return { findNotes, findRecords };
}
