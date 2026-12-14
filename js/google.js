// Google login for Plan: PKCE on the Mac, refresh tokens everywhere, and the Google half of the
// pairing QR code. Modelled on js/auth.js; see CLAUDE.md, "Plan".
//
// Google differs from Spotify in three ways that matter here:
// - It wants the client secret on every code exchange and refresh, even with PKCE. The secret is
//   never in the code: the Mac asks for it once (deck.g.secret) and pairing carries it to the iPad.
// - Its refresh tokens don't rotate, so a refresh that times out can simply be tried again.
// - Its login page isn't reachable from the iPad either, so the iPad only ever gets a login by
//   pairing.
var DeckGoogle = (function () {
  var TOKENS_KEY = 'deck.g.tokens';
  var SECRET_KEY = 'deck.g.secret';
  var PKCE_KEY = 'deck.g.pkce';
  var PAIR_USED_KEY = 'deck.g.pairUsed';
  var AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
  var TOKEN_URL = 'https://oauth2.googleapis.com/token';
  var REFRESH_EARLY_MS = 5 * 60 * 1000;
  var TIMEOUT_MS = 30000;

  var refreshing = null;

  function read(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function write(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {}
  }

  function gError(code, message, status) {
    var e = new Error(message || code);
    e.code = code;
    e.status = status || 0;
    return e;
  }

  function P() { return DeckAuth.pkce; }

  function secret() { return read(SECRET_KEY) || ''; }

  // Google's token endpoint: form-encoded in, JSON out.
  function postToken(params) {
    params.client_id = DECK_CONFIG.GOOGLE_CLIENT_ID;
    params['client_' + 'secret'] = secret();
    var answer = fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: P().formBody(params),
      cache: 'no-store'
    }).catch(function () {
      throw gError('network');
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok && data.access_token) return data;
        // invalid_grant: the login was revoked or has expired. invalid_client: the secret is wrong.
        if (res.status === 400 && data.error === 'invalid_grant') throw gError('logged_out', 'invalid_grant', 400);
        if (data.error === 'invalid_client' || data.error === 'unauthorized_client') throw gError('bad_secret', data.error, res.status);
        throw gError('network', 'token endpoint ' + res.status + ' ' + (data.error || ''), res.status);
      });
    });
    return new Promise(function (resolve, reject) {
      var t = setTimeout(function () { reject(gError('network', 'token endpoint timeout')); }, TIMEOUT_MS);
      answer.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
    });
  }

  function saveTokens(data, loginAt) {
    var old = read(TOKENS_KEY) || {};
    var tokens = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || old.refresh_token,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000,
      login_at: loginAt || old.login_at || Date.now()
    };
    write(TOKENS_KEY, tokens);
    return tokens;
  }

  // ---- login (on the Mac) ---------------------------------------------------
  // The page's own address is the redirect, as for Spotify. It has to be listed under the client's
  // Authorized redirect URIs in Google Cloud.
  function login(sec) {
    if (sec) write(SECRET_KEY, String(sec).trim());
    var verifier = P().base64url(P().randomBytes(48));
    var state = P().base64url(P().randomBytes(16));
    write(PKCE_KEY, { verifier: verifier, state: state });
    return P().sha256(P().asciiBytes(verifier)).then(function (hash) {
      window.location.href = AUTHORIZE_URL + '?' + P().formBody({
        response_type: 'code',
        client_id: DECK_CONFIG.GOOGLE_CLIENT_ID,
        scope: DECK_CONFIG.GOOGLE_SCOPES.join(' '),
        redirect_uri: DECK_CONFIG.REDIRECT_URI,
        code_challenge_method: 'S256',
        code_challenge: P().base64url(hash),
        state: state,
        access_type: 'offline',  // a refresh token
        prompt: 'consent'        // a refresh token every time, not only the first
      });
    });
  }

  // Google comes back to the same address as Spotify does. It's ours if the state matches the one
  // saved here, or if the scope it lists is Google's.
  function isOurs(params) {
    var pkce = read(PKCE_KEY);
    return !!(pkce && pkce.state === params.get('state')) || /googleapis\.com/.test(params.get('scope') || '');
  }

  // Resolves to null (nothing to do), 'connected', or an error message.
  function handleCallback() {
    var params = new URLSearchParams(window.location.search);
    if (!params.get('code') && !params.get('error')) return Promise.resolve(null);
    if (!isOurs(params)) return Promise.resolve(null);

    window.history.replaceState(null, '', DECK_CONFIG.REDIRECT_URI);
    var pkce = read(PKCE_KEY);
    write(PKCE_KEY, null);
    var error = params.get('error');
    if (error) return Promise.resolve(error === 'access_denied' ? 'Google login was cancelled.' : 'Google said: ' + error);
    if (!pkce || pkce.state !== params.get('state')) return Promise.resolve('Google login expired. Try again.');

    return postToken({
      grant_type: 'authorization_code',
      code: params.get('code'),
      redirect_uri: DECK_CONFIG.REDIRECT_URI,
      code_verifier: pkce.verifier
    }).then(function (data) {
      if (!data.refresh_token) return 'Google didn’t send a lasting login. Try connecting again.';
      saveTokens(data, Date.now());
      return 'connected';
    }, function (err) {
      if (err.code === 'bad_secret') return 'Google rejected the client secret. Check it and connect again.';
      return 'Could not finish the Google login. Check the connection and try again.';
    });
  }

  // ---- tokens -----------------------------------------------------------------
  function refresh() {
    if (refreshing) return refreshing;
    var tokens = read(TOKENS_KEY);
    if (!tokens || !tokens.refresh_token) return Promise.reject(gError('logged_out'));
    if (tokens.dead) return Promise.resolve().then(function () { return lastToken(tokens); });
    var used = tokens.refresh_token;

    refreshing = postToken({ grant_type: 'refresh_token', refresh_token: used }).then(function (data) {
      refreshing = null;
      var now = read(TOKENS_KEY);
      if (!now || now.refresh_token !== used) throw gError('network', 'login changed');
      return saveTokens(data).access_token;
    }, function (err) {
      refreshing = null;
      var now = read(TOKENS_KEY);
      if (err.code === 'logged_out' || err.code === 'bad_secret') {
        DeckLog.add('login', 'Google rejected the login (' + err.message + ')');
        if (now) { now.dead = err.code; write(TOKENS_KEY, now); }
        return lastToken(now);
      }
      if (now && now.expires_at > Date.now()) return now.access_token;
      throw err;
    });
    return refreshing;
  }

  function lastToken(tokens) {
    if (tokens && tokens.expires_at > Date.now()) return tokens.access_token;
    throw gError('logged_out', 'google login ended');
  }

  function getAccessToken() {
    var tokens = read(TOKENS_KEY);
    if (!tokens) return Promise.reject(gError('logged_out'));
    if (tokens.expires_at - Date.now() > REFRESH_EARLY_MS) return Promise.resolve(tokens.access_token);
    return refresh();
  }

  function forceRefresh() {
    var tokens = read(TOKENS_KEY);
    if (tokens) { tokens.expires_at = 0; write(TOKENS_KEY, tokens); }
    return refresh();
  }

  // 'none' (never connected), 'ok', or 'ended' (Google rejected it: pair again).
  function status() {
    var tokens = read(TOKENS_KEY);
    if (!tokens) return 'none';
    return tokens.dead && !(tokens.expires_at > Date.now()) ? 'ended' : 'ok';
  }

  // ---- pairing ----------------------------------------------------------------
  // The Google half of the pairing link: &g=<refresh token>&gs=<client secret>. It follows the
  // Spotify half (#pair=…&since=…). Google's tokens don't rotate, so the Mac stays connected.
  function pairSuffix() {
    var tokens = read(TOKENS_KEY);
    if (!tokens || !tokens.refresh_token || tokens.dead || !secret()) return '';
    return '&g=' + encodeURIComponent(tokens.refresh_token) + '&gs=' + encodeURIComponent(secret());
  }

  function readPairing(hash) {
    var g = /[#&]g=([^&]+)/.exec(hash || '');
    var s = /[#&]gs=([^&]+)/.exec(hash || '');
    var since = /[#&]since=(\d+)/.exec(hash || '');
    return g && s ? { token: decodeURIComponent(g[1]), secret: decodeURIComponent(s[1]), since: since ? Number(since[1]) : Date.now() } : null;
  }

  // Runs before DeckAuth.importPairing(), which clears the address. The Home Screen app sees the
  // same link on every launch, so a token is only taken once, and never over a working login.
  function importPairing() {
    var p = readPairing(window.location.hash);
    if (!p) return false;
    var tag = p.token.slice(-16);
    if (status() === 'ok' || read(PAIR_USED_KEY) === tag) return false;
    write(PAIR_USED_KEY, tag);
    write(SECRET_KEY, p.secret);
    write(TOKENS_KEY, { access_token: '', refresh_token: p.token, expires_at: 0, login_at: p.since });
    return true;
  }

  function logout() {
    write(TOKENS_KEY, null);
  }

  return {
    login: login,
    handleCallback: handleCallback,
    getAccessToken: getAccessToken,
    forceRefresh: forceRefresh,
    status: status,
    hasSecret: function () { return !!secret(); },
    pairSuffix: pairSuffix,
    importPairing: importPairing,
    logout: logout,
    _readPairing: readPairing
  };
})();
