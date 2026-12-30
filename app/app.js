/*
 * app/app.js — standalone runtime for the Drop post-login web app.
 *
 * Ported from design-drop/Drop Website.dc.html. That file's markup is written
 * in claude.ai's "dc" template dialect ({{ expr }} interpolation, <sc-if
 * value="...">, <sc-for list="..." as="item">) and its <script data-dc-script>
 * is a `class Component extends DCLogic { state = {...}; go(screen){...} ... }`
 * meant to be interpreted by a proprietary React-based runtime (support.js,
 * loaded from unpkg + claude.ai infra) that this deploy must not depend on.
 *
 * Below is a from-scratch, dependency-free reimplementation of just the
 * subset of that runtime this file actually exercises (verified by grepping
 * the source: no x-import/dc-import, no streaming, no <select>/<table>) —
 * expression resolver, {{ }}/sc-if/sc-for -> real DOM, and a minimal
 * setState/re-render loop standing in for DCLogic+React. Everything from
 * "DESIGN COMPONENT (verbatim)" to the matching closing brace below is the
 * design's own class, byte-for-byte unchanged from the .dc.html script.
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------------
  // Expression resolver — ported from dc-runtime src/expr.ts (identifier /
  // dotted-path / bracket access / literals / top-level ===,!==,==,!=, !x).
  // Every {{ }} binding in this file's markup is one of those forms (no
  // arithmetic/&&/|| is used anywhere in the template — verified by grep).
  // ---------------------------------------------------------------------
  const IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*/;
  const NUMBER_RE = /^-?\d+(\.\d+)?$/;

  // a11y helpers used by the design class (gate dialog focus, reduced motion).
  function gateFocusables() {
    return Array.from(document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'));
  }
  function scrollMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  }

  function resolve(vals, src) {
    const expr = String(src).trim();
    if (!expr) return undefined;
    if (expr[0] === '(' && expr[expr.length - 1] === ')' && parensWrapWhole(expr)) {
      return resolve(vals, expr.slice(1, -1));
    }
    const eq = findTopLevelEquality(expr);
    if (eq) {
      const lv = resolve(vals, expr.slice(0, eq.index));
      const rv = resolve(vals, expr.slice(eq.index + eq.op.length));
      switch (eq.op) {
        case '===': return lv === rv;
        case '!==': return lv !== rv;
        case '==': return lv == rv; // eslint-disable-line eqeqeq
        default: return lv != rv; // eslint-disable-line eqeqeq
      }
    }
    if (expr[0] === '!') return !resolve(vals, expr.slice(1));
    if (expr === 'true') return true;
    if (expr === 'false') return false;
    if (expr === 'null') return null;
    if (expr === 'undefined') return undefined;
    if (NUMBER_RE.test(expr)) return Number(expr);
    if (expr.length >= 2 && (expr[0] === '"' || expr[0] === "'") && expr[expr.length - 1] === expr[0]) {
      return expr.slice(1, -1);
    }
    return resolvePath(vals, expr);
  }

  function parensWrapWhole(expr) {
    let depth = 0;
    for (let i = 0; i < expr.length - 1; i++) {
      if (expr[i] === '(') depth++;
      else if (expr[i] === ')') {
        depth--;
        if (depth === 0) return false;
      }
    }
    return true;
  }

  function findTopLevelEquality(expr) {
    let depth = 0;
    for (let i = 0; i < expr.length; i++) {
      const c = expr[i];
      if (c === '[' || c === '(') depth++;
      else if (c === ']' || c === ')') depth--;
      else if (depth === 0 && (c === '=' || c === '!') && expr[i + 1] === '=') {
        if (i > 0 && (expr[i - 1] === '=' || expr[i - 1] === '!')) continue;
        if (!expr.slice(0, i).trim()) continue;
        const op = expr[i + 2] === '=' ? c + '==' : c + '=';
        return { index: i, op };
      }
    }
    return null;
  }

  function resolvePath(vals, expr) {
    const head = expr.match(IDENT_RE);
    if (!head) return undefined;
    let cur = vals == null ? undefined : vals[head[0]];
    let i = head[0].length;
    while (i < expr.length) {
      if (expr[i] === '.') {
        const m = expr.slice(i + 1).match(IDENT_RE) || expr.slice(i + 1).match(/^\d+/);
        if (!m) return undefined;
        cur = cur == null ? undefined : cur[m[0]];
        i += 1 + m[0].length;
      } else if (expr[i] === '[') {
        let depth = 1;
        let j = i + 1;
        while (j < expr.length && depth > 0) {
          if (expr[j] === '[') depth++;
          else if (expr[j] === ']') {
            depth--;
            if (depth === 0) break;
          }
          j++;
        }
        if (depth !== 0) return undefined;
        const key = resolve(vals, expr.slice(i + 1, j));
        cur = cur == null ? undefined : cur[key];
        i = j + 1;
      } else {
        return undefined;
      }
    }
    return cur;
  }

  // whole `{{ expr }}` attr -> resolver fn; mixed text -> string-join fn.
  function compileAttr(raw) {
    const whole = raw.match(/^\s*\{\{([\s\S]+?)\}\}\s*$/);
    if (whole) {
      const path = whole[1];
      return (vals) => resolve(vals, path);
    }
    if (raw.includes('{{')) {
      const parts = raw.split(/\{\{([\s\S]+?)\}\}/g);
      return (vals) => parts.map((s, i) => (i & 1 ? resolve(vals, s) ?? '' : s)).join('');
    }
    return () => raw;
  }

  // ---------------------------------------------------------------------
  // Template compiler: {{ }} text / <sc-if value> / <sc-for list as> -> real
  // DOM nodes (no virtual dom / React — full-tree rebuild on every
  // setState, which is plenty fast for a 49-screen mock). on* attrs resolve
  // to a function and get addEventListener'd; boolean attr values (from a
  // whole {{ }} match) follow native HTML boolean-attribute semantics.
  // ---------------------------------------------------------------------
  const EVENT_MAP = { onclick: 'click', onchange: 'change', oninput: 'input', onfocus: 'focus', onblur: 'blur', onsubmit: 'submit', onkeydown: 'keydown' };

  function walkText(node) {
    const txt = node.nodeValue || '';
    if (!txt.includes('{{')) {
      if (!txt.trim() && !txt.includes(' ')) return null;
      return () => [document.createTextNode(txt)];
    }
    const parts = txt.split(/\{\{([\s\S]+?)\}\}/g);
    return (vals) =>
      parts
        .map((p, i) => {
          if (!(i & 1)) return p ? document.createTextNode(p) : null;
          const v = resolve(vals, p);
          if (v === undefined || v === null || typeof v === 'boolean') return null;
          return document.createTextNode(String(v));
        })
        .filter(Boolean);
  }

  function walkChildren(node) {
    return Array.from(node.childNodes).map(walk).filter(Boolean);
  }

  function walk(node) {
    if (node.nodeType === Node.TEXT_NODE) return walkText(node);
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const tag = node.tagName.toLowerCase();
    if (tag === 'sc-for') return walkFor(node);
    if (tag === 'sc-if') return walkIf(node);
    return walkElement(node);
  }

  function walkFor(node) {
    const listFn = compileAttr(node.getAttribute('list') || '');
    const asName = node.getAttribute('as') || 'item';
    const kids = walkChildren(node);
    return (vals) => {
      const list = listFn(vals);
      if (!Array.isArray(list)) return [];
      const out = [];
      list.forEach((item, i) => {
        const sub = Object.assign({}, vals, { [asName]: item, $index: i });
        kids.forEach((b) => out.push(...b(sub)));
      });
      return out;
    };
  }

  function walkIf(node) {
    const valFn = compileAttr(node.getAttribute('value') || '');
    const kids = walkChildren(node);
    return (vals) => {
      if (!valFn(vals)) return [];
      const out = [];
      kids.forEach((b) => out.push(...b(vals)));
      return out;
    };
  }

  function walkElement(node) {
    const tag = node.tagName.toLowerCase();
    const attrs = Array.from(node.attributes).map((a) => [a.name, compileAttr(a.value)]);
    const kids = walkChildren(node);
    // stable key so a focused text/range input survives a full-tree re-render
    // (see mount()) — derived from its static `value="{{ expr }}"` binding.
    const valueAttr = node.getAttribute('value');
    const wholeVal = valueAttr && /^\{\{([\s\S]+?)\}\}$/.exec(valueAttr);
    const bindKey = wholeVal && !node.hasAttribute('data-bind-key') ? wholeVal[1].trim() : null;
    // The template parser puts <svg> subtrees in the SVG namespace; keep them
    // there or icons build as unknown HTML elements and never paint.
    const svgNs = node.namespaceURI === 'http://www.w3.org/2000/svg' ? node.namespaceURI : null;
    return (vals) => {
      const el = svgNs ? document.createElementNS(svgNs, node.localName) : document.createElement(tag);
      for (const [name, fn] of attrs) {
        if (EVENT_MAP[name]) {
          const handler = fn(vals);
          if (typeof handler === 'function') el.addEventListener(EVENT_MAP[name], handler);
          continue;
        }
        const v = fn(vals);
        if (v === undefined || v === null || v === false) continue;
        if (v === true) {
          el.setAttribute(name, '');
          continue;
        }
        el.setAttribute(name, String(v));
      }
      if (bindKey) el.dataset.bindKey = bindKey;
      kids.forEach((b) => b(vals).forEach((n) => el.appendChild(n)));
      return [el];
    };
  }

  function compileTemplate(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    const builders = walkChildren(tpl.content);
    return (vals) => {
      const frag = document.createDocumentFragment();
      builders.forEach((b) => b(vals).forEach((n) => frag.appendChild(n)));
      return frag;
    };
  }

  const TRANSIENT_AUTH_INPUT_IDS = new Set([
    'login-email', 'login-password',
    'signup-creator-code', 'signup-dob', 'signup-password', 'signup-consent',
    'forgot-email', 'reset-password', 'reset-password-confirm'
  ]);

  // Card art is inline CSS background layers (event art + artist fallbacks over
  // a prism gradient). Every render rebuilds the whole tree, so left alone every
  // poster on every rail downloads at once (~40 MB on Discover). While the new
  // tree is still detached (detached nodes fetch nothing), swap each url()
  // stack for its gradient layer and restore it as the node nears the viewport.
  // Revealed stacks are remembered so later renders paint them straight away.
  const revealedArt = new Set();
  const artObserver = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const el = entry.target;
      revealedArt.add(el.dataset.lazyArt);
      el.style.backgroundImage = el.dataset.lazyArt;
      delete el.dataset.lazyArt;
      artObserver.unobserve(el);
    }), { rootMargin: '600px', scrollMargin: '600px' })
    : null;

  // Last top-level layer of a background-image list (url() bodies are
  // %-encoded by cssUrl, so parentheses only come from real CSS functions).
  function baseLayer(bg) {
    let depth = 0;
    let start = 0;
    for (let i = 0; i < bg.length; i++) {
      if (bg[i] === '(') depth++;
      else if (bg[i] === ')') depth--;
      else if (bg[i] === ',' && depth === 0) start = i + 1;
    }
    const last = bg.slice(start).trim();
    return /^url\(/i.test(last) ? 'none' : last;
  }

  function deferArt(frag) {
    if (!artObserver) return [];
    const deferred = [];
    frag.querySelectorAll('[style*="url("]').forEach((el) => {
      const bg = el.style.backgroundImage;
      if (!bg || !/url\(/i.test(bg) || revealedArt.has(bg)) return;
      el.dataset.lazyArt = bg;
      el.style.backgroundImage = baseLayer(bg);
      deferred.push(el);
    });
    return deferred;
  }

  // Full-tree render into `container`, preserving focus + caret/selection on
  // whatever input the user was typing into. Uncontrolled auth values survive
  // unrelated renders only; boot() disables restoration across screen/session
  // transitions, and nothing is copied to state or browser storage.
  function mount(container, render, vals, preserveAuthInputs) {
    const active = document.activeElement;
    let savedKey = null;
    let savedId = null;
    let savedStart = null;
    let savedEnd = null;
    if (active && container.contains(active)) {
      savedKey = active.dataset && active.dataset.bindKey;
      savedId = active.id && (preserveAuthInputs || TRANSIENT_AUTH_INPUT_IDS.has(active.id)) ? active.id : null;
      if ('selectionStart' in active) {
        savedStart = active.selectionStart;
        savedEnd = active.selectionEnd;
      }
    }
    const authValues = new Map();
    if (preserveAuthInputs) {
      TRANSIENT_AUTH_INPUT_IDS.forEach((id) => {
        const el = document.getElementById(id);
        if (el && container.contains(el)) authValues.set(id, el.type === 'checkbox' ? el.checked : el.value);
      });
    }
    const frag = render(vals);
    const deferred = deferArt(frag);
    if (artObserver) artObserver.disconnect();
    container.replaceChildren(frag);
    deferred.forEach((el) => artObserver.observe(el));
    authValues.forEach((value, id) => {
      const el = document.getElementById(id);
      if (!el || !container.contains(el)) return;
      if (el.type === 'checkbox') el.checked = value;
      else el.value = value;
    });
    if (savedKey || savedId) {
      const el = savedKey
        ? container.querySelector('[data-bind-key="' + CSS.escape(savedKey) + '"]')
        : document.getElementById(savedId);
      if (el) {
        el.focus();
        if (savedStart != null && 'setSelectionRange' in el) {
          try {
            el.setSelectionRange(savedStart, savedEnd);
          } catch (e) {
            /* not a text-selectable input type (e.g. range) — ignore */
          }
        }
      }
    }
  }

  // Genre carousel (Discover "Pick your night") — the rail is a fresh DOM node
  // after every full-tree re-render, so re-wire its scroll listener + arrow
  // disabled-at-ends state on each mount. Arrow clicks scrollBy() the node
  // directly (no setState), so a smooth scroll isn't reset mid-flight.
  function syncGenreArrows() {
    const rail = document.getElementById('genreRail');
    const prev = document.getElementById('genrePrev');
    const next = document.getElementById('genreNext');
    if (!rail || !prev || !next) return;
    const max = rail.scrollWidth - rail.clientWidth - 1;
    prev.disabled = rail.scrollLeft <= 0;
    next.disabled = max <= 0 || rail.scrollLeft >= max;
  }
  function wireGenreRail() {
    const rail = document.getElementById('genreRail');
    if (!rail) return;
    rail.addEventListener('scroll', syncGenreArrows, { passive: true });
    syncGenreArrows();
  }

  // ---------------------------------------------------------------------
  // Minimal DCLogic base — state/setState/forceUpdate + a render hook. The
  // design's Component class extends this exactly like it extended the
  // proprietary runtime's DCLogic/StreamableLogic.
  // ---------------------------------------------------------------------
  let scheduleRender = () => {}; // wired up by boot(), after Component exists

  class DCLogic {
    constructor(props) {
      this.props = props || {};
      this.state = {};
    }
    setState(update, cb) {
      const patch = typeof update === 'function' ? update(this.state) : update;
      this.state = Object.assign({}, this.state, patch);
      scheduleRender();
      if (cb) cb();
    }
    forceUpdate() {
      scheduleRender();
    }
    componentDidMount() {}
    componentDidUpdate() {}
    componentWillUnmount() {}
    renderVals() {
      return {};
    }
  }

  // =======================================================================
  // PHASE 1 — real Supabase wiring. Same client + auth patterns as
  // account.js (same URL/anon key, same login-with-username edge function,
  // same PKCE flow) and the same public fetch layer as data.js (loaded via
  // <script src="/data.js"> — window.Drop). Kept outside the "verbatim"
  // Component class below so the ported design block stays diffable against
  // the .dc.html source; Component methods reference these by closure.
  // =======================================================================
  var SUPA_URL = 'https://ebccwnkmsnhbljxxxdej.supabase.co';
  var SUPA_KEY = 'sb_publishable_ZMsNcfhfqsGgyvsdBDTKHg__h8SDZyd';
  var supa = window.supabase && window.supabase.createClient
    ? window.supabase.createClient(SUPA_URL, SUPA_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' }
      })
    : null;
  var Drop = window.Drop || null; // from data.js — public event catalog + formatters
  var Offers = window.DropOffers || null; // from offers.js — seller matching + price rules (spec 01)
  var DropMap = window.DropMap || null; // from map.js — Discover map (spec 04)
  var Recap = window.DropRecap || null; // from recap.js — recap card (spec 05)
  // One check per page: can this browser share a PNG file (else Save image is the primary)?
  var CAN_SHARE_FILES = (function () { try { return !!(navigator.canShare && navigator.canShare({ files:[new File([''], 'x.png', { type:'image/png' })] })); } catch (e) { return false; } })();

  function looksLikeEmail(v) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v || ''); }
  function cleanUsername(v) { return String(v || '').trim().replace(/^@+/, '').toLowerCase(); }
  function ageFromDob(v) {
    var match = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    var year = Number(match[1]), month = Number(match[2]) - 1, day = Number(match[3]);
    var dob = new Date(Date.UTC(year, month, day));
    if (dob.getUTCFullYear() !== year || dob.getUTCMonth() !== month || dob.getUTCDate() !== day || dob.getTime() > Date.now()) return null;
    var today = new Date();
    var age = today.getUTCFullYear() - year;
    if (today.getUTCMonth() < month || (today.getUTCMonth() === month && today.getUTCDate() < day)) age--;
    return age;
  }
  function normalizeVerificationPhone(value) {
    var digits = String(value || '').replace(/\D/g, '');
    if (digits.length === 11 && digits[0] === '1') digits = digits.slice(1);
    return digits.length === 10 ? '+1' + digits : '';
  }
  var PHONE_ALREADY_LINKED_MESSAGE = 'This phone number is already linked to another Drop account. Sign in to that account to continue.';
  function phoneVerificationMessage(detail, stage) {
    var text = String(detail || '').toLowerCase();
    if (stage === 'check' && text.includes('phone_unavailable')) {
      return PHONE_ALREADY_LINKED_MESSAGE;
    }
    if (text.includes('phone_unavailable') || text.includes('phone_in_use') || text.includes('phone_exists') || text.includes('already linked')) {
      return 'That phone number can\u2019t be used for this account.';
    }
    if (text.includes('rate_limited') || text.includes('rate limit') || text.includes('too many')) {
      // A refused code check can lock for up to a day (verify-phone v47, PV-1); sending recovers in minutes.
      return stage === 'check'
        ? 'Too many tries. Request a new code or try again tomorrow.'
        : 'Too many codes requested. Wait a few minutes and try again.';
    }
    if (text.includes('invalid_code') || text.includes('invalid otp') || text.includes('expired')) {
      return 'That code is invalid or expired.';
    }
    if (text.includes('access_required')) return 'Finish the account requirements before verifying a phone.';
    if (text.includes('unavailable') || text.includes('503')) {
      return 'Phone verification is temporarily unavailable. Try again later.';
    }
    return stage === 'check'
      ? 'Couldn\u2019t verify that code. Check it and try again.'
      : 'Couldn\u2019t send a verification code. Try again.';
  }
  async function phoneVerificationFailure(error, stage) {
    var detail = error && typeof error === 'object'
      ? ((error.code || '') + ' ' + (error.message || '') + ' ' + (error.error || ''))
      : '';
    if (error && error.context instanceof Response) {
      var payload = await error.context.clone().json().catch(function () { return null; });
      if (payload && typeof payload.error === 'string') detail += ' ' + payload.error;
    }
    return phoneVerificationMessage(detail, stage);
  }
  function signupComplianceState(expectedUserId, value) {
    if (!value || typeof value !== 'object' || value.user_id !== expectedUserId || typeof value.complete !== 'boolean') {
      return 'unavailable';
    }
    // Same order as native signupCompliance.ts: a server-side exemption (store reviewer,
    // internal QA) satisfies the requirement without phone proof.
    if (value.profile_complete === true && value.phone_requirement_satisfied === true) return value.complete ? 'complete' : 'required';
    if (value.profile_complete === true && value.phone_verified === false) return 'phone-required';
    return value.complete ? 'complete' : 'required';
  }
  var SIGNUP_COMPLETE_MODE = 'signup-complete';
  var PENDING_OAUTH_COMPLIANCE_KEY = 'drop.signup.oauth-compliance';
  var SIGNUP_TERMS_VERSION = '2026-07-18';
  var SIGNUP_PRIVACY_VERSION = '2026-08-11';
  var AUTH_CALLBACK_KEYS = [
    'code', 'token_hash', 'state', 'error', 'error_code', 'error_description',
    'access_token', 'refresh_token', 'token_type', 'expires_in', 'expires_at',
    'provider_token', 'provider_refresh_token', 'type'
  ];
  function pendingOAuthCompliance(value) {
    if (!value || typeof value !== 'object') return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value.birthdate || '')) return null;
    if (value.termsVersion !== SIGNUP_TERMS_VERSION || value.privacyVersion !== SIGNUP_PRIVACY_VERSION) return null;
    var years = ageFromDob(value.birthdate);
    return years != null && years >= 13 && years <= 120
      ? { birthdate:value.birthdate, termsVersion:value.termsVersion, privacyVersion:value.privacyVersion }
      : null;
  }
  function savePendingOAuthCompliance(birthdate) {
    var payload = pendingOAuthCompliance({
      birthdate,
      termsVersion:SIGNUP_TERMS_VERSION,
      privacyVersion:SIGNUP_PRIVACY_VERSION
    });
    if (!payload) return false;
    try { sessionStorage.setItem(PENDING_OAUTH_COMPLIANCE_KEY, JSON.stringify(payload)); return true; }
    catch (_) { return false; }
  }
  function takePendingOAuthCompliance() {
    var raw = null;
    try { raw = sessionStorage.getItem(PENDING_OAUTH_COMPLIANCE_KEY); }
    catch (_) { return null; }
    try { sessionStorage.removeItem(PENDING_OAUTH_COMPLIANCE_KEY); } catch (_) {}
    if (!raw) return null;
    try { return pendingOAuthCompliance(JSON.parse(raw)); }
    catch (_) { return null; }
  }
  function clearPendingOAuthCompliance() {
    try { sessionStorage.removeItem(PENDING_OAUTH_COMPLIANCE_KEY); } catch (_) {}
  }
  function signupCompletionRequested() {
    return typeof location !== 'undefined'
      && new URLSearchParams(location.search).get('mode') === SIGNUP_COMPLETE_MODE;
  }
  function scrubSignupCompletionUrl(keepMode) {
    if (typeof location === 'undefined' || typeof history === 'undefined') return;
    var url = new URL(location.href);
    if (!keepMode && url.searchParams.get('mode') === SIGNUP_COMPLETE_MODE) url.searchParams.delete('mode');
    AUTH_CALLBACK_KEYS.forEach(function (key) { url.searchParams.delete(key); });
    if (url.hash && url.hash.includes('=')) {
      var hash = new URLSearchParams(url.hash.slice(1));
      AUTH_CALLBACK_KEYS.forEach(function (key) { hash.delete(key); });
      url.hash = hash.toString() ? '#' + hash.toString() : '';
    }
    history.replaceState({}, '', url.pathname + url.search + url.hash);
  }
  function fieldVal(id) { var el = document.getElementById(id); return el ? el.value : ''; }
  function fieldChecked(id) { var el = document.getElementById(id); return !!(el && el.checked); }
  function base64Url(bytes) {
    var text = '';
    bytes.forEach(function (byte) { text += String.fromCharCode(byte); });
    return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function randomToken(bytes) { return base64Url(crypto.getRandomValues(new Uint8Array(bytes))); }
  async function pkceChallenge(verifier) {
    return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  }
  var CREATOR_CODE_KEY = 'drop.creatorCode';
  function normalizeCreatorCode(value) {
    var code = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return /^[A-Z0-9]{4,24}$/.test(code) ? code : '';
  }
  function saveCreatorCode(value) {
    var code = normalizeCreatorCode(value);
    if (!code) return false;
    try { localStorage.setItem(CREATOR_CODE_KEY, code); } catch (_) {}
    return true;
  }
  function pendingCreatorCode() {
    try { return normalizeCreatorCode(localStorage.getItem(CREATOR_CODE_KEY)); }
    catch (_) { return ''; }
  }
  function clearCreatorCode() {
    try { localStorage.removeItem(CREATOR_CODE_KEY); } catch (_) {}
  }
  var PENDING_REFERRAL_KEY = 'drop.pendingReferral';
  // Email of the signup this browser started; see confirmSignupEmail.
  var PENDING_SIGNUP_EMAIL_KEY = 'drop.pendingSignupEmail';
  // A633: on since the referral RPCs went live; setting the window flag to false switches it off (tests, rollback).
  var SIGNUP_REFERRAL_RPC_ENABLED = window.__DROP_SIGNUP_REFERRAL_RPC_ENABLED__ !== false;
  var ATTRIBUTION_SOURCES = new Set([
    'creator','crew_invite','event_invite','event_share','friend_invite',
    'invite_screen','plan_share','qr','recap_share','seen_history',
    'show_memories','upcoming_share','wrapped'
  ]);
  // Settings toggle key -> notification_prefs column (labels stay in settingsToggles).
  var PREF_COLS = { reminders:'show_reminders', sales:'sale_alerts', comments:'comment_alerts', plans:'plan_messages' };
  var DEFAULT_TOGGLES = { reminders: true, sales: true, comments: true, plans: true };
  // Per-user server data cleared on sign-out / account switch (spread into those setState calls).
  var USER_DATA_RESET = { recapPrivacy:null, ratingRows:{}, blockedRows:null, blockedError:false, alertRows:[], notifCleared:false, saved:{}, savedRows:[], setToggles:DEFAULT_TOGGLES, friendRows:[], friendProfiles:{}, eventSocial:{}, myPlans:null, myPlansError:false, findQuery:'', findResults:null, findError:false, addBusy:{}, addErr:{}, reqBusy:{}, socMenu:null, dlg:null, person:null, personId:null, plan:null, planId:null, planMembers:[], planMsgs:[], planPending:[], planDraft:'', sugArtist:'', sugVenue:'', sugLink:'', sugDate:'', sugError:'', sugDone:'' };
  var ATTRIBUTION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  var EVENT_INTENT_KEY = 'drop.eventIntent';
  var EVENT_INTENT_ACTIONS = new Set(['going','interested','save','follow','plan','invite']);
  var EVENT_INTENT_WEB_ACTIONS = new Set(['going','interested','follow']);
  var EVENT_INTENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
  function parseEventIntentReturn(value, now) {
    if (typeof value !== 'string' || value.length > 220 || value !== value.trim()) return null;
    if (!value.startsWith('/event/') || value.startsWith('//') || value.includes('\\') || value.includes('%') || /[\u0000-\u001f\u007f]/.test(value)) return null;
    var url;
    try { url = new URL(value, 'https://drop.invalid'); } catch (_) { return null; }
    if (url.origin !== 'https://drop.invalid' || url.hash || url.username || url.password || value !== url.pathname + url.search) return null;
    var match = url.pathname.match(/^\/event\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
    var keys = Array.from(url.searchParams.keys());
    if (!match || keys.length !== 2 || url.searchParams.getAll('action').length !== 1 || url.searchParams.getAll('expires').length !== 1) return null;
    if (!keys.every(function (key) { return key === 'action' || key === 'expires'; })) return null;
    var action = url.searchParams.get('action');
    var expires = url.searchParams.get('expires');
    var current = Number.isFinite(now) ? now : Date.now();
    var expiresAt = /^\d{10}$/.test(expires || '') ? Number(expires) * 1000 : NaN;
    if (!EVENT_INTENT_ACTIONS.has(action) || !Number.isFinite(expiresAt) || expiresAt <= current || expiresAt > current + EVENT_INTENT_MAX_AGE_MS) return null;
    return { eventId:match[1].toLowerCase(), action:action, expiresAt:expiresAt };
  }
  function eventIntentReturnTo(intent) {
    if (!intent || !ATTRIBUTION_UUID.test(intent.eventId || '') || !EVENT_INTENT_ACTIONS.has(intent.action)) return '';
    var expires = Math.floor(Number(intent.expiresAt) / 1000);
    if (!Number.isFinite(expires)) return '';
    return '/event/' + String(intent.eventId).toLowerCase() + '?action=' + intent.action + '&expires=' + expires;
  }
  function clearPendingEventIntent() {
    try { sessionStorage.removeItem(EVENT_INTENT_KEY); } catch (_) {}
  }
  function pendingEventIntent() {
    var raw = null;
    try { raw = sessionStorage.getItem(EVENT_INTENT_KEY); } catch (_) { return null; }
    var value = parseEventIntentReturn(raw);
    if (!value && raw) clearPendingEventIntent();
    return value;
  }
  function captureEventIntentFromUrl() {
    if (typeof location === 'undefined') return pendingEventIntent();
    var url = new URL(location.href);
    var values = url.searchParams.getAll('returnTo');
    if (!values.length) return pendingEventIntent();
    var intent = values.length === 1 ? parseEventIntentReturn(values[0]) : null;
    url.searchParams.delete('returnTo');
    history.replaceState({}, '', url.pathname + url.search + url.hash);
    if (!intent) { clearPendingEventIntent(); return null; }
    try { sessionStorage.setItem(EVENT_INTENT_KEY, eventIntentReturnTo(intent)); }
    catch (_) { return null; }
    return intent;
  }
  // Public-site "Follow on Drop" links arrive as ?next=/artist/<uuid>/<slug> (or /venue/..., /artists).
  // Only those exact same-origin shapes are kept; anything else is dropped.
  var NEXT_KEY = 'drop.nextTarget';
  function parseNextTarget(value) {
    if (typeof value !== 'string' || value.length > 200) return null;
    if (value === '/artists') return { kind:'artists' };
    if (value === '/creators') return { kind:'creators' };
    var m = value.match(/^\/(artist|venue)\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})(\/[a-z0-9-]{0,120})?$/i);
    return m ? { kind:m[1], id:m[2].toLowerCase() } : null;
  }
  function pendingNextTarget() {
    var raw = null;
    try { raw = sessionStorage.getItem(NEXT_KEY); } catch (_) { return null; }
    var value = parseNextTarget(raw);
    if (!value && raw) clearPendingNextTarget();
    return value;
  }
  function clearPendingNextTarget() {
    try { sessionStorage.removeItem(NEXT_KEY); } catch (_) {}
  }
  function captureNextTargetFromUrl() {
    if (typeof location === 'undefined') return;
    var url = new URL(location.href);
    var values = url.searchParams.getAll('next');
    if (!values.length) return;
    url.searchParams.delete('next');
    history.replaceState({}, '', url.pathname + url.search + url.hash);
    var target = values.length === 1 ? parseNextTarget(values[0]) : null;
    try { if (target) sessionStorage.setItem(NEXT_KEY, values[0]); else clearPendingNextTarget(); } catch (_) {}
  }
  function authCallbackUrl(mode) {
    var url = new URL(location.origin + location.pathname);
    if (mode) url.searchParams.set('mode', mode);
    var intent = pendingEventIntent();
    var destination = eventIntentReturnTo(intent);
    if (destination) url.searchParams.set('returnTo', destination);
    return url.toString();
  }
  function normalizePendingReferral(value) {
    if (!value || typeof value !== 'object') return null;
    var ref = String(value.ref || '').toLowerCase();
    var source = value.source == null || value.source === '' ? null : String(value.source);
    var kind = value.kind;
    var target = value.target == null || value.target === '' ? null : String(value.target).toLowerCase();
    var capturedAt = Number(value.capturedAt);
    var inviteId = ATTRIBUTION_UUID.test(String(value.inviteId || '')) ? String(value.inviteId).toLowerCase() : null;
    if (!ATTRIBUTION_UUID.test(ref) || (source && !ATTRIBUTION_SOURCES.has(source))) return null;
    if (!['event','plan','signup'].includes(kind)) return null;
    if ((kind === 'event' || kind === 'plan') !== !!(target && ATTRIBUTION_UUID.test(target))) return null;
    if (!Number.isFinite(capturedAt) || capturedAt <= 0 || capturedAt > Date.now() || Date.now() - capturedAt > 24 * 60 * 60 * 1000) return null;
    return { ref:ref, source:source, kind:kind, target:kind === 'signup' ? null : target, inviteId:inviteId, capturedAt:capturedAt };
  }
  function pendingReferral() {
    var raw = null;
    try { raw = localStorage.getItem(PENDING_REFERRAL_KEY); } catch (_) { return null; }
    try {
      var value = normalizePendingReferral(JSON.parse(raw));
      if (!value && raw) localStorage.removeItem(PENDING_REFERRAL_KEY);
      return value;
    } catch (_) {
      try { localStorage.removeItem(PENDING_REFERRAL_KEY); } catch (_) {}
      return null;
    }
  }
  function savePendingReferralFromUrl() {
    if (typeof location === 'undefined' || pendingReferral()) return;
    var params = new URLSearchParams(location.search);
    var value = normalizePendingReferral({
      ref:params.get('ref'), source:params.get('src'), kind:params.get('kind') || 'signup',
      target:params.get('target'), inviteId:params.get('inv'), capturedAt:Date.now()
    });
    if (!value) return;
    try { localStorage.setItem(PENDING_REFERRAL_KEY, JSON.stringify(value)); } catch (_) {}
  }
  function clearPendingReferral() {
    try { localStorage.removeItem(PENDING_REFERRAL_KEY); } catch (_) {}
  }
  function signupCompletionUrl() {
    var url = new URL(location.origin + location.pathname);
    url.searchParams.set('mode', SIGNUP_COMPLETE_MODE);
    var referral = pendingReferral();
    if (referral) {
      url.searchParams.set('ref', referral.ref);
      if (referral.source) url.searchParams.set('src', referral.source);
      url.searchParams.set('kind', referral.kind);
      if (referral.target) url.searchParams.set('target', referral.target);
      if (referral.inviteId) url.searchParams.set('inv', referral.inviteId);
    }
    var creator = pendingCreatorCode();
    if (creator) url.searchParams.set('creator', creator);
    var intentDestination = eventIntentReturnTo(pendingEventIntent());
    if (intentDestination) url.searchParams.set('returnTo', intentDestination);
    return url.toString();
  }

  // Stable per-event gradient — real events carry no per-row art direction,
  // so pick deterministically from the design's preset palette (same trick
  // already used for the artist-page ARTIST_GRADS pick further down).
  var EVENT_GRADS = [
    'linear-gradient(120deg,#2b1c4d,#0d3b52 55%,#143a22)', 'linear-gradient(120deg,#4d1c37,#52270d 55%,#22143a)',
    'linear-gradient(120deg,#1c384d,#3b0d52 55%,#3a2b14)', 'linear-gradient(120deg,#3a1c4d,#0d5250 55%,#3a1414)',
    'linear-gradient(120deg,#1c274d,#520d47 55%,#143a3a)', 'linear-gradient(120deg,#4d3a1c,#0d2f52 55%,#3a1436)',
  ];
  function hashStr(str) {
    var h = 0, s = String(str || '');
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }
  function gradFor(id) { return EVENT_GRADS[hashStr(id) % EVENT_GRADS.length]; }
  // Spec 03 avatars: ink initials on bright brand pairs (>= 5:1); the event gradients are too dark for text.
  var AV_GRADS = [['brand-cyan', 'brand-lime'], ['brand-lime', 'brand-cyan'], ['brand-cyan', 'brand-magenta'], ['brand-magenta', 'brand-cyan'], ['brand-magenta', 'gold'], ['gold', 'brand-magenta'], ['chrome', 'brand-cyan']]
    .map(function (p) { return 'linear-gradient(135deg,var(--' + p[0] + '),var(--' + p[1] + '))'; });

  // Discover date-chip -> real from/to window for Drop.fetchEvents.
  function dateWindow(dchip) {
    var now = new Date();
    var today = new Date(now); today.setHours(0, 0, 0, 0);
    var from = today, to;
    if (dchip === 'today') { to = new Date(today); to.setHours(23, 59, 59, 999); }
    else if (dchip === 'weekend') {
      // "This weekend" = the Fri–Sun containing today, or the upcoming one on
      // Mon–Thu. from must be the LATER of Friday and today — the old version
      // always started at today, so Mon–Thu leaked into the weekend window.
      var day = now.getDay(); // 0=Sun
      var fri = new Date(today);
      fri.setDate(fri.getDate() + (day === 0 ? -2 : 5 - day));
      from = fri > today ? fri : today;
      to = new Date(fri); to.setDate(to.getDate() + 2); to.setHours(23, 59, 59, 999);
    } else if (dchip === '30') { to = new Date(today); to.setDate(to.getDate() + 30); to.setHours(23, 59, 59, 999); }
    else { to = new Date(today); to.setDate(to.getDate() + 365); to.setHours(23, 59, 59, 999); } // 'all' upcoming
    return { from: from.toISOString(), to: to.toISOString() };
  }

  function festivalDateLabel(startIso, endIso, timeZone) {
    if (!startIso) return 'DATES TO BE ANNOUNCED';
    const opts = { month:'short', day:'numeric' };
    if (timeZone) opts.timeZone = timeZone;
    const start = new Date(startIso);
    const end = endIso ? new Date(endIso) : null;
    try {
      const fmt = new Intl.DateTimeFormat('en-US', opts);
      const first = fmt.format(start);
      if (!end || isNaN(end.getTime()) || zonedDayKey(startIso, timeZone) === zonedDayKey(endIso, timeZone)) return first.toUpperCase();
      return (first + ' – ' + fmt.format(end)).toUpperCase();
    } catch (_) {
      return (Drop && Drop.fmtDate(startIso) || 'Dates TBA').toUpperCase();
    }
  }

  function zonedTime(iso, timeZone) {
    if (!iso) return '';
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone || undefined,
        hour: 'numeric', minute: '2-digit', hour12: true,
      }).format(new Date(iso)).replace(':00', '').replace(/\s/g, '');
    } catch (_) {
      const d = new Date(iso);
      let h = d.getHours(); const m = d.getMinutes(); const ap = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
      return h + (m ? ':' + String(m).padStart(2, '0') : '') + ap;
    }
  }

  function zonedDayKey(iso, timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timeZone || undefined, year:'numeric', month:'2-digit', day:'2-digit',
      }).formatToParts(new Date(iso));
      const value = {};
      parts.forEach(p => { if (p.type !== 'literal') value[p.type] = p.value; });
      return value.year + '-' + value.month + '-' + value.day;
    } catch (_) {
      return String(iso).slice(0, 10);
    }
  }

  function zonedDayLabel(iso, timeZone) {
    if (!iso) return 'Date TBA';
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: timeZone || undefined,
        weekday:'short', month:'short', day:'numeric',
      }).format(new Date(iso));
    } catch (_) {
      return String(iso).slice(0, 10);
    }
  }

  function setsOverlap(a, b) {
    const aStart = Date.parse(a.start_time), bStart = Date.parse(b.start_time);
    const aEnd = a.end_time ? Date.parse(a.end_time) : aStart + 60 * 60000;
    const bEnd = b.end_time ? Date.parse(b.end_time) : bStart + 60 * 60000;
    return aStart < bEnd && bStart < aEnd;
  }

  // DB url -> a CSS url() token safe to inject into an inline style attribute:
  // safeUrl enforces http(s), then quote/paren/backslash/space are %-encoded so
  // the value can't break out of url('…') (CSS injection via image_url).
  function cssUrl(u) {
    u = Drop && Drop.safeUrl(u);
    if (!u) return null;
    return "url('" + u.replace(/['"()\\\s]/g, function (c) { return encodeURIComponent(c); }) + "')";
  }

  // Same art chain as the public site cards (site rule since 2026-07-11):
  // real event image -> lineup artist photo -> prism gradient. The photo is
  // layered OVER the gradient so the gradient shows while it loads/fails.
  function artFor(ev) {
    var grad = gradFor(ev.id);
    // CSS background layers are fetched in parallel, so keep this bounded:
    // event art plus the first two billed artist fallbacks.
    var urls = Drop ? Drop.eventArtCandidates(ev).slice(0, 3).map(cssUrl).filter(Boolean) : [];
    return urls.concat([grad]).join(', ');
  }

  // Real Supabase event row -> the view-model shape the ported markup expects.
  // `friends`/goingCount stay 0/'—': friends-going comes from eventSocial in
  // renderVals, and a total going count isn't readable (attendance RLS is by relationship).
  function mapRealEvent(ev) {
    var artists = (ev.event_artists || []).map(function (x) { return x.artists; }).filter(Boolean);
    return {
      id: ev.id,
      title: ev.title,
      venue: ev.venue_name || '',
      venueCity: [ev.venue_name, ev.city].filter(Boolean).join(' · '),
      dateShort: (Drop && Drop.fmtDate(ev.date, ev.time_tbd) || 'Date TBD').toUpperCase(),
      dateLong: (Drop && Drop.fmtDate(ev.date, ev.time_tbd)) || 'Date TBD',
      price: Drop ? Drop.fmtPrice(ev.price_min, ev.price_max) : 'See tickets',
      genre: Drop ? Drop.genreOf(ev) : 'Live music',
      grad: artFor(ev),
      descriptionHtml: ev.description || '', // stripped only for the open event (renderVals ae)
      ticketUrl: (Drop && Drop.safeUrl(ev.ticket_url)) || '',
      friends: 0,
      goingCount: '—', interestedCount: '—',
      presaleLive: false, presaleCode: '',
      lineup: artists.map(function (a) { return a.name; }),
      lineupArtists: artists, // [{id,name,genres,image_url}] — real artist ids, used to wire follow writes
      city: ev.city || '',
      state: ev.state || '',
      date: ev.date,
      isFestival: !!ev.is_festival,
      endDate: ev.end_date || null,
      timezone: ev.timezone || null,
      lat: ev.lat == null ? NaN : Number(ev.lat), lng: ev.lng == null ? NaN : Number(ev.lng),
      priceMin: ev.price_min, priceMax: ev.price_max, currency: ev.currency || 'USD',
    };
  }

  // USPS code -> full name, for state lookups in city/venue/event search.
  const STATE_NAMES = { AL:'Alabama', AK:'Alaska', AZ:'Arizona', AR:'Arkansas', CA:'California', CO:'Colorado', CT:'Connecticut', DE:'Delaware', DC:'Washington DC', FL:'Florida', GA:'Georgia', HI:'Hawaii', ID:'Idaho', IL:'Illinois', IN:'Indiana', IA:'Iowa', KS:'Kansas', KY:'Kentucky', LA:'Louisiana', ME:'Maine', MD:'Maryland', MA:'Massachusetts', MI:'Michigan', MN:'Minnesota', MS:'Mississippi', MO:'Missouri', MT:'Montana', NE:'Nebraska', NV:'Nevada', NH:'New Hampshire', NJ:'New Jersey', NM:'New Mexico', NY:'New York', NC:'North Carolina', ND:'North Dakota', OH:'Ohio', OK:'Oklahoma', OR:'Oregon', PA:'Pennsylvania', RI:'Rhode Island', SC:'South Carolina', SD:'South Dakota', TN:'Tennessee', TX:'Texas', UT:'Utah', VT:'Vermont', VA:'Virginia', WA:'Washington', WV:'West Virginia', WI:'Wisconsin', WY:'Wyoming' };
  const stateName = st => STATE_NAMES[st] || st || '';

  const APP_STORE_URL = 'https://apps.apple.com/us/app/drop-edm-events/id6790662825', PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=app.resonanceventures.drop';
  function appDownloadHref() {
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    if (/iPhone|iPad|iPod/i.test(ua) && APP_STORE_URL) return APP_STORE_URL;
    if (/Android/i.test(ua) && PLAY_STORE_URL) return PLAY_STORE_URL;
    return 'https://trydropapp.com/download.html';
  }

  // Canvas render of the Wrapped 9:16 share card — a from-scratch redraw
  // (not a DOM screenshot; no html2canvas dependency) good enough for
  // "Download image". Native share (wrappedShare handler) covers "post to
  // story" without needing a pixel-perfect canvas clone of the on-screen card.
  function renderWrappedCard(wr) {
    var W = 720, H = 1280;
    var canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    var grad = ctx.createLinearGradient(0, 0, W, H);
    grad.addColorStop(0, '#2b1c4d'); grad.addColorStop(0.55, '#0d3b52'); grad.addColorStop(1, '#143a22');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 34px "Space Grotesk", system-ui, sans-serif';
    ctx.fillText('◆ DROP', 56, 100);

    ctx.fillStyle = '#4DE2FF';
    ctx.font = '800 24px "Space Grotesk", system-ui, sans-serif';
    ctx.fillText(wr.badge, 56, 180);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 140px "Space Grotesk", system-ui, sans-serif';
    ctx.fillText(wr.shows, 52, 360);

    ctx.fillStyle = '#C4CCD8';
    ctx.font = '400 28px "Sora", system-ui, sans-serif';
    ctx.fillText(wr.showsLabel, 56, 410);

    var rows = [['Top artist', wr.topArtist], ['Top venue', wr.topVenue], ['Top genre', wr.topGenre]];
    var y = H - 260;
    rows.forEach(function (pair) {
      ctx.fillStyle = '#98A2B4';
      ctx.font = '400 24px "Sora", system-ui, sans-serif';
      ctx.fillText(pair[0], 56, y);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 26px "Space Grotesk", system-ui, sans-serif';
      ctx.fillText(String(pair[1] || '—'), 260, y);
      y += 60;
    });
    return canvas;
  }

  // =======================================================================
  // DESIGN COMPONENT (verbatim) — Drop Website.dc.html lines 2933-4105,
  // byte-for-byte unchanged: state, all 49 screens' derived render values,
  // go() router, every event handler. Do not hand-edit; re-run the ingest
  // if the design file changes. (Phase 1 wiring lives in new methods/state
  // added at the edges — search "PHASE 1" — rather than inline in this block.)
  // =======================================================================
class Component extends DCLogic {
  state = {
    screen: 'home', authed: false, activeId: 'odesza',
    activeArtist: '', activeVenue: '',
    following: {}, followingVenue: {},
    myTab: 'Upcoming', ratingRows: {}, blockedRows: null, blockedError: false,
    gate: false, gateReturn: null, gateTitle: 'Join the crew',
    rsvp: {}, saved: {},
    dtab: 'Happening', dchip: 'all', discPage: 0,
    city: 'Denver, CO', cityOpen: false, cityFilter: '', menuOpen: false,
    username: '', signupEmail: '', descClamped: true, toast: null,
    genre: null,
    // search
    query: '', distance: '25', priceMin: 0, priceMax: 200, sGenres: {}, searchGeo: 'idle',
    // search filter dropdowns (design round 4) — distance/genre/city/venue selects
    sDistOpen: false, searchGenreOpen: false, searchGenreFilter: '',
    sCity: '', sVenue: '', sCityOpen: false, sVenueOpen: false, sCityFilter: '', sVenueFilter: '',
    // festival — always live rows; no seeded schedule or fake friend picks.
    festTab: 'All', stars: {}, festivalEvent: null, festivalSetTimes: [],
    festivalLoading: false, festivalError: null,
    // activation wizard
    wizStep: 0, wizGenres: {}, wizFriendSel: {}, wizArtistSel: {}, wizArtQuery: '',
    wizPhone: '', wizPhonePending: '', wizPhoneCode: '', wizPhoneBusy: false,
    wizPhoneRequired: false,
    wizPhoneVerified: false, wizPhoneStatus: '', wizPhoneResendBlocked: false,
    // settings
    setToggles: DEFAULT_TOGGLES, savedRows: [], friendRows: [], friendProfiles: {}, eventSocial: {},
    recapPrivacy: null, deleteConfirm: '', deleteBusy:false, deleteStatus:'', tiktokConnecting: false,
    // two-step sign-in (admins only)
    mfaAdmin:false, mfaOn:false, mfaEnroll:null, mfaCode:'', mfaBusy:false, mfaError:'',
    // code asked once per session from an account that has two-step sign-in on
    aalNeeded:false, aalFactorId:null, aalCode:'', aalBusy:false, aalError:'',
    // notifications (unread ids)
    alertRows: [], offers: {}, tkSel: {}, tkAll: {}, tkSheet: null,
    // discover map (spec 04)
    dview: 'list', mapLabel: 'price', mapSel: null, mapInView: null, mapErr: false, mapGeo: 'idle', mapSheet: false, goingCounts: {}, crewIds: null,
    // pick artists / venues / crew / plans / wrapped
    artGenre: 'All', artShown: 48, followArt: {}, followVen: {},
    venueQuery: '',
    crewTab: 'Friends',
    // social (spec 03)
    friendsLoading: true, friendsError: false, findQuery: '', findResults: null, findBusy: false, findError: false, addBusy: {}, addErr: {}, reqBusy: {},
    myPlans: null, myPlansError: false, planId: null, plan: null, planBusy: false, planError: false, planGone: false, planMembers: [], planMsgs: [], planPending: [], planDraft: '', planNew: false, planMembersOpen: false, plansPastOpen: false,
    socMenu: null, dlg: null, personId: null, person: null, personBusy: false, personError: false, personBioOpen: false,
    wrappedRange: 'This year',
    invited: {},
    // log a past show — archive picker (multi-select) + manual form
    logQuery: '', logYear: 'All', logResults: [], logSelected: {}, logSearching: false,
    logArtist: '', logVenue: '', logCity: '', logState: '', logDate: '',
    loggedShows: [],
    // memories / recap
    // recap composer (spec 05): photos are in-memory object URLs only (A52)
    recapEvent: null, rcGateBusy: false, rcGateErr: false, rcPhotos: [], rcRating: 0, rcAltFor: null, rcFileErr: '', rcBusy: false, rcRenderErr: false,
    tagActioned: {},
    // drop+
    plusPlan: 'annual',
    activeGenre: 'Techno',
    // taste manager
    scConnected: false, tasteConsent: false, tasteGenres: {House:true, Melodic:true, Techno:true},
    tasteArtists: [], tasteQuery: '', tasteImport: false,
    // suggest an event
    sugArtist: '', sugVenue: '', sugCity: 'Denver, CO', sugLink: '', sugDate: '', sugError: '', sugDone: '', sugBusy: false,
    // states
    loading: false,
    notifCleared: false,
    // roles
    isPromoter: false,
    // promoter
    managePromoEvent: 'pe1', promoTab: 'details', promoDelConfirm: '',
    guestChecked: { g1:true, g3:true }, codeActive: { c1:true, c2:false },
    // admin
    adminTab: 'queue', reviewActioned: {}, reportState: {},
    // mobile nav
    navOpen: false,
    // PHASE 1 — real Supabase wiring
    userId: null, userEmail: '', profile: null,
    authBusy: false, authError: '', verifyEmail: '', verifyMessage: '',
    activeArtistId: null, venueCity: '',
    realEvents: [], eventsLoading: true, eventsError: null,
    myShowsRows: [], realShowsCount: null, realArtistsCount: null,
    // artist detail (real row) + claim/edit-links flow
    activeArtistRow: null, claimStatus: null, pendingClaimArtistId: null,
    claimStep: 0, claimArtist: null, claimArtistId: null, claimHasListing: true,
    claimNotListed: false, claimNewName: '', claimWebsite: '', claimSocial: '', claimEmail: '',
    claimSubmitted: false, claimBusy: false, claimError: '',
    editLinksOpen: false, editMerch: '', editWebsite: '',
    // Public event action continuation — validated before storage or render.
    eventIntent: null, eventIntentEvent: null, eventDetailRow: null, eventIntentLoading: false,
    eventIntentReady: false, eventIntentBusy: false, eventIntentStatus: '',
  };

  // City picker catalog — the cities Drop covers, for the nav dropdown's
  // filter/scroll list. ponytail: seed counts are decorative (the actual grid
  // still loads live from Supabase on pick); Denver leads because it's the
  // launch market. Free-typed cities are honored via cityKey (Enter).
  // Real city catalog — derived from the full event catalog by loadCatalog()
  // (deriveCities): every city with an upcoming show, counts included.
  CITIES = [];

  // Renamed to match data.js's real genre buckets (Drop.genreOf) instead of
  // the design's invented labels — Dubstep/Melodic/Trance had no real
  // counterpart in the actual event data. ponytail: gradients unchanged, just
  // relabeled, so no CSS/markup churn.
  GENRES = [
    { name:'House', grad:'background:linear-gradient(120deg,#2b1c4d,#0d3b52);' },
    { name:'Bass', grad:'background:linear-gradient(120deg,#4d1c37,#52270d);' },
    { name:'Techno', grad:'background:linear-gradient(120deg,#1c384d,#3b0d52);' },
    { name:'Drum & Bass', grad:'background:linear-gradient(120deg,#1c274d,#520d47);' },
    { name:'Hip-Hop', grad:'background:linear-gradient(120deg,#4d3a1c,#0d2f52);' },
    { name:'Indie', grad:'background:linear-gradient(120deg,#1c4d3a,#52270d);' },
  ];

  // ponytail: no crew/friends table wired this phase — comments has no
  // backend either (no event_comments table). Both stay empty; templates
  // show an honest empty state instead of seed content.
  COMMENTS = [];

  // ponytail: no friends/crew backend this phase — friend suggestions,
  // requests, plans and the wizard's friend-add step all stay empty (honest
  // empty states in the templates) instead of seeding fake people.
  WIZ_FRIENDS = [];
  FRIENDS = [];
  REQUESTS = [];
  FIND_PEOPLE = [];

  // ponytail: no Drop+ wallet/ledger table wired this phase — earn history
  // stays empty (honest "No Drop+ activity yet" empty state).
  LEDGER = [];
  LEDGER_STATES = {
    confirmed: { label:'Confirmed', color:'var(--attended)', bg:'rgba(182,255,106,0.12)' },
    pending:   { label:'Pending', color:'var(--gold)', bg:'rgba(255,203,61,0.12)' },
    review:    { label:'Under review', color:'var(--interested)', bg:'rgba(77,226,255,0.12)' },
    reversed:  { label:'Reversed', color:'var(--danger)', bg:'rgba(255,92,114,0.12)' },
  };

  // ponytail: no tagged-in-shows table wired this phase — stays empty (honest empty state).
  TAGGED = [];

  // My submissions: the user's own `events` rows (RLS lets a user read rows they submitted).
  SUBMISSIONS = [];
  SUB_STATUS = {
    live:     { label:'Live', color:'var(--attended)', bg:'rgba(182,255,106,0.12)' },
    review:   { label:'In review', color:'var(--gold)', bg:'rgba(255,203,61,0.12)' },
    rejected: { label:'Not added', color:'var(--text-muted)', bg:'var(--surface-hi)' },
  };

  // ponytail: promoter events/guests/codes and admin review-queue/reports/
  // analytics all need real tables no schema has yet — stay empty (honest
  // empty states in the templates) instead of seeded fake dashboards.
  PROMO_EVENTS = [];
  GUESTS = [];
  CODES = [];
  REVIEW_QUEUE = [];
  REPORTS = [];
  ADMIN_SIGNUPS = [];
  ADMIN_TOP_EVENTS = [];
  ADMIN_ACTIONS = [];

  // ponytail: no blocked-accounts table this phase — stays empty.

  // ARTIST_GRADS: deterministic gradient palette (not user data) — kept.
  ARTIST_GRADS = ['linear-gradient(120deg,#2b1c4d,#0d3b52 55%,#143a22)','linear-gradient(120deg,#4d1c37,#52270d 55%,#22143a)','linear-gradient(120deg,#1c384d,#3b0d52 55%,#3a2b14)','linear-gradient(120deg,#3a1c4d,#0d5250 55%,#3a1414)'];

  // Share = copy the event's public page URL (the SEO page works signed-out,
  // so it's the right link to hand a friend). Same URL shape site.js uses.
  shareEvent(id){
    const url = 'https://trydropapp.com/event/' + encodeURIComponent(id || '');
    if (!id) { this.flash('Nothing to share yet'); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(
        ()=>this.flash('Link copied to clipboard'),
        ()=>this.flash(url));
    } else { this.flash(url); }
  }

  // All-day .ics built client-side from event rows (id,title,date,end_date,venue_name,city).
  downloadIcs(list){
    const evs = (list||[]).filter(e=>e && /^\d{4}-\d{2}-\d{2}/.test(e.date||''));
    if (!evs.length) { this.flash('No dated shows to add'); return; }
    const ymd = (d,add)=>{ const t=new Date(d.slice(0,10)+'T00:00:00Z'); t.setUTCDate(t.getUTCDate()+add); return t.toISOString().slice(0,10).replace(/-/g,''); };
    // RFC 5545 TEXT escaping: backslash/semicolon/comma, every line-break form → \n, other control chars dropped.
    const esc = t=>String(t||'').replace(/[\\;,]/g,'\\$&').replace(/\r\n|\r|\n/g,'\\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,'');
    const uid = id=>String(id||'').replace(/[^A-Za-z0-9-]/g,'');
    const stamp = new Date().toISOString().replace(/[-:]|\.\d+/g,'');
    const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Drop//Web//EN'];
    evs.forEach(e=>lines.push('BEGIN:VEVENT','UID:'+uid(e.id)+'@trydropapp.com','DTSTAMP:'+stamp,
      'DTSTART;VALUE=DATE:'+ymd(e.date,0),'DTEND;VALUE=DATE:'+ymd(e.end_date||e.date,1),
      'SUMMARY:'+esc(e.title),'LOCATION:'+esc([e.venue_name,e.city].filter(Boolean).join(', ')),'END:VEVENT'));
    lines.push('END:VCALENDAR');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([lines.join('\r\n')], { type:'text/calendar' }));
    a.download = evs.length===1 ? 'drop-event.ics' : 'drop-shows.ics';
    document.body.appendChild(a); a.click(); a.remove();
    this.flash('Calendar file downloaded');
  }

  go(s){
    if (this.state.screen === 'recap' && s !== 'recap') { (this.state.rcPhotos || []).forEach(p=>p.url && URL.revokeObjectURL(p.url)); this.setState({ rcPhotos:[] }); }
    // Authed users never land on the marketing hero — Discover is the
    // logged-in main (design contract; hero is a signed-out surface).
    if (s === 'home' && this.state.authed) s = 'discover';
    if (s !== 'festival') this._festivalRequest = (this._festivalRequest || 0) + 1;
    const withSkel = (s==='discover'||s==='event'||s==='search'||s==='myshows');
    this.setState({ screen: s, cityOpen:false, menuOpen:false, navOpen:false, loading: withSkel });
    if(typeof window!=='undefined') window.scrollTo(0,0);
    if (s === 'settings') this.loadMfa();
    if(withSkel){ clearTimeout(this._skelT); this._skelT = setTimeout(()=>this.setState({loading:false}), 750); }
  }
  prevent(e){ if(e&&e.preventDefault) e.preventDefault(); }

  // Follow/unfollow a batch of catalog artists: optimistic UI, one artist_follows write, revert on error.
  setArtistFollows(items, on){
    const uid = this.state.userId, before = items.map(a=>[a.name, !!this.state.following[a.name]]);
    this.setState(x=>{ const f={...x.following}; items.forEach(a=>{ f[a.name]=on; }); return { following:f }; });
    if (!supa || !uid) return;
    const changed = items.filter(a=>a.id && before.find(b=>b[0]===a.name)[1] !== on).map(a=>a.id);
    if (!changed.length) return;
    const p = on
      ? supa.from('artist_follows').insert(changed.map(artist_id=>({ user_id:uid, artist_id })))
      : supa.from('artist_follows').delete().eq('user_id', uid).in('artist_id', changed);
    p.then(r=>{ if (r && r.error) {
      console.error('[app] artist_follows write failed:', r.error.message);
      if (this.state.userId !== uid) return;
      this.setState(x=>{ const f={...x.following}; before.forEach(([n,v])=>{ f[n]=v; }); return { following:f }; });
      this.flash('Could not update your follow — try again');
    } });
  }
  // Onboarding "Follow" picks are local until Finish; then they become real follows.
  saveWizardArtists(){
    const pool = new Map();
    (this.CATALOG || this.state.realEvents || []).forEach(r=>(r.event_artists||[]).forEach(x=>{ const a=x&&x.artists; if (a && a.name && a.id) pool.set(a.name, { id:a.id, name:a.name }); }));
    const picks = Object.keys(this.state.wizArtistSel).filter(n=>this.state.wizArtistSel[n] && pool.has(n)).map(n=>pool.get(n));
    if (picks.length) this.setArtistFollows(picks, true);
  }
  flash(msg){ this.setState({ toast: msg }); clearTimeout(this._t); this._t = setTimeout(()=>this.setState({toast:null}), 2200); }

  openGate(title){
    // Re-render replaces nodes, so remember the opener by its tab-order position.
    // ponytail: index lookup; give openers stable ids if layouts start shifting on close.
    this._gateOpener = gateFocusables().indexOf(document.activeElement);
    this.setState({ gate:true, gateTitle: title||'Join the crew', menuOpen:false });
    // Dialog: move focus inside, keep Tab inside, Escape closes (WCAG 2.4.3 / 2.1.2).
    requestAnimationFrame(() => { const first = document.querySelector('.modal[role="dialog"] button'); if (first) first.focus(); });
    if (!this._gateKeys) {
      this._gateKeys = (e) => {
        if (!this.state.gate) return;
        if (e.key === 'Escape') { this.dismissGate(); return; }
        if (e.key !== 'Tab') return;
        // Cycle manually: engines differ on which controls Tab reaches (WebKit skips buttons).
        const items = Array.from(document.querySelectorAll('.modal[role="dialog"] button, .modal[role="dialog"] a[href]'));
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement);
        items[(i < 0 ? 0 : i + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
      };
      document.addEventListener('keydown', this._gateKeys);
    }
  }

  dismissGate(){
    this.setState({ gate:false });
    requestAnimationFrame(() => { const el = gateFocusables()[this._gateOpener]; if (el) el.focus(); });
  }

  toggleRsvp(id, status){
    if(!this.state.authed){ this.openGate(status==='going'?'Log in to RSVP':'Log in to save'); return Promise.resolve(false); }
    const cur = this.state.rsvp[id];
    return this.writeRsvp(id, cur===status ? null : status);
  }
  async writeRsvp(id, next){
    if (!supa || !this.state.authed || !this.state.userId || !ATTRIBUTION_UUID.test(String(id || ''))) return false;
    const uid = this.state.userId;
    const previous = this.state.rsvp[id] || null;
    const token = {};
    if (!this._rsvpWrites) this._rsvpWrites = new Map();
    if (this._rsvpWrites.has(id)) return false;
    this._rsvpWrites.set(id, token);
    this.setState(s=>{ const rsvp={...s.rsvp}; rsvp[id]=next; return {rsvp}; });
    try {
      const result = next===null
        ? await supa.from('attendance').delete().eq('user_id', uid).eq('event_id', id)
        : await supa.from('attendance').upsert({ user_id: uid, event_id: id, status: next }, { onConflict: 'user_id,event_id' });
      if (this._rsvpWrites.get(id) !== token) return false;
      if (!this.state.authed || this.state.userId !== uid) { this._rsvpWrites.delete(id); return false; }
      if (result && result.error) throw result.error;
      this._rsvpWrites.delete(id);
      this.loadMyShows(uid);
      return true;
    } catch (error) {
      if (this._rsvpWrites.get(id) !== token) return false;
      this._rsvpWrites.delete(id);
      if (!this.state.authed || this.state.userId !== uid) return false;
      this.setState(s=>{ const rsvp={...s.rsvp}; rsvp[id]=previous; return {rsvp}; });
      console.error('[app] attendance write failed:', error && error.message || 'unknown error');
      this.flash('Could not update your RSVP — try again');
      return false;
    }
  }
  toggleSave(id){
    if(!this.state.authed){ this.openGate('Log in to save'); return; }
    const uid = this.state.userId;
    if (!supa || !uid || !ATTRIBUTION_UUID.test(String(id || ''))) return;
    this._saveWrites = this._saveWrites || new Set();
    if (this._saveWrites.has(id)) return;
    this._saveWrites.add(id);
    const was = !!this.state.saved[id];
    this.setState(s=>({ saved:{...s.saved, [id]: !was} }));
    this.flash(was ? 'Removed from saved' : 'Saved to My Shows');
    const write = was
      ? supa.from('saved_events').delete().eq('user_id', uid).eq('event_id', id)
      : supa.from('saved_events').upsert({ user_id: uid, event_id: id }, { onConflict:'user_id,event_id', ignoreDuplicates:true });
    write.then(({ error })=>{
      this._saveWrites.delete(id);
      if (!error || this.state.userId !== uid) return;
      console.error('[app] saved_events write failed:', error.message);
      this.setState(s=>({ saved:{...s.saved, [id]: was} }));
      this.flash('Could not update saved — try again');
    });
  }
  // profiles.recap_includable: whether friends' recap cards may name this user. The row must confirm the write.
  toggleRecap(){
    const uid = this.state.userId, was = this.state.recapPrivacy;
    if (!supa || !uid || was === null || this.recapWriting) return; // one write at a time: a second tap could roll back to the wrong value
    this.recapWriting = true;
    this.setState({ recapPrivacy: !was });
    supa.from('profiles').update({ recap_includable: !was }).eq('id', uid).select('id').then(({ data, error })=>{
      this.recapWriting = false;
      if ((!error && data && data.length === 1) || this.state.userId !== uid) return;
      console.error('[app] recap_includable write failed:', error && error.message);
      this.setState({ recapPrivacy: was });
      this.flash('Could not save that setting — try again');
    });
  }
  // notification_prefs: one row per user; each toggle upserts just its own column.
  togglePref(key){
    const uid = this.state.userId;
    if (!supa || !uid || !PREF_COLS[key]) return;
    const was = !!this.state.setToggles[key];
    this.setState(s=>({ setToggles:{...s.setToggles, [key]: !was} }));
    supa.from('notification_prefs').upsert({ user_id: uid, [PREF_COLS[key]]: !was }, { onConflict:'user_id' }).then(({ error })=>{
      if (!error || this.state.userId !== uid) return;
      console.error('[app] notification_prefs write failed:', error.message);
      this.setState(s=>({ setToggles:{...s.setToggles, [key]: was} }));
      this.flash('Could not save that setting — try again');
    });
  }
  // friendships: accept (recipient, pending row) / decline (delete). Optimistic with rollback.
  // Accept / decline / remove / cancel: the row stays until the server confirms (spec 03).
  answerFriend(row, accept, name){
    const uid = this.state.userId;
    if (!supa || !uid || this.state.reqBusy[row.id]) return Promise.resolve(false);
    this.setState(x=>({ reqBusy:{ ...x.reqBusy, [row.id]: accept ? 'accept' : 'decline' } }));
    const q = supa.from('friendships');
    return (accept ? q.update({ status:'accepted' }).eq('id', row.id) : q.delete().eq('id', row.id)).then(({ error })=>{
      const busy = { ...this.state.reqBusy }; delete busy[row.id];
      if (this.state.userId !== uid) return false;
      if (error) { console.error('[app] friendships write failed:', error.message); this.setState({ reqBusy:busy }); this.flash('Could not update that request — try again'); return false; }
      this.setState(x=>({ reqBusy:busy, friendRows: accept ? x.friendRows.map(r=>r.id===row.id ? { ...r, status:'accepted' } : r) : x.friendRows.filter(r=>r.id!==row.id) }));
      if (name) this.flash(accept ? name + ' added to your crew' : 'Request declined');
      return true;
    });
  }
  // Find people: debounced RPC (2–64 chars server-side), stale answers ignored.
  searchPeople(q){
    clearTimeout(this._findT);
    const query = q.trim();
    this.setState({ findQuery:q, findError:false, ...(query.length < 2 ? { findResults:null, findBusy:false } : { findBusy:true }) });
    if (query.length < 2 || !supa) return;
    const token = this._findToken = {};
    this._findT = setTimeout(()=>{
      supa.rpc('search_public_profiles', { p_query:query, p_limit:20 }).then(({ data, error })=>{
        if (this._findToken !== token) return;
        if (error) { console.error('[app] people search failed:', error.message); this.setState({ findBusy:false, findError:true }); return; }
        this.setState({ findBusy:false, findResults:data || [] });
      });
    }, 250);
  }
  addFriend(p){
    const uid = this.state.userId, name = p.display_name || p.username || 'them';
    if (!supa || !uid || this.state.addBusy[p.id]) return;
    this.setState(x=>({ addBusy:{ ...x.addBusy, [p.id]:true }, addErr:{ ...x.addErr, [p.id]:'' } }));
    supa.from('friendships').insert({ requester_id:uid, recipient_id:p.id, status:'pending' }).then(({ error })=>{
      const busy = { ...this.state.addBusy }; delete busy[p.id];
      // 23505: already related — show the real state instead of an error.
      if (error && error.code !== '23505') { console.error('[app] friend request failed:', error.message); this.setState(x=>({ addBusy:busy, addErr:{ ...x.addErr, [p.id]:"We couldn't add " + name + '. Try again.' } })); return; }
      this.setState(x=>({ addBusy:busy, friendProfiles:{ ...x.friendProfiles, [p.id]:{ id:p.id, username:p.username, display_name:p.display_name, profile_image:p.profile_image, city:p.city, state:p.state } } }));
      this.loadFriends(uid);
    });
  }
  // Public profile: RPC (email/role only for self), then what the viewer may see.
  openPerson(id){
    if (!id) return;
    // Profiles are sign-in only (public_profile has no anon EXECUTE): signed out, prompt instead of reading.
    if (!this.state.authed) { this.openGate('Log in to see profiles'); return; }
    if (id === this.state.userId) { this.go('profile'); return; }
    this._focusMain = true;
    this.setState({ screen:'person', personId:id, person:null, personBusy:true, personError:false, personBioOpen:false, socMenu:null });
    if (typeof window !== 'undefined') window.scrollTo(0, 0);
    this.loadPerson(id);
  }
  loadPerson(id){
    if (!supa || !this.state.authed) return;
    this.setState({ personBusy:true, personError:false });
    const token = this._personToken = {};
    const nowIso = new Date().toISOString();
    Promise.all([
      supa.rpc('public_profile', { uid:id }),
      supa.from('artist_follows').select('artists(name)').eq('user_id', id),
      supa.from('attendance').select('status, events(id,title,date,venue_name,city,time_tbd)').eq('user_id', id).eq('status', 'going'),
      supa.from('attendance').select('event_id', { count:'exact', head:true }).eq('user_id', id).eq('status', 'attended'),
    ]).then(([prof, follows, going, seen])=>{
      if (this._personToken !== token) return;
      if (prof.error) { console.error('[app] profile load failed:', prof.error.message); this.setState({ personBusy:false, personError:true }); return; }
      const row = Array.isArray(prof.data) ? prof.data[0] : prof.data;
      this.setState({ personBusy:false, person: row ? {
        ...row,
        artists: (follows.data || []).map(f=>f.artists && f.artists.name).filter(Boolean),
        going: (going.data || []).map(a=>a.events).filter(e=>e && e.date && e.date >= nowIso).sort((a,b)=>a.date.localeCompare(b.date)),
        seenCount: seen.error ? null : seen.count,
      } : { private:true } });
    }, (e)=>{ if (this._personToken === token) { console.error('[app] profile load failed:', e && e.message); this.setState({ personBusy:false, personError:true }); } });
  }
  // ===== Plans + chat (spec 03) =====
  loadMyPlans(){
    const uid = this.state.userId;
    if (!supa || !uid) return;
    this.setState({ myPlansError:false });
    supa.from('plan_members').select('status, plans(id, event_id, creator_id, events(id,title,date,venue_name,city,time_tbd,image_url), plan_members(user_id, status, profiles(id,display_name,username,profile_image)))').eq('user_id', uid).then(({ data, error })=>{
      if (this.state.userId !== uid) return;
      if (error) { console.error('[app] plans load failed:', error.message); this.setState({ myPlans:[], myPlansError:true }); return; }
      this.setState({ myPlans:(data || []).filter(r=>r.plans && r.status !== 'declined').map(r=>({ id:r.plans.id, status:r.status, creator:r.plans.creator_id, event:r.plans.events || {},
        members:(r.plans.plan_members || []).filter(m=>m.status !== 'declined') })) });
    });
  }
  // "Plan with friends" on a show: one plan per show per creator (create_or_get_plan).
  planForEvent(eventId){
    if (!this.state.authed) { this.openGate('Log in to make plans'); return; }
    if (!supa) return;
    supa.rpc('create_or_get_plan', { p_event_id:eventId }).then(({ data, error })=>{
      if (error || !data) { console.error('[app] plan create failed:', error && error.message); this.flash("We couldn't start a plan. Try again."); return; }
      this.openPlan(data);
    });
  }
  openPlan(id){
    this._focusMain = true;
    this.setState({ screen:'plan', planId:id, plan:null, planMembers:[], planMsgs:[], planPending:[], planDraft:'', planNew:false, planMembersOpen:false, planGone:false, planError:false, socMenu:null });
    if (typeof window !== 'undefined') window.scrollTo(0, 0);
    this.loadPlan(id, true);
    clearInterval(this._planPoll);
    // ponytail: 10 s polling while the plan is open; switch to Supabase realtime if chat gets busy.
    this._planPoll = setInterval(()=>{ if (this.state.screen !== 'plan' || this.state.planId !== id) { clearInterval(this._planPoll); return; } this.loadPlanMessages(id); }, 10000);
  }
  loadPlan(id, first){
    if (!supa) return;
    const uid = this.state.userId;
    if (first) this.setState({ planBusy:true, planError:false });
    Promise.all([
      supa.from('plans').select('id, event_id, creator_id, events(id,title,date,venue_name,city,time_tbd)').eq('id', id).maybeSingle(),
      supa.from('plan_members').select('user_id, status, profiles(id,username,display_name,profile_image,city,state)').eq('plan_id', id),
    ]).then(([pl, mem])=>{
      if (this.state.planId !== id) return;
      if (pl.error || mem.error) { console.error('[app] plan load failed:', (pl.error || mem.error).message); this.setState({ planBusy:false, planError:true }); return; }
      const members = mem.data || [];
      // Not a member, or gone: one neutral view that never says which.
      if (!pl.data || !members.some(m=>m.user_id === uid)) { this.setState({ planBusy:false, planGone:true }); return; }
      this.setState({ planBusy:false, plan:pl.data, planMembers:members });
      this.loadPlanMessages(id);
    }, (e)=>{ if (this.state.planId === id) { console.error('[app] plan load failed:', e && e.message); this.setState({ planBusy:false, planError:true }); } });
  }
  loadPlanMessages(id){
    if (!supa) return;
    // Newest 200, shown oldest first.
    supa.from('plan_messages').select('id, user_id, body, created_at, profiles(display_name, username)').eq('plan_id', id).order('created_at', { ascending:false }).limit(200).then(({ data, error })=>{
      if (this.state.planId !== id || error) { if (error) console.error('[app] plan messages load failed:', error.message); return; }
      const rows = (data || []).slice().sort((a, b)=>String(a.created_at).localeCompare(String(b.created_at)));
      const last = this.state.planMsgs[this.state.planMsgs.length - 1], newest = rows[rows.length - 1];
      const fresh = !!last && !!newest && newest.id !== last.id;
      const log = document.getElementById('plan-log');
      const atEnd = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 40;
      this.setState({ planMsgs:rows, planNew: fresh && !atEnd });
      if (fresh && newest.user_id !== this.state.userId) this.announce('New message from ' + ((newest.profiles && (newest.profiles.display_name || newest.profiles.username)) || 'your crew').split(' ')[0]);
      if (atEnd) queueMicrotask(()=>{ const l = document.getElementById('plan-log'); if (l) l.scrollTop = l.scrollHeight; });
    });
  }
  setPlanRsvp(status){
    const uid = this.state.userId, id = this.state.planId;
    if (!supa || !uid || !id) return;
    if ((this.state.planMembers.find(m=>m.user_id === uid) || {}).status === status) return;
    this.setState(x=>({ planMembers: x.planMembers.map(m=>m.user_id === uid ? { ...m, status } : m) }));
    this._rsvpQ = (this._rsvpQ || Promise.resolve()).then(()=>supa.from('plan_members').upsert({ plan_id:id, user_id:uid, status }, { onConflict:'plan_id,user_id' })).then(({ error })=>{
      if (!error) return;
      console.error('[app] plan rsvp failed:', error.message); this.flash("We couldn't save that. Try again.");
      if (this.state.planId === id) this.loadPlan(id);
    });
  }
  // Text only, 1–500 chars (DB check). A failed send keeps its text with Try again.
  sendPlanMessage(retry){
    const uid = this.state.userId, id = this.state.planId;
    const body = (retry ? retry.body : this.state.planDraft).trim().slice(0, 500);
    if (!supa || !uid || !id || !body) return;
    const temp = retry ? retry.temp : 'tmp-' + Date.now();
    this.setState(x=>({ planDraft: retry ? x.planDraft : '', planPending:[...x.planPending.filter(p=>p.temp !== temp), { temp, body, failed:false }] }));
    queueMicrotask(()=>{ const l = document.getElementById('plan-log'); if (l) l.scrollTop = l.scrollHeight; });
    supa.from('plan_messages').insert({ plan_id:id, user_id:uid, body }).then(({ error })=>{
      if (this.state.planId !== id) return;
      if (error) { console.error('[app] plan message failed:', error.message); this.setState(x=>({ planPending: x.planPending.map(p=>p.temp === temp ? { ...p, failed:true } : p) })); return; }
      this.setState(x=>({ planPending: x.planPending.filter(p=>p.temp !== temp) }));
      this.loadPlanMessages(id);
    });
  }
  // Block / report / leave dialogs (desktop modal, phone sheet). Initial focus is Cancel.
  openDialog(kind, target, opener){
    // Focus returns to the invoking control: the "…" menu button when opened from its menu.
    this._dlgOpener = opener || (document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.bindKey : null);
    this.setState({ socMenu:null, dlg:{ kind, ...target, busy:false, err:'', reason:'' } });
    queueMicrotask(()=>document.getElementById('dlg-cancel')?.focus());
  }
  closeDialog(force, extra){
    if (!force && this.state.dlg && this.state.dlg.busy) return;
    this.setState({ dlg:null, ...extra });
    const key = this._dlgOpener;
    queueMicrotask(()=>{ const el = key && document.querySelector('[data-bind-key="' + CSS.escape(key) + '"]'); if (el) el.focus(); else this.focusMainHeading(); });
  }
  // First visible heading of the screen (h1, else an empty-state title); focusable without joining the tab order.
  focusMainHeading(){
    const h = Array.from(document.querySelectorAll('main h1, main .empty__title')).find(el=>el.offsetParent);
    if (!h) return false;
    h.tabIndex = -1; h.focus({ preventScroll:true });
    return true;
  }
  confirmDialog(){
    const d = this.state.dlg, uid = this.state.userId;
    if (!d || d.busy || !supa || !uid) return;
    if (d.kind === 'report' && !d.reason) return;
    this.setState(x=>({ dlg:{ ...x.dlg, busy:true, err:'' } }));
    const fail = (msg)=>(e)=>{ console.error('[app] ' + d.kind + ' failed:', e && e.message); this.setState(x=>({ dlg: x.dlg ? { ...x.dlg, busy:false, err:msg } : null })); };
    if (d.kind === 'block') {
      supa.from('user_blocks').insert({ blocker_id:uid, blocked_id:d.id }).then(({ error })=>{
        if (error && error.code !== '23505') return fail("We couldn't block " + d.name + '. Try again.')(error);
        // Client filter too: the person leaves every list at once.
        this.closeDialog(true, { blockedRows:[...(this.state.blockedRows || []).filter(b=>b.id !== d.id), { id:d.id, display_name:d.name, username:d.username || '' }],
          friendRows: this.state.friendRows.filter(r=>r.requester_id !== d.id && r.recipient_id !== d.id) });
        this.flash(d.name + ' is blocked.');
      });
    } else if (d.kind === 'report') {
      supa.from('content_reports').insert({ reporter_id:uid, content_type:'profile', content_id:d.id, reported_user_id:d.id, reason:d.reason }).then(({ error })=>{
        if (error) return fail("We couldn't send your report. Try again.")(error);
        this.closeDialog(true); this.flash('Report sent. Thank you.');
      });
    } else if (d.kind === 'remove') {
      this.answerFriend(d.row, false).then(ok=>{ if (ok) { this.closeDialog(true); this.flash(d.name + ' removed.'); } else this.setState(x=>({ dlg: x.dlg ? { ...x.dlg, busy:false, err:"We couldn't remove " + d.name + '. Try again.' } : null })); });
    } else if (d.kind === 'leave') {
      supa.rpc('leave_plan', { p_plan_id:d.id }).then(({ error })=>{
        if (error) return fail("We couldn't leave the plan. Try again.")(error);
        this._dlgOpener = 'crewtab-Plans';
        this.closeDialog(true, { myPlans:(this.state.myPlans || []).filter(p=>p.id !== d.id), screen:'crew', crewTab:'Plans' });
        this.flash('You left the plan.');
      });
    }
  }
  async submitSuggestion(){
    const s = this.state, uid = s.userId;
    if (!s.authed) { this.openGate('Log in to suggest an event'); return; }
    if (!supa || !uid || s.sugBusy) return;
    const artist = s.sugArtist.trim(), venue = s.sugVenue.trim(), link = s.sugLink.trim();
    const [city, st] = s.sugCity.split(',').map(x=>x.trim());
    let err = '';
    if (!artist) err = 'Enter the artist or headliner.';
    else if (!city) err = 'Enter the city.';
    else if (!s.sugDate) err = 'Pick the event date.';
    else if (link && !(Drop && Drop.safeUrl(link))) err = 'Enter a ticket link starting with https://';
    if (err) { this.setState({ sugError:err, sugDone:'' }); return; }
    this.setState({ sugBusy:true, sugError:'', sugDone:'' });
    // ponytail: date-only input -> noon UTC so no US timezone shows the previous day; time_tbd always (no time field).
    const { error } = await supa.from('events').insert({
      title: artist + (venue ? ' at ' + venue : ''), venue_name: venue || null, city, state: st || null,
      ticket_url: link || null, date: s.sugDate + 'T12:00:00Z', time_tbd: true, submitted_by: uid, status: 'pending_review',
    });
    if (this.state.userId !== uid) return;
    if (error) {
      console.error('[app] event suggestion failed:', error.message);
      this.setState({ sugBusy:false });
      this.flash('Could not submit — try again');
      return;
    }
    this.SUBMISSIONS = [{ title:artist, venue:venue || city, date:s.sugDate, status:'review', createdAt:new Date().toISOString() }, ...this.SUBMISSIONS];
    this.setState({ sugBusy:false, sugArtist:'', sugVenue:'', sugLink:'', sugDate:'', sugDone:'Submitted for review. Approved events appear in Discover.' });
  }
  acceptedFriendIds(){
    const uid = this.state.userId;
    return (this.state.friendRows||[]).filter(r=>r.status==='accepted').map(r=>r.requester_id===uid ? r.recipient_id : r.requester_id);
  }
  // Event detail social proof: which of my accepted friends are going. Re-runs when the open event or friend set changes.
  syncEventSocial(){
    const st = this.state, id = st.activeId;
    if (st.screen !== 'event' || !st.authed || !st.userId || !supa || !ATTRIBUTION_UUID.test(String(id || ''))) return;
    const ids = this.acceptedFriendIds();
    const key = st.userId + id + ids.join();
    if (this._socialKey === key) return;
    this._socialKey = key;
    if (!ids.length) { this.setState(s=>({ eventSocial:{...s.eventSocial, [id]: []} })); return; }
    supa.from('attendance').select('user_id').eq('event_id', id).eq('status', 'going').in('user_id', ids).then(({ data, error })=>{
      if (this._socialKey !== key) return;
      if (error) { console.error('[app] friends-going load failed:', error.message); return; }
      const going = (data||[]).map(r=>r.user_id).filter(u=>ids.includes(u));
      this.setState(s=>({ eventSocial:{...s.eventSocial, [id]: going} }));
    });
  }
  setState(update, cb){ super.setState(update, cb); this.syncEventSocial(); this.syncOffers(); this.syncCrew(); this.syncDetail(); }
  // Lists leave out cancelled/postponed shows, so one opened from My Shows or a
  // profile is fetched by id.
  syncDetail(){
    const st = this.state, id = st.activeId;
    if (st.screen !== 'event') { this._detailKey = null; return; }
    if (this._detailKey === id || !Drop || !Drop.fetchEvent || !ATTRIBUTION_UUID.test(String(id || ''))) return;
    if ((st.eventDetailRow && st.eventDetailRow.id === id) || (st.realEvents || []).some(r=>r.id === id)) return;
    this._detailKey = id;
    Drop.fetchEvent(id).then(row=>{
      if (this.state.activeId === id) this.setState({ eventDetailRow: row });
    }, ()=>{ if (this.state.activeId === id) this.flash('This event is no longer available'); });
  }
  // ===== Recap composer (spec 05) — photos never leave the browser (A52) =====
  openRecap(ev){
    (this.state.rcPhotos || []).forEach(p=>p.url && URL.revokeObjectURL(p.url));
    this.setState({ screen:'recap', recapEvent:{ id:ev.id, title:ev.title, venue_name:ev.venue_name, date:ev.date, timezone:ev.timezone || null },
      rcGateBusy:false, rcGateErr:false, rcPhotos:[], rcRating:0, rcAltFor:null, rcFileErr:'', rcBusy:false, rcRenderErr:false });
    if (typeof window !== 'undefined') window.scrollTo(0, 0);
  }
  // "Yes, I was there": record attendance (own row, RLS write-own), then open the composer.
  rcConfirmAttended(){
    const ev = this.state.recapEvent, uid = this.state.userId;
    if (!ev || !supa || !uid || this.state.rcGateBusy) return;
    this.setState({ rcGateBusy:true, rcGateErr:false });
    supa.from('attendance').upsert({ user_id:uid, event_id:ev.id, status:'attended' }, { onConflict:'user_id,event_id' }).then(({ error })=>{
      const here = (this.state.recapEvent || {}).id === ev.id; // a late answer for another show changes only its rsvp
      if (error) { console.error('[app] attendance save failed:', error.message); if (here) this.setState({ rcGateBusy:false, rcGateErr:true }); return; }
      this.setState(x=>({ rcGateBusy: here ? false : x.rcGateBusy, rsvp:{ ...x.rsvp, [ev.id]:'attended' } }));
    });
  }
  rcAddFiles(files){
    if (!Recap) return;
    let room = Recap.MAX_PHOTOS - this.state.rcPhotos.length, err = '';
    files.forEach(f=>{
      if (room <= 0) return;
      const bad = Recap.fileError(f);
      if (bad) { err = bad; return; }
      room--;
      const key = 'p' + (this._rcSeq = (this._rcSeq || 0) + 1);
      this.setState(x=>({ rcPhotos:[...x.rcPhotos, { key, loading:true, alt:'' }] }));
      const ready = /^video\//.test(f.type) ? Recap.videoStill(f).then(url=>({ url, kind:'video' }))
        : new Promise((res, rej)=>{ const url = URL.createObjectURL(f), img = new Image(); img.onload = ()=>res({ url, kind:'image' }); img.onerror = ()=>{ URL.revokeObjectURL(url); rej(new Error('decode')); }; img.src = url; });
      ready.then(({ url, kind })=>{
        if (!this.state.rcPhotos.some(p=>p.key === key)) { URL.revokeObjectURL(url); return; } // removed while decoding
        this.setState(x=>({ rcPhotos: x.rcPhotos.map(p=>p.key === key ? { key, url, kind, alt:'' } : p), rcAltFor:key }));
      }, ()=>{ if (this.state.rcPhotos.some(p=>p.key === key)) this.setState(x=>({ rcPhotos: x.rcPhotos.filter(p=>p.key !== key), rcFileErr: Recap.FILE_ERROR })); });
    });
    this.setState({ rcFileErr: err });
  }
  rcRemove(key){
    const p = this.state.rcPhotos.find(x=>x.key === key);
    if (p && p.url) URL.revokeObjectURL(p.url);
    this.setState(x=>({ rcPhotos: x.rcPhotos.filter(q=>q.key !== key), rcAltFor: x.rcAltFor === key ? null : x.rcAltFor }));
    queueMicrotask(()=>document.querySelector('.rc-slot')?.focus());
  }
  // Render the 1080×1920 PNG, then share it (where the browser can share files) or save it.
  rcExport(mode){
    const s = this.state, ev = s.recapEvent, photos = s.rcPhotos.filter(p=>p.url);
    if (!ev || !photos.length || s.rcBusy || !Recap) return;
    this.setState({ rcBusy:true, rcRenderErr:false });
    const date = ev.date ? new Date(ev.date).toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric', timeZone: ev.timezone || undefined }) : '';
    Recap.renderCard({ artist:ev.title || 'Your show', meta:Recap.metaLine(ev.venue_name, date), rating:s.rcRating, urls:photos.map(p=>p.url) }).then(blob=>{
      const name = 'drop-recap-' + Recap.slug(ev.title) + '.png';
      const file = new File([blob], name, { type:'image/png' });
      const save = ()=>{
        const url = URL.createObjectURL(blob), a = document.createElement('a');
        a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(()=>URL.revokeObjectURL(url), 4000);
        this.flash('Card saved.');
      };
      const done = ()=>{
        this.setState({ rcBusy:false });
        // Feeds the crew activity feed like native; after success only, never blocking.
        if (supa && s.userId) supa.from('recap_posts').upsert({ user_id:s.userId, event_id:ev.id }, { onConflict:'user_id,event_id' }).then(({ error })=>{ if (error) console.error('[app] recap_posts upsert failed:', error.message); });
      };
      if (mode === 'share' && CAN_SHARE_FILES) {
        return navigator.share({ files:[file], title:(ev.title || 'My night') + ' on Drop' }).then(done, (e)=>{
          if (e && e.name === 'AbortError') { this.setState({ rcBusy:false }); return; }
          save(); done(); // e.g. NotAllowedError after the async render: the card still lands on the device
        });
      }
      save(); done();
    }).catch(e=>{ console.error('[app] recap render failed:', e && e.message); this.setState({ rcBusy:false, rcRenderErr:true }); });
  }
  // Crew tab: shows an accepted friend is going to or interested in (native rule). Re-runs when the friend set changes.
  syncCrew(){
    const st = this.state;
    if (st.dtab !== 'Crew' || !st.authed || !st.userId || !supa) return;
    const ids = this.acceptedFriendIds(), key = st.userId + ids.join();
    if (this._crewKey === key) return;
    this._crewKey = key;
    if (!ids.length) { this.setState({ crewIds:{} }); return; }
    supa.from('attendance').select('event_id').in('user_id', ids).in('status', ['going', 'interested']).then(({ data, error })=>{
      if (this._crewKey !== key) return;
      if (error) console.error('[app] crew shows load failed:', error.message);
      const crewIds = {}; (data || []).forEach(r=>{ crewIds[r.event_id] = true; });
      this.setState({ crewIds });
    });
  }
  // Called after every render: the map element survives re-renders by moving into the new #mp-slot.
  // One live region outside the rebuilt tree; text set here is announced reliably.
  announce(text){
    if (!this._live) { this._live = document.createElement('div'); this._live.className = 'sr-only'; this._live.setAttribute('aria-live', 'polite'); document.body.appendChild(this._live); }
    if (this._live.textContent !== text) this._live.textContent = text;
  }
  afterMount(){
    if (this._focusMain && !this.state.personBusy && !this.state.planBusy && (!document.activeElement || document.activeElement === document.body) && this.focusMainHeading()) this._focusMain = false;
    if (this.state.screen === 'crew') { const t = document.querySelector('.s3-live')?.textContent || ''; if (t !== this._findSaid) { this._findSaid = t; if (t) this.announce(t); } }
    if (!this._menuDoc && typeof document !== 'undefined') { this._menuDoc = true; document.addEventListener('pointerdown', (e)=>{ if (this.state.socMenu && !(e.target.closest && e.target.closest('.s3-menuwrap'))) this.setState({ socMenu:null }); }); }
    if (this.state.screen === 'recap') this.announce(this.state.rcBusy ? 'Making your card...' : (document.querySelector('.rc-count')?.textContent || ''));
    if (typeof document !== 'undefined') document.documentElement.classList.toggle('rc-on', this.state.screen === 'recap');
    const slot = document.getElementById('mp-slot'), d = this._mapData;
    if (!slot || !d || !DropMap) return;
    if (!this._mapView) this._mapView = DropMap.createMapView({
      center: d.center,
      onMove: (ids)=>{ if (this.state.dview !== 'map' || this.state.screen !== 'discover') return; if ((this.state.mapInView || []).join() !== ids.join() || !this.state.mapInView) this.setState({ mapInView: ids }); },
      // Selecting a pin jumps the map just enough that the selected card never hides it.
      onSelect: (id)=>{ const p = (this._pins || []).find(x=>x.id === id); this.setState({ mapSel: id, mapSheet: false }); if (p && this._mapView) this._mapView.reveal(p.lng, p.lat); },
      onError: (e)=>{ console.error('[app] map failed:', e && e.message); this.setState({ mapErr: true }); },
      onEscape: ()=>document.getElementById('mp-view-map')?.focus(),
    });
    this._mapView.attach(slot, d);
    if (!this._mapLive) { this._mapLive = document.createElement('div'); this._mapLive.className = 'sr-only'; this._mapLive.setAttribute('aria-live', 'polite'); document.body.appendChild(this._mapLive); }
    const count = document.getElementById('mp-rail-h')?.textContent || '';
    if (this._mapLive.textContent !== count) this._mapLive.textContent = count;
  }
  // list_my_friend_edges: both directions with the other person's card; the server drops blocked pairs both ways.
  loadFriends(uid){
    if (!supa) return;
    const token = this._friendsToken = {};
    this.setState({ friendsLoading: this._friendsFor !== uid, friendsError:false });
    supa.rpc('list_my_friend_edges').then(({ data, error })=>{
      if (this._friendsToken !== token || this.state.userId !== uid) return;
      if (error) { console.error('[app] friends load failed:', error.message); this.setState({ friendsLoading:false, friendsError:true }); return; }
      const friendRows = [], friendProfiles = {};
      (data || []).filter(e=>e.status === 'accepted' || e.status === 'pending').forEach(e=>{
        friendRows.push({ id:e.friendship_id, requester_id:e.requester_id, recipient_id:e.recipient_id, status:e.status });
        friendProfiles[e.other_id] = { id:e.other_id, username:e.other_username, display_name:e.other_display_name, profile_image:e.other_profile_image, city:e.other_city, state:e.other_state };
      });
      this._friendsFor = uid;
      this.setState({ friendRows, friendProfiles, friendsLoading:false });
    }, (e)=>{ if (this._friendsToken === token) { console.error('[app] friends load failed:', e && e.message); this.setState({ friendsLoading:false, friendsError:true }); } });
  }

  primeEventIntent(intent){
    intent = intent || pendingEventIntent();
    if (!intent) return Promise.resolve(false);
    const requestToken = {};
    this._eventIntentRequest = requestToken;
    this.setState({ eventIntent:intent, eventIntentLoading:true, eventIntentReady:false, eventIntentStatus:'' });
    const cached = (this.CATALOG || []).find(row=>row.id===intent.eventId)
      || (this.state.realEvents || []).find(row=>row.id===intent.eventId);
    const request = cached ? Promise.resolve(cached) : (Drop && Drop.fetchEvent ? Drop.fetchEvent(intent.eventId) : Promise.reject(new Error('unavailable')));
    return request.then(row=>{
      const current = pendingEventIntent();
      if (this._eventIntentRequest !== requestToken || !current || current.eventId !== intent.eventId || current.action !== intent.action) return false;
      if (!row || row.id !== intent.eventId) throw new Error('not found');
      if (!this.CATALOG) this.CATALOG = [];
      if (!this.CATALOG.some(item=>item.id===row.id)) this.CATALOG.push(row);
      const rows = (this.state.realEvents || []).some(item=>item.id===row.id)
        ? this.state.realEvents : [...(this.state.realEvents || []), row];
      this.setState({ eventIntentEvent:row, eventDetailRow:row, eventIntentLoading:false, eventIntentStatus:'', realEvents:rows });
      if (this.state.authed) this.maybeResumeEventIntent();
      return true;
    }).catch(error=>{
      const current = pendingEventIntent();
      if (this._eventIntentRequest !== requestToken || !current || current.eventId !== intent.eventId || current.action !== intent.action) return false;
      if (error && error.message === 'not found') {
        clearPendingEventIntent();
        this.setState({ eventIntent:null, eventIntentEvent:null, eventIntentLoading:false, eventIntentReady:false, eventIntentStatus:'' });
        this.flash('This event is no longer available');
      } else {
        console.error('[app] event intent fetch failed:', error && error.message || 'unknown error');
        this.setState({ eventIntentLoading:false, eventIntentStatus:'Could not load this event. Retry when you are ready.' });
      }
      return false;
    });
  }
  maybeResumeEventIntent(){
    const intent = pendingEventIntent();
    if (!intent) {
      if (this.state.eventIntent) this.setState({ eventIntent:null, eventIntentEvent:null, eventIntentReady:false, eventIntentStatus:'' });
      return false;
    }
    if (!EVENT_INTENT_WEB_ACTIONS.has(intent.action)) {
      if (this.state.eventIntentReady) this.setState({ eventIntentReady:false });
      return true;
    }
    if (!this.state.authed || !this.state.userId || this.state.wizPhoneRequired) return false;
    if (['activation','rsvpmoment','reset','verify'].includes(this.state.screen)) return false;
    const row = this.state.eventIntentEvent;
    if (!row || row.id !== intent.eventId) { this.primeEventIntent(intent); return true; }
    this.setState({ screen:'event', activeId:intent.eventId, eventIntent:intent, eventIntentReady:true, eventIntentStatus:'', loading:false });
    if (typeof window!=='undefined') window.scrollTo(0,0);
    return true;
  }
  // After sign-in, finish what a public "Follow on Drop" link started: follow, then show the page.
  async maybeResumeNextTarget(){
    const target = pendingNextTarget();
    if (!target || !supa) return;
    if (!this.state.authed || !this.state.userId || this.state.wizPhoneRequired) return;
    if (['activation','rsvpmoment','reset','verify'].includes(this.state.screen) || pendingEventIntent()) return;
    clearPendingNextTarget();
    const uid = this.state.userId;
    const follow = !(await this._hadSessionAtLoad);
    if (this.state.userId !== uid) return;
    if (target.kind === 'artists') { this.go('artists'); return; }
    if (target.kind === 'creators') { location.assign('/creators'); return; }
    try {
      if (target.kind === 'artist') {
        const { data } = await supa.from('artists').select('id,name').eq('id', target.id).maybeSingle();
        if (!data) { this.flash('Could not find that artist'); return; }
        const r = follow ? await supa.from('artist_follows').insert({ user_id:uid, artist_id:data.id }) : null;
        if (this.state.userId !== uid) return;
        const ok = !!r && (!r.error || r.error.code === '23505');
        this.openArtist(data.name, data.id);
        if (ok) this.setState(x=>({ following:{...x.following, [data.name]:true} }));
        if (follow) this.flash(ok ? 'Following ' + data.name : 'Could not update your follow — try again');
      } else {
        const { venue } = await Drop.fetchVenueById(target.id);
        const r = follow ? await supa.from('venue_follows').insert({ user_id:uid, venue_name:venue.name, city:venue.city || '' }) : null;
        if (this.state.userId !== uid) return;
        const ok = !!r && (!r.error || r.error.code === '23505');
        this.setState({ screen:'venue', activeVenue:venue.name, venueCity:venue.city || '' });
        if (typeof window!=='undefined') window.scrollTo(0,0);
        if (ok) this.setState(x=>({ followingVenue:{...x.followingVenue, [venue.name]:true} }));
        if (follow) this.flash(ok ? 'Following ' + venue.name : 'Could not update your follow — try again');
      }
    } catch (e) {
      console.error('[app] next target failed:', e && e.message);
      this.flash('Could not open that page');
    }
  }
  finishActivation(){
    this.setState({ screen:'discover' });
    this.maybeResumeEventIntent();
    this.maybeResumeNextTarget();
    if (typeof window!=='undefined') window.scrollTo(0,0);
  }
  cancelEventIntent(){
    this._eventIntentRequest = null;
    this._eventIntentConfirm = null;
    clearPendingEventIntent();
    this.setState({ eventIntent:null, eventIntentEvent:null, eventIntentLoading:false, eventIntentReady:false, eventIntentBusy:false, eventIntentStatus:'' });
  }
  retryEventIntent(){
    this.primeEventIntent(pendingEventIntent());
  }
  async confirmEventIntent(){
    if (this.state.eventIntentBusy || !this.state.eventIntentReady || this.state.wizPhoneRequired) return;
    const intent = pendingEventIntent();
    const row = this.state.eventIntentEvent;
    if (!intent || !row || row.id !== intent.eventId || !EVENT_INTENT_WEB_ACTIONS.has(intent.action)) {
      this.cancelEventIntent();
      return;
    }
    if (!supa || !this.state.authed || !this.state.userId) {
      this.setState({ eventIntentStatus:'Log in before confirming this action.' });
      return;
    }
    const uid = this.state.userId;
    const confirmationToken = {};
    this._eventIntentConfirm = confirmationToken;
    this.setState({ eventIntentBusy:true, eventIntentStatus:'' });
    let ok = false;
    if (intent.action === 'going' || intent.action === 'interested') {
      ok = await this.writeRsvp(intent.eventId, intent.action);
    } else if (intent.action === 'follow' && row.venue_name) {
      try {
        const result = await supa.from('venue_follows').insert({ user_id:this.state.userId, venue_name:row.venue_name, city:row.city || '' });
        ok = !result.error || result.error.code === '23505';
      } catch (_) { ok = false; }
    }
    const current = pendingEventIntent();
    if (this._eventIntentConfirm !== confirmationToken || !this.state.authed || this.state.userId !== uid
      || !current || current.eventId !== intent.eventId || current.action !== intent.action) return;
    this._eventIntentConfirm = null;
    if (ok && intent.action === 'follow') this.setState(s=>({ followingVenue:{...s.followingVenue, [row.venue_name]:true} }));
    if (!ok) {
      this.setState({ eventIntentBusy:false, eventIntentStatus:'Nothing changed. Try again or cancel.' });
      return;
    }
    const label = intent.action === 'going' ? 'Going' : intent.action === 'interested' ? 'Interested' : 'Following venue';
    this.cancelEventIntent();
    this.flash(label + ' saved');
  }

  // ===== PHASE 1: real data loaders =====================================
  // Full upcoming catalog — EVERY published show, paged past PostgREST's
  // 1000-row cap, fetched once per session. City/date narrowing is client-
  // side so the city picker (all ~200 cities), venues browse and search
  // cover the whole DB instead of one 240-row page.
  loadFestivalCatalog(){
    if (this._festivalCatalogP) return this._festivalCatalogP;
    this._festivalCatalogP = Drop.fetchFestivals({ limit: 1000 })
      .catch(err => { this._festivalCatalogP = null; throw err; });
    return this._festivalCatalogP;
  }
  loadCatalog(){
    if (this._catalogP) return this._catalogP;
    const page = (offset, acc) => Drop.fetchEvents({ limit: 1000, offset })
      .then(rows => { acc.push(...(rows||[])); return (rows && rows.length === 1000) ? page(offset+1000, acc) : acc; });
    this._catalogP = Promise.all([page(0, []), this.loadFestivalCatalog().catch(() => [])]).then(([rows, festivals]) => {
      const byId = new Map(rows.map(row => [row.id, row]));
      (festivals || []).forEach(row => byId.set(row.id, row));
      rows = [...byId.values()].sort((a,b) => String(a.date||'').localeCompare(String(b.date||'')) || String(a.id||'').localeCompare(String(b.id||'')));
      this.CATALOG = rows;
      this.CITIES = this.deriveCities(rows);
      return rows;
    }).catch(err => { this._catalogP = null; throw err; });
    return this._catalogP;
  }
  deriveCities(rows){
    const seen = new Map();
    rows.forEach(r => {
      if (!r.city) return;
      const label = r.city + (r.state ? ', ' + r.state : '');
      const e = seen.get(label) || { label, city: r.city, state: r.state || '', count: 0 };
      e.count++; seen.set(label, e);
    });
    return [...seen.values()].sort((a,b)=> b.count-a.count || a.label.localeCompare(b.label));
  }
  loadEvents(){
    this.setState({ eventsLoading:true, eventsError:null, discPage: 0 });
    if (!Drop) { this.setState({ eventsLoading:false, eventsError:'Event catalog unavailable.' }); return; }
    this.loadCatalog().then(()=>{
      const label = this.state.city || '';
      const cityName = label === 'All cities' ? '' : label.split(',')[0].trim().toLowerCase();
      const win = dateWindow(this.state.dchip);
      const fromT = Date.parse(win.from), toT = Date.parse(win.to);
      const rows = this.CATALOG.filter(r => {
        if (cityName && (r.city||'').toLowerCase() !== cityName) return false;
        return Drop.eventOverlapsWindow(r, fromT, toT);
      });
      this.setState({ realEvents: rows, eventsLoading:false });
    }).catch(err=>{ console.error('[app] events fetch failed:', err.message); this.setState({ eventsLoading:false, eventsError:'Could not load shows — try again.' }); });
  }
  openFestival(eventId){
    const requestId = this._festivalRequest = (this._festivalRequest || 0) + 1;
    this._festivalRequestedId = eventId || null;
    this.setState({
      screen:'festival', festivalEvent:null, festivalSetTimes:[], stars:{},
      festivalLoading:true, festivalError:null, festTab:'All',
    });
    if (typeof window!=='undefined') window.scrollTo(0,0);
    if (!supa || !Drop) {
      this.setState({ festivalLoading:false, festivalError:'Festival schedules are unavailable right now.' });
      return;
    }
    Promise.all([this.loadCatalog(), this.loadFestivalCatalog()]).then(([rows, festivals]) => {
      if (requestId !== this._festivalRequest) return;
      const byId = new Map(rows.map(row => [row.id, row]));
      (festivals || []).forEach(row => byId.set(row.id, row));
      rows = [...byId.values()];
      const requestedRow = eventId ? rows.find(r => r.id === eventId && r.is_festival) : null;
      if (eventId && !requestedRow) {
        this.setState({ festivalEvent:null, festivalSetTimes:[], festivalLoading:false, festivalError:'This festival is not available or published.' });
        return;
      }
      const festivalRow = requestedRow || rows.find(r => r.is_festival) || null;
      if (!festivalRow) {
        this.setState({ festivalEvent:null, festivalSetTimes:[], festivalLoading:false, festivalError:'No upcoming festival is published yet.' });
        return;
      }
      const festival = mapRealEvent(festivalRow);
      this._festivalRequestedId = festival.id;
      this.setState({ festivalEvent:festival, festivalSetTimes:[], stars:{} });
      const picksP = this.state.userId
        ? supa.from('my_set_times').select('set_time_id').eq('user_id', this.state.userId)
        : Promise.resolve({ data:[], error:null });
      return Promise.all([
        supa.from('event_set_times').select('id,stage,artist_name,start_time,end_time,timezone,status').eq('event_id', festival.id).eq('status', 'published').order('start_time', { ascending:true }),
        picksP,
      ]).then(([setsResult, picksResult]) => {
        if (requestId !== this._festivalRequest) return;
        if (setsResult.error) throw setsResult.error;
        if (picksResult.error) throw picksResult.error;
        const setTimes = (setsResult.data || []).filter(r => r.status === 'published'); // belt and braces with the query filter
        const validIds = new Set(setTimes.map(r => r.id));
        const stars = {};
        (picksResult.data || []).forEach(r => { if (validIds.has(r.set_time_id)) stars[r.set_time_id] = true; });
        this.setState({ festivalEvent:festival, festivalSetTimes:setTimes, stars, festivalLoading:false, festivalError:null });
      });
    }).catch(err => {
      if (requestId !== this._festivalRequest) return;
      console.error('[app] festival schedule load failed:', err.message);
      this.setState({ festivalLoading:false, festivalError:'Could not load this festival schedule — try again.' });
    });
  }
  toggleFestivalSet(setTimeId){
    if (!this.state.authed || !this.state.userId) { this.openGate('Log in to build your schedule'); return; }
    this._festivalWrites = this._festivalWrites || new Set();
    if (this._festivalWrites.has(setTimeId)) return;
    this._festivalWrites.add(setTimeId);
    const wasOn = !!this.state.stars[setTimeId];
    this.setState(s => ({ stars:{ ...s.stars, [setTimeId]:!wasOn } }));
    const write = wasOn
      ? supa.from('my_set_times').delete().eq('user_id', this.state.userId).eq('set_time_id', setTimeId)
      : supa.from('my_set_times').upsert(
        { user_id:this.state.userId, set_time_id:setTimeId },
        { onConflict:'user_id,set_time_id', ignoreDuplicates:true }
      );
    write.then(({ error }) => {
      this._festivalWrites.delete(setTimeId);
      if (!error) return;
      console.error('[app] festival schedule write failed:', error.message);
      this.setState(s => ({ stars:{ ...s.stars, [setTimeId]:wasOn } }));
      this.flash('Could not update your schedule — try again');
    });
  }
  loadProfile(uid){
    if (!supa) return;
    supa.from('profiles').select('id,username,display_name,city,state,bio,profile_image,creator_status,creator_code').eq('id', uid).maybeSingle()
      .then(({ data, error })=>{ if (error) console.error('[app] profile load failed:', error.message); else this.setState({ profile: data || null }); });
    // recap_includable is not column-readable by clients: it comes from the owner-only settings function.
    supa.rpc('get_my_profile_settings').then(({ data, error })=>{
      const row = Array.isArray(data) ? data[0] : data;
      if (error || !row || row.id !== uid || this.state.userId !== uid || this.recapWriting) return;
      this.setState({ recapPrivacy: row.recap_includable === true });
    });
  }
  maybeRecordCreatorReferral(uid){
    var code = pendingCreatorCode();
    if (!supa || !uid || !code) return;
    supa.rpc('signup_compliance_status').then(({ data, error })=>{
      if (error || !data || data.user_id !== uid || data.complete !== true) return;
      supa.rpc('record_creator_referral', { p_code: code }).then(({ data: result, error: referralError })=>{
        if (referralError) return;
        if (['recorded', 'already_attributed', 'invalid_code', 'self_referral'].includes(result)) clearCreatorCode();
      });
    });
  }
  maybeRecordSignupReferral(user){
    var referral = pendingReferral();
    var uid = user && user.id;
    if (!supa || !uid || !referral || referral.ref === uid) {
      if (referral && referral.ref === uid) clearPendingReferral();
      return;
    }
    var createdAt = Date.parse(user.created_at || '');
    if (!Number.isFinite(createdAt) || createdAt <= referral.capturedAt) {
      clearPendingReferral();
      return;
    }
    if (!SIGNUP_REFERRAL_RPC_ENABLED) return;
    supa.rpc('signup_compliance_status').then(({ data, error })=>{
      if (error || !data || data.user_id !== uid || data.complete !== true) return;
      const settle = ({ data:result, error:referralError })=>{
        if (referralError) return;
        if (['recorded','already_attributed','ineligible','self_referral'].includes(result)) clearPendingReferral();
      };
      const record = ()=>supa.rpc('record_signup_referral', {
        p_referrer:referral.ref,
        p_kind:referral.kind,
        p_target:referral.target,
        p_source:referral.source
      }).then(settle);
      // Same order as the app (B18b): an invite link binds its invites row, which also records the referral; an unknown invite falls back to the plain referral.
      if (!referral.inviteId) { record(); return; }
      supa.rpc('bind_invite_signup', { p_invite:referral.inviteId }).then((bound)=>{
        if (!bound.error && bound.data === 'ineligible') record();
        else settle(bound);
      });
    });
  }
  loadUserData(uid){
    if (!supa) return;
    supa.from('attendance').select('event_id,status').eq('user_id', uid).then(({ data, error })=>{
      if (error) { console.error('[app] attendance load failed:', error.message); return; }
      const rsvp = {}; (data||[]).forEach(r=>{ rsvp[r.event_id] = r.status; });
      this.setState({ rsvp });
    });
    supa.from('artist_follows').select('artist_id, artists(name)').eq('user_id', uid).then(({ data, error })=>{
      if (error) { console.error('[app] artist_follows load failed:', error.message); return; }
      const following = {}; (data||[]).forEach(r=>{ if (r.artists && r.artists.name) following[r.artists.name] = true; });
      this.setState({ following });
    });
    supa.from('venue_follows').select('venue_name').eq('user_id', uid).then(({ data, error })=>{
      if (error) { console.error('[app] venue_follows load failed:', error.message); return; }
      const followingVenue = {}; (data||[]).forEach(r=>{ if (r.venue_name) followingVenue[r.venue_name] = true; });
      this.setState({ followingVenue });
    });
    supa.from('saved_events').select('event_id, events(id,title,date,venue_name,city,state,ticket_url,time_tbd,is_festival,status,image_url,event_artists(artists(id,name,genres,image_url)))').eq('user_id', uid).order('position', { referencedTable:'events.event_artists' }).then(({ data, error })=>{
      if (error) { console.error('[app] saved_events load failed:', error.message); return; }
      if (this.state.userId !== uid) return;
      const saved = {}; (data||[]).forEach(r=>{ saved[r.event_id] = true; });
      this.setState({ saved, savedRows: data || [] });
    });
    supa.from('events').select('id,title,venue_name,city,date,status,created_at').eq('submitted_by', uid).order('created_at', { ascending:false }).limit(50).then(({ data, error })=>{
      if (error) { console.error('[app] submissions load failed:', error.message); return; }
      if (this.state.userId !== uid) return;
      const SUB_MAP = { published:'live', pending_review:'review', rejected:'rejected' };
      this.SUBMISSIONS = (data||[]).filter(r=>SUB_MAP[r.status]).map(r=>({ title:r.title, venue:r.venue_name || r.city, date:String(r.date||'').slice(0,10), status:SUB_MAP[r.status], createdAt:r.created_at }));
      this.setState({ submissionsLoadedAt: Date.now() });
    });
    supa.from('notification_prefs').select('show_reminders,sale_alerts,comment_alerts,plan_messages').eq('user_id', uid).maybeSingle().then(({ data, error })=>{
      if (error) { console.error('[app] notification_prefs load failed:', error.message); return; }
      if (!data || this.state.userId !== uid) return;
      const setToggles = { ...DEFAULT_TOGGLES };
      Object.keys(PREF_COLS).forEach(k=>{ if (typeof data[PREF_COLS[k]] === 'boolean') setToggles[k] = data[PREF_COLS[k]]; });
      this.setState({ setToggles });
    });
    this.loadFriends(uid);
    this.loadMyPlans();
    Promise.all([
      supa.from('attendance').select('id', { count:'exact', head:true }).eq('user_id', uid).in('status', ['going','attended']),
      supa.from('artist_follows').select('artist_id', { count:'exact', head:true }).eq('user_id', uid),
    ]).then(([showsRes, artistsRes])=>{
      this.setState({ realShowsCount: showsRes.count || 0, realArtistsCount: artistsRes.count || 0 });
    }).catch(()=>{});
    this.loadMyShows(uid);
    this.loadLoggedShows(uid);
    this.loadAlerts(uid);
    this.loadRatings(uid);
    this.loadBlocked();
  }
  // Dedicated My Shows read — a join, not derived from Discover's fetch, so
  // it's not limited by Discover's city/date-window pagination. Mirrors
  // account.js's loadShows() query shape.
  loadMyShows(uid){
    if (!supa) return;
    supa.from('attendance')
      .select('status, created_at, events(id,title,date,venue_name,city,ticket_url,time_tbd,is_festival,event_artists(artists(id,name,genres)))')
      .eq('user_id', uid)
      .order('created_at', { ascending:false })
      .order('position', { referencedTable:'events.event_artists' })
      .limit(100)
      .then(({ data, error })=>{
        if (error) { console.error('[app] my shows load failed:', error.message); return; }
        this.setState({ myShowsRows: data || [] });
      });
  }
  // Free-text past shows the user logged manually (logged_shows) — separate
  // from attendance⋈events; merged into Wrapped's all-time/year tallies.
  loadLoggedShows(uid){
    if (!supa) return;
    supa.from('logged_shows')
      .select('artist_name,venue_name,city,state,show_date,event_id')
      .eq('user_id', uid)
      .order('show_date', { ascending:false })
      .limit(200)
      .then(({ data, error })=>{
        if (error) { console.error('[app] logged_shows load failed:', error.message); return; }
        this.setState({ loggedShows: data || [] });
      });
  }
  // Own alerts (RLS: own SELECT + UPDATE only, no DELETE → "Clear all" hides client-side).
  loadAlerts(uid){
    if (!supa) return;
    supa.from('alerts').select('id,kind,title,body,event_id,artist_id,plan_id,read,created_at')
      .eq('user_id', uid).order('created_at', { ascending:false }).limit(50)
      .then(({ data, error })=>{
        if (error) { console.error('[app] alerts load failed:', error.message); return; }
        this.setState({ alertRows: data || [], notifCleared:false });
      });
  }
  // Own show_ratings (RLS: read own; write own + has_attended_event). rating is 1–10 half-star units; web stars are whole (n*2).
  loadRatings(uid){
    if (!supa) return;
    supa.from('show_ratings').select('event_id,rating,notes,is_public,is_anonymous').eq('user_id', uid).then(({ data, error })=>{
      if (this.state.userId !== uid) return;
      if (error) { console.error('[app] show_ratings load failed:', error.message); return; }
      const ratingRows = {}; (data || []).forEach(r=>{ ratingRows[r.event_id] = r; });
      this.setState({ ratingRows });
    });
  }
  // Score only — mirrors native setShowRatingValue: keeps notes; a row without notes must stay private (DB check).
  rateShow(eventId, stars){
    const uid = this.state.userId, prev = this.state.ratingRows[eventId];
    if (!supa || !uid) return;
    const hasNotes = !!(prev && prev.notes && prev.notes.trim());
    const row = { user_id:uid, event_id:eventId, rating:stars*2, is_public: hasNotes ? prev.is_public : false, is_anonymous: hasNotes ? prev.is_anonymous : false, updated_at:new Date().toISOString() };
    const put = v=>this.setState(x=>({ ratingRows:{ ...x.ratingRows, [eventId]: v } }));
    put({ ...(prev || {}), event_id:eventId, rating:row.rating, is_public:row.is_public, is_anonymous:row.is_anonymous });
    supa.from('show_ratings').upsert(row, { onConflict:'user_id,event_id' }).then(({ error })=>{
      // Roll back only if no later rating replaced this one.
      if (error) { console.error('[app] show_ratings upsert failed:', error.message); if ((this.state.ratingRows[eventId] || {}).rating === row.rating) put(prev); this.flash('Could not save your rating — try again'); return; }
      this.flash('Rated '+stars+'★');
    });
  }
  // Past "going" → "attended" (ratings require attended per RLS).
  markAttended(eventId){
    const uid = this.state.userId;
    if (!supa || !uid) return;
    supa.from('attendance').update({ status:'attended' }).eq('user_id', uid).eq('event_id', eventId).eq('status', 'going').select('event_id').then(({ data, error })=>{
      if (error || !(data && data.length)) { if (error) console.error('[app] mark attended failed:', error.message); this.flash('Could not update — try again'); return; }
      this.loadMyShows(uid);
    });
  }
  // Blocked accounts (blocks are made in the app; web lists + unblocks). null = loading.
  loadBlocked(){
    if (!supa) return;
    const uid = this.state.userId;
    this.setState({ blockedRows:null, blockedError:false });
    supa.rpc('list_my_blocked_profiles').then(({ data, error })=>{
      if (this.state.userId !== uid) return;
      if (error) { console.error('[app] blocked load failed:', error.message); this.setState({ blockedError:true }); return; }
      this.setState({ blockedRows: data || [] });
    });
  }
  // Two-step sign-in (TOTP). Shown to admins only: their accounts can read
  // every user's data, so a password or OAuth login alone must not be enough.
  loadMfa(){
    const uid = this.state.userId;
    if (!supa || !uid || !supa.auth.mfa) return;
    Promise.all([supa.rpc('public_profile', { uid }), supa.auth.mfa.listFactors()]).then(([prof, factors])=>{
      if (this.state.userId !== uid) return;
      const row = Array.isArray(prof.data) ? prof.data[0] : prof.data;
      const totp = ((factors.data && factors.data.all) || []).filter(f=>f.factor_type === 'totp');
      this.setState({ mfaAdmin: !!(row && row.is_admin), mfaOn: totp.some(f=>f.status === 'verified') });
    }).catch((e)=>console.error('[app] two-step status failed:', e && e.message));
  }
  // An account with two-step sign-in on enters its code once per session
  // before the app goes on. Everyone else never sees this.
  async checkAal(){
    if (this.state.aalNeeded) this.setState({ aalNeeded:false, aalFactorId:null });
    const mfa = supa && supa.auth.mfa;
    if (!mfa || !mfa.getAuthenticatorAssuranceLevel) return;
    try {
      const { data } = await mfa.getAuthenticatorAssuranceLevel();
      if (!data || data.nextLevel !== 'aal2' || data.currentLevel === 'aal2') return;
      const { data: list } = await mfa.listFactors();
      const factor = ((list && list.totp) || []).find(f=>f.status === 'verified');
      if (factor) this.setState({ aalNeeded:true, aalFactorId:factor.id, aalCode:'', aalBusy:false, aalError:'' });
    } catch (_) {}
  }
  async verifyAal(e){
    this.prevent(e);
    const code = this.state.aalCode.replace(/\s/g, '');
    if (!supa || this.state.aalBusy || !this.state.aalFactorId || !/^\d{6}$/.test(code)) return;
    this.setState({ aalBusy:true, aalError:'' });
    let error = null;
    try { error = (await supa.auth.mfa.challengeAndVerify({ factorId:this.state.aalFactorId, code })).error; }
    catch (err) { error = err || true; }
    if (error) { this.setState({ aalBusy:false, aalError:'That code didn\u2019t match. Use the newest code from your authenticator app.' }); return; }
    this.setState({ aalNeeded:false, aalFactorId:null, aalCode:'', aalBusy:false });
    if (this.state.userId) { this.loadProfile(this.state.userId); this.loadUserData(this.state.userId); }
  }
  async startMfa(){
    if (!supa || this.state.mfaBusy) return;
    this.setState({ mfaBusy:true, mfaError:'' });
    try {
      // A half-finished setup leaves an unverified factor that blocks a fresh enroll.
      const { data: list } = await supa.auth.mfa.listFactors();
      for (const f of ((list && list.all) || []).filter(f=>f.factor_type === 'totp' && f.status !== 'verified')) {
        await supa.auth.mfa.unenroll({ factorId: f.id });
      }
      const { data, error } = await supa.auth.mfa.enroll({ factorType:'totp', friendlyName:'Drop admin' });
      if (error) throw error;
      this.setState({ mfaBusy:false, mfaCode:'', mfaEnroll:{ id:data.id, qr:data.totp.qr_code, secret:data.totp.secret } });
    } catch (e) {
      console.error('[app] two-step setup failed:', e && e.message);
      this.setState({ mfaBusy:false, mfaError:'Could not start setup. Try again.' });
    }
  }
  async verifyMfa(){
    const enroll = this.state.mfaEnroll, code = this.state.mfaCode.replace(/\s/g, '');
    if (!supa || !enroll || this.state.mfaBusy || !/^\d{6}$/.test(code)) return;
    this.setState({ mfaBusy:true, mfaError:'' });
    const { error } = await supa.auth.mfa.challengeAndVerify({ factorId: enroll.id, code });
    if (error) { this.setState({ mfaBusy:false, mfaError:'That code didn\u2019t match. Use the newest code, and check your phone\u2019s clock is set automatically.' }); return; }
    this.setState({ mfaBusy:false, mfaEnroll:null, mfaCode:'', mfaOn:true });
    this.flash('Two-step sign-in is on');
  }
  unblock(row){
    const uid = this.state.userId;
    if (!supa || !uid) return;
    this.setState(x=>({ blockedRows: x.blockedRows.filter(b=>b.id !== row.id) }));
    return supa.from('user_blocks').delete().eq('blocker_id', uid).eq('blocked_id', row.id).then(({ error })=>{
      if (error) { console.error('[app] unblock failed:', error.message); this.setState(x=>({ blockedRows: [...x.blockedRows, row] })); this.flash('Could not unblock — try again'); return false; }
      this.flash('Unblocked ' + (row.display_name || row.username || 'account'));
      return true;
    });
  }
  // Optimistic read-mark; ids = alert ids. Rolls back + flashes on error.
  markAlertsRead(ids){
    if (!supa || !ids.length) return;
    const flip = v=>this.setState(x=>({ alertRows: x.alertRows.map(a=>ids.includes(a.id) ? { ...a, read:v } : a) }));
    flip(true);
    const q = supa.from('alerts').update({ read:true });
    (ids.length === 1 ? q.eq('id', ids[0]) : q.in('id', ids)).then(({ error })=>{
      if (error) { console.error('[app] alerts update failed:', error.message); flip(false); this.flash('Could not update notifications — try again'); }
    });
  }
  // Every seller for the open show (ticket_offers is public for published
  // events), including other source rows of the same performance. Vetted and
  // de-duplicated like native; offers[id] = rows, or 'error' (card shows retry).
  syncOffers(force){
    const st = this.state, id = st.activeId;
    if (st.screen !== 'event' || (this._offersKey === id && !force)) return;
    this._offersKey = id;
    const done = (rows)=>{
      if (this._offersKey !== id) return;
      this.setState(s=>({ offers:{ ...s.offers, [id]: rows } }));
      if (!this._tkRefocus) return;
      this._tkRefocus = false;
      queueMicrotask(()=>(document.querySelector('#tk-list [tabindex="0"]') || document.getElementById('tk-retry'))?.focus());
    };
    if (!supa || !ATTRIBUTION_UUID.test(String(id || ''))) { done('error'); return; }
    this.offerEventIds(id)
      .then(ids=>supa.from('ticket_offers')
        .select('id,event_id,vendor,url,price_min,price_max,currency,price_includes_fees,kind,last_seen_at,last_refreshed,fetched_at')
        .in('event_id', ids))
      .then(({ data, error })=>{
        if (error || !Offers) { console.error('[app] ticket_offers load failed:', error ? error.message : 'offers.js missing'); done('error'); return; }
        done(Offers.bestOfferPerVendor(Offers.usableTicketOffers(data || [])));
      }, (e)=>{ console.error('[app] ticket_offers load failed:', e && e.message); done('error'); });
  }
  // Same-show source rows (native getComparableEventIds): published events
  // within ±3 h, then the fail-closed matcher. Any failure = this event only.
  async offerEventIds(id){
    const cols = 'id,title,date,city,venue_name,venue_id,time_tbd,timezone,source,event_artists(artist_id,position,artists(name))';
    const { data:anchor } = await supa.from('events').select(cols).eq('id', id).maybeSingle();
    const t = anchor ? Date.parse(anchor.date) : NaN;
    if (!Offers || !isFinite(t)) return [id];
    const H = 3 * 3600000, candidates = [anchor];
    for (let from = 0; ; from += 500) {
      const { data, error } = await supa.from('events').select(cols).eq('status', 'published')
        .gte('date', new Date(t - H).toISOString()).lte('date', new Date(t + H).toISOString()).order('id').range(from, from + 499);
      if (error) return [id];
      candidates.push(...(data || []).filter(c=>c.id !== id));
      if ((data || []).length < 500) break;
    }
    return Offers.comparableOfferEventIds(id, candidates);
  }
  // ===== Log a past show — archive picker query + bulk/manual writes =====
  // Recent PAST published events, optional title/venue search + year filter.
  logSearch(){
    if (!supa) return;
    this.setState({ logSearching:true });
    const nowIso = new Date().toISOString();
    let q = supa.from('events')
      .select('id,title,date,venue_name,city')
      .eq('status', 'published')
      .eq('lifecycle_status', 'scheduled')
      .lt('date', nowIso)
      .order('date', { ascending:false })
      .limit(30);
    // Strip chars that would break the PostgREST or=() filter syntax.
    const term = (this.state.logQuery || '').replace(/[,()]/g, ' ').trim();
    if (term) { const t = '%' + term + '%'; q = q.or('title.ilike.' + t + ',venue_name.ilike.' + t); }
    const yr = this.state.logYear;
    if (yr && yr !== 'All' && /^\d{4}$/.test(yr)) { q = q.gte('date', yr + '-01-01').lte('date', yr + '-12-31T23:59:59'); }
    q.then(({ data, error })=>{
      if (error) { console.error('[app] log archive search failed:', error.message); this.setState({ logSearching:false, logResults:[] }); return; }
      this.setState({ logResults: data || [], logSearching:false });
    });
  }
  // Bulk "I was there" → attendance(status:'attended'); duplicates ignored.
  logAddSelected(){
    const uid = this.state.userId, ids = Object.keys(this.state.logSelected || {});
    if (!supa || !uid || ids.length === 0) return;
    const rows = ids.map(id=>({ user_id:uid, event_id:id, status:'attended' }));
    supa.from('attendance').upsert(rows, { onConflict:'user_id,event_id', ignoreDuplicates:true }).then(({ error })=>{
      if (error && error.code !== '23505') { console.error('[app] log bulk add failed:', error.message); this.flash('Could not add — try again'); return; }
      const n = ids.length;
      this.setState({ logSelected:{} });
      this.loadMyShows(uid);
      this.flash('Added ' + n + ' show' + (n===1?'':'s') + ' to your history');
      this.go('myshows');
    });
  }
  // Manual entry → logged_shows (free-text; no matching catalog event).
  logSubmitManual(){
    const uid = this.state.userId;
    if (!supa || !uid) { this.flash('Log in to add shows'); return; }
    const artist = (this.state.logArtist || '').trim();
    const date = (this.state.logDate || '').trim();
    if (!artist || !date) { this.flash('Artist and date are required'); return; }
    const row = {
      user_id: uid, artist_id: null, artist_name: artist,
      venue_name: (this.state.logVenue || '').trim() || null,
      city: (this.state.logCity || '').trim() || null,
      state: (this.state.logState || '').trim().toUpperCase() || null,
      show_date: date, notes: fieldVal('log-notes').trim() || null,
    };
    supa.from('logged_shows').insert(row).then(({ error })=>{
      if (error) { console.error('[app] logged_shows insert failed:', error.message); this.flash('Could not save — try again'); return; }
      this.setState({ logArtist:'', logVenue:'', logCity:'', logState:'', logDate:'' });
      this.loadLoggedShows(uid);
      this.flash('Show added to your history');
      this.go('myshows');
    });
  }
  async sendPhoneCode(){
    if (!supa || this.state.wizPhoneBusy) return;
    const phone = normalizeVerificationPhone(this.state.wizPhone);
    if (!phone) {
      this.setState({ wizPhoneStatus:'Enter a valid 10-digit +1 phone number.' });
      return;
    }
    const requestId = this._wizPhoneRequest = (this._wizPhoneRequest || 0) + 1;
    this.setState({ wizPhoneBusy:true, wizPhoneStatus:'' });
    try {
      const result = await supa.functions.invoke('verify-phone', { body:{ action:'send', phone } });
      if (requestId !== this._wizPhoneRequest) return;
      if (result.error || !result.data || result.data.ok !== true) {
        this.setState({ wizPhoneStatus:await phoneVerificationFailure(result.error || result.data, 'send') });
        return;
      }
      this.setState({ wizPhonePending:phone, wizPhoneCode:'', wizPhoneStatus:'Code sent.', wizPhoneResendBlocked:true });
      this.startPhoneCooldown();
    } catch (error) {
      if (requestId === this._wizPhoneRequest) {
        this.setState({ wizPhoneStatus:phoneVerificationMessage(error && error.message, 'send') });
      }
    } finally {
      if (requestId === this._wizPhoneRequest) this.setState({ wizPhoneBusy:false });
    }
  }
  async resendPhoneCode(){
    if (!supa || !this.state.wizPhonePending || this.state.wizPhoneBusy || this.state.wizPhoneResendBlocked) return;
    const requestId = this._wizPhoneRequest = (this._wizPhoneRequest || 0) + 1;
    this.setState({ wizPhoneBusy:true, wizPhoneStatus:'' });
    try {
      const result = await supa.functions.invoke('verify-phone', { body:{ action:'send', phone:this.state.wizPhonePending } });
      if (requestId !== this._wizPhoneRequest) return;
      if (result.error || !result.data || result.data.ok !== true) {
        this.setState({ wizPhoneStatus:await phoneVerificationFailure(result.error || result.data, 'send') });
        return;
      }
      this.setState({ wizPhoneStatus:'New code sent.', wizPhoneResendBlocked:true });
      this.startPhoneCooldown();
    } catch (error) {
      if (requestId === this._wizPhoneRequest) {
        this.setState({ wizPhoneStatus:phoneVerificationMessage(error && error.message, 'send') });
      }
    } finally {
      if (requestId === this._wizPhoneRequest) this.setState({ wizPhoneBusy:false });
    }
  }
  async checkPhoneCode(){
    if (!supa || !this.state.wizPhonePending || this.state.wizPhoneBusy) return;
    const code = String(this.state.wizPhoneCode || '').replace(/\D/g, '').slice(0, 6);
    if (!/^\d{6}$/.test(code)) {
      this.setState({ wizPhoneStatus:'Enter the 6-digit code.' });
      return;
    }
    const requestId = this._wizPhoneRequest = (this._wizPhoneRequest || 0) + 1;
    this.setState({ wizPhoneBusy:true, wizPhoneStatus:'' });
    try {
      const result = await supa.functions.invoke('verify-phone', {
        body:{ action:'check', phone:this.state.wizPhonePending, code }
      });
      if (requestId !== this._wizPhoneRequest) return;
      if (result.error || !result.data || result.data.verified !== true) {
        this.setState({ wizPhoneStatus:await phoneVerificationFailure(result.error || result.data, 'check') });
        return;
      }
      this.clearPhoneCooldown();
      const required = this.state.wizPhoneRequired;
      this.setState({
        wizPhone:'', wizPhonePending:'', wizPhoneCode:'', wizPhoneVerified:true,
        wizPhoneStatus:'Phone ownership verified for this Drop account.'
      });
      if (required) {
        const sessionResult = await supa.auth.getSession();
        const session = sessionResult.data && sessionResult.data.session;
        const status = session && await supa.rpc('signup_compliance_status');
        if (!session || !status || status.error || signupComplianceState(session.user.id, status.data) !== 'complete') {
          this.setState({ wizPhoneVerified:false, wizPhoneStatus:'Phone verified. Refresh the page to finish account setup.' });
          return;
        }
        this.setState({ wizPhoneRequired:false, screen:'home' });
        await this.afterLogin();
      }
    } catch (error) {
      if (requestId === this._wizPhoneRequest) {
        this.setState({ wizPhoneStatus:phoneVerificationMessage(error && error.message, 'check') });
      }
    } finally {
      if (requestId === this._wizPhoneRequest) this.setState({ wizPhoneBusy:false });
    }
  }
  clearPhoneCooldown(){
    this._wizPhoneCooldownToken = (this._wizPhoneCooldownToken || 0) + 1;
    if (this._wizPhoneCooldown) window.clearTimeout(this._wizPhoneCooldown);
    this._wizPhoneCooldown = null;
  }
  startPhoneCooldown(){
    this.clearPhoneCooldown();
    const token = this._wizPhoneCooldownToken;
    this._wizPhoneCooldown = window.setTimeout(() => {
      if (token !== this._wizPhoneCooldownToken) return;
      this._wizPhoneCooldown = null;
      this.setState({ wizPhoneResendBlocked:false });
    }, 60_000);
  }
  clearPhoneVerificationState(nextState){
    this._wizPhoneRequest = (this._wizPhoneRequest || 0) + 1;
    this.clearPhoneCooldown();
    // Every sign-out / account-switch path passes userId:null; drop instance-held user data too.
    if (nextState && nextState.userId === null) { this._socialKey = null; this.SUBMISSIONS = []; }
    this.setState(Object.assign({
      wizPhone:'', wizPhonePending:'', wizPhoneCode:'', wizPhoneBusy:false,
      wizPhoneVerified:false, wizPhoneStatus:'', wizPhoneResendBlocked:false
    }, nextState || {}));
  }
  changePhoneNumber(){
    if (this.state.wizPhoneBusy) return;
    this.clearPhoneVerificationState();
  }
  startActivation(phoneRequired){
    this.clearPhoneVerificationState({ screen:'activation', wizStep:0, wizPhoneRequired:phoneRequired === true, authError:'' });
    if (typeof window!=='undefined') window.scrollTo(0,0);
  }
  async confirmSignupEmail(){
    if (!signupCompletionRequested() || typeof location === 'undefined') return false;
    const params = new URLSearchParams(location.search);
    const tokenHash = params.get('token_hash');
    if (!tokenHash) return false;
    // Supabase's PKCE signup template emits TokenHash with type=email.
    // Keep this route signup-only: recovery/invite/email-change tokens belong
    // to their own flows and must never be exchanged here.
    const valid = params.get('type') === 'email' && tokenHash.length <= 512;
    scrubSignupCompletionUrl(true);
    this.setState({ screen:'signup', authBusy:true, authError:'' });
    if (!valid) {
      scrubSignupCompletionUrl();
      this.setState({ authBusy:false, authError:'That confirmation link is invalid or expired. Request a new email and try again.' });
      return true;
    }
    this._confirmingSignupEmail = true;
    // verifyOtp replaces whatever session this browser holds, so keep it to hand back.
    let previous = null;
    try { previous = (await supa.auth.getSession()).data.session; } catch (_) {}
    let result;
    try { result = await supa.auth.verifyOtp({ token_hash:tokenHash, type:'email' }); }
    catch (_) { result = null; }
    if (!result || result.error || !result.data || !result.data.session) {
      this._confirmingSignupEmail = false;
      scrubSignupCompletionUrl();
      this.setState({ authBusy:false, authError:'That confirmation link is invalid or expired. Request a new email and try again.' });
      return true;
    }
    // The link signs in whoever opens it, so someone could send out the link for an
    // account they control and have another person set it up for them. Only the
    // browser that started this signup stays signed in; any other browser has
    // confirmed the email and now logs in itself.
    let started = '';
    try { started = localStorage.getItem(PENDING_SIGNUP_EMAIL_KEY) || ''; } catch (_) {}
    const user = result.data.session.user;
    const confirmed = String((user && user.email) || '').trim().toLowerCase();
    if (!confirmed || confirmed !== started) {
      let out;
      try { out = await supa.auth.signOut({ scope:'local' }); } catch (_) { out = { error:true }; }
      clearPendingReferral(); // captured after the account existed, so it could never earn credit
      scrubSignupCompletionUrl();
      if (out && out.error) {
        // signOut keeps the session when its request fails. Drop the stored copy and
        // start clean, or the next load would continue inside the linked account.
        try { localStorage.removeItem('sb-ebccwnkmsnhbljxxxdej-auth-token'); } catch (_) {}
        location.replace(location.pathname);
        return true;
      }
      if (previous) {
        // The opener was signed in as themselves: give that session back and carry on.
        try { await supa.auth.setSession({ access_token:previous.access_token, refresh_token:previous.refresh_token }); } catch (_) {}
        this.setState({ authBusy:false });
        this.flash('That confirmation link was for a different account.');
        try { await this.afterLogin(); }
        finally { this._confirmingSignupEmail = false; }
        return true;
      }
      this._confirmingSignupEmail = false;
      // On a phone the signup most likely started in the Drop app: offer a way back into it
      // (the app's login screen) instead of leaving the person on the website, signed out.
      const onPhone = typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent || '');
      this.setState({ authBusy:false, screen:'login', confirmedOpenApp:onPhone, authError:'Email confirmed. Log in to finish setting up your account.' });
      return true;
    }
    try { localStorage.removeItem(PENDING_SIGNUP_EMAIL_KEY); } catch (_) {}
    this.setState({ authBusy:false });
    try { await this.afterLogin(); }
    finally { this._confirmingSignupEmail = false; }
    return true;
  }
  async completeSignupRoute(session){
    if (this._signupCompletionPromise) return this._signupCompletionPromise;
    this._signupCompletionPromise = (async () => {
      const pending = takePendingOAuthCompliance();
      if (pending) {
        const completed = await supa.rpc('complete_signup_profile', {
          p_birthdate:pending.birthdate,
          p_terms_version:pending.termsVersion,
          p_privacy_version:pending.privacyVersion
        });
        if (completed.error || completed.data !== true) {
          const message = String(completed.error && completed.error.message || '').toLowerCase();
          if (message.includes('13 or older')) throw new Error('You must be 13 or older to use Drop.');
          if (message.includes('current terms') || message.includes('privacy policy')) {
            throw new Error('Accept Drop\u2019s current Terms and Privacy Policy to continue.');
          }
          throw new Error('Could not finish account setup. Please try signing up again.');
        }
      }
      const status = await supa.rpc('signup_compliance_status');
      const compliance = status.error ? 'unavailable' : signupComplianceState(session.user.id, status.data);
      if (compliance === 'unavailable' || compliance === 'required') {
        throw new Error('Could not confirm the account requirements. Please try signing up again.');
      }
      scrubSignupCompletionUrl();
      this.startActivation(compliance === 'phone-required');
      return true;
    })();
    try {
      return await this._signupCompletionPromise;
    } catch (error) {
      clearPendingOAuthCompliance();
      scrubSignupCompletionUrl();
      await supa.auth.signOut({ scope:'local' }).catch(() => undefined);
      this.clearPhoneVerificationState({
        authed:false, userId:null, userEmail:'', profile:null, screen:'signup',
        ...USER_DATA_RESET, authBusy:false, authError:error && error.message || 'Could not finish account setup. Please try signing up again.'
      });
      return false;
    } finally {
      this._signupCompletionPromise = null;
    }
  }
  async afterLogin(){
    if (!supa) return;
    const completingSignup = signupCompletionRequested();
    const { data } = await supa.auth.getSession();
      const session = data && data.session;
      if (!session) {
        if (completingSignup) {
          clearPendingOAuthCompliance();
          scrubSignupCompletionUrl();
          this.clearPhoneVerificationState({
            screen:'signup', authError:'Sign up or use the verified link from your email to finish account setup.'
          });
        } else if (this.state.pendingClaimArtistId) this.openGate('Log in to claim your profile');
        return;
      }
      // Password recovery is an explicit compliance exception. A valid
      // recovery/auth session may finish resetting before phone verification.
      if (this.state.screen === 'reset') return;
      if (completingSignup) {
        if (!(await this.completeSignupRoute(session))) return;
        if (this.state.wizPhoneRequired) {
          this.setState({ authed:true, userId:session.user.id, userEmail:session.user.email || '' });
          return;
        }
      } else {
        const status = await supa.rpc('signup_compliance_status');
        const compliance = status.error ? 'unavailable' : signupComplianceState(session.user.id, status.data);
        if (compliance === 'phone-required') {
          this.setState({ authed:true, userId:session.user.id, userEmail:session.user.email || '' });
          this.startActivation(true);
          return;
        }
        if (compliance === 'unavailable') {
          // Transient RPC failure: keep the session, never sign the user out.
          this.setState({ authBusy:false, authError:'Could not confirm the account requirements. Try again.' });
          this.flash('Could not confirm the account requirements. Try again.');
          return;
        }
        if (compliance !== 'complete') {
          await supa.auth.signOut({ scope:'local' }).catch(() => undefined);
          this.clearPhoneVerificationState({
            authed:false, userId:null, userEmail:'', profile:null, screen:'signup',
            ...USER_DATA_RESET, authBusy:false,
            authError:'Finish account setup through Get started before logging in.'
          });
          return;
        }
      }
      this.setState({ authed:true, userId: session.user.id, userEmail: session.user.email || '' });
      this.checkAal();
      // Authed users never sit on the marketing hero or an auth form —
      // Discover is the logged-in home (design: doLogin/doVerify → discover).
      const scr = this.state.screen;
      if (scr === 'home' || scr === 'login' || scr === 'signup') this.go('discover');
      this.loadProfile(session.user.id);
      this.loadUserData(session.user.id);
      this.maybeRecordSignupReferral(session.user);
      this.maybeRecordCreatorReferral(session.user.id);
      this.resumeTikTokCallback();
      if (this.state.screen === 'festival' && this.state.festivalEvent) {
        this.openFestival(this.state.festivalEvent.id);
      }
      this.maybeResumeClaimDeepLink();
      this.maybeResumeEventIntent();
      this.maybeResumeNextTarget();
  }
  async connectTikTok(){
    if (!supa || !this.state.authed) { this.openGate('Log in to connect TikTok'); return; }
    this.setState({ tiktokConnecting:true });
    try {
      const sandbox = new URLSearchParams(location.search).get('tiktok_sandbox') === '1';
      const functionName = sandbox
        ? 'tiktok-oauth-sandbox' : 'tiktok-oauth';
      const scope = sandbox
        ? 'user.info.basic,video.list,video.upload,video.publish'
        : 'user.info.basic,video.list';
      const config = await supa.functions.invoke(functionName, { method:'GET' });
      if (config.error || !config.data || !config.data.clientKey || !config.data.redirectUri) throw config.error || new Error('TikTok is not configured');
      if (config.data.redirectUri !== 'https://app.trydropapp.com/tiktok/callback') throw new Error('TikTok redirect is not configured safely');
      const state = randomToken(32), codeVerifier = sandbox ? null : randomToken(64);
      sessionStorage.setItem('drop.tiktok.oauth', JSON.stringify({ state, codeVerifier, functionName }));
      const url = new URL('https://www.tiktok.com/v2/auth/authorize/');
      url.search = new URLSearchParams({
        client_key: config.data.clientKey,
        response_type: 'code',
        scope,
        redirect_uri: config.data.redirectUri,
        state,
        ...(codeVerifier ? {
          code_challenge: await pkceChallenge(codeVerifier),
          code_challenge_method: 'S256',
        } : {}),
      }).toString();
      location.assign(url.toString());
    } catch (error) {
      this.setState({ tiktokConnecting:false });
      this.flash((error && error.message) || 'Could not start TikTok connection');
    }
  }
  async resumeTikTokCallback(){
    const params = new URLSearchParams(location.search);
    if (params.get('tiktok_callback') !== '1') return;
    const saved = sessionStorage.getItem('drop.tiktok.oauth');
    let flow = null;
    try { flow = saved && JSON.parse(saved); } catch (_) {}
    const finish = function (message) {
      sessionStorage.removeItem('drop.tiktok.oauth');
      history.replaceState({}, '', '/');
      this.go('settings');
      this.flash(message);
    }.bind(this);
    if (params.get('error') || !flow || params.get('state') !== flow.state || !params.get('code')) {
      finish('TikTok connection was cancelled or could not be verified');
      return;
    }
    // Consume browser state and scrub the one-time code before the network
    // request so repeated auth events cannot replay the exchange.
    sessionStorage.removeItem('drop.tiktok.oauth');
    history.replaceState({}, '', '/');
    try {
      const functionName = flow.functionName === 'tiktok-oauth-sandbox'
        ? 'tiktok-oauth-sandbox' : 'tiktok-oauth';
      const out = await supa.functions.invoke(functionName, {
        body: { code: params.get('code'), codeVerifier: flow.codeVerifier },
      });
      if (out.error || !out.data || !out.data.connected) throw out.error || new Error('TikTok connection failed');
      finish('TikTok connected');
    } catch (_) {
      finish('TikTok connection could not be completed');
    }
  }

  // ===== Artist detail + claim/edit-links (PHASE 1 real writes) ==========
  // Single entry point for every "go to an artist page" call site (lineup
  // chips, similar-artists, pick-artists grid, seo genre page) so the real
  // row fetch happens exactly once, in one place, no matter how the user
  // got there — same root-cause-fix shape as the RSVP/follow writes above.
  openArtist(name, id){
    this.setState({ screen:'artist', activeArtist:name, activeArtistId:id||null, activeArtistRow:null, claimStatus:null });
    if (typeof window!=='undefined') window.scrollTo(0,0);
    this.loadArtistDetail(name, id);
  }
  loadArtistDetail(name, id){
    if (!supa) return;
    const q = supa.from('artists').select('id,name,genres,image_url,merch_url,website_url,claimed_by,verified');
    (id ? q.eq('id', id) : q.eq('name', name)).maybeSingle().then(({ data, error })=>{
      if (error) { console.error('[app] artist detail load failed:', error.message); return; }
      // A slower reply for the previous artist must not overwrite the one now on screen.
      if (this.state.screen !== 'artist' || this.state.activeArtist !== name) return;
      this.setState({ activeArtistRow: data || null, activeArtistId: (data && data.id) || id || null });
      if (data && this.state.userId) this.loadClaimStatus(data.id);
    });
  }
  loadClaimStatus(artistId){
    if (!supa || !this.state.userId) return;
    supa.from('artist_claims').select('status').eq('artist_id', artistId).eq('user_id', this.state.userId).maybeSingle()
      .then(({ data, error })=>{ if (error) { console.error('[app] claim status load failed:', error.message); return; } if (this.state.activeArtistId !== artistId) return; this.setState({ claimStatus: data ? data.status : null }); });
  }
  // Opens the claim wizard for whatever artist row is currently loaded
  // (activeArtistRow/activeArtistId) — used both by the on-page "Claim this
  // profile" link and the ?claim= deep link below.
  startClaim(){
    const row = this.state.activeArtistRow;
    const hasListing = !!(row && row.id);
    this.setState({
      screen:'claim', claimStep:0, claimArtist:this.state.activeArtist, claimArtistId:hasListing?row.id:null,
      claimHasListing:hasListing, claimNotListed:!hasListing, claimNewName:hasListing?'':this.state.activeArtist,
      claimWebsite:'', claimSocial:'', claimEmail:this.state.userEmail||'', claimSubmitted:false, claimError:'',
    });
    if (typeof window!=='undefined') window.scrollTo(0,0);
  }
  openClaimFor(artistId){
    if (!supa) return;
    supa.from('artists').select('id,name,image_url,merch_url,website_url,claimed_by,verified').eq('id', artistId).maybeSingle().then(({ data, error })=>{
      if (error || !data) { this.flash('Could not find that artist'); return; }
      this.setState({ activeArtist:data.name, activeArtistId:data.id, activeArtistRow:data });
      this.startClaim();
    });
  }
  // ?claim=<artistId> deep link from the public site — resumed once a
  // session exists (right after login, or immediately if already logged in).
  maybeResumeClaimDeepLink(){
    const id = this.state.pendingClaimArtistId;
    if (!id) return;
    this.setState({ pendingClaimArtistId:null });
    this.openClaimFor(id);
  }
  logout(){
    if (this._rsvpWrites) this._rsvpWrites.clear();
    this._eventIntentRequest = null;
    this._eventIntentConfirm = null;
    clearPendingOAuthCompliance();
    if (supa) supa.auth.signOut({ scope:'local' }).catch(()=>{});
    this.clearPhoneVerificationState({ authed:false, userId:null, userEmail:'', profile:null, rsvp:{}, following:{}, followingVenue:{}, eventIntentReady:false, eventIntentBusy:false, realShowsCount:null, realArtistsCount:null, myShowsRows:[], loggedShows:[], logSelected:{}, logResults:[], ...USER_DATA_RESET });
  }
  async switchPhoneAccount(){
    clearPendingOAuthCompliance();
    if (supa) await supa.auth.signOut({ scope:'local' }).catch(()=>{});
    this.clearPhoneVerificationState({
      authed:false, userId:null, userEmail:'', profile:null, screen:'login',
      rsvp:{}, following:{}, followingVenue:{}, realShowsCount:null,
      realArtistsCount:null, myShowsRows:[], loggedShows:[], logSelected:{}, logResults:[], ...USER_DATA_RESET
    });
  }
  oauth(provider){
    if (!supa) { this.setState({ authError:'Login is unavailable. Refresh and try again.' }); return; }
    const signupOrigin = this.state.screen === 'signup';
    if (signupOrigin) {
      var rawCreatorCode = fieldVal('signup-creator-code');
      if (rawCreatorCode && !saveCreatorCode(rawCreatorCode)) {
        this.setState({ authError:'Creator codes use 4–24 letters or numbers.' });
        return;
      }
      var dobValue = fieldVal('signup-dob');
      var consented = fieldChecked('signup-consent');
      if (!dobValue) { this.setState({authError:'Enter your date of birth.'}); return; }
      var years = ageFromDob(dobValue);
      if (years == null || years < 13) { this.setState({authError:'You must be 13 or older to use Drop.'}); return; }
      if (!consented) { this.setState({authError:'Agree to the Terms and Privacy Policy to continue.'}); return; }
      if (!savePendingOAuthCompliance(dobValue)) {
        this.setState({authError:'Could not safely start signup. Refresh and try again.'});
        return;
      }
    } else {
      clearPendingOAuthCompliance();
    }
    const redirectTo = signupOrigin ? signupCompletionUrl() : authCallbackUrl();
    this.setState({ authBusy:true, authError:'' });
    supa.auth.signInWithOAuth({ provider, options: { redirectTo } })
      .then(out=>{
        this.setState({ authBusy:false });
        if (out.error) {
          if (signupOrigin) clearPendingOAuthCompliance();
          this.setState({ authError: out.error.message || 'Could not start signup.' });
        }
      })
      .catch(()=>{
        if (signupOrigin) clearPendingOAuthCompliance();
        this.setState({ authBusy:false, authError:'Could not start signup. Try again.' });
      });
  }

  renderVals(){
    const s = this.state;
    const fl = n => n===1 ? '1 friend' : n+' friends';
    // Avatars: same https-only guard as artist art (Drop.isRealArtUrl + safeUrl) before the CSS url() escape.
    const avStyle = img => { const ok = img && Drop && String(img).startsWith(SUPA_URL + '/') && Drop.isRealArtUrl(img) && Drop.safeUrl(img); const u = ok ? cssUrl(ok) : ''; return u ? 'background-image:'+u+';background-size:cover;background-position:center;' : ''; };

    // PHASE 1: real events — Discover/Home/Search/Event-detail all read from
    // s.realEvents (Drop.fetchEvents, PostgREST against the `events` table).
    // The design's mock EVENTS array is gone; every screen below that used to
    // reference it (Plans, crew builder, share cards, first-RSVP moment) now
    // falls back to a real loaded event (or a safe empty stand-in — never a
    // fabricated one) when nothing is loaded yet.
    const decorate = e => {
      return {
        ...e,
        gradStyle: 'background-image:'+e.grad,
        hasFriends: false,
        friendsLabel: '',
        open: (ev)=>{ this.prevent(ev); this.setState({screen:'event', activeId:e.id}); if(typeof window!=='undefined') window.scrollTo(0,0); },
        share: (evn)=>{ this.prevent(evn); this.shareEvent(e.id); },
      };
    };
    const eventRows = (s.realEvents||[]).slice();
    if (s.eventDetailRow && !eventRows.some(row=>row.id===s.eventDetailRow.id)) eventRows.push(s.eventDetailRow);
    const calledOff = r => !!r && (r.lifecycle_status === 'cancelled' || r.lifecycle_status === 'postponed');
    const events = eventRows.filter(r=>!calledOff(r)).map(mapRealEvent).map(decorate);
    const aeRow = eventRows.find(r=>r.id===s.activeId);
    const aeCallOff = calledOff(aeRow) ? Drop.eventAvailabilityText(aeRow) : '';
    // Never stand in another show: RSVP and save act on ae.id.
    const ae = aeRow ? decorate(mapRealEvent(aeRow)) : {
      id:null, title:'', venue:'', venueCity:'', dateShort:'', dateLong:'', price:'See tickets', genre:'',
      grad:EVENT_GRADS[0], gradStyle:'background-image:'+EVENT_GRADS[0], friends:0, goingCount:'—', interestedCount:'—',
      presaleLive:false, presaleCode:'', lineup:[], lineupArtists:[], city:'',
    };

    const aeSt = s.rsvp[ae.id];
    const aeSaved = !!s.saved[ae.id];
    const aeFriendIds = (s.eventSocial||{})[ae.id] || [];
    const aeFriendAvatars = aeFriendIds.slice(0,3).map(pid=>({ style: avStyle((s.friendProfiles[pid]||{}).profile_image) }));

    // Real artist/venue catalogs — derived from the currently-loaded real
    // events (event_artists join, already fetched — no new query/table)
    // instead of the design's invented ARTISTS_ALL/VENUES_ALL mock lists.
    // genre buckets reuse Drop.genreOf's real bucketing so it matches the
    // GENRES filter chips; there's no real follower/capacity count wired
    // this phase, so those fields are just left off rather than invented.
    // Artists from the FULL catalog (every artist with an upcoming show
    // anywhere — 700+), busiest first; the grid pages via artShown.
    const realArtists = (()=>{
      const seen = new Map();
      (this.CATALOG || s.realEvents || []).forEach(r=>(r.event_artists||[]).forEach(x=>{
        const a = x && x.artists; if (!a || !a.name) return;
        const e = seen.get(a.name);
        if (e) { e.shows++; return; }
        const genre = (a.genres && a.genres.length && Drop) ? Drop.genreOf({ event_artists:[{ artists:{ genres:a.genres } }] }) : '';
        seen.set(a.name, { id:a.id, name:a.name, genre, img: (Drop && Drop.isRealArtUrl(a.image_url) && Drop.safeUrl(a.image_url)) || '', upcoming:true, shows:1 });
      }));
      return [...seen.values()].sort((a,b)=> b.shows-a.shows || a.name.localeCompare(b.name));
    })();
    // Venues from the FULL catalog (not the city-scoped Discover window) so
    // Browse Venues covers every venue in the DB, with real state + counts.
    const realVenues = (()=>{
      const seen = new Map();
      (this.CATALOG || s.realEvents || []).forEach(r=>{
        if (!r.venue_name) return;
        const v = seen.get(r.venue_name) || { name:r.venue_name, city:r.city||'', state:r.state||'', count:0 };
        v.count++; seen.set(r.venue_name, v);
      });
      return [...seen.values()];
    })();

    // First-RSVP moment ("rm") — the first real loaded event, or none if
    // nothing has loaded yet (the template hides the event card via
    // rmHasEvent instead of showing a fabricated show).
    const rmEv = events[0] || null;
    const rmDisplayName = (s.profile && (s.profile.display_name || s.profile.username)) || (s.userEmail ? s.userEmail.split('@')[0] : 'there');

    const tabList = ['Happening','For You','Crew'].map(t=>({
      label:t, cls: s.dtab===t?'is-active':'', pressed: s.dtab===t ? 'true' : 'false',
      pick:()=>{ if (t === 'Crew') this._crewKey = null; this.setState({ dtab:t, mapSel:null }); },
    }));
    const chipDefs = [['all','All upcoming'],['today','Today'],['weekend','This weekend'],['30','Next 30 days']];
    const dateChips = chipDefs.map(([k,label])=>({ label, cls: s.dchip===k?'is-active':'', pressed: s.dchip===k ? 'true' : 'false', pick:()=>{ this.setState({ dchip:k, mapSel:null }); this.loadEvents(); } }));
    const dateChipLabel = ({all:'All upcoming',today:'Today',weekend:'This weekend','30':'Next 30 days'})[s.dchip];

    // City picker dropdown — filterable, scrollable catalog; picking a city
    // reloads the grid from Supabase for that city. Dot marks the active one.
    const cf = (s.cityFilter||'').trim().toLowerCase();
    // "All cities" heads the list; typing a state code or full state name
    // ("CO" / "Colorado") narrows to that state's cities.
    const cityList = [{ label:'All cities', state:'', count:(this.CATALOG||[]).length }, ...this.CITIES]
      .filter(c=>!cf || c.label.toLowerCase().includes(cf) || stateName(c.state).toLowerCase().includes(cf))
      .map(c=>({
        label: c.label,
        count: c.count + (c.count===1?' show':' shows'),
        dotStyle: c.label===s.city ? 'background:var(--accent);' : 'background:transparent;',
        pick:()=>{ this.setState({city:c.label, cityOpen:false, cityFilter:''}); this.loadEvents(); queueMicrotask(()=>document.getElementById('city-toggle')?.focus()); },
      }));
    const cityFilterEmpty = cityList.length===0;

    const menuRoute = {
      'Profile':'profile', 'My Shows':'myshows', 'Crew':'crew', 'Notifications':'notifications', 'Settings':'settings', 'Drop+':'wallet',
    };
    const menuItems = [
      ['Profile','var(--text)'],['My Shows','var(--text)'],['Crew','var(--text)'],
      ['Notifications','var(--text)'],['Drop+','var(--text)'],['Settings','var(--text)'],['Log out','var(--danger)'],
    ].map(([label,color])=>({ label, color, act:()=>{
      if(label==='Log out'){ this.setState({menuOpen:false}); this.logout(); this.go('home'); }
      else if(menuRoute[label]){ this.setState({menuOpen:false}); this.go(menuRoute[label]); }
      else { this.setState({menuOpen:false}); this.flash(label+' — coming soon'); }
    } }));

    const mobileMenu = [
      ['🔔','Notifications','var(--text)','notifications'],
      ['🎟️','My Shows','var(--text)','myshows'],
      ['👤','Profile','var(--text)','profile'],
      ['👥','Crew','var(--text)','crew'],
      ['✦','Drop+','var(--text)','wallet'],
      ['⚙','Settings','var(--text)','settings'],
      ['⎋','Log out','var(--danger)',null],
    ].map(([icon,label,color,route])=>({ icon, label, color, act:()=>{
      if(label==='Log out'){ this.setState({navOpen:false}); this.logout(); this.go('home'); }
      else { this.go(route); }
    } }));

    const waveBars = Array.from({length:44}).map((_,i)=>({
      style:'animation-delay:'+(-(i%11)*0.12)+'s;opacity:'+(0.45+0.55*Math.abs(Math.sin(i*0.7))),
    }));

    // Lineup chips carry the real artist id (from event_artists) when the
    // event came from a real fetch, so Artist-page follow can write through
    // to artist_follows; falls back to name-only when nothing is loaded yet.
    const lineupArtists = ae.lineupArtists || [];
    const lineup = lineupArtists.length
      ? lineupArtists.map((a,i)=>({ name:a.name, headStyle: i===0?'border-color:var(--accent);color:var(--accent);':'', open:()=>this.openArtist(a.name, a.id) }))
      : (ae.lineup||[]).map((name,i)=>({ name, headStyle: i===0?'border-color:var(--accent);color:var(--accent);':'', open:()=>this.openArtist(name, null) }));
    // ===== Tickets card (design spec 01; A50 price rules in offers.js) =====
    // One radiogroup of sellers and one primary, "Buy on {Seller}". With no
    // seller rows the event's own vetted ticket_url is the one row, price not claimed.
    const tkNow = Date.now();
    const offState = (s.offers||{})[ae.id]; // undefined = loading, 'error', or rows
    const tkCard = Array.isArray(offState) ? Offers.ticketRows(offState, tkNow) : { rows:[], tag:null };
    const legacyUrl = ae.ticketUrl && Offers && Offers.isUsableTicketUrl(ae.ticketUrl) ? ae.ticketUrl : '';
    const legacyRow = legacyUrl ? { id:'legacy', seller:Offers.hostOf(legacyUrl).replace(/^www\./, ''), url:legacyUrl, amount:null, caption:'', line:'See current total on seller site', tag:'' } : null;
    const tkRows = tkCard.rows.length ? tkCard.rows : (offState !== undefined && legacyRow ? [legacyRow] : []);
    // ponytail: no end time = 12 h after the start; add per-venue curfews if shows run later.
    const aeEnd = Date.parse(ae.endDate || '') || Date.parse(ae.date || '') + 12 * 3600000;
    const tkEnded = isFinite(aeEnd) && aeEnd < tkNow;
    const tkLoading = !tkEnded && offState === undefined;
    const tkError = !tkEnded && offState === 'error';
    const tkHasRows = !tkEnded && tkRows.length > 0;
    // Selection is the offer id; a vanished id falls back to the default (tagged row sorts first).
    const tkSel = tkRows.find(r=>r.id === (s.tkSel||{})[ae.id]) || tkRows[0] || null;
    // Native ticketOpenTarget: the selected link, else events.ticket_url, else the first linked row.
    const tkTarget = !tkHasRows || !tkSel ? null : tkSel.url ? tkSel : legacyRow || tkRows.find(r=>r.url) || null;
    // Selecting a row past the first 3 expands the list first, so the selection is never hidden.
    const tkPick = (row, prefix)=>{
      const deep = tkRows.indexOf(row) >= 3;
      this.setState(x=>({ tkSel:{ ...x.tkSel, [ae.id]: row.id }, tkAll: deep ? { ...x.tkAll, [ae.id]: true } : x.tkAll }));
      queueMicrotask(()=>document.getElementById(prefix + row.id)?.focus());
    };
    const TK_KEYS = { ArrowDown:1, ArrowRight:1, ArrowUp:-1, ArrowLeft:-1 };
    const tkKey = (e, i, prefix)=>{
      const n = tkRows.length;
      const j = e.key in TK_KEYS ? (i + TK_KEYS[e.key] + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
      if (j < 0) return;
      e.preventDefault();
      tkPick(tkRows[j], prefix);
    };
    const tkRowVm = prefix => (r, i)=>{
      const on = !!tkSel && r.id === tkSel.id;
      return {
        domId: prefix + r.id, checked: on ? 'true' : 'false', tabindex: on ? '0' : '-1',
        seller: r.seller, tag: r.tag, hasTag: !!r.tag, line: r.line, hasLine: !!r.line,
        priced: !!r.amount, amount: r.amount || 'Live price', amtCls: r.amount ? 'tk-row__amt' : 'tk-row__amt tk-row__amt--live',
        caption: r.caption, hasCaption: !!r.caption,
        // Name carries what the row shows (captions, stale note, tag): the visible text is replaced by it.
        label: [r.seller, ...(r.amount
          ? ['listed from ' + r.amount, ...(r.caption ? r.caption.split(' · ') : []), r.tag]
          : ['price not listed', r.line === 'Previous quote expired' ? r.line : '', 'see current total on seller site'])]
          .filter(Boolean).map((t, i)=>i ? t.charAt(0).toLowerCase() + t.slice(1) : t).join(', '),
        pick: ()=>tkPick(r, prefix), key: (e)=>tkKey(e, i, prefix),
      };
    };
    // >3 sellers collapse to 3; the selected row never hides.
    const tkExpanded = !!(s.tkAll||{})[ae.id];
    const tkRowsVisible = tkRows.map(tkRowVm('tkrow-')).filter((r, i)=>tkExpanded || i < 3 || tkRows[i] === tkSel);
    const tkSub = tkRows.length === 1 ? 'Only one seller lists this show right now.'
      : 'Same show, ' + tkRows.length + ' sellers — ' + (tkCard.tag && tkCard.tag.text === 'Lowest listed'
        ? 'compare listed prices to find the best deal.' : 'compare available prices or open a seller for its live total.');
    const tkSheetOpen = s.tkSheet === ae.id && tkHasRows;

    const lo = Math.min(s.priceMin, s.priceMax), hi = Math.max(s.priceMin, s.priceMax);
    // hi at the slider cap means "$200+" (unbounded above); lo 0 = free shows in
    const filterPrice = e => { const p = parseInt((e.price||'').replace(/\D/g,''),10); return isNaN(p) || (p >= lo && (hi >= 200 || p <= hi)); };
    const filterGenre = e => Object.keys(s.sGenres).filter(k=>s.sGenres[k]).length===0 || s.sGenres[e.genre];
    // Facet filters (price/genre-set/city/venue) come from the shared filter
    // panel and narrow BOTH the Discover grid and Search results.
    const facetPass = e => filterPrice(e) && filterGenre(e) && (!s.sCity || e.city===s.sCity) && (!s.sVenue || e.venue===s.sVenue);

    // ===== Genre filter (discover) =====
    const genreActive = !!s.genre;
    // Feed tabs filter the list and the map alike (A51). For You = shows by
    // followed artists or at followed venues; with no follows yet it is every
    // show (native's zero-signal fallback). Crew = shows a friend is going to
    // or interested in.
    const followA = s.following || {}, followV = s.followingVenue || {};
    const hasPicks = Object.values(followA).some(Boolean) || Object.values(followV).some(Boolean); // unfollow writes false
    const tabPass = e => s.dtab === 'For You' ? (!hasPicks || !!followV[e.venue] || e.lineup.some(n=>followA[n]))
      : s.dtab === 'Crew' ? !!(s.crewIds && s.crewIds[e.id]) : true;
    const discoverSource = (genreActive ? events.filter(e=>e.genre===s.genre) : events).filter(facetPass).filter(tabPass);
    // Tiles = every genre with a loaded show, busiest first. GENRES is only
    // the tint palette now; unknown genres get a stable hashed gradient.
    const genreCounts = {};
    events.forEach(e=>{ if (e.genre) genreCounts[e.genre] = (genreCounts[e.genre]||0)+1; });
    const genres = Object.keys(genreCounts).sort((a,b)=>genreCounts[b]-genreCounts[a]).map(name=>{
      const pal = this.GENRES.find(g=>g.name===name);
      const grad = pal ? pal.grad : 'background:'+gradFor('genre:'+name)+';';
      return {
        name,
        gradStyle: grad,
        tileStyle: grad + (s.genre===name ? 'box-shadow:0 0 0 2px var(--accent);' : ''),
        pick: (e)=>{ this.prevent(e); this.setState(st=>({ genre: st.genre===name ? null : name, discPage: 0 })); },
      };
    });
    const gridLabel = genreActive ? (s.genre+' shows') : dateChipLabel;
    const gridEmpty = discoverSource.length===0;
    const tabEmpty = events.some(tabPass) ? null : { 'For You': ['No picks yet', 'Follow a few artists and we’ll tune this to you.'], Crew: ['No crew plans yet', 'When friends mark Going, their shows land here.'] }[s.dtab] || null;

    // ===== Discover map (design spec 04) =====
    // Same events as the list; pins only where coordinates exist. States in
    // precedence order: loading, error, warming up (nothing mapped), map.
    const mapOn = s.screen === 'discover' && s.dview === 'map';
    const fmtAmt = Offers ? Offers.formatAmount : (v=>'$' + v);
    const pinEv = e => ({ title:e.title, venue_name:e.venue, date:e.date, timezone:e.timezone, price_min:e.priceMin, price_max:e.priceMax, currency:e.currency });
    const mapped = discoverSource.filter(e=>isFinite(e.lat) && isFinite(e.lng));
    const mapLoading = mapOn && (s.loading || s.eventsLoading);
    const mapWarm = mapOn && !mapLoading && !s.eventsError && !s.mapErr && mapped.length === 0;
    const mapReady = mapOn && !mapLoading && !mapWarm;
    const mapErrOn = mapReady && (!!s.mapErr || !!s.eventsError);
    const inView = s.mapInView ? new Set(s.mapInView) : null;
    const railSource = mapErrOn ? discoverSource : mapped.filter(e=>!inView || inView.has(e.id));
    const selEv = mapped.find(e=>e.id === s.mapSel) || null;
    const statusOf = id => s.rsvp[id] === 'going' ? 'going' : s.rsvp[id] === 'interested' ? 'interested' : null;
    const mapCard = (e, onMap) => {
      const st = statusOf(e.id), n = (s.goingCounts || {})[e.id];
      return {
        key: 'mp-card-' + e.id, cls: selEv && e.id === selEv.id ? 'is-sel' : '', current: selEv && e.id === selEv.id ? 'true' : null,
        gradStyle: 'background-image:' + e.grad + ';background-size:cover;background-position:center;',
        dateShort: e.dateLong, title: e.title, venue: e.venue,
        price: DropMap ? DropMap.priceText(pinEv(e), fmtAmt) : '', going: n > 0 ? n + ' going' : '',
        badge: st === 'going' ? 'Going' : st === 'interested' ? 'Interested' : '', badgeCls: st === 'going' ? 'mp-badge--going' : 'mp-badge--int',
        badgePath: st === 'going' ? 'M5 12l5 5 9-10' : 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
        pick: (ev)=>{ this.prevent(ev); if (!onMap) { e.open(ev); return; } this.setState({ mapSel: e.id }); if (this._mapView) this._mapView.reveal(e.lng, e.lat); },
      };
    };
    // ponytail: rail renders the first 50 by date; the heading keeps the full count.
    const mapRail = mapReady ? railSource.slice(0, 50).map(e=>mapCard(e, !mapErrOn)) : [];
    this._mapData = null; // afterMount attaches the map only when this is set
    if (mapReady && !mapErrOn && mapped.length && DropMap) {
      const pins = mapped.map(e=>({ id:e.id, lat:e.lat, lng:e.lng, status:statusOf(e.id), label:DropMap.pinLabel(pinEv(e), s.mapLabel, fmtAmt), name:DropMap.pinName(pinEv(e), statusOf(e.id), fmtAmt) }));
      const pinKey = pins.map(p=>p.id + p.status + p.label).join();
      const fitKey = s.city + '|' + pins.map(p=>p.id).join();
      if (pinKey !== this._pinKey) { this._pinKey = pinKey; this._pins = pins; }
      this._mapData = { pins: this._pins, selectedId: selEv ? selEv.id : null, fit: fitKey !== this._fitKey, center: [mapped[0].lng, mapped[0].lat] };
      this._fitKey = fitKey;
      // Going counts for the rail (one batched RPC; failure just hides "N going").
      const want = mapped.map(e=>e.id).filter(id=>!(id in (s.goingCounts || {})));
      if (want.length && Drop && this._goingAsk !== want.join()) {
        this._goingAsk = want.join();
        Drop.fetchGoingCounts(want).then(m=>this.setState(x=>({ goingCounts: { ...Object.fromEntries(want.map(id=>[id, 0])), ...x.goingCounts, ...m } })));
      }
    }

    // Discover pagination (design: 24/page client pager over the loaded set)
    const PAGE = 24;
    const discTotalPages = Math.max(1, Math.ceil(discoverSource.length/PAGE));
    const discPage = Math.min(s.discPage, discTotalPages-1);
    const discoverEvents = discoverSource.slice(discPage*PAGE, (discPage+1)*PAGE);
    const discShowPager = discTotalPages>1;
    const discPageLabel = 'Page '+(discPage+1)+' of '+discTotalPages;
    const discPrevDisabled = discPage<=0;
    const discNextDisabled = discPage>=discTotalPages-1;

    // ===== Search =====
    const q = s.query.trim().toLowerCase();
    const searchEmpty = q.length===0;
    // No query and no facet = the full Discover set (his rule). A query OR
    // any facet searches the WHOLE catalog (every city/state), so "Miami",
    // "Texas" or the Austin city facet work from any city.
    const facetActive = !!(s.sCity || s.sVenue || s.priceMin>0 || s.priceMax<200 || Object.keys(s.sGenres).some(k=>s.sGenres[k]));
    this._catMapped = this.CATALOG ? (this._catMapped || this.CATALOG.map(mapRealEvent)) : null;
    const searchPool = ((searchEmpty && !facetActive) || !this._catMapped) ? events : this._catMapped.map(decorate);
    const matched = searchPool.filter(e =>
      (searchEmpty || e.title.toLowerCase().includes(q) || e.venueCity.toLowerCase().includes(q) || e.genre.toLowerCase().includes(q) || (e.state||'').toLowerCase()===q || stateName(e.state).toLowerCase().includes(q) || e.lineup.join(' ').toLowerCase().includes(q))
      && facetPass(e));
    const searchResults = matched;
    const searchHasResults = matched.length>0;
    const searchNoResults = matched.length===0;
    const resultsLabel = searchEmpty
      ? matched.length + ' show' + (matched.length===1?'':'s')
      : matched.length + ' result' + (matched.length===1?'':'s') + ' for "' + s.query + '"';
    const searchGeoActive = s.searchGeo==='active';
    const searchGeoPending = s.searchGeo==='pending';
    const searchGeoIdle = s.searchGeo==='idle';
    const searchLocPillLabel = 'Near me · ' + s.distance + ' mi';
    const searchGeoBtnLabel = searchGeoPending ? 'Locating…' : 'Use my location';
    // ===== Search filter dropdowns (design round 4) =====
    // Distance dropdown — cosmetic radius (same as the old chips; real geo
    // narrowing isn't wired server-side yet).
    const distOptions = ['5','10','25','50'].map(d=>({
      label:'Within '+d+' mi', selected: s.distance===d,
      checkGlyph: s.distance===d?'✓':'',
      checkStyle: s.distance===d ? 'background:var(--grad-glow-fill);color:var(--ink);border-color:transparent;' : 'background:var(--glass);color:transparent;',
      pick:()=>this.setState({distance:d, sDistOpen:false}),
    }));
    const distLabel = 'Within '+s.distance+' mi';
    // Genre / city / venue facets — built from the loaded events (client-side
    // filters over what Discover fetched for the current city).
    // Facet OPTION lists always cover the whole catalog (so any city/venue/
    // genre is pickable from anywhere); the facet FILTERS then narrow the pool.
    const facetSrc = this._catMapped || searchPool;
    const sGenreCounts = {};
    facetSrc.forEach(e=>{ if(e.genre) sGenreCounts[e.genre]=(sGenreCounts[e.genre]||0)+1; });
    const sgf = (s.searchGenreFilter||'').trim().toLowerCase();
    const searchGenreList = this.GENRES
      .filter(g=>!sgf || g.name.toLowerCase().includes(sgf))
      .map(g=>{ const on=!!s.sGenres[g.name]; const n=sGenreCounts[g.name]||0; return {
        name:g.name, count:n+(n===1?' show':' shows'),
        checkGlyph: on?'✓':'', checkStyle: on?'background:var(--grad-glow-fill);color:var(--ink);border-color:transparent;':'background:var(--glass);color:transparent;',
        pick:()=>this.setState(st=>({ sGenres:{...st.sGenres, [g.name]: !st.sGenres[g.name]} })),
      }; });
    const searchGenreEmpty = searchGenreList.length===0;
    const sGenSel = Object.keys(s.sGenres).filter(k=>s.sGenres[k]);
    const searchGenreLabel = sGenSel.length===0 ? 'All genres' : sGenSel.length===1 ? sGenSel[0] : (sGenSel[0]+' +'+(sGenSel.length-1));
    const sCityCounts = {};
    facetSrc.forEach(e=>{ if(e.city) sCityCounts[e.city]=(sCityCounts[e.city]||0)+1; });
    const sCityCat = Object.keys(sCityCounts).map(c=>({name:c,n:sCityCounts[c]})).sort((a,b)=> b.n-a.n || a.name.localeCompare(b.name));
    const scf = (s.sCityFilter||'').trim().toLowerCase();
    const searchCityList = sCityCat.filter(c=>!scf || c.name.toLowerCase().includes(scf)).map(c=>({
      label:c.name, count:c.n+(c.n===1?' show':' shows'),
      pick:()=>this.setState({sCity:c.name, sCityOpen:false, sCityFilter:''}),
    }));
    const searchCityEmptyList = searchCityList.length===0;
    const searchCityLabel = s.sCity || 'All cities';
    const sVenueCounts = {};
    facetSrc.forEach(e=>{ if(e.venue) sVenueCounts[e.venue]=(sVenueCounts[e.venue]||0)+1; });
    const sVenueCat = Object.keys(sVenueCounts).map(v=>({name:v,n:sVenueCounts[v]})).sort((a,b)=> b.n-a.n || a.name.localeCompare(b.name));
    const svf = (s.sVenueFilter||'').trim().toLowerCase();
    const searchVenueList = sVenueCat.filter(v=>!svf || v.name.toLowerCase().includes(svf)).map(v=>({
      name:v.name, count:v.n+(v.n===1?' show':' shows'),
      pick:()=>this.setState({sVenue:v.name, sVenueOpen:false, sVenueFilter:''}),
    }));
    const searchVenueEmptyList = searchVenueList.length===0;
    const searchVenueLabel = s.sVenue || 'All venues';
    const trending = ['Melodic','House','Dubstep','Techno','Bass','Trance'];
    const trendingChips = trending.map(t=>({ label:t, pick:()=>this.setState({query:t}) }));
    // ponytail: no search-history table this phase — stays empty (the
    // "Recent searches" row hides itself via hasRecentSearches).
    const recent = [];
    const recentSearches = recent.map(r=>({ label:r, pick:()=>this.setState({query:r}) }));
    const typeaheadGroups = searchEmpty ? [] : [
      { label:'Events', items: matched.slice(0,3).map(e=>({ icon:'♪', label:e.title, pick:()=>{ this.setState({screen:'event', activeId:e.id, query:''}); if(typeof window!=='undefined') window.scrollTo(0,0); } })) },
      { label:'Genres', items: this.GENRES.filter(g=>g.name.toLowerCase().includes(q)).map(g=>({ icon:'◆', label:g.name+' shows', pick:()=>this.setState({query:g.name}) })) },
      { label:'Artists', items: realArtists.filter(a=>a.name.toLowerCase().includes(q)).slice(0,3).map(a=>({ icon:'♪', label:a.name, pick:()=>{ this.setState({query:''}); this.openArtist(a.name, null); } })) },
    ].filter(grp=>grp.items.length>0);
    const typeaheadOpen = !searchEmpty && typeaheadGroups.length>0;

    // ===== Festival — real event_set_times rows only =====
    const festival = s.festivalEvent;
    const festSetTimes = s.festivalSetTimes || [];
    const festivalTimeZone = (festival && festival.timezone) || (festSetTimes.find(se=>se.timezone) || {}).timezone || '';
    const festTabs = ['All','My schedule'].map(t=>({
      label:t,
      cls:s.festTab===t?'is-active':'',
      selected:s.festTab===t?'true':'false',
      pick:()=>{
        if (t === 'My schedule' && !this.state.authed) { this.openGate('Log in to build your schedule'); return; }
        this.setState({festTab:t});
      },
    }));
    const starredSets = festSetTimes.filter(se=>s.stars[se.id]);
    const clashNames = new Map();
    const clashPairs = [];
    for (let i=0; i<starredSets.length; i++) {
      for (let j=i+1; j<starredSets.length; j++) {
        if (!setsOverlap(starredSets[i], starredSets[j])) continue;
        const a=starredSets[i], b=starredSets[j];
        clashPairs.push([a,b]);
        clashNames.set(a.id, [...(clashNames.get(a.id)||[]), b.artist_name]);
        clashNames.set(b.id, [...(clashNames.get(b.id)||[]), a.artist_name]);
      }
    }
    const festClashBanner = clashPairs.length
      ? clashPairs[0][0].artist_name+' and '+clashPairs[0][1].artist_name+' overlap in your schedule'+(clashPairs.length>1?' (+'+(clashPairs.length-1)+' more clash'+(clashPairs.length>2?'es':'')+')':'')+'.'
      : null;
    const stageColors = ['var(--going)','var(--interested)','var(--attended)','var(--gold)','var(--accent)'];
    const groupedStages = new Map();
    festSetTimes
      .filter(se=>s.festTab==='All' || !!s.stars[se.id])
      .forEach(se=>{
        const stage = se.stage || 'Stage TBA';
        const zone = se.timezone || festivalTimeZone || undefined;
        const dayKey = zonedDayKey(se.start_time, zone);
        const groupKey = dayKey + '|' + stage;
        if (!groupedStages.has(groupKey)) groupedStages.set(groupKey, { stage, dayKey, dayLabel:zonedDayLabel(se.start_time, zone), sets:[] });
        groupedStages.get(groupKey).sets.push(se);
      });
    const stages = [...groupedStages.values()]
      .sort((a,b)=>a.dayKey.localeCompare(b.dayKey) || a.stage.localeCompare(b.stage))
      .map((group, stageIndex)=>({
      name:group.stage,
      dayLabel:group.dayLabel,
      accent:'background:'+stageColors[stageIndex%stageColors.length]+';',
      sets:group.sets.map(se=>{
        const on=!!s.stars[se.id];
        const clashes=clashNames.get(se.id)||[];
        const zone=se.timezone||festivalTimeZone||undefined;
        return {
          time:zonedTime(se.start_time, zone)+(se.end_time?' – '+zonedTime(se.end_time, zone):''),
          artist:se.artist_name,
          border:clashes.length?'var(--danger)':(on?'var(--gold)':'var(--border)'),
          clash:clashes.length>0,
          clashMsg:clashes.length?'Clashes with '+clashes.join(', '):'',
          hasFriends:false,
          friendsLabel:'',
          starGlyph:on?'★':'☆',
          starLabel:(on?'Remove ':'Add ')+se.artist_name+(on?' from':' to')+' my schedule',
          starPressed:on?'true':'false',
          starBg:on?'rgba(255,203,61,0.15)':'var(--glass)',
          starBorder:on?'var(--gold)':'var(--glass-border)',
          starColor:on?'var(--gold)':'var(--text-muted)',
          star:()=>this.toggleFestivalSet(se.id),
        };
      }),
    }));
    const festivalLocation = festival ? [festival.city, festival.state].filter(Boolean).join(', ') : '';
    const festivalStageCount = new Set(festSetTimes.map(se=>se.stage||'Stage TBA')).size;
    const festivalKicker = festival
      ? [festivalDateLabel(festival.date, festival.endDate, festivalTimeZone||undefined), festivalLocation].filter(Boolean).join(' · ')
      : '';
    const festivalVenueMeta = festival
      ? [festival.venue, festivalStageCount+(festivalStageCount===1?' stage':' stages'), festSetTimes.length+(festSetTimes.length===1?' set':' sets')].filter(Boolean).join(' · ')
      : '';
    const festivalHasSchedule = !s.festivalLoading && !s.festivalError && festSetTimes.length>0;
    const festivalEmpty = !s.festivalLoading && !s.festivalError && !!festival && festSetTimes.length===0;
    const festivalTabEmpty = festivalHasSchedule && stages.length===0;

    // ===== Activation wizard =====
    const wizSteps = [
      { title:'Verify your phone', sub:s.wizPhoneRequired ? 'Required to activate this account and keep one verified identity per person.' : 'Add a verified phone to protect your Drop identity.' },
      { title:'Add a profile photo', sub:'Help your crew recognize you.' },
      { title:'Where do you go out?', sub:'We\u2019ll show shows near you first.' },
      { title:'What are your vibes?', sub:'Pick genres so your feed fits your taste.' },
      { title:'Add your friends', sub:'See which shows they\u2019re going to.' },
      { title:'Follow artists', sub:'Get alerts when they announce near you.' },
    ];
    const wizStepNum = s.wizStep+1;
    const wizCur = wizSteps[s.wizStep] || wizSteps[0];
    const wizDots = wizSteps.map((_,i)=>({ style: 'width:'+(i===s.wizStep?'28px':'6px')+';background:'+(i<=s.wizStep?'var(--accent)':'var(--border-strong)')+';' }));
    const wizGenreChips = this.GENRES.map(g=>({ label:g.name, cls: s.wizGenres[g.name]?'is-active':'', toggle:()=>this.setState(x=>({ wizGenres:{...x.wizGenres, [g.name]: !x.wizGenres[g.name]} })) }));
    const wizFriends = this.WIZ_FRIENDS.map(f=>{ const on=!!s.wizFriendSel[f.id]; return { name:f.name, sub:f.sub, cls: on?'wsc__act is-going':'wsc__act', label: on?'Added':'Add', toggle:()=>this.setState(x=>({ wizFriendSel:{...x.wizFriendSel, [f.id]: !x.wizFriendSel[f.id]} })) }; });
    // Real artist names (from realArtists, derived above) instead of the
    // design's fixed WIZ_ARTISTS mock list — same pool as Pick Artists.
    const wizArtistPool = realArtists.map(a=>a.name);
    const wizArtists = wizArtistPool.map(a=>{ const on=!!s.wizArtistSel[a]; return { name:a, border: on?'var(--accent)':'var(--border)', color: on?'var(--accent)':'var(--text-muted)', label: on?'Following':'Follow', toggle:()=>this.setState(x=>({ wizArtistSel:{...x.wizArtistSel, [a]: !x.wizArtistSel[a]} })) }; });
    const wizNextLabel = s.wizStep>=5 ? 'Finish — go to Discover' : 'Continue';
    // manual artist typeahead (vibes step)
    const artQ = s.wizArtQuery.trim().toLowerCase();
    const wizArtMatches = artQ.length>0 ? wizArtistPool
      .filter(a=>a.toLowerCase().includes(artQ) && !s.wizArtistSel[a])
      .slice(0,5)
      .map(a=>({ name:a, add:()=>this.setState(x=>({ wizArtistSel:{...x.wizArtistSel, [a]:true}, wizArtQuery:'' })) })) : [];
    const wizArtOpen = artQ.length>0 && wizArtMatches.length>0;
    const wizArtChosen = wizArtistPool.filter(a=>s.wizArtistSel[a]).map(a=>({ name:a, remove:()=>this.setState(x=>{ const sel={...x.wizArtistSel}; delete sel[a]; return {wizArtistSel:sel}; }) }));

    // ===== Profile — real profiles-table fields where a session exists;
    // Shows/Artists stats are real counts (attendance/artist_follows).
    // Friends stays a placeholder — no real friend system wired this phase. =====
    const profileSrc = s.profile;
    const prof = {
      name: (profileSrc && (profileSrc.display_name || profileSrc.username)) || s.userEmail || 'Drop user',
      handleCity: [
        profileSrc && profileSrc.username ? '@'+profileSrc.username : null,
        profileSrc && profileSrc.city ? profileSrc.city + (profileSrc.state ? ', '+profileSrc.state : '') : null,
      ].filter(Boolean).join(' · ') || s.userEmail || '',
      bio: (profileSrc && profileSrc.bio) || 'Add a bio so your crew knows your vibe.',
      // The edit form shows only what is stored. The fallbacks above (email, placeholder bio) are for
      // display; prefilled into the form they were saved back as the public name and bio.
      editName: (profileSrc && profileSrc.display_name) || '',
      editBio: (profileSrc && profileSrc.bio) || '',
      username: (profileSrc && profileSrc.username) || '',
      cityState: profileSrc && profileSrc.city ? profileSrc.city + (profileSrc.state ? ', '+profileSrc.state : '') : '',
      isCreator: !!(profileSrc && profileSrc.creator_status === 'active'),
    };
    // ponytail: no friends table this phase — drop the "Friends" stat tile
    // entirely instead of showing an invented count.
    const profileStats = [
      { value: s.realShowsCount!=null ? String(s.realShowsCount) : '—', label:'Shows', color:'' },
      { value: s.realArtistsCount!=null ? String(s.realArtistsCount) : '—', label:'Artists', color:'color:var(--interested);' },
    ];
    const profileMenu = [
      { icon:'🎟️', label:'My Shows', act:()=>this.go('myshows') },
      { icon:'📸', label:'Memories', act:()=>this.go('memories') },
      { icon:'🕘', label:'Shows you\u2019ve seen', act:()=>this.go('seen') },
      { icon:'🏷️', label:'Tagged in shows', act:()=>this.go('tagged') },
      { icon:'✦', label:'Drop+ wallet', act:()=>this.go('wallet') },
      { icon:'🎁', label:'Drop Wrapped', act:()=>this.go('wrapped') },
      { icon:'♪', label:'Follow artists', act:()=>this.go('artists') },
      { icon:'🎚️', label:'Music taste', act:()=>this.go('taste') },
      { icon:'📣', label:'Suggest an event', act:()=>this.go('suggest') },
      { icon:'🎛️', label:'Promoter tools', act:()=>{ if(!this.state.isPromoter && !this.state.authed){} this.go('promoter'); } },
      { icon:'🔔', label:'Notifications', act:()=>this.go('notifications') },
      { icon:'✎', label:'Edit profile', act:()=>this.go('editprofile') },
      { icon:'⚙', label:'Settings', act:()=>this.go('settings') },
    ];

    // ===== Notifications =====
    const NOTIF_ICON = { recap_ready:'🎞', reminder:'⏰', friend:'👋', artist:'🎤', sale:'🎟', comment:'💬', plan_message:'💬', reaction:'❤️' };
    const ago = iso=>{ const m = Math.max(0, Math.round((Date.now()-new Date(iso).getTime())/60000)); return isNaN(m) ? '' : m<60 ? (m||1)+'m ago' : m<1440 ? Math.round(m/60)+'h ago' : Math.round(m/1440)+'d ago'; };
    const notifications = s.notifCleared ? [] : s.alertRows.map(n=>{ const unread=!n.read; return { id:n.id, icon:NOTIF_ICON[n.kind]||'🔔', title:n.title||'', body:n.body||'', time:ago(n.created_at), unread, bg: unread?'var(--surface-hi)':'var(--surface)', act:()=>{ if (unread) this.markAlertsRead([n.id]); } }; });

    // ===== Settings =====
    const settingsToggles = [
      { key:'reminders', label:'Show reminders & on-sale alerts' },
      { key:'sales', label:'Presale codes & price drops' },
      { key:'comments', label:'Comment replies & mentions' },
      { key:'plans', label:'Crew plans & messages' },
    ].map(t=>({ label:t.label, on: !!s.setToggles[t.key], toggle:()=>this.togglePref(t.key) }));
    const blocked = (s.blockedRows || []).map(b=>({ name: b.display_name || b.username || 'Drop user', handle: b.username ? '@'+b.username : '', unblock:()=>this.unblock(b) }));
    const deleteOk = s.deleteConfirm.trim().toUpperCase()==='DELETE';

    // ===== Artist page =====
    const artName = s.activeArtist;
    // PHASE 1 real row (loadArtistDetail): genre, verified badge, merch/
    // website links and claim ownership all come from the artists table.
    // No bio/hometown/monthly-listeners/rating columns exist this phase —
    // the ARTIST_META mock dict of invented per-artist bios is gone; every
    // artist gets the same honest generic line instead of a fabricated one.
    const artRow = s.activeArtistRow;
    const artRowGenres = (artRow && artRow.genres) || [];
    const artGenre = (artRowGenres.length && Drop) ? Drop.genreOf({ event_artists:[{ artists:{ genres:artRowGenres } }] }) : '';
    const artBio = artName ? (artName+' — follow to get an alert the moment they announce a show near you.') : '';
    const artOwned = !!(artRow && s.userId && artRow.claimed_by === s.userId);
    const artMerchUrl = (artRow && Drop && Drop.safeUrl(artRow.merch_url)) || '';
    const artWebsiteUrl = (artRow && Drop && Drop.safeUrl(artRow.website_url)) || '';
    const artImageUrl = (artRow && Drop && Drop.isRealArtUrl(artRow.image_url) && Drop.safeUrl(artRow.image_url)) || '';
    const artGrad = this.ARTIST_GRADS[(artName.length) % this.ARTIST_GRADS.length];
    const artShows = events.filter(e=>e.lineup.some(n=>n===artName));
    const artFollowing = !!s.following[artName];
    // "Fans also follow" — other real artists currently loaded, not a
    // fixed fictional list.
    const artSimilar = realArtists.filter(a=>a.name!==artName).slice(0,5).map(a=>({ name:a.name, open:()=>this.openArtist(a.name, null) }));
    // No ratings/reviews table for artists this phase — empty + honest state.
    const artReviews = [];

    // ===== Venue page =====
    const venName = s.activeVenue;
    // No venues table (capacity/rating/reviews/about) this phase — location
    // comes from the real event city the user arrived from (s.venueCity);
    // everything else is just left off rather than invented.
    const venMeta = { location: s.venueCity || '', grad: gradFor(venName || 'venue') };
    const venShows = events.filter(e=>e.venue===venName);
    const venFollowing = !!s.followingVenue[venName];

    // ===== My Shows — real, from a dedicated attendance⋈events join
    // (s.myShowsRows, loaded by loadMyShows()) rather than derived from
    // Discover's city/date-filtered fetch, so a show outside the current
    // Discover window still shows up here. =====
    const myNow = Date.now();
    const myRows = (s.myShowsRows||[]).map(r=>({ row:r, ev: r.events||{} }));
    const myUpcoming = myRows
      .filter(x=>(x.row.status==='going'||x.row.status==='interested') && (!x.ev.date || new Date(x.ev.date).getTime()>=myNow))
      .map(x=>{
        const ev = x.ev;
        return {
          id: ev.id, raw: ev, title: ev.title || 'Untitled show',
          venueCity: [ev.venue_name, ev.city].filter(Boolean).join(' · '),
          dateShort: ((Drop && Drop.fmtDate(ev.date, ev.time_tbd)) || 'Date TBD').toUpperCase(),
          genre: Drop ? Drop.genreOf(ev) : '',
          gradStyle: 'background-image:'+gradFor(ev.id||x.row.status),
          statusLabel: x.row.status==='going' ? '✓ Going' : '☆ Interested',
          statusStyle: x.row.status==='going' ? 'background:var(--going);color:var(--white);' : 'background:var(--interested);color:var(--ink);',
          open: (evn)=>{ this.prevent(evn); this.setState({screen:'event', activeId: ev.id}); if(typeof window!=='undefined') window.scrollTo(0,0); },
          ics: (evn)=>{ this.prevent(evn); this.downloadIcs([ev]); },
          share: (evn)=>{ this.prevent(evn); this.shareEvent(ev.id); },
        };
      });
    // Saved = saved_events (hydrated with its event join), plus the loaded batch for fresh saves.
    const savedExtra = (s.savedRows||[]).map(r=>r.events).filter(r=>r && !events.some(e=>e.id===r.id)).map(mapRealEvent).map(decorate);
    const mySaved = events.concat(savedExtra).filter(e=>s.saved[e.id]).map(e=>({
      ...e,
      unsave: (evn)=>{ this.prevent(evn); this.toggleSave(e.id); },
      share: (evn)=>{ this.prevent(evn); this.shareEvent(e.id); },
    }));
    const myPast = myRows
      .filter(x=>x.row.status==='attended' || (x.ev.date && new Date(x.ev.date).getTime()<myNow))
      .map(x=>{
        const ev = x.ev;
        const rr = s.ratingRows[ev.id], r = rr ? rr.rating/2 : 0, attended = x.row.status==='attended';
        return {
          id: ev.id, title: ev.title || 'Untitled show',
          venueCity: [ev.venue_name, ev.city].filter(Boolean).join(' · '),
          dateShort: ((Drop && Drop.fmtDate(ev.date, ev.time_tbd)) || 'Date TBD').toUpperCase(),
          gradStyle: 'background-image:'+gradFor(ev.id||'past'),
          attended, notAttended: !attended,
          markAttended:()=>this.markAttended(ev.id),
          makeRecap:()=>this.openRecap(ev),
          rateLabel: r>0 ? 'You rated '+r+'★' : 'Rate this show',
          stars: [1,2,3,4,5].map(n=>({ glyph: n<=r?'★':'☆', color: n<=r+0.5?'var(--gold)':'var(--text-secondary)', label:'Rate '+n+' star'+(n===1?'':'s'), set:()=>{ if(!this.state.authed){ this.openGate('Log in to rate shows'); return; } this.rateShow(ev.id, n); } })),
        };
      });
    const myTabs = ['Upcoming','Saved','Past'].map(t=>({ label:t, cls: s.myTab===t?'is-active':'', pick:()=>this.setState({myTab:t}) }));

    // ===== Pick Artists — real artists (realArtists, derived above) =====
    // Genre chips derived from the artists actually present (same honest-
    // derivation rule as Discover's genre rail), not the static palette.
    const artGenreCounts = {};
    realArtists.forEach(a=>{ if(a.genre) artGenreCounts[a.genre]=(artGenreCounts[a.genre]||0)+1; });
    const artGenreNames = ['All', ...Object.keys(artGenreCounts).sort((a,b)=>artGenreCounts[b]-artGenreCounts[a])];
    const artGenreChips = artGenreNames.map(g=>({ label:g, cls: s.artGenre===g?'is-active':'', pick:()=>this.setState({artGenre:g, artShown:48}) }));
    const artFiltered = s.artGenre==='All' ? realArtists : realArtists.filter(a=>a.genre===s.artGenre);
    const artistGrid = artFiltered.slice(0, s.artShown).map(a=>{
      const on = !!s.following[a.name];
      const aUrl = a.img && cssUrl(a.img);
      return { name:a.name, genre:a.genre, upcoming:a.upcoming,
        artStyle: aUrl ? 'background-image:'+aUrl+';background-size:cover;background-position:center;' : 'background:var(--grad-brand);',
        open:()=>this.openArtist(a.name, a.id || null),
        label: on?'✓ Following':'＋ Follow', cls: on?'wsc__act is-going':'wsc__act',
        toggle:()=>{ if(!this.state.authed){ this.openGate('Log in to follow artists'); return; } this.setArtistFollows([a], !this.state.following[a.name]); } };
    });
    const artistGridEmpty = artistGrid.length===0;
    const artBulkShow = s.artGenre!=='All';
    const artAllFollowed = artFiltered.length>0 && artFiltered.every(a=>s.following[a.name]);
    const artBulkLabel = (artAllFollowed?'Unfollow all ':'Follow all ')+s.artGenre;
    const artMoreShow = artFiltered.length > s.artShown;
    const artMoreLabel = 'Show more ('+(artFiltered.length - s.artShown)+' left)';

    // ===== Browse Venues — full-catalog venues grouped by STATE (design
    // format): sticky state header, card = name + "city · N upcoming shows".
    // Search matches venue, city, state code and full state name.
    const vq = s.venueQuery.trim().toLowerCase();
    const venMatched = realVenues.filter(v=> !vq || v.name.toLowerCase().includes(vq) || v.city.toLowerCase().includes(vq) || (v.state||'').toLowerCase()===vq || stateName(v.state).toLowerCase().includes(vq));
    const stateOrder = [...new Set(venMatched.map(v=>v.state||''))].sort((a,b)=> (stateName(a)||'ZZ').localeCompare(stateName(b)||'ZZ'));
    const venueGroups = stateOrder.map(st=>{
      const vs = venMatched.filter(v=>(v.state||'')===st).sort((a,b)=> b.count-a.count || a.name.localeCompare(b.name));
      return { state: stateName(st) || 'Other', count: vs.length+' venue'+(vs.length===1?'':'s'), venues: vs.map(v=>({
        name:v.name, city: v.city + ' · ' + v.count + ' upcoming show' + (v.count===1?'':'s'),
        open:()=>{ this.setState({screen:'venue', activeVenue:v.name, venueCity:v.city}); if(typeof window!=='undefined') window.scrollTo(0,0); },
      })) };
    });

    // ===== Crew =====
    // ===== Friends (design spec 03) — one edge list drives tabs, counts, rows and relationship states =====
    const meId = s.userId;
    const blockedIds = new Set((s.blockedRows || []).map(b=>b.id));
    const edges = (s.friendRows || []).filter(r=>!blockedIds.has(r.requester_id === meId ? r.recipient_id : r.requester_id));
    const otherOf = r => r.requester_id === meId ? r.recipient_id : r.requester_id;
    const relOf = id => {
      if (blockedIds.has(id)) return { kind:'blocked' };
      const r = edges.find(e=>otherOf(e) === id);
      if (!r) return { kind:'none' };
      return { kind: r.status === 'accepted' ? 'friends' : r.requester_id === meId ? 'requested' : 'incoming', row:r };
    };
    const nameOf = p => (p && (p.display_name || p.username)) || 'Drop user';
    const initialsOf = n => String(n).split(/\s+/).filter(Boolean).slice(0, 2).map(w=>w[0]).join('').toUpperCase() || '?';
    const placeOf = p => [p && p.city, p && p.state].filter(Boolean).join(', ');
    const avOf = (id, p) => { const img = avStyle(p && p.profile_image); return { avStyle: img || 'background-image:' + AV_GRADS[hashStr(id) % AV_GRADS.length] + ';', initials: img ? '' : initialsOf(nameOf(p)) }; };
    // Event card badge + meta: fmtDate gives "FRI, OCT 23 · 7:00 PM".
    const dateParts = e => { const t = ((Drop && Drop.fmtDate(e.date, e.time_tbd)) || '').split(' · '); return { badge: t[0].toUpperCase(), time: t[1] || '' }; };
    const ICO = { remove:'M15 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M8.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM17 11h5', block:'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM5.6 5.6l12.8 12.8', report:'M5 21V4M5 4h11l-2 4 2 4H5' };
    // Overflow menu: real menu button; arrows move, Escape returns to the button.
    const menuFor = (key, items) => ({
      menuKey: 'more-' + key, menuOpen: s.socMenu === key, menuExpanded: s.socMenu === key ? 'true' : 'false',
      toggleMenu: ()=>{ const open = this.state.socMenu !== key; this.setState({ socMenu: open ? key : null }); if (open) queueMicrotask(()=>document.querySelector('[data-menu="' + key + '"] [role=menuitem]')?.focus()); },
      menuKeyDown: (e)=>{ if (['ArrowDown','Enter',' '].includes(e.key) && this.state.socMenu !== key) { e.preventDefault(); this.setState({ socMenu:key }); queueMicrotask(()=>document.querySelector('[data-menu="' + key + '"] [role=menuitem]')?.focus()); } },
      items: items.map((it, i)=>({ ...it, dangerCls: it.danger ? 's3-mi--danger' : '', itemKeyDown:(e)=>{
        const all = Array.from(document.querySelectorAll('[data-menu="' + key + '"] [role=menuitem]'));
        const j = { ArrowDown:i + 1, ArrowUp:i - 1, Home:0, End:all.length - 1 }[e.key];
        if (e.key === 'Escape' || e.key === 'Tab') { if (e.key === 'Escape') e.preventDefault(); this.setState({ socMenu:null }); queueMicrotask(()=>document.querySelector('[data-bind-key="more-' + key + '"]')?.focus()); return; }
        if (j == null) return;
        e.preventDefault(); all[(j + all.length) % all.length]?.focus();
      } })),
    });
    const target = (id, p) => ({ id, name:nameOf(p), username:(p && p.username) || '' });
    const personMenu = (id, p, row, key = id) => menuFor(key, [
      ...(row && row.status === 'accepted' ? [{ label:'Remove friend', icon:ICO.remove, danger:false, pick:()=>this.openDialog('remove', { ...target(id, p), row }, 'more-' + key) }] : []),
      { label:'Block', icon:ICO.block, danger:true, pick:()=>this.openDialog('block', target(id, p), 'more-' + key) },
      { label:'Report', icon:ICO.report, danger:true, pick:()=>this.openDialog('report', target(id, p), 'more-' + key) },
    ]);
    const friendsAll = edges.filter(r=>r.status === 'accepted');
    const requestsAll = edges.filter(r=>r.status === 'pending' && r.recipient_id === meId);
    const upcomingPlans = (s.myPlans || []).filter(pl=>!(pl.event.date && new Date(pl.event.date) < new Date(new Date().setHours(0, 0, 0, 0)))).length;
    const crewTabs = ['Friends','Requests','Plans','Find'].map(t=>{
      const n = t === 'Friends' ? friendsAll.length : t === 'Requests' ? requestsAll.length : t === 'Plans' ? upcomingPlans : null;
      const wait = t === 'Plans' ? s.myPlans === null : s.friendsLoading;
      const on = s.crewTab === t;
      return { label:t, count: n == null || wait ? '' : String(n), aria: n == null || wait ? t : t + ' ' + n,
        cls: (on ? 'is-active' : '') + (t === 'Find' ? ' s3-phone' : ''), selected: on ? 'true' : 'false', tabindex: on ? '0' : '-1', key:'crewtab-' + t, panel: t === 'Find' ? 'find-panel' : 'crew-panel',
        pick:()=>this.setState({ crewTab:t, socMenu:null }),
        keyDown:(e)=>{
          const vis = Array.from(document.querySelectorAll('.s3-tabs [role=tab]')).filter(b=>b.offsetParent);
          const k = vis.indexOf(e.currentTarget), j = { ArrowRight:k + 1, ArrowLeft:k - 1, Home:0, End:vis.length - 1 }[e.key];
          if (j == null) return; e.preventDefault();
          const next = vis[(j + vis.length) % vis.length]; if (next) { next.click(); queueMicrotask(()=>document.querySelector('[data-bind-key="' + next.dataset.bindKey + '"]')?.focus()); }
        } };
    });
    const friendsList = friendsAll.map(r=>{
      const id = otherOf(r), p = s.friendProfiles[id] || {};
      return { id, name:nameOf(p), sub:placeOf(p), ...avOf(id, p), open:(e)=>{ this.prevent(e); this.openPerson(id); }, moreLabel:'More actions for ' + nameOf(p), ...personMenu(id, p, r) };
    });
    const requestsList = requestsAll.map((r, i)=>{
      const id = otherOf(r), p = s.friendProfiles[id] || {}, busy = s.reqBusy[r.id];
      return { id, name:nameOf(p), sub:[p.username ? '@' + p.username : '', placeOf(p)].filter(Boolean).join(' · '), ...avOf(id, p), open:(e)=>{ this.prevent(e); this.openPerson(id); },
        // Only the first Accept on the screen is primary (A53).
        acceptCls: 'btn ' + (i === 0 ? 'btn--primary' : 'btn--secondary') + ' btn--sm', acceptLabel: busy === 'accept' ? 'Accepting…' : 'Accept',
        acceptName:'Accept request from ' + nameOf(p), declineName:'Decline request from ' + nameOf(p), busy: busy ? 'true' : null, declineOff: busy === 'accept',
        accept:()=>this.answerFriend(r, true, nameOf(p)), decline:()=>this.answerFriend(r, false, nameOf(p)) };
    });
    const findRows = (s.findResults || []).filter(p=>p.id !== meId && !blockedIds.has(p.id)).map(p=>{
      const rel = relOf(p.id), busy = !!s.addBusy[p.id];
      return { id:p.id, name:nameOf(p), sub:[p.username ? '@' + p.username : '', placeOf(p)].filter(Boolean).join(' · '), ...avOf(p.id, p), open:(e)=>{ this.prevent(e); this.openPerson(p.id); },
        isFriend: rel.kind === 'friends', isRequested: rel.kind === 'requested', isIncoming: rel.kind === 'incoming', canAdd: rel.kind === 'none',
        addLabel: busy ? 'Sending…' : 'Add friend', addName: 'Add friend, ' + nameOf(p), addBusy: busy ? 'true' : null, addErr: s.addErr[p.id] || '',
        add:()=>this.addFriend(p), accept:()=>rel.row && this.answerFriend(rel.row, true, nameOf(p)) };
    });
    const findQ = s.findQuery.trim();
    const findState = findQ.length < 2 ? 'idle' : s.findBusy ? 'busy' : s.findError ? 'error' : findRows.length ? 'results' : 'none';
    // Public profile
    const pp = s.person, ppId = s.personId, ppRel = ppId ? relOf(ppId) : { kind:'none' };
    const ppName = pp && !pp.private ? nameOf(pp) : '';
    const ppAdd = ppId && s.addBusy[ppId];
    const person = pp && !pp.private ? {
      name:ppName, handle:[pp.username ? '@' + pp.username : '', placeOf(pp)].filter(Boolean).join(' · '), bio:pp.bio || '', hasBio:!!pp.bio,
      bioCls: s.personBioOpen ? 's3-bio is-open' : 's3-bio', bioToggle: s.personBioOpen ? 'Show less' : 'Read more', longBio: (pp.bio || '').length > 160,
      ...avOf(ppId, pp),
      showSeen: ppRel.kind === 'friends' && pp.seenCount != null, seen: pp.seenCount, artistsCount: pp.artists.length,
      going: pp.going.slice(0, 4).map(e=>({ title:e.title, ...dateParts(e), venue:e.venue_name || '', gradStyle:'background-image:' + gradFor(e.id), open:(ev)=>{ this.prevent(ev); this.setState({ screen:'event', activeId:e.id }); if (typeof window !== 'undefined') window.scrollTo(0, 0); } })),
      hasGoing: pp.going.length > 0, artists: pp.artists.slice(0, 6).map(n=>({ name:n })), hasArtists: pp.artists.length > 0, moreArtists: pp.artists.length > 6 ? 'See all ' + pp.artists.length : '',
      relNone: ppRel.kind === 'none', relRequested: ppRel.kind === 'requested', relIncoming: ppRel.kind === 'incoming', relFriends: ppRel.kind === 'friends',
      addLabel: ppAdd ? 'Sending…' : 'Add friend', addBusy: ppAdd ? 'true' : null, addErr: s.addErr[ppId] || '',
      acceptLabel: ppRel.row && s.reqBusy[ppRel.row.id] === 'accept' ? 'Accepting…' : 'Accept request',
      add:()=>this.addFriend({ id:ppId, ...pp }), accept:()=>ppRel.row && this.answerFriend(ppRel.row, true, ppName), decline:()=>ppRel.row && this.answerFriend(ppRel.row, false, ppName),
      moreLabel:'More actions for ' + ppName, ...personMenu(ppId, pp, ppRel.row),
      // Friends: the relationship slot is a "Friends" menu button (same actions as the corner menu).
      ...(({ menuKey, menuOpen, menuExpanded, toggleMenu, menuKeyDown, items })=>({ relKey:menuKey, relOpen:menuOpen, relExpanded:menuExpanded, relToggle:toggleMenu, relKeyDown:menuKeyDown, relItems:items, relMenu:'rel-' + ppId }))(personMenu(ppId, pp, ppRel.row, 'rel-' + ppId)),
    } : null;
    const blockedRow = (s.blockedRows || []).find(b=>b.id === ppId);
    // One taxonomy shared with native (coordinator, pending A64).
    const REPORT_REASONS = ['Spam or scam', 'Harassment or bullying', 'Hate speech', 'Sexual or explicit content', 'Violence or threats', 'Self-harm or suicide', 'Pretending to be someone else', 'Other'];
    const dlg = s.dlg;
    // ===== Plans (spec 03): the viewer's real plans; detail = members, RSVP, leave, chat =====
    const statusLabel = st => ({ going:'Going', maybe:'Maybe', invited:'Invited', declined:'Declined' })[st] || '';
    const chipFor = st => st === 'going' ? 'statuschip statuschip--going s3-chip' : st === 'maybe' ? 'statuschip statuschip--interested s3-chip' : 'statuschip s3-chip s3-chip--req';
    // Plans tab board: "Interested" for maybe; others first in the stack; past plans fold away.
    const listLabel = st => st === 'maybe' ? 'Interested' : statusLabel(st);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const planRow = (pl, past) => {
      const others = pl.members.filter(m=>m.user_id !== meId && !blockedIds.has(m.user_id)), n = others.length + 1;
      const names = others.slice(0, 2).map(m=>nameOf(m.profiles)), more = others.length - names.length;
      const dayText = ((Drop && Drop.fmtDate(pl.event.date, pl.event.time_tbd)) || '').split(' · ')[0];
      const title = pl.event.title || 'Untitled show';
      return { title, sub:[dayText, pl.event.venue_name].filter(Boolean).join(' · '), countLabel: n + ' in this plan',
        withText: names.length ? 'With ' + names.join(', ') + (more > 0 ? ' and ' + more + ' more' : '') + '. ' : '',
        stack: others.slice(0, 4).map(m=>avOf(m.user_id, m.profiles || {})),
        artStyle: (pl.event.image_url && avStyle(pl.event.image_url)) || 'background-image:' + AV_GRADS[hashStr(pl.event.id || pl.id) % AV_GRADS.length] + ';',
        statusLabel: listLabel(pl.status), statusCls: chipFor(pl.status).replace(' s3-chip ', ' ').replace(/ s3-chip$/, ''), rowCls: 'frow s3-row s3-prow' + (past ? ' s3-prow--past' : ''), key:'plan-' + pl.id,
        aria: [title, dayText, pl.event.venue_name].filter(Boolean).join(', ') + '. Your status: ' + listLabel(pl.status) + '. Open plan.',
        open:(e)=>{ this.prevent(e); this.openPlan(pl.id); } };
    };
    const byDate = (a, b)=>String(a.event.date || '').localeCompare(String(b.event.date || ''));
    const isPast = pl => pl.event.date && new Date(pl.event.date) < today;
    const plansList = (s.myPlans || []).filter(pl=>!isPast(pl)).sort(byDate).map(pl=>planRow(pl, false));
    const plansPast = (s.myPlans || []).filter(isPast).sort(byDate).reverse().map(pl=>planRow(pl, true));
    const pl = s.plan, plEv = (pl && pl.events) || {};
    const members = (s.planMembers || []).filter(m=>!blockedIds.has(m.user_id));
    const meMember = members.find(m=>m.user_id === meId);
    const counts = { going:0, maybe:0, invited:0 }; members.forEach(m=>{ if (m.status in counts) counts[m.status]++; });
    const dayOf = iso => { const d = new Date(iso), t = new Date(), y = new Date(t); y.setDate(t.getDate() - 1);
      return d.toDateString() === t.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric' }); };
    const timeOf = iso => new Date(iso).toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit' });
    const chat = []; let lastDay = '';
    (s.planMsgs || []).filter(m=>!blockedIds.has(m.user_id)).forEach(m=>{
      const day = dayOf(m.created_at); if (day !== lastDay) { chat.push({ isDay:true, day }); lastDay = day; }
      const mine = m.user_id === meId, p = m.profiles || {};
      chat.push({ isMsg:true, cls: mine ? 's3-m s3-m--me' : 's3-m', who: mine ? '' : nameOf(p).split(' ')[0], showWho: !mine, ...avOf(m.user_id, p), showAv: !mine, body:m.body, cap: day + ' ' + timeOf(m.created_at) });
    });
    (s.planPending || []).forEach(p=>chat.push({ isMsg:true, cls: 's3-m s3-m--me ' + (p.failed ? 's3-m--fail' : 's3-m--pend'), body:p.body, cap: p.failed ? 'Not sent' : 'Sending…', showWho:false, showAv:false, failed:p.failed, key:p.temp, retry:()=>this.sendPlanMessage(p) }));
    const myRsvp = meMember && ['going', 'maybe'].includes(meMember.status) ? meMember.status : null;
    const rsvpOpts = [['going', "I'm going"], ['maybe', 'Maybe']].map(([k, label], i, all)=>{
      const on = myRsvp === k;
      return { label, cls: k === 'going' ? 'is-going' : 'is-maybe', checked: on ? 'true' : 'false', tabindex: on || (!myRsvp && i === 0) ? '0' : '-1', key:'rsvp-' + k,
        pick:()=>this.setPlanRsvp(k),
        keyDown:(e)=>{ const d = { ArrowRight:1, ArrowDown:1, ArrowLeft:-1, ArrowUp:-1 }[e.key]; if (!d) return; e.preventDefault(); const nx = all[(i + d + all.length) % all.length][0]; this.setPlanRsvp(nx); queueMicrotask(()=>document.querySelector('[data-bind-key="rsvp-' + nx + '"]')?.focus()); } };
    });
    const pd = pl ? {
      title: plEv.title || 'Untitled show', ...dateParts(plEv), venue: plEv.venue_name || '', gradStyle:'background-image:' + AV_GRADS[hashStr(plEv.id || pl.id) % AV_GRADS.length],
      summary: [counts.going + ' going', counts.maybe ? counts.maybe + ' maybe' : '', counts.invited ? counts.invited + ' invited' : ''].filter(Boolean).join(' · '),
      members: members.map(m=>{ const p = m.profiles || {}, me = m.user_id === meId;
        return { name: nameOf(p), sub: me ? 'You' + (pl.creator_id === meId ? ' · host' : '') : placeOf(p) || (pl.creator_id === m.user_id ? 'Host' : ''), ...avOf(m.user_id, p),
          status: statusLabel(m.status), chipCls: chipFor(m.status) }; }),
      memberCount: members.length + ' in this plan', rsvp: rsvpOpts, stack: members.slice(0, 5).map(m=>avOf(m.user_id, m.profiles || {})),
      // Phone: members collapse to an avatar stack + "See all" (desktop always lists them).
      whoCls: 's3-card s3-whocard' + (s.planMembersOpen ? ' is-open' : ''), memOpen: s.planMembersOpen ? 'true' : 'false', memToggle: s.planMembersOpen ? 'Show less' : 'See all', chat, chatEmpty: chat.length === 0,
      sendOff: !s.planDraft.trim() ? 'true' : null, sendLabel: (s.planPending || []).some(p=>!p.failed) ? 'Sending…' : 'Send',
    } : null;
    // ===== Invite =====
    // ponytail: no referral backend — start from 0, not a fake "2 already
    // joined" baseline.
    const inviteBase = 0;
    const inviteExtra = Object.keys(s.invited).filter(k=>s.invited[k]).length;
    const inviteCount = Math.min(5, inviteBase + inviteExtra);
    const inviteRemain = 5 - inviteCount;
    const inviteMilestones = [1,2,3,4,5].map(n=>({ glyph: n<=inviteCount?'✓':n, bg: n<=inviteCount?'var(--attended)':'var(--surface-hi)', color: n<=inviteCount?'var(--ink)':'var(--text-muted)' }));
    const inviteList = this.FIND_PEOPLE.map(p=>{ const on=!!s.invited[p.id]; return { name:p.name, handle:p.handle, label: on?'Invited':'Invite', cls: on?'wsc__act is-going':'wsc__act',
      invite:()=>{ this.setState(x=>({ invited:{...x.invited, [p.id]:true} })); this.flash('Invite sent to '+p.name); } }; });

    // ===== Wrapped — real data, two modes (This year / All time) =====
    // Built off myRows (attendance ⋈ events, defined above in My Shows) —
    // same "is this show in the past" test as My Shows > Past, since Wrapped
    // only counts shows that already happened.
    const wrappedYear = s.wrappedRange==='This year';
    const wrappedCurYear = new Date().getFullYear();
    // Manually-logged shows (logged_shows) mapped into the same event shape so
    // artist_name → top artists and show_date → months/years/first-show fold
    // straight into the tallies below. ponytail: no genre on a free-text log,
    // so genreOf() buckets them as "Live music" — a small skew, not fake data.
    const loggedAsRows = (s.loggedShows||[]).map(ls=>({
      date: ls.show_date, venue_name: ls.venue_name||'', city: ls.city||'',
      title: ls.artist_name||'Show', time_tbd:false,
      event_artists: ls.artist_name ? [{ artists:{ name: ls.artist_name } }] : [],
    })).filter(ev=>ev.date);
    const wrappedPastRows = myRows
      .filter(x=>x.row.status==='attended' || (x.ev.date && new Date(x.ev.date).getTime()<myNow))
      .map(x=>x.ev)
      .filter(ev=>ev.date) // undated shows can't be placed on a timeline
      .concat(loggedAsRows);
    const wrappedRows = wrappedYear ? wrappedPastRows.filter(ev=>new Date(ev.date).getFullYear()===wrappedCurYear) : wrappedPastRows;
    const wrappedEmpty = wrappedPastRows.length===0;
    const tally = (list)=>{ const counts=new Map(); list.forEach(v=>{ if(v) counts.set(v,(counts.get(v)||0)+1); }); return [...counts.entries()].sort((a,b)=>b[1]-a[1]); };
    const wrArtistNames = ev=>(ev.event_artists||[]).map(x=>x.artists&&x.artists.name).filter(Boolean);
    const wrArtistCounts = tally(wrappedRows.flatMap(wrArtistNames));
    const wrVenueCounts = tally(wrappedRows.map(ev=>ev.venue_name));
    const wrGenreCounts = tally(wrappedRows.map(ev=>Drop && Drop.genreOf(ev)));
    const wrRankColors = ['color:var(--accent);','color:var(--interested);','color:var(--text-muted);'];
    const wrappedTopArtists = wrArtistCounts.slice(0,3).map(([name,n],i)=>({ rank:(i+1)+'', name, meta:n+' show'+(n===1?'':'s'), rankColor:wrRankColors[i]||'' }));
    const wrappedTopVenues = wrVenueCounts.slice(0,3).map(([name,n],i)=>({ rank:(i+1)+'', name, meta:n+' show'+(n===1?'':'s'), rankColor:wrRankColors[i]||'' }));
    const wrGenreMax = wrGenreCounts.length ? wrGenreCounts[0][1] : 1;
    const wrappedTopGenres = wrGenreCounts.slice(0,3).map(([name,n])=>({ name, pct:Math.round(n*100/wrappedRows.length)+'%', barStyle:'width:'+Math.round(n*100/wrGenreMax)+'%;' }));

    // month-by-month strip — year mode only
    const MONTH_LABELS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const monthCounts = MONTH_LABELS.map(()=>0);
    wrappedRows.forEach(ev=>{ monthCounts[new Date(ev.date).getMonth()]++; });
    const monthMax = Math.max(1, ...monthCounts);
    let busiestIdx = 0; monthCounts.forEach((c,i)=>{ if(c>monthCounts[busiestIdx]) busiestIdx=i; });
    const wrappedMonths = MONTH_LABELS.map((label,i)=>({ label, barStyle:'height:'+Math.round(monthCounts[i]/monthMax*100)+'%;background:'+(i===busiestIdx&&monthCounts[i]>0?'var(--grad-glow-fill)':'var(--surface-hi)')+';' }));

    // first-ever show + years active — all-time mode only
    const wrSortedAll = [...wrappedPastRows].sort((a,b)=>new Date(a.date)-new Date(b.date));
    const wrFirst = wrSortedAll[0];
    const wrFirstYear = wrFirst ? new Date(wrFirst.date).getFullYear() : wrappedCurYear;
    const wrYearsActive = Math.max(1, wrappedCurYear - wrFirstYear + 1);

    // ponytail: no per-show duration is tracked — "hours on the floor" is a
    // flat 3.5h/show estimate (clearly labeled "est."), not measured. Upgrade
    // to real numbers if/when check-in times exist.
    const wrHours = Math.round(wrappedRows.length * 3.5);
    const wrArtistSet = new Set(wrappedRows.flatMap(wrArtistNames));
    const wrVenueSet = new Set(wrappedRows.map(ev=>ev.venue_name).filter(Boolean));

    const wrappedTabs = [['This year', wrappedCurYear+' Wrapped'],['All time','All-time Wrapped']]
      .map(([key,label])=>({ label, cls: s.wrappedRange===key?'is-active':'', pick:()=>this.setState({wrappedRange:key}) }));
    const wr = {
      shows: String(wrappedRows.length),
      showsLabel: wrappedYear ? ('Shows in '+wrappedCurYear) : 'Shows all-time',
      subhead: wrappedYear ? 'Your year in raving' : ('Every show since '+wrFirstYear),
      badge: wrappedYear ? (wrappedCurYear+' WRAPPED') : 'ALL-TIME WRAPPED',
      hours: String(wrHours),
      topArtist: (wrArtistCounts[0]||[])[0] || '—', topVenue: (wrVenueCounts[0]||[])[0] || '—', topGenre: (wrGenreCounts[0]||[])[0] || '—',
      busiestMonth: MONTH_LABELS[busiestIdx], busiestCount: String(monthCounts[busiestIdx]),
      yearsActive: String(wrYearsActive), sinceYear: String(wrFirstYear),
      firstTitle: wrFirst ? (wrFirst.title||'Untitled show') : '—',
      firstVenue: wrFirst ? [wrFirst.venue_name, wrFirst.city].filter(Boolean).join(' · ') : '—',
      firstDate: wrFirst ? ((Drop && Drop.fmtDate(wrFirst.date, wrFirst.time_tbd)) || '') : '',
    };
    const wrappedStats = [
      { value:String(wrArtistSet.size), label:'Artists seen', color:'' },
      { value:wr.hours, label:'Hours on the floor (est.)', color:'color:var(--interested);' },
      { value:wr.topGenre, label:'Top genre', color:'color:var(--going);' },
      { value:String(wrVenueSet.size), label:'Venues visited', color:'color:var(--attended);' },
    ];

    // ===== Claim artist profile (artist_claims insert) =====
    const claimListed = !s.claimNotListed;
    const claimTargetName = s.claimNotListed ? (s.claimNewName.trim() || 'your artist') : (s.claimArtist || '');
    const claimTitles = ['Confirm the artist','Verify it’s you','Review & submit'];
    const claimSubs = ['Tell us which profile you’re claiming.','Add official links so our team can verify you.','Double-check the details, then send it to our team.'];
    const claimStepNum = s.claimStep+1;
    const claimEmailShown = s.claimEmail.trim() || 'your email';

    // ===== Edit artist links modal (owner-only artists.merch_url/website_url) =====
    const editArtistName = s.activeArtist;

    // ===== Log a past show — archive picker (multi-select) + manual form =====
    const logSel = s.logSelected || {};
    // Month-abbrev labels for past-show archive dates (design round 4's moL
    // helper) — renders real Supabase event dates as "Mon D, YYYY".
    const moL=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const archiveDate = iso => { const d = iso ? new Date(iso) : null; return (d && !isNaN(d.getTime())) ? (moL[d.getMonth()]+' '+d.getDate()+', '+d.getFullYear()) : ((Drop && Drop.fmtDate(iso)) || 'Date TBD'); };
    const logRows = (s.logResults||[]).map(ev=>({
      id: ev.id, title: ev.title || 'Untitled show',
      venueCity: [ev.venue_name, ev.city].filter(Boolean).join(' · '),
      dateShort: archiveDate(ev.date),
      checked: !!logSel[ev.id],
      boxStyle: logSel[ev.id] ? 'background:var(--accent);border-color:var(--accent);color:var(--ink);' : 'border-color:var(--border-strong);color:transparent;',
      rowStyle: logSel[ev.id] ? 'border-color:var(--accent);background:rgba(77,226,255,0.06);' : 'border-color:var(--border);background:var(--surface);',
      check: logSel[ev.id] ? '✓' : '',
      toggle:()=>this.setState(x=>{ const n={...x.logSelected}; if(n[ev.id]) delete n[ev.id]; else n[ev.id]=true; return {logSelected:n}; }),
    }));
    const logSelCount = Object.keys(logSel).length;
    const logCurYear = new Date().getFullYear();
    const logYearChips = ['All', String(logCurYear), String(logCurYear-1), String(logCurYear-2), String(logCurYear-3)]
      .map(y=>({ label:y, cls: (s.logYear||'All')===y?'is-active':'', pick:()=>{ this.setState({logYear:y}); this.logSearch(); } }));

    // ===== Memories =====
    const memorySlots = [1,2,3,4,5,6].map(n=>({ id:'mem-'+n }));

    // ===== Recap =====
    // ===== Recap composer (design spec 05) =====
    // The show comes from the route (recapEvent), never "latest past show".
    const rcEv = s.recapEvent || {};
    const rcAttended = !!rcEv.id && (s.rsvp[rcEv.id] === 'attended' || (s.loggedShows || []).some(l=>l.event_id === rcEv.id));
    const rcGate = !!rcEv.id && !rcAttended;
    const rcPhotos = s.rcPhotos || [];
    const rcReady = rcPhotos.filter(p=>!p.loading);
    const rcDateLong = rcEv.date ? new Date(rcEv.date).toLocaleDateString('en-US', { weekday:'short', month:'short', day:'numeric', year:'numeric', timeZone: rcEv.timezone || undefined }) : '';
    const rcDateCard = rcEv.date ? new Date(rcEv.date).toLocaleDateString('en-US', { month:'short', day:'numeric', year:'numeric', timeZone: rcEv.timezone || undefined }) : '';
    const rcMeta = Recap ? Recap.metaLine(rcEv.venue_name, rcDateCard) : '';
    const rcMove = (i, d)=>{
      const next = rcPhotos.slice(), [p] = next.splice(i, 1); next.splice(i + d, 0, p);
      this.setState({ rcPhotos: next, rcAltFor: p.key });
      queueMicrotask(()=>document.querySelector('[data-bind-key="rc-' + (d < 0 ? 'l' : 'r') + '-' + p.key + '"]:not([disabled])')?.focus()
        || document.querySelector('[data-bind-key="rc-' + (d < 0 ? 'r' : 'l') + '-' + p.key + '"]')?.focus());
    };
    const rcTiles = [0, 1, 2, 3].map(i=>{
      const p = rcPhotos[i], n = i + 1;
      if (!p) return { empty:true, key:'rc-add-' + n, addLabel:'Add photo ' + n, add:()=>document.getElementById('rc-file')?.click() };
      if (p.loading) return { loading:true };
      return {
        filled:true, url:p.url, alt:p.alt || '', video:p.kind === 'video', cls: s.rcAltFor === p.key ? 'is-focus' : '',
        rmKey:'rc-x-' + p.key, rmLabel:'Remove photo ' + n, remove:()=>this.rcRemove(p.key),
        leftKey:'rc-l-' + p.key, rightKey:'rc-r-' + p.key, leftLabel:'Move photo ' + n + ' left', rightLabel:'Move photo ' + n + ' right',
        first: i === 0, last: i === rcReady.length - 1, left:()=>rcMove(i, -1), right:()=>rcMove(i, 1),
        // Keyboard focus only: a mouse press re-rendering here would swallow its own click.
        focus:(e)=>{ if (e.target.matches && !e.target.matches(':focus-visible')) return; if (this.state.rcAltFor !== p.key) this.setState({ rcAltFor: p.key }); },
      };
    });
    const rcAltPhoto = rcReady.find(p=>p.key === s.rcAltFor) || null;
    const rcStarsVm = [1, 2, 3, 4, 5].map(n=>({
      id:'rc-star-' + n, label: n + (n === 1 ? ' star' : ' stars'), glyph: n <= s.rcRating ? '★' : '☆',
      checked: s.rcRating === n ? 'true' : 'false', tabindex: (s.rcRating || 1) === n ? '0' : '-1',
      pick:()=>this.setState({ rcRating:n }),
      key:(e)=>{
        const d = { ArrowRight:1, ArrowUp:1, ArrowLeft:-1, ArrowDown:-1 }[e.key];
        if (!d) return;
        e.preventDefault();
        const next = Math.min(5, Math.max(1, (s.rcRating || n) + d));
        this.setState({ rcRating:next }); queueMicrotask(()=>document.getElementById('rc-star-' + next)?.focus());
      },
    }));
    const rcOff = rcReady.length === 0 || s.rcBusy || rcPhotos.some(p=>p.loading);
    const rcCanShare = CAN_SHARE_FILES;

    // ===== Seen history =====
    const seenByYear = new Map();
    (s.loggedShows||[]).filter(ls=>ls.show_date).forEach((ls,i)=>{
      const y = String(ls.show_date).slice(0,4);
      if (!seenByYear.has(y)) seenByYear.set(y, []);
      seenByYear.get(y).push({ title:ls.artist_name||'Show', venue:[ls.venue_name, ls.city].filter(Boolean).join(', '), date:(Drop && Drop.fmtDate(ls.show_date, true)) || ls.show_date,
        gradStyle:'background-image:'+EVENT_GRADS[i%EVENT_GRADS.length], hasBadge:false, badge:'', badgeStyle:'' });
    });
    const seenYears = [...seenByYear.entries()].sort((a,b)=>b[0].localeCompare(a[0])).map(([year, shows])=>({ year, shows }));

    // ===== Tagged =====
    const taggedList = this.TAGGED.filter(t=>!s.tagActioned[t.id]).map(t=>({ who:t.who, show:t.show, date:t.date, gradStyle:'background-image:'+t.grad,
      accept:()=>{ this.setState(x=>({ tagActioned:{...x.tagActioned, [t.id]:'a'} })); this.flash('Added to your history'); },
      dismiss:()=>{ this.setState(x=>({ tagActioned:{...x.tagActioned, [t.id]:'d'} })); this.flash('Tag dismissed'); } }));

    // ===== Wallet ledger =====
    const ledger = this.LEDGER.map(l=>{ const st=this.LEDGER_STATES[l.state]; return { label:l.label, date:l.date, amount:l.amount,
      stateLabel:st.label, stateColor:st.color, stateBg:st.bg,
      amountStyle: l.state==='reversed'?'color:var(--text-muted);text-decoration:line-through;':(l.state==='confirmed'?'color:var(--attended);':'color:var(--text);') }; });

    // ===== Paywall =====
    const plusPlans = [
      { key:'annual', title:'Annual', sub:'Drop+ isn\'t available yet', badge:'', hasBadge:false },
      { key:'monthly', title:'Monthly', sub:'Drop+ isn\'t available yet', badge:'', hasBadge:false },
    ].map(p=>{ const on=s.plusPlan===p.key; return { title:p.title, sub:p.sub, badge:p.badge, hasBadge:p.hasBadge,
      bg: on?'#101E25':'var(--surface)', checked: on?'true':'false', tab: on?'0':'-1', key:(e)=>{ if(!/^Arrow(Up|Down|Left|Right)$/.test(e.key)) return; e.preventDefault(); const k = p.key==='annual'?'monthly':'annual'; this.setState({plusPlan:k}, ()=>requestAnimationFrame(()=>{ const t=document.querySelector('[role=radiogroup] [aria-checked="true"]'); if(t) t.focus(); })); }, border: on?'var(--accent)':'var(--border)', dot: on?'var(--accent)':'var(--border-strong)', dotBg: on?'var(--accent)':'transparent', check: on?'✓':'',
      pick:()=>this.setState({plusPlan:p.key}) }; });
    const plusFeatures = [
      { label:'Presale codes & alerts before anyone else' },
      { label:'Ticket cashback, banked as free Drop+ time' },
      { label:'Early RSVP for sold-out shows' },
      { label:'Unlimited crews & plans' },
      { label:'Drop Wrapped, all-time stats & recaps' },
    ];

    // ===== Link hub =====
    const linkButtons = [
      { icon:'🎟️', label:'See what I\u2019m going to', bg:'var(--glass)', act:()=>this.go('discover') },
      { icon:'🎁', label:'My Drop Wrapped', bg:'var(--glass)', act:()=>this.go('wrapped') },
      { icon:'👥', label:'Add me on Drop', bg:'var(--glass)', act:()=>this.go('signup') },
      { icon:'✦', label:'Get Drop free', bg:'var(--glass)', act:()=>this.go('signup') },
    ];

    // ===== Marketing / SEO / share =====
    const aboutStats = [
      { value:'40K+', label:'Ravers', color:'' },
      { value:'2,400', label:'Shows tracked', color:'color:var(--interested);' },
      { value:'18', label:'Cities', color:'color:var(--going);' },
      { value:'4', label:'Founders', color:'color:var(--attended);' },
    ];
    const team = [
      { name:'Harrison Mills', role:'CEO · ex-warehouse promoter' },
      { name:'Clayton Knight', role:'CTO' },
      { name:'Sasha Vidal', role:'Head of Design' },
      { name:'Marcus Lee', role:'Head of Community' },
    ];
    const appFeatures = [
      { icon:'🔔', title:'Presale push alerts', body:'Be first in line the second codes drop.' },
      { icon:'👥', title:'Contacts sync', body:'Find friends already on Drop in one tap.' },
      { icon:'🎟️', title:'Ticket wallet', body:'Your codes and passes, offline-ready at the door.' },
    ];
    const promoterFeatures = [
      { icon:'📡', title:'Reach real ravers', body:'Genre- and location-matched fans who actually attend — not a cold ad audience.' },
      { icon:'📋', title:'Guest lists & comps', body:'Manage guest lists, comps, and door check-in from one dashboard.' },
      { icon:'◆', title:'Presale codes', body:'Distribute presale codes to Drop+ members and track redemptions live.' },
    ];
    const promoterStats = [
      { value:'92%', label:'RSVP-to-attend rate' },
      { value:'3.4x', label:'Avg. reach vs. socials' },
      { value:'0%', label:'Listing fee to start' },
    ];

    const seoCity = 'Denver';
    const cityShows = events.slice(0,5);
    const cityVenues = realVenues.filter(v=>v.city===seoCity).map(v=>({ name:v.name, city:v.city, open:()=>{ this.setState({screen:'venue', activeVenue:v.name, venueCity:v.city}); if(typeof window!=='undefined') window.scrollTo(0,0); } }));
    const cityGenres = this.GENRES.map(g=>({ name:g.name, open:()=>{ this.setState({screen:'genre', activeGenre:g.name}); if(typeof window!=='undefined') window.scrollTo(0,0); } }));
    const cityFaq = [
      { q:'What EDM shows are in '+seoCity+' this weekend?', a:'Drop lists every electronic show in '+seoCity+' with all-in prices. Top picks this weekend include ODESZA at Red Rocks and Subtronics at Mission Ballroom.' },
      { q:'Where are the best rave venues in '+seoCity+'?', a:'Red Rocks Amphitheatre, Mission Ballroom, and The Church are the most-followed electronic venues in '+seoCity+' on Drop.' },
      { q:'How do I find friends going to the same show?', a:'Create a free Drop account and add friends who are on Drop \u2014 on each show you\u2019ll see which of them are going.' },
      { q:'Are tickets cheaper on Drop?', a:'Drop links you straight to the official seller for every show — no markup from us. Some links may be affiliate links — when you buy through them, Drop may earn a commission at no extra cost to you.' },
    ];

    const seoGenre = s.activeGenre || 'Techno';
    const seoGenreLower = seoGenre.toLowerCase();
    const seoGenreGradMap = { House:'background:linear-gradient(120deg,#2b1c4d,#0d3b52);', Dubstep:'background:linear-gradient(120deg,#4d1c37,#52270d);', Techno:'background:linear-gradient(120deg,#1c384d,#3b0d52);', Melodic:'background:linear-gradient(120deg,#1c274d,#520d47);', Bass:'background:linear-gradient(120deg,#4d3a1c,#0d2f52);', Trance:'background:linear-gradient(120deg,#1c4d3a,#52270d);' };
    const seoGenreGrad = seoGenreGradMap[seoGenre] || seoGenreGradMap.Techno;
    const genreShows = (events.filter(e=>e.genre===seoGenre).length ? events.filter(e=>e.genre===seoGenre) : events).slice(0,3);
    const genreArtistNames = { Techno:['Charlotte de Witte','Amelie Lens','Adam Beyer','ISOxo'], House:['FISHER','Chris Lake','Peggy Gou','John Summit'], Melodic:['ODESZA','Lane 8','RÜFÜS DU SOL','Tycho'], Bass:['Skrillex','Subtronics','ISOxo','Peekaboo'], Dubstep:['Subtronics','Peekaboo','ISOxo','Skrillex'], Trance:['Above & Beyond','Ilan Bluestone','Seven Lions','Gareth Emery'] };
    const genreArtists = (genreArtistNames[seoGenre]||genreArtistNames.Techno).map(n=>({ name:n, open:()=>this.openArtist(n, null) }));
    const relatedGenres = this.GENRES.filter(g=>g.name!==seoGenre).slice(0,4).map(g=>({ name:g.name, open:()=>{ this.setState({screen:'genre', activeGenre:g.name}); if(typeof window!=='undefined') window.scrollTo(0,0); } }));

    const shareEv = events[0] || { title:'', dateShort:'', venueCity:'', grad:EVENT_GRADS[0] };
    const sharePlan = { ...shareEv, gradStyle:'background-image:'+shareEv.grad };

    // ===== Music taste manager =====
    const TASTE_CAP = 20;
    const tasteGenreChips = this.GENRES.map(g=>{ const on=!!s.tasteGenres[g.name]; return { name:g.name, cls:on?'is-active':'', toggle:()=>this.setState(x=>{ const t={...x.tasteGenres}; if(t[g.name]) delete t[g.name]; else t[g.name]=true; return {tasteGenres:t}; }) }; });
    const tasteCount = s.tasteArtists.length;
    const tasteCapLabel = tasteCount+' / '+TASTE_CAP;
    const tasteCapColor = tasteCount>=TASTE_CAP ? 'var(--gold)' : 'var(--text-secondary)';
    const tasteArtistChips = s.tasteArtists.map(n=>({ name:n, remove:()=>this.setState(x=>({tasteArtists:x.tasteArtists.filter(a=>a!==n)})) }));
    const tq = s.tasteQuery.trim().toLowerCase();
    const tasteMatches = tq.length>0 ? realArtists.filter(a=>a.name.toLowerCase().includes(tq) && !s.tasteArtists.includes(a.name)).slice(0,4).map(a=>({ name:a.name, add:()=>{ if(this.state.tasteArtists.length>=TASTE_CAP){ this.flash('Artist cap reached ('+TASTE_CAP+')'); return; } this.setState(x=>({tasteArtists:[...x.tasteArtists,a.name], tasteQuery:''})); } })) : [];
    const tasteQueryOpen = tq.length>0 && tasteMatches.length>0;
    const scSubLabel = s.scConnected ? 'Connected · 12 artists imported' : 'Import your likes & follows';
    const scBtnLabel = s.scConnected ? 'Disconnect' : 'Connect';
    const scBtnCls = s.scConnected ? 'btn btn--secondary btn--sm' : 'btn btn--primary btn--sm';

    // ===== Suggest an event =====
    // ponytail: no scout-rewards backend — approved count derives from the
    // (always-empty this phase) SUBMISSIONS list rather than a fake "3 of 5".
    const SCOUT_GOAL = 5, scoutApproved = this.SUBMISSIONS.filter(sb=>sb.status==='live').length;
    const scoutLabel = scoutApproved+' of '+SCOUT_GOAL+' live';
    const scoutFillStyle = 'width:'+(scoutApproved/SCOUT_GOAL*100)+'%;';
    const scoutHint = 'Approved shows count toward your scout badge';
    // Cap is per rolling 30 days (label says "Monthly"); real rows carry created_at.
    const CAP_MAX = 5, capUsed = this.SUBMISSIONS.filter(sb=>sb.createdAt && Date.now()-Date.parse(sb.createdAt) < 30*864e5).length;
    const capReached = capUsed>=CAP_MAX;
    const saq = s.sugArtist.trim().toLowerCase();
    const sugArtistMatches = saq.length>0 ? realArtists.filter(a=>a.name.toLowerCase().includes(saq)).slice(0,4).map(a=>({ name:a.name, pick:()=>this.setState({sugArtist:a.name}) })) : [];
    const sugArtistOpen = saq.length>0 && sugArtistMatches.length>0 && s.sugArtist!==(sugArtistMatches[0]&&sugArtistMatches[0].name);
    const svq = s.sugVenue.trim().toLowerCase();
    const sugVenueMatches = svq.length>0 ? realVenues.filter(v=>v.name.toLowerCase().includes(svq)||v.city.toLowerCase().includes(svq)).slice(0,4).map(v=>({ name:v.name, city:v.city, pick:()=>this.setState({sugVenue:v.name}) })) : [];
    const sugVenueOpen = svq.length>0 && sugVenueMatches.length>0 && s.sugVenue!==(sugVenueMatches[0]&&sugVenueMatches[0].name);
    const submissions = this.SUBMISSIONS.map(sub=>{ const st=this.SUB_STATUS[sub.status]; return { title:sub.title, venue:sub.venue, date:sub.date, label:st.label, color:st.color, bg:st.bg }; });

    // ===== Promoter =====
    const PROMO_STATUS = { live:{label:'Live', color:'var(--attended)', bg:'rgba(182,255,106,0.12)'}, draft:{label:'Draft', color:'var(--text-muted)', bg:'var(--surface-hi)'} };
    // No promoter events table this phase — PROMO_EVENTS is always empty;
    // pmRaw falls back to a safe empty event so promomanage (unreached from
    // an empty dashboard, same as plan detail above) can't crash render().
    const promoEvents = this.PROMO_EVENTS.map(e=>{ const st=PROMO_STATUS[e.status]; return { ...e, gradStyle:'background-image:'+e.grad, statusLabel:st.label, statusColor:st.color, statusBg:st.bg, manage:()=>{ this.setState({managePromoEvent:e.id, promoTab:'details', promoDelConfirm:''}); this.go('promomanage'); } }; });
    const promoEventsEmpty = promoEvents.length===0;
    const pmRaw = this.PROMO_EVENTS.find(e=>e.id===s.managePromoEvent) || this.PROMO_EVENTS[0] || { id:'', title:'', date:'', grad:EVENT_GRADS[0], status:'draft', views:'—', going:0, redeem:0 };
    const pm = { ...pmRaw, gradStyle:'background-image:'+pmRaw.grad };
    const promoTabs = ['details','guests','codes'].map(t=>({ label:{details:'Details',guests:'Guest list',codes:'Codes'}[t], cls: s.promoTab===t?'is-active':'', pick:()=>this.setState({promoTab:t}) }));
    const promoDelOk = s.promoDelConfirm.trim().toUpperCase()==='DELETE';
    const guests = this.GUESTS.map(g=>{ const on=!!s.guestChecked[g.id]; return { name:g.name, plusLabel: g.plus>0?('+'+g.plus+' guest'+(g.plus>1?'s':'')):'Solo', bg: on?'rgba(182,255,106,0.06)':'var(--surface)', btnLabel: on?'✓ In':'Check in', btnCls: on?'btn btn--sm is-going wsc__act is-going':'btn btn--secondary btn--sm', toggle:()=>this.setState(x=>({guestChecked:{...x.guestChecked,[g.id]:!x.guestChecked[g.id]}})) }; });
    const guestsEmpty = guests.length===0;
    const guestTotal = this.GUESTS.reduce((n,g)=>n+1+g.plus,0);
    const guestCheckedIn = this.GUESTS.filter(g=>s.guestChecked[g.id]).reduce((n,g)=>n+1+g.plus,0);
    const guestPending = guestTotal - guestCheckedIn;
    const codes = this.CODES.map(c=>({ code:c.code, desc:c.desc, usage: c.used+' / '+c.cap+' used', active: !!s.codeActive[c.id], toggle:()=>this.setState(x=>({codeActive:{...x.codeActive,[c.id]:!x.codeActive[c.id]}})), del:()=>this.flash('Code '+c.code+' deleted') }));
    const codesEmpty = codes.length===0;

    // ===== Admin =====
    const adminTabs = ['queue','reports','analytics'].map(t=>({ label:{queue:'Review queue',reports:'Reports',analytics:'Analytics'}[t], cls: s.adminTab===t?'is-active':'', pick:()=>this.setState({adminTab:t}) }));
    const reviewQueue = this.REVIEW_QUEUE.filter(r=>!s.reviewActioned[r.id]).map(r=>({ ...r, approve:()=>{ this.setState(x=>({reviewActioned:{...x.reviewActioned,[r.id]:'approved'}})); this.flash('Approved — event is now live'); }, reject:()=>{ this.setState(x=>({reviewActioned:{...x.reviewActioned,[r.id]:'rejected'}})); this.flash('Rejected'); } }));
    // Reports are not loaded from content_reports on the web yet; no fake dismiss/review/remove actions.
    const reports = [];

    const eventIntent = pendingEventIntent();
    const eventIntentRow = eventIntent && s.eventIntentEvent && s.eventIntentEvent.id===eventIntent.eventId ? s.eventIntentEvent : null;
    const eventIntentName = eventIntentRow && eventIntentRow.title || 'this event';
    const eventIntentVenue = eventIntentRow && eventIntentRow.venue_name || 'this venue';
    const eventIntentNativeOnly = !!eventIntent && !EVENT_INTENT_WEB_ACTIONS.has(eventIntent.action);
    const eventIntentAction = eventIntent ? ({going:'RSVP Going',interested:'RSVP Interested',follow:'Follow venue',save:'Save event',plan:'Plan with friends',invite:'Invite friends'}[eventIntent.action] || 'Continue') : '';
    const eventIntentBody = eventIntent && eventIntent.action==='follow'
      ? 'Confirm following '+eventIntentVenue+'. Nothing changes until you confirm.'
      : 'Confirm '+eventIntentAction.toLowerCase()+' for '+eventIntentName+'. Nothing changes until you confirm.';
    const eventIntentNativeHref = eventIntent ? 'https://trydropapp.com/event/'+eventIntent.eventId : 'https://trydropapp.com/download.html';
    const maxSignup = Math.max(1, ...this.ADMIN_SIGNUPS);
    const signupBars = this.ADMIN_SIGNUPS.map(v=>({ h:(v/maxSignup*100)+'%', value:v+' signups' }));

    return {
      showNav: s.screen!=='login' && s.screen!=='signup' && s.screen!=='activation' && s.screen!=='rsvpmoment' && s.screen!=='recap' && s.screen!=='forgot' && s.screen!=='reset' && s.screen!=='verify' && s.screen!=='referral' && s.screen!=='link' && s.screen!=='paywall' && s.screen!=='shareplan' && s.screen!=='sharewrapped' && s.screen!=='claim',
      screenHome: s.screen==='home', screenLogin: s.screen==='login', screenSignup: s.screen==='signup',
      screenDiscover: s.screen==='discover', screenEvent: s.screen==='event',
      screenSearch: s.screen==='search', screenFestival: s.screen==='festival', screenActivation: s.screen==='activation',
      screenRsvpMoment: s.screen==='rsvpmoment',
      screenArtist: s.screen==='artist', screenVenue: s.screen==='venue', screenMyShows: s.screen==='myshows',
      screenArtists: s.screen==='artists', screenVenues: s.screen==='venues', screenClaim: s.screen==='claim',
      screenCrew: s.screen==='crew', screenPlan: s.screen==='plan', socInert: !!s.dlg,
      screenInvite: s.screen==='invite', screenWrapped: s.screen==='wrapped',
      screenProfile: s.screen==='profile', screenEditProfile: s.screen==='editprofile',
      screenNotifications: s.screen==='notifications', screenSettings: s.screen==='settings',
      screenBlocked: s.screen==='blocked', screenDelete: s.screen==='delete',
      screenLogShow: s.screen==='logshow', screenMemories: s.screen==='memories', screenRecap: s.screen==='recap',
      screenSeen: s.screen==='seen', screenTagged: s.screen==='tagged',
      screenWallet: s.screen==='wallet', screenPaywall: s.screen==='paywall',
      screenForgot: s.screen==='forgot', screenReset: s.screen==='reset', screenVerify: s.screen==='verify', screenReferral: s.screen==='referral',
      screen404: s.screen==='e404', screenLink: s.screen==='link',
      screenAbout: s.screen==='about', screenGetApp: s.screen==='getapp', screenPromoters: s.screen==='promoters',
      screenCity: s.screen==='city', screenGenre: s.screen==='genre',
      screenSharePlan: s.screen==='shareplan', screenShareWrapped: s.screen==='sharewrapped',
      screenTaste: s.screen==='taste', screenSuggest: s.screen==='suggest', screenError: s.screen==='error',
      screenPromoter: s.screen==='promoter', screenPromoManage: s.screen==='promomanage', screenAdmin: s.screen==='admin',
      isPromoter: s.isPromoter, notPromoter: !s.isPromoter,
      eventIntentVisible:!!eventIntent,
      eventIntentWaiting:!!eventIntent && !s.eventIntentReady && !eventIntentNativeOnly,
      eventIntentReady:!!eventIntent && s.eventIntentReady,
      eventIntentLoading:s.eventIntentLoading,
      eventIntentLoadFailed:!!s.eventIntentStatus && !s.eventIntentReady,
      eventIntentNativeOnly,eventIntentWeb:!!eventIntent && !eventIntentNativeOnly,
      eventIntentAction,eventIntentName,eventIntentBody,eventIntentNativeHref,
      eventIntentStatus:s.eventIntentStatus,eventIntentHasStatus:!!s.eventIntentStatus,eventIntentBusy:s.eventIntentBusy,
      eventIntentConfirmLabel:s.eventIntentBusy?'Saving…':'Confirm '+eventIntentAction,
      promoEvents, promoEventsEmpty, promoEventCount: promoEvents.length, pm, promoTabs, promoTabDetails: s.promoTab==='details', promoTabGuests: s.promoTab==='guests', promoTabCodes: s.promoTab==='codes',
      promoDelConfirm: s.promoDelConfirm, promoDelDisabled: !promoDelOk, promoDelOpacity: promoDelOk?'1':'0.5',
      guests, guestsEmpty, guestTotal, guestCheckedIn, guestPending, codes, codesEmpty,
      adminTabs, adminTabQueue: s.adminTab==='queue', adminTabReports: s.adminTab==='reports', adminTabAnalytics: s.adminTab==='analytics',
      reviewQueue, queuePending: reviewQueue.length, queueEmpty: reviewQueue.length===0, reports, reportsEmpty: reports.length===0, signupBars,
      topEvents: this.ADMIN_TOP_EVENTS, adminActions: this.ADMIN_ACTIONS,
      // Real events fetch factors into the shared skeleton/content-ready gate
      // so Discover/Home/Event/Search never flash an empty grid before the
      // first real fetch resolves.
      loading: s.loading || s.eventsLoading,
      contentReady: !s.loading && !s.eventsLoading,
      skelCards: [1,2,3,4,5,6,7,8].map(n=>({})),
      skelRows: [1,2,3,4].map(n=>({})),
      tasteImport: s.tasteImport, tasteConsent: s.tasteConsent,
      tasteGenreChips, tasteCapLabel, tasteCapColor, tasteArtistChips, tasteMatches, tasteQuery: s.tasteQuery, tasteQueryOpen,
      scSubLabel, scBtnLabel, scBtnCls,
      scoutLabel, scoutFillStyle, scoutHint, capUsed, capMax: CAP_MAX, capReached,
      sugArtist: s.sugArtist, sugArtistMatches, sugArtistOpen, sugVenue: s.sugVenue, sugVenueMatches, sugVenueOpen, sugCity: s.sugCity, sugLink: s.sugLink, sugDate: s.sugDate, sugError: s.sugError, sugDone: s.sugDone, sugDisabled: capReached || s.sugBusy,
      submitLabel: capReached ? 'Monthly cap reached' : s.sugBusy ? 'Submitting\u2026' : 'Submit event', submissions, submissionsEmpty: submissions.length===0,
      aboutStats, team, appFeatures, promoterFeatures, promoterStats,
      seoCity, cityShows, cityVenues, cityGenres, cityFaq,
      seoGenre, seoGenreLower, seoGenreGrad, genreShows, genreArtists, relatedGenres,
      sharePlan,
      authed: s.authed, signedOut: !s.authed,
      // PHASE 1 auth UI state
      authError: s.authError, authBusy: s.authBusy,
      confirmedOpenApp: !!s.confirmedOpenApp && s.screen === 'login',
      loginBtnLabel: s.authBusy ? 'Working…' : 'Log in',
      signupBtnLabel: s.authBusy ? 'Working…' : 'Create account',
      username: s.username, signupEmail: s.signupEmail,
      verifyEmail: s.verifyEmail || 'your email', verifyMessage: s.verifyMessage,
      city: s.city, cityOpen: s.cityOpen, cityExpanded: s.cityOpen ? 'true' : 'false', cityFilter: s.cityFilter, cityList, cityFilterEmpty, menuOpen: s.menuOpen, menuItems, navOpen: s.navOpen, mobileMenu,
      events, genres, discoverEvents, discShowPager, discPageLabel, discPrevDisabled, discNextDisabled, genreActive, gridLabel, gridEmpty, genreName: s.genre,
      gridEmptyTab: gridEmpty && !!tabEmpty, gridEmptyCity: gridEmpty && !tabEmpty, gridEmptyTitle: tabEmpty ? tabEmpty[0] : '', gridEmptyBody: tabEmpty ? tabEmpty[1] : '', gridEmptyPicks: s.dtab === 'For You',
      // discover map (spec 04)
      listOn: s.dview !== 'map', mapOn, mapOnCls: mapOn ? 'mp-on' : '', cityName: (s.city || '').split(',')[0], mapLoading, mapWarm, mapReady, mapErr: mapErrOn, mapCanvas: mapReady && !mapErrOn,
      mapSkel: [1, 2, 3],
      viewListCls: s.dview !== 'map' ? 'is-active' : '', viewListPressed: s.dview !== 'map' ? 'true' : 'false',
      viewMapCls: s.dview === 'map' ? 'is-active' : '', viewMapPressed: s.dview === 'map' ? 'true' : 'false',
      mapLabels: [['price', 'Price'], ['date', 'Date']].map(([k, label])=>({ label, cls: s.mapLabel === k ? 'is-active' : '', pressed: s.mapLabel === k ? 'true' : 'false', pick:()=>this.setState({ mapLabel:k }) })),
      mapAllCards: mapWarm ? discoverSource.slice(0, 50).map(e=>mapCard(e, false)) : [], mapTotalLabel: DropMap ? DropMap.countLabel(discoverSource.length) : '',
      mapRail, mapCount: DropMap ? DropMap.countLabel(railSource.length) : '', mapRailHint: (mapErrOn ? 'List still works' : 'In the map view') + (railSource.length > 50 ? ' · first 50 listed' : ''),
      mapNone: mapReady && !mapErrOn && !!inView && railSource.length === 0,
      mapPartial: mapReady && !mapErrOn && mapped.length < discoverSource.length,
      mapPartialText: 'Showing ' + mapped.length + ' of ' + discoverSource.length + ' shows with a map location.',
      mapAria: 'Map of shows in ' + ((s.city || '').split(',')[0] || 'your area') + '. ' + (DropMap ? DropMap.countLabel(railSource.length) : '') + '. The list has the same shows.',
      mapGeoOff: mapReady && s.mapGeo === 'denied', mapNearCls: s.mapGeo === 'denied' ? 'is-off' : '', mapNearLabel: s.mapGeo === 'pending' ? 'Locating…' : 'Near me',
      mapHasSel: mapReady && !!selEv,
      mapSel: selEv ? { ...mapCard(selEv, true), open:(ev)=>selEv.open(ev) } : {},
      mapSelCards: selEv ? [mapCard(selEv, true)] : [],
      mapSheetList: mapReady && !selEv && s.mapSheet, mapSheetExpanded: s.mapSheet && !selEv ? 'true' : 'false',
      mapSheetHandleLabel: s.mapSheet && !selEv ? 'Collapse shows list' : 'Expand shows list',
      mapSheetCls: selEv || s.mapSheet ? 'is-open' : '',
      homeEmpty: !s.eventsLoading && events.length===0,
      eventsLoading: s.eventsLoading, eventsError: s.eventsError,
      tabs: tabList, dateChips, dateChipLabel,
      comments: this.COMMENTS, commentsEmpty: this.COMMENTS.length===0,
      waveBars,

      // search
      query: s.query, typeahead: typeaheadGroups, typeaheadOpen,
      distOptions, distLabel, sDistOpen: s.sDistOpen, priceMin: s.priceMin, priceMax: s.priceMax,
      searchGenreList, searchGenreEmpty, searchGenreLabel, searchGenreOpen: s.searchGenreOpen, searchGenreFilter: s.searchGenreFilter,
      searchCityList, searchCityEmptyList, searchCityLabel, searchCityOpen: s.sCityOpen, sCityFilter: s.sCityFilter,
      searchVenueList, searchVenueEmptyList, searchVenueLabel, searchVenueOpen: s.sVenueOpen, sVenueFilter: s.sVenueFilter,
      searchGeoActive, searchGeoInactive: !searchGeoActive, searchGeoPending, searchGeoIdle,
      searchLocPillLabel, searchGeoBtnLabel,
      priceRangeLabel: '$'+lo+' – $'+hi+(hi>=200?'+':''),
      priceFillStyle: 'left:'+(lo/200*100)+'%;right:'+(100-hi/200*100)+'%;',
      searchEmpty, searchHasResults, searchNoResults, searchResults, resultsLabel,
      recentSearches, hasRecentSearches: recentSearches.length>0, trendingChips,

      // festival
      festTabs, stages, festClashBanner,
      festivalLoading:s.festivalLoading,
      festivalError:s.festivalError,
      festivalHasEvent:!!festival,
      festivalHasSchedule,
      festivalEmpty,
      festivalTabEmpty,
      festivalTitle:festival ? festival.title : 'Festival schedule',
      festivalKicker,
      festivalVenueMeta,
      festivalTimeZone,

      // wizard
      wizStepNum, wizStepCount:wizSteps.length, wizTitle: wizCur.title, wizSubtitle: wizCur.sub, wizDots, wizNextLabel, wizHasBack: s.wizStep>0,
      wizStepPhone:s.wizStep===0, wizStep0:s.wizStep===1, wizStep1:s.wizStep===2, wizStep2:s.wizStep===3, wizStep3:s.wizStep===4, wizStep4:s.wizStep===5,
      wizPhone:s.wizPhone, wizPhonePending:s.wizPhonePending, wizPhoneCode:s.wizPhoneCode,
      wizPhoneBusy:s.wizPhoneBusy, wizPhoneVerified:s.wizPhoneVerified,
      wizPhoneEntry:!s.wizPhonePending && !s.wizPhoneVerified,
      wizPhoneCodeEntry:!!s.wizPhonePending && !s.wizPhoneVerified,
      wizPhoneStatus:s.wizPhoneStatus, wizPhoneHasStatus:!!s.wizPhoneStatus,
      wizPhoneAccountActions:s.wizPhoneRequired || s.wizPhoneStatus===PHONE_ALREADY_LINKED_MESSAGE,
      wizPhoneAccountActionLabel:s.wizPhoneStatus===PHONE_ALREADY_LINKED_MESSAGE?'Sign in to that account':'Use a different account',
      wizPhoneResendBlocked:s.wizPhoneResendBlocked,
      wizPhoneResendDisabled:s.wizPhoneResendBlocked || s.wizPhoneBusy,
      wizPhoneRequired:s.wizPhoneRequired,
      wizPhoneOptional:!s.wizPhoneRequired,
      wizNavigationBusy:s.wizStep===0 && (s.wizPhoneBusy || (s.wizPhoneRequired && !s.wizPhoneVerified)),
      wizPhoneSendLabel:s.wizPhoneBusy?'Working…':'Text me a code',
      wizPhoneVerifyLabel:s.wizPhoneBusy?'Working…':'Verify phone',
      wizPhoneResendLabel:s.wizPhoneResendBlocked?'Code sent — wait 60 seconds':'Resend code',
      wizGenreChips, wizFriends, wizArtists,
      wizArtQuery: s.wizArtQuery, wizArtMatches, wizArtOpen, wizArtChosen, wizHasArtChosen: wizArtChosen.length>0,

      // first-rsvp moment — real event or none (rmHasEvent gates the card)
      rm: rmEv ? { ...rmEv, gradStyle:'background-image:'+rmEv.grad, hasFriends:false, friendsLabel:'' } : null,
      rmHasEvent: !!rmEv, rmNoEvent: !rmEv,
      rmName: rmDisplayName,

      // artist / venue / my shows
      art: { name:artName, genre:artGenre, hasGenre: !!artGenre, bio:artBio, gradStyle:'background-image:'+artGrad,
        hasSeen:false, seenCount:'',
        hasFriends:false, friendsLabel:'',
        verified: !!(artRow && artRow.verified), hasMerch: !!artMerchUrl, merchUrl: artMerchUrl, hasWebsite: !!artWebsiteUrl, websiteUrl: artWebsiteUrl,
        hasImage: !!artImageUrl, noImage: !artImageUrl, imageUrl: artImageUrl,
        ownedByMe: artOwned, claimPending: s.claimStatus==='pending', canClaim: !artOwned && s.claimStatus!=='pending' },
      artShows, artHasShows: artShows.length>0, artSimilar, artReviews, artReviewsEmpty: artReviews.length===0,
      artFollowLabel: artFollowing?'✓ Following':'＋ Follow', artFollowCls: artFollowing?'btn btn--secondary':'btn btn--primary',
      // claim artist + owner links
      claimForm: !s.claimSubmitted, claimSubmitted: s.claimSubmitted,
      claimStep1: s.claimStep===0, claimStep2: s.claimStep===1, claimStep3: s.claimStep===2,
      claimStepNum, claimTitle: claimTitles[s.claimStep]||claimTitles[0], claimSubtitle: claimSubs[s.claimStep]||claimSubs[0],
      claimNextLabel: s.claimStep>=2 ? (s.claimBusy?'Submitting…':'Submit claim') : 'Continue',
      claimArtistName: s.claimArtist, claimNotListed: s.claimNotListed, claimNewName: s.claimNewName, claimHasListing: s.claimHasListing,
      claimWebsite: s.claimWebsite, claimSocial: s.claimSocial, claimEmail: s.claimEmail, claimError: s.claimError,
      claimTargetName, claimEmailShown, claimWebsiteShown: s.claimWebsite.trim()||'—', claimSocialShown: s.claimSocial.trim()||'—', claimEmailReview: s.claimEmail.trim()||'—',
      claimListedBorder: claimListed?'var(--accent)':'var(--border)', claimListedDot: claimListed?'var(--accent)':'var(--border-strong)', claimListedFill: claimListed?'var(--accent)':'transparent',
      claimNotListedBorder: s.claimNotListed?'var(--accent)':'var(--border)', claimNotListedDot: s.claimNotListed?'var(--accent)':'var(--border-strong)', claimNotListedFill: s.claimNotListed?'var(--accent)':'transparent',
      editLinksOpen: s.editLinksOpen, editMerch: s.editMerch, editWebsite: s.editWebsite, editArtistName,
      ven: { name:venName, ...venMeta, gradStyle:'background-image:'+venMeta.grad, hasLocation: !!venMeta.location },
      venShows, venHasShows: venShows.length>0,
      venFollowLabel: venFollowing?'✓ Following':'＋ Follow venue', venFollowCls: venFollowing?'btn btn--secondary':'btn btn--primary',
      myTabs,
      myShowUpcoming: s.myTab==='Upcoming', myShowSaved: s.myTab==='Saved', myShowPast: s.myTab==='Past',
      myShowShowWrapped: s.myTab!=='Saved',
      myUpcoming, myUpcomingEmpty: myUpcoming.length===0,
      mySaved, mySavedEmpty: mySaved.length===0,
      myPast, myPastEmpty: myPast.length===0,

      // pick artists
      artGenreChips, artistGrid, artistGridEmpty, artBulkShow, artBulkLabel, artMoreShow, artMoreLabel,
      artMore:()=>this.setState(x=>({ artShown: x.artShown + 96 })),
      // browse venues
      venueQuery: s.venueQuery, venueGroups, venuesEmpty: venMatched.length===0,
      // crew
      crewTabs,
      crewFriends: s.crewTab==='Friends', crewRequests: s.crewTab==='Requests', crewFindTab: s.crewTab==='Find', crewPlans: s.crewTab==='Plans',
      crewPeopleTab: s.crewTab !== 'Plans', crewTabId: 'crewtab-' + (s.crewTab === 'Find' ? 'Friends' : s.crewTab), crewFindCls: s.crewTab === 'Find' ? 's3-col s3-find is-tab' : 's3-col s3-find',
      friendsLoading: s.friendsLoading, friendsError: s.friendsError && !s.friendsLoading, friendsReady: !s.friendsLoading && !s.friendsError,
      friendsList, friendsEmpty: !s.friendsLoading && !s.friendsError && friendsList.length===0, requestsList, requestsEmpty: !s.friendsLoading && !s.friendsError && requestsList.length===0,
      friendSkel: [1, 2, 3, 4], retryFriends:()=>this.loadFriends(this.state.userId),
      findQuery: s.findQuery, setFind:(e)=>this.searchPeople(e.target.value), findRows,
      findIdle: findState === 'idle', findBusy: findState === 'busy', findNone: findState === 'none', findErr: findState === 'error', findHas: findState === 'results',
      findCount: findState === 'results' || findState === 'none' ? findRows.length + (findRows.length === 1 ? ' person found' : ' people found') : '',
      findNoneText: 'No one found for \u2018' + findQ + '\u2019. Check the spelling or try their username.', retryFind:()=>this.searchPeople(this.state.findQuery), goFindTab:()=>this.setState({ crewTab:'Find' }),
      plansList, plansListEmpty: (s.myPlans || []).length === 0,
      // public profile (spec 03)
      screenPerson: s.screen === 'person', person, personMenuKey: ppId || '', personLoading: s.personBusy, personErr: s.personError && !s.personBusy,
      personPrivate: !s.personBusy && !s.personError && !!pp && !!pp.private && !blockedRow, personBlocked: !s.personBusy && !!blockedRow,
      personBlockedText: blockedRow ? 'You blocked ' + nameOf(blockedRow) + '.' : '', personUnblock:()=>{ if (blockedRow) { const p = this.unblock(blockedRow); if (p) p.then(ok=>{ if (ok) this.loadPerson(ppId); }); } },
      personReady: !s.personBusy && !s.personError && !!person && !blockedRow, togglePersonBio:()=>this.setState(x=>({ personBioOpen:!x.personBioOpen })),
      retryPerson:()=>this.loadPerson(ppId), goBackFromPerson:(e)=>{ this.prevent(e); this.go('crew'); },
      // dialogs (block / report / remove / leave)
      dlgOpen: !!dlg, dlgBlock: !!dlg && dlg.kind === 'block', dlgReport: !!dlg && dlg.kind === 'report', dlgRemove: !!dlg && dlg.kind === 'remove', dlgLeave: !!dlg && dlg.kind === 'leave',
      dlgTitle: !dlg ? '' : dlg.kind === 'block' ? 'Block ' + dlg.name + '?' : dlg.kind === 'report' ? 'Report ' + dlg.name : dlg.kind === 'remove' ? 'Remove ' + dlg.name + '?' : 'Leave this plan?',
      dlgBody: !dlg ? '' : dlg.kind === 'block' ? "They won't be able to find you or see your profile in the app, and they won't be told. You can unblock them in Settings."
        : dlg.kind === 'remove' ? 'You can add each other again later.' : dlg.kind === 'leave' ? "You'll stop getting messages from it." : '',
      dlgConfirmLabel: !dlg ? '' : dlg.busy ? ({ block:'Blocking…', report:'Sending…', remove:'Removing…', leave:'Leaving…' })[dlg.kind]
        : ({ block:'Block ' + dlg.name, report:'Send report', remove:'Remove friend', leave:'Leave plan' })[dlg.kind],
      dlgCancelLabel: dlg && dlg.kind === 'leave' ? 'Stay in plan' : 'Cancel',
      dlgDanger: !!dlg && dlg.kind !== 'report', dlgConfirmCls: dlg && dlg.kind === 'report' ? 'btn btn--primary' : 'btn btn--danger',
      dlgBusy: dlg && dlg.busy ? 'true' : null, dlgOff: !!dlg && (dlg.busy || (dlg.kind === 'report' && !dlg.reason)) ? 'true' : null,
      dlgErr: dlg ? dlg.err : '', dlgHasErr: !!(dlg && dlg.err),
      dlgReasons: REPORT_REASONS.map((r, i)=>({ label:r, value:r, key:'reason-' + i, checked: !!dlg && dlg.reason === r, cls: dlg && dlg.reason === r ? 's3-rad is-on' : 's3-rad', pick:()=>this.setState(x=>({ dlg:{ ...x.dlg, reason:r } })) })),
      dlgCancel:()=>this.closeDialog(), dlgConfirm:()=>this.confirmDialog(),
      dlgKey:(e)=>{
        if (e.key === 'Escape') { e.preventDefault(); this.closeDialog(); return; }
        if (e.key !== 'Tab') return;
        const items = Array.from(e.currentTarget.querySelectorAll('button, input, a[href]')).filter(el=>!el.disabled);
        e.preventDefault();
        const i = items.indexOf(document.activeElement);
        items[(i < 0 ? 0 : i + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
      },
      // plans (spec 03)
      plansLoading: s.myPlans === null, plansReady: s.myPlans !== null && !s.myPlansError, plansError: s.myPlansError, retryPlans:()=>this.loadMyPlans(),
      plansPast, plansHasPast: plansPast.length > 0, plansPastCount: String(plansPast.length), plansPastOpen: s.plansPastOpen ? 'true' : 'false', plansPastShown: !!s.plansPastOpen && plansPast.length > 0,
      plansNoneUpcoming: plansList.length === 0 && plansPast.length > 0, togglePastPlans:()=>this.setState({ plansPastOpen: !this.state.plansPastOpen }),
      pd, planLoading: s.planBusy, planErr: s.planError && !s.planBusy, planGone: s.planGone && !s.planBusy, planReady: !!pd && !s.planBusy && !s.planError && !s.planGone,
      planSkel: [1, 2, 3], planDraft: s.planDraft, planNew: s.planNew,
      setPlanDraft:(e)=>this.setState({ planDraft:e.target.value }),
      // Enter sends, Shift+Enter is a newline, never during IME composition.
      planDraftKey:(e)=>{ if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); this.sendPlanMessage(); } },
      planSend:()=>this.sendPlanMessage(), planLeave:()=>pl && this.openDialog('leave', { id:pl.id, name:'' }),
      planRetry:()=>this.loadPlan(this.state.planId, true), planToggleMembers:()=>this.setState({ planMembersOpen: !this.state.planMembersOpen }), planJump:()=>{ this.setState({ planNew:false }); queueMicrotask(()=>{ const l = document.getElementById('plan-log'); if (l) l.scrollTop = l.scrollHeight; }); },
      goPlans:(e)=>{ this.prevent(e); this.setState({ screen:'crew', crewTab:'Plans' }); this.loadMyPlans(); if (typeof window !== 'undefined') window.scrollTo(0, 0); },
      // invite
      inviteCount, inviteRemainLabel: inviteRemain===0?'5 friends joined':inviteRemain+' more to go', inviteFillStyle:'width:'+(inviteCount/5*100)+'%;', inviteMilestones, inviteList, inviteListEmpty: inviteList.length===0,
      inviteHandle: (s.profile && s.profile.username) || 'you',
      // wrapped
      wrappedTabs, wr, wrappedStats, wrappedYear, wrappedAllTime: !wrappedYear, wrappedEmpty, wrappedHasData: !wrappedEmpty,
      wrappedTopArtists, wrappedTopVenues, wrappedTopGenres, wrappedMonths,
      // log a past show — archive picker + manual form
      logQuery: s.logQuery, logYearChips, logRows, logResultsEmpty: !s.logSearching && logRows.length===0, logSearching: s.logSearching,
      logSelCount, logHasSelected: logSelCount>0, logAddLabel: 'Add '+logSelCount+' show'+(logSelCount===1?'':'s'),
      logArtist: s.logArtist, logVenue: s.logVenue, logCity: s.logCity, logState: s.logState, logDate: s.logDate,
      // memories / recap / seen / tagged
      memorySlots,
      rcGate, rcBuild: !!rcEv.id && !rcGate, rcArtist: rcEv.title || '', rcVenue: rcEv.venue_name || '', rcDateLong, rcMeta,
      rcGrad: 'background-image:' + gradFor(rcEv.id || 'recap'),
      rcGateBusy: s.rcGateBusy ? 'true' : null, rcGateBusyCls: s.rcGateBusy ? 'is-loading' : '', rcGateErr: s.rcGateErr, rcYesLabel: s.rcGateBusy ? 'Saving…' : 'Yes, I was there',
      rcCountLabel: rcReady.length + ' of 4 added', rcTiles, rcHasVideo: rcReady.some(p=>p.kind === 'video'),
      rcFileErr: !!s.rcFileErr, rcFileErrText: s.rcFileErr,
      rcAltOn: !!rcAltPhoto, rcAltLabel: rcAltPhoto ? 'Describe photo ' + (rcReady.indexOf(rcAltPhoto) + 1) + ' (optional)' : '', rcAltValue: rcAltPhoto ? rcAltPhoto.alt : '',
      rcStars: rcStarsVm, rcRated: s.rcRating > 0, rcRateText: s.rcRating > 0 ? s.rcRating + ' of 5' : 'Not rated',
      rcStarsText: '★★★★★'.slice(0, s.rcRating) + '☆☆☆☆☆'.slice(0, 5 - s.rcRating),
      rcCells: rcReady.map(p=>({ url:p.url, video:p.kind === 'video' })), rcEmpty: rcReady.length === 0, rcGridCls: 'rc-card__grid--' + Math.max(1, rcReady.length),
      rcCardLabel: Recap ? Recap.cardLabel({ artist:rcEv.title, venue:rcEv.venue_name, date:rcDateCard, rating:s.rcRating, photos:rcReady.length }) : '',
      rcCanShare, rcSaveIsPrimary: !rcCanShare, rcActionsOff: rcOff ? 'true' : null,
      rcShareLabel: s.rcBusy ? 'Making your card...' : 'Share recap', rcSaveLabel: s.rcBusy ? 'Making your card...' : 'Save image',
      rcHelp: rcReady.length === 0 ? 'Add at least 1 photo to share.' : 'Saves as a 1080 × 1920 PNG.',
      rcBusyText: s.rcBusy ? 'Making your card...' : '', rcRenderErr: s.rcRenderErr,
      seenYears, seenEmpty: seenYears.length===0,
      taggedList, taggedEmpty: taggedList.length===0,
      // drop+
      ledger, ledgerEmpty: ledger.length===0,
      plusPlans, plusFeatures, plusCtaLabel: 'Coming soon',
      // link hub
      linkButtons,

      // profile / settings
      prof, profileStats, profileMenu, notifications, notifEmpty: notifications.length===0,
      notifBadge: String(notifications.filter(n=>n.unread).length), hasNotifBadge: notifications.some(n=>n.unread),
      settingsToggles, recapPrivacy: s.recapPrivacy === true, recapLocked: s.recapPrivacy === null,
      tiktokConnecting: s.tiktokConnecting,
      tiktokButtonLabel: s.tiktokConnecting ? 'Connecting TikTok…' : 'Connect TikTok',
      blocked, blockedLoading: s.blockedRows===null && !s.blockedError, blockedFailed: s.blockedError, blockedEmpty: s.blockedRows!==null && blocked.length===0, retryBlocked:()=>this.loadBlocked(), skel3:[1,2,3],
      deleteConfirm: s.deleteConfirm, deleteDisabled: !deleteOk || s.deleteBusy,
      mfaShow: s.mfaAdmin, mfaOn: s.mfaAdmin && s.mfaOn, mfaOffIdle: s.mfaAdmin && !s.mfaOn && !s.mfaEnroll,
      mfaEnrolling: !!s.mfaEnroll, mfaQr: s.mfaEnroll ? s.mfaEnroll.qr : '', mfaSecret: s.mfaEnroll ? s.mfaEnroll.secret : '',
      mfaCode: s.mfaCode, mfaBusy: s.mfaBusy, mfaVerifyDisabled: s.mfaBusy || !/^\d{6}$/.test(s.mfaCode.replace(/\s/g, '')),
      mfaVerifyLabel: s.mfaBusy ? 'Checking\u2026' : 'Turn on two-step sign-in', mfaError: s.mfaError, mfaHasError: !!s.mfaError,
      startMfa:()=>this.startMfa(), verifyMfa:()=>this.verifyMfa(), setMfaCode:(e)=>this.setState({ mfaCode:e.target.value }),
      aalShow: s.authed && s.aalNeeded, aalCode: s.aalCode, aalError: s.aalError, aalHasError: !!s.aalError,
      aalVerifyDisabled: s.aalBusy || !/^\d{6}$/.test(s.aalCode.replace(/\s/g, '')),
      aalVerifyLabel: s.aalBusy ? 'Checking\u2026' : 'Continue',
      verifyAal:(e)=>this.verifyAal(e), setAalCode:(e)=>this.setState({ aalCode:e.target.value }),
      aalSignOut:()=>{ this.setState({ aalNeeded:false, aalFactorId:null, aalCode:'', aalError:'' }); this.logout(); this.go('home'); },
      deleteBusy:s.deleteBusy, deleteStatus:s.deleteStatus, deleteHasStatus:!!s.deleteStatus,
      deleteButtonLabel:s.deleteBusy?'Deleting\u2026':'Permanently delete my account',
      deleteBackLabel:s.wizPhoneRequired?'Back to phone verification':'Back to settings',
      deleteBtnBg: deleteOk?'var(--danger)':'var(--surface-hi)', deleteBtnColor: deleteOk?'var(--white)':'var(--text-muted)', deleteCursor: deleteOk?'pointer':'not-allowed',
      gate: s.gate, gateTitle: s.gateTitle, toast: s.toast,

      // event detail
      ae: { ...ae, gradStyle:'background-image:'+ae.grad, hasFriends:aeFriendIds.length>0, friendsLabel:fl(aeFriendIds.length), friendAvatars:aeFriendAvatars, lineup,
        description: Drop ? Drop.plainText(ae.descriptionHtml) : '' },
      tkLoading, tkBusy: tkLoading ? 'true' : null, tkTitleCls: tkLoading ? 'sr-only' : 'tk__title', tkSkel: [1, 2, 3], tkEnded, tkError, tkHasRows,
      tkEmpty: !tkEnded && Array.isArray(offState) && !tkRows.length,
      tkShowSub: tkHasRows && !tkError, tkSub, tkRowsVisible,
      tkCanExpand: tkHasRows && tkRows.length > 3, tkExpandedAttr: tkExpanded ? 'true' : 'false',
      tkMoreLabel: tkExpanded ? 'Show fewer' : 'Show all ' + tkRows.length + ' sellers',
      tkSeatGeek: tkHasRows && tkRows.some(r=>r.seatgeek),
      aeCallOff, aeOpen: !aeCallOff,
      // An existing RSVP on a called-off show can still be removed.
      aeCanRsvp: !aeCallOff || !!aeSt,
      tkHasBuy: !aeCallOff && !!tkTarget, tkBuyUrl: tkTarget ? tkTarget.url : '', tkBuyLabel: tkTarget ? tkTarget.seller : '',
      tkHasSheet: !aeCallOff && !!tkTarget && tkRows.length > 1, tkSellersLabel: 'Choose a seller, ' + tkRows.length + ' listed',
      tkSheetOpen, tkSheetRows: tkSheetOpen ? tkRows.map(tkRowVm('tksrow-')) : [],
      descCls: s.descClamped?'is-clamped':'', descToggle: s.descClamped?'Read more':'Show less',
      aeGoingCls: 'wsc__act'+(aeSt==='going'?' is-going':''),
      aeInterestedCls: 'wsc__act'+(aeSt==='interested'?' is-interested':''),
      aeInterestedGlyph: aeSt==='interested'?'★':'☆',
      aeSaveCls:'', aeSaveGlyph: aeSaved?'♥':'♡',

      // handlers
      noop:(e)=>{ this.prevent(e); this.setState({cityOpen:false,menuOpen:false}); },
      preventAuthSubmit:(e)=>this.prevent(e),
      stop:(e)=>{ if(e&&e.stopPropagation) e.stopPropagation(); },
      goHome:(e)=>{ this.prevent(e); this.go('home'); },
      goLogin:(e)=>{ this.prevent(e); this.go('login'); },
      goSignup:(e)=>{ this.prevent(e); this.go('signup'); },
      goDiscover:(e)=>{ this.prevent(e); this.go('discover'); },
      goArtists:(e)=>{ this.prevent(e); this.go('artists'); },
      goVenues:(e)=>{ this.prevent(e); this.go('venues'); },
      goCrew:(e)=>{ this.prevent(e); if(!this.state.authed){ this.openGate('Log in to see your crew'); return; } this.go('crew'); },
      goInvite:(e)=>{ this.prevent(e); if(!this.state.authed){ this.openGate('Log in to invite friends'); return; } this.go('invite'); },
      goWrapped:(e)=>{ this.prevent(e); this.go('wrapped'); },
      goMemories:(e)=>{ this.prevent(e); if(!this.state.authed){ this.openGate('Log in to see your memories'); return; } this.go('memories'); },
      goLogShow:(e)=>{ this.prevent(e); if(!this.state.authed){ this.openGate('Log in to log shows'); return; } this.setState({logSelected:{}}); this.go('logshow'); this.logSearch(); },
      genrePrev:()=>{ const r=document.getElementById('genreRail'); if(r) r.scrollBy({ left: -Math.round(r.clientWidth*0.9), behavior: scrollMotion() }); },
      genreNext:()=>{ const r=document.getElementById('genreRail'); if(r) r.scrollBy({ left: Math.round(r.clientWidth*0.9), behavior: scrollMotion() }); },
      // Memories' button opens the most recent past show (the route still carries that show).
      goRecap:(e)=>{ this.prevent(e); const ev = wrappedPastRows.filter(r=>r.id).sort((a,b)=>new Date(b.date)-new Date(a.date))[0]; if (!ev) { this.flash('Log a past show to make a recap'); return; } this.openRecap(ev); }, // ponytail: hand-logged shows have no event id, so no recap
      goSeen:(e)=>{ this.prevent(e); this.go('seen'); },
      goPaywall:(e)=>{ this.prevent(e); this.go('paywall'); },
      go404:(e)=>{ this.prevent(e); this.go('e404'); },
      goLink:(e)=>{ this.prevent(e); this.go('link'); },
      goAbout:(e)=>{ this.prevent(e); this.go('about'); },
      goGetApp:(e)=>{ this.prevent(e); this.go('getapp'); },
      goPromoters:(e)=>{ this.prevent(e); this.go('promoters'); },
      goCity:(e)=>{ this.prevent(e); this.go('city'); },
      goGenre:(e)=>{ this.prevent(e); this.go('genre'); },
      goSharePlan:(e)=>{ this.prevent(e); this.go('shareplan'); },
      goShareWrapped:(e)=>{ this.prevent(e); this.go('sharewrapped'); },
      appToast:()=>{ if (typeof location !== 'undefined') location.href = 'https://trydropapp.com/download.html'; },
      downloadIos:()=>{ if (typeof location !== 'undefined') location.href = APP_STORE_URL; },
      downloadAndroid:()=>{ if (typeof location !== 'undefined') location.href = PLAY_STORE_URL; },
      promoterToast:()=>this.flash('Promoter signup — coming soon'),
      goTaste:(e)=>{ this.prevent(e); if(!this.state.authed){ this.openGate('Log in to manage your taste'); return; } this.go('taste'); },
      goSuggest:(e)=>{ this.prevent(e); if(!this.state.authed){ this.openGate('Log in to suggest events'); return; } this.go('suggest'); },
      goError:(e)=>{ this.prevent(e); this.go('error'); },
      errorRetry:()=>{ this.go('discover'); this.flash('Reloaded'); },
      // promoter
      goPromoter:(e)=>{ this.prevent(e); if(!this.state.authed){ this.openGate('Log in to access promoter tools'); return; } this.go('promoter'); },
      promoNewEvent:()=>this.flash('New event — draft created'),
      promoSaveDetails:()=>this.flash('Event details saved'),
      setPromoDel:(e)=>this.setState({promoDelConfirm:e.target.value}),
      promoDelete:()=>{ if(this.state.promoDelConfirm.trim().toUpperCase()!=='DELETE') return; this.setState({promoDelConfirm:''}); this.go('promoter'); this.flash('Event deleted'); },
      promoAddGuest:()=>this.flash('Guest added to list'),
      // admin
      goAdmin:(e)=>{ this.prevent&&this.prevent(e); this.go('admin'); },
      // taste
      scAction:()=>{ if(this.state.scConnected){ this.setState({scConnected:false, tasteImport:false}); this.flash('SoundCloud disconnected'); } else { this.setState({tasteConsent:true}); } },
      scCancel:()=>this.setState({tasteConsent:false}),
      tasteUndo:()=>{ this.setState({tasteImport:false, scConnected:false}); this.flash('Import undone'); },
      setTasteQuery:(e)=>this.setState({tasteQuery:e.target.value}),
      // suggest
      setSugArtist:(e)=>this.setState({sugArtist:e.target.value}),
      setSugVenue:(e)=>this.setState({sugVenue:e.target.value}),
      setSugCity:(e)=>this.setState({sugCity:e.target.value}),
      setSugLink:(e)=>this.setState({sugLink:e.target.value}),
      setSugDate:(e)=>this.setState({sugDate:e.target.value}),
      submitSuggestion:()=>this.submitSuggestion(),
      goReferral:(e)=>{ this.prevent(e); this.go('referral'); },
      goForgot:(e)=>{ this.prevent(e); this.setState({authError:''}); this.go('forgot'); },
      goVerify:(e)=>{ this.prevent(e); this.go('verify'); },
      // Forgot-password submit: sends a REAL reset email (supa.auth.resetPasswordForEmail).
      // Stays on the forgot screen — the actual password change only happens
      // after the user clicks the emailed link, which lands back here with
      // ?mode=reset-password (see initRealData) and routes to the reset screen.
      goReset:(e)=>{
        this.prevent(e);
        if (!supa) { this.setState({authError:'Password reset is unavailable. Refresh and try again.'}); return; }
        const email = fieldVal('forgot-email').trim();
        if (!email) { this.setState({authError:'Enter your account email.'}); return; }
        this.setState({authBusy:true, authError:''});
        supa.auth.resetPasswordForEmail(email, { redirectTo: authCallbackUrl('reset-password') }).then(out=>{
          this.setState({authBusy:false});
          if (out.error) { this.setState({authError: out.error.message}); return; }
          this.flash('Reset link sent — check your email');
        });
      },
      // log a past show — archive search (debounced) + manual field setters
      setLogQuery:(e)=>{ this.setState({logQuery:e.target.value}); clearTimeout(this._logT); this._logT=setTimeout(()=>this.logSearch(), 250); },
      setLogArtist:(e)=>this.setState({logArtist:e.target.value}),
      setLogVenue:(e)=>this.setState({logVenue:e.target.value}),
      setLogCity:(e)=>this.setState({logCity:e.target.value}),
      setLogState:(e)=>this.setState({logState:e.target.value}),
      setLogDate:(e)=>this.setState({logDate:e.target.value}),
      addSelectedShows:()=>this.logAddSelected(),
      submitManualLog:()=>this.logSubmitManual(),
      rcYes:()=>this.rcConfirmAttended(),
      rcPick:(e)=>{ const files = Array.from(e.target.files || []); e.target.value = ''; this.rcAddFiles(files); },
      rcSetAlt:(e)=>{ const key = this.state.rcAltFor, v = e.target.value; this.setState(x=>({ rcPhotos: x.rcPhotos.map(p=>p.key === key ? { ...p, alt:v } : p) })); },
      rcClearRating:()=>{ this.setState({ rcRating:0 }); queueMicrotask(()=>document.getElementById('rc-star-1')?.focus()); },
      rcShare:()=>{ if (!rcOff) this.rcExport('share'); else if (!rcReady.length) this.flash('Add at least 1 photo to share.'); },
      rcSave:()=>{ if (!rcOff) this.rcExport('save'); else if (!rcReady.length) this.flash('Add at least 1 photo to share.'); },
      doReset:()=>{
        if (!supa) return;
        const pw = fieldVal('reset-password'), pw2 = fieldVal('reset-password-confirm');
        if (!pw || pw.length<8) { this.setState({authError:'Use at least 8 characters.'}); return; }
        if (pw !== pw2) { this.setState({authError:'Passwords do not match.'}); return; }
        this.setState({authBusy:true, authError:''});
        supa.auth.updateUser({ password: pw }).then(out=>{
          this.setState({authBusy:false});
          if (out.error) { this.setState({authError: out.error.message}); return; }
          this.flash('Password updated — log in');
          this.go('login');
        });
      },
      doVerify:()=>{
        if (!supa) { this.go('discover'); return; }
        this.setState({verifyMessage:'Checking...'});
        supa.auth.getSession().then(({data})=>{
          if (data && data.session) { this.setState({verifyMessage:''}); this.startActivation(); this.afterLogin(); this.flash('Email verified — finish setting up Drop'); }
          else this.setState({verifyMessage:'Not verified yet — click the link in your email first.'});
        });
      },
      resendVerify:(e)=>{
        this.prevent(e);
        if (!supa || !this.state.verifyEmail) return;
        this.setState({verifyMessage:'Sending...'});
        supa.auth.resend({
          type:'signup',
          email:this.state.verifyEmail,
          options:{ emailRedirectTo:signupCompletionUrl() }
        }).then(out=>{
          this.setState({ verifyMessage: out.error ? (out.error.message||'Could not resend — try again.') : 'Email resent — check your inbox.' });
        });
      },
      setVenueQuery:(e)=>this.setState({venueQuery:e.target.value}),
      artBulkFollow:()=>{ if(!this.state.authed){ this.openGate('Log in to follow artists'); return; } this.setArtistFollows(artFiltered, !artAllFollowed); this.flash(artAllFollowed?('Unfollowed all '+s.artGenre):('Following all '+s.artGenre)); },
      // ponytail: no image-perfect html-to-image lib — native share sheet
      // (text+URL) for "post to story", canvas render (below) for the actual
      // image download. Covers both asks without a screenshot dependency.
      wrappedShare:()=>{
        const text = 'My '+wr.badge+' on Drop — '+wr.shows+' shows, top artist '+wr.topArtist+'.';
        const url = typeof location!=='undefined' ? location.origin+location.pathname : '';
        if (typeof navigator!=='undefined' && navigator.share) { navigator.share({ title:'Drop Wrapped', text, url }).catch(()=>{}); return; }
        if (typeof navigator!=='undefined' && navigator.clipboard) { navigator.clipboard.writeText(text+' '+url).then(()=>this.flash('Wrapped card copied to share')).catch(()=>this.flash('Could not copy — try again')); return; }
        this.flash('Wrapped card copied to share');
      },
      wrappedDownload:()=>{
        try {
          const canvas = renderWrappedCard(wr);
          canvas.toBlob((blob)=>{
            if (!blob) { this.flash('Could not generate image'); return; }
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url; a.download = 'drop-wrapped-'+s.wrappedRange.replace(/\s+/g,'-').toLowerCase()+'.png';
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(()=>URL.revokeObjectURL(url), 4000);
            this.flash('Wrapped image downloaded');
          });
        } catch (e) { console.error('[app] wrapped image render failed:', e.message); this.flash('Could not generate image'); }
      },
      goArtist:(e)=>{ this.prevent(e); this.go('artist'); },
      goVenue:(e)=>{ this.prevent(e); this.go('venue'); },
      goMyShows:(e)=>{ this.prevent(e); this.go('myshows'); },
      // Real write only when opened from a real event's lineup (activeArtistId
      // set — see `lineup` above). Opened from the mock Browse/Pick Artists
      // catalog (no real id) — same local-only toggle as before, unchanged.
      artFollow:()=>{
        if(!this.state.authed){ this.openGate('Log in to follow artists'); return; }
        const aid = this.state.activeArtistId, uid = this.state.userId;
        this.setState(x=>({ following:{...x.following, [artName]: !x.following[artName]} }));
        this.flash(artFollowing?'Unfollowed '+artName:'Following '+artName);
        if (supa && uid && aid) {
          const p = artFollowing
            ? supa.from('artist_follows').delete().eq('user_id', uid).eq('artist_id', aid)
            : supa.from('artist_follows').insert({ user_id: uid, artist_id: aid });
          p.then(r=>{ if (r && r.error) { console.error('[app] artist_follows write failed:', r.error.message); this.setState(x=>({ following:{...x.following, [artName]: artFollowing} })); this.flash('Could not update your follow — try again'); } });
        }
      },
      // claim artist profile → artist_claims insert (RLS: user_id = own uid)
      goClaim:(e)=>{
        this.prevent(e);
        if(!this.state.authed){ this.openGate('Log in to claim your profile'); return; }
        this.startClaim();
      },
      claimPickListed:()=>this.setState({claimNotListed:false}),
      claimPickNotListed:()=>this.setState({claimNotListed:true}),
      setClaimNewName:(e)=>this.setState({claimNewName:e.target.value}),
      setClaimWebsite:(e)=>this.setState({claimWebsite:e.target.value}),
      setClaimSocial:(e)=>this.setState({claimSocial:e.target.value}),
      setClaimEmail:(e)=>this.setState({claimEmail:e.target.value}),
      claimNext:()=>{
        const st=this.state;
        if(st.claimStep===0 && st.claimNotListed && !st.claimNewName.trim()){ this.setState({claimError:'Enter an artist or project name.'}); return; }
        if(st.claimStep<2){ this.setState(x=>({claimStep:x.claimStep+1, claimError:''})); return; }
        if(!supa || !st.userId){ this.setState({claimError:'Log in to submit a claim.'}); return; }
        const evidence = ['Website: '+(st.claimWebsite.trim()||'—'), 'Social: '+(st.claimSocial.trim()||'—')].join('\n');
        const row = {
          user_id: st.userId,
          proposed_name: st.claimNotListed ? (st.claimNewName.trim()||null) : null,
          artist_id: st.claimNotListed ? null : st.claimArtistId,
          evidence, contact_email: st.claimEmail.trim() || null,
        };
        this.setState({claimBusy:true, claimError:''});
        supa.from('artist_claims').insert(row).then(({error})=>{
          this.setState({claimBusy:false});
          // Unique(artist_id,user_id) violation (Postgres 23505) or any
          // duplicate-claim error → treat as "already pending", not a hard
          // failure, and re-check the real status so the UI matches the DB.
          if (error && error.code==='23505') { this.setState({claimStatus:'pending', claimSubmitted:true}); return; }
          if (error) { this.setState({claimError: error.message||'Could not submit — try again.'}); return; }
          if (!st.claimNotListed && st.claimArtistId) this.loadClaimStatus(st.claimArtistId);
          this.setState({claimSubmitted:true});
          if(typeof window!=='undefined') window.scrollTo(0,0);
        });
      },
      claimBack:()=>{ const st=this.state; if(st.claimStep<=0){ this.setState({screen:'artist'}); if(typeof window!=='undefined') window.scrollTo(0,0); } else { this.setState(x=>({claimStep:x.claimStep-1})); } },
      claimDone:()=>{ this.setState({screen:'artist', claimSubmitted:false}); if(typeof window!=='undefined') window.scrollTo(0,0); },
      // owner-only edit-links modal → artists.merch_url/website_url update
      // (RLS restricts the update to rows where claimed_by = auth uid).
      openEditLinks:()=>{ this.setState({ editLinksOpen:true, editMerch:artMerchUrl, editWebsite:artWebsiteUrl }); },
      setEditMerch:(e)=>this.setState({editMerch:e.target.value}),
      setEditWebsite:(e)=>this.setState({editWebsite:e.target.value}),
      saveEditLinks:()=>{
        if (!supa || !this.state.activeArtistId) { this.setState({editLinksOpen:false}); return; }
        const id = this.state.activeArtistId, merch = this.state.editMerch.trim(), website = this.state.editWebsite.trim();
        supa.from('artists').update({ merch_url: merch||null, website_url: website||null }).eq('id', id).select('id').then(({data, error})=>{
          if (error) { this.flash('Could not save — '+error.message); return; }
          // An update that changed no row is not a save: only confirm a changed row.
          if (!data || !data.length) { this.flash('Could not save — you may not have access to edit this artist'); return; }
          this.setState(x=>({ editLinksOpen:false, activeArtistRow: x.activeArtistRow && x.activeArtistRow.id===id ? {...x.activeArtistRow, merch_url:merch||null, website_url:website||null} : x.activeArtistRow }));
          this.flash('Links updated');
        });
      },
      closeEditLinks:()=>this.setState({editLinksOpen:false}),
      // Real write always — venue_follows keys on (venue_name, city), which
      // both the real-event path and the Browse Venues mock catalog supply.
      venFollow:()=>{
        if(!this.state.authed){ this.openGate('Log in to follow venues'); return; }
        const uid = this.state.userId, city = this.state.venueCity || '';
        this.setState(x=>({ followingVenue:{...x.followingVenue, [venName]: !x.followingVenue[venName]} }));
        this.flash(venFollowing?'Unfollowed '+venName:'Following '+venName);
        if (supa && uid) {
          const p = venFollowing
            ? supa.from('venue_follows').delete().eq('user_id', uid).eq('venue_name', venName).eq('city', city)
            : supa.from('venue_follows').insert({ user_id: uid, venue_name: venName, city });
          p.then(r=>{ if (r && r.error) { console.error('[app] venue_follows write failed:', r.error.message); this.setState(x=>({ followingVenue:{...x.followingVenue, [venName]: venFollowing} })); this.flash('Could not update your follow — try again'); } });
        }
      },
      bulkIcs:()=>this.downloadIcs(myUpcoming.map(x=>x.raw)),
      onSearchFocus:()=>this.go('search'),
      onSearchKey:(e)=>{ if (e.key==='Enter') { e.preventDefault(); const q=e.target.value.trim(); if (q) this.setState({query:q}); this.go('search'); } },
      toggleCity:(e)=>{
        this.prevent(e);
        const opening = !this.state.cityOpen;
        this.setState({cityOpen:opening, menuOpen:false});
        queueMicrotask(()=>document.getElementById(opening ? 'city-filter' : 'city-toggle')?.focus());
      },
      cityEscape:(e)=>{
        if(e.key!=='Escape') return;
        this.prevent(e);
        this.setState({cityOpen:false, cityFilter:''});
        queueMicrotask(()=>document.getElementById('city-toggle')?.focus());
      },
      // City picker (design round 4) — filter/type + "Back to Denver"
      discPrev:(e)=>{ this.prevent(e); this.setState(st=>({discPage: Math.max(0, st.discPage-1)})); },
      discNext:(e)=>{ this.prevent(e); this.setState(st=>({discPage: st.discPage+1})); },
      viewList:()=>{ this.setState({ dview:'list' }); },
      viewMap:()=>{ this.setState({ dview:'map' }); },
      mapZoomIn:()=>this._mapView && this._mapView.zoom(1),
      mapZoomStep:()=>this._mapView && this._mapView.zoom(-1),
      mapZoomOut:()=>this._mapView && this._mapView.zoomOut(),
      mapRetry:()=>{ if (this._mapView) this._mapView.reset(); this._fitKey = null; this.setState({ mapErr:false }); if (this.state.eventsError) this.loadEvents(); },
      mapSkip:(e)=>{ this.prevent(e); const rail = document.getElementById('mp-rail'); (rail && rail.offsetParent ? rail : document.querySelector('.mp-sheet__handle'))?.focus(); },
      mapKey:(e)=>{ if (e.key === 'Escape') { e.preventDefault(); document.getElementById('mp-view-map')?.focus(); } },
      mapSheetToggle:()=>this.setState(x=>({ mapSheet: !(x.mapSheet && !x.mapSel), mapSel: null })),
      // Location is asked only on this click, never on load; the fix stays in the browser.
      mapNearMe:()=>{
        if (!navigator.geolocation) { this.setState({ mapGeo:'denied' }); return; }
        this.setState({ mapGeo:'pending' });
        navigator.geolocation.getCurrentPosition(
          (p)=>{ this.setState({ mapGeo:'active' }); if (this._mapView) this._mapView.centerOn(p.coords.longitude, p.coords.latitude, 12); },
          ()=>this.setState({ mapGeo:'denied' }), { timeout:10000, maximumAge:600000 });
      },
      mapPickCity:(e)=>{ this.prevent(e); this.setState({ cityOpen:true }); queueMicrotask(()=>document.getElementById('city-filter')?.focus()); },
      cityToDenver:(e)=>{ this.prevent(e); this.setState({city:'Denver, CO', cityOpen:false, cityFilter:''}); this.loadEvents(); },
      setCityFilter:(e)=>this.setState({cityFilter:e.target.value}),
      cityKey:(e)=>{ if(e.key==='Enter'){ if(e.preventDefault) e.preventDefault(); const qq=(this.state.cityFilter||'').trim().toLowerCase(); if(!qq) return; const m=this.CITIES.find(c=>c.label.toLowerCase()===qq) || this.CITIES.find(c=>c.label.toLowerCase().includes(qq)) || this.CITIES.find(c=>stateName(c.state).toLowerCase().includes(qq)); this.setState({city: m?m.label:this.state.cityFilter.trim(), cityOpen:false, cityFilter:''}); this.loadEvents(); queueMicrotask(()=>document.getElementById('city-toggle')?.focus()); } },
      // Search filter dropdowns (design round 4)
      toggleSDist:(e)=>{ this.prevent(e); this.setState(st=>({sDistOpen:!st.sDistOpen, searchGenreOpen:false, sCityOpen:false, sVenueOpen:false})); },
      toggleSearchGenre:(e)=>{ this.prevent(e); this.setState(st=>({searchGenreOpen:!st.searchGenreOpen, sDistOpen:false, sCityOpen:false, sVenueOpen:false})); },
      setSearchGenreFilter:(e)=>this.setState({searchGenreFilter:e.target.value}),
      searchGenreAll:()=>this.setState({sGenres:{}, searchGenreFilter:''}),
      toggleSCity:(e)=>{ this.prevent(e); this.setState(st=>({sCityOpen:!st.sCityOpen, searchGenreOpen:false, sDistOpen:false, sVenueOpen:false})); },
      setSCityFilter:(e)=>this.setState({sCityFilter:e.target.value}),
      sCityAll:()=>this.setState({sCity:'', sCityOpen:false, sCityFilter:''}),
      toggleSVenue:(e)=>{ this.prevent(e); this.setState(st=>({sVenueOpen:!st.sVenueOpen, searchGenreOpen:false, sDistOpen:false, sCityOpen:false})); },
      setSVenueFilter:(e)=>this.setState({sVenueFilter:e.target.value}),
      sVenueAll:()=>this.setState({sVenue:'', sVenueOpen:false, sVenueFilter:''}),
      toggleMenu:(e)=>{ this.prevent(e); this.setState(st=>({menuOpen:!st.menuOpen, cityOpen:false})); },
      toggleNav:(e)=>{ this.prevent(e); this.setState(st=>({navOpen:!st.navOpen, cityOpen:false, menuOpen:false})); },
      closeNav:(e)=>{ this.prevent(e); this.setState({navOpen:false}); },
      navGoDiscover:(e)=>{ this.prevent(e); this.go('discover'); },
      navGoVenues:(e)=>{ this.prevent(e); this.go('venues'); },
      navGoArtists:(e)=>{ this.prevent(e); this.go('artists'); },
      navGoLogin:(e)=>{ this.prevent(e); this.go('login'); },
      navGoSignup:(e)=>{ this.prevent(e); this.go('signup'); },
      // Real auth — reuses account.js's exact patterns: email/password via
      // signInWithPassword, username login via the login-with-username edge
      // function (exchanges for a real session via setSession).
      doLogin:()=>{
        if (!supa) { this.setState({authError:'Login is unavailable. Refresh and try again.'}); return; }
        const login = fieldVal('login-email').trim();
        const password = fieldVal('login-password');
        if (!login || !password) { this.setState({authError:'Enter your email or username and password.'}); return; }
        this.setState({authBusy:true, authError:''});
        const finish = (err)=>{
          this.setState({authBusy:false});
          if (err) { this.setState({authError: err.message || 'Could not log in.'}); return; }
          const ret = this.state.gateReturn;
          this.setState({gate:false, gateReturn:null, screen: ret||'discover'});
          if (typeof window!=='undefined') window.scrollTo(0,0);
          this.flash('Welcome back to Drop');
          this.afterLogin();
        };
        (async ()=>{
          try {
            if (!looksLikeEmail(login)) {
              const username = cleanUsername(login);
              const res = await supa.functions.invoke('login-with-username', { body: { username, password } });
              if (res.error || !res.data || !res.data.access_token || !res.data.refresh_token) throw new Error('Invalid username or password.');
              const sessionRes = await supa.auth.setSession({ access_token: res.data.access_token, refresh_token: res.data.refresh_token });
              if (sessionRes.error) throw sessionRes.error;
            } else {
              const out = await supa.auth.signInWithPassword({ email: login, password });
              if (out.error) throw out.error;
            }
            finish(null);
          } catch (e) { finish(e); }
        })();
      },
      doSignup:()=>{
        if (!supa) { this.setState({authError:'Signup is unavailable. Refresh and try again.'}); return; }
        const email = this.state.signupEmail.trim();
        const username = cleanUsername(this.state.username);
        const password = fieldVal('signup-password');
        const rawCreatorCode = fieldVal('signup-creator-code');
        const creatorCode = normalizeCreatorCode(rawCreatorCode);
        const dobValue = fieldVal('signup-dob');
        const consented = fieldChecked('signup-consent');
        if (!email || !password) { this.setState({authError:'Enter your email and password.'}); return; }
        if (!username) { this.setState({authError:'Pick a username.'}); return; }
        if (rawCreatorCode && !creatorCode) { this.setState({authError:'Creator codes use 4–24 letters or numbers.'}); return; }
        if (!dobValue) { this.setState({authError:'Enter your date of birth.'}); return; }
        const years = ageFromDob(dobValue);
        if (years == null || years < 13) { this.setState({authError:'You must be 13 or older to use Drop.'}); return; }
        if (!consented) { this.setState({authError:'Agree to the Terms and Privacy Policy to continue.'}); return; }
        clearPendingOAuthCompliance();
        if (creatorCode) saveCreatorCode(creatorCode);
        this.setState({authBusy:true, authError:''});
        const data = {
          username,
          birthdate:dobValue,
          legal_accepted:true,
          terms_version:SIGNUP_TERMS_VERSION,
          privacy_version:SIGNUP_PRIVACY_VERSION
        };
        const redirectTo = signupCompletionUrl();
        (async ()=>{
          try {
            try { localStorage.setItem(PENDING_SIGNUP_EMAIL_KEY, email.toLowerCase()); } catch (_) {}
            const out = await supa.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo, data } });
            if (out.error) throw out.error;
            this.setState({authBusy:false});
            if (!out.data.session) { this.setState({ verifyEmail: email, screen:'verify' }); return; }
            this.setState({gate:false, gateReturn:null});
            this.startActivation();
            this.afterLogin();
          } catch (e) { this.setState({authBusy:false, authError: e.message || 'Could not create your account.'}); }
        })();
      },
      oauthGoogle:()=>this.oauth('google'),
      oauthApple:()=>this.oauth('apple'),
      oauthFacebook:()=>this.oauth('facebook'),
      downloadApp:()=>{ if (typeof location !== 'undefined') location.href = appDownloadHref(); },
      setUsername:(e)=>this.setState({username: e.target.value, authError:''}),
      setSignupEmail:(e)=>this.setState({signupEmail: e.target.value, authError:''}),
      closeGate:()=>this.dismissGate(),
      cancelEventIntent:()=>this.cancelEventIntent(),
      retryEventIntent:()=>this.retryEventIntent(),
      confirmEventIntent:()=>this.confirmEventIntent(),
      goLoginFromGate:()=>this.setState({gate:false, gateReturn: this.state.screen, screen:'login'}),
      goSignupFromGate:()=>this.setState({gate:false, gateReturn:null, screen:'signup'}),
      aeGoing:()=>this.toggleRsvp(ae.id,'going'),
      aeInterested:()=>this.toggleRsvp(ae.id,'interested'),
      aeSave:()=>this.toggleSave(ae.id),
      tkMore:()=>this.setState(x=>({ tkAll:{ ...x.tkAll, [ae.id]: !(x.tkAll||{})[ae.id] } })),
      tkRetry:()=>{ this._tkRefocus = true; this.setState(x=>({ offers:{ ...x.offers, [ae.id]: undefined } })); this.syncOffers(true); },
      // Sellers sheet (phone): modal, focus on the selected row, Esc/Close return focus to the Sellers icon.
      tkOpenSheet:()=>{ this.setState({ tkSheet: ae.id }); queueMicrotask(()=>document.getElementById('tksrow-' + (tkSel && tkSel.id))?.focus()); },
      tkCloseSheet:()=>{ this.setState({ tkSheet: null }); queueMicrotask(()=>document.getElementById('tk-sellers')?.focus()); },
      tkSheetKey:(e)=>{
        if (e.key === 'Escape') { e.preventDefault(); this.setState({ tkSheet: null }); queueMicrotask(()=>document.getElementById('tk-sellers')?.focus()); return; }
        if (e.key !== 'Tab') return;
        const items = Array.from(e.currentTarget.querySelectorAll('button:not([tabindex="-1"]), a[href]'));
        e.preventDefault();
        const i = items.indexOf(document.activeElement);
        items[(i < 0 ? 0 : i + (e.shiftKey ? -1 : 1) + items.length) % items.length].focus();
      },
      // Buying from the sheet closes it; the link itself opens the seller.
      tkBuy:()=>{ if (this.state.tkSheet) this.setState({ tkSheet: null }); },
      aeShare:()=>this.shareEvent(ae.id),
      aeOpenVenue:(e)=>{ this.prevent(e); this.setState({screen:'venue', activeVenue:ae.venue, venueCity:ae.city||''}); if(typeof window!=='undefined') window.scrollTo(0,0); },
      aeCopyCode:()=>{ if (ae.presaleCode && navigator.clipboard) navigator.clipboard.writeText(ae.presaleCode).then(()=>this.flash('Presale code copied'), ()=>{}); },
      aeIcs:()=>this.downloadIcs([{ id:ae.id, title:ae.title, date:ae.date, end_date:ae.endDate, venue_name:ae.venue, city:ae.city }]),
      toggleDesc:()=>this.setState(st=>({descClamped:!st.descClamped})),
      requirePlan:()=>this.planForEvent(ae.id), // spec 03: plans live on the web now
      requireComment:()=>{ if(!this.state.authed) this.openGate('Log in to comment'); },

      // search handlers
      setQuery:(e)=>this.setState({query:e.target.value}),
      setPriceMin:(e)=>this.setState({priceMin: parseInt(e.target.value)}),
      setPriceMax:(e)=>this.setState({priceMax: parseInt(e.target.value)}),
      clearFilters:()=>this.setState({sGenres:{}, searchGenreOpen:false, searchGenreFilter:'', sCity:'', sVenue:'', sCityOpen:false, sVenueOpen:false, sCityFilter:'', sVenueFilter:'', sDistOpen:false, distance:'25', priceMin:0, priceMax:200, searchGeo:'idle'}),
      searchUseLocation:()=>{
        if (typeof navigator==='undefined' || !navigator.geolocation) { this.setState({searchGeo:'denied', cityOpen:true}); this.flash('Location unavailable — pick a city'); return; }
        this.setState({searchGeo:'pending'});
        navigator.geolocation.getCurrentPosition(
          ()=>{ this.setState({searchGeo:'active'}); this.flash('Using your current location'); },
          ()=>{ this.setState({searchGeo:'denied', cityOpen:true}); this.flash('Location blocked — pick a city instead'); },
          { timeout: 8000, maximumAge: 60000 }
        );
      },
      searchClearLocation:()=>this.setState({searchGeo:'idle'}),
      clearGenre:(e)=>{ this.prevent(e); this.setState({genre:null}); },

      // festival
      goFestival:(e)=>{ this.prevent(e); this.openFestival(ae.id); },
      retryFestival:()=>this.openFestival(this._festivalRequestedId),

      // wizard
      wizNext:()=>{ if(this.state.wizPhoneBusy || (this.state.wizStep===0 && this.state.wizPhoneRequired && !this.state.wizPhoneVerified)) return; if(this.state.wizStep===0){ this.clearPhoneVerificationState({wizStep:1}); return; } if(this.state.wizStep>=5){ this.saveWizardArtists(); this.setState({screen:'rsvpmoment'}); if(typeof window!=='undefined') window.scrollTo(0,0); } else { this.setState(x=>({wizStep:x.wizStep+1})); } },
      wizBack:()=>{ if(this.state.wizPhoneBusy) return; this.setState(x=>({wizStep: Math.max(0, x.wizStep-1)})); },
      wizSkip:()=>{ if(this.state.wizPhoneBusy || (this.state.wizStep===0 && this.state.wizPhoneRequired)) return; if(this.state.wizStep===0){ this.clearPhoneVerificationState({wizStep:1}); return; } if(this.state.wizStep>=5){ this.setState({screen:'rsvpmoment'}); if(typeof window!=='undefined') window.scrollTo(0,0); } else { this.setState(x=>({wizStep:x.wizStep+1})); } },
      setWizPhone:(e)=>this.setState({wizPhone:e.target.value, wizPhoneStatus:''}),
      setWizPhoneCode:(e)=>this.setState({wizPhoneCode:e.target.value.replace(/\D/g,'').slice(0,6), wizPhoneStatus:''}),
      wizPhoneSend:()=>this.sendPhoneCode(),
      wizPhoneVerify:()=>this.checkPhoneCode(),
      wizPhoneResend:()=>this.resendPhoneCode(),
      wizPhoneChange:()=>this.changePhoneNumber(),
      wizPhoneAccountSwitch:()=>this.state.wizPhoneStatus===PHONE_ALREADY_LINKED_MESSAGE
        ? this.switchPhoneAccount()
        : (this.logout(), this.go('home')),
      setWizArtQuery:(e)=>this.setState({wizArtQuery:e.target.value}),
      rmGoing:async()=>{ const ok=rmEv ? await this.writeRsvp(rmEv.id,'going') : true; this.finishActivation(); if(ok) this.flash(rmEv ? ('You\u2019re going to '+rmEv.title.split(' \u2014 ')[0]+' \u2014 welcome to Drop') : 'Welcome to Drop'); },
      rmSkip:()=>this.finishActivation(),
      toastPhoto:()=>this.flash('Photo uploaded'),
      toastLoc:()=>this.flash('Using your current location'),
      toastSc:()=>this.flash('SoundCloud connect — coming soon'),

      // profile / settings
      emailFeedback:()=>{
        const body = 'Which screen or task?\n\nWhat happened, or what would you improve?\n\nWhat did you expect?\n\nSent from the Drop website.';
        location.href = 'mailto:trydropapp@gmail.com?subject=' + encodeURIComponent('Drop feedback') + '&body=' + encodeURIComponent(body);
      },
      goProfile:(e)=>{ this.prevent(e); this.go('profile'); },
      goEditProfile:(e)=>{ this.prevent(e); this.go('editprofile'); },
      goSettings:(e)=>{ this.prevent(e); this.go('settings'); },
      connectTikTok:()=>this.connectTikTok(),
      goBlocked:(e)=>{ this.prevent(e); this.go('blocked'); },
      goDelete:(e)=>{ this.prevent(e); this.go('delete'); },
      deleteBack:(e)=>{ this.prevent(e); this.go(this.state.wizPhoneRequired?'activation':'settings'); },
      goNotifications:(e)=>{ this.prevent(e); this.go('notifications'); },
      saveProfile:()=>{
        if (supa && this.state.userId) {
          const uid = this.state.userId;
          // The form is filled from the loaded profile. If that load failed, every field is
          // blank, and saving would wipe the name, username, bio and city.
          if (!profileSrc || profileSrc.id !== uid) {
            this.loadProfile(uid);
            this.flash('Your profile is still loading. Try again in a moment.');
            return;
          }
          const name = fieldVal('edit-name').trim();
          const uname = cleanUsername(fieldVal('edit-username'));
          const bioEl = document.getElementById('edit-bio');
          const bio = bioEl ? bioEl.value.trim() : '';
          const cityState = fieldVal('edit-city').trim();
          const parts = cityState.split(',');
          const city = (parts[0]||'').trim(), state_ = (parts[1]||'').trim();
          const patch = { display_name: name || null, username: uname || null, bio };
          // City and state share one field that shows nothing when only the state is stored;
          // write them only when the user changed that field.
          if (cityState !== prof.cityState) { patch.city = city; patch.state = state_; }
          supa.from('profiles').update(patch).eq('id', uid).then(({error})=>{
            if (error) { this.flash('Could not save — ' + error.message); return; }
            this.loadProfile(uid);
            this.go('profile'); this.flash('Profile saved');
          });
          return;
        }
        this.go('profile'); this.flash('Profile saved');
      },
      toastWrapped:(e)=>{ this.prevent&&this.prevent(e); this.go('wrapped'); },
      markAllRead:()=>{ this.markAlertsRead(this.state.alertRows.filter(a=>!a.read).map(a=>a.id)); this.flash('All caught up'); },
      clearNotifs:()=>{ this.setState({notifCleared:true}); this.flash('Notifications hidden'); },
      toggleRecap:()=>this.toggleRecap(),
      doLogout:()=>{ this.logout(); this.go('home'); },
      setDeleteConfirm:(e)=>this.setState({deleteConfirm:e.target.value}),
      confirmDelete:async()=>{
        if (!supa || this.state.deleteBusy || this.state.deleteConfirm.trim().toUpperCase() !== 'DELETE') return;
        this.setState({deleteBusy:true, deleteStatus:''});
        try {
          const result = await supa.functions.invoke('delete-account', { body:{ confirm:'DELETE' } });
          if (result.error || !result.data || result.data.accepted !== true) {
            this.setState({deleteBusy:false, deleteStatus:'Unable to delete account. Please try again.'});
            return;
          }
          this.logout();
          this.setState({deleteBusy:false, deleteConfirm:'', deleteStatus:''});
          this.go('home');
          this.flash(result.data.completed === true ? 'Account deleted' : 'Account deletion accepted and still processing');
        } catch (_) {
          this.setState({deleteBusy:false, deleteStatus:'Unable to delete account. Please try again.'});
        }
      },
    };
  }
}

  // ---------------------------------------------------------------------
  // Boot: instantiate the design's Component, compile the markup once from
  // the inert <template>, and re-render into #app on every setState.
  // ---------------------------------------------------------------------
  function boot() {
    const tplEl = document.getElementById('dc-template');
    const container = document.getElementById('app');
    if (!tplEl || !container) {
      console.error('[app] missing #dc-template or #app in index.html');
      return;
    }
    const render = compileTemplate(tplEl.innerHTML);
    const instance = new Component({});
    let pending = false;
    let renderedScreen = instance.state.screen;
    let renderedAuthed = instance.state.authed;
    let renderedUserId = instance.state.userId;
    scheduleRender = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        const preserveAuthInputs = instance.state.screen === renderedScreen
          && instance.state.authed === renderedAuthed
          && instance.state.userId === renderedUserId;
        const kept = document.activeElement;
        // Scroll regions rebuilt by the render (crew chat) keep their place, or stay pinned to the end.
        const scrolls = Array.from(document.querySelectorAll('[data-keep-scroll]')).map((el) => [el.id, el.scrollTop, el.scrollHeight - el.scrollTop - el.clientHeight < 40]);
        mount(container, render, instance.renderVals(), preserveAuthInputs);
        scrolls.forEach(([id, top, end]) => { const el = document.getElementById(id); if (el) el.scrollTop = end ? el.scrollHeight : top; });
        instance.afterMount();
        // An element that survives the render (a map pin) keeps focus.
        if (kept && kept !== document.body && kept.isConnected && document.activeElement !== kept) kept.focus({ preventScroll:true });
        renderedScreen = instance.state.screen;
        renderedAuthed = instance.state.authed;
        renderedUserId = instance.state.userId;
        wireGenreRail();
      });
    };
    mount(container, render, instance.renderVals());
    instance.afterMount();
    wireGenreRail();

    // PHASE 1: real events + session check, run once after first mount.
    // A Supabase password-reset email lands back here with
    // ?mode=reset-password (detectSessionInUrl already consumed the token) —
    // route straight to the "choose a new password" screen instead of Home.
    instance.loadEvents();
    if (typeof location !== 'undefined') {
      captureNextTargetFromUrl();
      // A follow is written only after a sign-in made on this page; a link opened while already signed in just shows the page.
      if (supa && pendingNextTarget()) instance._hadSessionAtLoad = supa.auth.getSession().then(r=>!!(r && r.data && r.data.session), ()=>true);
      const incomingEventIntent = captureEventIntentFromUrl();
      if (incomingEventIntent) instance.primeEventIntent(incomingEventIntent);
      savePendingReferralFromUrl();
      var incomingCreatorCode = new URLSearchParams(location.search).get('creator');
      if (incomingCreatorCode) saveCreatorCode(incomingCreatorCode);
    }
    if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('mode') === 'reset-password') {
      instance.setState({ screen: 'reset' });
    }
    if (typeof location !== 'undefined') {
      // Public-site "Log in / Get started" links land here (?mode=login|signup)
      // now that the old static /account.html shell is retired. afterLogin()
      // hops an already-authed session past these to Discover.
      const mode = new URLSearchParams(location.search).get('mode');
      if (mode === 'login') instance.setState({ screen: 'login' });
      if (mode === 'signup') instance.setState({ screen: 'signup' });
      const claimId = new URLSearchParams(location.search).get('claim');
      if (claimId) instance.setState({ pendingClaimArtistId: claimId });
      // Public-site "suggest an event" deep link → the suggest screen once the
      // session settles (afterLogin below; writes there are auth-gated anyway).
      if (new URLSearchParams(location.search).get('suggest') === '1') instance.setState({ screen: 'suggest' });
      // Public event pages link festival schedules directly. `festival=1`
      // selects the next published festival; a UUID opens that exact edition.
      const festivalId = new URLSearchParams(location.search).get('festival');
      if (festivalId) instance.openFestival(festivalId === '1' ? null : festivalId);
    }
    if (supa) {
      supa.auth.onAuthStateChange((event) => {
        if (event === 'SIGNED_OUT') {
          if (instance._festivalWrites) instance._festivalWrites.clear();
          if (instance._rsvpWrites) instance._rsvpWrites.clear();
          instance._eventIntentRequest = null;
          instance._eventIntentConfirm = null;
          clearPendingOAuthCompliance();
          instance.clearPhoneVerificationState({
            authed:false, userId:null, userEmail:'', profile:null, stars:{}, festTab:'All', screen:'login',
            rsvp:{}, following:{}, followingVenue:{}, ...USER_DATA_RESET, eventIntentReady:false, eventIntentBusy:false,
            realShowsCount:null, realArtistsCount:null, myShowsRows:[], loggedShows:[], logSelected:{}, logResults:[]
          });
        } else if (event === 'SIGNED_IN' && signupCompletionRequested() && !instance._confirmingSignupEmail) {
          // Supabase warns against starting another auth call while its auth
          // callback lock is held. Resume on the next macrotask instead.
          window.setTimeout(() => instance.afterLogin(), 0);
        }
      });
      instance.confirmSignupEmail().then((handled) => {
        if (!handled) instance.afterLogin(); // checks for an existing/just-confirmed session
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
