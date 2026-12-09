# FloodGate 01 validation plan

Record the observed result and evidence for each check at execution time. The simulated device validates cloud behavior. Hardware acceptance requires the bench and production sketches, physical inputs, and measured calibration.

## Local results

- The React production build passed TypeScript checking and Vite bundling.
- The Auth and Realtime Database emulator rules checks passed. They exercised anonymous and unassigned reads, role separation, command contention, matching and immutable acknowledgements, stale heartbeats and delayed requests.
- Headless Chrome verified protected sign-in, OPEN/CLOSE/AUTO acknowledgements, Water Monitoring history, Event Logs, viewer restrictions, admin pages, light mode, a 375 px viewport and the offline indicator after heartbeat expiry.
- The standalone bench sketch compiled for `esp32:esp32:esp32` with the listed ESP32 core and libraries. The application used 1,073,431 of 1,310,720 bytes of flash space and 49,948 bytes of static RAM.
- The ESP32-D0WD-V3 on COM3 accepted the upload and verified the firmware hash. After reset it responded to `sensor`, `stop` and `status`. GPIO33 read 0 across three unclassified snapshots. The physical water level was unknown and the sketch correctly withheld a threshold recommendation.

## Acceptance checks

| Phase | Test | Expected observation to verify | Failure diagnosis |
| --- | --- | --- | --- |
| 1 | Schema walkthrough | Every web field has one producer, and all timestamps have the same unit. Cross-check rules and model types. | Trace mismatches by path and field. |
| 2 | Unauthenticated access | Protected reads and writes are denied. Check HTTP or SDK permission errors. | Check for permissive ancestor rules and wrong namespace. |
| 2 | Roles and device separation | Viewer reads, operator commands, admin manages operator/viewer roles, device writes status. Check denial for self-promotion, viewer writes and device role writes. | Inspect UID, binding, effective role and action path. |
| 2–3 | Command race | Two operators issue simultaneous requests. One ID occupies the slot and only that ID is executable. | Compare transaction results, write rules and acknowledgements. |
| 3 | Web OPEN | Simulator switches to MANUAL and reports OPEN after acknowledgement. Compare requested and reported values. | Check pending ID, acknowledgement and simulator output. |
| 3 | Web CLOSE | Simulator switches to MANUAL and reports CLOSED. Match acknowledgement ID. | Check role, device binding and command expiry. |
| 3 | Web AUTO | Simulator reports AUTO after acknowledgement. | Compare mode and event history. |
| 3 | Command failure | Enter reject, then submit. UI displays REJECTED and the position remains as reported before the request. | Check acknowledgement path and failure event. |
| 3 | Offline display | Enter offline. Device becomes offline after 20 seconds and control is disabled while Firebase stays connected. | Compare lastSeen, server offset and Firebase connectivity indicator. |
| 3 | Telemetry and navigation | Confirm raw and percent samples, history updates, keyboard navigation, narrow layout, theme persistence and admin-only route. | Check live listeners, query indexes, viewport and role. |
| 4 | Component and ADC tests | Observe water ADC values, ADC pin scan, full servo sweep within safe travel, LED, buzzer and button independently. | Check wiring, power, GPIO modes and active levels. |
| 4 | Five-point calibration | Sample 40 readings per level, inspect summary statistics, polarity and wet/dry separation. Insufficient separation yields no threshold. | Check stable immersion, wiring, noise and intervals. |
| 4 | Wi-Fi and Firebase diagnostics | Observe IP and RSSI, reconnect, authenticate, round-trip a nonce and refresh token. No secrets appear in logs. | Check network, time, trust roots, project, binding and rules. |
| 5 | No water | Stable dry readings leave gate in its starting position. Observe ADC, latch and servo. | Compare calibrated dry band, polarity and threshold. |
| 5 | Brief water | Remove water before five seconds. Confirmation resets and servo stays idle. | Check smoothing latency and continuous timer reset. |
| 5 | Sustained water | Keep sensor wet for five seconds. Expect OPEN, indicators and an alert pattern. Time from first confirmed threshold crossing. | Inspect millis timing, actuator power and configured duration. |
| 5 | One activation | Hold water at the same level. Count one servo movement and alert. | Inspect the detection latch and position deduplication. |
| 5 | Fluctuating readings | Sweep around threshold. The hysteresis band limits toggles and dry excursions reset confirmation. | Check hysteresis polarity and smoothing. |
| 5 | Physical open and close | Short press from closed, then again from open. Observe OPEN then CLOSED in MANUAL. | Inspect debounce, wiring and press/release timestamps. |
| 5 | Physical AUTO | Hold three seconds. Mode changes once and release causes no toggle. | Check long-press latch and mode persistence. |
| 5 | Duplicate command | Poll the same command ID again and reboot where applicable. Movement count stays at one. | Inspect journal durability and acknowledged IDs. |
| 5–6 | Wi-Fi disconnect and reconnect | Local controls remain responsive. Cloud heartbeat expires and recovers when Wi-Fi returns. | Inspect network task, Wi-Fi events and heartbeat cadence. |
| 5–6 | Firebase unavailable and returns | Local control continues, cloud status goes stale, then fresh data and reconnection events appear. | Check HTTP timeout, retries, endpoint and outbox. |
| 5–6 | Token expiration | Force renewal near expiry and verify authorized requests resume without local timing disruption. | Check Secure Token response and refresh scheduling. |
| 5–6 | Restart or interrupted movement | Observe restored manual latch and approved restart behavior with UNKNOWN if movement was interrupted. | Inspect Preferences journal and boot positioning. |
| 5–6 | Invalid sensor readings | Disconnect or force an invalid sensor reading. Observe fault, confirmation reset and manual control availability. | Inspect calibrated valid bounds and sustained fault policy. |
| 6 | Real end-to-end control | Repeat OPEN, CLOSE and AUTO with the ESP32. Compare physical state, reported position, requested action and ack. | Check supply, linkage, stale heartbeat and identity mismatch. |
| 7 | Android contract | Future client authenticates with the same roles and correlates the same IDs. | Compare Android paths, rules and transaction behavior. |
| 8 | Camera contract | Future camera observations appear under a scoped path. Manual control retains precedence. | Inspect camera permissions and arbitration policy. |
