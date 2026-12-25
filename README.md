# Teacher

A simple chat page that talks to Claude through Claude Code, using the account Claude Code is logged in to.

## Run

Needs Node.js and Claude Code installed and logged in (`claude`, then `/login`).

```
node server.js
```

Open http://localhost:3000.

The server listens on localhost only. Claude has no file, shell or web tools here; it only chats.

## How it decides

Each message goes through two steps:

1. **Check** (`check.md`): Claude decides whether the question is precise. If it isn't, the student gets a short clarifying question and no answer.
2. **Answer** (`prompt.md`): runs only once the question is clear. Claude teaches with the Socratic method: short messages, one question at a time.

Edit either file to change the behavior. No restart needed. Each message makes one or two Claude calls.
