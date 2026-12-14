# nona · نونا ☁️

A friendly, 100% client-side AI chat that builds small web apps (PWA). No server, no build step.
Chat, ask for an app, try it, refine it, publish it as a link or download it as a ZIP.

## Publish on GitHub Pages

1. Create a repository and upload **all files in this folder** to its root.
2. Open **Settings → Pages**.
3. Under **Build and deployment**, choose **Deploy from a branch**, then `main` and `/ (root)`. Save.
4. After a minute the site is live at `https://<username>.github.io/<repo>/`.

HTTPS is required for installation and offline use; GitHub Pages provides it.

## Custom domain (CNAME)

1. In **Settings → Pages → Custom domain**, enter your domain (e.g. `nona.example.com`) and save.
   GitHub creates a `CNAME` file containing that domain in the repository.
2. At your DNS provider:
   - Subdomain: add a `CNAME` record pointing `nona` to `<username>.github.io`.
   - Apex domain: add `A` records `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`.
3. When the DNS check passes, tick **Enforce HTTPS**.

A custom domain also isolates nona's storage (including the API key) from other sites
under the same `username.github.io` address.

## Publishing a user's site

**Publish** creates a link such as `https://nano.marwanbarbood.com/s.html#…`.
The compressed app lives inside the link itself, so nothing is uploaded or stored.

- Links are long, are a snapshot, and cannot be revoked.
- `s.html` shows the page in a sandbox with a notice that a user made it. Forms cannot send data.
- Anyone can craft such a link, so keep the notice in place.
- To use another address, change `publishUrl` in `app.js` and the `CNAME` file.

## Server with shared keys (optional)

`server/worker.js` is a Cloudflare Worker that keeps both engine keys out of the browser.

1. Cloudflare → **Workers & Pages** → create a Worker, replace its code with `server/worker.js`, deploy.
2. In the Worker, **Settings → Variables and Secrets**, add the secrets `GOOGLE_API_KEY` and `CLAUDE_API_KEY`. Add `ACCESS_CODE` only if you want visitors to need a code.
3. Optional daily cap: bind a KV namespace as `USAGE` and set `DAILY_LIMIT`.
4. Put the Worker address in `CONFIG.serverUrl` in `app.js`.

Engines: nona saver = Google models, nona pro = Claude Haiku 5.5, nona max = Claude Sonnet 5.5.
Without `ACCESS_CODE`, anyone who finds the site can spend your credit: bind `USAGE` for the daily cap and turn off auto-reload.

## Install as an app

- **Android / desktop (Chrome, Edge):** press **Install App** in the header.
- **iPhone / iPad (Safari):** Share → **Add to Home Screen** → Add.

## The engine key

Open **Settings** in the app, paste your **nona Engine API Key**, press **Test Connection**, then **Save**.
The key is a Google AI Studio API key (https://aistudio.google.com/apikey).
Never commit a key to the repository.

## Daily quota and owner mode

- 50,000 tokens per 24 hours per key, shown only as a percentage. Change `dailyTokens` in `app.js`.
- Owner mode removes the limit. To change the passcode, hash your new one and put it in
  `CONFIG.ownerHash` in `app.js`:

  ```bash
  printf 'your-new-passcode' | sha256sum
  ```

**This is a convenience limit, not security.** Everything runs in the browser, so a technical user
can reset the quota, bypass owner mode, or see which API is called. To protect a shared key or
enforce real limits you need a server.

## Updating

After changing any file, bump `VERSION` in `sw.js` so installed apps pick up the new version
(it appears after the app is reopened).

## Test locally

```bash
python3 -m http.server 8080
```

Then open http://localhost:8080.

## Third-party

`jszip.min.js` — [JSZip](https://stuk.github.io/jszip/) 3.10.1, MIT / GPLv3.
