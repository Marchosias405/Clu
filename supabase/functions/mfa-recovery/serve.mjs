/* global Deno */
import { handleMfaRecoveryRequest } from './worker.mjs';

Deno.serve(request => handleMfaRecoveryRequest(request, {
  backend: Deno.env.get('SUPABASE_URL'),
  publicKey: Deno.env.get('SUPABASE_ANON_KEY'),
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  mailKey: Deno.env.get('RESEND_API_KEY'),
}, fetch));
