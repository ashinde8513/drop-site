/* Drop — shared UI behaviors. Depends on data.js (window.Drop). No modules. */
(function () {
  var Drop = (window.Drop = window.Drop || {});
  var doc = document;

  // Google Fonts CSS is requested with media=print so it never blocks first paint; apply it once markup is parsed.
  var asyncCss = doc.querySelectorAll('link[data-async-css]');
  for (var a = 0; a < asyncCss.length; a++) asyncCss[a].media = 'all';

  // Programmatic smooth scrolling respects prefers-reduced-motion.
  function scrollBehavior() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  }
  Drop.scrollBehavior = scrollBehavior;

  function el(tag, cls, txt) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  }
  function esc(s) { return String(s == null ? '' : s); }
  Drop.el = el;

  // ---- Signature spectrum (ported from old index.html) --------------------
  // Deterministic waveform with a central "drop" peak. CSS gates the EQ motion
  // behind prefers-reduced-motion, so static render needs no JS branch here.
  Drop.spectrum = function (host, bars) {
    if (typeof host === 'string') host = doc.getElementById(host);
    if (!host) return;
    var BARS = bars || 64;
    var frag = doc.createDocumentFragment();
    for (var i = 0; i < BARS; i++) {
      var t = i / BARS;
      var wave = 0.5 + 0.5 * Math.sin(t * Math.PI * 3.0 - 1.2);
      var swell = Math.sin(t * Math.PI);
      var h = 0.16 + (0.55 * wave + 0.40 * swell) * 0.62;
      if (h > 1) h = 1;
      var bar = el('span', 'bar');
      bar.style.setProperty('--h', h.toFixed(3));
      bar.style.setProperty('--dur', (0.9 + (i % 7) * 0.16).toFixed(2) + 's');
      bar.style.setProperty('--delay', ((i % 11) * 0.07).toFixed(2) + 's');
      frag.appendChild(bar);
    }
    host.appendChild(frag);
  };

  // Event-art quality helpers moved to data.js — the app shell (app/) loads
  // data.js but not site.js, and it needs the same art chain.

  // ---- Prism art fallback -------------------------------------------------
  // Branded no-art card: headliner, show name and date chip over a seeded
  // Prism pair (.efb in site.css). Decorative; the card's aria-label carries it.
  Drop.prismArt = function (event) {
    var art = el('div', 'art-prism efb efb-' + Drop.fallbackPair(event));
    art.setAttribute('aria-hidden', 'true');
    var head = Drop.headliner(event);
    var title = (event.title || '').trim();
    var box = el('div', 'efb__text');
    // No date chip: feed cards already print the date below the art (A162).
    box.appendChild(el('span', 'efb__head' + (head.length > 22 ? ' efb__head--sm' : head.length > 12 ? ' efb__head--md' : ''), head));
    if (title && title !== head) box.appendChild(el('span', 'efb__sub', title));
    art.appendChild(box);
    return art;
  };

  // No-art card: Prism now; swap in the approved venue photo if one exists.
  function artFallback(event, card) {
    var prism = Drop.prismArt(event);
    Drop.venueHero(event.venue_id).then(function (hero) {
      if (!hero || !prism.parentNode) return;
      var img = el('img', 'wsc__img');
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.onerror = function () { if (img.parentNode) img.parentNode.replaceChild(prism, img); if (credit.parentNode) credit.remove(); };
      img.src = hero.image_url;
      var credit = el('span', 'efb__credit', String(hero.credit || '').replace(/ · cropped for display$/, ''));
      prism.parentNode.replaceChild(img, prism);
      if (hero.credit) card.appendChild(credit);
    });
    return prism;
  }

  // ---- Event card ---------------------------------------------------------
  // Drop.ecard(event) -> <a> shell show card (canonical web look: uniform
  // 300x340 image-forward unit mirroring the app's WebShowCard). Reused everywhere.
  // RSVP controls live on event detail, keeping discovery cards image-forward.
  Drop.ecard = function (event) {
    var a = el('a', 'wsc-card');
    a.href = Drop.eventPath(event);
    a.dataset.eventId = event.id;
    // Name the card with what a sighted scan gets: title, when, where, price.
    a.setAttribute('aria-label', [event.title, Drop.fmtDate(event.date, event.time_tbd), event.venue_name ? 'at ' + event.venue_name : '', Drop.fmtPrice(event.price_min, event.price_max)].filter(Boolean).join(', '));

    // Art chain: real event image → lineup-artist photo → prism block.
    var artCandidates = Drop.eventArtCandidates(event);
    var artIndex = 0;
    var artSrc = artCandidates[artIndex];
    if (artSrc) {
      var img = el('img', 'wsc__img');
      img.src = artSrc;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.onerror = function () {
        artIndex++;
        if (artCandidates[artIndex]) img.src = artCandidates[artIndex];
        else if (img.parentNode) img.parentNode.replaceChild(artFallback(event, a), img);
      };
      a.appendChild(img);
    } else {
      a.appendChild(artFallback(event, a));
    }
    a.appendChild(el('div', 'wsc__scrim'));

    a.appendChild(el('span', 'genre-pill', Drop.genreOf(event)));
    var price = Drop.fmtPrice(event.price_min, event.price_max);
    if (price) a.appendChild(el('span', 'wsc__price', price));

    var text = el('div', 'wsc__text');
    text.appendChild(el('div', 'wsc__date', Drop.fmtDate(event.date, event.time_tbd)));
    text.appendChild(el('h3', 'wsc__title', event.title));
    var venue = el('p', 'wsc__venue');
    venue.textContent = [event.venue_name, event.city].filter(Boolean).join(' \u00b7 ');
    text.appendChild(venue);
    a.appendChild(text);
    return a;
  };

  // Venue card (derived from grouped events).
  Drop.venueCard = function (v) {
    var a = el('a', 'vcard');
    a.href = Drop.venuePath(v);
    a.setAttribute('aria-label', esc(v.name) + ' — ' + v.count + ' upcoming shows');
    var art = el('div', 'vcard-art ' + (v.cls || 'g-other'));
    art.setAttribute('aria-hidden', 'true');
    art.appendChild(el('span', 'art-mark', (v.name || '•').charAt(0).toUpperCase()));
    a.appendChild(art);
    var body = el('div', 'vcard-body');
    body.appendChild(el('h3', 'vcard-title', v.name));
    body.appendChild(el('p', 'vcard-loc', [v.city, v.state].filter(Boolean).join(', ')));
    body.appendChild(el('span', 'vcard-count', v.count + ' upcoming show' + (v.count === 1 ? '' : 's')));
    a.appendChild(body);
    return a;
  };

  // Artist card — used by artists.html grid + artist.html "Fans also see".
  // ponytail: reuses .art-prism fallback markup directly (no per-genre tint —
  // artist has no single event to derive one from); add genre tint if requested.
  Drop.acard = function (a, opts) {
    opts = opts || {};
    var link = el('a', 'acard');
    link.href = Drop.artistPath(a);
    link.setAttribute('aria-label', esc(a.name));
    var media = el('div', 'acard-media');
    function fallback() {
      // Tint the prism fallback by the artist's genre so image-less cards look
      // designed, not blank-gray. Initial letter + name (below) always render.
      var cls = opts.genre ? Drop.genreCls(opts.genre) : 'g-other';
      var art = el('div', 'art-prism ' + cls);
      art.setAttribute('aria-hidden', 'true');
      art.appendChild(el('span', 'art-mark', (a.name || '•').charAt(0).toUpperCase()));
      return art;
    }
    if (Drop.isRealArtUrl(a.image_url)) {
      var img = el('img', 'acard-img');
      img.src = a.image_url;
      img.alt = esc(a.name);
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.onerror = function () { if (img.parentNode) img.parentNode.replaceChild(fallback(), img); };
      media.appendChild(img);
    } else {
      media.appendChild(fallback());
    }
    link.appendChild(media);
    var body = el('div', 'acard-body');
    body.appendChild(el('h3', 'acard-title', a.name));
    if (opts.genre) body.appendChild(el('span', 'pill', opts.genre));
    if (opts.meta) body.appendChild(el('p', 'acard-meta', opts.meta));
    link.appendChild(body);
    return link;
  };

  // ---- Loading / empty / error states -------------------------------------
  Drop.skeletonGrid = function (host, n) {
    host.innerHTML = '';
    host.classList.add('is-loading');
    host.setAttribute('aria-busy', 'true');
    for (var i = 0; i < (n || 6); i++) {
      host.appendChild(el('div', 'skeleton wsc__skeleton'));
    }
  };

  // Every render path ends the skeleton the same way, so aria-busy can't stick.
  Drop.clearLoading = function (host) {
    host.classList.remove('is-loading');
    host.removeAttribute('aria-busy');
    host.innerHTML = '';
  };

  Drop.stateEmpty = function (host, msg, actionLabel, actionHref) {
    Drop.clearLoading(host);
    var box = el('div', 'state-empty');
    box.appendChild(el('span', 'state-icon', 'Drop'));
    box.appendChild(el('p', 'state-msg', msg || 'No shows here yet.'));
    if (actionLabel) {
      var a = el('a', 'btn-ghost', actionLabel);
      a.href = actionHref || '/events';
      box.appendChild(a);
    }
    host.appendChild(box);
  };

  Drop.stateError = function (host, retry) {
    Drop.clearLoading(host);
    var box = el('div', 'state-error');
    box.setAttribute('role', 'alert');
    box.appendChild(el('span', 'state-icon', '!'));
    box.appendChild(el('p', 'state-msg', "We couldn't load shows just now. Check your connection and try again."));
    var btn = el('button', 'btn-ghost', 'Retry');
    btn.type = 'button';
    btn.addEventListener('click', function () { if (retry) retry(); });
    box.appendChild(btn);
    host.appendChild(box);
  };

  // Render a list of events into a host (rail or grid). Handles empty.
  Drop.renderEvents = function (host, events, opts) {
    opts = opts || {};
    Drop.clearLoading(host);
    if (!events || !events.length) {
      Drop.stateEmpty(host, opts.emptyMsg, opts.emptyAction, opts.emptyHref);
      return;
    }
    var lim = opts.limit || events.length;
    var ids = [];
    // The first cards of a list at (or just under) the fold hold the LCP image:
    // load them eagerly and hint the first (lazy loading delayed mobile LCP by
    // ~1.1 s). ponytail: 1.5 viewports covers phones where the grid starts at the fold.
    var aboveFold = host.getBoundingClientRect().top < (window.innerHeight || 800) * 1.5;
    for (var i = 0; i < events.length && i < lim; i++) {
      var card = Drop.ecard(events[i]);
      var art = aboveFold && i < 4 && card.querySelector('img.wsc__img');
      if (art) {
        art.loading = 'eager';
        // Cards 2-4 stay eager (no lazy delay) but yield bandwidth to the LCP card: four
        // 200 KB originals from third-party hosts otherwise race it on a slow link.
        art.fetchPriority = i === 0 ? 'high' : 'low';
      }
      host.appendChild(card);
      ids.push(events[i].id);
    }
    // Going pill: fetched after cards land so a slow/failed count never blocks render.
    Drop.fetchGoingCounts(ids).then(function (counts) {
      for (var id in counts) {
        if (counts[id] < 2) continue; // ponytail: hide low counts — an empty room isn't social proof
        var card = host.querySelector('[data-event-id="' + id + '"]');
        if (card) card.appendChild(el('span', 'wsc__going', counts[id] + ' going'));
      }
    });
  };

  // ---- Nav: drawer, location popover, search ------------------------------
  Drop.reflectCity = function (city) {
    var locLabels = doc.querySelectorAll('.loc-city');
    for (var i = 0; i < locLabels.length; i++) locLabels[i].textContent = city;
    // Name the pickers with the city they show (WCAG 2.5.3 label in name).
    var pickers = doc.querySelectorAll('.loc-wrap > .locchip, .city-head-btn'); // not #use-loc
    for (var j = 0; j < pickers.length; j++) pickers[j].setAttribute('aria-label', city + ', change location');
  };

  // Binds the Prism .wn nav (replaces the old .site-nav — see shell.css).
  function initNav() {
    var nav = doc.querySelector('.wn');
    if (!nav) return;

    // Reflect current city into every location label — nav pill AND in-page
    // eyebrows/headings ("Near <city>", "Happening in <city>"), not just the nav.
    Drop.reflectCity(Drop.city());

    // Hamburger → mobile drawer (.mnav). Inline `display` toggle — the drawer
    // markup ships with `style="display:none"` so it stays hidden on desktop
    // regardless of shell.css's mobile media query forcing `.mnav{display:block}`.
    var burger = nav.querySelector('[data-nav-menu]');
    var drawer = doc.getElementById('nav-drawer');
    if (burger && drawer) {
      var closeEls = drawer.querySelectorAll('[data-nav-close]');
      function onDrawerKey(e) { if (e.key === 'Escape') closeDrawer(); }
      function openDrawer() {
        drawer.style.display = 'block'; burger.setAttribute('aria-expanded', 'true');
        doc.addEventListener('keydown', onDrawerKey);
        var first = drawer.querySelector('a[href], button');
        if (first) first.focus();
      }
      function closeDrawer() {
        if (drawer.style.display === 'none') return;
        drawer.style.display = 'none'; burger.setAttribute('aria-expanded', 'false');
        doc.removeEventListener('keydown', onDrawerKey);
        burger.focus();
      }
      burger.addEventListener('click', openDrawer);
      for (var d = 0; d < closeEls.length; d++) closeEls[d].addEventListener('click', closeDrawer);
    }

    // Location popover(s) — the nav pill AND any inline heading dropdown (e.g.
    // index.html's "Happening in {city}") share Drop.city()/Drop.setCity();
    // picking a city from either reloads the page, so both re-render in sync
    // and the live event grid re-filters through the same fetch path.
    var locWraps = doc.querySelectorAll('.loc-wrap');
    for (var w = 0; w < locWraps.length; w++) bindCityPicker(locWraps[w]);

    // Search forms → events.html?q= (nav search + any in-page search form).
    // Forms with their own action (the /search page) submit natively.
    var searches = doc.querySelectorAll('form[role="search"]:not([action])');
    for (var s = 0; s < searches.length; s++) {
      searches[s].addEventListener('submit', function (e) {
        e.preventDefault();
        var input = this.querySelector('input[type="search"], input[name="q"]');
        var val = input ? input.value.trim() : '';
        var url = '/events?city=' + encodeURIComponent(Drop.city());
        if (val) url += '&q=' + encodeURIComponent(val);
        location.href = url;
      });
    }

    // Typeahead on every search input (nav + in-page search fields).
    var searchInputs = doc.querySelectorAll('input[type="search"]');
    for (var t = 0; t < searchInputs.length; t++) Drop.typeahead(searchInputs[t]);

    // Mobile search icon — reveals the nav search row (icon-only otherwise; see
    // shell.css .wn.search-open override of the mobile `.wn__search-inline` hide).
    var searchToggle = nav.querySelector('[data-nav-search]');
    if (searchToggle) {
      searchToggle.addEventListener('click', function () {
        // Pages with their own search (venues) route the icon there instead of
        // opening the overlay row, which would cover the page heading.
        var pageSearch = doc.querySelector('[data-page-search]');
        if (pageSearch) {
          pageSearch.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
          pageSearch.focus({ preventScroll: true });
          return;
        }
        var open = nav.classList.toggle('search-open');
        searchToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) { var f = nav.querySelector('.wn__search-inline input'); if (f) f.focus(); }
      });
    }
  }

  // Wires one city-picker trigger + its .loc-pop dropdown inside a .loc-wrap.
  // Reused for the nav's .locchip pill and the heading's .city-head-btn.
  function bindCityPicker(wrap) {
    var btn = wrap.querySelector('.locchip, .city-head-btn');
    var pop = wrap.querySelector('.loc-pop');
    if (!btn || !pop) return;
    buildCityList(pop);
    function closePop() { pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); }
    function openPop() {
      pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
      if (pop._filter) { pop._filter.value = ''; pop._filter.dispatchEvent(new Event('input')); }
    }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (pop.hidden) openPop(); else closePop();
    });
    pop.addEventListener('click', function (e) {
      var opt = e.target.closest('[data-city]');
      if (!opt) return;
      Drop.setCity(opt.getAttribute('data-city'));
      // Refetch by reload — pages read Drop.city() on load. Simple + correct.
      location.reload();
    });
    doc.addEventListener('click', function () { if (!pop.hidden) closePop(); });
    doc.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { if (!pop.hidden) { closePop(); btn.focus(); } }
    });
  }

  function buildCityList(pop) {
    if (pop._built) return;
    pop._built = true;

    // Type-to-filter box — also accepts any free-typed city on Enter, so the
    // picker isn't capped to the list.
    var box = el('div', 'loc-filter');
    var input = el('input');
    input.type = 'text'; // not "search" — the global typeahead binds to those
    input.placeholder = 'Type any city…';
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Filter cities or type your own');
    box.appendChild(input);
    pop.insertBefore(box, pop.firstChild);
    pop._filter = input;

    var ul = pop.querySelector('ul') || pop.appendChild(el('ul'));
    var cities = Drop.CITIES; // instant paint; replaced by the live list below

    function renderList() {
      ul.innerHTML = '';
      var cur = Drop.city();
      var f = input.value.trim().toLowerCase();
      var all = [Drop.ALL_CITIES].concat(cities).filter(function (c) {
        return !f || c.toLowerCase().indexOf(f) !== -1;
      });
      for (var i = 0; i < all.length; i++) {
        var li = el('li');
        var b = el('button', 'loc-opt', all[i]);
        b.type = 'button';
        b.setAttribute('data-city', all[i]);
        if (all[i] === cur) { b.setAttribute('aria-current', 'true'); b.classList.add('sel'); }
        li.appendChild(b);
        ul.appendChild(li);
      }
    }

    input.addEventListener('click', function (e) { e.stopPropagation(); });
    input.addEventListener('input', renderList);
    input.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      // Exact match in the list wins (normalizes case), else the typed text
      // verbatim — "Springfield" must never silently become "West Springfield"
      // just because a substring match sorts first. Empty input keeps the old
      // first-suggestion behavior.
      var typed = input.value.trim();
      var opts = ul.querySelectorAll('[data-city]');
      var exact = null;
      for (var i = 0; i < opts.length; i++) {
        if (opts[i].getAttribute('data-city').toLowerCase() === typed.toLowerCase()) { exact = opts[i]; break; }
      }
      if (exact) Drop.setCity(exact.getAttribute('data-city'));
      else if (typed) Drop.setCity(typed); // free text — any city, even unlisted
      else {
        var first = ul.querySelector('[data-city]');
        if (!first) return;
        Drop.setCity(first.getAttribute('data-city'));
      }
      location.reload();
    });

    renderList();
    Drop.fetchCities().then(function (list) { cities = list; renderList(); });
  }

  // ---- Search typeahead ----------------------------------------------------
  // Attach a suggestions dropdown to a search <input>. Queries live events +
  // artists (debounced), renders links, supports ↑/↓/Enter/Escape. The input's
  // parent box becomes the positioning context.
  Drop.typeahead = function (input) {
    if (!input || input._ta) return;
    input._ta = true;
    var box = input.parentNode;
    box.style.position = 'relative';
    var pop = el('div', 'ta-pop');
    pop.setAttribute('role', 'listbox');
    pop.hidden = true;
    box.appendChild(pop);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'false');
    var timer = null, seq = 0, active = -1;

    function close() {
      pop.hidden = true; active = -1;
      input.setAttribute('aria-expanded', 'false');
    }
    function rows() { return pop.querySelectorAll('.ta-row'); }
    function highlight(i) {
      var r = rows();
      if (!r.length) return;
      active = (i + r.length) % r.length;
      for (var k = 0; k < r.length; k++) r[k].classList.toggle('is-active', k === active);
    }
    function render(q, events, artists, cities) {
      pop.innerHTML = '';
      function row(href, primary, secondary) {
        var a = el('a', 'ta-row');
        a.href = href;
        a.appendChild(el('span', 'ta-primary', primary));
        if (secondary) a.appendChild(el('span', 'ta-secondary', secondary));
        // mousedown beats the input's blur, so the click still navigates.
        a.addEventListener('mousedown', function (e) { e.preventDefault(); location.href = href; });
        pop.appendChild(a);
      }
      (cities || []).slice(0, 3).forEach(function (c) {
        row('/events?city=' + encodeURIComponent(c), c, 'City');
      });
      (events || []).slice(0, 5).forEach(function (ev) {
        row(Drop.eventPath(ev), ev.title,
          [Drop.fmtDate(ev.date, ev.time_tbd), ev.venue_name].filter(Boolean).join(' · '));
      });
      (artists || []).slice(0, 4).forEach(function (a) {
        row(Drop.artistPath(a), a.name, 'Artist');
      });
      row('/events?city=' + encodeURIComponent(Drop.city()) + '&q=' + encodeURIComponent(q),
        'Search “' + q + '”', 'All events');
      row('/search?q=' + encodeURIComponent(q), 'Shows, artists and venues for “' + q + '”', 'Everywhere');
      pop.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      active = -1;
    }
    function lookup() {
      var q = input.value.trim();
      if (q.length < 2) { close(); return; }
      var mySeq = ++seq;
      Promise.all([
        Drop.fetchEvents({ city: Drop.city(), q: q, limit: 5 }),
        Drop.searchArtists(q, 4),
        Drop.fetchCities()
      ]).then(function (r) {
        if (mySeq !== seq || input.value.trim() !== q) return; // stale response
        var ql = q.toLowerCase();
        var cities = (r[2] || []).filter(function (c) { return c.toLowerCase().indexOf(ql) !== -1; });
        render(q, r[0], r[1], cities);
      }).catch(function () { close(); });
    }

    input.addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(lookup, 250);
    });
    input.addEventListener('keydown', function (e) {
      if (pop.hidden) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); highlight(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(active - 1); }
      else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); location.href = rows()[active].href; }
      else if (e.key === 'Escape') { close(); }
    });
    input.addEventListener('blur', function () { setTimeout(close, 120); });
  };

  // ---- Rails: prev/next arrows -------------------------------------------
  function initRails() {
    var rails = doc.querySelectorAll('[data-rail]');
    for (var i = 0; i < rails.length; i++) bindRail(rails[i]);
  }
  function bindRail(wrap) {
    var track = wrap.querySelector('.rail');
    var prev = wrap.querySelector('.rail-btn.prev');
    var next = wrap.querySelector('.rail-btn.next');
    if (!track) return;
    function step() { return Math.max(280, Math.round(track.clientWidth * 0.8)); }
    function update() {
      if (!prev || !next) return;
      var max = track.scrollWidth - track.clientWidth - 2;
      prev.disabled = track.scrollLeft <= 2;
      next.disabled = track.scrollLeft >= max;
      var atEnds = prev.disabled && next.disabled; // nothing to scroll
      if (prev) prev.hidden = atEnds;
      if (next) next.hidden = atEnds;
    }
    if (prev) prev.addEventListener('click', function () { track.scrollBy({ left: -step(), behavior: scrollBehavior() }); });
    if (next) next.addEventListener('click', function () { track.scrollBy({ left: step(), behavior: scrollBehavior() }); });
    track.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    // Re-check after cards land (observe child changes once).
    var mo = new MutationObserver(update);
    mo.observe(track, { childList: true });
    update();
  }

  // ---- download-the-app buttons -------------------------------------------
  var APP_STORE_URL = 'https://apps.apple.com/us/app/drop-edm-events/id6790662825', PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=app.resonanceventures.drop';
  function initDownloadBtns() {
    var ua = navigator.userAgent || '';
    var ios = /iPhone|iPad|iPod/i.test(ua);
    if (!ios && !/Android/i.test(ua)) return;
    doc.querySelectorAll('[data-app-download]').forEach(function (a) {
      // Store attribution by surface: App Store campaign (provider token pt,
      // campaign ct) → App Analytics; Play install referrer → Play Console.
      a.href = ios ? APP_STORE_URL + '?pt=129160185&ct=site-' + (a.getAttribute('data-app-download') || 'website') + '&mt=8' : PLAY_STORE_URL + '&referrer=' + encodeURIComponent(
        'utm_source=trydropapp.com&utm_medium=' + (a.getAttribute('data-app-download') || 'website') + '&utm_campaign=web_download');
    });
  }

  // Carry only bounded attribution across the public -> account host boundary.
  // Route identity is derived from the public path, never display query text.
  function initSignupAttributionLinks() {
    var params = new URLSearchParams(location.search);
    var creator = String(params.get('creator') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    var ref = params.get('ref') || '';
    var uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    var sources = new Set(['creator','crew_invite','event_invite','event_share','friend_invite','invite_screen','plan_share','qr','recap_share','seen_history','show_memories','upcoming_share','wrapped']);
    var validCreator = /^[A-Z0-9]{4,24}$/.test(creator) ? creator : '';
    var source = validCreator ? 'creator' : (sources.has(params.get('src')) ? params.get('src') : '');
    var route = location.pathname.match(/^\/(event|plan)\/([0-9a-f-]{36})(?:\/|$)/i);
    var kind = route && uuid.test(route[2]) ? route[1].toLowerCase() : params.get('kind');
    var target = route && uuid.test(route[2]) ? route[2].toLowerCase() : params.get('target');
    if (kind !== 'event' && kind !== 'plan' && kind !== 'signup') kind = ref && uuid.test(ref) ? 'signup' : '';
    if ((kind === 'event' || kind === 'plan') && !uuid.test(target || '')) { kind = ''; target = ''; }
    if (kind === 'signup') target = '';
    if (!uuid.test(ref)) ref = '';
    if (!ref) { source = ''; kind = ''; target = ''; }
    if (!validCreator && !ref && !source) return;
    // App Store installs lose the invite, a web account keeps it: invitees on the home page are told to sign up here first.
    var heroSub = ref && kind === 'signup' ? doc.querySelector('.hero .hero-sub') : null;
    if (heroSub) {
      heroSub.textContent = "You're invited to Drop. Create your account here first so the invite stays linked to you, then get the app and log in.";
      var heroCta = doc.querySelector('.hero .hero-cta a[href^="https://app.trydropapp.com/?mode=signup"]');
      if (heroCta) heroCta.textContent = 'Create your account';
    }
    doc.querySelectorAll('a[href^="https://app.trydropapp.com/?mode=signup"]').forEach(function (link) {
      var url = new URL(link.href);
      if (validCreator) url.searchParams.set('creator', validCreator);
      if (ref) url.searchParams.set('ref', ref.toLowerCase());
      if (source) url.searchParams.set('src', source);
      if (ref && kind) url.searchParams.set('kind', kind);
      if (target) url.searchParams.set('target', target);
      link.href = url.toString();
    });
  }

  // ---- Conversion counts (first-party, consent-gated) ----------------------
  // Ticket CTA (rel~=sponsored) and app-store clicks → a body-less beacon to
  // /e/<name>/<detail>/<surface> (allowlist: src/track.mjs). No cookies or
  // ids. Described in /privacy#cookies (approved 2026-10-20, APPROVALS W21).
  Drop.TRACKING = true;
  var VENDORS = [['ticketmaster', 'ticketmaster'], ['livenation', 'ticketmaster'], ['axs.com', 'axs'], ['etix', 'etix'], ['prf.hn', 'etix'],
    ['seetickets', 'seetickets'], ['eventbrite', 'eventbrite'], ['dice.fm', 'dice'], ['tixr', 'tixr'], ['seatgeek', 'seatgeek'],
    ['stubhub', 'stubhub'], ['ticketweb', 'ticketweb'], ['showclix', 'showclix'], ['ticketsauce', 'ticketsauce']];
  var SURFACES = ['events', 'event', 'venues', 'venue', 'artists', 'artist', 'city', 'genre', 'search', 'download', 'link', 'guides', 'about', 'promoters', 'creators'];
  function surface() {
    var first = (location.pathname.split('/')[1] || '').replace(/\.html$/, '');
    return first === '' || first === 'index' ? 'home' : SURFACES.indexOf(first) !== -1 ? first : 'other';
  }
  Drop.track = function (name, detail) {
    try {
      if (!Drop.TRACKING || !window.DropConsent || !window.DropConsent.allowsAnalytics() || !window.fetch) return false;
      fetch('/e/' + name + '/' + detail + '/' + surface(), { method: 'POST', body: '', keepalive: true, referrerPolicy: 'no-referrer', credentials: 'omit' }).catch(function () {});
      return true;
    } catch (e) { return false; }
  };
  function initConversionCounts() {
    doc.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      var href = a.href || '';
      if (/(^|\s)sponsored(\s|$)/.test(a.rel || '')) {
        var host = ''; try { host = new URL(href).hostname; } catch (err) {}
        var vendor = 'other';
        for (var i = 0; i < VENDORS.length; i++) if (host.indexOf(VENDORS[i][0]) !== -1) { vendor = VENDORS[i][1]; break; }
        Drop.track('ticket_click', vendor);
      } else if (a.hasAttribute('data-app-download') || /apps\.apple\.com|play\.google\.com/.test(href)) {
        Drop.track('app_store_click', /play\.google\.com/.test(href) ? 'android' : /apps\.apple\.com/.test(href) ? 'ios' : 'web');
      }
    }, true);
  }

  // ---- boot ---------------------------------------------------------------
  function boot() { initNav(); initRails(); initDownloadBtns(); initSignupAttributionLinks(); initConversionCounts(); }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', boot);
  else boot();
  Drop.initRails = initRails; // pages that inject rails later can re-bind
})();
