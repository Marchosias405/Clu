# Handling older Clu accounts and request chats

Ask the student to contact support@joinclu.app from their account. Keep evidence and IDs in the private support record. Never ask for passwords, verification codes or reset links. An email address or a matching pair of students alone is insufficient proof.

Both procedures require the database owner. They grant no API access and run only for the case being reviewed. Before a hosted change, follow the [database guard](backend-setup.md#installing-the-scope-guard-on-a-hosted-database) and [hosted change requirements](../AGENTS.md). Review affected rows privately, record prior values and recovery steps, and get approval for the specific project and case. The owner can run the indicated function in a transaction and roll back if any check fails. Never disable a guard or retry by editing tables directly.

## Two confirmed SFU logins share a mailbox

For a student whose older email/password login lost eligibility because both addresses normalize to the same SFU mailbox, verify control of **both** accounts independently. Confirm which login the owner will keep verified and that the other will lose student access. A claim transfer cannot merge accounts or transfer a points balance.

1. Confirm the current and chosen profile IDs, the existing login-based membership and the original welcome receipt. Check both logins are active, confirmed and eligible. A different mailbox, disputed ownership or a missing receipt needs further review.
2. After approval, the owner invokes `account_private.reconcile_sfu_login_claim(current_profile_id, keep_profile_id)` once. [Review the exact checks and effects](../supabase/migrations/20261214091001_private_sfu_mailbox_verification.sql).
3. Verify only the chosen profile holds the membership and badge. Check both wallets and their history are unchanged, no referral paid out, and the chosen account has no pending signup referral. Both accounts’ old verification challenges are cleared. After commit, have the owner refresh both sessions. If the wrong login was selected, pause and review the recorded state before any further change.

## An expired request chat stopped accepting replies

For an open request first use **Requests → request details** to open the conversation. Older introductions before an offer left no reliable marker. A closed request can still qualify when the direct conversation is active.

1. Identify the original post by title and date. Verify the introduction, participants and time using trusted records or independent confirmation by both participants. Confirm the actual deployment time of `20261207072715` on this project from release records. The migration filename alone cannot establish the cutoff. Stop if either time or the introduction is uncertain.
2. Confirm the original request was open at introduction, has since lapsed, and connects this exact poster and helper. Check that both members are active, no block exists and moderation has not removed the post.
3. After approval, the owner invokes `messaging_private.restore_legacy_request_chat(conversation_id, request_id, helper_id, introduced_at, policy_started_at)` with UUIDs and timezone-qualified times. [Review the exact checks and effects](../supabase/migrations/20261214091004_recover_legacy_request_chats.sql).
4. Check only the reviewed conversation gained the request marker. The request remains closed, no assignment is created, and points and profile privacy remain unchanged. After commit ask the participants to reopen Messages. Document the result. Leave unrelated DMs restricted.
