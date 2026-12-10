# Admin and Customer PWA development deployment

## Environment boundaries

Use the permanent `development` Git branch for the Admin and Customer PWA development deployments and for the `backend` service in Railway `development`. The existing production projects continue to track `main`. The production origins are `https://admin.riders.co.zw`, `https://app.riders.co.zw` and `https://motorcycle-delivery-production.up.railway.app`.

Assign distinct, stable HTTPS domains to the development Admin and Customer PWA. Keep Vercel deployment protection enabled for development. Set `RIDERS_DEVELOPMENT_BACKEND_ORIGIN` to the Railway development HTTPS origin on both development builds. On a dedicated development project also set `RIDERS_DEPLOY_ENV=development`. Vercel must expose `VERCEL_GIT_COMMIT_REF` to builds that use preview branch variables. Keep `VITE_API_BASE_URL` unset on development builds. The Vercel configuration forwards API paths through each site's origin and refuses to build `development` with missing configuration or the existing production API origin.

On Railway use a private, fresh PostGIS database, a new `JWT_ACCESS_SECRET`, and development-specific provider credentials. Keep EcoCash and local authentication bypasses disabled. Use `backend` as the service root, `npm run build` to build, `npm run migrate:deploy` before releasing the service, and `npm run start:prod` to start it.

Set `ADMIN_WEB_ORIGIN` on Railway development to the exact development Admin HTTPS origin. Keep the existing production allowlist. The Customer PWA calls `/auth`, `/customers` and `/service-area` through its own Vercel origin. This needs no browser cross-origin access to Railway and no customer or wildcard origin in the Admin CORS allowlist.

## Enable Developer Tools

Provision the owner's active `ADMIN` account through the existing admin provisioning procedure for that database. Verify the record for `munatsimike@gmail.com` and use its immutable `users.id`. Set `ADMIN_DEVELOPER_TOOLS_OWNER_ID` on the Railway service. A fresh database will have its own owner ID. Keep the ID server-side and leave it blank until the record is verified.

Set `RIDERS_DEPLOY_ENV=development` on Railway development. When a production release is approved, use `RIDERS_DEPLOY_ENV=production` there. Set these six public origin values on each Railway deployment where the feature should be enabled.

| Variable | HTTPS origin |
| --- | --- |
| `RIDERS_DEVELOPMENT_ADMIN_ORIGIN` | Stable development Admin origin |
| `RIDERS_DEVELOPMENT_CUSTOMER_ORIGIN` | Stable development Customer PWA origin |
| `RIDERS_DEVELOPMENT_BACKEND_ORIGIN` | Railway development origin |
| `RIDERS_PRODUCTION_ADMIN_ORIGIN` | `https://admin.riders.co.zw` |
| `RIDERS_PRODUCTION_CUSTOMER_ORIGIN` | `https://app.riders.co.zw` |
| `RIDERS_PRODUCTION_BACKEND_ORIGIN` | `https://motorcycle-delivery-production.up.railway.app` |

Configure the development email provider before testing password and OTP sign-in. Verify that an anonymous request for `/admin/developer-tools` returns 401, an ordinary authenticated admin receives 403, and the owner receives only the current deployment details and the opposite Admin link. Verify the development browser session cannot authenticate to production and that links carry no credentials. Exercise the reverse direction after an approved production release.
