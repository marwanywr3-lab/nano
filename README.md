# nona · نونا ☁️

A friendly, 100% client-side startup builder (PWA). No server, no build step.
Four stages: naming → visual identity → lean business plan → live website, exported as a ZIP.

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

**Publish site** (stage 4) creates a link such as `https://nona.marwanbarbood.com/s.html#…`.
The compressed page lives inside the link itself, so nothing is uploaded or stored.

- Links are long, are a snapshot, and cannot be revoked.
- `s.html` shows the page in a sandbox with a notice that a user made it. Forms cannot send data.
- Anyone can craft such a link, so keep the notice in place.
- To use another address, change `publishUrl` in `app.js` and the `CNAME` file.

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
