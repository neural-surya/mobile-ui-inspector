# Mobile UI Inspector

A browser-based tool to **mirror**, **inspect**, and **interact** with Android and iOS devices from your desktop. Hover over any element in the mirrored screen to see its accessibility properties in real time. Switch to Action mode to tap, swipe, scroll, and type — all from your browser.

---

## Features

| Feature | Description |
|---|---|
| **Screen mirroring** | Live screenshot stream from Android or iOS simulator |
| **Explore mode** | Hover the mouse to highlight UI elements and inspect their properties |
| **Action mode** | Click, drag, scroll, and type directly in the browser |
| **Multi-device** | Select from all connected Android devices and iOS simulators |
| **App-agnostic** | Works with any app — uses the platform's accessibility tree |
| **Auto-boot** | iOS simulators that are off are booted automatically on connect |

---

## Prerequisites

### All platforms

- **macOS** (required for iOS support; Android-only works on Linux/Windows too)
- **Node.js** v18 or later → [nodejs.org](https://nodejs.org)
- **npm** v9 or later (comes with Node.js)

---

### Android support

**Android SDK Platform Tools** (provides `adb`)

```bash
# Option 1 — via Homebrew
brew install android-platform-tools

# Option 2 — via Android Studio
# Install Android Studio, then adb is at:
# ~/Library/Android/sdk/platform-tools/adb
```

On the device:
1. Go to **Settings → About Phone → Build Number** — tap 7 times to unlock Developer Options
2. Go to **Settings → Developer Options → USB Debugging** → enable it
3. Connect via USB and accept the debugging prompt on the device

---

### iOS support

iOS inspection requires two tools:

#### 1. idb-companion (Facebook iOS Debug Bridge)

```bash
brew tap facebook/fb
brew install idb-companion
```

#### 2. idb Python CLI

```bash
pip3 install fb-idb
```

> **Note:** `idb-companion` was removed from the main Homebrew registry. The `facebook/fb` tap is the official source.

On the device/simulator:
- **Simulator**: No extra setup needed. The app auto-boots shut-down simulators.
- **Real iOS device**: The device must be trusted on your Mac (`xcrun devicectl`) and idb must be able to connect to it.

---

## Installation

```bash
# 1. Clone or navigate to the project
cd android_ui_inspector

# 2. Install Node.js dependencies
npm install
```

That's it — no build step required.

---

## Starting the Server

```bash
npm start
# or
node server.js
```

The server starts on **http://localhost:3000** by default.

To use a different port:

```bash
PORT=8080 node server.js
```

On startup the server prints which tools were found:

```
idb found: /Library/Frameworks/Python.framework/Versions/3.12/bin/idb

Mobile UI Inspector running at http://localhost:3000
ADB: adb
idb: /Library/Frameworks/Python.framework/Versions/3.12/bin/idb
```

If idb is not found, Android still works but iOS inspection is disabled.

---

## Usage

### 1. Open the app

Navigate to **http://localhost:3000** in your browser.

### 2. Select a device

The device list shows all connected Android devices and available iOS simulators.

| Badge | Platform | Notes |
|---|---|---|
| **ANDROID** (green) | Android device/emulator | Must have USB Debugging enabled |
| **iOS** (blue) — "Connect" | iOS simulator already booted | Ready to go |
| **iOS** (blue) — "Boot & Connect" | iOS simulator that is shut down | Will auto-boot (~5 seconds) |

Click the button next to a device to connect.

### 3. Explore mode (default)

The device screen is mirrored in the center. Move your mouse over it:

- The **element under your cursor** is highlighted with a colored border and label
- The **right panel** shows all accessibility properties of that element
- The **status bar** shows the current cursor position in device coordinates

**Highlight colors:**
- Blue → Android element
- Orange → iOS element

**Properties shown:**

*Android:*
- Class, Full class, Package, Resource ID
- Text, Content Description
- Bounds (position, size, raw coordinates)
- State flags: Clickable, Long Clickable, Scrollable, Checkable, Enabled, Focusable, Focused, Checked, Selected, Password

*iOS:*
- Type, Role, Role Description, Identifier (AXUniqueId)
- Label (AXLabel), Value (AXValue)
- Bounds (position, size in points)
- State flags: Enabled, Focused, Selected, Clickable, Scrollable

Click **Refresh UI** in the toolbar to force-fetch a fresh element snapshot at any time.

### 4. Action mode

Click the **Action** button in the toolbar to switch modes.

| Gesture | Action |
|---|---|
| **Click** | Tap at that position on the device |
| **Click + drag** | Swipe from start to end point |
| **Mouse wheel** | Scroll up or down |
| **Keyboard** | Type text into the focused field |

**Special keyboard shortcuts in Action mode:**

| Key | Android | iOS |
|---|---|---|
| `Backspace` | DEL (keyevent 67) | delete |
| `Enter` | ENTER (keyevent 66) | return |
| `Escape` | BACK (keyevent 4) | escape |
| `Arrow keys` | Directional (19–22) | up/down/left/right |
| `F1` | HOME button | home |
| `F2` | BACK button | — |

### 5. Disconnect

Click the **Disconnect** button in the top-right toolbar to return to the device selection screen.

---

## Stopping the Server

```bash
pkill -f "node server.js"
# or press Ctrl+C in the terminal where the server is running
```

---

## Troubleshooting

### "No devices found"

**Android:**
- Run `adb devices` in terminal — the device must show as `device`, not `unauthorized`
- Re-plug the USB cable and accept the debugging prompt on the device
- Try `adb kill-server && adb start-server`

**iOS:**
- Make sure at least one iOS simulator runtime is installed via Xcode → Settings → Platforms
- Run `xcrun simctl list devices` to confirm simulators exist

---

### "ADB not available"

The server checks `adb` in PATH, then falls back to `~/Library/Android/sdk/platform-tools/adb`. If neither is found:

```bash
# Add to ~/.zshrc or ~/.bash_profile
export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
```

---

### "idb not found"

```bash
brew tap facebook/fb
brew install idb-companion
pip3 install fb-idb
```

Then restart the server. The iOS "No idb" buttons will become active "Connect" buttons.

---

### iOS simulator won't boot

```bash
# Boot manually
xcrun simctl boot <UDID>

# List all simulators with their UDIDs
xcrun simctl list devices
```

---

### iOS screen is blank / no frames

The simulator might still be booting. Wait ~5 seconds and the spinner will disappear when the first frame arrives. If it stays blank:

```bash
# Check if simctl can take a screenshot
xcrun simctl io <UDID> screenshot /tmp/test.png && ls -lh /tmp/test.png
```

---

### Low frame rate

Screenshot streaming is limited by the speed of `adb screencap` (Android, ~2–5 fps) and `xcrun simctl io screenshot` (iOS, ~2–4 fps). This is expected — it is not real-time video streaming but a polling approach that requires no extra software on the device.

---

### Element count is 0 or "dump failed"

**Android:** The screen must be unlocked. Some system dialogs block `uiautomator dump`. Dismiss any alerts and try the **Refresh UI** button.

**iOS:** idb requires the simulator to be fully booted and an app to be in the foreground. The home screen is supported. If you see `0 elements`, try navigating to an app and pressing **Refresh UI**.

---

## Project Structure

```
android_ui_inspector/
├── server.js          # Express + WebSocket backend, all ADB/idb logic
├── package.json
└── public/
    ├── index.html     # App shell (setup screen + mirror screen)
    ├── app.js         # All client-side logic (parsing, hit-test, rendering)
    └── styles.css     # Dark-theme styles
```

### How it works

```
Browser ←──WebSocket──── server.js ────► adb screencap    (Android screenshot)
                                    └──► xcrun simctl io  (iOS screenshot)
                                    └──► adb uiautomator  (Android UI dump → XML)
                                    └──► idb ui describe-all (iOS UI dump → JSON)
                                    └──► adb input tap    (Android action)
                                    └──► idb ui tap       (iOS action)
```

- **Explore mode**: the browser polls `/api/dump` every 2 seconds, parses the accessibility tree, and uses bounding-box hit-testing to find the element under the mouse cursor.
- **Action mode**: mouse and keyboard events are translated to REST calls (`/api/touch`, `/api/swipe`, `/api/key`, `/api/text`) which the server forwards to the device via ADB or idb.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Server | Node.js, Express, `ws` (WebSocket) |
| Android bridge | ADB (`platform-tools`) |
| iOS bridge | `idb` + `idb_companion`, `xcrun simctl` |
| Frontend | Vanilla JS, HTML5 Canvas, CSS |
| Packaging | npm |
<img width="1315" height="816" alt="Screenshot 2026-02-20 at 1 37 02 PM" src="https://github.com/user-attachments/assets/86f9bd73-0536-4755-95d4-18985fcdacc3" />

<img width="1321" height="809" alt="Screenshot 2026-02-20 at 1 37 45 PM" src="https://github.com/user-attachments/assets/9d99bdd7-286e-40c2-b221-fb545eca0cbf" />

<img width="1318" height="807" alt="Screenshot 2026-02-20 at 1 38 25 PM" src="https://github.com/user-attachments/assets/c22da368-6128-4b49-a9a4-27738aedac77" />



