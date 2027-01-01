# Clu privacy and terms review

**Preview v41 · December 26, 2026**

For the maintainer. The [reader content](../src/content/legalDocuments.ts) is a testing draft. Reading the documents does not register consent. These notes distinguish the app’s current behaviour from proposals for launch. They are not a legal opinion.

## Decisions before launch

- [ ] **Accountability.** Confirm the individual or entity responsible for Clu, their privacy role and public business contact information. Check that the developer name in the store is consistent. No company or university affiliation is assumed. Test delivery to the published support inbox and any configured privacy inbox.
- [ ] **Audience.** Decide which ages the app will serve and assess students’ ability to understand location sharing, messaging and ratings. Check whether a guardian process or other safeguards are needed. The draft sets no new age threshold. Asking someone to consult a guardian cannot establish valid consent by itself.
- [ ] **Choices before sharing.** Check the prompts before profile discovery, entering a public location, offering help, posting a review, confirming a transfer and publishing a rating. Explain the audience, consequences and available alternatives before the tap. Prioritize the four-hour profile hold, anonymity limits and permanent ratings. Provide a rapid way to handle a safety-related request to hide a profile.
- [ ] **Retention.** List actual time limits, exceptions, owners and deletion jobs for every data type below. Test removal and backup expiry in each environment before promising a date. Check that evidence for a decision survives an early account deletion when legally required.
- [ ] **Providers.** Verify Supabase, Expo, Resend, Google, Discord, GitHub and the support mailbox provider against deployed configurations. Record purposes, processing locations, access, contracts, protection, backups and incident contacts. Check the website’s counter, logs and any analytics, including changes after v41.
- [ ] **Publishing.** Get a BC privacy and terms review before enforcing the drafts. Confirm an effective date, retain prior versions and plan material-change notices. Ask again where a new data use requires consent. Publish the approved documents as accessible pages and make the links available before sign-in. Verify web, Android and store disclosures against the same build.

## Handling complaints without collecting extra data

Use one intake inbox with a restricted case log. Keep contact details, case evidence and admin permissions separate. Use existing records before asking a student for more information. Avoid requesting screenshots of entire conversations.

| Request | First response | What to check |
| --- | --- | --- |
| Unwanted contact, hidden profile or unsafe task | Help the student report and block. Address urgent exposure first. Never require contact with the other party. | Discovery timer, separate leaderboard identity, request visibility and existing jobs. Blocking does not release points. |
| Incorrect points or repeat payment | Ask for the job, date and amount. Ask the student to pause retries. | Verify the poster and helper, current round, reservations, actual transfers and cancellations. Explain any balance change without revealing another wallet. |
| Unfair rating | Distinguish a different opinion from impersonation, a factual error or retaliation. | Confirm assignment, eligibility, submitted score and unique rater count. Explain any remedy. The final submit button does not remove correction rights. |
| Warning, suspension or removed content | Give the reason and show Account decisions & appeals. | Check the evidence, current counted warnings and overlapping decisions. Use a different reviewer when feasible. Record the outcome and any limitations on restoring prior content. |
| Access, correction, withdrawal or deletion | Acknowledge the request in writing. Ask for the feature and approximate dates. Verify identity proportionately before releasing records or changing access. | Identify the applicable deadline, preserve required evidence, separate third-party details and explain exceptions, consequences and review rights. Do not treat an appeal limit as a privacy request limit. |
| Possible breach or child safety report | Restrict access promptly. Do not request passwords, codes or abusive media. Escalate to the responsible person. | Follow an incident plan, preserve only necessary evidence safely, and assess applicable reporting and notification duties promptly with qualified advice. |

**Reply starter**

> Thanks for letting us know. Please tell us which part of Clu you used, roughly when this happened and what you’d like corrected. We’ll use the information already on file first. Please leave out passwords, sign-in codes, recovery keys and other people’s private details.

## Legal references and limits

The starting point is BC’s [Personal Information Protection Act (PIPA)](https://www.bclaws.gov.bc.ca/civix/document/id/complete/statreg/03063_01). Sections 1 and 3 cover scope and exclusions. A student-run project can still have obligations. A personal or domestic exemption cannot be assumed merely because the operator is an individual. Review the actual activity and where it occurs. The [federal privacy commissioner’s PIPEDA overview](https://www.priv.gc.ca/en/privacy-topics/privacy-laws-in-canada/the-personal-information-protection-and-electronic-documents-act-pipeda/pipeda_brief/) explains commercial activities and cross-border transactions. Reassess if Clu expands or makes money.

| BC PIPA sections, where applicable | What the rule means for Clu |
| --- | --- |
| 4–5 | Designate a responsible person and publish their role and contact. Provide a complaint process. Outsourcing does not transfer away responsibility. |
| 6–11, 14, 17 | Explain specific reasonable purposes before collection. Use appropriate consent or a documented exception. Keep optional sharing separate from service essentials. Explain the consequences of withdrawal. A sentence in the Terms alone cannot authorize every use. |
| 12, 15, 18 | These contain exceptions with distinct conditions. For a disclosure without consent, identify the actual authority and minimum necessary records before acting. An informal demand or a student complaint is not blanket permission. |
| 23–24, 27–31, 47 | Assist with written requests. Calendar the normal 30-business-day response window using the Act’s definition of day. Apply extensions only where permitted and give required notice. Address third-party information and explain refusals and review rights. Correct justified errors, address prior disclosures and annotate unresolved corrections as required. |
| 33–35 | Check accuracy for decisions, take reasonable safeguards and keep information used in a directly affecting decision for at least a year after use. Otherwise destroy or de-identify when the purpose has ended and there is no ongoing legal or business need. The one-year rule is not a universal minimum for all data. |

- [BC complaint procedure](https://www.oipc.bc.ca/for-the-public/how-do-i-make-a-complaint/) generally starts with a written complaint and at least 30 business days to respond. [Access reviews](https://www.oipc.bc.ca/for-the-public/how-do-i-request-a-review/) have a separate deadline, generally 30 business days from a response. Do not make a student wait through the complaint process if a review deadline is running.
- [BC PIPA Regulation, section 2](https://www.bclaws.gov.bc.ca/civix/document/id/complete/statreg/10_473_2003) addresses who can exercise rights for a minor. Read it with the [joint meaningful consent guidance](https://www.priv.gc.ca/en/privacy-topics/collecting-personal-information/consent/gl_omc_201805/). Design the notice for the person reading it.
- For course help, use [SFU academic integrity guidance](https://www.sfu.ca/students/academicintegrity/faculty/prevention/syllabus.html) and each course’s rules. Clu cannot authorize collaboration an instructor prohibits.

## Professional standards used in drafting

These are design and review references. They do not grant legal permission, imply endorsement or certify compliance.

| Reference | Examples in the drafts |
| --- | --- |
| [ACM Code of Ethics](https://www.acm.org/binaries/content/assets/about/acm-code-of-ethics-booklet.pdf) 1.2–1.5, 2.5 | Prevent harm through safer meetups, fair appeals, honest point examples and respect for creators. Consider indirect effects such as identifying an anonymous reviewer by their major. |
| ACM 1.6–1.7, 2.9 | Explain what persists, who sees offers, what admins can access, chat limitations and safer account recovery. |
| [CIPS Code of Ethics](https://cips.ca/wp-content/uploads/CIPS-Code-of-Ethics-2022.pdf) 1.3–1.4, 1.6–1.7, 2.9 | Avoid exaggerated security claims. Give students usable routes to correct errors, choose visibility and report problems without exposing private details. |
| [IEEE Computer Society / ACM Software Engineering Code](https://www.computer.org/education/code-of-ethics) 1.03, 3.12–3.14, 6.08 | Verify disclosures against shipped code, protect data integrity and correct misleading documentation. Treat complaints as evidence worth checking. |

## Evidence and open Play requirements

- [Preview exclusions](../scripts/release/preview.cjs) defer ten migrations, including retention work. The old draft’s automatic 30, 90, 180-day and one-year removals cannot be assumed. Check ordinary messages, jobs, alerts, appeals, reports, receipts, unclaimed posts, holds, account identifiers, verification fingerprints, balance restoration and backups separately. Limit each retention purpose and document how to handle objections.
- [Job controls](../src/components/RequestOfferPanel.tsx), [ratings](../src/components/RequestRating.tsx), [leaderboard](../src/components/PointsLeaderboard.tsx), [sharing hold](../src/hooks/useProfileVisibility.ts), [appeals](../src/components/AccountAppeals.tsx) and [recovery](account-security.md) are the main checks for version drift. Older clients and Production can differ. Confirm the [GitHub Pages logging disclosure](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages) if hosting changes.
- [Google Play User Data](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en) calls for public, accessible policy content, accurate Data safety declarations and appropriate prominent disclosures. Verify [account deletion](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en) both in the app and via a prominent working web request route without reinstalling. Test with a locked-out student. A local draft cannot serve as the public URL.
- [Google Play user-generated content rules](https://support.google.com/googleplay/android-developer/answer/9876937?hl=en) require agreement to applicable rules before creating or uploading content. The current reader does not collect acceptance. Plan a separate affirmative flow for new and existing accounts, including social sign-ins, before first upload or posting. Test reporting and blocking. Keep optional data permissions separate from accepting conduct rules.
- [Google Play child safety standards](https://support.google.com/googleplay/android-developer/answer/9878809?hl=en) require additional measures for covered categories such as Social. Check category and audience, publish the prohibition, verify in-app reporting, designate a safety contact and establish the required response and reporting process before certifying.
