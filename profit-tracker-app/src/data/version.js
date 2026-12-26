// The app's version: the newest What's New entry, put in at build time
// (vite.config.js), so the first screen doesn't download the whole What's New
// list just to show its number.
/* global __APP_VERSION__ */
export const CURRENT_VERSION = __APP_VERSION__;
