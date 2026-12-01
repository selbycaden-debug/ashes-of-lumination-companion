import { useState } from "react";

export function glossaryMarks(groups) {
 const marks = [];
 for (const group of groups || []) {
  for (const entry of group.entries || []) {
   for (const term of entry.mark || []) marks.push({ term, entry });
  }
 }
 marks.sort((a, b) => b.term.length - a.term.length);
 return marks;
}

export function splitGlossary(text, marks) {
 if (!text || !marks.length) return [{ text }];
 const lower = text.toLowerCase();
 const ranges = [];
 const seen = new Set();
 for (const mark of marks) {
  if (seen.has(mark.entry.id)) continue;
  const needle = mark.term.toLowerCase();
  let from = 0;
  while (from < text.length) {
   const at = lower.indexOf(needle, from);
   if (at < 0) break;
   const before = at === 0 || !/[A-Za-z]/.test(text[at - 1]);
   const afterAt = at + needle.length;
   const after = afterAt >= text.length || !/[A-Za-z]/.test(text[afterAt]);
   const overlaps = ranges.some((range) => at < range.end && afterAt > range.start);
   if (before && after && !overlaps) {
    ranges.push({ start: at, end: afterAt, entry: mark.entry });
    seen.add(mark.entry.id);
    break;
   }
   from = afterAt;
  }
 }
 ranges.sort((a, b) => a.start - b.start);
 const parts = [];
 let cursor = 0;
 for (const range of ranges) {
  if (range.start > cursor) parts.push({ text: text.slice(cursor, range.start) });
  parts.push({ text: text.slice(range.start, range.end), entry: range.entry });
  cursor = range.end;
 }
 if (cursor < text.length) parts.push({ text: text.slice(cursor) });
 return parts.length ? parts : [{ text }];
}

export function Glossary({ groups }) {
 return (
 <div className="glossary-groups">
 {(groups || []).map((group) => (
 <section key={group.id} className="glossary-group" data-testid={`glossary-${group.id}`}>
 <h3 className="serif">{group.title}</h3>
 {group.entries.map((entry) => (
 <article key={entry.id} className="glossary-entry" data-testid={`glossary-${entry.id}`}>
 <h4 className="serif">{entry.name}</h4>
 <p>{entry.text}</p>
 {entry.more ? <p className="glossary-more">{entry.more}</p> : null}
 </article>
 ))}
 </section>
 ))}
 </div>
 );
}

export function GlossaryText({ text, groups }) {
 const parts = splitGlossary(text, glossaryMarks(groups));
 const [open, setOpen] = useState(null);
 const entry = parts.find((part) => part.entry && part.entry.id === open)?.entry || null;
 return (
 <>
 {parts.map((part, index) => part.entry ? (
 <button
 key={`${part.entry.id}-${index}`}
 type="button"
 className="glossary-term"
 title={part.entry.text}
 aria-expanded={open === part.entry.id}
 onClick={() => setOpen((value) => value === part.entry.id ? null : part.entry.id)}
 >{part.text}</button>
 ) : <span key={index}>{part.text}</span>)}
 {entry && <span className="glossary-note" data-testid="glossary-note">{entry.text}</span>}
 </>
 );
}
