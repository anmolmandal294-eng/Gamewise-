/* ============================================================================
 * GameWise scroll performance helper — v73
 * ----------------------------------------------------------------------------
 * Why this exists: on Android/iOS every backdrop-filter is re-evaluated for
 * the pixels behind it on each scroll frame. The header, dock and footer are
 * fixed, so their glass blur alone can eat a mid-range phone's frame budget.
 *
 * This adds body.gw-scrolling while the page is moving (rAF-throttled, cleared
 * 160ms after the last scroll event). theme-pro.css uses that class to switch
 * the fixed glass chrome to an equally dark, slightly more opaque flat fill
 * for the duration of the swipe, then the real blur fades back in when idle.
 * Net effect: identical look at rest, far cheaper frames while scrolling.
 * ========================================================================== */
(function () {
  "use strict";
  if (window.__gwPerfLoaded) return;
  window.__gwPerfLoaded = true;

  var doc = document;
  var root = doc.documentElement;
  var body = null;
  var idleTimer = 0;
  var queued = false;

  function getBody() {
    if (!body && doc.body) body = doc.body;
    return body;
  }

  function start() {
    var b = getBody();
    if (b && !b.classList.contains("gw-scrolling")) b.classList.add("gw-scrolling");
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(stop, 160);
  }

  function stop() {
    idleTimer = 0;
    var b = getBody();
    if (b) b.classList.remove("gw-scrolling");
  }

  function onScroll() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      start();
    });
  }

  // Capture catches scrolling inside inner scroll areas (chat lists, modals)
  // as well as the document scroll itself.
  window.addEventListener("scroll", onScroll, { passive: true, capture: true });
  doc.addEventListener("scroll", onScroll, { passive: true, capture: true });

  // Nothing should stay "mid-scroll" when the tab is hidden or a gesture ends.
  doc.addEventListener("visibilitychange", function () {
    if (doc.hidden) stop();
  });

  root.classList.add("gw-perf");
})();
