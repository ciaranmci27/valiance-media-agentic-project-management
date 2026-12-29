/**
 * A meeting's words as its page shows them. Gemini's notes and the
 * transcript arrive as the plain text of a Google Doc: its headings and
 * speakers lost their bold on the way, so they are told apart by how they
 * read. Pure. Nothing is ever dropped: a line it cannot place is a line.
 */

/** One paragraph of the notes; `lead` is what it opens with in bold ("Launch date:"). */
export interface NotesLine {
  lead: string | null;
  text: string;
  bullet: boolean;
}
export interface NotesBlock {
  heading: string | null;
  lines: NotesLine[];
}

const HEADING_MAX = 60;
/** The sections Gemini writes, headings even when what follows is short. */
const SECTIONS = /^(summary|details|decisions?|next steps|suggested next steps|action items|key points|topics|open questions|overview|highlights)$/i;
const BULLET = /^(?:[*\-\u2022\u25cf\u25e6]|\[[ x]?\]|\u2610|\d{1,2}[.)])\s+/i;
/** "Launch date: Monica confirmed ..." on a bullet: what it is about, then the words. */
const LEAD = /^([^:\n]{2,60}):\s+(\S.*)$/;

const unmark = (text: string) => text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/\\([*_[\]()#-])/g, '$1').trim();

/** Reads like a title: short, one piece, and no sentence's end. */
function titleLike(line: string): boolean {
  return line.length <= HEADING_MAX && !BULLET.test(line) && !/[.!?;,:]$/.test(line) && !/^https?:/i.test(line);
}

export function parseNotes(text: string): NotesBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean);
  const blocks: NotesBlock[] = [];
  lines.forEach((raw, index) => {
    const marked = /^#{1,6}\s+(.+)$/.exec(raw)?.[1] ?? /^\*\*([^*]+)\*\*:?$/.exec(raw)?.[1] ?? null;
    const next = lines[index + 1];
    // A short line right over a sentence is that sentence's heading; short lines in a row (who was invited, the files) are not.
    const heading = marked ?? (SECTIONS.test(raw.replace(/:$/, '')) || (!!next && titleLike(raw) && !titleLike(next) && !/^(#|\*\*)/.test(next)) ? raw : null);
    if (heading !== null) {
      blocks.push({ heading: unmark(heading).replace(/:$/, ''), lines: [] });
      return;
    }
    const bullet = BULLET.test(raw);
    const words = bullet ? raw.replace(BULLET, '') : raw;
    const bold = /^\*\*(.+?):?\*\*:?\s+(.+)$/.exec(words);
    const lead = bold ?? (bullet ? LEAD.exec(words) : null);
    if (!blocks.length) blocks.push({ heading: null, lines: [] });
    blocks[blocks.length - 1].lines.push(lead
      ? { lead: unmark(lead[1]), text: unmark(lead[2]), bullet }
      : { lead: null, text: unmark(words), bullet });
  });
  return blocks;
}

/** One thing said; `who` is null for a line nobody is named on (a time, a note). */
export interface TranscriptLine {
  who: string | null;
  text: string;
}

/** Speaker lines: "Dana Lee: words" (a short name, then the words). */
const SPEAKER_LINE = /^([^:\n]{1,60}?):\s+(.+)$/;

export function parseTranscript(text: string): TranscriptLine[] {
  return text.replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const speaker = SPEAKER_LINE.exec(line);
    return speaker ? { who: speaker[1], text: speaker[2] } : { who: null, text: line };
  });
}

/**
 * The lines of a meeting message's text worth showing: the script's note on
 * the package and the organizer's description, or the words themselves when
 * they came in the message. The rest (subject, source, when, who, length,
 * Doc) the page already shows.
 */
export function meetingNoteLines(text: string | null): string[] {
  if (!text) return [];
  const known = /^(Meeting transcript:|Meeting summary:|Source:|When:|Organizer:|Attendees:|Length:|Doc:)/;
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !known.test(line));
}
