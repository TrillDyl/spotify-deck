// Deck configuration.
// Client IDs are safe to commit. Never put a client secret here: Google's is typed in once on the
// Mac and carried to the iPad by the pairing QR code (see CLAUDE.md, "Plan").
var DECK_CONFIG = {
  CLIENT_ID: '74005bc56ff548a69a056b5e9897a2ee',

  // Must exactly match a Redirect URI in the Spotify dashboard.
  // Uses the page's own URL so it works for both 127.0.0.1 and GitHub Pages.
  REDIRECT_URI: window.location.origin + window.location.pathname,

  SCOPES: [
    'user-read-playback-state',
    'user-modify-playback-state',
    'user-read-currently-playing',
    'playlist-read-private',
    'playlist-read-collaborative',
    'playlist-modify-private',
    'playlist-modify-public',
    'user-library-read',
    'user-library-modify',
    'user-top-read',                   // For you: top songs and artists
    'user-read-recently-played'        // For you: recently played
  ],

  POLL_PLAYING_MS: 3000,
  POLL_IDLE_MS: 10000,
  POLL_QUIET_MS: 20000,                // after nothing has played, and nobody's touched it, for:
  QUIET_AFTER_MS: 10 * 60 * 1000,
  POLL_STUCK_MS: 60000,                // a poll that takes this long is given up on
  SETTINGS_LONG_PRESS_MS: 2000,
  IDLE_AFTER_PAUSE_MS: 5 * 60 * 1000,  // paused this long → idle clock
  SHEET_TIMEOUT_MS: 45000,             // close an untouched picker or settings sheet
  TIMER_MINUTE_MS: 60000,              // a minute on the focus timer (tests/mock.html?fast makes it 1 s)

  // Google Calendar, for Plan. A "Web application" client in the calendar-api-for-deck project.
  GOOGLE_CLIENT_ID: '936929707703-itqttjm3bsf66l7c85o68i1vr7fcbi2u.apps.googleusercontent.com',
  GOOGLE_SCOPES: [
    'https://www.googleapis.com/auth/calendar.app.created',         // the Deck calendar and its blocks
    'https://www.googleapis.com/auth/calendar.events.readonly',     // events on the other calendars
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly' // which calendars there are
  ],
  PLAN_SYNC_MS: 60000,                 // fetch the calendar this often while Plan or ambient shows
  PLAN_SYNC_IDLE_MS: 5 * 60 * 1000,    // and this often otherwise
  NUDGE_BEFORE_MS: 2 * 60 * 1000       // "Deep work starts at 9:00" this long before
};
