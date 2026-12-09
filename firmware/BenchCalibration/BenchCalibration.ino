// BenchCalibration.ino
// Standalone bench test for every FloodGate 01 component so you can confirm each
// one produces a usable output. It does NOT include, call, or modify FloodGate.ino.
// Upload this sketch on its own, run the checks, then re-upload your main sketch.
//
// Pin assignments mirror FloodGate.ino and must stay in sync with it.
// The water sensor is confirmed on GPIO33.
//   water sensor  WATER_SENSOR_PIN  33  (analog, confirmed)
//   servo         SERVO_PIN         19
//   reset button  SWITCH_PIN        18  (INPUT_PULLUP, switch to GND)
//   LED           GREEN_LED_PIN     17
//   buzzer        BUZZER_PIN        15  (active buzzer)
//
// Open Serial Monitor at 115200 baud and type the commands from "help".

#include <ESP32Servo.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <time.h>
#include <math.h>
#include <string.h>

#define SERVO_PIN 19
#define SWITCH_PIN 18
#define GREEN_LED_PIN 17
#define BUZZER_PIN 15
#define WATER_SENSOR_PIN 33

// Optional sanity scan. The sensor is on GPIO33; these extra ADC1 pins are only
// shown so you can confirm no stray signal appears elsewhere. 34/35/36/39 are
// input-only; 32/33 are general ADC1 inputs.
static const int kAdcPins[] = {32, 33, 34, 35, 36, 39};
static const int kAdcCount = sizeof(kAdcPins) / sizeof(kAdcPins[0]);

Servo servo;
bool sensorRun = false, servoRun = false, ledRun = false, buzzerRun = false;

enum BenchMode { MODE_IDLE, MODE_SENSOR, MODE_SERVO, MODE_LED, MODE_BUZZER, MODE_BUTTON, MODE_CAL };
BenchMode mode = MODE_IDLE;

bool ledActiveHigh = true;
bool buzzerActiveHigh = true;

int servoAngle = 90;
bool sweepUp = true;
int lastServoReport = 90;

bool blinkState = false;
bool buzzState = false;
unsigned long lastBlink = 0;
unsigned long lastBuzz = 0;
unsigned long lastSensor = 0;
unsigned long lastButtonReport = 0;

bool lastRaw = HIGH;
bool stable = HIGH;
unsigned long changedAt = 0;
unsigned long pressCount = 0;

int adcMin[kAdcCount];
int adcMax[kAdcCount];

// Five-point water calibration: 0, 25, 50, 75, 100 percent.
struct CalSample {
  int level;          // target percentage
  bool captured;
  int count;
  double mean, median, sd, min, max, range;
};
static const int kCalCount = 5;
static const int kCalSamples = 40;   // readings averaged per level
static const int kCalLevels[kCalCount] = {0, 25, 50, 75, 100};
CalSample calResults[kCalCount];
int calLevel = -1;                   // current level awaiting "go", -1 = idle

void printHelp() {
  Serial.println("  config / ca  enter cloud configuration and PEM roots");
  Serial.println("  wifi / firebase / refresh / testwrite / testread / cloud / status");
  Serial.println();
  Serial.println("=== FloodGate component bench ===");
  Serial.println("  help / h   show this menu");
  Serial.println("  sensor / s continuous ADC read of candidate pins (dip probe to find range)");
  Serial.println("  servo / g  sweep servo 0 -> 180 -> 0");
  Serial.println("  led / l    blink LED every 500 ms");
  Serial.println("  buzzer / z beep buzzer every 500 ms");
  Serial.println("  button / b report debounced button presses");
  Serial.println("  cal / stats 5-level water stats: 0/25/50/75/100% (mean median sd min max range)");
  Serial.println("  go         capture samples for the current cal level");
  Serial.println("  abort      cancel the cal capture");
  Serial.println("  all / a    run every component check once");
  Serial.println("  open / o   move servo to open angle (90)");
  Serial.println("  close / c  move servo to closed angle (0)");
  Serial.println("  0-180      move servo to that angle");
  Serial.println("  polarity / p toggle LED+buzzer active HIGH/LOW");
  Serial.println("  reset / r  reset sensor min/max tracking");
  Serial.println("  stop / x   stop current test, all outputs off");
  Serial.println();
  Serial.printf("Water sensor: GPIO%d (confirmed). The list below is a sanity scan.\n", WATER_SENSOR_PIN);
}

int readAvg(int pin) {
  long sum = 0;
  for (int i = 0; i < 20; ++i) {
    sum += analogRead(pin);
    delayMicroseconds(200);
  }
  return int(sum / 20);
}

void setLed(bool on) { digitalWrite(GREEN_LED_PIN, (on == ledActiveHigh) ? HIGH : LOW); }
void setBuzzer(bool on) { digitalWrite(BUZZER_PIN, (on == buzzerActiveHigh) ? HIGH : LOW); }

void allOutputsOff() {
  setLed(false);
  setBuzzer(false);
}

void resetAdc() {
  for (int i = 0; i < kAdcCount; ++i) { adcMin[i] = 4095; adcMax[i] = 0; }
  Serial.println("[SENSOR] min/max tracking reset");
}

void pollButton() {
  const bool raw = digitalRead(SWITCH_PIN);
  if (raw != lastRaw) { lastRaw = raw; changedAt = millis(); }
  if (millis() - changedAt >= 30 && raw != stable) {
    stable = raw;
    if (stable == LOW) { ++pressCount; Serial.printf("[BUTTON] press #%lu\n", pressCount); }
    else Serial.println("[BUTTON] released");
  }
}

void printSensor() {
  sensorRun = true;
  Serial.println("[SENSOR] averaged ADC (20 samples, 12-bit):");
  for (int i = 0; i < kAdcCount; ++i) {
    const int v = readAvg(kAdcPins[i]);
    if (v < adcMin[i]) adcMin[i] = v;
    if (v > adcMax[i]) adcMax[i] = v;
    Serial.printf("  GPIO%-2d now=%-4d min=%-4d max=%-4d range=%-4d%s\n",
                  kAdcPins[i], v, adcMin[i], adcMax[i], adcMax[i] - adcMin[i],
                  kAdcPins[i] == WATER_SENSOR_PIN ? "  <- configured sensor" : "");
  }
}

int compareInts(const void* a, const void* b) {
  return (*(const int*)a) - (*(const int*)b);
}

// Capture one level: kCalSamples averaged readings, then mean/median/SD/min/max/range.
void captureLevel(int level) {
  CalSample& r = calResults[level];
  r.level = kCalLevels[level];
  r.captured = true;
  r.count = kCalSamples;

  int values[kCalSamples];
  double sum = 0;
  int lo = 4095, hi = 0;
  for (int i = 0; i < kCalSamples; ++i) {
    const int v = readAvg(WATER_SENSOR_PIN);
    values[i] = v;
    sum += v;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
    delay(20);
  }

  r.mean = sum / kCalSamples;
  qsort(values, kCalSamples, sizeof(int), compareInts);
  r.median = (kCalSamples % 2) ? values[kCalSamples / 2]
                              : (values[kCalSamples / 2 - 1] + values[kCalSamples / 2]) / 2.0;
  double variance = 0;
  for (int i = 0; i < kCalSamples; ++i) { const double d = values[i] - r.mean; variance += d * d; }
  r.sd = sqrt(variance / kCalSamples);
  r.min = lo;
  r.max = hi;
  r.range = hi - lo;

  Serial.printf("[CAL %3d%%] n=%d mean=%.2f median=%.1f sd=%.2f min=%d max=%d range=%d\n",
                r.level, r.count, r.mean, r.median, r.sd, (int)r.min, (int)r.max, (int)r.range);
}

void resetCal() {
  for (int i = 0; i < kCalCount; ++i) calResults[i] = CalSample{kCalLevels[i], false, 0, 0, 0, 0, 0, 0, 0};
  calLevel = -1;
}

void printCalSummary() {
  Serial.println();
  Serial.println("[CAL] Summary (GPIO" + String(WATER_SENSOR_PIN) + ")");
  Serial.println("  level   n     mean   median      sd    min    max  range");
  for (int i = 0; i < kCalCount; ++i) {
    CalSample& r = calResults[i];
    if (!r.captured) { Serial.printf("  %3d%%    -        -        -       -      -      -      -\n", r.level); continue; }
    Serial.printf("  %3d%%  %3d %7.2f %8.1f %7.2f %5d %6d %6d\n",
                  r.level, r.count, r.mean, r.median, r.sd, (int)r.min, (int)r.max, (int)r.range);
  }
  bool complete = true;
  for (int i = 0; i < kCalCount; ++i) if (!calResults[i].captured) complete = false;
  if (!complete) Serial.println("[CAL] Not all levels captured yet. Set the water and type go.");
}

void startCal() {
  mode = MODE_CAL;
  allOutputsOff();
  resetCal();
  Serial.println();
  Serial.println("=== 5-POINT WATER CALIBRATION ===");
  Serial.printf("For each level set the water, then type go. %d samples per level.\n", kCalSamples);
  calLevel = 0;
  Serial.printf("[CAL] Set water to %d%%, then type go (or abort).\n", kCalLevels[calLevel]);
}

void sweepStep() {
  servoRun = true;
  static unsigned long last = 0;
  if (millis() - last < 20) return;
  last = millis();
  servoAngle += sweepUp ? 2 : -2;
  if (servoAngle >= 180) { servoAngle = 180; sweepUp = false; }
  if (servoAngle <= 0) { servoAngle = 0; sweepUp = true; }
  servo.write(servoAngle);
  if (abs(servoAngle - lastServoReport) >= 10) {
    lastServoReport = servoAngle;
    Serial.printf("[SERVO] %d deg\n", servoAngle);
  }
}

void runAll() {
  servoRun = ledRun = buzzerRun = true;
  Serial.println();
  Serial.println("=== FULL COMPONENT CHECK ===");

  Serial.println("[1/5] Water sensor snapshot:");
  printSensor();

  Serial.println("[2/5] LED: on 1.5s, then blink 4x");
  setLed(true); delay(1500); setLed(false); delay(200);
  for (int i = 0; i < 4; ++i) { setLed(true); delay(150); setLed(false); delay(150); }

  Serial.println("[3/5] Buzzer: 3 beeps");
  for (int i = 0; i < 3; ++i) { setBuzzer(true); delay(200); setBuzzer(false); delay(200); }

  Serial.println("[4/5] Servo sweep 0 -> 180 -> 0 (watch travel)");
  for (int a = 0; a <= 180; a += 2) { servo.write(a); pollButton(); delay(15); }
  for (int a = 180; a >= 0; a -= 2) { servo.write(a); pollButton(); delay(15); }
  servo.write(90);

  Serial.println("[5/5] Button: press within 5s");
  const unsigned long startPresses = pressCount;
  const unsigned long end = millis() + 5000;
  while (millis() < end) { pollButton(); delay(5); }
  Serial.printf("[BUTTON] presses during window: %lu\n", pressCount - startPresses);

  Serial.println("=== CHECK COMPLETE. Re-upload your main sketch. ===");
}


enum class InputField { Command, Ssid, WifiPassword, DbUrl, ApiKey, Email, DevicePassword, Certificate };
InputField inputField = InputField::Command;
String wifiSsid, wifiPassword, dbUrl, apiKey, deviceEmail, devicePassword, rootCa, caDraft;
String idToken, refreshToken, lastNonce;
bool wifiPass = false, reconnectPass = false, authPass = false, refreshPass = false;
bool writePass = false, readPass = false;
uint32_t tokenStart = 0, tokenLifetimeMs = 0;

const char* result(bool pass) { return pass ? "PASS" : "pending or failed"; }

bool connectWifi() {
  if (wifiSsid.isEmpty()) { Serial.println("[WI-FI] Set credentials with config."); return false; }
  WiFi.mode(WIFI_STA);
  WiFi.begin(wifiSsid.c_str(), wifiPassword.c_str());
  const uint32_t started = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - started < 12000) {
    pollButton();
    delay(25);
  }
  if (WiFi.status() != WL_CONNECTED) {
    Serial.printf("[WI-FI] Connection timed out. Status %d\n", WiFi.status());
    return false;
  }
  Serial.printf("[WI-FI] IP %s, RSSI %ld dBm\n", WiFi.localIP().toString().c_str(), (long)WiFi.RSSI());
  return true;
}

void testWifi() {
  wifiPass = connectWifi();
  reconnectPass = false;
  if (!wifiPass) return;
  WiFi.disconnect();
  const uint32_t started = millis();
  while (WiFi.status() == WL_CONNECTED && millis() - started < 2000) delay(20);
  if (WiFi.status() == WL_CONNECTED) { Serial.println("[WI-FI] Disconnect not observed."); return; }
  Serial.println("[WI-FI] Disconnect observed. Reconnecting.");
  reconnectPass = connectWifi();
}

bool readyForHttps() {
  if (WiFi.status() != WL_CONNECTED && !connectWifi()) return false;
  if (rootCa.isEmpty()) { Serial.println("[TLS] Install trusted PEM roots with ca."); return false; }
  if (time(nullptr) >= 1700000000) return true;
  configTime(0, 0, "time.google.com", "pool.ntp.org");
  const uint32_t started = millis();
  while (time(nullptr) < 1700000000 && millis() - started < 12000) {
    pollButton();
    delay(25);
  }
  if (time(nullptr) >= 1700000000) return true;
  Serial.println("[TLS] Clock synchronization failed.");
  return false;
}

void printCloudError(int status, JsonVariantConst error) {
  Serial.printf("[HTTPS] Request failed: %d", status);
  String message = error.is<const char*>() ? error.as<String>() : error["message"].as<String>();
  bool identifier = !message.isEmpty() && message.length() <= 60;
  for (char c : message) {
    if (!((c >= 'A' && c <= 'Z') || c == '_' || (c >= '0' && c <= '9'))) identifier = false;
  }
  if (identifier || message == "Permission denied" || message == "Invalid auth token.") {
    Serial.printf(" (%s)", message.c_str());
  }
  Serial.println();
}

int request(const String& url, const char* method, const String& body, const char* contentType, JsonDocument& reply) {
  WiFiClientSecure client;
  client.setCACert(rootCa.c_str());
  client.setHandshakeTimeout(8);
  HTTPClient http;
  http.setConnectTimeout(5000);
  http.setTimeout(5000);
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  if (!http.begin(client, url)) { Serial.println("[HTTPS] Could not open URL."); return -1; }
  if (*contentType) http.addHeader("Content-Type", contentType);
  const int status = http.sendRequest(method, body);
  if (status > 0) {
    const String data = http.getString();
    if (deserializeJson(reply, data)) {
      Serial.printf("[HTTPS] HTTP %d returned an unreadable JSON response.\n", status);
      http.end();
      return -1;
    }
  }
  if (status < 200 || status >= 300) printCloudError(status, reply["error"]);
  http.end();
  return status;
}

bool storeTokens(JsonDocument& reply, bool refresh) {
  const char* idKey = refresh ? "id_token" : "idToken";
  const char* refreshKey = refresh ? "refresh_token" : "refreshToken";
  const char* expiresKey = refresh ? "expires_in" : "expiresIn";
  const unsigned long seconds = reply[expiresKey].as<String>().toInt();
  String nextId = reply[idKey].as<String>();
  String nextRefresh = reply[refreshKey].as<String>();
  if (seconds < 60 || seconds > 86400 || nextId.isEmpty() || nextRefresh.isEmpty()) {
    Serial.println("[AUTH] Token response is incomplete.");
    return false;
  }
  idToken = nextId;
  refreshToken = nextRefresh;
  tokenStart = millis();
  tokenLifetimeMs = seconds * 1000;
  return true;
}

bool signIn() {
  idToken = "";
  refreshToken = "";
  authPass = false;
  if (apiKey.isEmpty() || deviceEmail.isEmpty() || devicePassword.isEmpty()) {
    Serial.println("[AUTH] Configure the API key and dedicated device account.");
    return false;
  }
  if (!readyForHttps()) return false;
  JsonDocument data, reply;
  data["email"] = deviceEmail;
  data["password"] = devicePassword;
  data["returnSecureToken"] = true;
  String body;
  serializeJson(data, body);
  const int status = request("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + apiKey,
                             "POST", body, "application/json", reply);
  authPass = status == 200 && storeTokens(reply, false);
  Serial.printf("[AUTH] Sign-in: %s\n", result(authPass));
  return authPass;
}

String formEncode(const String& value) {
  String encoded;
  encoded.reserve(value.length() * 3);
  const char hex[] = "0123456789ABCDEF";
  for (unsigned char c : value) {
    if (isalnum(c) || c == '-' || c == '_' || c == '.') encoded += char(c);
    else { encoded += '%'; encoded += hex[c >> 4]; encoded += hex[c & 15]; }
  }
  return encoded;
}

bool refreshAuth() {
  refreshPass = false;
  if (refreshToken.isEmpty() || !readyForHttps()) return false;
  JsonDocument reply;
  const int status = request("https://securetoken.googleapis.com/v1/token?key=" + apiKey, "POST",
                             "grant_type=refresh_token&refresh_token=" + formEncode(refreshToken),
                             "application/x-www-form-urlencoded", reply);
  refreshPass = status == 200 && storeTokens(reply, true);
  Serial.printf("[AUTH] Refresh: %s\n", result(refreshPass));
  return refreshPass;
}

bool databaseTest(bool write) {
  bool& passed = write ? writePass : readPass;
  passed = false;
  if (dbUrl.isEmpty()) { Serial.println("[RTDB] Configure the HTTPS database URL."); return false; }
  if (!write && lastNonce.isEmpty()) { Serial.println("[RTDB] Run testwrite first."); return false; }
  if (!readyForHttps()) return false;
  if (idToken.isEmpty() && !signIn()) return false;
  if (millis() - tokenStart >= tokenLifetimeMs - 60000 && !refreshAuth() && !signIn()) return false;
  JsonDocument data, reply;
  String body;
  String nonce;
  if (write) {
    char nonceBuffer[24];
    snprintf(nonceBuffer, sizeof(nonceBuffer), "%08lx%08lx", (unsigned long)esp_random(), (unsigned long)esp_random());
    nonce = nonceBuffer;
    data["nonce"] = nonce;
    data["timestamp"][".sv"] = "timestamp";
    serializeJson(data, body);
  }
  const String path = dbUrl + "/devices/floodgate_01/diagnostics/roundTrip.json?auth=";
  int status = request(path + idToken, write ? "PUT" : "GET", body, write ? "application/json" : "", reply);
  if ((status == 401 || status == 403) && (refreshAuth() || signIn())) {
    status = request(path + idToken, write ? "PUT" : "GET", body, write ? "application/json" : "", reply);
  }
  passed = status == 200 && reply["nonce"].as<String>() == (write ? nonce : lastNonce) && reply["timestamp"].as<double>() > 0;
  if (write && passed) lastNonce = nonce;
  Serial.printf("[RTDB] %s: %s\n", write ? "Write" : "Read and verify", result(passed));
  return passed;
}

bool validDbUrl(String& url) {
  while (url.endsWith("/")) url.remove(url.length() - 1);
  if (!url.startsWith("https://")) return false;
  const String host = url.substring(8);
  if (!host.endsWith(".firebaseio.com") && !host.endsWith(".firebasedatabase.app")) return false;
  for (char c : host) if (!isalnum((unsigned char)c) && c != '-' && c != '.') return false;
  return true;
}

void printReport() {
  printCalSummary();
  bool complete = true;
  for (const CalSample& sample : calResults) complete &= sample.captured;
  if (complete) {
    const bool increases = calResults[4].median > calResults[0].median;
    const int direction = increases ? 1 : -1;
    bool monotonic = true;
    for (int i = 1; i < kCalCount; ++i) {
      monotonic &= direction * (calResults[i].median - calResults[i - 1].median) > 0;
    }
    const int dry = increases ? calResults[0].max : -calResults[0].min;
    int wet = increases ? calResults[1].min : -calResults[1].max;
    for (int i = 2; i < kCalCount; ++i) {
      wet = min(wet, increases ? (int)calResults[i].min : -(int)calResults[i].max);
    }
    if (monotonic && wet - dry >= 6) {
      const int threshold = dry + (wet - dry) / 2;
      Serial.printf("[CAL] Recommended threshold=%d ADC, hysteresis=%d ADC, wet readings %s.\n",
                    threshold * direction, max(1, (wet - dry) / 4), increases ? "increase" : "decrease");
      Serial.print("[CAL] Medians (0/25/50/75/100%):");
      for (const CalSample& sample : calResults) Serial.printf(" %.1f", sample.median);
      Serial.println();
    } else Serial.println("[CAL] Threshold unavailable. Check monotonicity and wet/dry separation.");
  } else Serial.println("[CAL] Threshold unavailable until all five levels are captured.");
  Serial.printf("[BENCH] ADC sampled=%s, servo=%s, LED=%s, buzzer=%s, button presses=%lu.\n",
                sensorRun ? "yes" : "pending", servoRun ? "exercised" : "pending",
                ledRun ? "exercised" : "pending", buzzerRun ? "exercised" : "pending", pressCount);
  Serial.println("[BENCH] Verify visible travel, light and audible output at the bench.");
  Serial.printf("[WI-FI] Connect: %s. Reconnect: %s. Current status: %d.\n",
                result(wifiPass), result(reconnectPass), WiFi.status());
  Serial.printf("[CLOUD] Sign-in: %s. Refresh: %s. Write: %s. Readback: %s.\n",
                result(authPass), result(refreshPass), result(writePass), result(readPass));
}

bool handleInput(String line) {
  if (inputField == InputField::Command) return false;
  line.replace("\r", "");
  if (line == "!cancel") {
    caDraft = "";
    inputField = InputField::Command;
    Serial.println("[CONFIG] Entry cancelled.");
    return true;
  }
  switch (inputField) {
    case InputField::Ssid:
      if (line.isEmpty() || line.length() > 32) { Serial.println("Enter a 1–32 byte Wi-Fi SSID:"); break; }
      wifiSsid = line; inputField = InputField::WifiPassword; Serial.println("Enter Wi-Fi password:"); break;
    case InputField::WifiPassword:
      if (line.length() > 63) { Serial.println("Enter a Wi-Fi password of up to 63 bytes:"); break; }
      wifiPassword = line; inputField = InputField::DbUrl; Serial.println("Enter Firebase HTTPS database URL:"); break;
    case InputField::DbUrl:
      line.trim();
      if (!validDbUrl(line)) { Serial.println("Enter a valid Firebase RTDB instance URL without a path:"); break; }
      dbUrl = line; inputField = InputField::ApiKey; Serial.println("Enter Firebase Web API key:"); break;
    case InputField::ApiKey: {
      line.trim();
      bool valid = !line.isEmpty();
      for (char c : line) if (!isalnum((unsigned char)c) && c != '-' && c != '_') valid = false;
      if (!valid) { Serial.println("Enter a valid Firebase Web API key:"); break; }
      apiKey = line; inputField = InputField::Email; Serial.println("Enter dedicated device email:"); break;
    }
    case InputField::Email:
      line.trim();
      if (line.indexOf('@') < 1) { Serial.println("Enter a valid device email:"); break; }
      deviceEmail = line; inputField = InputField::DevicePassword; Serial.println("Enter device password:"); break;
    case InputField::DevicePassword:
      if (line.isEmpty() || line.length() > 256) { Serial.println("Enter a device password of up to 256 bytes:"); break; }
      devicePassword = line; inputField = InputField::Command;
      Serial.println("[CONFIG] Stored for this session. Type ca to load trusted PEM roots.");
      break;
    case InputField::Certificate:
      line.trim();
      if (line == "END") {
        inputField = InputField::Command;
        if (caDraft.startsWith("-----BEGIN CERTIFICATE-----\n") && caDraft.endsWith("-----END CERTIFICATE-----\n")) {
          rootCa = caDraft;
          Serial.println("[TLS] PEM loaded for this session.");
        } else Serial.println("[TLS] Invalid PEM framing.");
        caDraft = "";
      } else if (caDraft.length() + line.length() + 1 <= 12000) {
        caDraft += line;
        caDraft += '\n';
      } else {
        caDraft = "";
        inputField = InputField::Command;
        Serial.println("[TLS] PEM exceeded 12000 bytes.");
      }
      break;
    case InputField::Command: break;
  }
  return true;
}

bool handleCloudCommand(const String& key) {
  if (key == "wifi" || key == "firebase" || key == "refresh" ||
      key == "testwrite" || key == "testread" || key == "cloud" || key == "config" || key == "ca") {
    mode = MODE_IDLE;
    calLevel = -1;
    allOutputsOff();
  }
  if (key == "config") {
    WiFi.disconnect();
    wifiSsid = wifiPassword = dbUrl = apiKey = deviceEmail = devicePassword = "";
    idToken = refreshToken = lastNonce = "";
    wifiPass = reconnectPass = authPass = refreshPass = writePass = readPass = false;
    inputField = InputField::Ssid;
    Serial.println("Enter Wi-Fi SSID. Type !cancel at any prompt to exit.");
  } else if (key == "ca") {
    caDraft = "";
    inputField = InputField::Certificate;
    Serial.println("Send PEM root certificates, then END on its own line.");
  } else if (key == "wifi") testWifi();
  else if (key == "firebase") signIn();
  else if (key == "refresh") refreshAuth();
  else if (key == "testwrite") databaseTest(true);
  else if (key == "testread") databaseTest(false);
  else if (key == "status") printReport();
  else if (key == "cloud") {
    testWifi();
    if (wifiPass && signIn()) {
      refreshAuth();
      if (databaseTest(true)) databaseTest(false);
    }
    printReport();
  } else return false;
  return true;
}

void handleCommand(String cmd) {
  if (handleInput(cmd)) return;
  cmd.trim();
  if (cmd.length() == 0) return;
  String key = cmd;
  key.toLowerCase();

  if (handleCloudCommand(key)) return;
  if (key == "h" || key == "help") { printHelp(); }
  else if (key == "x" || key == "stop") { mode = MODE_IDLE; calLevel = -1; allOutputsOff(); Serial.println("[MODE] idle, outputs off"); }
  else if (key == "cal" || key == "stats") { startCal(); }
  else if (key == "go") {
    if (calLevel < 0 || calLevel >= kCalCount) { Serial.println("[CAL] Not capturing. Type cal to begin."); }
    else {
      captureLevel(calLevel);
      ++calLevel;
      if (calLevel < kCalCount) Serial.printf("[CAL] Set water to %d%%, then type go (or abort).\n", kCalLevels[calLevel]);
      else { calLevel = -1; mode = MODE_IDLE; printReport(); Serial.println("[CAL] Complete."); }
    }
  }
  else if (key == "abort") { calLevel = -1; mode = MODE_IDLE; Serial.println("[CAL] Capture aborted."); printCalSummary(); }
  else if (key == "s" || key == "sensor") { mode = MODE_SENSOR; Serial.println("[MODE] sensor"); printSensor(); }
  else if (key == "g" || key == "servo") { mode = MODE_SERVO; Serial.println("[MODE] servo sweep"); }
  else if (key == "l" || key == "led") { mode = MODE_LED; Serial.println("[MODE] LED blink"); }
  else if (key == "z" || key == "buzzer") { mode = MODE_BUZZER; Serial.println("[MODE] buzzer beep"); }
  else if (key == "b" || key == "button") { mode = MODE_BUTTON; Serial.println("[MODE] button report"); }
  else if (key == "a" || key == "all") { mode = MODE_IDLE; allOutputsOff(); runAll(); }
  else if (key == "o" || key == "open") { mode = MODE_IDLE; servoAngle = 90; servo.write(servoAngle); Serial.println("[SERVO] open 90 deg"); }
  else if (key == "c" || key == "close") { mode = MODE_IDLE; servoAngle = 0; servo.write(servoAngle); Serial.println("[SERVO] closed 0 deg"); }
  else if (key == "r" || key == "reset") { resetAdc(); }
  else if (key == "p" || key == "polarity") {
    ledActiveHigh = !ledActiveHigh;
    buzzerActiveHigh = !buzzerActiveHigh;
    Serial.printf("[POLARITY] LED %s, buzzer %s (re-run led/buzzer to verify)\n",
                  ledActiveHigh ? "active HIGH" : "active LOW",
                  buzzerActiveHigh ? "active HIGH" : "active LOW");
    allOutputsOff();
  } else {
    bool numeric = true;
    for (size_t i = 0; i < cmd.length(); ++i) if (!isDigit(cmd[i])) { numeric = false; break; }
    if (numeric) {
      const int a = cmd.toInt();
      if (a >= 0 && a <= 180) { mode = MODE_IDLE; servoAngle = a; servo.write(a); Serial.printf("[SERVO] %d deg\n", a); }
      else Serial.println("Angle must be 0-180");
    } else {
      Serial.println("Unknown command. Type help.");
    }
  }
}

void setup() {
  Serial.begin(115200);
  WiFi.persistent(false);
  delay(200);
  pinMode(SWITCH_PIN, INPUT_PULLUP);
  pinMode(GREEN_LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(WATER_SENSOR_PIN, INPUT);
  analogReadResolution(12);
  servo.setPeriodHertz(50);
  servo.attach(SERVO_PIN, 500, 2400);
  lastRaw = stable = digitalRead(SWITCH_PIN);
  resetAdc();
  resetCal();
  allOutputsOff();
  printHelp();
}

void loop() {
  static String line;
  static bool overflow = false;
  while (Serial.available()) {
    const char incoming = char(Serial.read());
    if (incoming == '\n') {
      if (!overflow) handleCommand(line);
      else Serial.println("[SERIAL] Input line discarded (over 512 bytes).");
      line = "";
      overflow = false;
    } else if (incoming != '\r') {
      if (line.length() < 512) line += incoming;
      else overflow = true;
    }
  }

  pollButton();

  switch (mode) {
    case MODE_SENSOR:
      if (millis() - lastSensor >= 1000) { lastSensor = millis(); printSensor(); }
      break;
    case MODE_SERVO:
      sweepStep();
      break;
    case MODE_LED:
      if (millis() - lastBlink >= 500) {
        lastBlink = millis();
        ledRun = true;
        blinkState = !blinkState;
        setLed(blinkState);
        Serial.println(blinkState ? "[LED] on" : "[LED] off");
      }
      break;
    case MODE_BUZZER:
      if (millis() - lastBuzz >= 500) {
        lastBuzz = millis();
        buzzerRun = true;
        buzzState = !buzzState;
        setBuzzer(buzzState);
        Serial.println(buzzState ? "[BUZZER] on" : "[BUZZER] off");
      }
      break;
    case MODE_BUTTON:
      if (millis() - lastButtonReport >= 1000) {
        lastButtonReport = millis();
        Serial.printf("[BUTTON] state=%s presses=%lu\n", stable == LOW ? "pressed" : "released", pressCount);
      }
      break;
    default:
      break;
  }
}
