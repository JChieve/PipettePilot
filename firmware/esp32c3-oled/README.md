# PipettePilot · 合宙 LuatOS ESP32-C3 + 0.96" OLED 固件

本固件运行在 **合宙 LuatOS ESP32-C3** 上，通过 Wi-Fi 从电脑端 PipettePilot 上位机拉取已生成的实验计划（1-bit 预渲染中文位图 + 步骤元信息），缓存到片内 LittleFS Flash 后**即使断网也可在超净台脱机使用**；联网状态下每次按实体键勾选步骤，会实时同步打勾回电脑端 A4 SOP 手册。

---

## 1. 硬件接线（最小 4 根杜邦线即可跑通！）

> 合宙 ESP32-C3 自带板载 **BOOT 按键 (`GPIO9`)** 和 **双 LED (`GPIO12`/`GPIO13`)**，所以你只需要先接 **0.96" OLED 的 4 根线** 就能立即体验完整功能！

| 0.96" OLED 针脚 | 合宙 ESP32-C3 引脚 | 备注 |
| :--- | :--- | :--- |
| `VCC` | `3V3` | 接 3.3V |
| `GND` | `GND` | 共地 |
| `SDA` | `GPIO4` | I2C 数据线 |
| `SCL` | `GPIO5` | I2C 时钟线 |

### 可选外接（后续装进超净台外壳时再接）
- **外接 3 物理大按键**（一脚接 GPIO，另一脚接 GND）：
  - `GPIO6`：勾选并下一帧
  - `GPIO7`：上一帧
  - `GPIO10`：启停倒计时 / 长按同步最新计划
- **有源蜂鸣器**：正极接 `GPIO3`，负极接 `GND`

---

## 2. 按键操作说明

### 单键模式（直接用板载 `BOOT / GPIO9`，零外接按键）
- **短按 1 次**：当前是操作步骤时勾选 `☑` 并同步回电脑，然后进入下一帧；若是封面/配方表卡则直接翻页。
- **双击（连按 2 次）**：返回上一帧。
- **长按（≥ 0.8 秒）**：
  - 当前步骤自带倒计时（如 `02:00`）→ 启动 / 暂停倒计时；
  - 无倒计时 → 重新从电脑拉取最新实验计划。
- **倒计时结束报警时**：按任意键消音。

---

## 3. 烧录步骤（VS Code + PlatformIO）

1. 在 VS Code 安装 **PlatformIO IDE** 插件，然后用 VS Code 打开 `firmware/esp32c3-oled` 文件夹。
2. 复制 `include/config.example.h` 为 `include/config.h`，修改三行配置：
   - `WIFI_SSID` / `WIFI_PASSWORD`（注意：ESP32-C3 仅支持 **2.4 GHz** Wi-Fi）
   - `HOST_URL`：在 PipettePilot 网页右侧方案抽屉切到 **`0.96" OLED`** 标签页，一键复制你的电脑局域网地址（例如 `http://192.168.1.105:3000`）。
3. 用 Type-C 数据线连接合宙 ESP32-C3，点击底部工具栏 **`→` (Upload)** 编译烧录。
4. 确保电脑端 PipettePilot 正在运行（`npm run serve`），且 Windows 防火墙放行 TCP `3000` 端口。

---

## 4. 常见问题排查

- **烧录后不停重启 / 串口乱码**：检查 `platformio.ini` 中的 `board_build.flash_mode = dio` 是否被改掉（合宙 ESP32-C3 必须用 `dio`）。
- **经典版（带 CH343 串口芯片）串口无输出**：在 `platformio.ini` 里把 `-DARDUINO_USB_CDC_ON_BOOT=1` 改为 `0`。
- **OLED 黑屏且红灯快闪**：确认 `SDA=GPIO4`、`SCL=GPIO5` 未接反；部分 0.96" OLED I2C 地址为 `0x3D`，在 `include/config.h` 中把 `OLED_I2C_ADDR` 改为 `0x3D` 重试。
- **ESP32 提示 `Sync failed HTTP -1`**：通常是电脑与 ESP32 不在同一个 2.4G 局域网，或 Windows 防火墙拦截了 3000 端口（在防火墙添加 3000 端口入站允许即可）。
