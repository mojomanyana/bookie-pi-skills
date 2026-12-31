# ADR-0032 · Limits stop faults, not work

Bookie refused long notes and cut long texts. The people who use it every day lost more by that than the limits protected. So a limit of size stays only where it stops a fault or an attack, or where another program sets it, and nothing is cut without a word.

## Notes

- A note has at most 400,000 bytes. The Markdown check of earlier versions still reads that within its five seconds; it refuses some notes of 500,000 bytes. Titles have at most 2,000 characters, one-line fields 4,000. A question offers at most 50 answers of 1,000 characters.
- `bookie_read`, `bookie_context_read`, `bookie_reference_read` and `bookie_export` give a long text in parts of what Pi shows of one tool result. `nextOffset` and `nextStep` lead to the next part. The text is always exact.
- `bookie_search` gives pages of at most 50 hits. In a long note the excerpt shows the place of the match, and `excerptOffset` names it.
- The detector for secrets reads the whole text before it is saved, never a part.
- A vault may hold 50,000 notes and 512 MiB of them.

## Lists that grow

- `bookie-recall.json` holds at most 1,024 references to results of other packages, because earlier versions refuse the whole memory when there are more. When the list is full, the 256 oldest references that no note names are forgotten. The results stay with their producer. If notes name all of them, Bookie says so once in a session.
- The conversation keeps 64 results of reading and 64 receipts of saving; then the older half becomes a short notice together, so that earlier text changes seldom.
- A note at the end of a delivery links up to 60 results of the request. Of plain test runs it links the latest six and says how many it leaves out.
- One archive of the task history holds 256 MiB, 5,000 tasks and 500,000 entries.
- In the course of a fact over time a statement may rest on up to 100 others.

## Going back to an earlier version

Every note stays a plain file that earlier versions can read. They show the first 40,000 bytes of a long note and cannot answer a question whose text, title or answers are longer than they know; once such a question is answered, they withhold that note. A note with a title above 240 characters has no course over time there. The other notes are not affected. They refuse the whole memory of a project above 2,000 notes or 16 MiB, whoever wrote them. Nothing is lost by that: the current version reads it again.

The reminder has an index of its own beside the one of earlier versions, which they find as they left it. With whole long notes in it, one of their reminders would take a minute.

## What stays small

Texts that go to the model without being asked for stay as short as they were: the reminder, the guidance and the descriptions of the tools. The reminder looks in every note, though, and for up to 200 different words of the person's message (of a longer one the first and the last hundred). The eight words that the fewest notes hold decide, because ranking takes longer with every word. The excerpt of a note comes from the small part of it that fits best, because the time of SQLite's own excerpt grows with the square of the hits in a text. A task tracks at most 32 files, because they are saved before and after each command. A task name has at most 160 characters, because earlier versions refuse the list of tasks when one is longer.

A refusal says how large the text was, how large it may be and what to do, and it keeps what was written.
