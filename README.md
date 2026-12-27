# Teacher

A simple chat page that talks to Claude through Claude Code, using the account Claude Code is logged in to.

## Run

Needs Node.js and Claude Code installed and logged in (`claude`, then `/login`).

```
node --watch server.js
```

Open http://localhost:3000.

The server listens on localhost only. Claude has no file, shell or web tools here; it only chats.

## How it decides

Each message goes through two steps:

1. **Check** (`check.md`): Claude decides whether the question is precise. If it isn't, the student gets a short clarifying question and no answer.
2. **Answer** (`prompt.md`): runs only once the question is clear. Claude teaches with the Socratic method: short messages, one question at a time.

`feedback.md` holds feedback on past replies and is added to the Answer instructions.

After the opening question, the chat is a small panel at the top right and the rest of the window is a drawing board. Drag to draw, or hold Shift and move. The board goes along with the next message whenever it has changed.

While the student draws, each pause of about 1.5 seconds sends the drawing to Claude (`watch.md`), which may leave a short comment in the chat. Each look is one more Claude call.

Edit any of these files to change the behavior. The page reloads by itself when a file changes, which starts a new chat. Each message makes one or two Claude calls.
