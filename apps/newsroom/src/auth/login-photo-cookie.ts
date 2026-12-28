/**
 * Names the login photograph a browser has already fetched for its next visit.
 * A presentation hint only: an Unsplash photo id, never anything about the
 * account, and checked against the server's own photo pool before use.
 */
export const NEXT_PHOTO_COOKIE = "byline-login-photo";
export const PHOTO_ID = /^[A-Za-z0-9_-]{1,120}$/;
