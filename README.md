# Deck

A full-screen desk station for an old iPad: **Music** shows and controls whatever Spotify is
playing on your laptop or phone (no Bluetooth needed), **Focus** is a focus timer that drives the
music, and **Plan** is time blocking on Google Calendar: your blocks with your meetings drawn on
top of them.

## Quick start
1. Create the Spotify developer app: follow `docs/spotify-setup.md` (about 2 minutes).
2. Paste your Client ID into `js/config.js`.
3. Run `./serve.sh` and open http://127.0.0.1:8888/ on the Mac.
4. For Plan, set up Google Calendar: `docs/google-setup.md` (about 15 minutes).
5. Once it works, deploy it to GitHub Pages and open it on the iPad.
6. Lock the iPad to the deck: `docs/kiosk-lockdown.md`.

## Working on it
- Tests: `node --test tests/*.test.js` (no install needed). GitHub runs them on every push.
- Try it without Spotify: `./serve.sh`, then http://127.0.0.1:8888/tests/mock.html
  (add `?fast` to make a timer minute last a second, `?nogoogle` to see Plan before it's connected,
  `?nudge` for a meeting starting in under 2 minutes)
- Before committing a change to the deck, run `node tools/stamp.js`. The iPad keeps an offline copy
  and only fetches a new one when that stamp changes.

To build it with Claude Code, open this folder and start with milestone 1 in `CLAUDE.md`.
