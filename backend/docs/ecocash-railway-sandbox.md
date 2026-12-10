# EcoCash Railway sandbox

## Railway services

Create an `ecocash-sandbox` environment and a dedicated backend service. Use a separate project if practical. Provision a private PostgreSQL service with PostGIS and a fresh `riders_ecocash_sandbox` database. The test suite uses PostgreSQL 17 with PostGIS 3.5. Use separate database credentials and do not restore production data, accounts, or payment records. [Railway PostgreSQL](https://docs.railway.com/databases/postgresql)

Set the backend service root to `backend` and use Node 24, `npm ci --include=dev`, `npm run build`, and `npm run start:prod`. Apply the existing migrations with this Railway pre-deploy command. The first command checks the Railway identity and database target before the migration can connect. [Railway pre-deploy commands](https://docs.railway.com/deployments/pre-deploy-command)

```sh
node --input-type=module -e "import { assertEcocashRailwaySandbox } from './dist/rider/ecocash-config.js'; assertEcocashRailwaySandbox()" && npm run migrate:deploy
```

Publish a Railway HTTPS domain with `ecocash-sandbox` in the service label, such as `riders-ecocash-sandbox.up.railway.app`. Keep the backend running with Serverless disabled. The backend runs reconciliation every 15 seconds and stores its schedule in PostgreSQL. The default automatic lookup age is 24 hours, after which unresolved payments are parked for review. [Railway Serverless settings](https://docs.railway.com/deployments/serverless)

## Backend variables

Set these variables on the dedicated backend service in the `ecocash-sandbox` environment.

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` for Node runtime behavior |
| `ECOCASH_RAILWAY_SANDBOX_ENABLED` | `true` |
| `ECOCASH_RAILWAY_SANDBOX_PROJECT_ID` | Actual sandbox project UUID |
| `ECOCASH_RAILWAY_SANDBOX_ENVIRONMENT_ID` | Actual `ecocash-sandbox` environment UUID |
| `ECOCASH_RAILWAY_SANDBOX_SERVICE_ID` | Actual sandbox backend service UUID |
| `ECOCASH_RAILWAY_SANDBOX_DATABASE_HOST` | Private DNS name of the dedicated database service, for example `postgres-sandbox.railway.internal` |
| `DATABASE_URL` | Private URL from the dedicated database service, for example `${{Postgres-Sandbox.DATABASE_URL}}`, with database `riders_ecocash_sandbox` and no URL query parameters |
| `ECOCASH_RAILWAY_SANDBOX_RIDER_PROFILE_IDS` | Comma-separated UUIDs of the test **rider profiles** that may initiate payments |
| `ECOCASH_ENVIRONMENT` | `sandbox` |
| `ECOCASH_SANDBOX_BASE_URL` | `https://developers.ecocash.co.zw` |
| `ECOCASH_ENABLED` | `true` |
| `ECOCASH_TOP_UP_ENABLED` | `true` after the test rider profiles are configured and payment testing is approved |
| `ECOCASH_RECONCILIATION_ENABLED` | `true` |
| `ECOCASH_AUTO_CREDIT_ENABLED` | `true` |
| `WHATSAPP_VERIFICATION_ENABLED` | `true` with sandbox tester sign-in credentials for the selected provider |
| `DEV_OTP_ENABLED` | `false` |
| `PRIVATE_TEST_AUTH_ENABLED` | `false` |

Copy the actual project, environment and service UUIDs into the three `ECOCASH_RAILWAY_SANDBOX_*_ID` variables as literal values. The backend compares them with the Railway-provided identity. [Railway-provided variables](https://docs.railway.com/variables/reference)

Enter `ECOCASH_USERNAME`, `ECOCASH_PASSWORD`, `ECOCASH_MERCHANT_CODE`, `ECOCASH_MERCHANT_NUMBER`, `ECOCASH_MERCHANT_PIN`, `ECOCASH_TERMINAL_ID`, `ECOCASH_LOCATION`, `ECOCASH_SUPER_MERCHANT_NAME`, `ECOCASH_MERCHANT_NAME`, `ECOCASH_PURCHASE_CATEGORY`, and `ECOCASH_CHARGE_DESCRIPTION` as backend service variables using the sandbox merchant details. Seal secret values in Railway. Use a separate `JWT_ACCESS_SECRET` and a configured WhatsApp verification provider for the test riders, using the provider-specific variable names in `.env.example`. [Railway sealed variables](https://docs.railway.com/variables)

For initial setup, leave `ECOCASH_TOP_UP_ENABLED=false`, create the test riders through normal rider registration and WhatsApp verification, and record their profile IDs from the sandbox database. Set those IDs before enabling initiation. Use the provider's test payer number for payment testing. A successful lookup needs the expected amount and currency, matching payment and payer identity, and a valid EcoCash reference before the worker can post a credit.

## Android

Use the actual Railway HTTPS origin as `ECOCASH_SANDBOX_API_BASE_URL` with the opt-in debug flag. The sandbox app has its own package ID and uses the device's internet connection. Once the APK build is approved, run from `android-rider`.

```powershell
.\gradlew.bat -PECOCASH_SANDBOX_DEBUG=true -PECOCASH_SANDBOX_API_BASE_URL=https://riders-ecocash-sandbox.up.railway.app :app:assembleDebug
```

For Android Studio, put `ECOCASH_SANDBOX_API_BASE_URL=<assigned Railway HTTPS origin>` in `android-rider/local.properties`. Open `android-rider`, create a Gradle run configuration, and enter `:app:assembleDebug -PECOCASH_SANDBOX_DEBUG=true` in **Tasks and arguments**. The regular Android App configuration continues to use the standard build.

Verify a pending payment through the app and confirm that the same payment remains visible after a force-stop and reopen. Check the Railway reconciliation logs while the app is closed and confirm that the wallet balance and ledger remain unchanged until EcoCash supplies verified successful payment evidence.
