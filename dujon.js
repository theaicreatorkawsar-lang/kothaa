"use strict";
// দুজন — শুধু দুজনের প্রাইভেট চ্যাট, Kothaa সার্ভারের ভিতরে /dujon পথে।
// PIN-এর scrypt hash রাখা আছে, আসল PIN কোডে নেই।
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");

const PIN_SALT = "a6e10eca5279bf98530c19798d5f90d6";
const PIN_HASH = "f5f6ecf12f89396c99792407d6afe5af8423fa18d23d001e3b2fab5089d5576cea67758dfe266e36bcd41699060038e55b33b42c808e0565195a0ac4361ffb0a";
const SECRET = process.env.SECRET || PIN_HASH;
const ROLES = ["kawsar", "wife"];
const html = fs.readFileSync(path.join(__dirname, "dujon.html"));
const swJs = `const C="dujon-v1";self.addEventListener("install",e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(["/dujon"])).then(()=>self.skipWaiting()))});self.addEventListener("activate",e=>e.waitUntil(self.clients.claim()));self.addEventListener("fetch",e=>{const u=new URL(e.request.url);if(u.pathname.includes("/api/"))return;e.respondWith(fetch(e.request).then(r=>{const c=r.clone();caches.open(C).then(x=>x.put(e.request,c));return r}).catch(()=>caches.match(e.request)))})`;
const manifest = JSON.stringify({
  name: "দুজন — আমাদের চ্যাট", short_name: "দুজন", start_url: "/dujon", scope: "/dujon/", display: "standalone",
  background_color: "#ece5dd", theme_color: "#0f5132",
  icons: [{ src: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>💚</text></svg>", sizes: "any", type: "image/svg+xml" }]
});

let seq = 0;
const messages = [];
const byId = new Map();
const presence = { kawsar: 0, wife: 0 };
const attempts = new Map();

function pinOk(pin) {
  if (typeof pin !== "string" || pin.length > 64) return false;
  const h = crypto.scryptSync(pin, Buffer.from(PIN_SALT, "hex"), 64, { N: 4096, r: 8, p: 1 });
  return crypto.timingSafeEqual(h, Buffer.from(PIN_HASH, "hex"));
}
function tokenFor(role) {
  return role + "." + crypto.createHmac("sha256", SECRET).update("dujon:" + role).digest("hex").slice(0, 40);
}
function roleFromReq(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  for (const role of ROLES) {
    const expected = tokenFor(role);
    if (token.length === expected.length &&
        crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))) return role;
  }
  return null;
}

module.exports = function attachDujon(app) {
  const json = express.json({ limit: "20kb" });
  app.get(["/dujon", "/dujon/"], (req, res) => {
    res.set({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "X-Robots-Tag": "noindex" });
    res.send(html);
  });
  app.get("/dujon/sw.js", (req, res) => {
    res.set({ "Content-Type": "application/javascript", "Cache-Control": "no-cache", "Service-Worker-Allowed": "/dujon/" });
    res.send(swJs);
  });
  app.get("/dujon/manifest.webmanifest", (req, res) => {
    res.set("Content-Type", "application/manifest+json");
    res.send(manifest);
  });
  app.post("/dujon/api/login", json, (req, res) => {
    const ip = req.ip || "?";
    const att = attempts.get(ip) || { count: 0, until: 0 };
    if (Date.now() < att.until) return res.status(429).json({ error: "too many tries" });
    const { role, pin } = req.body || {};
    if (!ROLES.includes(role) || !pinOk(pin)) {
      att.count++; if (att.count >= 8) { att.until = Date.now() + 10 * 60 * 1000; att.count = 0; }
      attempts.set(ip, att);
      return res.status(401).json({ error: "wrong pin" });
    }
    attempts.delete(ip);
    presence[role] = Date.now();
    res.json({ token: tokenFor(role) });
  });
  app.use("/dujon/api", (req, res, next) => {
    const role = roleFromReq(req);
    if (!role) return res.status(401).json({ error: "login needed" });
    req.dujonRole = role;
    presence[role] = Date.now();
    next();
  });
  app.post("/dujon/api/send", json, (req, res) => {
    const text = String((req.body || {}).text || "").trim().slice(0, 2000);
    const id = String((req.body || {}).id || "").slice(0, 64);
    if (!text || !id) return res.status(400).json({ error: "empty" });
    let msg = byId.get(id);
    if (!msg) {
      msg = { seq: ++seq, id, from: req.dujonRole, text, ts: Number(req.body.ts) || Date.now(), seenBy: new Set() };
      messages.push(msg); byId.set(id, msg);
      while (messages.length > 1000) { const old = messages.shift(); byId.delete(old.id); }
    }
    res.json({ seq: msg.seq });
  });
  app.get("/dujon/api/poll", (req, res) => {
    const since = Number(req.query.since) || 0;
    const ack = String(req.query.ack || "").split(",").filter(Boolean).slice(0, 50);
    for (const id of ack) {
      const m = byId.get(id);
      if (m && m.from !== req.dujonRole) m.seenBy.add(req.dujonRole);
    }
    res.set("Cache-Control", "no-store");
    res.json({
      messages: messages.filter(m => m.seq > since)
        .map(m => ({ seq: m.seq, id: m.id, from: m.from, text: m.text, ts: m.ts })),
      seen: messages.filter(m => m.from === req.dujonRole && m.seenBy.size > 0).map(m => m.id),
      presence
    });
  });
};
