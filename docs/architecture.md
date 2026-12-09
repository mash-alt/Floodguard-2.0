# FloodGate 01 architecture

The ESP32 owns gate decisions. The control loop samples GPIO33, smooths ADC readings, applies calibrated polarity and hysteresis, then opens the gate once after five continuous seconds of detection by default. GPIO18 short press toggles the commanded position and latches MANUAL. A three-second hold selects AUTO. In AUTO, the gate stays open after a trigger until manually closed. Manual mode survives a restart. Entering AUTO starts a fresh confirmation window. Invalid calibration or a sustained sensor fault inhibits automatic movement, clears confirmation, and reports the fault. Local manual control continues through network failures.

GPIO19 drives the servo, GPIO17 drives the LED, and GPIO15 drives the buzzer. Verify GPIO15 boot behavior and output polarity at the bench. Supply the servo separately as needed and tie grounds together. The SG90 has no position feedback. Report OPEN or CLOSED as the firmware's commanded position after the configured travel time, with UNKNOWN before the first completed positioning operation. Bench-test the linkage unloaded before connecting a gate.

## Realtime Database contract

Paths below are relative to `devices/floodgate_01`.

| Path | Contents |
| --- | --- |
| status | gatePosition (OPEN, CLOSED, UNKNOWN), controlMode (AUTO, MANUAL), waterDetected, waterLevelRaw, optional waterLevelPercent, confirmingSince (server-time estimate in ms, or 0), sensorFault, wifiConnected, online, lastSeen, optional lastCommandId |
| telemetry/latest | raw, optional percentage, timestamp |
| telemetry/history/{pushId} | Same shape as latest. Sample periodically and query the newest 120 by timestamp. |
| commands/pending | commandId (Firebase push key), action (OPEN, CLOSE, AUTO), timestamp (creation time adjusted by Firebase server offset), issuedBy (Auth UID) |
| commands/acknowledgements/{commandId} | action, result (APPLIED, REJECTED, FAILED), timestamp, optional detail |
| events/{pushId} | type, message, timestamp |
| config | thresholdRaw, hysteresisRaw, confirmationMs, openAngle, closedAngle, buzzerEnabled, buzzerMs |
| diagnostics/roundTrip | nonce and timestamp, scoped to the dedicated device |

All timestamps are Unix milliseconds. Firmware uses millis() for elapsed control timing. Publish heartbeat every 5 seconds, and consider it stale after 20 seconds. Publish live telemetry at most once per second and history every 15 seconds. Designate retention before continuous deployment. The UI queries bounded windows but RTDB does not prune stored records automatically. Device disconnection is inferred from heartbeat expiry while the device is unreachable. Persist a DEVICE_DISCONNECTED event with the observed time range when firmware reconnects. Events also include WATER_DETECTED, AUTO_OPEN, MANUAL_OPEN, MANUAL_CLOSE, MODE_CHANGED and COMMAND_FAILED.

## Command lifecycle

Operators and admins acquire one pending slot with an RTDB transaction. A requester waits for server commit and correlates the acknowledgement by ID. The request keeps its creation timestamp during retries. Rules reject arrivals more than five seconds after creation or without a fresh heartbeat. The slot becomes reusable after a matching acknowledgement or after 30 seconds. Firmware rejects expired or malformed requests, keeps a durable command journal, and rechecks the slot and expiry before applying an action. A physical input takes precedence over an in-flight cloud operation. A reboot during movement leaves an ambiguous physical position. Firmware should report UNKNOWN and acknowledge the interrupted command as failed rather than replaying it. Keep ack records immutable and retry idempotently by reading the existing record. Publish acknowledgement and updated status together after processing when connectivity allows. The UI distinguishes the last reported position, requested action, acknowledgement and missing acknowledgement. A timeout means the outcome is unknown.

## Identity and transport

Email/password Firebase Auth for humans and a dedicated device account. `userRoles/{uid}/role` authorizes humans. `deviceBindings/floodgate_01` holds the dedicated Auth UID, provisioned by a trusted Firebase administrator. Device and human privileges are mutually exclusive. The first admin is bootstrapped in Firebase Console. In-app admin management covers roles of existing Authentication accounts. An administrator creates, disables, or resets accounts through Firebase Console.

Web and future Android use official SDKs. Firmware signs in via Identity Toolkit `accounts:signInWithPassword`, refreshes via Secure Token `/v1/token` before expiry, and uses ID tokens with RTDB REST. Keep HTTPS on a separate network task with bounded timeouts and backoff. Synchronize time and use trusted CA validation. Keep credentials in local provisioning storage and redact tokens and passwords from logs. Future camera observations require their own scoped path and identity.
