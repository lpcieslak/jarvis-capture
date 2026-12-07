// Deployment configuration for Jarvis Capture.
// After editing this file, bump CACHE_VERSION in sw.js so installed copies pick it up.

export const CONFIG = {
  // OAuth 2.0 client id of type "Web application", created in the SAME Google
  // Cloud project as the Jarvis macOS OAuth client (see README).
  clientId: '781660288140-e8b77to847vmt32sdrj9g6flid8gid2r.apps.googleusercontent.com',

  // 'auto' | 'popup' | 'redirect'.
  // 'popup'    = Google Identity Services token client (popup window).
  // 'redirect' = same-window OAuth redirect; needs this page's URL registered as an
  //              "Authorized redirect URI" on the web client.
  // 'auto'     = popup everywhere except an iOS home-screen app, where popups
  //              often fail to return to the app.
  authMode: 'auto',

  // There is deliberately no card list here: this code is public. After you
  // sign in, the app reads your cards from the file Jarvis keeps in your Drive
  // inbox folder (see README, "Cards file").
};
