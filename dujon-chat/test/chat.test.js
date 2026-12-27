"use strict";
const { spawn } = require("child_process");
const assert = require("assert");
const PORT = 3457, BASE = `http://127.0.0.1:${PORT}`;
const srv = spawn("node", ["server.js"], { env: { ...process.env, PORT, CHAT_PIN: "testpin9" }, cwd: __dirname + "/.." });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function call(path, body, token) {
  const r = await fetch(BASE + path, { method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
(async () => {
  try {
    await sleep(600);
    const page = await fetch(BASE + "/");
    assert.strictEqual(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes("দুজন"), "page has title");
    console.log("page bytes:", Buffer.byteLength(html));

    let r = await call("/api/login", { role: "kawsar", pin: "wrong" });
    assert.strictEqual(r.status, 401, "wrong pin rejected");

    r = await call("/api/login", { role: "kawsar", pin: "testpin9" });
    assert.strictEqual(r.status, 200); const kToken = r.data.token;
    r = await call("/api/login", { role: "wife", pin: "testpin9" });
    assert.strictEqual(r.status, 200); const wToken = r.data.token;

    r = await call("/api/send", { id: "m1", text: "আসসালামু আলাইকুম ❤️", ts: Date.now() }, kToken);
    assert.strictEqual(r.status, 200); assert.strictEqual(r.data.seq, 1);
    // duplicate resend (offline retry) must not duplicate
    r = await call("/api/send", { id: "m1", text: "আসসালামু আলাইকুম ❤️", ts: Date.now() }, kToken);
    assert.strictEqual(r.data.seq, 1, "dedupe works");

    r = await call("/api/poll?since=0", null, wToken);
    assert.strictEqual(r.data.messages.length, 1);
    assert.strictEqual(r.data.messages[0].from, "kawsar");
    assert.ok(r.data.presence.kawsar > 0, "presence tracked");

    // wife acks -> kawsar sees seen
    await call("/api/poll?since=1&ack=m1", null, wToken);
    r = await call("/api/poll?since=1", null, kToken);
    assert.deepStrictEqual(r.data.seen, ["m1"], "seen ack works");

    r = await call("/api/send", { id: "m2", text: "ওয়ালাইকুম আসসালাম", ts: Date.now() }, wToken);
    assert.strictEqual(r.data.seq, 2);
    r = await call("/api/poll?since=1", null, kToken);
    assert.strictEqual(r.data.messages.length, 1);
    assert.strictEqual(r.data.messages[0].from, "wife");

    r = await call("/api/poll?since=0", null, "bad.token");
    assert.strictEqual(r.status, 401, "bad token rejected");

    console.log("ALL TESTS PASSED");
  } finally { srv.kill(); }
})().catch(e => { console.error(e); srv.kill(); process.exit(1); });
