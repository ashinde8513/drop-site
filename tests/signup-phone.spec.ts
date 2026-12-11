import { expect, test, type Page } from '@playwright/test';

const USER_ID = '11111111-1111-4111-8111-111111111111';

const FAKE_SUPABASE = String.raw`
(function () {
  var config = Object.assign({ session:false, complianceComplete:true, failCompliance:false, failCheck:false, failPhoneUnavailable:false, failDelete:false, pendingDelete:false, failEmailConfirmation:false, throwEmailConfirmation:false, failSignupReferral:false }, window.__dropFakeConfig || {});
  var listeners = [];
  var calls = [];
  var storedSession = false;
  try { storedSession = sessionStorage.getItem('__dropFakeSession') === '1'; } catch (_) {}
  function fakeUser() {
    return {
      id:'${USER_ID}', email:'founder@example.com',
      created_at:config.createdAt || new Date(Date.now() + 1000).toISOString()
    };
  }
  var session = (config.session || storedSession)
    ? { user:fakeUser() }
    : null;
  function result(data, error, count) { return { data:data, error:error || null, count:count == null ? 0 : count }; }
  function query() {
    var promise = Promise.resolve(result([], null, 0));
    var chain;
    chain = new Proxy({}, {
      get:function (_, key) {
        if (key === 'then') return promise.then.bind(promise);
        if (key === 'catch') return promise.catch.bind(promise);
        if (key === 'finally') return promise.finally.bind(promise);
        return function () { return chain; };
      }
    });
    return chain;
  }
  function emit(event) { listeners.slice().forEach(function (listener) { listener(event, session); }); }
  var client = {
    auth:{
      getSession:async function () { return { data:{ session:session }, error:null }; },
      onAuthStateChange:function (listener) {
        listeners.push(listener);
        return { data:{ subscription:{ unsubscribe:function () {} } } };
      },
      signOut:async function () { session = null; emit('SIGNED_OUT'); return { error:null }; },
      signInWithOAuth:async function (input) { calls.push({ kind:'oauth', input:input }); return { data:{ url:'https://oauth.example.test' }, error:null }; },
      signInWithPassword:async function () { return { data:{ session:session }, error:null }; },
      signUp:async function (input) { calls.push({ kind:'signUp', input:input }); return { data:{ session:session }, error:null }; },
      verifyOtp:async function (input) {
        calls.push({ kind:'verifyOtp', input:input });
        if (config.throwEmailConfirmation) throw new Error('Network unavailable');
        if (config.failEmailConfirmation) return { data:{ session:null }, error:{ message:'Token expired' } };
        session = { user:fakeUser() };
        emit('SIGNED_IN');
        return { data:{ session:session }, error:null };
      },
      setSession:async function () { return { data:{ session:session }, error:null }; },
      resend:async function () { return { data:{}, error:null }; },
      resetPasswordForEmail:async function () { return { data:{}, error:null }; },
      updateUser:async function () { return { data:{}, error:null }; }
    },
    functions:{
      invoke:async function (name, options) {
        calls.push({ kind:'function', name:name, body:options && options.body });
        if (name === 'delete-account') return config.failDelete
          ? result(null, { message:'Delete failed' })
          : result(config.pendingDelete ? { accepted:true, pending:true } : { accepted:true, completed:true });
        if (name !== 'verify-phone') return result({ ok:true });
        if (options.body.action === 'send') return config.failPhoneUnavailableAtSend
          ? result({ error:'phone_unavailable' })
          : result({ ok:true });
        if (config.failPhoneUnavailable) return result({ error:'phone_unavailable' });
        if (config.failCheckRateLimited) return result({ error:'rate_limited' });
        if (!config.failCheck) {
          config.phoneVerified = true;
          config.complianceComplete = true;
        }
        return config.failCheck
          ? result({ error:'invalid_code' })
          : result({ verified:true });
      }
    },
    rpc:async function (name, args) {
      calls.push({ kind:'rpc', name:name, args:args || null });
      if (name === 'complete_signup_profile') {
        if (config.failCompliance) return result(null, { message:'Could not complete signup' });
        config.complianceComplete = true;
        return result(true);
      }
      if (name === 'signup_compliance_status') {
        var status = { user_id:'${USER_ID}', complete:config.complianceComplete };
        if (typeof config.profileComplete === 'boolean') status.profile_complete = config.profileComplete;
        if (typeof config.phoneVerified === 'boolean') status.phone_verified = config.phoneVerified;
        if (typeof config.phoneRequirementSatisfied === 'boolean') status.phone_requirement_satisfied = config.phoneRequirementSatisfied;
        if (typeof config.phoneEnforcementEnabled === 'boolean') status.phone_enforcement_enabled = config.phoneEnforcementEnabled;
        return result(status);
      }
      if (name === 'bind_invite_signup') return result(config.bindInviteResult || 'recorded');
      if (name === 'record_signup_referral') return config.failSignupReferral
        ? result(null, { message:'Referral RPC unavailable' })
        : result('recorded');
      return result(null);
    },
    from:function () { return query(); }
  };
  window.__dropFake = {
    calls:calls,
    config:config,
    setSession:function (enabled) {
      session = enabled ? { user:fakeUser() } : null;
      try { sessionStorage.setItem('__dropFakeSession', enabled ? '1' : '0'); } catch (_) {}
    },
    emit:emit
  };
  window.supabase = { createClient:function () { return client; } };
})();
`;

async function installFakeSupabase(page: Page, config: Record<string, unknown> = {}) {
  await page.addInitScript((value) => { (window as any).__dropFakeConfig = value; }, config);
  await page.addInitScript((disabled) => {
    if (disabled) (window as any).__DROP_SIGNUP_REFERRAL_RPC_ENABLED__ = false;
  }, config.signupReferralRpcEnabled === false);
  await page.route('**/vendor/supabase.js', (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: FAKE_SUPABASE,
  }));
  await page.route('https://trydropapp.com/consent.js', (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: '',
  }));
  await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({
    status: 200,
    contentType: 'text/css',
    body: '',
  }));
  await page.route('**/rest/v1/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'content-range': '*/0' },
    body: '[]',
  }));
}

async function openPhoneActivation(page: Page) {
  await page.goto('/app/index.html?mode=signup-complete');
  await expect(page.getByRole('heading', { name: 'Verify your phone' })).toBeVisible();
}

async function openRequiredPhone(page: Page) {
  await installFakeSupabase(page, {
    session:true,
    complianceComplete:true,
    profileComplete:true,
    phoneVerified:false,
    phoneEnforcementEnabled:false,
  });
  await page.goto('/app/index.html');
  await expect(page.getByRole('heading', { name:'Verify your phone' })).toBeVisible();
}

test.describe('phone signup behavior', () => {
  test('signup requests best-effort same-browser attribution without durable auth metadata', async ({ page }) => {
    const ref = '22222222-2222-4222-8222-222222222222';
    const target = '33333333-3333-4333-8333-333333333333';
    await installFakeSupabase(page, { session:false });
    const inv = '44444444-4444-4444-8444-444444444444';
    await page.goto(`/app/index.html?mode=signup&ref=${ref}&src=event_share&kind=event&target=${target}&inv=${inv}`);
    await page.getByPlaceholder('username').fill('attributed');
    await page.locator('#signup-email').fill('attributed@example.com');
    await page.locator('#signup-dob').fill('1995-04-12');
    await page.locator('#signup-password').fill('correct-horse-battery-staple');
    await page.locator('#signup-consent').evaluate((element: HTMLInputElement) => {
      element.checked = true;
      element.dispatchEvent(new Event('change', { bubbles:true }));
    });
    await page.getByRole('button', { name:/Create account/i }).click();

    const signup = await page.evaluate(() => (window as any).__dropFake.calls.find((call: any) => call.kind === 'signUp'));
    expect(signup.input.options.data).not.toHaveProperty('referred_by');
    expect(signup.input.options.data).not.toHaveProperty('referral_source');
    expect(signup.input.options.data).not.toHaveProperty('referral_kind');
    expect(signup.input.options.data).not.toHaveProperty('referral_target');
    const callback = new URL(signup.input.options.emailRedirectTo);
    expect(Object.fromEntries(callback.searchParams)).toMatchObject({
      mode:'signup-complete', ref, src:'event_share', kind:'event', target, inv,
    });
  });

  test('switched-off referral capability preserves eligible first touch without calling its RPC', async ({ page }) => {
    const referral = {
      ref:'22222222-2222-4222-8222-222222222222', source:'friend_invite',
      kind:'signup', target:null, capturedAt:Date.now(),
    };
    await page.addInitScript((value) => localStorage.setItem('drop.pendingReferral', JSON.stringify(value)), referral);
    await installFakeSupabase(page, {
      signupReferralRpcEnabled:false,
      session:true,
      complianceComplete:true,
      createdAt:new Date(referral.capturedAt + 1000).toISOString(),
    });
    await page.goto('/app/index.html');
    await expect.poll(() => page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.name === 'signup_compliance_status')
    )).toBe(true);
    expect(await page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.name === 'record_signup_referral')
    )).toBe(false);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('drop.pendingReferral') || 'null')))
      .toMatchObject(referral);
  });

  test('enabled referral capability persists first touch through the authenticated RPC', async ({ page }) => {
    const referral = {
      ref:'22222222-2222-4222-8222-222222222222', source:'friend_invite',
      kind:'signup', target:null, capturedAt:Date.now(),
    };
    await page.addInitScript((value) => localStorage.setItem('drop.pendingReferral', JSON.stringify(value)), referral);
    await installFakeSupabase(page, {
      session:true,
      complianceComplete:true,
      createdAt:new Date(referral.capturedAt + 1000).toISOString(),
      signupReferralRpcEnabled:true,
    });
    await page.goto('/app/index.html');
    await expect.poll(() => page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.name === 'record_signup_referral')
    )).toBe(true);
    const call = await page.evaluate(() =>
      (window as any).__dropFake.calls.find((item: any) => item.name === 'record_signup_referral')
    );
    expect(call.args).toEqual({
      p_referrer:referral.ref, p_kind:'signup', p_target:null, p_source:'friend_invite',
    });
    expect(await page.evaluate(() => localStorage.getItem('drop.pendingReferral'))).toBeNull();
  });

  test('enabled referral capability preserves first touch when its RPC fails', async ({ page }) => {
    const referral = {
      ref:'22222222-2222-4222-8222-222222222222', source:'friend_invite',
      kind:'signup', target:null, capturedAt:Date.now(),
    };
    await page.addInitScript((value) => localStorage.setItem('drop.pendingReferral', JSON.stringify(value)), referral);
    await installFakeSupabase(page, {
      session:true,
      complianceComplete:true,
      createdAt:new Date(referral.capturedAt + 1000).toISOString(),
      signupReferralRpcEnabled:true,
      failSignupReferral:true,
    });
    await page.goto('/app/index.html');
    await expect.poll(() => page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.name === 'record_signup_referral')
    )).toBe(true);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('drop.pendingReferral') || 'null')))
      .toMatchObject(referral);
  });

  test('an invite link binds its invite first and keeps the plain referral as the fallback', async ({ page }) => {
    const ref = '22222222-2222-4222-8222-222222222222';
    const inv = '44444444-4444-4444-8444-444444444444';
    await installFakeSupabase(page, { session:false });
    await page.goto(`/app/index.html?mode=signup&ref=${ref}&src=friend_invite&kind=signup&inv=${inv.toUpperCase()}`);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('drop.pendingReferral') || 'null')?.inviteId)).toBe(inv);

    for (const [bindInviteResult, expected] of [
      ['recorded', [['bind_invite_signup', { p_invite:inv }]]],
      ['ineligible', [['bind_invite_signup', { p_invite:inv }], ['record_signup_referral', { p_referrer:ref, p_kind:'signup', p_target:null, p_source:'friend_invite' }]]],
    ] as const) {
      const referral = { ref, source:'friend_invite', kind:'signup', target:null, inviteId:inv, capturedAt:Date.now() };
      const fresh = await page.context().newPage();
      await fresh.addInitScript((value) => localStorage.setItem('drop.pendingReferral', JSON.stringify(value)), referral);
      await installFakeSupabase(fresh, {
        session:true, complianceComplete:true, signupReferralRpcEnabled:true, bindInviteResult,
        createdAt:new Date(referral.capturedAt + 1000).toISOString(),
      });
      await fresh.goto('/app/index.html');
      await expect.poll(() => fresh.evaluate(() => localStorage.getItem('drop.pendingReferral'))).toBeNull();
      expect(await fresh.evaluate(() => (window as any).__dropFake.calls
        .filter((call: any) => call.name === 'bind_invite_signup' || call.name === 'record_signup_referral')
        .map((call: any) => [call.name, call.args]))).toEqual(expected);
      await fresh.close();
    }
  });

  test('switched-off referral capability never binds an invite', async ({ page }) => {
    const referral = {
      ref:'22222222-2222-4222-8222-222222222222', source:'friend_invite', kind:'signup', target:null,
      inviteId:'44444444-4444-4444-8444-444444444444', capturedAt:Date.now(),
    };
    await page.addInitScript((value) => localStorage.setItem('drop.pendingReferral', JSON.stringify(value)), referral);
    await installFakeSupabase(page, {
      signupReferralRpcEnabled:false,
      session:true, complianceComplete:true, createdAt:new Date(referral.capturedAt + 1000).toISOString(),
    });
    await page.goto('/app/index.html');
    await expect.poll(() => page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.name === 'signup_compliance_status')
    )).toBe(true);
    expect(await page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.name === 'bind_invite_signup' || call.name === 'record_signup_referral')
    )).toBe(false);
  });

  test('an account created before the invite open is never credited as a signup referral', async ({ page }) => {
    const referral = {
      ref:'22222222-2222-4222-8222-222222222222', source:'friend_invite',
      kind:'signup', target:null, capturedAt:Date.now(),
    };
    await page.addInitScript((value) => localStorage.setItem('drop.pendingReferral', JSON.stringify(value)), referral);
    await installFakeSupabase(page, {
      session:true,
      complianceComplete:true,
      createdAt:new Date(referral.capturedAt - 1000).toISOString(),
      signupReferralRpcEnabled:true,
    });
    await page.goto('/app/index.html');
    await expect.poll(() => page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.name === 'signup_compliance_status')
    )).toBe(true);
    expect(await page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.name === 'record_signup_referral')
    )).toBe(false);
    expect(await page.evaluate(() => localStorage.getItem('drop.pendingReferral'))).toBeNull();
  });

  test('fresh-browser email confirmation fails closed without referral credit', async ({ page }) => {
    const ref = '22222222-2222-4222-8222-222222222222';
    await installFakeSupabase(page, {
      session:false,
      complianceComplete:true,
      createdAt:new Date(Date.now() - 60_000).toISOString(),
      signupReferralRpcEnabled:true,
    });
    await page.goto(`/app/index.html?mode=signup-complete&token_hash=fresh-browser-token&type=email&ref=${ref}&src=friend_invite&kind=signup`);

    await expect.poll(() => page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.kind === 'verifyOtp')
    )).toBe(true);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('drop.pendingReferral'))).toBeNull();
    expect(await page.evaluate(() =>
      (window as any).__dropFake.calls.some((call: any) => call.name === 'record_signup_referral')
    )).toBe(false);
  });

  test('browser referral storage keeps valid first touch and replaces only an expired touch', async ({ page }) => {
    const a = '22222222-2222-4222-8222-222222222222';
    const b = '33333333-3333-4333-8333-333333333333';
    await installFakeSupabase(page, { session:false });
    await page.goto(`/app/index.html?mode=signup&ref=${a}&src=friend_invite&kind=signup`);
    const readRef = () => page.evaluate(() => JSON.parse(localStorage.getItem('drop.pendingReferral') || 'null')?.ref);
    expect(await readRef()).toBe(a);

    await page.goto(`/app/index.html?mode=signup&ref=${b}&src=invite_screen&kind=signup`);
    expect(await readRef()).toBe(a);
    await page.goto('/app/index.html?mode=signup&ref=invalid&src=invite_screen&kind=signup');
    expect(await readRef()).toBe(a);

    await page.evaluate((value) => localStorage.setItem('drop.pendingReferral', JSON.stringify({
      ref:value, source:'friend_invite', kind:'signup', target:null,
      capturedAt:Date.now() - 24 * 60 * 60 * 1000 - 1,
    })), a);
    await page.goto(`/app/index.html?mode=signup&ref=${b}&src=invite_screen&kind=signup`);
    expect(await readRef()).toBe(b);
  });

  test('password signup rejects under-13 and accepts an exact 13th birthday', async ({ page }) => {
    await installFakeSupabase(page, { session:false });
    await page.goto('/app/index.html?mode=signup');

    const birthday = (yearsAgo: number) => {
      const date = new Date();
      date.setUTCFullYear(date.getUTCFullYear() - yearsAgo);
      return date.toISOString().slice(0, 10);
    };
    const fillSignup = async (birthdate: string) => {
      await page.getByPlaceholder('username').fill('thirteenplus');
      await page.locator('#signup-email').fill('thirteen@example.com');
      await page.locator('#signup-dob').fill(birthdate);
      await page.locator('#signup-password').fill('correct-horse-battery-staple');
      await page.locator('#signup-consent').evaluate((element: HTMLInputElement) => {
        element.checked = true;
        element.dispatchEvent(new Event('change', { bubbles:true }));
      });
    };

    await fillSignup(birthday(12));
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByText('You must be 13 or older to use Drop.')).toBeVisible();
    expect(await page.evaluate(() => (window as any).__dropFake.calls.filter((call: any) => call.kind === 'signUp'))).toEqual([]);

    await fillSignup(birthday(13));
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Verify your email' })).toBeVisible();
    const signup = await page.evaluate(() => (window as any).__dropFake.calls.find((call: any) => call.kind === 'signUp'));
    expect(signup.input.options.data.birthdate).toBe(birthday(13));
  });

  test('token-hash confirmation creates a session without a PKCE verifier', async ({ page }) => {
    await installFakeSupabase(page, { session:false });
    // This browser started the signup (the fake account's email), so the link keeps it signed in.
    await page.addInitScript(() => { localStorage.setItem('drop.pendingSignupEmail', 'founder@example.com'); });
    await page.goto('/app/index.html?mode=signup-complete&token_hash=email-token-hash&type=email&safe=1');

    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toBeVisible();
    expect(await page.evaluate(() => (window as any).__dropFake.calls.find((call: any) => call.kind === 'verifyOtp')?.input)).toEqual({
      token_hash:'email-token-hash',
      type:'email',
    });
    const url = new URL(page.url());
    expect(url.searchParams.get('safe')).toBe('1');
    expect(url.searchParams.has('mode')).toBe(false);
    expect(url.searchParams.has('token_hash')).toBe(false);
    expect(url.searchParams.has('type')).toBe(false);
    const complianceCalls = await page.evaluate(() => (window as any).__dropFake.calls.filter((call: any) => call.name === 'signup_compliance_status'));
    expect(complianceCalls).toHaveLength(1);
  });

  test('a confirmation link opened in a browser that did not start the signup confirms the email but stays signed out', async ({ page }) => {
    // Someone can send out the link for an account they control; the opener must not end up inside it.
    await installFakeSupabase(page, { session:false });
    await page.addInitScript(() => { localStorage.setItem('drop.pendingSignupEmail', 'someone-else@example.com'); });
    await page.goto('/app/index.html?mode=signup-complete&token_hash=planted-token&type=email');

    await expect(page.getByText('Email confirmed. Log in to finish setting up your account.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__dropFake.calls.some((call: any) => call.kind === 'verifyOtp'))).toBe(true);
    expect(await page.evaluate(() => (window as any).__dropFake.calls.filter((call: any) => call.name === 'signup_compliance_status'))).toHaveLength(0);
    expect(page.url()).not.toContain('token_hash');
    expect(await page.evaluate(() => localStorage.getItem('drop.pendingSignupEmail'))).toBe('someone-else@example.com');
  });

  test('on a phone, a confirmation link for a signup started elsewhere offers Open Drop; desktop does not', async ({ page }) => {
    // Native app signups get the same email: on a phone, hand the person back to the app.
    await installFakeSupabase(page, { session:false });
    await page.goto('/app/index.html?mode=signup-complete&token_hash=app-signup-token&type=email');

    await expect(page.getByText('Email confirmed. Log in to finish setting up your account.')).toBeVisible();
    const openApp = page.locator('#confirm-open-app');
    if (test.info().project.name === 'mobile-safari') {
      await expect(openApp).toBeVisible();
      // verify-email is on the app's external-link allowlist (externalRoute.ts); its "I've confirmed" opens login.
      await expect(openApp).toHaveAttribute('href', 'drop://verify-email');
    } else {
      await expect(openApp).toHaveCount(0);
    }
    // Still signed out: the link never carries a session into the app or this browser.
    expect(await page.evaluate(() => (window as any).__dropFake.calls.filter((call: any) => call.name === 'signup_compliance_status'))).toHaveLength(0);
  });

  test('invalid token-hash confirmation fails closed and scrubs the URL', async ({ page }) => {
    await installFakeSupabase(page, { session:false, failEmailConfirmation:true });
    await page.goto('/app/index.html?mode=signup-complete&token_hash=expired-token&type=email&safe=1');

    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
    await expect(page.getByText('That confirmation link is invalid or expired. Request a new email and try again.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toHaveCount(0);
    const url = new URL(page.url());
    expect(url.searchParams.get('safe')).toBe('1');
    expect(url.searchParams.has('mode')).toBe(false);
    expect(url.searchParams.has('token_hash')).toBe(false);
    expect(url.searchParams.has('type')).toBe(false);
  });

  test('signup callback rejects other OTP types without calling Supabase', async ({ page }) => {
    await installFakeSupabase(page, { session:false });
    await page.goto('/app/index.html?mode=signup-complete&token_hash=recovery-token&type=recovery');

    await expect(page.getByText('That confirmation link is invalid or expired. Request a new email and try again.')).toBeVisible();
    expect(await page.evaluate(() => (window as any).__dropFake.calls.filter((call: any) => call.kind === 'verifyOtp'))).toEqual([]);
    expect(page.url()).not.toContain('token_hash');
  });

  test('signup callback handles a rejected OTP request and scrubs the URL', async ({ page }) => {
    await installFakeSupabase(page, { session:false, throwEmailConfirmation:true });
    await page.goto('/app/index.html?mode=signup-complete&token_hash=network-token&type=email&safe=1');

    await expect(page.getByText('That confirmation link is invalid or expired. Request a new email and try again.')).toBeVisible();
    expect(await page.evaluate(() => (window as any).__dropFake.calls.filter((call: any) => call.kind === 'verifyOtp'))).toHaveLength(1);
    const url = new URL(page.url());
    expect(url.searchParams.get('safe')).toBe('1');
    expect(url.searchParams.has('mode')).toBe(false);
    expect(url.searchParams.has('token_hash')).toBe(false);
    expect(url.searchParams.has('type')).toBe(false);
  });

  test('signup callback rejects oversized token hashes without calling Supabase', async ({ page }) => {
    await installFakeSupabase(page, { session:false });
    await page.goto('/app/index.html?mode=signup-complete&token_hash=' + 'a'.repeat(513) + '&type=email');

    await expect(page.getByText('That confirmation link is invalid or expired. Request a new email and try again.')).toBeVisible();
    expect(await page.evaluate(() => (window as any).__dropFake.calls.filter((call: any) => call.kind === 'verifyOtp'))).toEqual([]);
    expect(page.url()).not.toContain('token_hash');
  });

  test('authenticated signup completion is one-shot and preserves unrelated URL params', async ({ page }) => {
    await installFakeSupabase(page, { session:true });
    await page.goto('/app/index.html?mode=signup-complete&safe=1&code=query-secret#access_token=hash-secret&keep=yes');

    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toBeVisible();
    const url = new URL(page.url());
    expect(url.searchParams.get('safe')).toBe('1');
    expect(url.searchParams.has('mode')).toBe(false);
    expect(url.searchParams.has('code')).toBe(false);
    expect(new URLSearchParams(url.hash.slice(1)).get('keep')).toBe('yes');
    expect(url.hash).not.toContain('access_token');

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toHaveCount(0);
    await expect(page.getByText('Pick your night')).toBeVisible();
  });

  test('manual signup-complete URL without a session fails closed to signup', async ({ page }) => {
    await installFakeSupabase(page, { session:false });
    await page.goto('/app/index.html?mode=signup-complete&safe=1');

    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
    await expect(page.getByText('Sign up or use the verified link from your email to finish account setup.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toHaveCount(0);
    const url = new URL(page.url());
    expect(url.searchParams.get('safe')).toBe('1');
    expect(url.searchParams.has('mode')).toBe(false);
  });

  test('login-origin OAuth cannot open Discover for an incomplete new identity', async ({ page }) => {
    await installFakeSupabase(page, { session:true, complianceComplete:false });
    await page.goto('/app/index.html');

    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
    await expect(page.getByText('Finish account setup through Get started before logging in.')).toBeVisible();
    await expect(page.getByText('Pick your night')).toHaveCount(0);

    await page.evaluate(() => {
      sessionStorage.setItem('drop.signup.oauth-compliance', JSON.stringify({
        birthdate:'1995-04-12', termsVersion:'2026-07-18', privacyVersion:'2026-08-11'
      }));
      (window as any).__dropFake.setSession(true);
      history.pushState({}, '', '?mode=signup-complete');
      (window as any).__dropFake.emit('SIGNED_IN');
    });
    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toBeVisible();
    const rpcNames = await page.evaluate(() => (window as any).__dropFake.calls
      .filter((call: any) => call.kind === 'rpc').map((call: any) => call.name));
    expect(rpcNames).toContain('complete_signup_profile');
    expect(rpcNames.filter((name: string) => name === 'signup_compliance_status').length).toBeGreaterThanOrEqual(2);
  });

  test('signup OAuth requires DOB and consent, then completes the sanctioned RPC', async ({ page }) => {
    await installFakeSupabase(page, { session:false });
    await page.goto('/app/index.html?mode=signup');

    await page.getByRole('button', { name: 'Facebook' }).click();
    await expect(page.getByText('Enter your date of birth.')).toBeVisible();
    await page.locator('#signup-dob').fill('1995-04-12');
    await page.getByRole('button', { name: 'Facebook' }).click();
    await expect(page.getByText('Agree to the Terms and Privacy Policy to continue.')).toBeVisible();
    await page.locator('#signup-dob').fill('1995-04-12');
    await page.locator('#signup-consent').evaluate((element: HTMLInputElement) => {
      element.checked = true;
      element.dispatchEvent(new Event('change', { bubbles:true }));
    });
    await expect(page.locator('#signup-consent')).toBeChecked();
    await page.getByRole('button', { name: 'Facebook' }).click();

    const oauth = await page.evaluate(() => (window as any).__dropFake.calls.find((call: any) => call.kind === 'oauth'));
    expect(oauth.input.provider).toBe('facebook');
    expect(oauth.input.options.redirectTo).toContain('?mode=signup-complete');
    expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('drop.signup.oauth-compliance') || 'null'))).toEqual({
      birthdate:'1995-04-12',
      termsVersion:'2026-07-18',
      privacyVersion:'2026-08-11',
    });

    await page.evaluate(() => (window as any).__dropFake.setSession(true));
    await page.goto('/app/index.html?mode=signup-complete');
    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toBeVisible();
    const complianceCall = await page.evaluate(() => (window as any).__dropFake.calls.find((call: any) => call.name === 'complete_signup_profile'));
    expect(complianceCall.args).toEqual({
      p_birthdate:'1995-04-12',
      p_terms_version:'2026-07-18',
      p_privacy_version:'2026-08-11',
    });
    expect(await page.evaluate(() => sessionStorage.getItem('drop.signup.oauth-compliance'))).toBeNull();
  });

  test('OAuth compliance completion failure signs out and fails closed', async ({ page }) => {
    await installFakeSupabase(page, { session:true, failCompliance:true });
    await page.addInitScript(() => sessionStorage.setItem('drop.signup.oauth-compliance', JSON.stringify({
      birthdate:'1995-04-12',
      termsVersion:'2026-07-18',
      privacyVersion:'2026-08-11',
    })));
    await page.goto('/app/index.html?mode=signup-complete');

    await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
    await expect(page.getByText('Could not finish account setup. Please try signing up again.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem('drop.signup.oauth-compliance'))).toBeNull();
  });

  test('explicit phone-required attestation blocks Discover without a skip', async ({ page }) => {
    await openRequiredPhone(page);

    await expect(page.getByText('Required to activate this account and keep one verified identity per person.')).toBeVisible();
    await expect(page.getByRole('button', { name:'Skip' })).toHaveCount(0);
    await expect(page.getByRole('button', { name:'Continue' })).toHaveCount(0);
    await expect(page.getByRole('button', { name:'Use a different account' })).toBeVisible();
    await expect(page.getByRole('button', { name:'Delete this account' })).toBeVisible();
    await expect(page.getByText('Pick your night')).toHaveCount(0);
  });

  test('server phone exemption (reviewer / internal QA) opens Discover without phone proof', async ({ page }) => {
    await installFakeSupabase(page, {
      session:true, complianceComplete:true, profileComplete:true, phoneVerified:false, phoneRequirementSatisfied:true,
    });
    await page.goto('/app/index.html');

    await expect(page.getByText('Pick your night')).toBeVisible();
    await expect(page.getByRole('heading', { name:'Verify your phone' })).toHaveCount(0);
  });

  test('password recovery remains reachable before required phone proof', async ({ page }) => {
    await installFakeSupabase(page, {
      session:true, complianceComplete:true, profileComplete:true, phoneVerified:false,
    });
    await page.goto('/app/index.html?mode=reset-password');

    await expect(page.getByRole('heading', { name:'Choose a new password' })).toBeVisible();
    await expect(page.getByRole('heading', { name:'Verify your phone' })).toHaveCount(0);
  });

  test('required phone proof unlocks Discover only after server attestation refresh', async ({ page }) => {
    await openRequiredPhone(page);
    await page.locator('#wiz-phone').fill('(303) 555-0100');
    await page.getByRole('button', { name:'Text me a code' }).click();
    await page.locator('#wiz-phone-code').fill('123456');
    await page.getByRole('button', { name:'Verify phone' }).click();

    await expect(page.getByText('Pick your night')).toBeVisible();
    await expect(page.getByRole('heading', { name:'Verify your phone' })).toHaveCount(0);
    const statusCalls = await page.evaluate(() => (window as any).__dropFake.calls
      .filter((call: any) => call.name === 'signup_compliance_status'));
    expect(statusCalls.length).toBeGreaterThanOrEqual(3);
  });

  test('post-OTP duplicate phone result names the conflict without identifying the account', async ({ page }) => {
    await installFakeSupabase(page, {
      session:true, complianceComplete:true, profileComplete:true,
      phoneVerified:false, failPhoneUnavailable:true,
    });
    await page.goto('/app/index.html');
    await page.locator('#wiz-phone').fill('3035550100');
    await page.getByRole('button', { name:'Text me a code' }).click();
    await page.locator('#wiz-phone-code').fill('123456');
    await page.getByRole('button', { name:'Verify phone' }).click();

    await expect(page.getByRole('status')).toContainText('This phone number is already linked to another Drop account. Sign in to that account to continue.');
    await expect(page.getByRole('button', { name:'Sign in to that account' })).toBeVisible();
    await expect(page.getByRole('status')).not.toContainText('founder@example.com');
    await page.getByRole('button', { name:'Sign in to that account' }).click();
    await expect(page.getByRole('heading', { name:'Welcome back' })).toBeVisible();
  });

  // PV-1: a refused code check can lock for up to a day; sends recover in minutes.
  test('rate-limited code check says to request a new code or try tomorrow', async ({ page }) => {
    await installFakeSupabase(page, {
      session:true, complianceComplete:true, profileComplete:true,
      phoneVerified:false, failCheckRateLimited:true,
    });
    await page.goto('/app/index.html');
    await page.locator('#wiz-phone').fill('3035550100');
    await page.getByRole('button', { name:'Text me a code' }).click();
    await page.locator('#wiz-phone-code').fill('123456');
    await page.getByRole('button', { name:'Verify phone' }).click();

    await expect(page.getByRole('status')).toContainText('Too many tries. Request a new code or try again tomorrow.');
    await expect(page.getByRole('status')).not.toContainText('rate_limited');
  });

  test('pre-OTP phone_unavailable remains generic', async ({ page }) => {
    await installFakeSupabase(page, {
      session:true, complianceComplete:true, profileComplete:true,
      phoneVerified:false, failPhoneUnavailableAtSend:true,
    });
    await page.goto('/app/index.html');
    await page.locator('#wiz-phone').fill('3035550100');
    await page.getByRole('button', { name:'Text me a code' }).click();

    await expect(page.getByRole('status')).toContainText('That phone number can’t be used for this account.');
    await expect(page.getByRole('status')).not.toContainText('another Drop account');
  });

  test('required phone screen keeps real account deletion reachable', async ({ page }) => {
    await openRequiredPhone(page);
    await page.getByRole('button', { name:'Delete this account' }).click();
    await expect(page.getByRole('heading', { name:'Delete account' })).toBeVisible();
    await expect(page.getByText('Back to phone verification')).toBeVisible();
    await page.getByPlaceholder('DELETE').fill('DELETE');
    await page.getByRole('button', { name:'Permanently delete my account' }).click();

    await expect(page.getByRole('button', { name:/Get started/ }).first()).toBeVisible();
    const deletion = await page.evaluate(() => (window as any).__dropFake.calls
      .find((call: any) => call.name === 'delete-account'));
    expect(deletion.body).toEqual({ confirm:'DELETE' });
  });

  test('pending account deletion is reported as processing, not completed', async ({ page }) => {
    await installFakeSupabase(page, {
      session:true, complianceComplete:true, profileComplete:true, phoneVerified:false,
      pendingDelete:true,
    });
    await page.goto('/app/index.html');
    await page.getByRole('button', { name:'Delete this account' }).click();
    await page.getByPlaceholder('DELETE').fill('DELETE');
    await page.getByRole('button', { name:'Permanently delete my account' }).click();
    await expect(page.getByText('Account deletion accepted and still processing')).toBeVisible();
    await expect(page.getByText('Account deleted')).toHaveCount(0);
  });

  test('phone remains skippable and send/check success removes raw values', async ({ page }) => {
    await installFakeSupabase(page, { session:true });
    await openPhoneActivation(page);

    await page.locator('#wiz-phone').fill('(303) 555-0100');
    await page.getByRole('button', { name: 'Text me a code' }).click();
    await expect(page.getByText('Enter the 6-digit code sent to +13035550100.')).toBeVisible();
    await page.getByRole('button', { name: 'Skip' }).click();
    await expect(page.getByRole('heading', { name: 'Add a profile photo' })).toBeVisible();
    await page.getByRole('button', { name: 'Back' }).click();
    await expect(page.locator('#wiz-phone')).toHaveValue('');
    await expect(page.locator('#wiz-phone-code')).toHaveCount(0);

    await page.locator('#wiz-phone').fill('(303) 555-0100');
    await page.getByRole('button', { name: 'Text me a code' }).click();
    await page.locator('#wiz-phone-code').fill('123456');
    await page.getByRole('button', { name: 'Verify phone' }).click();

    await expect(page.getByText('Phone verified')).toBeVisible();
    await expect(page.locator('#wiz-phone')).toHaveCount(0);
    await expect(page.locator('#wiz-phone-code')).toHaveCount(0);
    const calls = await page.evaluate(() => (window as any).__dropFake.calls.filter((call: any) => call.name === 'verify-phone'));
    expect(calls.map((call: any) => call.body)).toEqual([
      { action:'send', phone:'+13035550100' },
      { action:'send', phone:'+13035550100' },
      { action:'check', phone:'+13035550100', code:'123456' },
    ]);
  });

  test('mapped verification failure is safe and logout/new activation clears pending values', async ({ page }) => {
    await installFakeSupabase(page, { session:true, failCheck:true });
    await openPhoneActivation(page);
    await page.locator('#wiz-phone').fill('3035550100');
    await page.getByRole('button', { name: 'Text me a code' }).click();
    await page.locator('#wiz-phone-code').fill('654321');
    await page.getByRole('button', { name: 'Verify phone' }).click();
    await expect(page.getByRole('status')).toContainText('That code is invalid or expired.');

    await page.getByRole('button', { name: 'Skip' }).click();
    for (let step = 0; step < 5; step += 1) await page.getByRole('button', { name: /Continue|Finish/ }).click();
    await page.getByRole('button', { name: 'Maybe later — take me to Discover' }).click();
    const mobileMenu = page.getByRole('button', { name: 'Menu' });
    if (await mobileMenu.isVisible()) await mobileMenu.click();
    else await page.locator('.wn__avatar').click();
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page.getByRole('button', { name: /Get started/ }).first()).toBeVisible();

    await page.evaluate(() => {
      (window as any).__dropFake.config.failCheck = false;
      (window as any).__dropFake.setSession(true);
      history.pushState({}, '', '?mode=signup-complete');
      (window as any).__dropFake.emit('SIGNED_IN');
    });
    await expect(page.getByRole('heading', { name: 'Verify your phone' })).toBeVisible();
    await expect(page.locator('#wiz-phone')).toHaveValue('');
    await expect(page.locator('#wiz-phone-code')).toHaveCount(0);
  });
});
