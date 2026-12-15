/*
 * Ultraviolet service worker entry.
 *
 * The sw.js shipped in the source tree was truncated mid-class: no fetch
 * listener, and EventEmitter referenced before it was defined, so the worker
 * installed and controlled /a/ but never intercepted a request. This is the
 * canonical boot: bundle, config, worker core, then the one listener that
 * actually routes.
 *
 * skipWaiting + claim: a broken worker from an earlier build stays "active"
 * and would keep serving pass-through for every open tab otherwise. Take over
 * immediately instead of waiting for a full browser restart.
 */
importScripts("/assets/ultra/bundle.js");
importScripts("/assets/ultra/config.js");
importScripts("/assets/ultra/sw-core.js");

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const sw = new UVServiceWorker();
self.addEventListener("fetch", (event) => event.respondWith(sw.fetch(event)));
