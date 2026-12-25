// Only loaded when the site is open inside Telegram as a Mini App (see the "tgapp" script in index.html's head).
// Makes it feel at home there: full height, matching colours, Telegram's own Back button, and links that open where they should.
(() => {
  const sdk = document.createElement("script");
  sdk.src = "https://telegram.org/js/telegram-web-app.js";
  sdk.onload = () => {
    const W = window.Telegram?.WebApp; if (!W) return;
    const can = v => W.isVersionAtLeast(v);
    W.ready(); W.expand();
    if (can("7.7")) W.disableVerticalSwipes();   // scrolling a list down must not close the app
    const hex = () => { const m = getComputedStyle(document.body).backgroundColor.match(/\d+/g); return m && m.length === 3 ? "#" + m.map(n => (+n).toString(16).padStart(2, "0")).join("") : null; };
    const paint = () => { const c = hex(); if (c && can("6.9")) { W.setHeaderColor(c); W.setBackgroundColor(c); } };
    paint(); new MutationObserver(paint).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-skin"] });

    // Back: closes an open box first, then goes one page back, then home. Hidden on the home page.
    if (can("6.1")) {
      const box = () => [...document.querySelectorAll("dialog[open]")].pop();
      const sync = () => { if (box() || location.pathname !== "/") W.BackButton.show(); else W.BackButton.hide(); };
      W.BackButton.onClick(() => {
        const d = box(); if (d) { d.close(); return; }
        const at = location.href; let left = false; addEventListener("pagehide", () => { left = true; }, { once: true });
        history.back(); setTimeout(() => { if (!left && location.href === at) location.assign("/"); }, 400);
      });
      for (const k of ["pushState", "replaceState"]) { const f = history[k]; history[k] = function (...a) { const r = f.apply(this, a); sync(); return r; }; }
      addEventListener("popstate", sync);
      new MutationObserver(sync).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
      sync();
    }

    // t.me links open the chat in Telegram; other sites open in the browser; our own "new tab" links stay here (there are no tabs)
    document.addEventListener("click", e => {
      const a = e.target.closest?.("a[href]"); if (!a || e.defaultPrevented || a.hasAttribute("download") || !/^https?:$/.test(a.protocol)) return;
      if (a.hostname === "t.me" && can("6.1")) { e.preventDefault(); W.openTelegramLink(a.href); }
      else if (a.origin !== location.origin) { e.preventDefault(); W.openLink(a.href); }
      else if (a.target === "_blank") { e.preventDefault(); location.assign(a.href); }
    });
  };
  document.head.appendChild(sdk);
})();
