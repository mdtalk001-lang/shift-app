# Shift — Minimal Dark Time & Pay Tracker

A minimal, ad-free, dark-theme Progressive Web App (PWA) for tracking work shifts, breaks, overtime, and pay for **Dr. Jad** ($35/hr, no breaks by default) and **Sante Alliance Health Medical Clinic** ($23/hr, 1h break with 30m paid by default).

- Saves locally on your iPhone (`localStorage`) so it works offline instantly.
- Optionally syncs **live** to a Google Sheet in your Google Drive whenever you add, edit, or delete a shift.

---

## 1. Put the App on Your iPhone Home Screen (Free, ~1 minute)

Because iOS Safari requires HTTPS (not a raw local file) to install a Home Screen app with permanent offline storage, host this folder for free in seconds:

### Option A: Netlify Drop (Fastest — no coding or Git needed)
1. Go to [app.netlify.com/drop](https://app.netlify.com/drop) on your Mac (free account).
2. Drag and drop this entire `shift app` folder onto the page.
3. Open the generated `https://....netlify.app` link in **Safari** on your iPhone.
4. Tap the **Share** button (square with up arrow) → **Add to Home Screen** → **Add**.

### Option B: GitHub Pages
1. Push this folder to a GitHub repository.
2. Go to **Settings → Pages**, set Source to your `main` branch (`/root`), and save.
3. Open your `https://<username>.github.io/<repo>/` URL in **Safari** on your iPhone → **Share → Add to Home Screen**.

---

## 2. Connect Live Google Sheets Sync (~2 minutes)

1. Open [Google Sheets](https://sheets.google.com) and create a new spreadsheet (e.g., **Shift Tracker**).
2. In the top menu, click **Extensions → Apps Script**.
3. Delete the placeholder code in `Code.gs` and paste the entire contents of `google-apps-script.gs` (or tap **Copy Apps Script Code** inside the app's Settings tab).
4. Click **Save** (floppy disk icon).
5. Click **Deploy → New deployment**:
   - Click the gear icon next to *Select type* → choose **Web app**.
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
   - Click **Deploy** and authorize permissions when prompted.
6. Copy the **Web app URL** (`https://script.google.com/macros/s/.../exec`).
7. Open your **Shift** app → **Settings → Google Sheets Live Sync** → paste the URL → tap **Save & Sync Now**.

From now on, every shift you add, edit, or delete updates your Google Sheet automatically in real time! If you ever edit a shift directly inside Google Sheets, tap **Pull from Sheet** in Settings to bring it back to your iPhone.
