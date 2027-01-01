/* Drop — data layer. Live catalog from the app's public (anon-readable) Supabase.
   No build step, no modules: everything hangs off window.Drop and is reused by every
   page. The publishable key is public by design (row-level security governs access);
   safe to ship in client JS. */
(function () {
  var Drop = (window.Drop = window.Drop || {});

  var SUPA_URL = 'https://ebccwnkmsnhbljxxxdej.supabase.co';
  var SUPA_KEY = 'sb_publishable_ZMsNcfhfqsGgyvsdBDTKHg__h8SDZyd';
  var REST = SUPA_URL + '/rest/v1/';
  var FUNCTIONS = SUPA_URL + '/functions/v1/';

  // Location — client-side choice, persisted. Denver is the home market.
  // Markets = US catalog cities with >=20 upcoming published shows (event_cities, 2026-10-18).
  var CITIES = ['Denver', 'Los Angeles', 'Seattle', 'Portland', 'San Diego',
    'Brooklyn', 'New York', 'Chicago', 'Dallas', 'Austin', 'Boston',
    'Las Vegas', 'San Francisco', 'Houston', 'Phoenix', 'Atlanta', 'Cambridge',
    'Washington', 'Miami', 'Detroit', 'Philadelphia', 'Columbus', 'Charlotte'];
  Drop.CITIES = CITIES;
  Drop.ALL_CITIES = 'All cities';

  // A link's ?city= ends up as page text (nav, headings), so it is honoured only
  // for a known market, "All cities", or the city this visitor picked themselves;
  // a crafted link falls back to their saved city.
  Drop.city = function () {
    var selected = new URLSearchParams(location.search).get('city');
    var saved = Drop.savedCity();
    if (!selected) return saved;
    if (Drop.knownCity(selected)) return Drop.knownCity(selected);
    if (selected === Drop.ALL_CITIES || selected.toLowerCase() === saved.toLowerCase()) return selected;
    return saved;
  };
  // Display-safe city: a link's ?city= is shown as page text only when it is a
  // known market (anyone can craft a link); otherwise the visitor's saved city.
  Drop.knownCity = function (value) {
    var v = String(value || '').trim().toLowerCase();
    for (var i = 0; i < CITIES.length; i++) if (CITIES[i].toLowerCase() === v) return CITIES[i];
    return null;
  };
  Drop.savedCity = function () {
    try { return localStorage.getItem('drop.city') || 'Denver'; }
    catch (e) { return 'Denver'; } // ponytail: private-mode localStorage throws — default
  };
  Drop.setCity = function (c) {
    try { localStorage.setItem('drop.city', c); } catch (e) {}
    var url = new URL(location.href);
    if (url.searchParams.has('city') || /^\/events(?:\.html)?$/.test(url.pathname)) {
      url.searchParams.set('city', c);
      history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    return c;
  };

  // Every city with upcoming events (event_cities view, busiest first) —
  // cached per page load. Falls back to the static shortlist offline.
  var citiesCache = null;
  Drop.fetchCities = function () {
    if (citiesCache) return Promise.resolve(citiesCache);
    return get('event_cities?select=city&order=n.desc,city.asc')
      .then(function (rows) {
        citiesCache = rows.map(function (r) { return r.city; });
        return citiesCache;
      })
      .catch(function () { return CITIES; });
  };

  // Exact current count of every published Drop event, including past shows.
  Drop.fetchPublishedEventCount = function () {
    return get('events?' + q({ select: 'id', status: 'eq.published', limit: 1 }), { count: true })
      .then(function (result) {
        var events = result && result.total;
        if (!Number.isSafeInteger(events) || events < 0) throw new Error('published event count unavailable');
        return events;
      });
  };

  // ---- REST helper --------------------------------------------------------
  function todayISO() {
    // Start-of-today so events later today still show.
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.toISOString();
  }

  function q(params) {
    var parts = [];
    for (var k in params) {
      if (params[k] === undefined || params[k] === null || params[k] === '') continue;
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
    }
    // Lineups come back in billing order (mirrors src/entity-seo.mjs query()).
    var select = String(params.select || '');
    if (select.indexOf('event_artists(') !== -1) {
      parts.push((/\bevents[!(]/.test(select) ? 'events.' : '') + 'event_artists.order=position.asc');
    }
    return parts.join('&');
  }

  Drop.slugify = function (value) {
    return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '').slice(0, 80) || 'drop';
  };
  Drop.eventPath = function (event) {
    return '/event/' + encodeURIComponent(event.id) + '/' + Drop.slugify(event.title);
  };
  Drop.venuePath = function (venue) {
    var id = venue.venue_id || venue.id;
    return id ? '/venue/' + encodeURIComponent(id) + '/' + Drop.slugify([venue.name || venue.venue_name, venue.city].filter(Boolean).join(' '))
      // No venue id → no venue page exists; search its shows instead of a 404.
      : '/events?q=' + encodeURIComponent(venue.name || venue.venue_name || '');
  };
  Drop.artistPath = function (artist) {
    return '/artist/' + encodeURIComponent(artist.id) + '/' + Drop.slugify(artist.name);
  };

  function get(path, opts) {
    var headers = { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY };
    if (opts && opts.count) headers.Prefer = 'count=exact';
    return fetch(REST + path, { headers: headers, referrerPolicy: 'no-referrer' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json().then(function (rows) {
        if (!(opts && opts.count)) return rows;
        // Content-Range: "0-23/1234" — the /N tail is the exact total.
        var cr = r.headers.get('content-range') || '';
        var total = cr.indexOf('/') !== -1 ? parseInt(cr.split('/')[1], 10) : NaN;
        return { rows: rows, total: isNaN(total) ? null : total };
      });
    });
  }

  // Creator applications are tied to the signed-in Drop account. Reads the same
  // stored session as /app/ (same origin, default storage key); null when signed out.
  // supabase.js loads on first use so it stays out of the page-weight budget.
  var authClient = null;
  function loadSupabase() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = '/vendor/supabase.js';
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
  }
  Drop.accessToken = function () {
    return loadSupabase().then(function () {
      authClient = authClient || window.supabase.createClient(SUPA_URL, SUPA_KEY, {
        auth: { persistSession: true, autoRefreshToken: false, detectSessionInUrl: false }
      });
      return authClient.auth.getSession().then(function (r) {
        return (r && r.data && r.data.session && r.data.session.access_token) || null;
      }, function () { return null; });
    });
  };

  Drop.submitCreatorApplication = function (application, accessToken) {
    return fetch(FUNCTIONS + 'submit-creator-application', {
      method: 'POST',
      headers: {
        apikey: SUPA_KEY,
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json',
      },
      referrerPolicy: 'no-referrer',
      body: JSON.stringify(application)
    }).then(function (r) {
      if (!r.ok) {
        var error = new Error('HTTP ' + r.status);
        error.status = r.status;
        throw error;
      }
      return r.json();
    });
  };

  var EVENT_COLS =
    'id,title,description,date,end_date,venue_id,venue_name,venue_address,city,state,image_url,ticket_url,' +
    'price_min,price_max,currency,is_festival,time_tbd,timezone,status,lifecycle_status,ticket_status,created_at,lat,lng';
  var EVENT_SELECT = EVENT_COLS + ',event_artists(artists(id,name,genres,image_url))';

  // ---- Public fetchers ----------------------------------------------------
  // opts: {city, genre, q, venue, from, to, festival, limit, offset, sort}
  var NOT_A_SHOW = 'not.ilike.*pick*up spot*';
  // Lists hide cancelled/postponed shows, as the app does; fetchEvent keeps them reachable by link.
  Drop.fetchEvents = function (opts) {
    opts = opts || {};
    var params = {
      select: EVENT_SELECT,
      status: 'eq.published',
      // Party-bus pickup listings aren't shows (src/entity-seo.mjs NOT_A_SHOW).
      title: NOT_A_SHOW,
      lifecycle_status: 'eq.scheduled',
      order: opts.sort === 'new' ? 'created_at.desc' : 'date.asc',
      limit: opts.limit || 24
    };
    if (opts.offset) params.offset = opts.offset;

    // date window — default: from start-of-today forward.
    params.date = 'gte.' + (opts.from || todayISO());

    if (opts.to) params.and = '(date.lte.' + opts.to + ')';
    // City: exact match unless "All cities".
    if (opts.city && opts.city !== Drop.ALL_CITIES) {
      params.city = 'ilike.' + opts.city; // ilike = case-insensitive exact (no wildcards)
    }
    if (opts.venue) params.venue_name = 'ilike.' + opts.venue;
    if (opts.festival) params.is_festival = 'is.true';
    // Keyword: search title OR venue OR city via `or=`.
    if (opts.q) {
      var s = '*' + opts.q + '*';
      params.or = '(title.ilike.' + s + ',venue_name.ilike.' + s + ',city.ilike.' + s + ')';
    }

    var url = 'events?' + q(params);
    // Genre isn't a column — filter client-side after fetch (genres live on artists).
    // opts.count: true → resolves { rows, total } (total = server count BEFORE the
    // client-side genre refinement; pagers should hide "of Y" while a genre is set).
    return get(url, { count: !!opts.count }).then(function (res) {
      var rows = (opts.count ? res.rows : res) || [];
      if (opts.genre && (!Array.isArray(opts.genre) || opts.genre.length)) {
        // String or array (multi-select) — an event passes if it matches ANY pick.
        var wants = (Array.isArray(opts.genre) ? opts.genre : [opts.genre])
          .map(function (s) { return String(s).toLowerCase(); });
        rows = rows.filter(function (ev) {
          var bucket = Drop.genreOf(ev).toLowerCase();
          return wants.some(function (want) {
            if (bucket === want) return true;
            // Raw tag from the any-genre dropdown — match the lineup's genre tags.
            return (ev.event_artists || []).some(function (ea) {
              var a = ea.artists;
              return a && (a.genres || []).some(function (g) { return String(g).toLowerCase() === want; });
            });
          });
        });
      }
      return opts.count ? { rows: rows, total: res.total } : rows;
    });
  };

  // PostgREST caps responses at 1,000 rows. Venue/artist directories need the
  // full live catalog, so page until the server returns a short batch.
  Drop.fetchAllEvents = function (opts) {
    opts = Object.assign({}, opts || {});
    var rows = [], offset = opts.offset || 0;
    function next() {
      return Drop.fetchEvents(Object.assign({}, opts, { limit: 1000, offset: offset })).then(function (page) {
        rows = rows.concat(page);
        if (page.length < 1000) return rows;
        offset += 1000;
        return next();
      });
    }
    return next();
  };

  // A multi-day festival remains discoverable until its authored end time.
  // Keep this separate from fetchEvents so ordinary event pagination/counting
  // stays a single stable query while festival rails can include day 2/day 3.
  Drop.fetchFestivals = function (opts) {
    opts = opts || {};
    var startOfToday = todayISO();
    var now = new Date().toISOString();
    var limit = opts.limit || 1000;
    var common = {
      select: EVENT_SELECT,
      status: 'eq.published',
      lifecycle_status: 'eq.scheduled',
      is_festival: 'is.true',
      order: 'date.asc,id.asc',
      limit: limit
    };
    var future = Object.assign({}, common, { date: 'gte.' + startOfToday });
    var ongoing = Object.assign({}, common, {
      date: 'lt.' + startOfToday,
      end_date: 'gte.' + now
    });

    return Promise.all([
      get('events?' + q(future)),
      get('events?' + q(ongoing))
    ]).then(function (results) {
      var byId = {};
      results[0].concat(results[1]).forEach(function (event) { byId[event.id] = event; });
      return Object.keys(byId).map(function (id) { return byId[id]; })
        .sort(function (a, b) {
          var byDate = String(a.date || '').localeCompare(String(b.date || ''));
          return byDate || String(a.id || '').localeCompare(String(b.id || ''));
        })
        .slice(0, limit);
    });
  };

  Drop.eventOverlapsWindow = function (event, fromMs, toMs) {
    var start = Date.parse(event && event.date);
    if (!Number.isFinite(start)) return false;
    var end = start;
    if (event.is_festival && event.end_date) {
      var parsedEnd = Date.parse(event.end_date);
      if (Number.isFinite(parsedEnd)) end = Math.max(start, parsedEnd);
    }
    return start <= toMs && end >= fromMs;
  };

  // Distinct venues with upcoming shows, optionally city-scoped — feeds the
  // filter comboboxes so "every option" really is every option, not one page's.
  Drop.fetchVenues = function (city) {
    var params = { select: 'venue_name', status: 'eq.published', lifecycle_status: 'eq.scheduled', date: 'gte.' + todayISO(), limit: 1000 };
    if (city && city !== Drop.ALL_CITIES) params.city = 'ilike.' + city;
    return get('events?' + q(params)).then(function (rows) {
      var seen = {}, names = [];
      (rows || []).forEach(function (r) {
        if (r.venue_name && !seen[r.venue_name]) { seen[r.venue_name] = true; names.push(r.venue_name); }
      });
      return names.sort();
    }).catch(function () { return []; });
  };

  // Genre catalog with upcoming-show counts (event_genres view, busiest first) —
  // cached per page load. Empty array on failure; callers keep their static set.
  var genresCache = null;
  Drop.fetchGenres = function () {
    if (genresCache) return Promise.resolve(genresCache);
    return get('event_genres?select=genre,n&order=n.desc,genre.asc')
      .then(function (rows) { genresCache = rows || []; return genresCache; })
      .catch(function () { return []; });
  };

  Drop.fetchEvent = function (id) {
    return get('events?' + q({ select: EVENT_SELECT, id: 'eq.' + id, status: 'eq.published', limit: 1 }))
      .then(function (rows) {
        if (!rows || !rows.length) throw new Error('not found');
        return rows[0];
      });
  };

  // One saved recap's public card (shared_recap_card RPC): event facts plus the sharer's
  // first name only when they made their profile and history public. Null when unavailable.
  Drop.fetchSharedRecap = function (id) {
    return fetch(REST + 'rpc/shared_recap_card', {
      method: 'POST',
      headers: { apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_id: id }),
      referrerPolicy: 'no-referrer',
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json().then(function (rows) { return (rows && rows[0]) || null; });
    });
  };

  // Name-prefix + substring artist lookup for the search typeahead.
  Drop.searchArtists = function (query, limit) {
    return get('artists?' + q({
      select: 'id,name,image_url',
      name: 'ilike.*' + query + '*',
      order: 'name.asc',
      limit: limit || 4
    }));
  };

  Drop.fetchArtist = function (id) {
    var artistP = get('artists?' + q({ select: 'id,name,genres,image_url,merch_url,website_url,verified', id: 'eq.' + id, limit: 1 }));
    // Upcoming events for this artist, starting from its event_artists rows
    // (indexed on artist_id) — the events-first `!inner` shape probed every
    // upcoming event (mirrors src/entity-seo.mjs getArtist). The nested embed
    // still carries only this artist.
    var evP = get('event_artists?' + q({
      select: 'events!inner(' + EVENT_COLS + ',event_artists(artists(id,name,genres,image_url)))',
      artist_id: 'eq.' + id,
      'events.status': 'eq.published',
      'events.lifecycle_status': 'eq.scheduled',
      'events.date': 'gte.' + todayISO(),
      'events.event_artists.artist_id': 'eq.' + id,
      order: 'events(date).asc,events(id).asc',
      limit: 1000
    }));
    return Promise.all([artistP, evP]).then(function (r) {
      if (!r[0] || !r[0].length) throw new Error('not found');
      return { artist: r[0][0], events: (r[1] || []).map(function (link) { return link.events; }) };
    });
  };

  // Anon-safe aggregate "going" counts — one batched RPC call for a list of event
  // ids. Server returns event_id+count only (no per-user rows); see
  // drop-backend/migrations/0004_event_going_counts.sql.
  Drop.fetchGoingCounts = function (ids) {
    ids = (ids || []).filter(Boolean);
    if (!ids.length) return Promise.resolve({});
    return fetch(REST + 'rpc/event_going_counts', {
      method: 'POST',
      headers: {
        apikey: SUPA_KEY, Authorization: 'Bearer ' + SUPA_KEY,
        'Content-Type': 'application/json'
      },
      referrerPolicy: 'no-referrer',
      body: JSON.stringify({ event_ids: ids })
    }).then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        var map = {};
        (rows || []).forEach(function (row) { map[row.event_id] = row.going_count; });
        return map;
      })
      .catch(function () { return {}; }); // ponytail: social proof is decorative, never block the card
  };

  Drop.fetchVenue = function (name, city) {
    var params = {
      select: EVENT_SELECT,
      status: 'eq.published',
      lifecycle_status: 'eq.scheduled',
      date: 'gte.' + todayISO(),
      venue_name: 'ilike.' + name,
      order: 'date.asc',
      limit: 1000
    };
    if (city) params.city = 'ilike.' + city;
    return get('events?' + q(params)).then(function (rows) {
      rows = rows || [];
      if (!rows.length) throw new Error('not found');
      var e0 = rows[0];
      return { venue: { id: e0.venue_id, name: e0.venue_name, city: e0.city, state: e0.state, address: e0.venue_address }, events: rows };
    });
  };

  Drop.fetchVenueById = function (id) {
    return get('events?' + q({
      select: EVENT_SELECT,
      status: 'eq.published',
      lifecycle_status: 'eq.scheduled',
      date: 'gte.' + todayISO(),
      venue_id: 'eq.' + id,
      order: 'date.asc',
      limit: 1000
    })).then(function (rows) {
      rows = rows || [];
      if (!rows.length) throw new Error('not found');
      var e0 = rows[0];
      return { venue: { id: e0.venue_id, name: e0.venue_name, city: e0.city, state: e0.state, address: e0.venue_address }, events: rows };
    });
  };

  // ---- Derived / formatting ----------------------------------------------
  // Genre bucket → used for label AND prism-art tint class.
  var GENRE_MAP = [
    { cls: 'g-bass', label: 'Bass', keys: ['bass', 'dubstep', 'riddim', 'trap'] },
    { cls: 'g-techno', label: 'Techno', keys: ['techno', 'hard techno', 'hardstyle'] },
    { cls: 'g-house', label: 'House', keys: ['house', 'melodic', 'tech house', 'deep house', 'progressive', 'trance', 'edm', 'electronic', 'dance'] },
    { cls: 'g-dnb', label: 'Drum & Bass', keys: ['drum and bass', 'drum & bass', 'dnb', 'd&b', 'jungle', 'breaks', 'breakbeat'] },
    { cls: 'g-hiphop', label: 'Hip-Hop', keys: ['hip hop', 'hip-hop', 'rap', 'r&b', 'rnb'] },
    { cls: 'g-indie', label: 'Indie', keys: ['indie', 'rock', 'pop', 'alternative', 'folk'] }
  ];

  // Genre strings too vague to bucket on their own — only match these when no
  // artist genre matched a specific key (they'd otherwise drag everything
  // electronic into "House").
  var GENERIC_KEYS = ['edm', 'electronic', 'dance', 'pop'];
  function isGeneric(g) {
    for (var i = 0; i < GENERIC_KEYS.length; i++) {
      if (g === GENERIC_KEYS[i]) return true;
    }
    return false;
  }

  // Map a raw genre string to a bucket, or null. skipGeneric: ignore
  // catch-all genres like "edm"/"electronic" (used for the first pass).
  function bucketFor(raw, skipGeneric) {
    if (!raw) return null;
    var g = String(raw).toLowerCase();
    if (skipGeneric && isGeneric(g)) return null;
    for (var i = 0; i < GENRE_MAP.length; i++) {
      var keys = GENRE_MAP[i].keys;
      for (var j = 0; j < keys.length; j++) {
        if (skipGeneric && isGeneric(keys[j])) continue;
        if (g.indexOf(keys[j]) !== -1) return GENRE_MAP[i];
      }
    }
    return null;
  }

  // Best bucket for an event: scan EVERY genre of EVERY artist, preferring a
  // specific match (e.g. "tech house", "dubstep") over a generic one ("edm").
  // The old genres[0]-of-first-artist read misclassified most events.
  function bestBucket(ev) {
    var arts = (ev && ev.event_artists) || [];
    var pass, i, j, a, b;
    for (pass = 0; pass < 2; pass++) {
      for (i = 0; i < arts.length; i++) {
        a = arts[i].artists;
        if (!a || !a.genres) continue;
        for (j = 0; j < a.genres.length; j++) {
          b = bucketFor(a.genres[j], pass === 0);
          if (b) return b;
        }
      }
    }
    return null;
  }

  Drop.genreOf = function (ev) {
    // Festivals bucket first — a festival is always "Festivals" regardless of its
    // artists' genres, so events.html?genre=Festivals never misses them.
    if (ev && ev.is_festival) return 'Festivals';
    var b = bestBucket(ev);
    return b ? b.label : 'Live music';
  };

  // Prism-art tint class for a raw genre string (used by artist cards, which have
  // no event to derive a tint from). Falls back to the neutral prism wash.
  Drop.genreCls = function (raw) {
    var b = bucketFor(raw);
    return b ? b.cls : 'g-other';
  };

  // Only trust http(s) URLs from the API before using them as an href — guards
  // against javascript:/data: values injected into ticket_url. Returns null if unsafe.
  // Also refuses user@host links: "https://ticketmaster.com:x@evil.example/" shows a
  // trusted seller name and opens another site.
  Drop.safeUrl = function (u) {
    if (!/^https?:\/\//i.test(u || '')) return null;
    try {
      var parsed = new URL(u);
      return parsed.username || parsed.password ? null : u;
    } catch (e) { return null; }
  };

  Drop.schemaEventStatus = function (status) {
    return {
      scheduled: 'https://schema.org/EventScheduled',
      cancelled: 'https://schema.org/EventCancelled',
      postponed: 'https://schema.org/EventPostponed'
    }[String(status || '').toLowerCase()];
  };

  Drop.schemaOfferAvailability = function (status) {
    return {
      available: 'https://schema.org/InStock',
      sold_out: 'https://schema.org/SoldOut',
      unavailable: 'https://schema.org/OutOfStock'
    }[String(status || '').toLowerCase()];
  };

  // Same rule as src/entity-seo.mjs isPastEvent, which explains it. Keep the two equal.
  Drop.isPastEvent = function (event) {
    if (!event || event.lifecycle_status === 'postponed') return false;
    var days = Number((/\b([2-9])[ -]?day (?:\w+ )?(?:pass|ticket)/i.exec(event.title) || [])[1] || 1);
    var last = Math.max(Date.parse(event.date) + (days - 1) * 864e5, Date.parse(event.end_date) || 0);
    return last < Date.now() - 36 * 3600 * 1000;
  };

  Drop.eventAvailabilityText = function (event) {
    if (event && event.lifecycle_status === 'cancelled') return 'Event canceled';
    if (event && event.lifecycle_status === 'postponed') return 'Event postponed';
    if (Drop.isPastEvent(event)) return 'This show has ended';
    return {
      available: 'Tickets available now',
      sold_out: 'Tickets sold out',
      unavailable: 'Tickets currently unavailable',
      rsvp: 'RSVP required'
    }[event && event.ticket_status] || (Drop.safeUrl(event && event.ticket_url) ? 'Check ticket availability' : 'Ticket availability not listed');
  };

  Drop.ticketActionLabel = function (event) {
    if (event && (event.lifecycle_status === 'cancelled' || event.lifecycle_status === 'postponed' || Drop.isPastEvent(event))) return 'View ticket details';
    if (event && event.ticket_status === 'available') return 'Get tickets';
    if (event && event.ticket_status === 'rsvp') return 'RSVP';
    return 'View ticket details';
  };

  // Same wording as src/entity-seo.mjs eventAppNote. Keep the two equal.
  Drop.eventAppNote = function (event) {
    if (event && event.lifecycle_status === 'cancelled') return 'Find your next show and plan it with friends in the Drop app.';
    if (Drop.isPastEvent(event)) return "Keep a history of the shows you've been to in the Drop app.";
    return 'Save this show and plan it with friends in the Drop app.';
  };

  // Same wording as src/entity-seo.mjs venueAppNote. "TBA" is a placeholder, not a venue to follow.
  Drop.venueAppNote = function (name) {
    return !String(name || '').trim() || /^\s*tba\b/i.test(name) ? 'Find your next show and plan it with friends in the Drop app.'
      : 'Follow ' + name + ' in the Drop app to see its new shows.';
  };

  // Human seller name from a ticket URL's hostname ("www.ticketmaster.com" →
  // "Ticketmaster"). Shared by the site's event page and the app shell so the
  // ticket listing is always labeled with the real seller, never a made-up one.
  var SELLERS = {
    'ticketmaster.com': 'Ticketmaster', 'axs.com': 'AXS', 'eventbrite.com': 'Eventbrite',
    'dice.fm': 'DICE', 'tixr.com': 'Tixr', 'frontgatetickets.com': 'Front Gate Tickets',
    'seetickets.us': 'See Tickets', 'seetickets.com': 'See Tickets', 'etix.com': 'Etix',
    'venuepilot.co': 'Venue Pilot', 'ticketweb.com': 'Ticketweb', 'stubhub.com': 'StubHub',
    'seatgeek.com': 'SeatGeek',
    // Affiliate/vanity hosts seen in the live catalog that would otherwise
    // produce a junk label ("Prf") from the hostname fallback.
    'etix.prf.hn': 'Etix', 'tickets.meowwolf.com': 'Meow Wolf'
  };
  Drop.sellerName = function (url) {
    try {
      var host = new URL(url).hostname.replace(/^www\./, '');
      if (SELLERS[host]) return SELLERS[host];
      var parts = host.split('.');
      var base = parts.length > 1 ? parts[parts.length - 2] : host;
      return base.charAt(0).toUpperCase() + base.slice(1);
    } catch (e) { return 'Tickets'; }
  };

  // Ticketmaster "category" art (/dam/c/) is a generic grayscale stock photo,
  // not real event artwork — prism art looks designed, the stock photo doesn't.
  function isTicketmasterCategoryArt(imageUrl) {
    try {
      var parsed = new URL(imageUrl);
      var host = parsed.hostname.toLowerCase();
      var ticketmasterHost = host === 'ticketm.net' || host.slice(-12) === '.ticketm.net' ||
        host === 'ticketmaster.com' || host.slice(-17) === '.ticketmaster.com';
      return ticketmasterHost && /\/dam\/c\//i.test(parsed.pathname);
    } catch (e) {
      return false;
    }
  }

  Drop.isRealArtUrl = function (imageUrl) {
    if (!imageUrl) return false;
    try {
      var parsed = new URL(imageUrl);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    } catch (e) {
      return false;
    }
    return !isTicketmasterCategoryArt(imageUrl);
  };

  Drop.hasRealArt = function (event) {
    return !!(event && Drop.isRealArtUrl(event.image_url));
  };

  // Full-size provider uploads (Ticketmaster _SOURCE up to 3 MB, Cloudinary
  // originals over 2 MB) → a ~800px rendition. Mirrors src/home-lcp.mjs.
  Drop.sizedArtUrl = function (imageUrl) {
    if (!Drop.isRealArtUrl(imageUrl)) return imageUrl;
    var url = new URL(imageUrl);
    if (url.hostname === 's1.ticketm.net' && /^\/dam\/a\//.test(url.pathname)) {
      url.pathname = url.pathname.replace(/_(SOURCE|TABLET_LANDSCAPE_LARGE_16_9\.jpg)$/, '_RETINA_LANDSCAPE_16_9.jpg');
    } else if (url.hostname === 'res.cloudinary.com' && !/\/image\/upload\/c_limit,w_\d+\//.test(url.pathname)) {
      url.pathname = url.pathname.replace(/\/image\/upload\//, '/image/upload/c_limit,w_800/');
    }
    return url.toString();
  };

  // Sized rendition first, original as its fallback, then the next image.
  Drop.eventArtCandidates = function (event) {
    var out = [];
    function add(url) {
      if (!Drop.isRealArtUrl(url)) return;
      [Drop.sizedArtUrl(url), url].forEach(function (u) { if (out.indexOf(u) < 0) out.push(u); });
    }
    if (!event) return out;
    add(event.image_url);
    (event.event_artists || []).forEach(function (ea) {
      add(ea.artists && ea.artists.image_url);
    });
    return out;
  };

  // Provider descriptions are HTML fragments (sometimes double-encoded).
  // Mirrors src/entity-seo.mjs plainText so client and server agree.
  var NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  function stripTags(text) {
    return text.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ').replace(/<\/?[a-z][^>]*>|<![^>]*>/gi, ' ');
  }
  // Mirrors src/entity-seo.mjs clipText.
  Drop.clipText = function (text, max) {
    if (text.length <= max) return text;
    var cut = text.slice(0, max - 1);
    var space = cut.lastIndexOf(' ');
    return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:\-–—]+$/, '') + '…';
  };
  Drop.plainText = function (value) {
    var decoded = stripTags(String(value || '')).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (match, code) {
      if (code[0] !== '#') return NAMED_ENTITIES[code.toLowerCase()] || match;
      var point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
    });
    return stripTags(decoded).replace(/\s+/g, ' ').trim();
  };

  Drop.eventArt = function (event) {
    return Drop.eventArtCandidates(event)[0] || null;
  };

  // ---- No-art fallback (spec: event-fallback-card-design-spec-2026-11-02) ----
  // One of 8 Prism pairs, seeded by event id with the app's hashString
  // (placeholderImage.ts) so a show looks the same on web and in the app.
  Drop.fallbackPair = function (event) {
    var key = String((event && (event.id || event.title)) || 'Drop');
    var hash = 0;
    for (var i = 0; i < key.length; i++) { hash = (hash << 5) - hash + key.charCodeAt(i); hash |= 0; }
    return Math.abs(hash) % 8;
  };

  // Headliner = first lineup name, else the title.
  Drop.headliner = function (event) {
    var first = (event.event_artists || []).map(function (ea) { return ea.artists && ea.artists.name; }).filter(Boolean)[0];
    return (first || event.title || '').trim();
  };

  // Approved venue photo for a no-art card. Requests inside one tick share a
  // single venue_hero_images query (RLS returns only active, unexpired rows).
  var heroReq = {}, heroPending = {}, heroTimer = null;
  function flushHeroes() {
    var ids = Object.keys(heroPending), resolvers = heroPending;
    heroPending = {};
    get('venue_hero_images?' + q({ select: 'venue_id,image_url,credit', venue_id: 'in.(' + ids.join(',') + ')' }))
      .then(function (rows) {
        var byId = {};
        rows.forEach(function (r) { if (Drop.isRealArtUrl(r.image_url)) byId[r.venue_id] = r; });
        ids.forEach(function (id) { resolvers[id](byId[id] || null); });
      })
      .catch(function () { ids.forEach(function (id) { resolvers[id](null); }); }); // ponytail: decorative, fall back to the Prism card
  }
  Drop.venueHero = function (venueId) {
    if (!venueId) return Promise.resolve(null);
    if (!heroReq[venueId]) {
      heroReq[venueId] = new Promise(function (resolve) {
        heroPending[venueId] = resolve;
        clearTimeout(heroTimer);
        heroTimer = setTimeout(flushHeroes, 30);
      });
    }
    return heroReq[venueId];
  };

  // CSS class for prism-art tint, keyed off the display genre.
  Drop.genreClass = function (ev) {
    if (ev && ev.is_festival) return 'g-fest';
    var b = bestBucket(ev);
    return b ? b.cls : 'g-other';
  };

  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  Drop.fmtDate = function (iso, timeTbd) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return '';
    var base = DOW[d.getDay()] + ', ' + MON[d.getMonth()] + ' ' + d.getDate();
    if (timeTbd) return base + ' · Time TBA';
    // Only append a time if the ISO carried one that isn't midnight-UTC placeholder.
    var h = d.getHours(), m = d.getMinutes();
    if (h === 0 && m === 0) return base;
    var ap = h >= 12 ? 'PM' : 'AM';
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    var mm = m < 10 ? '0' + m : '' + m;
    return base + ' · ' + h12 + ':' + mm + ' ' + ap;
  };

  Drop.fmtPrice = function (min, max) {
    var cur = '$';
    function n(v) { return cur + Math.round(v); }
    if (min == null && max == null) return 'See tickets';
    if (min != null && max != null && max > min) return n(min) + '–' + n(max);
    if (min != null) return 'From ' + n(min);
    if (max != null) return 'From ' + n(max);
    return 'See tickets';
  };

  // Google Maps search link (no embed — no API key needed).
  Drop.mapsUrl = function (name, city, state) {
    var qstr = [name, city, state].filter(Boolean).join(', ');
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(qstr);
  };
})();
