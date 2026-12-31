// Local server that serves the chat UI and forwards messages to Claude Code.
// It runs the `claude` CLI, so replies use whatever account Claude Code is
// logged in to on this machine. No API key is needed.
//
//   node --watch server.js        then open http://localhost:3000
//
// Each message goes through two steps:
//   1. Check (check.md): is the question precise? If not, reply with clarifying questions.
//   2. Answer (prompt.md + feedback.md): only runs once the question is precise. It
//      sees the whole board, and can sketch on it as well as reply.
// While the student draws, each pause gets a live look (watch.md): a short nudge, or nothing.
// These files are re-read on every message, so you can edit them while it runs.

const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const PORT = process.env.PORT || 3000;
const HOST = "127.0.0.1"; // local only: anyone reaching this server spends your account

const CHECK_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    precise: { type: "boolean" },
    questions: { type: "string" },
  },
  required: ["precise", "questions"],
  additionalProperties: false,
});

const WATCH_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    comment: { type: "string" },
    // Where on the drawing the comment is about, as fractions of its width and height.
    x: { type: "number" },
    y: { type: "number" },
  },
  required: ["comment", "x", "y"],
  additionalProperties: false,
});

// The answer step: the reply, plus anything the teacher sketches on the board.
// Positions are fractions of the board's width and height.
const ANSWER_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    reply: { type: "string" },
    sketch: {
      type: "array",
      items: {
        type: "object",
        properties: {
          shape: { type: "string", enum: ["box", "circle", "line", "arrow", "text"] },
          x1: { type: "number" },
          y1: { type: "number" },
          x2: { type: "number" },
          y2: { type: "number" },
          label: { type: "string" },
        },
        required: ["shape", "x1", "y1", "x2", "y2", "label"],
        additionalProperties: false,
      },
    },
  },
  required: ["reply", "sketch"],
  additionalProperties: false,
});

const readPrompt = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");

// The teacher's instructions: prompt.md plus the feedback on past replies.
function teacherPrompt() {
  return readPrompt("prompt.md") +
    "\n\nBelow is feedback on past replies. Do not repeat these mistakes. Apply the lesson behind " +
    "each one to any topic, and do not reuse the examples in it.\n\n<feedback>\n" +
    readPrompt("feedback.md") + "\n</feedback>";
}

// Runs one `claude -p` call and returns its result. `content` is a list of
// message blocks (text and images), sent as one user message.
function runClaude(content, systemPrompt, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const args = [
      "-p",
      "--input-format", "stream-json", // lets the message include drawings
      "--output-format", "stream-json",
      "--verbose",                     // required by stream-json output
      "--tools", "",                 // chat only: no file, shell or web access
      "--no-session-persistence",    // the conversation is sent in full each time
      "--append-system-prompt", systemPrompt,
      ...extraArgs,
    ];
    const child = spawn("claude", args, { cwd: __dirname });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => reject(new Error("Could not start `claude`: " + e.message)));
    child.on("close", (code) => {
      let data;
      for (const line of out.split("\n")) {
        try {
          const event = JSON.parse(line);
          if (event.type === "result") data = event;
        } catch {}
      }
      if (!data) return reject(new Error(err.trim() || "claude exited with code " + code));
      if (data.is_error) return reject(new Error(data.result || "Claude returned an error"));
      resolve(data);
    });
    // The message goes in on stdin.
    child.stdin.end(JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n");
  });
}

// A drawing from the page, as a PNG data URL.
const DRAWING = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/;

// Turns the chat into a transcript for Claude to read, with each drawing placed
// right after the message it came with. Ends with `instruction`. With `board`, the
// whole whiteboard as it is now comes just before the instruction.
function transcript(turns, instruction, board) {
  const blocks = [];
  let text = "Conversation so far:";
  for (const m of turns) {
    const who = m.role === "user" ? "Student" : "Teacher";
    const drawing = m.role === "user" && typeof m.image === "string" && DRAWING.exec(m.image);
    text += `\n\n${who}: ${m.text || ""}`;
    if (drawing) {
      text += (m.text ? "\n" : "") + "(The student's whole drawing board at this point:)";
      blocks.push({ type: "text", text });
      blocks.push({ type: "image", source: { type: "base64", media_type: "image/png", data: drawing[1] } });
      text = "";
    }
  }
  if (board) text += "\n\n" + describeBoard(board, turns, blocks);
  blocks.push({ type: "text", text: text + "\n\n" + instruction });
  return blocks;
}

// The board as the teacher needs it to sketch: what is on it, its size, and the
// parts the chat panel and toolbar cover. May add the board's image to `blocks`.
function describeBoard(board, turns, blocks) {
  const w = Math.round(Number(board.width)) || 0;
  const h = Math.round(Number(board.height)) || 0;
  let text = `The shared whiteboard is ${w} x ${h} pixels.`;
  const covered = Array.isArray(board.covered) ? board.covered : [];
  const areas = covered
    .filter((r) => Array.isArray(r) && r.length === 4 && r.every((v) => typeof v === "number"))
    .map(([l, t, r, b]) => `x ${l.toFixed(2)}-${r.toFixed(2)}, y ${t.toFixed(2)}-${b.toFixed(2)}`);
  if (areas.length) text += ` These areas are covered by the chat panel and toolbar, so never sketch there: ${areas.join("; ")}.`;
  const image = typeof board.image === "string" && DRAWING.exec(board.image);
  const latest = turns[turns.length - 1];
  if (latest && latest.image) {
    text += " The student's latest drawing above is the whole board right now. Your own sketches on it are blue.";
  } else if (image) {
    blocks.push({ type: "text", text: text + " Here is the whole board right now; your own sketches on it are blue:" });
    blocks.push({ type: "image", source: { type: "base64", media_type: "image/png", data: image[1] } });
    text = "";
  } else {
    text += " It is empty.";
  }
  return text;
}

async function handleMessage(history, message, image, board) {
  const turns = [...history, { role: "user", text: message, image }];

  // Step 1: is the question precise enough?
  const check = await runClaude(
    transcript(turns, "Judge the student's latest message."),
    readPrompt("check.md"),
    ["--json-schema", CHECK_SCHEMA]
  );
  const verdict = check.structured_output;
  if (!verdict) throw new Error("The check step returned no verdict");
  if (!verdict.precise) return { reply: verdict.questions, clarifying: true };

  // Step 2: answer it.
  const answer = await runClaude(
    transcript(turns, "Reply to the student's latest message.", board),
    teacherPrompt(),
    ["--json-schema", ANSWER_SCHEMA]
  );
  const out = answer.structured_output;
  if (!out) return { reply: answer.result, sketch: [], clarifying: false };
  return { reply: out.reply, sketch: cleanSketch(out.sketch), clarifying: false };
}

// Keeps only well-formed shapes, with positions clamped to the board.
function cleanSketch(sketch) {
  if (!Array.isArray(sketch)) return [];
  const f = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  return sketch
    .filter((s) => s && ["box", "circle", "line", "arrow", "text"].includes(s.shape))
    .filter((s) => s.shape !== "text" || String(s.label || "").trim())
    .slice(0, 20)
    .map((s) => ({ shape: s.shape, x1: f(s.x1), y1: f(s.y1), x2: f(s.x2), y2: f(s.y2), label: String(s.label || "").slice(0, 80) }));
}

// Looks at a drawing the student hasn't sent yet. Returns a short nudge, or "".
async function watchDrawing(history, image, draft, previous) {
  const turns = [...history, { role: "user", text: draft, image }];
  const instruction =
    "The student's latest message is a draft they are still working on and haven't sent." +
    (previous ? ` Your previous comment on this drawing was: "${previous}"` : "") +
    "\n\nDecide whether to comment on the drawing now.";
  const result = await runClaude(transcript(turns, instruction), readPrompt("watch.md"), [
    "--json-schema", WATCH_SCHEMA,
  ]);
  const out = result.structured_output || {};
  const fraction = (v) => (typeof v === "number" && v >= 0 && v <= 1 ? v : null);
  return { comment: (out.comment || "").trim(), x: fraction(out.x), y: fraction(out.y) };
}

// Reads a JSON request body, then sends the JSON that `handle` returns.
function jsonRoute(req, res, handle) {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", async () => {
    res.setHeader("Content-Type", "application/json");
    try {
      const result = await handle(JSON.parse(body || "{}"));
      if (result.status) res.writeHead(result.status);
      res.end(JSON.stringify(result.body));
    } catch (e) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: e.message }));
    }
  });
}

// Live reload: open pages listen on /reload and refresh when one of these files
// changes. Changes to this file are handled by `node --watch`, which restarts it.
const RELOAD_ON = new Set(["index.html", "check.md", "prompt.md", "feedback.md", "watch.md"]);
const pages = new Set();
let reloadTimer;
fs.watch(__dirname, (_event, file) => {
  if (!RELOAD_ON.has(file)) return;
  clearTimeout(reloadTimer); // one save can fire several events
  reloadTimer = setTimeout(() => pages.forEach((page) => page.write("data: reload\n\n")), 100);
});

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/reload") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
    res.write("retry: 500\n\n");
    pages.add(res);
    return req.on("close", () => pages.delete(res));
  }

  if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return fs.createReadStream(path.join(__dirname, "index.html")).pipe(res);
  }

  if (req.method === "POST" && req.url === "/api/chat") {
    return jsonRoute(req, res, async ({ message = "", image, history = [], board }) => {
      const hasImage = typeof image === "string" && DRAWING.test(image);
      if (typeof message !== "string" || !(message.trim() || hasImage) || !Array.isArray(history)) {
        return { status: 400, body: { error: "message (string) or image, and history (array), are required" } };
      }
      const view = board && typeof board === "object" ? board : undefined;
      return { body: await handleMessage(history, message, hasImage ? image : undefined, view) };
    });
  }

  if (req.method === "POST" && req.url === "/api/watch") {
    return jsonRoute(req, res, async ({ image, draft = "", previous = "", history = [] }) => {
      if (typeof image !== "string" || !DRAWING.test(image) || !Array.isArray(history)) {
        return { status: 400, body: { error: "image (PNG data URL) and history (array) are required" } };
      }
      return { body: await watchDrawing(history, image, String(draft), String(previous)) };
    });
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(PORT, HOST, () => {
  console.log(`Chat running at http://localhost:${PORT}`);
});
