// Local server that serves the chat UI and forwards messages to Claude Code.
// It runs the `claude` CLI, so replies use whatever account Claude Code is
// logged in to on this machine. No API key is needed.
//
//   node server.js        then open http://localhost:3000

const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const PORT = process.env.PORT || 3000;
const HOST = "127.0.0.1"; // local only: anyone reaching this server spends your account

const SYSTEM_PROMPT =
  "You are a patient, friendly teacher. Explain things clearly, step by step, " +
  "and check the student's understanding. Keep answers concise unless asked for more.";

function askClaude(message, sessionId) {
  return new Promise((resolve, reject) => {
    const args = [
      "-p",
      "--output-format", "json",
      "--tools", "",               // chat only: no file, shell or web access
      "--append-system-prompt", SYSTEM_PROMPT,
    ];
    if (sessionId) args.push("--resume", sessionId);

    const child = spawn("claude", args, { cwd: __dirname });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => reject(new Error("Could not start `claude`: " + e.message)));
    child.on("close", (code) => {
      try {
        const data = JSON.parse(out);
        if (data.is_error) return reject(new Error(data.result || "Claude returned an error"));
        resolve({ reply: data.result, sessionId: data.session_id });
      } catch {
        reject(new Error(err.trim() || out.trim() || "claude exited with code " + code));
      }
    });
    child.stdin.end(message); // prompt goes in on stdin
  });
}

const server = http.createServer(async (req, res) => {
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
        const { message, sessionId } = JSON.parse(body || "{}");
        if (!message || typeof message !== "string") {
          res.writeHead(400);
          return res.end(JSON.stringify({ error: "message is required" }));
        }
        const result = await askClaude(message, sessionId);
        res.end(JSON.stringify(result));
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
