# Stationary pickup test on development

Use one consenting test customer, a test rider, one backend process and one device at a known entrance. No session is enabled by default. Deployment and APK creation require separate approval.

## Enable only for the test window

- On the development backend, both RIDERS_DEPLOY_ENV and RAILWAY_ENVIRONMENT_NAME must be development. RAILWAY_ENVIRONMENT must agree if present. Set GPS_TRACE_PHONE and GPS_TRACE_NAME to the exact registered E.164 phone and customer account name, ADMIN_DEVELOPER_TOOLS_OWNER_ID to the designated admin user UUID and GPS_TRACE_UNTIL to an ISO UTC time about one hour ahead.
- Open https://dev.riders.co.zw in a fresh tab, sign in with the designated account and open a new booking to trigger automatic pickup detection. Only that account receives gpsTraceUntil from GET /customers/me. The backend resolves the UUID from the development database and checks it on every trace request.
- For the actual Android arrival transition, an approved development build needs the Gradle property `gpsTraceUntil` set to the deadline in Unix milliseconds. Other variants use zero. Use it only on the test device. With an existing rider app the server can still capture the last reported rider fix after pickup confirmation. That fix can be stale.
- Retrieve `GET /admin/developer-tools/gps-traces` from the development backend with the owner admin bearer session. Use a private, non-caching client. Keep credentials and precise locations out of tickets, shared logs and screenshots.

Each attempt has a random UUID. A trace lasts up to one hour from its first event or until the test deadline, whichever comes first. The in-memory limit is 64 attempts and 96 events each. Restarting clears all traces. Multiple backend replicas can split a trace. Events are best effort and can arrive out of order. Use client sequence for browser events and receivedAt for server timestamps. Check the first attempt before continuing.

## Run 20 to 30 attempts

1. Keep the device stationary with the same permissions, network and orientation. Record the expected number separately. Start a fresh booking from Home 20 to 30 times. Wait for the pickup address to populate, then return to Home. Space attempts about 15 seconds apart. Do not book every attempt.
2. Check for reading, selected, reverse, google and outcome events. A rejected or superseded reading can end early. Record missing stages as missing data. Compare GPS timestamps to catch repeated fixes. Group attempts by exact selected latitude and longitude, then compare nearby fixes in metres and reported accuracy.
3. For each number, compare Google's zero-based index, placeId, types, locationType, components, geometry and distanceMetres. Match the PWA selection index to returnedIndex, which accounts for discarded candidates. The selection outcome reports number, source, address and reason. A separate outcome shows whether the result was applied.
4. On at least one incorrect result, edit only the number in place, pause one second and continue in the same booking without reloading. Compare correction, submitted and persisted. Check the label and coordinates separately, allowing for database rounding to seven decimal places. Persisted is taken from the successful transaction result or idempotent replay. Never select a replacement suggestion during this check.
5. For a test booking, have the assigned rider approach the pin and confirm pickup. Compare the arrival fix, displayed marker, radius and straight-line distance with the stored pickup. Compare the separate last-rider-location timestamp with pickup-confirmed. If arrival is absent, do not infer it from server location or button visibility.
6. Review before expiry. Close the test tab. Remove the temporary backend GPS settings at the end of testing. Keep only anonymized counts and distances.

## Interpret the results

- Identical queries with differing candidate orders demonstrate ranking variation. Compare full results because components can also change.
- Different GPS points with corresponding candidate changes support location sensitivity. Accuracy alone cannot prove the true position.
- An unchanged ordered input with a different selected index warrants investigating the client version, selection and stale responses. A stable first numbered candidate despite a closer alternative demonstrates the effect of the existing rule. Distance alone does not establish a correct house number.
- Compare the first stage where a pin changes. Separate deliberate place replacements from label corrections.
