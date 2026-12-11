#pragma once

// ============================================================
// PipettePilot · 合宙 LuatOS ESP32-C3 + 0.96" OLED (128x64) 配置模板
// 使用方法：复制本文件为 include/config.h 后填入你的实际 Wi-Fi 与电脑局域网地址
// ============================================================

// 1. Wi-Fi 配置（注意 ESP32-C3 仅支持 2.4 GHz Wi-Fi）
#define WIFI_SSID     "YOUR_2.4G_WIFI_SSID"
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"

// 2. 上位机地址（在网页端右侧「0.96" OLED」标签页可一键复制当前电脑局域网地址）
#define HOST_URL      "http://192.168.1.100:3000"
#define DEVICE_ID     "luatos-esp32c3-01"

// 3. 0.96" 4 针 I2C OLED (SSD1306 128x64) 引脚
#define PIN_I2C_SDA   4
#define PIN_I2C_SCL   5
#define OLED_I2C_ADDR 0x3C   // 若黑屏可尝试改为 0x3D

// 4. 按键引脚（均启用内部上拉 INPUT_PULLUP，按下接地 GND）
//    不接任何外置按键时，直接用板载 BOOT 键 (GPIO9) 即可操作全部功能：
//    - 短按：勾选当前步骤并翻到下一帧
//    - 双击：回退上一帧
//    - 长按（>=0.8s）：有倒计时则启停计时；无倒计时则从电脑重新拉取最新实验计划
#define PIN_BTN_MAIN  9      // 合宙 ESP32-C3 板载 BOOT 按键

//    可选外接 3 个物理大按键（未接线时自动保持高电平，不影响单键模式）
#define PIN_BTN_NEXT  6      // 外接：勾选并下一帧
#define PIN_BTN_PREV  7      // 外接：上一帧
#define PIN_BTN_FUNC  10     // 外接：短按启停计时，长按同步计划

// 5. 状态 LED 与可选蜂鸣器
#define PIN_LED_OK    12     // 合宙板载 LED D4（联网/步骤完成指示）
#define PIN_LED_ALERT 13     // 合宙板载 LED D5（倒计时结束/注意事项警示）
#define PIN_BUZZER    3      // 可选：外接 3.3V 有源蜂鸣器（高电平响）

// 6. 显示与缓存上限（192 帧 × 768 B ≈ 144 KB，轻松放入 ESP32-C3 4MB LittleFS）
#define MAX_CARDS     192
#define FRAME_BYTES   768    // 128 * 48 / 8 = 768 bytes
