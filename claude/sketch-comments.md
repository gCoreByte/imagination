Work through the open comments on the user's sketch in imagination.

The sketch is a rough drawing of something the user imagines: a screen, a layout, a flow or a diagram. Their comments are pinned to parts of it.

1. Read the sketch with `read_sketch`. Look at the picture to understand the intent, and use the element ids and coordinates to make changes.
2. For each open comment:
   - When it asks for a change to the drawing, make it with `edit_sketch`. Keep the rough style, give new elements a `label` saying what they are, and change only what the comment asks for. Put related changes into one `edit_sketch` call with a clear message, because each call saves a version the user can compare.
   - Then resolve it with `resolve_comment`, or with `reply_comment` and `resolve: true` when a short note helps the user see what you did.
   - When the comment asks a question, or you disagree, or it leaves a real choice to the user, don't guess: answer or ask with `reply_comment` and leave it open.
   - A comment marked "reopened" was resolved before: read the latest reply for what the user still wants.
3. Comments by Claude come from an earlier review. If the user left them open, treat them as requests too, and read any replies for what the user decided.

When you're done, give a short summary: what you changed, which comments you resolved, and which you left open and why.
