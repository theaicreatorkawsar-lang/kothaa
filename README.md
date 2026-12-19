# Kothaa: anonymous stranger chat

Text chat with gender choice, EN/BN, dark/light, report/block/next, and a password-protected admin panel.

## 1. Run locally
```
npm install
cp .env.example .env     # then edit ADMIN_PASSWORD and SECRET
npm start
```
Site: http://localhost:3000   Admin: http://localhost:3000/admin
Test with two browser tabs (use one as boy->girl, the other as girl->boy).

## 2. Deploy (easiest: VPS, ~$5/month)
1. Create an Ubuntu VPS (DigitalOcean, Hetzner, Vultr). Point your domain (A record) to its IP. Cloudflare in front is recommended (free SSL + DDoS protection).
2. Install Node 20 and PM2:
   ```
   curl -fsSL https://deb.nodesource.com/setup_20.x | sudo bash -
   sudo apt install -y nodejs nginx && sudo npm i -g pm2
   ```
3. Upload this folder to /var/www/kothaa, then: `npm install --omit=dev`, create `.env`.
4. Start: `pm2 start server.js --name kothaa && pm2 save && pm2 startup`
5. Nginx site config (WebSocket support is required):
   ```
   server {
     listen 80; server_name yourdomain.com;
     location / {
       proxy_pass http://127.0.0.1:3000;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_set_header Host $host;
       proxy_set_header X-Real-IP $remote_addr;
     }
   }
   ```
6. HTTPS: `sudo apt install certbot python3-certbot-nginx && sudo certbot --nginx -d yourdomain.com`
   (If you use Cloudflare proxy, set SSL mode to Full.)

Alternative: Railway or Render. Connect a GitHub repo, set env vars, build `npm install`, start `npm start`. Add a persistent disk for data.json.

## 3. Before going live (important)
- Set a strong ADMIN_PASSWORD and a secret ADMIN_PATH (for example /manage-x7k2).
- Add Terms, Privacy and Rules pages. Keep the 18+ gate. Get a lawyer to check Bangladesh rules.
- Gender is self-declared. Reports plus auto-ban (3 different reporters) are included. Bans use a browser ID, which a user can reset; for stronger bans set BAN_BY_IP=1 (mobile carriers share IPs, so this can block innocent people).
- Chats are never saved. Only the last 15 messages of a reported chat are kept for review.
- One server handles thousands of users. For several servers you need the Socket.io Redis adapter.
- Back up data.json (reports, bans, stats).
