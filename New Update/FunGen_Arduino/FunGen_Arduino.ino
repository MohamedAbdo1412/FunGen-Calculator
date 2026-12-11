/*
  FunGen - Arduino Nano Firmware
  Board: Arduino Nano / ATmega328P, 16 MHz

  Hardware functions:
    - D11: OFFSET PWM -> R1/C7 RC low-pass output
    - D10: VCA PWM    -> R2/C16 RC low-pass output
    - D9 : VCO PWM    -> R3/C17 RC low-pass output
    - A0/A1/A2: CD4051 U5 capacitor mux select A/B/C (c0/c1/c2)
    - D12/D8: CD4051 U8 waveform mux select A/B (w0/w1); U8 C is hard-wired LOW
    - D7/D6/D5/D4/D3/D2: RESET/UP/DOWN/LEFT/RIGHT/SELECT buttons, active LOW
    - D0/D1: USB serial RX/TX

  IMPORTANT HARDWARE CORRECTION:
    ATmega328P Nano pins A6 and A7 are analog-input-only. Do not use them
    to drive the waveform mux. Move w0 to D12 and w1 to D8 as documented.

  Serial protocol: FunGen-Serial v1, 115200 baud, 8-N-1, newline terminated.
    Host -> device:
      HELLO?
      GET
      PING
      RESET
      SET,ALL,<offset_pwm>,<vca_pwm>,<vco_pwm>
      SET,OFFSET,<pwm>
      SET,VCA,<pwm>
      SET,VCO,<pwm>
      MUX,CAP,<0..6>
      MUX,WAVE,<0..2>

    Device -> host:
      READY,FUNGEN,1.0,ADC=<0|1>
      HELLO,FUNGEN,1.0,ADC=<0|1>
      STATE,<offset_pwm>,<vca_pwm>,<vco_pwm>,<cap_index>,<wave_index>,<buttons_mask>,<offset_mV>,<vca_mV>,<vco_mV>
      OK,...
      ERR,<reason>
      PONG
      EVENT,BUTTON,<RESET|UP|DOWN|LEFT|RIGHT|SELECT>,<0|1>

    PWM values are raw 8-bit duty values: 0..255.
    ADC values are millivolts. They are -1 when output feedback is disabled.
    Button event value: 1 = pressed, 0 = released.
    buttons_mask bits: bit0 RESET, bit1 UP, bit2 DOWN, bit3 LEFT,
                       bit4 RIGHT, bit5 SELECT.

  Optional analog feedback:
    To measure the three filtered PWM outputs, connect the RC filter output
    nodes to A3 (OFFSET), A4 (VCA), and A5 (VCO), respectively, through 1k
    series resistors. Only enable ENABLE_OUTPUT_FEEDBACK after confirming
    each node is always between 0V and +5V and shares GND with the Nano.
    The supplied schematic does not currently show these three feedback wires.
*/

#include <Arduino.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

#define FUNGEN_PROTOCOL_VERSION "1.0"
#define SERIAL_BAUD_RATE 115200UL
#define DEBOUNCE_MS 25UL
#define SERIAL_LINE_BUFFER_SIZE 80

// Set to 1 ONLY after adding and checking the optional A3/A4/A5 feedback wires.
#define ENABLE_OUTPUT_FEEDBACK 0
#define ADC_REFERENCE_MV 5000L
#define ADC_AVERAGE_SAMPLES 8U

// PWM outputs (all are hardware PWM pins on the ATmega328P).
const uint8_t PIN_OFFSET_PWM = 11; // OC2A / Timer2
const uint8_t PIN_VCA_PWM    = 10; // OC1B / Timer1
const uint8_t PIN_VCO_PWM    = 9;  // OC1A / Timer1

// U5 capacitor mux select inputs: A=c0, B=c1, C=c2.
const uint8_t PIN_CAP_S0 = A0; // c0 -> U5 pin 11 (A)
const uint8_t PIN_CAP_S1 = A1; // c1 -> U5 pin 10 (B)
const uint8_t PIN_CAP_S2 = A2; // c2 -> U5 pin 9  (C)

// U8 waveform mux select inputs: A=w0, B=w1. U8 C (pin 9) is tied to GND.
// These MUST be digital-capable pins; A6/A7 cannot be used here.
const uint8_t PIN_WAVE_S0 = 12; // w0 -> U8 pin 11 (A)
const uint8_t PIN_WAVE_S1 = 8;  // w1 -> U8 pin 10 (B)

// Physical buttons, wired from pin to GND, using INPUT_PULLUP.
enum ButtonIndex : uint8_t {
  BUTTON_RESET = 0,
  BUTTON_UP,
  BUTTON_DOWN,
  BUTTON_LEFT,
  BUTTON_RIGHT,
  BUTTON_SELECT,
  BUTTON_COUNT
};

struct ButtonState {
  const char *name;
  uint8_t pin;
  uint8_t maskBit;
  bool rawHigh;
  bool stableHigh;
  unsigned long lastRawChangeMs;
};

ButtonState buttons[BUTTON_COUNT] = {
  {"RESET",  7, 0, true, true, 0},
  {"UP",     6, 1, true, true, 0},
  {"DOWN",   5, 2, true, true, 0},
  {"LEFT",   4, 3, true, true, 0},
  {"RIGHT",  3, 4, true, true, 0},
  {"SELECT", 2, 5, true, true, 0}
};

// Optional ADC feedback input mapping.
const uint8_t PIN_OFFSET_FEEDBACK = A3;
const uint8_t PIN_VCA_FEEDBACK    = A4;
const uint8_t PIN_VCO_FEEDBACK    = A5;

// Current commanded state.
uint8_t offsetPwm = 0;
uint8_t vcaPwm = 0;
uint8_t vcoPwm = 0;
uint8_t capMuxIndex = 3;  // 10 nF default
uint8_t waveMuxIndex = 2; // Sine default

char serialLine[SERIAL_LINE_BUFFER_SIZE];
uint8_t serialLineLength = 0;
bool serialLineOverflow = false;

// Forward declaration used by the state serializer.
uint8_t getButtonsMask();

// -----------------------------------------------------------------------------
// Low-level hardware helpers
// -----------------------------------------------------------------------------

void configurePwmTimers() {
  /*
    Use 8-bit Fast PWM with prescaler 1 on Timer1 and Timer2.
      D9, D10, D11: approximately 16 MHz / 256 = 62.5 kHz.

    Timer0 is deliberately untouched so millis(), micros(), and delay() keep
    their normal Arduino timing.

    Do not use Servo (Timer1) or tone() (Timer2) in this firmware.
  */

  // Timer1: Fast PWM 8-bit, mode 5 (WGM13:0 = 0101), prescaler = 1.
  TCCR1A = _BV(WGM10);
  TCCR1B = _BV(WGM12) | _BV(CS10);

  // Timer2: Fast PWM, mode 3 (WGM22:0 = 011), prescaler = 1.
  TCCR2A = _BV(WGM20) | _BV(WGM21);
  TCCR2B = _BV(CS20);
}

void writePwmOutputs() {
  analogWrite(PIN_OFFSET_PWM, offsetPwm);
  analogWrite(PIN_VCA_PWM, vcaPwm);
  analogWrite(PIN_VCO_PWM, vcoPwm);
}

void setCapMux(uint8_t channel) {
  capMuxIndex = channel;
  digitalWrite(PIN_CAP_S0, (channel & 0x01U) ? HIGH : LOW);
  digitalWrite(PIN_CAP_S1, (channel & 0x02U) ? HIGH : LOW);
  digitalWrite(PIN_CAP_S2, (channel & 0x04U) ? HIGH : LOW);
}

void setWaveMux(uint8_t channel) {
  waveMuxIndex = channel;
  // U8 select pin A is w0 (LSB), B is w1. C is physically grounded.
  digitalWrite(PIN_WAVE_S0, (channel & 0x01U) ? HIGH : LOW);
  digitalWrite(PIN_WAVE_S1, (channel & 0x02U) ? HIGH : LOW);
}

void applyDefaults() {
  // Safe electrical startup/reset state: all control PWM outputs at zero.
  offsetPwm = 0;
  vcaPwm = 0;
  vcoPwm = 0;
  setCapMux(3);  // U5 channel 3 = 10 nF
  setWaveMux(2); // U8 channel 2 = sine
  writePwmOutputs();
}

// -----------------------------------------------------------------------------
// Optional analog output readback
// -----------------------------------------------------------------------------

long readAverageMillivolts(uint8_t analogPin) {
#if ENABLE_OUTPUT_FEEDBACK
  uint32_t total = 0;
  for (uint8_t i = 0; i < ADC_AVERAGE_SAMPLES; ++i) {
    total += (uint16_t)analogRead(analogPin);
  }
  const uint32_t averageAdc = total / ADC_AVERAGE_SAMPLES;
  return (long)((averageAdc * (uint32_t)ADC_REFERENCE_MV + 511UL) / 1023UL);
#else
  (void)analogPin;
  return -1L;
#endif
}

// -----------------------------------------------------------------------------
// Serial response helpers
// -----------------------------------------------------------------------------

void sendState() {
  const long offsetMv = readAverageMillivolts(PIN_OFFSET_FEEDBACK);
  const long vcaMv = readAverageMillivolts(PIN_VCA_FEEDBACK);
  const long vcoMv = readAverageMillivolts(PIN_VCO_FEEDBACK);

  Serial.print(F("STATE,"));
  Serial.print(offsetPwm);
  Serial.print(',');
  Serial.print(vcaPwm);
  Serial.print(',');
  Serial.print(vcoPwm);
  Serial.print(',');
  Serial.print(capMuxIndex);
  Serial.print(',');
  Serial.print(waveMuxIndex);
  Serial.print(',');
  Serial.print(getButtonsMask());
  Serial.print(',');
  Serial.print(offsetMv);
  Serial.print(',');
  Serial.print(vcaMv);
  Serial.print(',');
  Serial.println(vcoMv);
}

void sendReady() {
  Serial.print(F("READY,FUNGEN,"));
  Serial.print(FUNGEN_PROTOCOL_VERSION);
  Serial.print(F(",ADC="));
  Serial.println(ENABLE_OUTPUT_FEEDBACK ? '1' : '0');
}

void sendError(const __FlashStringHelper *reason) {
  Serial.print(F("ERR,"));
  Serial.println(reason);
}

// -----------------------------------------------------------------------------
// Button scanning and debouncing
// -----------------------------------------------------------------------------

uint8_t getButtonsMask() {
  uint8_t mask = 0;
  for (uint8_t i = 0; i < BUTTON_COUNT; ++i) {
    // Stable LOW means pressed.
    if (!buttons[i].stableHigh) {
      mask |= (uint8_t)(1U << buttons[i].maskBit);
    }
  }
  return mask;
}

void emitButtonEvent(const ButtonState &button, bool pressed) {
  Serial.print(F("EVENT,BUTTON,"));
  Serial.print(button.name);
  Serial.print(',');
  Serial.println(pressed ? '1' : '0');
}

void scanButtons() {
  const unsigned long now = millis();

  for (uint8_t i = 0; i < BUTTON_COUNT; ++i) {
    ButtonState &button = buttons[i];
    const bool readingHigh = (digitalRead(button.pin) == HIGH);

    if (readingHigh != button.rawHigh) {
      button.rawHigh = readingHigh;
      button.lastRawChangeMs = now;
    }

    if ((button.rawHigh != button.stableHigh) &&
        (now - button.lastRawChangeMs >= DEBOUNCE_MS)) {
      button.stableHigh = button.rawHigh;
      const bool pressed = !button.stableHigh;
      emitButtonEvent(button, pressed);

      if ((i == BUTTON_RESET) && pressed) {
        applyDefaults();
        Serial.println(F("OK,RESET"));
      }
    }
  }
}

// -----------------------------------------------------------------------------
// Command parsing
// -----------------------------------------------------------------------------

bool parseUnsignedInRange(const char *text, long minimum, long maximum, long &value) {
  if (text == NULL || *text == '\0') {
    return false;
  }

  // Reject signs and whitespace to keep the wire protocol unambiguous.
  for (const char *p = text; *p != '\0'; ++p) {
    if (!isdigit((unsigned char)*p)) {
      return false;
    }
  }

  char *endPointer = NULL;
  const long parsed = strtol(text, &endPointer, 10);
  if ((endPointer == text) || (*endPointer != '\0') ||
      (parsed < minimum) || (parsed > maximum)) {
    return false;
  }

  value = parsed;
  return true;
}

uint8_t splitTokens(char *line, char *tokens[], uint8_t maxTokens) {
  uint8_t count = 0;
  char *savePointer = NULL;
  char *token = strtok_r(line, ",", &savePointer);

  while (token != NULL) {
    if (count >= maxTokens) {
      return (uint8_t)(maxTokens + 1U);
    }
    tokens[count++] = token;
    token = strtok_r(NULL, ",", &savePointer);
  }
  return count;
}

void processCommand(char *line) {
  // Commands are case-insensitive. Strip surrounding ASCII spaces/tabs.
  while ((*line == ' ') || (*line == '\t')) {
    ++line;
  }
  size_t length = strlen(line);
  while (length > 0 && ((line[length - 1] == ' ') || (line[length - 1] == '\t'))) {
    line[--length] = '\0';
  }
  if (length == 0) {
    return;
  }

  for (size_t i = 0; i < length; ++i) {
    line[i] = (char)toupper((unsigned char)line[i]);
  }

  char *tokens[6];
  const uint8_t tokenCount = splitTokens(line, tokens, 6);
  if (tokenCount == 0 || tokenCount > 6) {
    sendError(F("BAD_COMMAND"));
    return;
  }

  if ((tokenCount == 1) && (strcmp(tokens[0], "HELLO?") == 0)) {
    Serial.print(F("HELLO,FUNGEN,"));
    Serial.print(FUNGEN_PROTOCOL_VERSION);
    Serial.print(F(",ADC="));
    Serial.println(ENABLE_OUTPUT_FEEDBACK ? '1' : '0');
    sendState();
    return;
  }

  if ((tokenCount == 1) && (strcmp(tokens[0], "GET") == 0)) {
    sendState();
    return;
  }

  if ((tokenCount == 1) && (strcmp(tokens[0], "PING") == 0)) {
    Serial.println(F("PONG"));
    return;
  }

  if ((tokenCount == 1) && (strcmp(tokens[0], "RESET") == 0)) {
    applyDefaults();
    Serial.println(F("OK,RESET"));
    sendState();
    return;
  }

  if ((tokenCount >= 2) && (strcmp(tokens[0], "SET") == 0)) {
    long value1 = 0;
    long value2 = 0;
    long value3 = 0;

    if ((strcmp(tokens[1], "ALL") == 0) && (tokenCount == 5)) {
      if (!parseUnsignedInRange(tokens[2], 0, 255, value1) ||
          !parseUnsignedInRange(tokens[3], 0, 255, value2) ||
          !parseUnsignedInRange(tokens[4], 0, 255, value3)) {
        sendError(F("PWM_RANGE_0_255"));
        return;
      }

      // Store then update all three outputs together from one command.
      offsetPwm = (uint8_t)value1;
      vcaPwm = (uint8_t)value2;
      vcoPwm = (uint8_t)value3;
      writePwmOutputs();

      Serial.print(F("OK,SET,ALL,"));
      Serial.print(offsetPwm);
      Serial.print(',');
      Serial.print(vcaPwm);
      Serial.print(',');
      Serial.println(vcoPwm);
      return;
    }

    if ((tokenCount == 3) &&
        (strcmp(tokens[1], "OFFSET") == 0 ||
         strcmp(tokens[1], "VCA") == 0 ||
         strcmp(tokens[1], "VCO") == 0)) {
      if (!parseUnsignedInRange(tokens[2], 0, 255, value1)) {
        sendError(F("PWM_RANGE_0_255"));
        return;
      }

      if (strcmp(tokens[1], "OFFSET") == 0) {
        offsetPwm = (uint8_t)value1;
        analogWrite(PIN_OFFSET_PWM, offsetPwm);
      } else if (strcmp(tokens[1], "VCA") == 0) {
        vcaPwm = (uint8_t)value1;
        analogWrite(PIN_VCA_PWM, vcaPwm);
      } else {
        vcoPwm = (uint8_t)value1;
        analogWrite(PIN_VCO_PWM, vcoPwm);
      }

      Serial.print(F("OK,SET,"));
      Serial.print(tokens[1]);
      Serial.print(',');
      Serial.println((uint8_t)value1);
      return;
    }

    sendError(F("SET_SYNTAX"));
    return;
  }

  if ((tokenCount == 3) && (strcmp(tokens[0], "MUX") == 0)) {
    long index = 0;

    if (strcmp(tokens[1], "CAP") == 0) {
      if (!parseUnsignedInRange(tokens[2], 0, 6, index)) {
        sendError(F("CAP_INDEX_RANGE_0_6"));
        return;
      }
      setCapMux((uint8_t)index);
      Serial.print(F("OK,MUX,CAP,"));
      Serial.println(capMuxIndex);
      return;
    }

    if (strcmp(tokens[1], "WAVE") == 0) {
      if (!parseUnsignedInRange(tokens[2], 0, 2, index)) {
        sendError(F("WAVE_INDEX_RANGE_0_2"));
        return;
      }
      setWaveMux((uint8_t)index);
      Serial.print(F("OK,MUX,WAVE,"));
      Serial.println(waveMuxIndex);
      return;
    }

    sendError(F("MUX_TYPE"));
    return;
  }

  sendError(F("UNKNOWN_COMMAND"));
}

void readSerialCommands() {
  while (Serial.available() > 0) {
    const char incoming = (char)Serial.read();

    if (incoming == '\r') {
      continue;
    }

    if (incoming == '\n') {
      if (serialLineOverflow) {
        sendError(F("LINE_TOO_LONG"));
      } else {
        serialLine[serialLineLength] = '\0';
        processCommand(serialLine);
      }
      serialLineLength = 0;
      serialLineOverflow = false;
      continue;
    }

    if (!serialLineOverflow) {
      if (serialLineLength < (SERIAL_LINE_BUFFER_SIZE - 1U)) {
        serialLine[serialLineLength++] = incoming;
      } else {
        serialLineOverflow = true;
      }
    }
  }
}

// -----------------------------------------------------------------------------
// Arduino entry points
// -----------------------------------------------------------------------------

void setup() {
  pinMode(PIN_OFFSET_PWM, OUTPUT);
  pinMode(PIN_VCA_PWM, OUTPUT);
  pinMode(PIN_VCO_PWM, OUTPUT);

  pinMode(PIN_CAP_S0, OUTPUT);
  pinMode(PIN_CAP_S1, OUTPUT);
  pinMode(PIN_CAP_S2, OUTPUT);
  pinMode(PIN_WAVE_S0, OUTPUT);
  pinMode(PIN_WAVE_S1, OUTPUT);

  for (uint8_t i = 0; i < BUTTON_COUNT; ++i) {
    pinMode(buttons[i].pin, INPUT_PULLUP);
    const bool initialHigh = (digitalRead(buttons[i].pin) == HIGH);
    buttons[i].rawHigh = initialHigh;
    buttons[i].stableHigh = initialHigh;
    buttons[i].lastRawChangeMs = millis();
  }

#if ENABLE_OUTPUT_FEEDBACK
  pinMode(PIN_OFFSET_FEEDBACK, INPUT);
  pinMode(PIN_VCA_FEEDBACK, INPUT);
  pinMode(PIN_VCO_FEEDBACK, INPUT);
#endif

  configurePwmTimers();
  applyDefaults();

  Serial.begin(SERIAL_BAUD_RATE);
  sendReady();
}

void loop() {
  readSerialCommands();
  scanButtons();
}
