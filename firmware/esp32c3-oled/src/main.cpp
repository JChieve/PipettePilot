#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <LittleFS.h>
#include <ArduinoJson.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include "config.h"

Adafruit_SSD1306 display(128, 64, &Wire, -1);

struct CardMeta {
  uint8_t index;
  char kind[10];         // "title" | "table" | "step" | "note"
  char moduleCode[6];    // "01", "02", ...
  uint16_t seq;          // checklist 序号
  char badge[16];        // 顶部 16px 状态栏左侧文字，如 "01 2/7"
  uint16_t durationSec;  // 倒计时秒数
  bool checked;
  bool warning;
};

String currentPlanId = "";
int lastPushSeq = 0;
CardMeta cards[MAX_CARDS];
int totalCards = 0;
int currentIdx = 0;
uint8_t frameBuf[FRAME_BYTES];
int loadedFrameIdx = -1;

// 后台独立倒计时（翻页核对配方表也不会中断计时！）
bool timerRunning = false;
int timerCardIdx = -1;
int remainingSec = 0;
unsigned long lastTickMs = 0;
bool alarmActive = false;
unsigned long lastAlarmBlinkMs = 0;
bool alarmBlinkState = false;

// 轻量心跳同步（每 3 秒一次：上报进度 + 接收 PC 端新计划推送与双向勾选）
unsigned long lastHeartbeatMs = 0;

// 单键（板载 GPIO9）手势检测：短按 / 双击 / 长按
struct MainBtnState {
  bool lastRaw = true;
  bool pressed = false;
  unsigned long pressStartMs = 0;
  bool longHandled = false;
  uint8_t pendingClicks = 0;
  unsigned long lastReleaseMs = 0;
} mainBtn;

// 可选外接三键防抖
unsigned long lastExtPressMs[3] = {0, 0, 0};

void showBootMessage(const char* line1, const char* line2 = "", int progressPct = -1) {
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  display.setCursor(0, 2);
  display.println("PipettePilot C3");
  display.drawFastHLine(0, 14, 128, SSD1306_WHITE);

  display.setCursor(0, 22);
  display.println(line1);
  if (line2[0] != '\0') {
    display.setCursor(0, 36);
    display.println(line2);
  }
  if (progressPct >= 0) {
    int barW = map(constrain(progressPct, 0, 100), 0, 100, 0, 124);
    display.drawRect(0, 50, 128, 10, SSD1306_WHITE);
    display.fillRect(2, 52, barW, 6, SSD1306_WHITE);
  }
  display.display();
}

void setAlarm(bool on) {
  alarmActive = on;
  if (!on) {
    digitalWrite(PIN_LED_ALERT, LOW);
    digitalWrite(PIN_BUZZER, LOW);
  }
}

void beepShort(int ms = 35) {
  digitalWrite(PIN_BUZZER, HIGH);
  delay(ms);
  digitalWrite(PIN_BUZZER, LOW);
}

bool loadFrameFromFlash(int idx) {
  if (idx < 0 || idx >= totalCards) return false;
  if (loadedFrameIdx == idx) return true;
  char path[24];
  snprintf(path, sizeof(path), "/f_%d.bin", idx);
  File f = LittleFS.open(path, "r");
  if (!f || f.size() != FRAME_BYTES) {
    memset(frameBuf, 0, FRAME_BYTES);
    if (f) f.close();
    return false;
  }
  f.read(frameBuf, FRAME_BYTES);
  f.close();
  loadedFrameIdx = idx;
  return true;
}

void renderCurrentCard() {
  if (totalCards <= 0) {
    showBootMessage("No plan cached", "Hold BOOT to sync");
    return;
  }
  const CardMeta& c = cards[currentIdx];
  loadFrameFromFlash(currentIdx);

  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);

  // ===== 顶部 16px：ESP32-C3 原生动态状态栏（双色屏黄区）=====
  display.setCursor(1, 3);
  if (alarmActive) {
    display.print("TIME UP!");
  } else {
    display.print(c.badge);
  }

  char rightText[16];
  if (alarmActive) {
    snprintf(rightText, sizeof(rightText), "00:00!");
  } else if (timerRunning) {
    // 后台倒计时运行中：任意页面均在右上角常驻显示剩余时间
    int m = remainingSec / 60;
    int s = remainingSec % 60;
    snprintf(rightText, sizeof(rightText), "*%02d:%02d", m, s);
  } else if (c.durationSec > 0) {
    int showSec = (timerCardIdx == currentIdx && remainingSec > 0) ? remainingSec : c.durationSec;
    snprintf(rightText, sizeof(rightText), " %02d:%02d", showSec / 60, showSec % 60);
  } else if (strcmp(c.kind, "step") == 0) {
    snprintf(rightText, sizeof(rightText), "%s", c.checked ? "[DONE]" : "[TODO]");
  } else if (c.warning) {
    snprintf(rightText, sizeof(rightText), "WARN");
  } else {
    snprintf(rightText, sizeof(rightText), "%d/%d", currentIdx + 1, totalCards);
  }

  int rightX = 127 - (int)strlen(rightText) * 6;
  display.setCursor(max(62, rightX), 3);
  display.print(rightText);
  display.drawFastHLine(0, 15, 128, SSD1306_WHITE);

  // ===== 下部 128×48：上位机预渲染 1-bit 中文/表格位图（双色屏蓝区）=====
  display.drawBitmap(0, 16, frameBuf, 128, 48, SSD1306_WHITE);
  display.display();

  digitalWrite(PIN_LED_OK, (strcmp(c.kind, "step") == 0 && c.checked) ? HIGH : LOW);
  if (!alarmActive) {
    digitalWrite(PIN_LED_ALERT, c.warning ? HIGH : LOW);
  }
}

bool parseManifestJson(const String& payload) {
  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, payload);
  if (err || !doc["ok"].as<bool>()) {
    Serial.printf("[JSON] parse failed: %s\n", err.c_str());
    return false;
  }

  currentPlanId = doc["plan_id"].as<String>();
  lastPushSeq = doc["push_seq"] | lastPushSeq;
  JsonArray arr = doc["cards"].as<JsonArray>();
  totalCards = 0;

  for (JsonObject item : arr) {
    if (totalCards >= MAX_CARDS) break;
    CardMeta& c = cards[totalCards];
    c.index = item["index"] | totalCards;
    strlcpy(c.kind, item["kind"] | "step", sizeof(c.kind));
    strlcpy(c.moduleCode, item["module_code"] | "00", sizeof(c.moduleCode));
    c.seq = item["seq"] | 0;
    strlcpy(c.badge, item["badge"] | "STEP", sizeof(c.badge));
    c.durationSec = item["duration_sec"] | 0;
    c.checked = item["checked"] | false;
    c.warning = item["warning"] | false;
    totalCards++;
  }

  currentIdx = 0;
  loadedFrameIdx = -1;
  return totalCards > 0;
}

bool loadCachedManifest() {
  File f = LittleFS.open("/manifest.json", "r");
  if (!f) return false;
  String json = f.readString();
  f.close();
  return parseManifestJson(json);
}

bool syncPlanFromHost(const String& specificPlanId = "") {
  if (WiFi.status() != WL_CONNECTED) {
    showBootMessage("Wi-Fi offline", "Using flash cache");
    delay(600);
    return loadCachedManifest();
  }

  showBootMessage("Fetching plan...", HOST_URL);
  HTTPClient http;
  String manifestUrl = String(HOST_URL) + "/api/device/active?profile=oled_128x64";
  if (!specificPlanId.isEmpty()) {
    manifestUrl += "&plan_id=" + specificPlanId;
  }
  Serial.printf("[SYNC] GET %s\n", manifestUrl.c_str());
  http.begin(manifestUrl);
  http.setTimeout(6000);
  int code = http.GET();
  Serial.printf("[SYNC] HTTP %d\n", code);
  if (code != 200) {
    char errBuf[28];
    snprintf(errBuf, sizeof(errBuf), "HTTP %d", code);
    showBootMessage("Sync failed", errBuf);
    http.end();
    delay(1000);
    return loadCachedManifest();
  }

  String payload = http.getString();
  http.end();

  if (!parseManifestJson(payload)) {
    showBootMessage("Invalid plan", "Check host server");
    delay(1000);
    return false;
  }

  File mf = LittleFS.open("/manifest.json", "w");
  if (mf) {
    mf.print(payload);
    mf.close();
  }

  for (int i = 0; i < totalCards; i++) {
    int pct = ((i + 1) * 100) / totalCards;
    char line2[32];
    snprintf(line2, sizeof(line2), "Frame %d / %d", i + 1, totalCards);
    showBootMessage("Syncing OLED...", line2, pct);

    String frameUrl = String(HOST_URL) + "/api/device/frame/" + currentPlanId + "/" + String(i) + ".bin";
    HTTPClient fh;
    fh.begin(frameUrl);
    fh.setTimeout(5000);
    int fcode = fh.GET();
    if (fcode == 200) {
      WiFiClient* stream = fh.getStreamPtr();
      uint8_t tmp[FRAME_BYTES];
      size_t got = 0;
      unsigned long startMs = millis();
      while (got < FRAME_BYTES && millis() - startMs < 4000) {
        int avail = stream->available();
        if (avail > 0) {
          size_t toRead = min((size_t)avail, FRAME_BYTES - got);
          got += stream->readBytes(tmp + got, toRead);
        } else {
          delay(1);
        }
      }
      if (got == FRAME_BYTES) {
        char path[24];
        snprintf(path, sizeof(path), "/f_%d.bin", i);
        File f = LittleFS.open(path, "w");
        if (f) {
          f.write(tmp, FRAME_BYTES);
          f.close();
        }
      }
    }
    fh.end();
  }

  loadedFrameIdx = -1;
  timerRunning = false;
  timerCardIdx = -1;
  remainingSec = 0;
  setAlarm(false);
  beepShort(55);
  renderCurrentCard();
  Serial.printf("[SYNC] Loaded plan=%s (%d cards)\n", currentPlanId.c_str(), totalCards);
  return true;
}

void reportEventToHost(const CardMeta& c, const char* eventType) {
  if (WiFi.status() != WL_CONNECTED || currentPlanId.isEmpty()) return;
  HTTPClient http;
  http.begin(String(HOST_URL) + "/api/device/sync");
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(2000);

  JsonDocument doc;
  doc["plan_id"] = currentPlanId;
  doc["module_code"] = c.moduleCode;
  doc["seq"] = c.seq;
  doc["current_index"] = currentIdx;
  doc["checked"] = c.checked;
  doc["event_type"] = eventType;
  doc["device_id"] = DEVICE_ID;

  String body;
  serializeJson(doc, body);
  http.POST(body);
  http.end();
}

void sendHeartbeat() {
  if (WiFi.status() != WL_CONNECTED) return;
  HTTPClient http;
  http.begin(String(HOST_URL) + "/api/device/heartbeat");
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(2000);

  JsonDocument req;
  req["device_id"] = DEVICE_ID;
  req["ip"] = WiFi.localIP().toString();
  req["rssi"] = WiFi.RSSI();
  req["plan_id"] = currentPlanId;
  req["current_index"] = currentIdx;
  if (totalCards > 0) {
    req["module_code"] = cards[currentIdx].moduleCode;
    req["seq"] = cards[currentIdx].seq;
  }

  String body;
  serializeJson(req, body);
  int code = http.POST(body);
  if (code == 200) {
    String resp = http.getString();
    http.end();

    JsonDocument doc;
    if (!deserializeJson(doc, resp) && doc["ok"].as<bool>()) {
      String targetPlan = doc["target_plan_id"].as<String>();
      int remotePushSeq = doc["push_seq"] | lastPushSeq;

      // 网页点击「推送到 ESP32」或切换了目标计划 → 自动拉取新计划！
      if (!targetPlan.isEmpty() && (targetPlan != currentPlanId || remotePushSeq != lastPushSeq)) {
        lastPushSeq = remotePushSeq;
        syncPlanFromHost(targetPlan);
        return;
      }

      // 电脑端勾选 / 清空勾选 → 实时同步回 OLED！
      String bits = doc["checked_bits"].as<String>();
      if ((int)bits.length() == totalCards) {
        bool changed = false;
        for (int i = 0; i < totalCards; i++) {
          bool remoteChecked = (bits[i] == '1');
          if (cards[i].checked != remoteChecked) {
            cards[i].checked = remoteChecked;
            if (i == currentIdx) changed = true;
          }
        }
        if (changed) renderCurrentCard();
      }
    }
  } else {
    http.end();
  }
}

void actionNext() {
  if (alarmActive) {
    setAlarm(false);
    renderCurrentCard();
    return;
  }
  if (totalCards <= 0) return;

  CardMeta& c = cards[currentIdx];
  if (strcmp(c.kind, "step") == 0 && !c.checked) {
    c.checked = true;
    beepShort(35);
    renderCurrentCard();
    reportEventToHost(c, "check");
  } else {
    beepShort(18);
  }

  if (currentIdx < totalCards - 1) {
    currentIdx++;
    renderCurrentCard();
    reportEventToHost(cards[currentIdx], "navigate");
  }
}

void actionPrev() {
  if (alarmActive) {
    setAlarm(false);
    renderCurrentCard();
    return;
  }
  if (currentIdx > 0) {
    currentIdx--;
    beepShort(18);
    renderCurrentCard();
    reportEventToHost(cards[currentIdx], "navigate");
  }
}

void actionTimerOrSync() {
  if (alarmActive) {
    setAlarm(false);
    renderCurrentCard();
    return;
  }
  // 如果当前步有倒计时，或后台已有倒计时在跑：长按启停倒计时
  if (totalCards > 0 && (cards[currentIdx].durationSec > 0 || timerRunning)) {
    if (!timerRunning) {
      if (timerCardIdx != currentIdx || remainingSec <= 0) {
        timerCardIdx = currentIdx;
        remainingSec = cards[currentIdx].durationSec;
      }
      timerRunning = true;
      lastTickMs = millis();
    } else {
      timerRunning = false;
    }
    beepShort(30);
    renderCurrentCard();
  } else {
    syncPlanFromHost();
  }
}

void pollButtons() {
  unsigned long now = millis();

  // 板载 BOOT 键（GPIO9）单键手势：短按勾选下一步、双击上一帧、长按倒计时/同步
  bool raw = digitalRead(PIN_BTN_MAIN);
  if (raw == LOW && mainBtn.lastRaw == HIGH) {
    mainBtn.pressed = true;
    mainBtn.pressStartMs = now;
    mainBtn.longHandled = false;
  } else if (raw == LOW && mainBtn.pressed && !mainBtn.longHandled) {
    if (now - mainBtn.pressStartMs >= 750) {
      mainBtn.longHandled = true;
      mainBtn.pendingClicks = 0;
      actionTimerOrSync();
    }
  } else if (raw == HIGH && mainBtn.lastRaw == LOW && mainBtn.pressed) {
    mainBtn.pressed = false;
    if (!mainBtn.longHandled && (now - mainBtn.pressStartMs >= 25)) {
      mainBtn.pendingClicks++;
      mainBtn.lastReleaseMs = now;
    }
  }
  mainBtn.lastRaw = raw;

  if (mainBtn.pendingClicks > 0 && (now - mainBtn.lastReleaseMs >= 320)) {
    uint8_t clicks = mainBtn.pendingClicks;
    mainBtn.pendingClicks = 0;
    if (clicks >= 2) actionPrev();
    else actionNext();
  }

  // 可选外接 3 物理按键（GPIO6 / GPIO7 / GPIO10）
  const int extPins[3] = {PIN_BTN_NEXT, PIN_BTN_PREV, PIN_BTN_FUNC};
  for (int i = 0; i < 3; i++) {
    if (digitalRead(extPins[i]) == LOW && (now - lastExtPressMs[i] > 260)) {
      lastExtPressMs[i] = now;
      if (i == 0) actionNext();
      else if (i == 1) actionPrev();
      else actionTimerOrSync();
    }
  }
}

// 极速探测 0x3C / 0x3D（仅需 ~20ms，告别慢速全总线扫描）
uint8_t fastProbeOled(int sda, int scl) {
  Wire.end();
  Wire.begin(sda, scl);
  Wire.setClock(400000);
  const uint8_t addrs[2] = {OLED_I2C_ADDR, (uint8_t)(OLED_I2C_ADDR == 0x3C ? 0x3D : 0x3C)};
  for (uint8_t addr : addrs) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      Serial.printf("[I2C] OLED ready at 0x%02X (SDA=%d, SCL=%d)\n", addr, sda, scl);
      return addr;
    }
  }
  return 0;
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== PipettePilot ESP32-C3 v2 ===");

  pinMode(PIN_BTN_MAIN, INPUT_PULLUP);
  pinMode(PIN_BTN_NEXT, INPUT_PULLUP);
  pinMode(PIN_BTN_PREV, INPUT_PULLUP);
  pinMode(PIN_BTN_FUNC, INPUT_PULLUP);
  pinMode(PIN_LED_OK, OUTPUT);
  pinMode(PIN_LED_ALERT, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_LED_OK, LOW);
  digitalWrite(PIN_LED_ALERT, LOW);
  digitalWrite(PIN_BUZZER, LOW);

  uint8_t oledAddr = fastProbeOled(PIN_I2C_SDA, PIN_I2C_SCL);
  if (oledAddr == 0) oledAddr = fastProbeOled(PIN_I2C_SCL, PIN_I2C_SDA);
  if (oledAddr == 0) {
    Serial.println("[I2C] OLED not detected, falling back to default addr");
    oledAddr = OLED_I2C_ADDR;
    Wire.end();
    Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL);
  }

  display.begin(SSD1306_SWITCHCAPVCC, oledAddr);
  display.ssd1306_command(SSD1306_SETCONTRAST);
  display.ssd1306_command(0xFF);

  LittleFS.begin(true);
  showBootMessage("Connecting Wi-Fi", WIFI_SSID);

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  unsigned long wifiStart = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - wifiStart < 12000) {
    delay(200);
    digitalWrite(PIN_LED_OK, !digitalRead(PIN_LED_OK));
  }
  digitalWrite(PIN_LED_OK, WiFi.status() == WL_CONNECTED ? HIGH : LOW);

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[WiFi] Connected: %s (RSSI %d dBm)\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
    syncPlanFromHost();
    sendHeartbeat();
  } else if (loadCachedManifest()) {
    renderCurrentCard();
  } else {
    showBootMessage("Wi-Fi timeout", "Hold BOOT to retry");
  }
}

void loop() {
  pollButtons();

  // 后台倒计时 1 秒节拍
  if (timerRunning && millis() - lastTickMs >= 1000) {
    lastTickMs += 1000;
    if (remainingSec > 0) {
      remainingSec--;
      renderCurrentCard();
      if (remainingSec == 0) {
        timerRunning = false;
        setAlarm(true);
        renderCurrentCard();
      }
    }
  }

  // 倒计时结束声光提醒（按任意键消音）
  if (alarmActive && millis() - lastAlarmBlinkMs >= 350) {
    lastAlarmBlinkMs = millis();
    alarmBlinkState = !alarmBlinkState;
    digitalWrite(PIN_LED_ALERT, alarmBlinkState ? HIGH : LOW);
    digitalWrite(PIN_BUZZER, alarmBlinkState ? HIGH : LOW);
  }

  // 每 3 秒轻量心跳（非倒计时高频期或随时静默同步）
  if (WiFi.status() == WL_CONNECTED && millis() - lastHeartbeatMs >= 3000) {
    lastHeartbeatMs = millis();
    sendHeartbeat();
  }

  delay(10);
}
