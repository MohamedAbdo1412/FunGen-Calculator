# OpenCode Prompt — Add FunGen Live Control

You are working inside my existing FunGen website/program repository. I already have a working **FunGen Calculator** section. I now need a new section named **Live Control** that connects to a real Arduino Nano running the supplied `FunGen_Arduino.ino` firmware.

Read and understand the entire existing repository before changing anything. Identify the framework, routing/navigation pattern, state management, styling system, calculator implementation, equations, calibration constants, input/output ranges, and existing component conventions. Do not replace or rewrite the existing calculator. Do not create a separate demo application. Integrate Live Control into the existing program.

I will provide these firmware files as the source of truth:

- `FunGen_Arduino.ino`
- `README.md`

The firmware and the app MUST implement the exact same **FunGen-Serial v1** protocol documented below. Do not invent a second protocol, alter command names, change field order, or silently change numeric units.

---

## 1. Main objective

Create a professional, responsive **Live Control** section that:

1. Uses the exact same calculation engine, equations, calibration data, ranges, and configuration logic as the existing FunGen Calculator.
2. Connects to a physical Arduino Nano over USB serial.
3. Sends real commands to the Nano to control the three PWM + RC-filter outputs.
4. Controls the two CD4051 multiplexers.
5. Reads physical board-button events and current board state.
6. Displays connection status, requested values, commanded PWM values, mux selections, button states, optional measured ADC feedback, and communication errors.
7. Never pretends a command succeeded before the Arduino acknowledges it.

The physical machine has no display. The application is the primary live interface. Do not create an OLED, touchscreen, simulated Arduino, or fake hardware output panel.

## 2. Reuse the existing calculator — do not duplicate the mathematics

Find the existing FunGen Calculator's calculation functions and reuse them as the single source of truth. Prefer extracting shared pure functions or importing the existing calculator engine into Live Control without changing its numerical behavior.

The following must remain identical to the Calculator:

- VCO/frequency calculation and capacitor selection logic.
- VCA/amplitude calculation and calibration.
- Offset calculation and calibration.
- Waveform selection logic.
- All supported operating ranges, limits, rounding, units, and calibration constants.
- Any compensation or preprocessing used by the calculator.

Do not create approximate replacement equations. Do not hardcode sample values from screenshots. Do not make a second independently maintained copy of the equations. If the calculator already produces the control voltage or PWM-equivalent values needed for the hardware, reuse those exact results.

Before coding, trace how the calculator converts user inputs into its final hardware-control values. Then implement a clearly named adapter that converts those existing results into the three raw 8-bit PWM values required by the firmware.

The Arduino protocol uses raw integer PWM values from **0 through 255**, not volts, percentages, frequencies, or floating-point numbers. If the existing calculator exposes a 0–5 V control target, use the repository's existing calibration/conversion if present. Only when no conversion exists and the electrical design confirms a unipolar 0–5 V control node, use `round(voltage / 5.0 * 255)` with clamping. Do not apply that generic conversion to a bipolar or differently scaled quantity. Display a clear validation warning rather than silently clipping an out-of-range calculator result.

## 3. Hardware mapping

Use exactly this mapping from the firmware/README:

### PWM + RC filter outputs

- D11 = OFFSET PWM -> OFFSET RC filter.
- D10 = VCA PWM -> VCA RC filter.
- D9 = VCO PWM -> VCO RC filter.

These are three independent 8-bit PWM outputs. The firmware configures them for approximately 62.5 kHz Fast PWM. They are not MCP4922 DAC outputs.

### Capacitor mux U5

- A0 = c0 = select bit A (LSB).
- A1 = c1 = select bit B.
- A2 = c2 = select bit C.

Channel mapping:

| Index | Capacitor |
|---:|---|
| 0 | 1 uF |
| 1 | 100 nF |
| 2 | 50 nF |
| 3 | 10 nF |
| 4 | 1 nF |
| 5 | 50 pF |
| 6 | 500 pF |

Channel 7 is unconnected and must never be selected.

### Waveform mux U8

- D12 = w0 = select bit A (LSB).
- D8 = w1 = select bit B.
- U8 select bit C is physically tied LOW.

Channel mapping:

| Index | Waveform |
|---:|---|
| 0 | Triangle |
| 1 | Square |
| 2 | Sine |

Only channels 0–2 are valid. Channel 3 is unconnected and must never be selected.

### Physical buttons

All buttons are active LOW and are debounced in the Arduino firmware:

- D7 = RESET
- D6 = UP
- D5 = DOWN
- D4 = LEFT
- D3 = RIGHT
- D2 = SELECT

The firmware sends a press and release event for every button transition.

### Optional ADC feedback

A3/A4/A5 are reserved by the firmware for optional analog feedback:

- A3 = measured OFFSET filter voltage.
- A4 = measured VCA filter voltage.
- A5 = measured VCO filter voltage.

The supplied firmware defaults to ADC feedback disabled. In that mode, the corresponding state fields are `-1`. Show **Not wired / unavailable**, not 0 V, when a reading is `-1`. Only show measured voltages when the firmware reports `ADC=1` and supplies valid nonnegative measurements.

## 4. Exact serial protocol — FunGen-Serial v1

Use 115200 baud, 8 data bits, no parity, one stop bit (8-N-1), ASCII, and newline-terminated commands. The Arduino accepts LF and CRLF. Send one command per line.

### Host -> Arduino commands

Send these command strings exactly:

```text
HELLO?
GET
PING
RESET
SET,ALL,<offset_pwm>,<vca_pwm>,<vco_pwm>
SET,OFFSET,<pwm>
SET,VCA,<pwm>
SET,VCO,<pwm>
MUX,CAP,<index>
MUX,WAVE,<index>
```

Constraints:

- Each `<pwm>` is a decimal integer from 0 to 255.
- `<index>` for `MUX,CAP` is a decimal integer from 0 to 6.
- `<index>` for `MUX,WAVE` is a decimal integer from 0 to 2.
- No units, labels, JSON, spaces, or floating-point values inside command fields.
- Prefer `SET,ALL,...` to update the three output channels as one logical operation.
- Do not send channel 7 to the capacitor mux or channel 3 to the waveform mux.

### Arduino -> host responses

The firmware sends these exact line formats:

```text
READY,FUNGEN,1.0,ADC=<0|1>
HELLO,FUNGEN,1.0,ADC=<0|1>
STATE,<offset_pwm>,<vca_pwm>,<vco_pwm>,<cap_index>,<wave_index>,<buttons_mask>,<offset_mV>,<vca_mV>,<vco_mV>
OK,...
ERR,<reason>
PONG
EVENT,BUTTON,<RESET|UP|DOWN|LEFT|RIGHT|SELECT>,<0|1>
```

`STATE` contains exactly these nine values after the `STATE` field:

1. offset PWM integer (0–255)
2. VCA PWM integer (0–255)
3. VCO PWM integer (0–255)
4. capacitor mux index (0–6)
5. waveform mux index (0–2)
6. physical-button bitmask
7. measured OFFSET in mV, or -1 if ADC feedback disabled
8. measured VCA in mV, or -1 if ADC feedback disabled
9. measured VCO in mV, or -1 if ADC feedback disabled

The button bitmask is:

- bit 0 = RESET
- bit 1 = UP
- bit 2 = DOWN
- bit 3 = LEFT
- bit 4 = RIGHT
- bit 5 = SELECT

For button event values, `1` means pressed and `0` means released.

`OK,...` is the acknowledgement for a valid command. The exact acknowledgement forms are:

```text
OK,SET,ALL,<offset_pwm>,<vca_pwm>,<vco_pwm>
OK,SET,OFFSET,<pwm>
OK,SET,VCA,<pwm>
OK,SET,VCO,<pwm>
OK,MUX,CAP,<index>
OK,MUX,WAVE,<index>
OK,RESET
```

`ERR,...` is a rejected command. The firmware may report `BAD_COMMAND`, `LINE_TOO_LONG`, `PWM_RANGE_0_255`, `SET_SYNTAX`, `CAP_INDEX_RANGE_0_6`, `WAVE_INDEX_RANGE_0_2`, `MUX_TYPE`, or `UNKNOWN_COMMAND`. Parse both acknowledgements and errors. Never display a success indicator based solely on sending bytes.

## 5. Serial connection service

Implement one reusable serial service/controller consistent with the existing project architecture. Do not place serial parsing directly inside visual components.

Requirements:

- Support Web Serial if this repository is a browser-based application and the target browser supports it. If the existing application is an Electron, desktop, or other environment, use its established serial/USB integration instead. Do not add an incompatible serial library without checking the app's runtime.
- Provide a COM/serial-port chooser, Connect, and Disconnect.
- Show disconnected, connecting, connected, reconnecting, and error states.
- Open at exactly 115200 baud.
- After opening the port, wait for the Nano's USB-serial reset/startup behavior, then send `HELLO?\n` and validate `HELLO,FUNGEN,1.0,...`.
- Once the handshake succeeds, send `GET\n` and parse the `STATE` response.
- Do not claim the device is ready until the handshake and a valid state snapshot have been received.
- Handle the `READY` banner, partial chunks, multiple lines in one chunk, CRLF/LF, malformed lines, unexpected disconnects, permission denial, port busy, and read/write errors.
- Maintain one read loop and one serialized write queue. Do not create multiple concurrent readers for the same port.
- Add a sensible command timeout. Report a timeout as an error and do not fake an acknowledgement.
- Cleanly release the reader, writer, and port on disconnect/unmount.
- Prevent the calculator section and Live Control from opening the same serial port twice.
- Never continuously spam commands on every render. Send only when the hardware-relevant values change; coalesce rapid slider changes to a modest update rate, while keeping control responsive.
- Poll `GET\n` approximately every 250–500 ms while connected to refresh physical button state and hardware state. Do not poll while disconnected.
- Mark telemetry stale if no valid state line has arrived for a configurable short interval.
- Do not silently assume that a disconnected device is still applying new values.

## 6. Live Control user interface

Add a new navigation item/section named **Live Control** using the application's current design language. It must look like a real engineering instrument control panel, not a generic admin dashboard.

Recommended layout:

### A. Connection panel

Show:

- Serial port selector.
- Connect / Disconnect button.
- Connected device/protocol version.
- Connection state.
- Last successful communication time or telemetry age.
- ADC feedback enabled/disabled status.

Disable hardware-control actions until a valid handshake and state snapshot are received.

### B. Three live output channels

Create a clear control card for each channel:

- OFFSET (D11)
- VCA (D10)
- VCO (D9)

Show the calculator-derived engineering value and units, the raw PWM duty value (0–255), its percentage, and the expected 0–5 V equivalent only when that interpretation is electrically valid. If ADC feedback is enabled, also show measured voltage in mV/V and the difference between target and measured value. Clearly distinguish **target**, **commanded PWM**, and **measured feedback**.

Provide appropriate controls that reuse the Calculator's existing inputs and step sizes. Do not invent new calibration ranges.

### C. Mux panel

Show the selected capacitor index and its actual capacitor value, plus the selected waveform. Provide a way to change the selection only when that change is consistent with the calculator's existing frequency/waveform logic. Update the Arduino using `MUX,CAP,<index>\n` and `MUX,WAVE,<index>\n`.

Do not allow invalid channels.

### D. Physical switch monitor

Display six physical switches and visibly indicate pressed/released state:

- RESET
- UP
- DOWN
- LEFT
- RIGHT
- SELECT

Update this panel immediately from `EVENT,BUTTON,...` and reconcile it with the bitmask in periodic `STATE` lines.

Use the physical controls as input to the existing calculator/control workflow:

- UP/DOWN adjust the currently focused live parameter using the same increment/decrement semantics as the existing calculator.
- LEFT/RIGHT move focus between the available live parameters or follow the calculator's existing keyboard-navigation behavior.
- SELECT applies/activates the focused control using the existing app interaction model.
- RESET restores the firmware defaults and synchronizes the app UI to the returned hardware state.

If the existing calculator already defines a more appropriate directional-control mapping, reuse that behavior instead of creating conflicting semantics. Avoid triggering repeated actions while a button is held; use press edges unless repeat behavior already exists in the calculator.

### E. Hardware status / diagnostics

Show:

- Last received state snapshot.
- Current PWM values.
- Current capacitor and waveform mux indices.
- Button bitmask decoded into names.
- Optional ADC feedback or an explicit unavailable state.
- Most recent command and acknowledgement/error.
- A compact serial diagnostic log that can be expanded/collapsed.

## 7. Calculator-to-hardware synchronization

Live Control must use the same calculator engine. The user must not have to manually copy values from Calculator to Live Control.

Implement a deliberate synchronization model:

1. Calculator input state changes.
2. Shared calculator logic recalculates the desired hardware-control values.
3. The hardware adapter converts them into three bounded 8-bit PWM values using the established calibration.
4. Live Control displays the proposed target.
5. When connected and live-apply is enabled (or the user presses Apply, consistent with the existing app UX), send `SET,ALL,<offset_pwm>,<vca_pwm>,<vco_pwm>\n`.
6. Wait for `OK,SET,ALL,...` and reconcile with the next `STATE` line.

Provide an explicit Live Apply enable/disable control or an Apply button so connection itself does not unexpectedly overwrite the current hardware settings. On first connection, read the board state first and let the user choose whether to adopt the board state or apply the current calculator configuration.

When the user changes a calculator input while Live Control is active, show whether the hardware is synchronized or has pending unapplied changes.

Do not let incoming telemetry overwrite an in-progress user edit. Separate draft UI state, calculated target state, commanded state, and measured state.

## 8. Reset behavior

The exact firmware `RESET` command sets:

- OFFSET PWM = 0
- VCA PWM = 0
- VCO PWM = 0
- Capacitor mux = channel 3 (10 nF)
- Waveform mux = channel 2 (sine)

The physical RESET button performs the same firmware reset and emits a button event followed by `OK,RESET`. Because the firmware has already applied the reset locally, do not send a redundant second `RESET` command in response to that physical event. Wait for the next `STATE` snapshot (or request `GET`) before reconciling the full UI. For a software-initiated reset, send `RESET` and wait for `OK,RESET` plus the returned `STATE`. Never show old target values as though they were still applied.

## 9. Error handling and reliability

Handle at least:

- No serial port selected.
- User denies serial permission.
- Port already in use.
- Wrong device or unsupported protocol version.
- Handshake timeout.
- Malformed or incomplete STATE line.
- Invalid numeric field or out-of-range mux/PWM value.
- Arduino disconnect during a write/read.
- Command acknowledgement timeout.
- Stale telemetry.
- ADC feedback disabled (`-1` measurement fields).

Show actionable messages, but do not expose raw stack traces to ordinary users. Keep a diagnostic detail view for development.

On disconnect, stop polling and stop sending commands. Keep the last known state marked as stale, not current.

Do not add an automatic output-zero command on every browser disconnect unless the repository already has a deliberate safety mechanism for it. The hardware currently holds its last PWM output when serial disconnects; communicate this accurately in the UI.

## 10. Tests and validation

Add automated tests for the protocol parser and adapter if the project has a test framework. At minimum verify:

- `READY,FUNGEN,1.0,ADC=0`
- `HELLO,FUNGEN,1.0,ADC=1`
- A valid 10-field `STATE` line.
- ADC fields equal to -1.
- Every button event name and pressed/released value.
- Each `OK` response format.
- `ERR` responses.
- Partial serial chunks and multiple lines in one chunk.
- PWM bounds 0–255.
- Capacitor mux bounds 0–6.
- Waveform mux bounds 0–2.
- Correct byte-for-byte command generation, including the trailing newline.
- Correct mapping of calculator-derived outputs to OFFSET/VCA/VCO command order.

If no Arduino is connected, provide a parser/unit-test path but do not present simulated values as live hardware. A clearly labeled optional mock transport may be used only for development and must be impossible to confuse with a real connected device.

## 11. Implementation process and deliverables

Work in this order:

1. Inspect the entire project and identify the Calculator's real source of truth.
2. Report the existing architecture and the exact files you plan to reuse/change.
3. Implement and test the serial protocol service independently.
4. Implement the calculator-to-PWM adapter using existing formulas/calibrations.
5. Add the Live Control UI section following existing components and styling.
6. Connect hardware events and telemetry to UI state.
7. Add parser/adapter tests and run the project's available lint/build/test commands.
8. Fix all errors introduced by your changes.
9. Provide a final summary listing changed files, how to connect the Nano, protocol verification, tests/build result, and any remaining hardware assumptions.

Do not make unrelated refactors. Do not remove or damage the existing Calculator section. Do not change the firmware protocol. Do not claim hardware was tested unless a real Arduino was connected and tested.

**Most important acceptance condition:** the app and `FunGen_Arduino.ino` must speak exactly the same FunGen-Serial v1 protocol, and Live Control must reuse the existing FunGen Calculator mathematics rather than implementing a second version.
