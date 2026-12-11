# FunGen Arduino Nano Firmware

## Files

- `FunGen_Arduino.ino` — Arduino Nano firmware.
- `OpenCode_Live_Control_Prompt.md` — implementation prompt for adding the Live Control section to the existing FunGen website/program.

## Important schematic correction

The current schematic connects waveform mux controls `w0` and `w1` to Nano A6/A7. On the ATmega328P Nano these pins are analog-input-only and cannot drive the CD4051 select pins.

Change the wiring to:

- D12 -> `w0` -> U8 pin 11 (A)
- D8 -> `w1` -> U8 pin 10 (B)
- U8 pin 9 (C) remains tied to GND

The other pin assignments are preserved from the schematic.

## Pin map

| Signal | Nano pin |
|---|---:|
| OFFSET PWM | D11 |
| VCA PWM | D10 |
| VCO PWM | D9 |
| Capacitor mux c0/c1/c2 | A0/A1/A2 |
| Waveform mux w0/w1 | D12/D8 |
| RESET / UP / DOWN / LEFT / RIGHT / SELECT | D7/D6/D5/D4/D3/D2 |
| USB serial | D0/D1 |

All six switches must connect their input pin to GND when pressed. Firmware uses `INPUT_PULLUP` and debounces the switches.

## Mux channels

### U5 — capacitor bank

| Index | Capacitor |
|---:|---|
| 0 | 1 uF |
| 1 | 100 nF |
| 2 | 50 nF |
| 3 | 10 nF |
| 4 | 1 nF |
| 5 | 50 pF |
| 6 | 500 pF |
| 7 | Not connected; firmware rejects it |

### U8 — waveform

| Index | Waveform |
|---:|---|
| 0 | Triangle |
| 1 | Square |
| 2 | Sine |
| 3 | Not connected; firmware rejects it |

The U8 C select input is hard-wired LOW, so only channels 0–3 are physically reachable; the firmware intentionally permits only 0–2.

## PWM filter note

The supplied PDF shows 10 kOhm and 10 nF on each of the three PWM filter outputs. The firmware changes D9/D10/D11 to 8-bit Fast PWM at approximately 62.5 kHz while leaving Timer0 untouched. At 10 kOhm + 10 nF the RC cutoff is approximately 1.59 kHz. A 50 nF capacitor per filter would lower it to approximately 318 Hz and reduce PWM ripple further. The firmware works with either capacitor value; verify settling time and ripple on the actual board with an oscilloscope.

Do not use `Servo` (Timer1) or `tone()` (Timer2) in this firmware because those timers are reconfigured for the three high-frequency PWM outputs.

## Optional analog feedback

The PDF does not show ADC feedback from the three RC outputs. The firmware therefore defaults to `ENABLE_OUTPUT_FEEDBACK 0`, and its `STATE` response reports `-1` for the three measured-voltage fields. This prevents floating analog inputs from being displayed as real readings.

To enable measured output feedback:

1. Connect the OFFSET RC output node to A3 through a 1 kOhm series resistor.
2. Connect the VCA RC output node to A4 through a 1 kOhm series resistor.
3. Connect the VCO RC output node to A5 through a 1 kOhm series resistor.
4. Confirm each node is always between 0 V and +5 V and shares ground with the Nano.
5. Change `#define ENABLE_OUTPUT_FEEDBACK 0` to `1` and upload again.
6. If the Nano's 5 V rail differs materially from 5.000 V, adjust `ADC_REFERENCE_MV` after measuring the rail.

The app must label the feedback values as unavailable while the firmware reports `-1`.

## Upload

1. Open `FunGen_Arduino.ino` in Arduino IDE.
2. Select **Tools -> Board -> Arduino AVR Boards -> Arduino Nano**.
3. Select the processor/bootloader variant that matches your Nano (often ATmega328P or ATmega328P (Old Bootloader)).
4. Select the correct COM port.
5. Upload.
6. Close Serial Monitor before connecting from the FunGen program; only one application can own the COM port at a time.

## Serial protocol — FunGen-Serial v1

- Encoding: ASCII
- Baud: 115200
- Framing: 8 data bits, no parity, 1 stop bit (8-N-1)
- Each command is terminated by `\n` (LF). `\r\n` is also accepted.
- Integers are decimal, with no units or spaces inside fields.
- PWM values are raw 8-bit duty values from 0 to 255.

### Host -> Arduino commands

| Command | Meaning |
|---|---|
| `HELLO?` | Handshake; Arduino responds with `HELLO` and a `STATE` line |
| `GET` | Request complete current state |
| `PING` | Link test; Arduino responds `PONG` |
| `RESET` | Set all PWM outputs to 0, capacitor mux to channel 3 (10 nF), waveform mux to channel 2 (sine) |
| `SET,ALL,<offset_pwm>,<vca_pwm>,<vco_pwm>` | Update all three PWM outputs |
| `SET,OFFSET,<pwm>` | Update OFFSET only |
| `SET,VCA,<pwm>` | Update VCA only |
| `SET,VCO,<pwm>` | Update VCO only |
| `MUX,CAP,<index>` | Select capacitor channel 0–6 |
| `MUX,WAVE,<index>` | Select waveform channel 0–2 |

### Arduino -> host responses

| Response | Meaning |
|---|---|
| `READY,FUNGEN,1.0,ADC=<0|1>` | Firmware has started |
| `HELLO,FUNGEN,1.0,ADC=<0|1>` | Handshake response; ADC indicates whether analog feedback is enabled |
| `STATE,<offset_pwm>,<vca_pwm>,<vco_pwm>,<cap_index>,<wave_index>,<buttons_mask>,<offset_mV>,<vca_mV>,<vco_mV>` | Full state snapshot |
| `OK,...` | Command accepted |
| `ERR,<reason>` | Command rejected |
| `PONG` | Ping response |
| `EVENT,BUTTON,<name>,<pressed>` | Asynchronous debounced physical-button event; 1=pressed, 0=released |

`STATE` always has 10 comma-separated fields including the `STATE` token. The three mV fields are measured ADC values when feedback is enabled; otherwise they are `-1`.

Button mask mapping:

- bit 0 = RESET
- bit 1 = UP
- bit 2 = DOWN
- bit 3 = LEFT
- bit 4 = RIGHT
- bit 5 = SELECT

The three PWM outputs are commanded outputs, not proof of an externally measured voltage unless optional ADC feedback has been wired and enabled.
