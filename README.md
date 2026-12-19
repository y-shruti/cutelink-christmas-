# 🎄 CuteLink Christmas & New Year Maker — Premium Edition

A complete, working web app for creating interactive 6-page Christmas & New Year digital surprise cards, unlocking them with **Razorpay**, and sharing them with a **private link** that only exists after the payment has been verified on the server.

- **10 unique templates × 6 pages = 60 pages**, each template with its own palette, fonts, ambient effects, layouts and surprise
- **Real canvas scratch cards** (touch + mouse + pen), 6 textures: gold metallic, silver glitter, rainbow, candy-cane Christmas, pink glitter, confetti — auto-reveal when ~55% is actually scratched, then confetti / hearts / fireworks
- 3D gift box, opening envelopes, typewriter letters, unrolling scroll, live New Year countdown, animated counters, naughty-or-nice list, gift sack, wish-upon-a-star, press-and-hold cocoa, clinking glasses, wish lanterns, timeline, flip-card snowflakes, tap-to-launch fireworks, ball drop, candle wish…
- Snow, stars, hearts, sparkles, bokeh, floating decorations and confetti on one lightweight canvas (paused when the tab is hidden; respects **prefers-reduced-motion**)
- **Background music** synthesized in the browser (Web Audio) — 6 public-domain carols, nothing to download, with play/pause
- Personalisation: names, every heading/message/list, letters, multiple photos per gallery (client-side resized), music — with **live preview**
- Full preview → **Unlock** → Razorpay → server verification → publish → share (Copy, WhatsApp, native Share, Open)
- **Zero npm dependencies** — plain Node 18+ server, vanilla JS (ES modules) frontend

---

## 1. Project structure

```
├── server/
│   ├── index.js        HTTP server, API routes, static files, payment verification & publishing
│   ├── config.js       Environment config (+ tiny .env loader)
│   ├── db.js           Storage adapters: Supabase (production) / local JSON (development)
│   ├── razorpay.js     Razorpay REST client + HMAC signature checks
│   └── templates.js    Allow-list of template ids
├── public/
│   ├── index.html      Maker app (landing → templates → editor → preview → unlock → success)
│   ├── card.html       Public card viewer  (/c/<share-token>)
│   ├── demo.html       Public sample of any template (/demo.html?t=golden-new-year)
│   ├── css/app.css     Maker UI (premium light theme)
│   ├── css/card.css    Card engine: 10 themes + all page components
│   └── js/
│       ├── templates.js    The 10 templates and their 6-page stories
│       ├── components.js   Page components + editable field definitions
│       ├── card-runtime.js Mounts a card (all pages or one page for live preview)
│       ├── scratch.js      Canvas scratch card engine
│       ├── effects.js      Particle engine (snow, stars, hearts, confetti, fireworks…)
│       ├── music.js        Web Audio music player
│       ├── protect.js      Basic content protection for shared cards
│       ├── maker.js        Creation flow (router, editor, payment, sharing)
│       ├── viewer.js       Public viewer bootstrap
│       ├── api.js, images.js, dom.js
├── supabase/schema.sql Tables, constraints, RLS lockdown, private storage bucket
├── scripts/api-test.js End-to-end API test with a mock Razorpay (npm test)
├── .env.example
└── package.json
```

## 2. The 10 templates

| # | Template | Look | 6-page story |
|---|----------|------|--------------|
| 1 | Christmas Wonderland | Red, green & gold · Great Vibes | Welcome (animated tree + fairy lights) → Ornament wishes → Polaroid memories → Envelope letter → 3D gift → **gold scratch "Reveal a Gift"** → Confetti finale |
| 2 | Snowy Christmas | Snow white & ice blue · Sacramento | Snow globe → Flip-snowflake reasons → Frosted photo slider → **silver glitter "Scratch Your Christmas Wish"** → Typewriter letter → Shake-the-globe finale |
| 3 | Santa's Surprise | Candy-cane red · Fredoka/Pacifico | Bouncing Santa → Naughty-or-Nice checklist (NICE stamp) → Santa's sack of gifts → Shuffle photo stack → **candy-cane "Lucky Scratch Card"** → Flying sleigh |
| 4 | Magical Winter Night | Midnight blue & silver · Cinzel | Moon + aurora → Wish upon a star → Constellation of photos → **silver "Secret Message"** → Unrolling scroll letter → Shooting stars |
| 5 | Cozy Christmas | Beige & warm brown · Playfair | Fireplace → Recipe card → Taped scrapbook → Press-and-hold cocoa → Kraft typewriter letter → Candle wish |
| 6 | Golden New Year | Black & luxury gold · Cinzel | **Live countdown** → Goodbye {last year} counters → Gold-framed memories → Letter for {new year} → **gold "New Year Fortune" + fireworks** → Happy New Year |
| 7 | Midnight Celebration | Purple & pink · Pacifico | Clock striking midnight → Resolutions → Photo-booth strip → Clink the glasses → **rainbow "Lucky Midnight Scratch"** → Ball drop |
| 8 | Fireworks Wishes | Night sky + neon · Fredoka | Tap-to-launch fireworks → Wish lanterns → Film-strip reel → **rainbow "Secret Message" + fireworks** → Glowing letter → Fireworks show |
| 9 | A Year With You | Romantic purple & pink · Dancing Script | Beating heart → Month-by-month timeline → Heart photo collage → **pink glitter "Secret Love Message"** → Love envelope → Hearts finale |
| 10 | My Best Year | Sunrise peach & coral · Playfair | Rising sun → Top-5 moments → Mosaic highlight reel → **confetti "New Year Fortune Card"** → Notebook letter → Sunrise finale |

Years update automatically: in December 2026 cards say "Goodbye 2026 / Happy New Year 2027"; next year they roll forward.

---

## 3. Run it locally (5 minutes)

Requirements: **Node.js 18.17+** (no `npm install` needed — there are no dependencies).

```bash
cp .env.example .env          # then edit values
npm start                     # → http://localhost:3000
```

- If `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` are empty, the server uses a **local JSON file + disk uploads** in `./data` (development only).
- Put your Razorpay **test** keys (`rzp_test_…`) in `.env` to try real test payments. Without keys the unlock screen explains that payments aren't configured — it never fakes a payment.
- Run the automated API/security test: `npm test` (28 checks: forged signatures, wrong order, wrong amount, payment reuse, pending → reconcile, webhooks, edit-locking, privacy of the public view).

## 4. Supabase setup

1. Create a project at supabase.com.
2. **SQL Editor →** paste and run `supabase/schema.sql`. It creates `cards` and `payments`, constraints (a card can't be `published` unless `paid` with a `payment_id` and `share_token`; one payment id can unlock only one card), enables **RLS with no public policies**, and creates the **private** `card-photos` storage bucket.
3. **Project Settings → API**: copy the Project URL into `SUPABASE_URL` and the **service_role** key into `SUPABASE_SERVICE_ROLE_KEY`.

> The service-role key lives only on the server. The browser never talks to Supabase; every read/write goes through the API, which enforces ownership and payment status.

## 5. Razorpay setup

1. **Dashboard → Account & Settings → API Keys** → generate keys → `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`.
2. **Account & Settings → Payment capture**: turn on automatic capture (recommended). The server also captures `authorized` payments itself if needed.
3. **Webhooks → Add new webhook**
   - URL: `https://YOUR-DOMAIN/api/webhooks/razorpay`
   - Secret: any strong string → `RAZORPAY_WEBHOOK_SECRET`
   - Events: `payment.captured`, `order.paid`, `payment.failed`
4. Test with **test mode** keys (e.g. UPI id `success@razorpay`, or Razorpay's test cards), then switch to live keys.

### How payment verification works

```
Unlock → POST /api/cards/:id/order        server creates a Razorpay order bound to this card (amount from CARD_PRICE_PAISE)
       → Razorpay Checkout (UPI, GPay, PhonePe, cards, netbanking, wallets)
       → POST /api/cards/:id/verify       server checks:
            1. order id == the order stored for this card
            2. HMAC-SHA256(order_id|payment_id, KEY_SECRET) == signature   (constant-time compare)
            3. fetches the payment from Razorpay's API: same order, exact amount & currency, status
            4. authorized → capture; captured → publish; created/pending → "pending"; failed → "failed"
       → publish = atomic update "WHERE publication_status = 'draft'" + unique payment_id
                   → generates the unguessable share token → share URL returned
Pending → the page polls /status, which reconciles directly with Razorpay; the webhook also publishes.
```

Frontend "success" alone never unlocks anything. Duplicate callbacks/webhooks are idempotent (same link). The secret key is never sent to the browser.

## 6. Deploy (Render — same as your Birthday Maker)

1. Push this folder to a GitHub repo (keep `.env` out of git).
2. Render → **New → Web Service** → connect the repo.
   - Runtime: **Node** · Build command: `npm install` (does nothing, no deps) · Start command: `npm start`
3. **Environment** → add every variable from `.env.example` with real values. Set `PUBLIC_BASE_URL` to your final URL (e.g. `https://xmas.cutelink.in`).
4. Deploy, then add the Razorpay webhook URL pointing at the deployed domain.
5. Optional: **Settings → Custom Domain**.

> On Render (and most hosts) the local disk is wiped on every deploy — always use Supabase in production.

Other hosts (Railway, a VPS with `pm2 start server/index.js`, etc.) work the same way: Node 18+, `npm start`, env vars. Put it behind HTTPS.

## 7. Security & privacy notes

- **Drafts**: creating a card returns a random 256-bit edit token, stored in the creator's browser; only its SHA-256 hash is in the database. Without the token a draft can't be read or edited (the API answers 404).
- **Before payment**: no share token exists, so no public URL can exist. The public API only serves rows that are `published`.
- **After payment**: the card is locked (no further edits) and readable only via `/c/<16-char random token>`. The public response contains only names, template, music, text and photo ids — no card id, tokens, payment ids or timestamps.
- **Photos**: type-checked by magic bytes, resized in the browser before upload, stored in a private bucket and streamed through the server only for the owner (draft) or the share link (published).
- All user text is inserted with DOM text nodes (never `innerHTML`), so card content can't inject scripts.
- Basic rate limiting on card creation, uploads, orders and verification.

### Content protection — what it does and doesn't do

Shared cards disable the right-click menu, text selection/copying, image dragging, Ctrl/Cmd+S/P/U and printing; they blur when the window loses focus and show a "This surprise is private" overlay when a capture shortcut (PrintScreen, macOS/Windows snipping keys) is detected. **No website can fully prevent screenshots or screen recording** — phone screenshots and external cameras can't be detected by browsers. The app never claims otherwise.

## 8. Changing price, templates and text

- Price: `CARD_PRICE_PAISE` (e.g. `9900` = ₹99). The server is the source of truth; the UI reads it from `/api/config`.
- Template copy, page order, effects, fonts and colours: `public/js/templates.js` (+ the theme block in `public/css/card.css`).
- Page behaviour: `public/js/components.js`. Editable fields per page type are in `FIELDS` at the top of that file.
- Adding a template: add it to `public/js/templates.js`, `server/templates.js` and the `check` list in `supabase/schema.sql`.

## 9. Housekeeping (optional)

Delete abandoned unpaid drafts older than 30 days (run occasionally in the SQL editor; remove their photos from the bucket too):

```sql
delete from public.cards
where publication_status = 'draft' and payment_status in ('unpaid','created','failed')
  and updated_at < now() - interval '30 days';
```
