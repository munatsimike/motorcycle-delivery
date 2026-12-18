# Private test authentication

`PRIVATE_TEST_AUTH_ENABLED` is a temporary switch for private polishing. It is separate from `DEV_OTP_ENABLED`. The default is false.

It authorizes a code only when all of these are true:

- `RIDERS_DEPLOY_ENV` is `development`.
- `RAILWAY_ENVIRONMENT_NAME` is `development`.
- `PRIVATE_TEST_AUTH_PHONE` is one E.164 number.
- `PRIVATE_TEST_AUTH_CODE` is a 6-digit code other than `000000`.

Any other combination fails closed. The API refuses to start, and no phone receives a test code. Production rejects the switch even if the other variables are copied from development. The fixed code `000000` is never accepted as a private-test code.

When the development configuration is complete:

- Only `PRIVATE_TEST_AUTH_PHONE` can register or sign in with `PRIVATE_TEST_AUTH_CODE`.
- That new account is stored with `users.private_test_account = true`.
- The same marked account can sign in again with that code.
- Those requests do not call Infobip.
- Every other phone, and an account with `private_test_account = false`, still uses WhatsApp. The test code does not sign that account in, and the flag is not changed.
- Rate limits, lockouts, and suspension checks still apply.
- Rider approval stays pending. Nothing in this switch approves a rider.

The customer and rider apps already submit a 6-digit code. Reviewers type the configured development code after requesting a code. The apps do not display that code.

## Turn it off

Set `PRIVATE_TEST_AUTH_ENABLED=false` and restart the API.

- New codes come from the configured WhatsApp provider.
- A challenge that was issued by the test switch no longer accepts the development code.
- A provider code works only when the normal provider generated that code.
- Rows with `private_test_account = true` stay marked. A later WhatsApp verification does not clear the column.

## Retire test accounts

Do this before a wider release. Do not set `private_test_account` back to false. That would make a disposable account look like a production identity.

1. Turn the switch off and restart the API.
2. List the marked accounts and the deliveries, wallets, and sessions that belong to them.
3. Suspend the marked accounts, or delete them only after confirming those related rows can be removed. Foreign keys restrict deletion while deliveries, wallets, or profiles still point at the account.
4. Leave `PRIVATE_TEST_AUTH_ENABLED` false.

The migration that adds the column is additive. Existing accounts stay unmarked.
