# ESP32 bench calibration

Use ESP32 Arduino core 3.3.12, ESP32Servo 3.2.1, and ArduinoJson 7.4.3. The other firmware libraries ship with the core. Install the versions using Arduino IDE Boards Manager and Library Manager. Select ESP32 Dev Module for the generic ESP32 development board, or the matching board for your specific module. Open `firmware/BenchCalibration/BenchCalibration.ino`. This sketch can be compiled independently using:

```powershell
arduino-cli compile --fqbn esp32:esp32:esp32 firmware/BenchCalibration
```

Connect the sensor to GPIO33, servo signal to GPIO19, switch from GPIO18 to GND, LED with a series resistor to GPIO17, and the active buzzer input to GPIO15. Verify the buzzer does not change boot strapping. Keep the sensor's analog output within ESP32 input limits. Use common ground and a regulated 5 V servo supply as needed. Disconnect the mechanical linkage before testing the full 0–180° sweep. Upload the bench sketch and open Serial Monitor at 115200 baud with Newline or Both NL & CR.

## Component checks and measurements

The initial wet detection threshold for FloodGate 01 is **1000 ADC counts or higher** on GPIO33. Verify separation at the dry and lowest desired wet levels before enabling automatic movement. The clearing threshold and percentage calibration depend on the bench readings.

1. Enter `help` for the full command list. Use `sensor` to check GPIO33 and ADC1 candidate pins. Unconnected ADC pins can fluctuate. Use `servo`, `led`, `buzzer` and `button` to check the components, or use `all` for the combined routine. Enter `stop` after running an individual test.
2. Enter `cal`. Set reproducible dry, 25%, 50%, 75% and 100% sensor immersion points. Let the reading stabilize at each point and enter `go`. The sketch captures 40 averaged readings per point, then prints the mean, median, population standard deviation, minimum, maximum and range. The threshold recommendation requires ordered medians and separated observed dry and wet bands. Repeat under representative water and noise conditions before adopting a threshold.
3. Use numeric servo commands to confirm working open and closed angles with the planned linkage travel. Record those angles, the five medians, the recommended threshold and hysteresis, sensor polarity and the observed LED/buzzer polarity. A diagnostic sweep confirms movement only when someone observes the servo.

## Authenticated HTTPS tests

1. Follow the Firebase setup in the repository README. Enter `config` and provide SSID, Wi-Fi password, HTTPS database root URL, Firebase Web API key, dedicated device email and password as prompted. Inputs are entered directly into the local Serial Monitor and held in RAM until reset. Enter `!cancel` to leave entry mode.
2. Enter `ca`. Send the PEM roots for the verified server chains for `identitytoolkit.googleapis.com`, `securetoken.googleapis.com` and your actual RTDB hostname as individual newline-terminated PEM lines, then send `END`. Roots can be updated through Serial. Obtain them from the issuing CA and check them against the chains on your deployment. [Google Trust Services repository](https://pki.goog/repository/)
3. Enter `cloud` to connect, verify disconnect/reconnect, sign in, refresh immediately, and write and read back a nonce. Use `wifi`, `firebase`, `refresh`, `testwrite` and `testread` for individual tests. Network diagnostics are bounded synchronous operations and can pause the serial command loop while running.
4. Enter `status` and save the sanitized report. Verify the matching nonce readback, IP/RSSI, Wi-Fi reconnection and Auth refresh results. If TLS fails, check time synchronization, hostnames and CA roots. If RTDB denies the diagnostic record, verify the deployed rules and the dedicated UID under `deviceBindings/floodgate_01`. If Auth rejects sign-in, check Email/Password is enabled and the API key matches the device account’s project.
