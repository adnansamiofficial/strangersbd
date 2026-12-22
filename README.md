# strangersbd

## Run on your PC
    npm install
    PORT=3001 ADMIN_PASSWORD=yourpassword npm start
Open http://localhost:3001  (admin panel: /admin)

## Put it online (free)
1. Put this folder in a PRIVATE GitHub repo (node_modules and data.json are ignored by .gitignore).
2. Make a free Postgres database (for example on Neon or Supabase) and copy its connection string.
   Without it, bans and friends are lost every time the free host restarts.
3. Render.com -> New -> Web Service -> pick the repo.
   Build command: npm install     Start command: npm start     Region: Singapore
   Environment variables:
     ADMIN_PASSWORD  = a strong password
     DATABASE_URL    = the Postgres connection string
     (optional) TURNSTILE_SITE_KEY and TURNSTILE_SECRET = Cloudflare Turnstile keys
4. Keep it awake: make a free monitor on UptimeRobot that opens https://YOUR-SITE/healthz every 5 minutes.
5. Domain: buy strangersbd.xyz, then in Render -> your service -> Settings -> Custom Domains -> add it.
   Add the DNS records Render shows you at your domain registrar. HTTPS is automatic.

Chats that are open during a restart will drop. Everything else (bans, appeals, friends) stays in Postgres.
