// The Auth service validates the email link before redirecting here. This page
// never exchanges a code, creates a session, or changes an account. Plain text
// is intentional: hosted Supabase does not serve HTML without a custom domain.
export function handleEmailVerified(request: Request): Response {
  const headers = {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { ...headers, Allow: "GET, HEAD" } });
  }
  const params = new URL(request.url).searchParams;
  // A used link and an expired link can both produce otp_expired. This public
  // callback cannot look up the account or prove its status from a query string.
  // Some mobile browsers display a text response without wrapping long lines.
  const guidance = [
    "Return to Clu and sign in with your\nemail and password.",
    "Already signed in to this account?\nYou're all set.",
    "If Clu asks you to verify again,\ntap Resend Verification Email\nand open the newest link.",
  ];
  if (params.get("error_code") === "otp_expired") {
    guidance.unshift(
      "Your email may already be confirmed.",
      "This one-time link was already used\nor has expired.",
    );
  } else if (params.has("error") || params.has("error_code") || params.has("error_description")) {
    guidance.unshift("This link didn't confirm your email.");
  }
  // Do not reflect codes, email addresses, provider errors or redirect URLs.
  return new Response(request.method === "HEAD" ? null : `Clu\nEmail confirmation\n\n${guidance.join("\n\n")}\n`, { status: 200, headers });
}
