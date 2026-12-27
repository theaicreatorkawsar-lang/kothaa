"use strict";
// দুজন — শুধু দুজনের জন্য হালকা প্রাইভেট ওয়েব চ্যাট। কোনো ডিপেন্ডেন্সি নেই।
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const PIN = process.env.CHAT_PIN || "dujon1234";
const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const ROLES = ["kawsar", "wife"];

const indexHtml = fs.readFileSync(path.join(__dirname, "public", "index.html"));
const swJs = `const C="dujon-v1";self.addEventListener("install",e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(["/"])).then(()=>self.skipWaiting()))});self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));self.addEventListener("fetch",e=>{const u=new URL(e.request.url);if(u.pathname.startsWith("/api/"))return;e.respondWith(fetch(e.request).then(r=>{const c=r.clone();caches.open(C).then(x=>x.put(e.request,c));return r}).catch(()=>caches.match(e.request)))})`;
const manifest = JSON.stringify({
  name: "দুজন — আমাদের চ্যাট", short_name: "দুজন", start_url: "/", display: "standalone",
  background_color: "#ece5dd", theme_color: "#0f5132",
  icons: [{ src: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>💚</text></svg>", sizes: "any", type: "image/svg+xml" }]
});

// মেমরিতে মেসেজ (সার্ভার রিস্টার্ট হলে মুছে যায়; দুজনের ফোনে ইতিহাস থাকে,
// আর না-পৌঁছানো মেসেজ পাঠানোর ফোন থেকে আবার যায়)
let seq = 0;
const messages = []; // {seq,id,from,text,ts,seenBy:Set}
const byId = new Map();
const presence = { kawsar: 0, wife: 0 };
const loginAttempts = new Map(); // ip -> {count, until}

function tokenFor(role) {
  return role + "." + crypto.createHmac("sha256", SECRET).update(role + ":" + PIN).digest("hex").slice(0, 40);
}
function roleFromReq(req) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  for (const role of ROLES) {
    const expected = tokenFor(role);
    if (token.length === expected.length &&
        crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) return role;
  }
  return null;
}
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => { data += chunk; if (data.length > 20000) reject(new Error("too big")); });
    req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error("bad json")); } });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" });
      return res.end(indexHtml);
    }
    if (url.pathname === "/sw.js") {
      res.writeHead(200, { "Content-Type": "application/javascript", "Cache-Control": "no-cache" });
      return res.end(swJs);
    }
    if (url.pathname === "/manifest.webmanifest") {
      res.writeHead(200, { "Content-Type": "application/manifest+json" });
      return res.end(manifest);
    }
    if (url.pathname === "/health") return sendJson(res, 200, { ok: true });

    if (url.pathname === "/api/login" && req.method === "POST") {
      const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?";
      const att = loginAttempts.get(ip) || { count: 0, until: 0 };
      if (Date.now() < att.until) return sendJson(res, 429, { error: "too many tries" });
      const body = await readBody(req);
      const pinOk = typeof body.pin === "string" && body.pin.length === PIN.length &&
        crypto.timingSafeEqual(Buffer.from(body.pin), Buffer.from(PIN));
      if (!ROLES.includes(body.role) || !pinOk) {
        att.count++; if (att.count >= 8) { att.until = Date.now() + 10 * 60 * 1000; att.count = 0; }
        loginAttempts.set(ip, att);
        return sendJson(res, 401, { error: "wrong pin" });
      }
      loginAttempts.delete(ip);
      presence[body.role] = Date.now();
      return sendJson(res, 200, { token: tokenFor(body.role) });
    }

    const role = roleFromReq(req);
    if (!role) return sendJson(res, 401, { error: "login needed" });
    presence[role] = Date.now();

    if (url.pathname === "/api/send" && req.method === "POST") {
      const body = await readBody(req);
      const text = String(body.text || "").trim().slice(0, 2000);
      const id = String(body.id || "").slice(0, 64);
      if (!text || !id) return sendJson(res, 400, { error: "empty" });
      let msg = byId.get(id);
      if (!msg) {
        msg = { seq: ++seq, id, from: role, text, ts: Number(body.ts) || Date.now(), seenBy: new Set() };
        messages.push(msg); byId.set(id, msg);
        while (messages.length > 1000) { const old = messages.shift(); byId.delete(old.id); }
      }
      return sendJson(res, 200, { seq: msg.seq });
    }

    if (url.pathname === "/api/poll" && req.method === "GET") {
      const since = Number(url.searchParams.get("since")) || 0;
      const ack = (url.searchParams.get("ack") || "").split(",").filter(Boolean).slice(0, 50);
      for (const id of ack) {
        const m = byId.get(id);
        if (m && m.from !== role) m.seenBy.add(role);
      }
      const fresh = messages.filter(m => m.seq > since)
        .map(m => ({ seq: m.seq, id: m.id, from: m.from, text: m.text, ts: m.ts }));
      const seen = messages.filter(m => m.from === role && m.seenBy.size > 0).map(m => m.id);
      return sendJson(res, 200, { messages: fresh, seen, presence });
    }

    return sendJson(res, 404, { error: "not found" });
  } catch (e) {
    return sendJson(res, 400, { error: "bad request" });
  }
});

server.listen(PORT, () => console.log("dujon-chat listening on " + PORT));
