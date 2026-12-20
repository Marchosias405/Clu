/* global __PUBLIC_CONFIG__ */
(() => {
  "use strict";
  const config = __PUBLIC_CONFIG__;
  // Fragments never reach the hosting server. Remove all link credentials before
  // fetching, rendering account data, or allowing the user to navigate elsewhere.
  let fragment = new URLSearchParams(location.hash.slice(1));
  let token = fragment.get("access_token");
  let recoveryHash = fragment.get("recovery_hash");
  const isRecovery = fragment.get("type") === "recovery";
  const invalidLink = [fragment, new URLSearchParams(location.search)].some(params =>
    params.has("error") || params.has("error_code") || params.has("error_description")
  ) || (fragment.has("recovery_hash") && (!recoveryHash || fragment.has("access_token")))
    || (fragment.has("access_token") && !token) || (isRecovery && !token && !recoveryHash);
  fragment = null; // Do not retain or store the recovery refresh token.
  history.replaceState(null, "", location.pathname);
  const form = document.getElementById("form");
  const verifyForm = document.getElementById("verify-form");
  const codeFields = document.getElementById("code-fields");
  const email = document.getElementById("email");
  const resetCode = document.getElementById("reset-code");
  const startReset = document.getElementById("start-reset");
  const authenticatorForm = document.getElementById("authenticator-form");
  const device = document.getElementById("device");
  const authenticatorCode = document.getElementById("authenticator-code");
  const authenticatorError = document.getElementById("authenticator-error");
  const verifyAuthenticator = document.getElementById("verify-authenticator");
  const status = document.getElementById("status");
  const resetAlert = document.getElementById("reset-alert");
  const error = document.getElementById("error");
  const password = document.getElementById("password");
  const confirm = document.getElementById("confirm");
  const submit = document.getElementById("submit");
  const retrySignOut = document.getElementById("retry-signout");
  const title = document.getElementById("title");
  let busy = false;
  let passwordSaved = false;
  let signingOut = false;
  let pageActive = true;
  let accountId = null;
  function clearAuthenticator() {
    accountId = null;
    authenticatorForm.hidden = true;
    device.replaceChildren();
    authenticatorCode.value = authenticatorError.textContent = "";
  }
  function showCodeEntry() {
    clearAuthenticator();
    token = null;
    recoveryHash = null;
    form.hidden = true;
    retrySignOut.hidden = true;
    password.value = confirm.value = "";
    resetCode.value = error.textContent = "";
    verifyForm.hidden = codeFields.hidden = false;
    email.disabled = resetCode.disabled = false;
    startReset.textContent = "Verify code";
    status.textContent = "Enter your Clu email and the code from your latest reset email. Codes expire and can only be used once.";
  }
  function unavailable(kind = "link") {
    showCodeEntry();
    resetAlert.textContent = `This reset ${kind} is invalid, expired, or already used. Choose “Forgot password” in Clu to request a new code.`;
    resetAlert.hidden = false;
    resetAlert.focus();
    resetAlert.scrollIntoView({ block: "nearest" });
  }
  async function auth(path, options = {}) {
    return fetch(`${config.url}/auth/v1/${path}`, {
      ...options,
      headers: { apikey: config.key, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
      redirect: "error", signal: AbortSignal.timeout(20000),
    });
  }
  async function finishSignOut() {
    if (!token || !passwordSaved || signingOut) return;
    signingOut = true;
    retrySignOut.disabled = true;
    status.textContent = "Signing out of this reset session…";
    let retired = false;
    try {
      const response = await auth("logout?scope=global", { method: "POST" });
      retired = response.ok;
      if (response.status === 401 || response.status === 403) {
        const body = await response.json().catch(() => ({}));
        retired = body.error_code === "session_not_found" || body.code === "session_not_found";
      }
    } catch { /* A sign-out with a lost response can be retried safely. */ }
    signingOut = false;
    if (!token) return;
    if (retired) {
      token = null;
      retrySignOut.hidden = true;
      title.textContent = "Password updated";
      status.textContent = "Return to Clu on your phone and sign in with your new password. You can close this page.";
    } else {
      status.textContent = "Your password was saved. Keep this page open and retry sign-out.";
      retrySignOut.hidden = false;
      retrySignOut.disabled = false;
    }
  }
  retrySignOut.addEventListener("click", finishSignOut);
  function showPasswordForm() {
    clearAuthenticator();
    verifyForm.hidden = true;
    email.value = resetCode.value = "";
    status.textContent = "Choose a new password for your account.";
    form.hidden = false;
    password.focus();
  }
  // Read the current factors from Auth for both emailed codes and legacy links.
  // Supabase enforces AAL2 on password updates for accounts with verified MFA.
  async function checkFactors() {
    verifyForm.hidden = true;
    email.value = resetCode.value = "";
    try {
      const response = await auth("user");
      if (!token) return;
      if (response.status === 401 || response.status === 403) { unavailable(); return; }
      if (!response.ok) throw new Error();
      const user = await response.json();
      if (!token) return;
      if (!user.id || (user.factors != null && !Array.isArray(user.factors))) throw new Error();
      const verified = (user.factors ?? []).filter(factor => factor.status === "verified");
      if (!verified.length) { showPasswordForm(); return; }
      const authenticators = verified.filter(factor => factor.factor_type === "totp");
      if (!authenticators.length) {
        token = null;
        status.textContent = "This account needs another verification method. Contact support@joinclu.app for help.";
        return;
      }
      accountId = user.id;
      authenticators.forEach((factor, index) => {
        const option = document.createElement("option");
        option.value = factor.id;
        option.textContent = factor.friendly_name || `Authenticator ${index + 1}`;
        device.append(option);
      });
      document.getElementById("device-choice").hidden = authenticators.length === 1;
      status.textContent = "Open your authenticator app and enter the current six-digit code for Clu.";
      authenticatorForm.hidden = false;
      authenticatorCode.focus();
    } catch {
      if (!token) return;
      // A network failure here must not consume the email code a second time.
      status.textContent = "We couldn’t check your account. Check your connection and try again.";
      codeFields.hidden = email.disabled = resetCode.disabled = true;
      startReset.textContent = "Retry account check";
      verifyForm.hidden = false;
    }
  }
  authenticatorForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!token || !accountId || authenticatorForm.hidden || verifyAuthenticator.disabled) return;
    const code = authenticatorCode.value.trim();
    if (!/^\d{6}$/.test(code)) { authenticatorError.textContent = "Enter six digits."; return; }
    const path = `factors/${encodeURIComponent(device.value)}`;
    authenticatorError.textContent = authenticatorCode.value = "";
    verifyAuthenticator.disabled = authenticatorCode.disabled = device.disabled = true;
    try {
      const challenge = await auth(`${path}/challenge`, { method: "POST", body: "{}" });
      let response = challenge;
      if (challenge.ok) {
        const { id } = await challenge.json();
        if (!token) return;
        if (!id) throw new Error();
        response = await auth(`${path}/verify`, {
          method: "POST", body: JSON.stringify({ challenge_id: id, code }),
        });
      }
      if (!token) return;
      if (response.status === 401 || response.status === 403) { unavailable(); return; }
      if (response.status === 429) {
        authenticatorError.textContent = "Too many attempts. Wait a minute, then try a new code.";
        return;
      }
      if (!response.ok) {
        if (challenge.ok && response.status === 422) {
          authenticatorError.textContent = "That code didn’t work. Try the next code from your authenticator app.";
          return;
        }
        throw new Error();
      }
      const session = await response.json();
      if (!token) return;
      if (session.user?.id !== accountId || typeof session.access_token !== "string" || !session.access_token) throw new Error();
      token = session.access_token;
      showPasswordForm();
    } catch {
      if (token) authenticatorError.textContent = "Couldn’t verify your code. Check your connection and try again.";
    } finally {
      verifyAuthenticator.disabled = authenticatorCode.disabled = device.disabled = false;
      if (!authenticatorForm.hidden) authenticatorCode.focus();
    }
  });
  // Email gateways may visit links automatically. Redeem only after the reader continues.
  verifyForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!pageActive || verifyForm.hidden || startReset.disabled) return;
    const proof = recoveryHash ? { token_hash: recoveryHash } : { email: email.value.trim().toLowerCase(), token: resetCode.value.trim() };
    startReset.disabled = true;
    resetAlert.hidden = true;
    status.textContent = "Checking your password reset request…";
    try {
      if (token) { await checkFactors(); return; }
      const response = await fetch(`${config.url}/auth/v1/verify`, {
        method: "POST", headers: { apikey: config.key, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "recovery", ...proof }),
        credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
        redirect: "error", signal: AbortSignal.timeout(20000),
      });
      if (!pageActive) return;
      if (response.status === 429) {
        status.textContent = "Too many attempts. Wait a minute, then continue.";
        return;
      }
      if (response.status >= 500) throw new Error("Verification unavailable");
      if (!response.ok) {
        const reason = await response.json().catch(() => ({}));
        if (!pageActive) return;
        if (reason.code === "otp_expired" || reason.error_code === "otp_expired"
            || [400, 401, 403, 422].includes(response.status)) {
          unavailable(recoveryHash ? "link" : "code");
          return;
        }
        throw new Error("Verification unavailable");
      }
      const session = await response.json();
      if (!pageActive) return;
      if (typeof session.access_token !== "string" || !session.access_token) throw new Error("Missing reset session");
      token = session.access_token;
      recoveryHash = null;
      await checkFactors();
    } catch {
      if (pageActive) status.textContent = "We couldn’t confirm your reset request. Check your connection and try again.";
    } finally {
      startReset.disabled = false;
    }
  });
  window.addEventListener("pagehide", () => {
    pageActive = false;
    clearAuthenticator();
    token = null;
    recoveryHash = null;
    password.value = confirm.value = "";
    email.value = resetCode.value = "";
    form.hidden = retrySignOut.hidden = verifyForm.hidden = true;
  });
  window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
  // Some mail apps reuse the open reset tab; a new fragment alone does not reload the page.
  window.addEventListener("hashchange", () => { if (location.hash) location.reload(); });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !token || passwordSaved || form.hidden) return;
    error.textContent = "";
    if (password.value.length < 8 || password.value.length > 128) {
      error.textContent = "Use a password with 8 to 128 characters."; password.focus(); return;
    }
    if (password.value !== confirm.value) {
      error.textContent = "The passwords do not match."; confirm.focus(); return;
    }
    busy = true; submit.disabled = password.disabled = confirm.disabled = true;
    submit.textContent = "Saving…";
    try {
      const response = await auth("user", { method: "PUT", body: JSON.stringify({ password: password.value }) });
      if (!token) return;
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        if (!token) return;
        const code = typeof body.code === "string" ? body.code : body.error_code;
        if (code === "insufficient_aal") {
          // Enrollment may have changed since the account check.
          form.hidden = true;
          password.value = confirm.value = "";
          await checkFactors();
          return;
        }
        if (response.status === 401 || response.status === 403) { unavailable(); return; }
        error.textContent = code === "same_password"
          ? "Choose a different password. If you already saved this one, return to the app and sign in."
          : code === "weak_password"
            ? "Choose a stronger password and try again."
            : response.status === 429
              ? "Too many attempts. Please wait before trying again."
              : "Could not save your password. Try again, or request a new reset link in the app.";
        return;
      }
      passwordSaved = true;
      password.value = confirm.value = "";
      form.hidden = true;
      title.textContent = "Password saved";
      document.getElementById("help").hidden = true;
      await finishSignOut();
    } catch {
      error.textContent = "We could not confirm the change. Check your connection and retry, or try your new password in the app.";
    } finally {
      busy = false; submit.disabled = password.disabled = confirm.disabled = false;
      submit.textContent = "Save new password";
    }
  });
  if (window.top !== window.self) { status.textContent = "Open the reset page in your browser."; return; }
  if (invalidLink) { unavailable(); return; }
  if (recoveryHash && /^[A-Za-z0-9_-]{16,256}$/.test(recoveryHash) && !token) {
    status.textContent = "Continue when you’re ready to choose a new password.";
    verifyForm.hidden = false;
    return;
  }
  if (!token && !recoveryHash) { showCodeEntry(); return; }
  if (!token || !isRecovery) { unavailable(); return; }
  void checkFactors();
})();
