# Riders Security Readiness Audit

Development review, 18 December 2026, starting at `6959c68`, with Task 3 based on `eed52f1`. Production release remains on hold. Keep production EcoCash processing disabled. This review covers repository code and local dependencies. It does not certify the live Railway image, provider account settings or deployed clients.

## Changes for development

**Customer verification.** Login and registration return pending for eligible requests regardless of account existence. Both paths send a real challenge. Resends use prior challenge history. Phone, IP, cooldown, provider scope and verification lockouts still apply. Only a valid code can yield a session or a short-lived registration proof. A closed account cannot obtain a session. Legacy profile submissions still support pending registration and leave verified profiles alone. The extra sends to new numbers increase abuse costs. Monitor send-to-verify ratios and set provider spend limits. Keep Netherlands and Zimbabwe coverage in regression tests.

**Anonymous Places.** Search and detail share a rolling PostgreSQL budget across all replicas using the same primary. The function serializes reservations and releases its lock before Google calls. Each network gets 60 requests per ten minutes. Initial shared ceilings are 120 per minute and 2,000 per rolling day, chosen for development pending traffic and SKU cost review. Rejected reservations return 429. Storage failure returns 503. Requests count even when Google fails. Hashed network addresses are pseudonymous and rows older than a day are removed on the next reservation.

An attacker could exhaust the shared allowance and force manual entry. Check Railway client IP trust and Vercel forwarding against real traffic before changing limits. Signed-in and registration-proof quotas still run per process. Move those budgets to shared storage as traffic grows. Apply [Google Maps quotas](https://developers.google.com/maps/billing-and-pricing/manage-costs) per API and method, restrict server keys by API and stable egress where available, separate environments and alert on spend and rejection rates. A request cap cannot guarantee a currency ceiling.

**Push.** Apply both new migrations before starting the updated backend. Drain old senders first. Legacy tokens require re-registration. Registration and removal use the authenticated app and session family. A final database lookup after OAuth requires the same token owner, an active account and a live matching family. Logout, replacement and expiry disqualify the binding. Rotation within the family preserves it. A token can still be claimed by another signed-in installation that knows its value. This can suppress notifications. Consider a one-time device challenge before moving an active binding.

Customer pushes retain the account identifier for filtering and use generic copy. Delivery details require opening the authenticated app. Rider messages carry the intended user ID and use zero Android TTL. Updated Android clients reject missing or mismatched recipients. Test old and new builds on shared devices before rollout. Offline riders may miss alerts. Refresh the board on reconnect. A send already handed to Firebase cannot be recalled. Rider payloads still contain event metadata and opaque IDs, which older clients or a compromised endpoint could read. Move to authenticated retrieval or [encrypted data messages](https://firebase.google.com/docs/cloud-messaging/customize-messages/set-message-type) for stronger confidentiality. Never log tokens.

## Original browser refresh proposal (superseded by the development trial below)

1. Keep the PWA on its own HTTPS origin. Use the existing [Vercel rewrites](https://vercel.com/docs/rewrites) in `customer-pwa/vercel.mjs` to route browser auth to the matching Railway environment. Require explicit environment mapping, including previews. Reject unknown origins. Do not send browser credentials directly to a cross-site Railway URL. Authenticate proxy traffic separately if relying on proxy-only headers. Keep native token endpoints separate and prevent browser-mode refresh tokens from being redeemed there.
2. Issue an opaque random refresh token only in a host-only [cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie) named `__Host-riders-refresh` with `HttpOnly; Secure; SameSite=Lax; Path=/`, no Domain and Max-Age bounded by server expiry. Lax supports external launch links. Test Strict on installed launches before tightening. Avoid None and third-party cookie dependence. Strip cookies from unrelated upstream routes and redact headers from logs. Use a separate admin host and session audience. Keep access JWTs only in memory. HttpOnly limits extraction but active XSS can still issue requests.
3. Use POST for verification, exchange, refresh and logout. Enforce exact Origin, JSON content type, Fetch Metadata where available and a custom header carrying a [CSRF token](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) bound to the session family. Bootstrap it via a same-origin, uncached endpoint after reload, using a short-lived pre-login nonce before authentication. Reject credentialed cross-origin reads. Never cache auth responses at Vercel or in the service worker. Verify Set-Cookie forwarding, multiple headers and deletion over HTTPS through the proxy.
4. Retain hashed refresh secrets, transactional single-use rotation and family revocation. Keep customer inactivity at 30 days and admin absolute expiry at 90 days pending separate policy review. Coordinate refresh across tabs with Web Locks and BroadcastChannel signals. A concurrent loser during the existing ten-second grace must never clear a winning cookie. Reuse outside grace revokes the family. Serialize logout against refresh, revoke the family, expire the identical cookie, detach push and purge private caches. Persist an offline logout marker until server revocation succeeds.
5. Roll out in development behind a switch. Exchange a legacy token once, revoke it atomically, verify cookie persistence, then erase browser token storage. Require fresh login on ambiguous failure. Keep the old flow only for unmigrated cohorts during a bounded transition. Rollback requires new login for migrated accounts. Test browser and installed Android/iOS PWAs separately, including isolated cookie stores, cold launch, external links, concurrent refresh, offline recovery, replacement, logout and CSRF rejection. No cookie implementation in this change.

## Prisma exposure

`npm audit --omit=dev` reports 14 findings (13 high, one moderate). Full audit reports 24. `npm ls --omit=dev` retains Prisma CLI 7.1.0 via @prisma/client 7.1.0 despite the CLI's dev declaration. The tree includes @prisma/dev 0.15.0, Hono 4.10.6, @hono/node-server 1.19.6, valibot 1.2.0, the Prisma AST/Chevrotain/lodash chain, @prisma/config with deepmerge-ts and effect, and mysql2 3.15.3.

The Nest API uses generated Prisma Client and @prisma/adapter-pg 7.1.0 with PostgreSQL. No API route was found invoking the CLI, MySQL driver, schema parser or Hono dev server. The [Hono static serving advisory](https://github.com/advisories/GHSA-wc8c-qw6v-h7f6) requires a serving path. Build, postinstall and migration jobs invoke tooling and should run only on trusted inputs. Keep the CLI in an isolated build/migration stage, verify the final Railway image with an SBOM, audit and runtime smoke test, and retest a compatible coordinated Prisma release. No forced dependency changes.

## Operational risks

**GPS fraud — high.** `stop-proximity.ts` locks the fix, requires a capture within 45 seconds and checks a 50–100 m radius. Missing accuracy uses 50 m. Explicitly unresolved customer-entered stops bypass proximity. A modified client can fabricate fresh coordinates and accuracy. Flag impossible travel, repeated identical fixes and unresolved-stop patterns. Bind platform integrity signals to a server nonce and delivery action. Require independent recipient PIN or verified handoff for high-risk stops, with reviewed exceptions for poor coverage. Audit overrides and minimize coordinate retention.

**Manual wallet credit — high.** `wallet-top-up.ts` requires paymentReceived, an idempotency key and a positive USD amount. EcoCash references are unique, cash receipt numbers optional. A dishonest or compromised administrator could attest to nonexistent funds or duplicate a cash credit under a new key. Require unique receipt evidence, step-up authentication, amount and velocity limits, independent approval above a threshold, tamper-evident actor and ledger records, and daily independent reconciliation against deposits. Reverse by compensating entry. A typed reference alone cannot prove settlement. Keep automated production EcoCash off.

## Earlier verification at bb99439

- Backend production TypeScript build passed. A Node module-resolution trace while importing the compiled Nest AppModule saw @prisma/client and @prisma/adapter-pg among the packages checked. No CLI, Hono, mysql2, deepmerge-ts, effect, Chevrotain, lodash or valibot was observed. This checks startup imports only.
- All 168 backend unit files passed (1,128 tests), plus targeted reruns covering the additional Dutch customer and logout-versus-refresh race cases. If rotation wins after logout validation, logout now also revokes the successor in the checked family. Browser refresh storage remains unchanged.
- The two disposable PostgreSQL delivery suites passed separately (28 tests), including concurrent Places reservations, shared budgets, account switching, revoked writes, rider logout and customer family rotation and replacement. Fixtures use Prisma schema push and the Places function migration. Rehearse the full migration sequence against a staging copy before rollout.
- Customer PWA typecheck and all 349 tests passed. Android rider debug unit tests passed offline. No live WhatsApp, Firebase, Google billing or payment calls were used to validate these changes.
- The broader backend typecheck including test files still reports fixture errors, including nullable suggested prices and unrelated wallet and geometry mocks. Changed-file lint reports four existing warnings. The production compiler excludes test files.


## Task 3 — authentication and notification regression

18 December 2026. Development cookies remain enabled for the trial. The browser requests web transport over HTTPS. The backend sets a host-only HttpOnly, Secure, SameSite=Lax `riders_refresh` cookie scoped to `/auth` and a readable Secure `riders_csrf` cookie scoped to `/`. Cookie refresh requires a matching CSRF header. The PWA still persists the access token and expiry metadata. Android sends the refresh token in JSON without the web header. Production cookie and EcoCash settings were unchanged.

**Confirmed defect and correction.** The customer PWA treated the fixed cookie marker as a unique refresh token. Before the fix, two tabs rotated twice, a late rejection cleared a replacement sign-in, and revocation of a second login was suppressed. Coordination now compares session snapshots and keys pending requests, timeout blocks and revocation by the current access token for cookie sessions. Persistent blocks retain only fingerprints. The refresh credential remains HttpOnly. A late success also leaves newer local sign-in state intact.

| Targeted check | Result |
| --- | --- |
| Backend auth and push | 197 tests passed across 12 files. Customer and rider registration, login, WhatsApp verification and resend, Dutch numbers, expiry, rotation, logout and notification payloads. The same-user controller test exercised web and Android sessions together, including missing CSRF, native body rotation with a browser cookie present, separate logout and cookie clearing. |
| Disposable PostgreSQL | 25 passed across three files. Seven OTP reservation and concurrency tests passed on isolated retry after a startup disconnect. Four app-session and 14 notice-suite tests passed, including FCM ownership, same-family rotation, removal, replacement and account switching. |
| Customer PWA | 70 tests passed across eight files. Covered cookie and legacy sessions, concurrent refresh, timeout, logout, replacement, private cache cleanup, push filtering and detachment. A separate two-tab headless Chrome check used the real coordination code and Web Locks with a local synthetic cookie endpoint. Both tabs adopted the rotated session after one network refresh. |
| Android rider | 134 tests passed across nine selected debug classes. Covered WhatsApp auth, session restoration and reauthentication, offer routing, automatic opening, expired or unlisted requests, notification preferences and preserving a selected request. |
| Compilation | Backend TypeScript build, PWA Vite and service-worker build, and Android debug compilation passed. No full regression run or production deployment. |

### Outstanding physical-device and hosted development checks

- On installed Android and iOS PWAs and a normal browser tab, use a development account to verify registration, resend, cold launch, expiry, concurrent refresh, offline recovery and logout. Check both cookie paths, CSRF, rotation and deletion through the development Vercel and Railway proxy chain. Test switching accounts while a refresh response is in flight.
- On a physical Android rider phone, keep a customer browser session open for the same user. Verify native refresh and encrypted session restoration across process death. Rotate both sessions and sign out of each independently. Confirm the Netherlands and Zimbabwe WhatsApp flows with authorized test numbers.
- With real FCM on two devices, check foreground, background, cold start and offline reconnect. Confirm delivery after rotation and token renewal. Verify silence on the old phone after logout, account switch or replacement, including delayed messages. Check that the customer alert opens the authenticated app and exposes no prior delivery details.
- Tap rider offers and accepted bids, then verify automatic opening with the board idle and with another request selected. Expired, closed, duplicate and wrong-account alerts must not open a request. Verify notification permission changes and reconnect behavior with zero-TTL rider messages.

These checks remain open. Local tests used simulated provider responses and did not verify live WhatsApp delivery, Firebase transport, OS notification handling or hosted cookie forwarding.

## Task 4A — rider GPS security

Reviewed development at `ee8eb21` on 18 December 2026. No Android code, production configuration, EcoCash setting or phone support changed. Hosted cookie and physical-device verification remain pending.

### Validation and dispatch

- The backend validates coordinate ranges and service coverage. A supplied capture must be at most 45 seconds old. Up to five seconds of positive clock skew is clamped to receipt time. Larger future offsets and malformed timestamps are rejected. Stop confirmation still requires a recent captured fix for resolved stops.
- The database already rejected older capture times. Previously, a request with the same timestamp could move the point or change its reported accuracy. The atomic write now permits a matching retry and rejects conflicting values using the existing location conflict response. Android already handles this response without restarting location sharing.
- Dispatch used receipt time alone. A fix first uploaded 20 seconds late could remain eligible for nearly 80 seconds after capture. A later untimestamped upload could also renew eligibility for a retained point. Both the opportunity scan and the per-rider radius check now require receipt time and any known capture time to be strictly younger than 60 seconds. Legacy rows with no capture time still use receipt time. Radius expansion, bid rules and the separate two-minute customer nearby count are unchanged.

### Remaining risks and administrative review

Android filters simulated, stale and poor-quality readings. A modified client can still submit fabricated coordinates with plausible increasing timestamps and accuracy. An upload without capture time cannot establish the true age of a legacy point. Receipt-only updates can still make tracking appear recent. Unresolved customer-entered stops may bypass proximity checks. GPS alone cannot prove handoff.

The backend keeps one current point per rider. It does not evaluate travel speed between distinct captures. A jump with a newer valid timestamp can pass. A single jump can also result from poor reception, clock correction or foreground recovery. **No automatic suspension or jump-based rejection was introduced.**

Review-only recording is feasible. Compare the incoming and previous fixes in the same serialized update before overwriting the point. Use elapsed capture and receipt times, subtract both accuracy radii from distance, and skip speed estimates when timing or accuracy is unreliable. Calibrate thresholds on local routes and flag repeated anomalies for human review. Keep only a rider reference, server time, reason, coarse distance, elapsed time and accuracy bands. Limit access and retention, deduplicate bursts and keep review logging failures from preventing a legitimate update. This is a recommendation. No location history or review queue was added.

### Targeted verification

The backend build and 104 unit tests passed. One isolated PostGIS regression verified that a delayed fix remains eligible at 59,999 ms, expires at 60,000 ms, cannot be moved by replay or revived by an untimestamped upload, and becomes eligible again on a fresh capture. It also checked the opportunity outbox. The other three tests in that file were outside the filter. All 60 selected Android debug tests passed across five location, recovery and dispatch compatibility classes. No full regression suite ran.

On physical devices, still verify screen-off recovery after network loss, GPS reacquisition after a tunnel, mock-provider warnings, permission restoration and delivery confirmation near the accuracy boundary. Check that the first genuine fresh fix restores eligibility without a manual restart.

## Task 4B — wallet deposit and credit security

Reviewed development at `7d85fba` on 23 December 2026. Production EcoCash stayed disabled. The process environment held a hosted production `DATABASE_URL`; every financial test overrode that value, refused a non-local development target, and used a disposable PostGIS database. Local `delivery_db` wallet checksums were unchanged. No production migration, production EcoCash enablement, or Task 4C work ran.

### Existing controls

Manual cash and EcoCash credits go through `POST /admin/riders/:riderProfileId/wallet/top-ups`. The admin guard rejects rider and customer tokens. The rider wallet routes are read-only for the signed-in profile, plus sandbox EcoCash initiation that does not let a rider post a ledger credit. A top-up requires `paymentReceived: true`, a positive USD amount, an idempotency key, and an EcoCash reference when the method is EcoCash. The payment row and the cash ledger post in one transaction. A matching retry replays. A different payload for the same key returns 409. Unique indexes already rejected an identical EcoCash reference or cash receipt, including a concurrent second rider. Wallet rows lock per rider. The cached cash balance must equal the ledger sum. Ledger rows are append-only. Only a `VERIFIED` payment can credit. Pending, failed, expired, unresolved, refunded and reversed gateway payments leave the balance unchanged. Promotional credit stays on `promotional_balance`. A USD deposit does not change the ZiG wallet. A USD deposit can reduce a negative cash balance. ZiG remains prepaid. USD borrowing limits and commission reservation rules were unchanged. Welcome bonus remains a one-time promotional award at approval. There is no rider or admin HTTP route that issues a free promotional credit, and no HTTP reversal route. A later debit is a new `ADJUSTMENT` row.

### Findings and corrections

**High — dishonest or compromised administrator.** An authorized administrator can still attest that cash or EcoCash was received and credit a wallet. A typed receipt or reference does not prove settlement. Recommend receipt or provider verification, step-up authentication, amount and velocity limits, independent approval above an owner-set threshold, and daily reconciliation against deposits. Reverse only by compensating entry. These are policy recommendations. No threshold, dual-admin rule, or new credit limit was added.

**High — optional cash receipt.** Cash receipt numbers remain optional, matching the current admin form. Two cash credits with blank receipts and different idempotency keys both succeed. Require a unique receipt before launch, after owner approval.

**Medium — case-variant receipts. Corrected.** Unique indexes compared exact text. `R-4B-CASE` and `r-4b-case`, or `MP4B.CASE` and `mp4b.case`, could credit two riders. Duplicate checks now compare `lower(reference)`, and new unique indexes enforce the same rule under concurrency. Apply `20261223213000_wallet_payment_reference_casefold` before starting the updated backend.

**Medium — admin history omitted the administrator. Corrected.** The ledger already stored `actor_id` and `confirmed_by_id`. Admin wallet history now returns the administrator name, actor type, receipt and timestamp. Rider history still omits administrator identity. The admin rider page shows the administrator column.

**Low — top-up rider identifier. Corrected.** The top-up route now requires a UUID version 7 rider profile identifier, matching the other admin wallet routes.

**Remaining EcoCash collision.** A manual EcoCash reference occupies the shared unique reference. A later sandbox gateway payment that receives the same provider reference stays uncredited. Production EcoCash remains off. Review this before any EcoCash launch.

**Remaining reversal path.** Compensating ledger entries work and keep the original credit. There is still no admin reversal screen or required reversal reason workflow. Add that only with owner approval.

### Targeted verification

| Check | Result |
| --- | --- |
| Backend wallet unit tests | 60 passed, 0 failed, 0 skipped across 9 files. Manual top-up, authorization, rider wallet reads, promotional credit, money parsing and commission wallet selection. |
| Disposable PostgreSQL | 40 passed, 0 failed, 0 skipped across 2 files. 13 Task 4B deposit and credit tests on a migrated disposable database, plus 27 existing per-currency wallet tests. |
| Admin app | 139 passed, 0 failed, 0 skipped across 19 files. |
| Compilation | Backend production build and admin typecheck plus Vite build passed. |

No full backend regression suite ran. No live EcoCash, production database, or production deployment was used.

## Task 4C — administrative audit and fraud review

Reviewed development at `4ef1655` on 23 December 2026. Task 4B wallet fixes stayed in place. Production EcoCash stayed disabled. The process environment held a hosted production `DATABASE_URL`; administrative database tests overrode that value, refused a non-local development target, and used a disposable PostGIS database. Local `delivery_db` administrative checksums were unchanged during those tests. No production migration, production EcoCash enablement, merge to main, or Task 5 work ran.

### Privileged endpoints

Administrator routes sit behind `AdminAccessGuard`. The guard accepts only an `ADMIN` access token with a live refresh session and an active administrator account. Rider and customer tokens are rejected. Existing administrator accounts share the same operational permissions, except developer tools, which also require the configured owner identifier. There is no HTTP route that creates an administrator or changes administrator permissions. Production administrator creation remains a command-line operation.

| Area | Current administrative surface |
| --- | --- |
| Rider approval and suspension | `POST /admin/riders/:riderProfileId/approval` suspends or reactivates. Account approval itself follows the licence and motorcycle. |
| Licence verification | `POST /admin/riders/:riderProfileId/licence-verification`, plus licence image and review history reads. |
| Motorcycle verification | `POST /admin/motorcycles/:id/verification`. |
| Customer accounts | List, detail and delivery history are read-only. There is no administrative customer status-change route. |
| Wallet credits and reversals | Manual top-up and borrowing-limit changes remain. There is still no HTTP reversal route. |
| Deliveries | List and detail are read-only. Customers and riders cancel through their own routes. There is no administrative status override. |
| Configuration | Wallet, dispatch, pricing, commission and exchange-rate publishes write actor audits. |

Customer and rider tokens cannot reach these handlers. Record lookups use the path identifier after UUID validation. A missing rider, motorcycle, customer or delivery returns not found.

### Findings and corrections

**Medium — derived account changes were not audited. Corrected.** Approving or suspending a rider already wrote an append-only `rider_approval_audits` row with actor, previous status, new status and timestamp. A licence rejection, motorcycle rejection or revocation, or a later resubmission could change `PENDING`, `APPROVED` or `REJECTED` without that row. Reactivating a suspended rider to `PENDING` or `REJECTED` also left no approval audit. Those derived changes now write `STATUS_SYNC` or `REACTIVATE` in the same transaction. Apply `20261223220000_rider_approval_audit_actions` and `20261223221000_admin_audit_integrity` before starting the updated backend.

**Medium — motorcycle decisions lived only on the current motorcycle row. Corrected.** Verify, reject and revoke stored the administrator on the motorcycle. Editing a rejected motorcycle cleared `rejected_at` and `rejected_by_id`, so the earlier decision disappeared. Motorcycle decisions now append to `motorcycle_reviews` with administrator, registration, previous status, new status and timestamp. The rider page lists that history. Current-row fields still describe the live motorcycle. A later migration backfills history from the current row only. Rejects that were already overwritten before this change cannot be reconstructed.

**Medium — configuration audits could be updated. Corrected.** Wallet, licence and approval audits were already append-only. Pricing, dispatch, exchange-rate and commission audits had no update or delete trigger. Those tables now reject mutation.

**Low — privileged identifiers. Corrected.** Licence verification, licence image download, rider approval, motorcycle verification and administrative delivery detail now require a UUID version 7 identifier, matching the other administrator routes.

**Existing completeness gaps, not changed.** Suspension still has no required reason. Motorcycle reject and revoke still have no required reason. Licence rejection already requires a reason, and that reason stays on the licence review row. Approval audits store actor, action, rider, previous status, new status and timestamp. They do not store licence numbers, images, passwords or tokens. Adding required reasons would be a new operational policy.

**No administrative mutation path.** Customer account status, delivery cancellation overrides, wallet reversals and administrator permission changes have no HTTP write route. That is the current product surface.

**Logging.** Licence storage failures redact secrets, phone numbers and object keys. Administrative audit rows do not store credentials. Local development can still print an administrator login code when email delivery is not configured and the process is not hosted. Hosted and production environments refuse that fallback.

### GPS fraud — review only

Task 4A remains open. A modified client can still upload fabricated coordinates with plausible timestamps and accuracy. The backend keeps one current point per rider and does not score travel between captures. A newer timestamp can move the stored point across an implausible distance. Repeated identical or nearly identical uploads can also look like a stationary rider.

Proposed review-only mechanism, not implemented:

1. On each accepted location write, compare the incoming fix with the previous stored fix in the same serialized update, before overwrite.
2. Record a review event only. Do not reject the upload, hide the rider from dispatch, or suspend the account.
3. Flag a jump when elapsed capture time is reliable and the distance, after subtracting both accuracy radii, implies travel that local routes should not produce.
4. Flag a burst when the same rider repeats identical or near-identical coordinates with advancing capture times over a short window.
5. Flag unresolved-stop patterns separately from ordinary GPS noise.
6. Store a rider reference, server time, reason code, coarse distance band, elapsed-time band and accuracy band. Do not store a full location history in the review queue.
7. Deduplicate bursts, limit retention and administrator access, and keep a review-log failure from blocking a legitimate location update.
8. Calibrate any numeric bands on local routes, then obtain owner approval before using them even as review labels.

No automatic suspension, jump rejection, or new GPS threshold was added.

### Targeted verification

| Check | Result |
| --- | --- |
| Backend unit tests | 74 passed, 0 failed, 0 skipped across 14 Task 4C files, plus 55 passed across 9 wallet files that preserve Task 4B. Approval sync, licence review and resubmission, motorcycle review history, administrator guards, UUID-backed controllers, OpenAPI, and audit migrations. |
| Disposable PostgreSQL | 6 Task 4C tests passed on a migrated disposable database. Licence rejection wrote the administrator and derived account audit together. Motorcycle rejection history survived resubmission. A refused motorcycle decision wrote no extra review. Suspension and reactivation recorded previous and new status. Audit updates and deletes failed. A rolled-back licence review wrote no approval audit. Task 4B wallet suites were rerun: 13 deposit and credit tests, then 27 per-currency tests after one concurrent Docker disconnect. |
| Admin app | 140 passed, 0 failed, 0 skipped across 19 files, including motorcycle verification history on the rider page. |
| Compilation | Backend production build and admin typecheck plus Vite build passed. |

No full backend regression suite ran. No live EcoCash, production database, or production deployment was used. Apply the two new migrations on development before starting the updated backend. Historical motorcycle rejects already cleared from the current row stay missing. GPS review recording, required suspension or motorcycle-rejection reasons, customer status changes, delivery overrides, and wallet reversals remain owner decisions.
