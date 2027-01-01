export type LegalDocumentId = 'privacy' | 'terms';
export type LegalSection = {
  title: string;
  paragraphs: readonly string[];
  shortcut?: string;
  contact?: 'privacy' | 'support';
  complaints?: boolean;
};
export type LegalDocument = {
  title: string;
  introduction: string;
  sections: readonly LegalSection[];
};

// Review versions, not effective dates or records of acceptance.
export const LEGAL_DRAFT_VERSION = '2026-12-26';
export const LEGAL_DRAFT_DATE = 'December 26, 2026';
export const LEGAL_DRAFT_NOTICE = 'For testing only. The operator details and retention schedule still need review before launch.';

export const supportEmail = 'support@joinclu.app';
export const privacyGuides = [
  { label: 'BC privacy complaint guide', url: 'https://www.oipc.bc.ca/for-the-public/how-do-i-make-a-complaint/' },
  { label: 'BC records review guide', url: 'https://www.oipc.bc.ca/for-the-public/how-do-i-request-a-review/' },
] as const;
const mailbox = process.env.EXPO_PUBLIC_PRIVACY_EMAIL?.trim();
// Keep the published support route available when a dedicated privacy inbox is not configured.
const mailboxPattern = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
export const privacyEmail = mailbox && mailboxPattern.test(mailbox) ? mailbox : supportEmail;

export const legalDocuments: Record<LegalDocumentId, LegalDocument> = {
  privacy: {
    title: 'Privacy Policy',
    introduction: 'Clu is an independent student project. This draft covers the Preview app and web pilot. Even with a hidden profile, posting, offering help and messaging can reveal your name.',
    sections: [
      { title: 'Before you share', paragraphs: [
        'Request locations are visible to students who can open the post. Use a public landmark. Keep addresses and door codes out of posts.',
        'A major, points total or story can identify you even when your name is hidden.',
        'People can save what they see. Changing a setting or deleting your account cannot recall someone else’s copy.',
      ] },
      { title: 'Privacy questions and requests', shortcut: 'Contact', contact: 'privacy', paragraphs: [
        'Write to the Clu developer about access, corrections, withdrawing consent or a complaint, even after deleting your account.',
        'Include the feature, approximate date and what you want us to check. We may verify your identity first.',
        'Never send passwords, sign-in codes, authenticator keys or deletion receipts. If writing for someone else, explain your authority.',
      ] },
      { title: 'Sign-in and recovery', paragraphs: [
        'We use your sign-in email and account identifiers to connect you to your profile. Supabase handles passwords and sign-in sessions.',
        'Google or Discord can share an identifier, email, name and picture when you sign in. Matching confirmed emails can lead to the same Clu account.',
        'To verify student status, confirm an @sfu.ca sign-in email or verify a separate SFU address. We use verification records for badges, access and points.',
        'Two-step verification is optional. We use authenticator records, code checks and attempt limits to protect access.',
        'A backup email must differ from your login addresses. A separate verified SFU inbox may qualify if you have no other backup.',
        'We compare protected address fingerprints and use the address you enter to send recovery codes. Temporary recovery access lasts up to eight hours.',
      ] },
      { title: 'Your profile and classmates', shortcut: 'Visibility', paragraphs: [
        'We use your name, major, year, interests, campus if provided and chosen photo to display your profile. Social links are optional.',
        'Your optional bio appears on your full profile. Admins can review it even when your profile is hidden. Clear it in Edit profile to remove it.',
        'Profile → Edit profile controls class discovery. After you turn sharing on and save, it stays on for at least four hours.',
        'When sharing is off, your course card shows only your major and year under “Classmate”. Use the privacy contact for urgent concerns during the wait.',
        'We use the courses and terms you add to match classmates. Eligible classmates may still see each other between terms.',
        'A classmate without full access may see your major, year and interests when you share your profile.',
        'Full classmate profiles require SFU verification by the viewer and sharing by both students. Only share social links you want others to follow.',
      ] },
      { title: 'Points and the leaderboard', paragraphs: [
        'We keep point balances, transfers, reservations and invite records to track jobs, award bonuses and prevent repeat claims.',
        'The top 50 leaderboard entries show rank, total points and major to signed-in students. The default label is Anonymous User.',
        'Requests → Leaderboard → Privacy controls your name separately. Show my name reveals it even with a hidden profile.',
        'Choose Keep my identity private to hide your name and close your card. It won’t change class discovery.',
        'If you show your name and share your profile, verified students who share theirs can see more details and message you.',
        'The public iOS counter shows a total of verified Production accounts. It excludes pilot accounts and does not list students.',
      ] },
      { title: 'Requests, offers and ratings', paragraphs: [
        'Eligible signed-in students see the task, locations, points, dates and staffing status, plus the poster’s name, major, year and reliability.',
        'Offering shows the poster your note, name, major, year and reliability even if your profile is hidden.',
        'Students who can see a request can check whether the poster verified an SFU email. The email stays private.',
        'When the offer screen tells you it shares your SFU status, the poster can see that status for the offer. No badge means the status is unavailable.',
        'We keep offers, assignments and outcomes to manage holds, transfers and disputes.',
        'New ratings count right away. The other person sees your score. The number beside the average counts distinct raters.',
      ] },
      { title: 'Reviews and conversations', paragraphs: [
        'Course reviews hide your name. Your current major appears on older reviews too. Optional grades can show beside your review and in summaries.',
        'We keep authorship so you can manage reviews and moderators can investigate reports.',
        'Students can message about a request without SFU verification. Sending a direct message can reveal both participants’ names to each other.',
        'We store messages and read status. Chats are not end-to-end encrypted. Each helper chats separately with the poster. The same pair may reuse an earlier conversation.',
      ] },
      { title: 'Reports and administrator access', paragraphs: [
        'Assigned admins can inspect your profile even when you hide it from other students. They see shared links, verification status, warnings and suspensions.',
        'The profile review screen excludes your sign-in email, private social links and messages.',
        'Reporting shares the report and relevant evidence, including reported message content, with authorized reviewers. We keep decisions and appeals to handle disputes.',
        'Affected students can see the reason for a decision. Details may suggest who reported it. Do not assume complete anonymity.',
      ] },
      { title: 'Your phone and browser', paragraphs: [
        'The app saves session data on your device. Android can save unfinished requests, including typed locations. Sign out on shared devices.',
        'Clu uses locations you type. The request form does not track GPS. Choosing a profile photo shares that image.',
        'Optional Android push alerts use a device token, alert ID and general notice. A lock screen can reveal activity. Turning off push keeps your bell inbox.',
      ] },
      { title: 'Services and safeguards', paragraphs: [
        'Supabase hosts accounts, data and photos. Resend delivers email. Expo hosts the web pilot and recovery pages. Expo and Google Firebase deliver Android alerts.',
        'GitHub Pages hosts joinclu.app and logs visitor IP addresses for security. The landing page contacts Supabase for the public count.',
        'Providers may process technical records, logs and backups outside Canada. Linked social sites apply their own privacy rules.',
        'We use encrypted connections, account permissions and restricted database access.',
        'We may disclose specific records when required by law or when legally allowed to address a safety emergency.',
      ] },
      { title: 'Deleting your account', shortcut: 'Delete account', paragraphs: [
        'Resolve accepted work and reserved points first. In Profile → Delete account, verify your identity and confirm deletion.',
        'If locked out, email the privacy contact above to request deletion. If cleanup is pending, keep your receipt and use Check deletion status.',
        'Deletion closes open posts and pending offers. Cleanup removes profile details, memberships, source reviews, photo and login access.',
        'Participants can still read previous messages under Deleted student, including anything personal you wrote. Rejoining does not restore your old inbox.',
        'We retain protected email fingerprints and a balance record to prevent repeat bonuses and restore points with the same verified sign-in email.',
      ] },
      { title: 'How long records stay', paragraphs: [
        'Some records outlast an account, including internal IDs, shared job and chat history, points records, reports and decision evidence.',
        'Some pilot records, logs and backups have no confirmed deletion date. A request deadline only ends new offers.',
        'Where BC’s Personal Information Protection Act applies, information used to make a decision directly affecting you must be kept for at least one year after use.',
        'Once the original purpose ends and no legal or business need remains, that law requires destruction or removal of identifying links.',
      ] },
      { title: 'Your rights in British Columbia', shortcut: 'Your rights', complaints: true, paragraphs: [
        'Where BC’s Personal Information Protection Act applies, request access or corrections in writing. Exceptions protect others’ privacy.',
        'You can ask how we used your information and which organizations received it.',
        'You may withdraw consent with reasonable notice. We’ll explain what changes. Legal exceptions and retention duties can still apply.',
        'Write to us first about a privacy complaint. If unresolved, contact BC’s Office of the Information and Privacy Commissioner.',
        'If we refuse access to records, you generally have 30 business days from our response to request a review.',
        'Sections 6–11, 14 and 17 limit how we handle your data. Sections 23–24, 27–31 and 34–35 cover rights, safeguards and retention.',
      ] },
    ],
  },
  terms: terms(false),
};

// Bump this when the Production rules require fresh agreement.
export const COMMUNITY_RULES_VERSION = '1';
export const productionTerms = terms(true);

function terms(production: boolean): LegalDocument {
  return {
    title: 'Terms',
    introduction: 'Clu helps students find classmates, review courses and arrange help for points. Clu is an independent student project. SFU does not run the app.',
    sections: [
      { title: 'Your account', paragraphs: [
        'Use your own email and accurate profile details. Never impersonate someone, share access or create extra accounts to bypass a restriction.',
        'If you need help understanding what you’re sharing, ask a parent or guardian before joining. Follow any consent requirements that apply to you.',
        'An SFU badge shows control of an SFU mailbox at verification. It does not guarantee identity, current enrolment, skill or safety.',
        'Protect your login and recovery inboxes. You can enable two-step verification in Profile. Contact support if you suspect someone else has access.',
      ] },
      { title: 'Agree before starting work', paragraphs: [
        'Describe the task, meeting place, timing, number of helpers and points per person. Use public meeting spots and agree on the handoff in chat.',
        'Post only safe, lawful tasks. Never request dangerous deliveries, restricted goods, account access, deposits or payment outside Clu.',
        'Wait until you are selected before starting. Confirm any change with the other person. Do not replace or cancel to avoid paying for completed help.',
        'Clu cannot guarantee that another student will show up or finish a task. Leave an unsafe situation and report it.',
      ] },
      { title: 'Offers and changes', paragraphs: [
        'You can have three active requests. Expiry stops new offers in Vancouver time. It does not cancel an accepted job.',
        'Each student can have one active offer per post. Withdraw and offer again while open. After a decline, wait for a new offer round.',
        'A full team can still receive offers until expiry.',
        'Adding a helper immediately reserves their share. Replacing one moves that hold to the new helper.',
        'Removing a helper can return their offer to the list. Leaving withdraws it. Either releases that helper’s points without paying them.',
        'A reward change requires fresh agreement. Check the new amount before confirming.',
      ] },
      { title: 'Points and payment', shortcut: 'Points', paragraphs: [
        'Clu points are for campus help. Clu does not sell or cash out points. Never trade them for cash or stage work to move points.',
        'Eligible students receive 100 welcome points once after SFU verification. Rejoining does not earn another bonus.',
        'An eligible SFU-verified inviter earns 50 points when a new student uses their code at signup and verifies their own SFU email.',
        'Confirm completion only after checking every selected helper and the total. Confirm and transfer pays all selected helpers and closes the remaining offers.',
        'Cancellation or admin removal releases outstanding holds without paying helpers. Completed transfers are not automatically reversed.',
        'If a transfer looks wrong, check Your points and the request history before retrying. Contact support with the title, date and disputed amount.',
      ] },
      { title: 'Reliability ratings', paragraphs: [
        'Rate only your own experience. Some cancelled assignments qualify too. Never pressure someone to rate you or retaliate for a report.',
        'You cannot edit a submitted rating. They count immediately, even without a reply. Older private ratings may still wait for both people.',
        'The average uses published scores. The number in parentheses counts different students, so two scores from one person count as one rater.',
      ] },
      { title: 'Courses and your content', paragraphs: [
        'Verify an SFU email to review courses you took. Add a current course first. Choose the correct term for a past course.',
        'Use your own words. Reviews and grades are student reports. Omit identifying details. You can edit or delete your own review.',
        'Explain concepts and practise together only where allowed. Never sell answers, share exam questions or complete graded work for someone else.',
        'Share only material you have permission to use. You keep your rights.',
        'You allow Clu to store your content, show it to its intended audience and review it to handle reports.',
      ] },
      { title: 'Safety and reporting', shortcut: 'Report', paragraphs: [
        'No threats, bullying, discrimination, scams, spam, sexual harassment or sharing someone’s private information without permission.',
        ...(production ? ['Clu prohibits public nudity and non-newsworthy graphic violence.'] : []),
        'Clu prohibits child sexual abuse and exploitation, including grooming and abuse material.',
        'Report child safety concerns immediately. Never download, forward or attach abusive images.',
        'Do not scrape profiles, bypass access controls or manipulate reviews, referrals or points.',
        'Use Report on a profile, message, request or review where available. If you cannot report in the app, contact support below.',
        'Blocking prevents new direct contact. It leaves chat history, jobs and reservations in place. Each person controls their own block.',
        'For immediate danger, contact local emergency services. App reports and email are not emergency channels.',
      ] },
      { title: 'Moderation and appeals', shortcut: 'Appeal', paragraphs: [
        'Admins can hide reviews, remove requests, warn or suspend accounts. Check the bell and Account decisions & appeals for the reason.',
        'Every third counted warning triggers a seven-day suspension. An admin may also suspend an account directly for seven days.',
        'Removed warnings stop counting. Removing one suspension can leave other warnings or suspensions in place.',
        'Use Account decisions & appeals for one in-app appeal per eligible decision, even during suspension. Explain what should change and why.',
        'The decision stays in effect during review. The original admin may review your appeal. You’ll receive the outcome.',
        'A successful appeal may leave a request closed or a replaced review archived. Completed transfers can still stand.',
        'Nothing here limits your right to raise a concern outside Clu or any right the law protects.',
      ] },
      { title: 'Leaving Clu or getting help', shortcut: 'Support', contact: 'support', paragraphs: [
        'After resolving accepted jobs, use Profile → Delete account. See the Privacy Policy for what can remain, including messages and point records.',
        'For support, include the feature, approximate date, device and desired outcome. Leave out private chats, passwords and codes.',
        'For a safety concern, describe where it happened. You do not need to contact the other person first.',
        ...(production ? [] : ['The date on this draft shows when we updated it. Reading it does not record acceptance.']),
      ] },
    ],
  };
}
