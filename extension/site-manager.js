/* Remembers which dictionary sites actually open for this user, so the region
   ordering can fall back without probing the network behind the scenes.
   Nothing is fetched here: a site is only marked after the user opens it or
   marks it manually. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WordTapSiteManager = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  function createSiteManager(options) {
    const opts = options || {};
    const getLocal = opts.getLocal || (async () => ({}));
    const setLocal = opts.setLocal || (async () => {});
    const sites = opts.sites;

    async function read() {
      try {
        const stored = await getLocal(['siteStatus']);
        return stored.siteStatus || {};
      } catch (_) { return {}; }
    }
    async function write(status) {
      await setLocal({ siteStatus: status });
      return status;
    }
    async function mark(id, state) {
      const status = await read();
      status[id] = { state, at: Date.now() };
      return write(status);
    }
    async function recordOpen(id) {
      // Opening is not proof of success; it only moves the site ahead of unknown ones.
      const status = await read();
      const current = status[id] || {};
      status[id] = { state: current.state || 'opened', at: Date.now(), opened: (current.opened || 0) + 1 };
      return write(status);
    }
    async function ordered(regionMode, enabled) {
      const status = await read();
      const availability = {};
      for (const [id, value] of Object.entries(status)) availability[id] = value.state === 'down' ? 'down' : 'ok';
      return sites.orderSites({ regionMode, enabled, availability });
    }
    return { read, mark, recordOpen, ordered };
  }
  return { createSiteManager };
});
