# My Assistant — GitHub Pages + Google Drive

A static, mobile-friendly personal task dashboard. It runs on GitHub Pages and stores synced data in the signed-in user's private Google Drive `appDataFolder`. No server, Supabase, or paid database is required.

## Features
- Create, edit, complete, delete, search, and filter tasks
- Due dates, priority, notes, and dashboard counts
- AI research prompt generator (copies a prompt for use in free ChatGPT; no AI API key)
- Google OAuth sign-in and Drive app-data sync
- JSON export/import backups
- Local browser cache for offline resilience

## Publish with GitHub Pages
1. Create a new public GitHub repository, e.g. `my-personal-assistant`.
2. Upload `index.html` and this `README.md` to the repository root.
3. In GitHub, open **Settings → Pages**. Under Build and deployment, choose **Deploy from a branch**, branch `main`, folder `/ (root)`, then Save.
4. Wait for GitHub to publish the site. Its URL will look like `https://YOUR-USERNAME.github.io/my-personal-assistant/`.

## Configure Google Drive
1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. In **APIs & Services → Library**, enable **Google Drive API**.
3. Configure the OAuth consent screen / Google Auth Platform. For a personal app, use External and add your own Google account as a test user if the app remains in Testing.
4. Create an OAuth client ID of type **Web application**.
5. Add your exact GitHub Pages origin as an **Authorized JavaScript origin**, e.g. `https://YOUR-USERNAME.github.io` (no repository path).
6. Copy the client ID (not a client secret).
7. Open your deployed site, click the gear, paste the client ID, and save. Then click **Connect Google Drive** and authorize.

The app requests only `https://www.googleapis.com/auth/drive.appdata`, which allows access to its own hidden app-data area rather than your general Drive files. Do not share your OAuth client secret; this browser app does not need one.

## Important limitations
- Google Drive is file storage, not a real-time database. This starter app syncs after edits and when you press **Sync now**. It is designed for one person and does not implement simultaneous multi-device conflict merging. If you edit on two devices while offline, the last saved copy may win. Export backups periodically.
- Browser reminders/notifications are not yet implemented as reliable background reminders. A static website cannot guarantee reminders while closed. Add Google Calendar integration or a scheduled backend only if you later want dependable push/email reminders.
- AI helper creates a prompt for ChatGPT; it does not call an AI API or run research automatically.
- Third-party free tiers and Google policies can change. GitHub Pages and Drive API currently provide a no-subscription architecture, but no vendor's future pricing can be guaranteed.
- Google OAuth apps left in Testing can have test-user and token-expiry limitations. For personal use, add your account as a test user; review Google's current publishing and verification requirements if you distribute the app.

## Security
This app is static client-side code. The OAuth client ID is public by design; never put a client secret, API key with unrestricted access, or password in the repository. Drive tokens are held in page memory and not saved to localStorage. Task data is cached in this browser's localStorage and in your private Drive app-data area.
