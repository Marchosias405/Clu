/* global __PUBLIC_CONFIG__, window, document, history, location, URLSearchParams, fetch, AbortSignal */
(() => {
  "use strict";
  const config = __PUBLIC_CONFIG__;
  // Fragments never reach the hosting server. Remove all link credentials before
  // fetching, rendering account data, or allowing the user to navigate elsewhere.
  let fragment = new URLSearchParams(location.hash.slice(1));
  let token = fragment.get("access_token");
  let recoveryHash = fragment.get("recovery_hash");
  const isRecovery = fragment.get("type") === "recovery";
  const invalidLink = fragment.has("error") || new URLSearchParams(location.search).has("error");
  fragment = null; // Do not retain or store the recovery refresh token.
  history.replaceState(null, "", location.pathname);
  const form = document.getElementById("form");
  const startReset = document.getElementById("start-reset");
  const status = document.getElementById("status");
  const error = document.getElementById("error");
  const password = document.getElementById("password");
  const confirm = document.getElementById("confirm");
  const submit = document.getElementById("submit");
  const retrySignOut = document.getElementById("retry-signout");
  const title = document.getElementById("title");
  let busy = false;
  let passwordSaved = false;
  let signingOut = false;
  function unavailable() {
    token = null;
    recoveryHash = null;
    startReset.hidden = true;
    form.hidden = true;
    retrySignOut.hidden = true;
    password.value = confirm.value = "";
    status.textContent = "This reset link has expired or was already used. In Clu, choose Forgot password to request a new one.";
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
    status.textContent = "Choose a new password for your account.";
    form.hidden = false;
  }
  // Email gateways may visit links automatically. Redeem only after the reader continues.
  startReset.addEventListener("click", async () => {
    if (!recoveryHash || startReset.disabled) return;
    startReset.disabled = true;
    status.textContent = "Checking your reset link…";
    try {
      const response = await fetch(`${config.url}/auth/v1/verify`, {
        method: "POST", headers: { apikey: config.key, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "recovery", token_hash: recoveryHash }),
        credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer",
        redirect: "error", signal: AbortSignal.timeout(20000),
      });
      if (!recoveryHash) return;
      if (response.status === 429) {
        status.textContent = "Too many attempts. Wait a minute, then continue.";
        return;
      }
      if (response.status >= 500) throw new Error("Verification unavailable");
      if (!response.ok) { unavailable(); return; }
      const session = await response.json();
      if (!recoveryHash) return;
      if (typeof session.access_token !== "string" || !session.access_token) { unavailable(); return; }
      token = session.access_token;
      recoveryHash = null;
      startReset.hidden = true;
      showPasswordForm();
      password.focus();
    } catch {
      if (recoveryHash) status.textContent = "Could not check your reset link. Check your connection and continue again.";
    } finally {
      startReset.disabled = false;
    }
  });
  window.addEventListener("pagehide", () => {
    token = null;
    recoveryHash = null;
    password.value = confirm.value = "";
    form.hidden = retrySignOut.hidden = startReset.hidden = true;
  });
  window.addEventListener("pageshow", event => { if (event.persisted) unavailable(); });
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
        if (response.status === 401 || response.status === 403) { unavailable(); return; }
        const code = typeof body.code === "string" ? body.code : body.error_code;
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
  if (invalidLink || window.top !== window.self) { unavailable(); return; }
  if (recoveryHash && /^[A-Za-z0-9_-]{16,256}$/.test(recoveryHash) && !token) {
    status.textContent = "Continue when you’re ready to choose a new password.";
    startReset.hidden = false;
    return;
  }
  if (!token || !isRecovery) { unavailable(); return; }
  auth("user").then(response => {
    if (!token) return;
    if (!response.ok) { unavailable(); return; }
    showPasswordForm();
  }).catch(() => {
    token = null;
    status.textContent = "Could not check your reset link. Check your connection, then open the email link again. If it was already used, request a new one in the app.";
  });
})();
