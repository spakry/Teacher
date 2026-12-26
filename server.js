// Local server that serves the chat UI and forwards messages to Claude Code.
// It runs the `claude` CLI, so replies use whatever account Claude Code is
// logged in to on this machine. No API key is needed.
//
//   node --watch server.js        then open http://localhost:3000
//
// Each message goes through two steps:
//   1. Check (check.md): is the question precise? If not, reply with clarifying questions.
//   2. Answer (prompt.md + feedback.md): only runs once the question is precise.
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

const readPrompt = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");

// The teacher's instructions: prompt.md plus the feedback on past replies.
function teacherPrompt() {
  return readPrompt("prompt.md") +
    "\n\nBelow is feedback on past replies. Do not repeat these mistakes. Apply the lesson behind " +
    "each one to any topic, and do not reuse the examples in it.\n\n<feedback>\n" +
    readPrompt("feedback.md") + "\n</feedback>";
}

// Runs one `claude -p` call and returns its parsed JSON result.
function runClaude(input, systemPrompt, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const args = [
      "-p",
      "--output-format", "json",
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
      try {
        data = JSON.parse(out);
      } catch {
        return reject(new Error(err.trim() || out.trim() || "claude exited with code " + code));
      }
      if (data.is_error) return reject(new Error(data.result || "Claude returned an error"));
      resolve(data);
    });
    child.stdin.end(input); // prompt goes in on stdin
  });
}

// Turns the chat history into a plain transcript for Claude to read.
function transcript(history, message) {
  const lines = history.map((m) => `${m.role === "user" ? "Student" : "Teacher"}: ${m.text}`);
  lines.push(`Student: ${message}`);
  return "Conversation so far:\n\n" + lines.join("\n\n");
}

async function handleMessage(history, message) {
  const convo = transcript(history, message);

  // Step 1: is the question precise enough?
  const check = await runClaude(
    convo + "\n\nJudge the student's latest message.",
    readPrompt("check.md"),
    ["--json-schema", CHECK_SCHEMA]
  );
  const verdict = check.structured_output;
  if (!verdict) throw new Error("The check step returned no verdict");
  if (!verdict.precise) return { reply: verdict.questions, clarifying: true };

  // Step 2: answer it.
  const answer = await runClaude(
    convo + "\n\nReply to the student's latest message.",
    teacherPrompt()
  );
  return { reply: answer.result, clarifying: false };
}

// Live reload: open pages listen on /reload and refresh when one of these files
// changes. Changes to this file are handled by `node --watch`, which restarts it.
const RELOAD_ON = new Set(["index.html", "check.md", "prompt.md", "feedback.md"]);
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
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", async () => {
      res.setHeader("Content-Type", "application/json");
      try {
        const { message, history = [] } = JSON.parse(body || "{}");
        if (!message || typeof message !== "string" || !Array.isArray(history)) {
          res.writeHead(400);
          return res.end(JSON.stringify({ error: "message (string) and history (array) are required" }));
        }
        res.end(JSON.stringify(await handleMessage(history, message)));
      } catch (e) {
        res.writeHead(500);
        res.end(JSON.stringify({ error: e.message }));
      }
    });
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(PORT, HOST, () => {
  console.log(`Chat running at http://localhost:${PORT}`);
});
