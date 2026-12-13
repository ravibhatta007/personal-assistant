# My Personal Assistant

A responsive, installable personal task manager hosted on GitHub Pages. Tasks are saved locally immediately and can sync across devices using the app's private Google Drive `appDataFolder`.

## Files

- `index.html` — application UI and task logic
- `manifest.webmanifest` — installable web app metadata
- `sw.js` — offline shell cache
- `icon.svg` — app icon

## Publish on GitHub Pages

1. Upload all four files to the root of your repository (alongside this README).
2. In **Settings → Pages**, choose **Deploy from a branch**, branch `main`, folder `/(root)`.
3. Wait for deployment. The site should be available at `https://ravibhatta007.github.io/personal-assistant/`.

## Google Drive sync setup

1. In Google Cloud Console, select your project and enable **Google Drive API**.
2. Configure the OAuth consent screen as **External** and **Testing**; add your own Google account as a test user.
3. Create an OAuth client ID of type **Web application**.
4. Add this exact **Authorized JavaScript origin**: `https://ravibhatta007.github.io` (no repository path and no trailing slash).
5. In the app, open **Settings**, paste the OAuth **Client ID** (not a client secret), and save it.
6. Click **Connect Google Drive** on every device and sign in with the same Google account.

The app requests only `https://www.googleapis.com/auth/drive.appdata`. It creates one hidden app-data JSON file, not a normal visible Drive document. The OAuth client ID is public browser configuration; do not put a client secret in this static website.

## Sync behavior and limitations

- Local changes save immediately in that browser.
- When connected, the app merges task records by ID and most recent update timestamp, including deletion tombstones, and writes the merged list to Drive.
- While the app is open, it checks for changes about every 25 seconds and when the tab becomes active or the device reconnects to the internet.
- Each browser/device must authorize Google Drive separately. A static website cannot keep a long-lived Google refresh token safely in browser storage; after a browser session or access-token expiry, reconnect if prompted.
- Background reminders are not guaranteed when the browser/app is closed. Notifications work while the app is open and permission is granted.
- Use **Export backup (JSON)** periodically. The app's private Drive folder is specific to this OAuth app; retain backups if you change OAuth projects or client IDs.

## Privacy

Task content stays in local browser storage and the app's private Google Drive app-data folder. The app does not send task content to a third-party backend. The AI helper only creates a prompt for you to copy into ChatGPT; it does not call an AI API automatically.
