<div align="center">

# ⚡ FUNGEN Calculator

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B-green.svg)](https://nodejs.org/)
[![Browser](https://img.shields.io/badge/Browser-Chrome%20%7C%20Firefox%20%7C%20Edge-blue.svg)](https://browserslist.dev/)
[![Tests](https://img.shields.io/badge/Tests-40%2F40%20passing-brightgreen.svg)](tests/run-tests.js)
[![No Dependencies](https://img.shields.io/badge/Dependencies-None-orange.svg)](package.json)

**A self-contained, precision engineering calculator for discrete function-generator design.**

Converts a desired output specification into complete hardware configuration:
integrator-capacitor MUX, signal-type MUX, VCA gain/DAC, VCO control voltage/DAC, DC-offset DAC,
clipping validation — with a full six-section engineering report and expandable calculation steps.

**Pure HTML5/CSS3/JS • Zero dependencies • No build step • Runs offline**

</div>

---

## 🚀 Quick Start

```bash
# Clone and open directly in browser
git clone <repo-url>
cd FunGen-Calculator
# Open index.html in Chrome, Edge, or Firefox
```

Or serve locally (recommended for LocalStorage):

```powershell
cd FunGen-Calculator
python -m http.server 8080
# Then open http://localhost:8080/
```

---

## ✨ Features

| Feature | Description |
|---------|-------------|
| 🎯 **Precision Engine** | Analytical VCA inverse + bisection VCO solver, no linear approximations |
| 🔧 **Hardware Calibration** | MCP4922 two-point calibration, VCA gain, VCO control, MOSFET Vd mapping |
| 📊 **Auto Capacitor Selection** | Scores all feasible capacitors by symmetry, margin, current ratio |
| 📝 **Six-Section Report** | General, Capacitor MUX, Signal MUX, VCA, VCO, DC Offset |
| 🔍 **Expandable Details** | Every formula, substitution, and result with units |
| 💾 **Records & Snapshots** | LocalStorage persistence with immutable hardware snapshots |
| 📤 **Export/Import** | JSON records with replace/merge modes |
| 🎨 **Dark Technical UI** | Responsive, accessible, keyboard-friendly |

---

## 🏗 Architecture

```
FunGen-Calculator/
├── index.html              # Application shell
├── css/style.css           # Dark technical UI, responsive
├── js/
│   ├── config.js           # Default hardware model, deep clone/merge
│   ├── dac.js              # MCP4922 transfer function & calibration
│   ├── mux.js              # Capacitor/Signal MUX helpers
│   ├── vca.js              # Experimental & theoretical VCA models
│   ├── vco.js              # VCO equations, range analysis, bisection
│   ├── calculations.js     # Orchestrator (input → report, no DOM)
│   ├── storage.js          # LocalStorage persistence, export/import
│   └── app.js              # UI rendering, events, settings, records
├── tests/run-tests.js      # 40/40 engine tests (Node)
└── README.md               # This document
```

**Separation of concerns:** All engineering math lives in `js/*.js`. The UI (`app.js`) only gathers inputs, calls `FUNGEN.calculations.calculateConfiguration(input, config)`, and renders the report.

---

## 📐 Equations Reference

### VCA — Experimental Calibrated Model (Primary)

```math
A_v = a + b V_c + c V_c^2 \quad (V_c < V_{c,\text{limit}})
```

```math
A_v = A_{v,\text{max}} \quad (V_c \ge V_{c,\text{limit}})
```

| Parameter | Default | Description |
|-----------|---------|-------------|
| `a` | `0.0019` | Constant offset |
| `b` | `0.635` | Linear coefficient (V⁻¹) |
| `c` | `0.023` | Quadratic coefficient (V⁻²) |
| `Vc,limit` | `3.4 V` | Saturation threshold |
| `Av,max` | `2.477` | Maximum gain |

**Inverse:** Analytical quadratic solution. Saturation handled by clamping `Vc` to `Vc,limit`.

### VCA — Theoretical JFET Model (Comparison)

```math
g_1(V_c) = \frac{2 I_{DSS1}}{V_{P1}}\left(1-\frac{V_c}{V_{P1}}\right)
\qquad
g_2 = \frac{2 I_{DSS2}}{V_{P2}}
```

```math
A_v = \frac{R_3(g_2-g_1)}{1 + R_5/R_6 + R_5 g_2}
```

*Inverse solved by bisection on `[0, VP1]`. Requires IDSS/VP calibration.*

---

### VCO — Core Equations

```math
V_+ = \frac{V_9 R_8}{R_6+R_8}
\qquad
I_{ref} = \frac{V_9-V_+}{R_7}
\qquad
V_{th} = \frac{V_{sat} R_{10}}{R_9+R_{10}}
```

```math
V_c = \text{offset} + \text{gain} \cdot 
\begin{cases}
\text{span} - V_{dac} & \text{inverted}\\
V_{dac} & \text{normal}
\end{cases}
```

```math
V_D = \text{clamp}(\text{offset}_D + \text{gain}_D \cdot V_c,\ V_{min},\ V_{max})
```

```math
I_{M1} = \frac{V_+ - V_D}{R_5}
\qquad
S_1 = \frac{I_{ref}}{C}
\qquad
S_2 = \frac{I_{M1}-I_{ref}}{C}
```

```math
t_{off} = \frac{2V_{th}}{S_1}
\qquad
t_{on} = \frac{2V_{th}}{S_2}
\qquad
f = \frac{1}{t_{off}+t_{on}}
```

**Symmetry condition (diagnostic):** `Im1 = 2·Iref` → `f_{sym} = I_{ref}/(4CV_{th})`

---

### Piecewise Vd Equation (Empirical)

Two calibrated ranges with cubic in log-log space:

**Range 1: 1 kHz – 10 kHz** (reference 1 kHz)
```math
x = \log_{10}(f / 1000)
\qquad
y = c_3 x^3 + c_2 x^2 + c_1 x + c_0
\qquad
V_D = 10^y
```

**Range 2: 10 kHz – 100 kHz** (reference 10 kHz)
```math
t = \log_{10}(f / 10000)
\qquad
y = d_3 t^3 + d_2 t^2 + d_1 t + d_0
\qquad
V_D = 10^y
```

| Coefficient | Range 1 (1k–10k) | Range 2 (10k–100k) |
|-------------|------------------|---------------------|
| `c₃` / `d₃` | `-0.000691230072893845` | `-0.000705703155832451` |
| `c₂` / `d₂` | `-0.0235965062209673` | `-0.02288220175426715` |
| `c₁` / `d₁` | `0.90197314351171` | `0.8526977490313373` |
| `c₀` / `d₀` | `-1.95860731484178` | `-1.080921944537738` |

*Boundary continuity at 10 kHz: < 1 nV difference*

---

### VCO Solver

**Bisection on `Vc`** over the DAC/control window. No linear frequency approximation.

- **Bracket:** Auto-detected via `analyzeRange()` per capacitor
- **Tolerance:** `max(1e-12, target × 1e-10)` Hz
- **Max iterations:** 200 (configurable)
- **Output:** `Vc`, converged flag, iterations, residual Hz, bracket

Final report recomputes at **quantized DAC voltage** for actual frequency.

---

### MCP4922 DAC Model

```math
V_{ideal} = \frac{V_{ref} \cdot G \cdot D}{2^N}
\qquad
V_{actual} = \text{calGain} \cdot V_{ideal} + \text{calOffset}
```

```math
D = \text{round}\left(\frac{(V_{dac}-\text{calOffset})}{\text{calGain}} \cdot \frac{2^N}{V_{ref}\cdot G}\right)
```

- Codes clamped to `[0, 2^N-1]`
- **Neighbour search** (±2 codes) minimizes quantization error
- `saturated` flag for unreachable requests

---

### DC Offset Mapping

```math
V_{out} = \text{analogOffset} + \text{calibration} + \text{analogGain} \cdot
\begin{cases}
V_{dac} & \text{normal}\\
DAC_{min}+DAC_{max}-V_{dac} & \text{inverted}
\end{cases}
```

**Clipping check:** `V_{max} = V_{offset} + V_{pp}/2`, `V_{min} = V_{offset} - V_{pp}/2`

---

## 🔧 Default Hardware Constants

| Parameter | Value | Unit |
|-----------|-------|------|
| **VCO Resistors** | | |
| `R5` | `3740` | Ω |
| `R6` | `10000` | Ω |
| `R7` | `7500` | Ω |
| `R8` | `10000` | Ω |
| `R9` | `10000` | Ω |
| `R10` | `10000` | Ω |
| `C2` | `100` | nF |
| `Vsat` | `3.5` | V |
| `VCC` | `+15` | V |
| `VEE` | `-15` | V |
| **VCA Resistors** | | |
| `R3` | `3900` | Ω |
| `R5` | `1000` | Ω |
| `R6` | `10000` | Ω |
| **Capacitors (MUX)** | | |
| Index 0 | `1` | µF |
| Index 1 | `100` | nF |
| Index 2 | `50` | nF |
| Index 3 | `10` | nF |
| Index 4 | `1` | nF |
| Index 5 | `500` | pF |
| Index 6 | `50` | pF |
| Index 7 | `1` | pF |
| **MCP4922** | | |
| Vref | `5` | V |
| Gain | `2` (VCA,Offset) / `1` (VCO) | — |
| Resolution | `12` | bits |

---

## 🎮 Usage Guide

### Calculator Page

1. **Enter target:** Frequency (Hz), Waveform (Sine/Triangle/Square)
2. **Amplitude mode:** `Output Vpp` or `Direct VCA gain`
3. **DC offset:** Volts
4. **Capacitor mode:** `Automatic` (ranked) or `Forced` (fixed MUX index)
5. **VCA model:** `Experimental` (default) or `Theoretical`
6. **Calculate** → Six-section report with expandable details

### Settings Page

Six sections:
- **A. General** — Frequency limits, solver params, display precision
- **B. VCO** — Resistors, supplies, DAC→Vc mapping, Vd equation
- **C. VCA** — Model, resistors, experimental/theoretical params
- **D. DACs** — MCP4922 CS pins, channel allocation, calibration
- **E. Capacitor MUX** — Address width, capacitor bank editor
- **F. Signal MUX & Offset** — Signal codes, offset mapping

### Records

- **Save** → Stores input + full report + hardware snapshot
- **Load** → Restores exact calculation (uses embedded snapshot)
- **Export** → Single `.json` or collection `fungen-records-YYYY-MM-DD.json`
- **Import** → Replace matching or import as copies

---

## 🧪 Testing

```bash
# Run engine tests (Node.js 18+)
node tests/run-tests.js

# Expected: 40/40 passing
```

| Suite | Tests |
|-------|-------|
| Configuration & Defaults | 2 |
| DAC Transfer Function | 4 |
| VCA (Experimental + Theoretical) | 7 |
| VCO Reference & Equations | 9 |
| Offset Mapping | 4 |
| Complete Configuration | 14 |
| **Total** | **40** |

---

## 📦 Project Structure

```mermaid
graph TD
    A[index.html] --> B[js/app.js]
    B --> C[js/calculations.js]
    C --> D[js/vco.js]
    C --> E[js/vca.js]
    C --> F[js/dac.js]
    C --> G[js/mux.js]
    C --> H[js/config.js]
    H --> I[js/storage.js]
    B --> H
    B --> I
    style A fill:#f9f,stroke:#333
    style C fill:#bbf,stroke:#333
    style D fill:#bfb,stroke:#333
    style E fill:#bfb,stroke:#333
    style F fill:#bfb,stroke:#333
    style G fill:#bfb,stroke:#333
    style H fill:#ffb,stroke:#333
    style I fill:#fbf,stroke:#333
```

---

## 📁 Records Schema (v1)

```json
{
  "id": "rec_abc123",
  "name": "My Configuration",
  "notes": "Calibrated for rev-2 board",
  "createdAt": "2025-01-15T10:30:00.000Z",
  "updatedAt": "2025-01-15T10:30:00.000Z",
  "input": { "frequency": 10000, "signalType": "sine", ... },
  "report": { "version": 1, "valid": true, "vco": {...}, "vca": {...}, ... },
  "hardwareSnapshot": { "vco": {...}, "vca": {...}, "dacs": [...], ... },
  "dacCodes": { "vca": 876, "vco": 3836, "offset": 2048 }
}
```

**Snapshot immutability:** Changing global Settings never affects loaded historical records.

---

## ⚙️ LocalStorage Keys

| Key | Contents |
|-----|----------|
| `fungen.calculator.settings.v1` | Hardware model (vco, vca, dacs, caps, mux, offset) |
| `fungen.calculator.records.v1` | Array of record objects |

---

## ⚠️ Assumptions & Limitations

| Item | Details |
|------|---------|
| **Signal MUX** | Placeholder encoding. Real hardware codes must be entered in Settings. |
| **Vd Equation** | Piecewise empirical fit. Calibrate against your specific MOSFET. |
| **MCP4922 Model** | Ideal + 2-point calibration. Supply-rail headroom not modeled. |
| **Op-Amp Swing** | Not simulated beyond `vmin`/`vmax` clamps. |
| **Temperature** | Not modeled. Coefficients are room-temperature calibrations. |
| **Units** | All internal SI. UI converts display units automatically. |

---

## 🛠 Development

```bash
# No build step required. Just edit and refresh browser.

# Syntax check
node --check js/*.js

# Run tests
node tests/run-tests.js
```

### Code Style

- ES5-compatible (runs in any modern browser without transpilation)
- IIFE modules exposing `window.FUNGEN` namespace
- No frameworks, bundlers, or package managers
- Tab indentation, 2-space for objects

---

## 📄 License

MIT License — see [LICENSE](LICENSE) for details.

---

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Add tests for new functionality
4. Ensure `node tests/run-tests.js` passes
5. Submit a PR with clear description

---

## 🙏 Acknowledgments

- **MCP4922** DAC by Microchip
- **2N7002** MOSFET Vd characterization
- Engineering community for VCO/VCA topologies

---

<div align="center">

**Built for precision. Designed for engineers.**

⭐ Star this repo if it helps your projects!

</div>