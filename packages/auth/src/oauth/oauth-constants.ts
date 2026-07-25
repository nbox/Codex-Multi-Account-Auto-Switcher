export const OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const OAUTH_AUTHORIZE_URL = "https://auth.openai.com/oauth/authorize";
export const OAUTH_TOKEN_URL = "https://auth.openai.com/oauth/token";
export const OAUTH_REDIRECT_URI = "http://localhost:1455/auth/callback";
export const OAUTH_SCOPE = "openid profile email offline_access";

const parsedRedirect = new URL(OAUTH_REDIRECT_URI);

export const MANAGED_OAUTH_CALLBACK = Object.freeze({
  listenHost: "127.0.0.1",
  port: 1455,
  path: parsedRedirect.pathname,
  redirectOrigin: parsedRedirect.origin,
  redirectUri: OAUTH_REDIRECT_URI,
});
