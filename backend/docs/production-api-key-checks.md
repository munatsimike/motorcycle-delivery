# Production API key checks

Do not rotate keys or change Railway variables while working through this list.
Do not add an IP restriction until the outbound address below is confirmed stable.

## Google Maps browser key

- Key source: `VITE_GOOGLE_MAPS_BROWSER_KEY` in the Customer PWA production build.
- Application restriction: HTTP referrers, only `https://app.riders.co.zw/*`.
- API restriction: Maps JavaScript API only.
- This key must not be allowed to call Geocoding or Places API (New).

## Android rider key

- Package name: `com.riders.rider`.
- Application restriction: Android apps, that package, and the SHA-1 fingerprint of the release signing certificate.
- API restriction: Maps SDK for Android only.
- Read the fingerprint from the release keystore. Do not commit the keystore or its passwords.

```text
keytool -list -v -keystore <release-keystore> -alias <release-alias>
```

Use the SHA-1 line. Google Cloud does not accept the SHA-256 fingerprint for this restriction.

## Backend Google key

- Environment variable: `GOOGLE_MAPS_API_KEY` on the API only.
- API restriction: Places API (New) and Geocoding API.
- Do not put this key in the Customer PWA, the Android app, or a `VITE_` / `EXPO_PUBLIC_` variable.
- Leave IP restriction unset until the Railway static outbound IP is confirmed.

## Geoapify key

- Environment variable: `GEOAPIFY_API_KEY` on the API only.
- Used for Routing and Static Maps. The API returns map images itself and does not give the key to clients.
- Apply the tightest server restriction Geoapify offers. If that is an IP allow list, wait for the confirmed Railway outbound IP.
- Set a usage quota and a billing alert in the Geoapify dashboard.

## Railway outbound IP

- Confirm whether the production API service has a static outbound IP.
- Record that address before any Google or Geoapify IP restriction.
- A changing address would block Places, Geocoding, and routing if an IP restriction were applied first.

## Quotas and alerts

- Google Cloud: quota and a budget alert on the browser key, the Android key, and the backend key.
- Geoapify: monthly quota and a billing alert.
- The application limits signed-in address lookups to 90 per account per 10 minutes, and map previews to 30 per account per 10 minutes. Those counters live in one API process. A restart clears them, and each extra instance allows another full budget.

## Swagger

- Production must keep `NODE_ENV=production`.
- `SWAGGER_ENABLED=true` does not turn documentation on in production.
- `GET /api/docs` and `GET /api/docs-json` should stay 404.
