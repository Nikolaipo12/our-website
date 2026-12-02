/* ============================================================
   Barangay Sta. Lucia — client-side page router
   ------------------------------------------------------------
   Keeps the header and footer in place while swapping the
   page content, so internal navigation no longer reloads the
   whole document. Falls back to a normal navigation if a page
   cannot be loaded or does not contain the expected markup.
   ============================================================ */
(function (global) {
  "use strict";

  var BSL = global.BSL;
  if (!BSL) return;

  var GLOBAL_SCRIPTS = [
    "js/db.js",
    "js/firebase-config.js",
    "js/firebase-backend.js",
    "js/site.js",
    "js/router.js"
  ];

  var pageScripts = [];
  var navigating = false;
  var pendingNavigation = null;
  var settleTimer = null;
  var progress = null;

  function normalisePath(src) {
    return String(src || "")
      .replace(/^\.?\//, "")
      .replace(/^\/+/, "");
  }

  function isGlobalScript(src) {
    return GLOBAL_SCRIPTS.indexOf(normalisePath(src)) !== -1;
  }

  function currentPageScripts() {
    Array.prototype.forEach.call(document.querySelectorAll("script[src]"), function (script) {
      var src = script.getAttribute("src");
      if (!src || isGlobalScript(src)) return;
      if (pageScripts.indexOf(script) === -1) pageScripts.push(script);
    });
  }

  function runPageCleanups() {
    var cleanups = global.__bslPageCleanups || [];
    global.__bslPageCleanups = [];
    cleanups.forEach(function (cleanup) {
      try {
        cleanup();
      } catch (error) {
        /* one bad cleanup should not stop the rest */
      }
    });
  }

  function removePageScripts() {
    runPageCleanups();
    pageScripts.forEach(function (script) {
      if (script.parentNode) script.parentNode.removeChild(script);
    });
    pageScripts = [];
  }

  function loadPageScripts(doc, targetUrl) {
    var loads = [];

    Array.prototype.forEach.call(doc.querySelectorAll("script[src]"), function (script) {
      var src = script.getAttribute("src");
      if (!src || isGlobalScript(src)) return;

      var element = document.createElement("script");
      element.src = new URL(src, targetUrl).href;
      element.async = false;

      var done = new Promise(function (resolve) {
        element.addEventListener("load", resolve, { once: true });
        element.addEventListener("error", resolve, { once: true });
      });

      document.body.appendChild(element);
      pageScripts.push(element);
      loads.push(done);
    });

    return Promise.all(loads);
  }

  function setActiveNav(url) {
    var target;
    try {
      target = new URL(url, global.location.href);
    } catch (error) {
      return;
    }

    var filename = target.pathname.substring(target.pathname.lastIndexOf("/") + 1) || "index.html";

    Array.prototype.forEach.call(
      document.querySelectorAll("header nav a[href], .mobile-menu a[href]"),
      function (link) {
        var linkUrl;
        try {
          linkUrl = new URL(link.getAttribute("href"), global.location.href);
        } catch (error) {
          return;
        }
        var linkFile =
          linkUrl.pathname.substring(linkUrl.pathname.lastIndexOf("/") + 1) || "index.html";
        if (linkFile === filename) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      }
    );
  }

  function updateMeta(doc) {
    var nextDescription = doc.querySelector('meta[name="description"]');
    var currentDescription = document.querySelector('meta[name="description"]');
    if (nextDescription && currentDescription) {
      currentDescription.setAttribute("content", nextDescription.getAttribute("content") || "");
    }
  }

  function swapPage(doc, targetUrl, options) {
    var currentStart = document.getElementById("main-content");
    var newStart = doc.getElementById("main-content");
    if (!currentStart || !newStart) return false;

    var currentEnd = currentStart.parentNode
      ? currentStart.parentNode.querySelector("script")
      : null;
    var newEnd = newStart.parentNode ? newStart.parentNode.querySelector("script") : null;
    if (!currentEnd || !newEnd) return false;

    // Close any open mobile menu before replacing the page.
    if (typeof global.closeMobileMenu === "function") global.closeMobileMenu();
    if (document.body.classList.contains("menu-open")) {
      document.body.classList.remove("menu-open");
      var navToggle = document.getElementById("nav-toggle");
      if (navToggle) navToggle.checked = false;
    }

    // Remove the old page content, including dialogs and the footer.
    var node = currentStart;
    while (node && node !== currentEnd) {
      var next = node.nextSibling;
      node.parentNode.removeChild(node);
      node = next;
    }

    // Insert the new page content in the same place.
    var insertBefore = currentEnd;
    var newNode = newStart;
    while (newNode && newNode !== newEnd) {
      var nextNew = newNode.nextSibling;
      insertBefore.parentNode.insertBefore(document.importNode(newNode, true), insertBefore);
      newNode = nextNew;
    }

    document.body.setAttribute("data-page", doc.body.getAttribute("data-page") || "");
    document.title = doc.title;
    updateMeta(doc);
    setActiveNav(targetUrl);

    if (!options || !options.pop) {
      if (options && options.replace) history.replaceState({ spa: true }, "", targetUrl);
      else history.pushState({ spa: true }, "", targetUrl);
    }

    return true;
  }

  function scrollToHash(hash, smooth) {
    if (!hash || hash.length < 2) {
      global.scrollTo(0, 0);
      return;
    }

    var id = hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch (error) {
      /* keep the raw fragment */
    }

    var target = document.getElementById(id);
    if (!target) {
      global.scrollTo(0, 0);
      return;
    }

    var header = document.querySelector("header");
    var offset = header ? header.getBoundingClientRect().height + 20 : 0;
    var top = target.getBoundingClientRect().top + global.pageYOffset - offset;
    global.scrollTo({
      top: Math.max(0, top),
      behavior: smooth ? "smooth" : "auto"
    });
  }

  function finishNavigation() {
    navigating = false;
    document.body.classList.remove("spa-loading");
    document.body.classList.add("spa-loaded");
    global.setTimeout(function () {
      document.body.classList.remove("spa-loaded");
    }, 350);

    if (pendingNavigation) {
      var next = pendingNavigation;
      pendingNavigation = null;
      navigate(next.url, next.options);
    }
  }

  function navigate(url, options) {
    var settings = options || {};

    var target;
    try {
      target = new URL(url, global.location.href);
    } catch (error) {
      return;
    }

    if (target.origin !== global.location.origin) {
      global.location.href = target.href;
      return;
    }

    var samePath =
      target.pathname === global.location.pathname && target.search === global.location.search;

    if (samePath) {
      if (target.hash) {
        if (settings.pop) scrollToHash(target.hash, false);
        else {
          history.pushState({ spa: true }, "", target.href);
          scrollToHash(target.hash, true);
        }
      }
      return;
    }

    if (navigating) {
      pendingNavigation = { url: target.href, options: settings };
      return;
    }

    navigating = true;
    document.body.classList.remove("spa-loaded", "page-ready");
    document.body.classList.add("spa-loading");

    fetch(target.href, { credentials: "same-origin" })
      .then(function (response) {
        if (!response.ok) throw new Error("Page not found");
        return response.text();
      })
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, "text/html");
        var swapped = false;

        if (document.startViewTransition && !settings.pop) {
          document.startViewTransition(function () {
            swapped = swapPage(doc, target.href, settings);
          });
        } else {
          swapped = swapPage(doc, target.href, settings);
        }

        if (!swapped) throw new Error("Page markup is not compatible with the router");

        // Re-run the page-specific scripts against the new content.
        return loadPageScripts(doc, target.href);
      })
      .then(function () {
        // Give the new main element a fresh entrance animation.
        document.body.classList.remove("page-ready");
        if (settleTimer) global.clearTimeout(settleTimer);
        settleTimer = global.setTimeout(function () {
          document.body.classList.add("page-ready");
        }, 700);

        if (typeof global.updateHeaderAccount === "function") global.updateHeaderAccount();
        if (typeof global.applyServicePreselect === "function") global.applyServicePreselect();

        var main = document.getElementById("main-content");
        if (main && typeof main.focus === "function") {
          try {
            main.focus({ preventScroll: true });
          } catch (error) {
            main.focus();
          }
        }

        scrollToHash(target.hash, false);
      })
      .catch(function () {
        // If anything goes wrong, let the browser perform a normal navigation.
        global.location.href = target.href;
      })
      .then(function () {
        finishNavigation();
      });
  }

  function initProgress() {
    progress = document.createElement("div");
    progress.className = "spa-progress";
    progress.setAttribute("aria-hidden", "true");
    document.body.appendChild(progress);
  }

  global.BSL.registerPageCleanup = function (cleanup) {
    if (typeof cleanup !== "function") return;
    if (!global.__bslPageCleanups) global.__bslPageCleanups = [];
    global.__bslPageCleanups.push(cleanup);
  };

  global.BSL.navigate = navigate;

  global.addEventListener("popstate", function () {
    navigate(global.location.href, { pop: true });
  });

  currentPageScripts();
  initProgress();
  setActiveNav(global.location.href);
})(window);
