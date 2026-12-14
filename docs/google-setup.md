# Google Calendar setup

Plan mode (time blocking) keeps its blocks in your Google Calendar, so you can plan from the laptop
or phone and see it on the iPad. Like Spotify, the deck has no server: the Mac logs in to Google and
sends the login to the iPad with the QR code.

This is free. It takes about 15 minutes, once.

## 1. Create the Google Cloud project
1. Go to https://console.cloud.google.com/ and sign in with the Google account whose calendar you use.
2. At the top, open the project menu → **New project**. Name it `Deck`, click **Create**, and make
   sure it's the selected project.
3. Go to **APIs & Services → Library**, search for **Google Calendar API**, open it and click
   **Enable**.

## 2. The consent screen (who may log in)
1. Go to **APIs & Services → OAuth consent screen** (it may be called **Google Auth Platform**).
2. Click **Get started**. App name `Deck`, your email as the support and contact email, audience
   **External**. Accept and **Create**.
3. Open **Branding** and fill in (Google won't publish the app without these):
   - **App name:** `Deck`
   - **User support email:** your email
   - **Application home page:** `https://trilldyl.github.io/spotify-deck/`
   - **Application privacy policy link:** `https://trilldyl.github.io/spotify-deck/privacy.html`
     (the page is `privacy.html` in this project; it has to be pushed to GitHub before it's live)
   - **Authorized domains:** add `trilldyl.github.io` if Google asks for it
   - **Developer contact information:** your email

   Leave the logo empty: a logo makes Google want to review the app. Save.
4. Open **Audience** and click **Publish app** so the status says **In production**.
   - This matters: while it says **Testing**, Google ends the login every **7 days**.
   - Google doesn't review it, because it's only for you. When you log in you'll see
     **"Google hasn't verified this app"**: click **Advanced → Go to Deck (unsafe)**. That's expected
     for an app you made yourself.
5. Open **Data access → Add or remove scopes**, and add these three. If one isn't in the list, paste it in the box at the bottom:
   - `https://www.googleapis.com/auth/calendar.app.created`
   - `https://www.googleapis.com/auth/calendar.events.readonly`
   - `https://www.googleapis.com/auth/calendar.calendarlist.readonly`

   Save.

## 3. The login client
1. Go to **Clients** (or **Credentials → Create credentials → OAuth client ID**).
2. Application type: **Web application**. Name: `Deck`.
3. Under **Authorized redirect URIs**, add these three exactly (no trailing spaces):
   - `http://127.0.0.1:8888/tools/google-check.html`
   - `http://127.0.0.1:8888/`
   - `https://trilldyl.github.io/spotify-deck/`

   Only the Mac logs in to Google. The first two are for trying it locally. The last one is the
   deck on GitHub Pages: you pair the iPad from there, so the Mac connects Google there too.
   Leave **Authorized JavaScript origins** empty.
4. Click **Create** (or **Save**). Changes can take a few minutes to apply.
5. Download the JSON. It holds the **Client ID** and the **client secret**.

**Keep the secret out of the project.** The repository is public, and GitHub and Google watch
public code for these secrets. The deck will ask for the secret once on the Mac, keep it in that
browser, and pass it to the iPad inside the pairing QR code, like the logins. Don't paste it into
`js/config.js` or any other file here. If it ever leaks, use **Reset secret** on the client's page
and pair again.

## 4. Run the check (before any calendar code is built)
This checks that a web page with no server can keep a Google login on its own.

1. Start the local server: run `./serve.sh` in the project folder.
2. In Chrome on the Mac, open **http://127.0.0.1:8888/tools/google-check.html**.
3. Paste the Client ID and the client secret from the JSON file.
4. Click **1. Log in to Google**, choose your account, get past the "hasn't verified" warning, and allow
   access. You come back to the check page.
5. Click **2. Refresh the login**, then **3. List calendars and today's events**.
6. Send Claude what the **Results** box says, either as a screenshot or by copying the text.

What the results mean:
- **All ✓:** Google Calendar works with the deck as planned.
- **"redirect_uri_mismatch"** on Google's page: the redirect URIs in step 3.3 are missing or
  don't match exactly, or Google hasn't applied them yet. Wait a few minutes and try again.
- **"The browser blocked the request":** Google won't let a web page refresh its own login. The
  fallback is a tiny free relay (a Cloudflare Worker), or keeping blocks on the iPad only.
- **"invalid_scope"** or a scope error: one of the scope names in step 2.5 has changed. Send the
  message to Claude.

## 5. Connect the deck
1. On the Mac, open https://trilldyl.github.io/spotify-deck/ (log in to Spotify first if it asks).
2. Tap **Plan** at the bottom. Paste the client secret from the JSON file and click
   **Connect Google**. Choose your account, get past the "hasn't verified" warning and allow access.
   You come back to Plan, which makes a calendar called **Deck** in your Google account.
   - Settings (hold the top-left corner) also has **Connect Google Calendar**.
   - If Plan says it can't reach Google, the browser may be blocking Google from the GitHub Pages
     address (this was only checked from `127.0.0.1`). Tell Claude what it says.
3. Pair the iPad as usual (`kiosk-lockdown.md`, phase 1): **Send login to iPad** now carries the
   Google login and the secret too, and the sheet says so under the code. Unlike Spotify, the Mac
   stays connected to Google.

The iPad never opens Google's login page. If Plan on the iPad ever says Google needs you again,
connect on the Mac and pair again.

## How Plan uses the calendar
- **Blocks** (Deep work, Admin and so on) are events in the **Deck** calendar. Make, move and
  change them on the iPad, or in Google Calendar on the laptop or phone: both show up everywhere.
  Settings → **Block presets** changes the names, colours and soundtracks of the quick choices.
- Your **other calendars** (the ones ticked in Google Calendar) show read-only on top of the blocks,
  so a meeting inside Deep work sits over it, not beside it.
- Settings → **Meeting starts → Fade out** fades out and pauses the music when a meeting begins.
- Edits made without a connection wait on the iPad and go to Google when it's back. If the same
  block was changed in Google meanwhile, Google's version wins and the deck says so.
- **Disconnect** is in Settings. It forgets the login and the copy of the calendar on that device;
  your calendar in Google isn't touched. To remove the deck's access completely, go to
  https://myaccount.google.com/permissions and remove **Deck**.
