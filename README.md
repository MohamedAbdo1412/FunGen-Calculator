# FUNGEN Calculator

A self-contained engineering calculator for a discrete function-generator design. It converts a
desired output specification into:

- integrator-capacitor MUX selection,
- signal-type MUX code,
- VCA gain and VCA DAC code,
- VCO control voltage, DAC voltage and DAC code,
- DC-offset DAC voltage and code,
- combined amplitude/offset clipping validation,
- a complete six-section engineering report with expandable calculation steps.

The application is plain HTML5, CSS3 and JavaScript. There is no framework, build step, package
installation, backend or database.

---

## Quick start

1. Open `index.html` in a modern browser (Chrome, Edge or Firefox).
2. Leave the defaults or enter a target frequency, waveform, amplitude/gain and DC offset.
3. Press **Calculate Configuration**.
4. Review the engineering report and open **Show Calculation Details** for every formula, substitution and result.
5. Use **Save record** to store the configuration in LocalStorage.

No server is required. If a browser is configured to restrict LocalStorage for `file://` pages, serve
the folder with any static HTTP server instead; the application logic is identical.

Example local server (optional):

```powershell
cd "C:\Users\lap_shop\Desktop\FunGen Calculator"
python -m http.server 8080
# then open http://localhost:8080/
```

The calculator is the landing page; **Records** and **Settings** are available from the top bar.

---

## Project structure

```
index.html              Application shell and calculator/records/settings containers
css/style.css           Dark technical UI, responsive layout
js/config.js            Default hardware model, deep clone/merge utilities
js/dac.js               MCP4922 transfer function, calibration and code conversion
js/mux.js               Capacitor-MUX and signal-MUX helpers
js/vca.js               Experimental and theoretical VCA gain models and inverse solvers
js/vco.js               VCO equations, range analysis and bisection solver
js/calculations.js      Orchestrator: input → complete report (no DOM access)
js/storage.js           Settings/records persistence, export/import serialization
js/app.js               UI rendering, events, settings editor, records workflow
tests/run-tests.js      Automated engine tests (Node)
README.md               This document
```

All engineering calculations live outside `app.js`. The UI only gathers inputs, calls
`FUNGEN.calculations.calculateConfiguration(input, config)` and renders the returned report.

---

## Units and conventions

All stored hardware values use SI base units:

| Quantity | Unit |
|---|---|
| Resistance | ohm (Ω) |
| Capacitance | farad (F) |
| Voltage | volt (V) |
| Current | ampere (A) |
| Frequency | hertz (Hz) |

The Settings UI displays capacitors in engineering units (mF, µF, nF, pF) and converts back to
farads when saving. C2 is edited in nF and stored in farads. IDSS is edited in mA and stored in
amperes.

Input amplitude is in **volts peak-to-peak (Vpp)**. Frequency is in hertz. DC offset is in volts.

---

## Calculator workflow

### Input modes

**Amplitude mode — Output Vpp**

The VCA gain is derived from the requested output amplitude and the configured internal generator
amplitude:

\[
A_v = \frac{V_{pp,out}}{V_{pp,internal}}
\]

**Amplitude mode — Direct gain**

The output amplitude is derived from the requested VCA gain:

\[
V_{pp,out} = A_v \cdot V_{pp,internal}
\]

Amplitude and direct-gain entry are mutually exclusive. The active field is shown by the segmented
control.

### Capacitor mode

- **Automatic** evaluates every configured capacitor and ranks the feasible ones.
- **Forced** holds one MUX index fixed. The report clearly states whether that capacitor can achieve
  the requested frequency.

The two capacitor modes are mutually exclusive.

---

## Engineering report

The report contains six sections:

| Section | Contents |
|---|---|
| **A. General configuration** | Requested/actual frequency, amplitude, gain, offset, selected capacitor and signal MUX, validity |
| **B. Capacitor MUX** | Selected capacitor, MUX index/binary code, achievable frequency window, DAC code, and a full candidate table |
| **C. Signal-type MUX** | Waveform, index, binary code and individual control bits |
| **D. VCA** | Model, desired/actual gain, control voltage, DAC panel, saturation state |
| **E. VCO** | Reference values, slopes, half-periods, period, control voltage, DAC panel, solver status |
| **F. DC offset** | Offset mapping, DAC panel, actual offset, error and clipping validation |

**Show Calculation Details** expands a table of every calculation step with:

- step title,
- formula,
- numeric substitution or modelling note,
- result and units.

The report is recalculated numerically after DAC quantization, so the displayed actual frequency,
gain and offset include real 12-bit DAC resolution.

---

## VCA model

### Experimental calibrated model (primary)

\[
A_v = a + bV_c + cV_c^2 \quad (V_c < V_{c,limit})
\]

\[
A_v = A_{v,max} \quad (V_c \ge V_{c,limit})
\]

Defaults: `a = 0.0019`, `b = 0.635`, `c = 0.023`, `Vc,limit = 3.4 V`, `Av,max = 2.477`.

The inverse solves the quadratic analytically. If the requested gain lies in the saturation
transition, the control voltage is limited to `Vc,limit` and a warning is reported. A request above
`Av,max` is rejected as unreachable.

### Theoretical JFET model (comparison)

\[
g_1(V_c) = \frac{2 I_{DSS1}}{V_{P1}}\left(1-\frac{V_c}{V_{P1}}\right)
\]

\[
g_2 = \frac{2 I_{DSS2}}{V_{P2}}
\]

\[
A_v = \frac{R_3(g_2-g_1)}{1 + R_5/R_6 + R_5g_2}
\]

The inverse is solved by bisection over `[0, VP1]`. The theoretical model depends on IDSS/VP
calibration and is intended for comparison with the measured model.

---

## VCO model

The oscillator equations are:

\[
V_+ = \frac{V_9 R_8}{R_6+R_8}
\qquad
I_{ref} = \frac{V_9-V_+}{R_7}
\qquad
V_{th} = \frac{V_{sat} R_{10}}{R_9+R_{10}}
\]

The DAC control path and MOSFET drain mapping are explicit calibration relationships:

\[
V_c = offset + gain \cdot (invert ? span-V_{dac} : V_{dac})
\]

\[
V_{drain} = clamp(offset + gain \cdot V_c,\ min,\ max)
\]

\[
I_{m1} = \frac{V_+-V_{drain}}{R_5}
\]

\[
S_{off} = \frac{I_{ref}}{C}
\qquad
S_{on} = \frac{I_{m1}-I_{ref}}{C}
\]

\[
t_{off} = \frac{2V_{th}}{S_{off}}
\qquad
t_{on} = \frac{2V_{th}}{S_{on}}
\qquad
T = t_{off}+t_{on}
\qquad
f = \frac{1}{T}
\]

If `Im1 ≤ Iref`, the ON slope is not positive and oscillation cannot be sustained; this is reported
as an invalid operating point.

The target frequency is solved by **bisection on Vc** over the configured DAC/control window. There is
no linear frequency approximation. The solver reports its bracket, tolerance, iterations, residual
and convergence state. The final report recomputes all equations at the quantized DAC voltage.

### Symmetrical-current condition

The diagnostic for a symmetrical waveform is `Im1 = 2·Iref`. The corresponding frequency is:

\[
f_{sym} = \frac{I_{ref}}{4 C V_{th}}
\]

Symmetry is a selection/diagnostic criterion, not a requirement for oscillation.

---

## Capacitor auto-selection

Each capacitor is evaluated over the full VCO control window. A candidate is feasible only when:

1. the VCO range analysis is valid,
2. the frequency solver converges,
3. the requested frequency is inside the configured general frequency limits,
4. the required VCO DAC voltage does not saturate.

Feasible candidates are scored by:

```
score = 10·|log2(f_sym / f_target)|
      + control-rail penalty
      + current-ratio penalty
      + top-frequency-margin penalty
```

Lower is better. The report shows every candidate, its feasibility, score, reason, required Vc and DAC
code. Automatic mode selects the lowest score; forced mode keeps the chosen index.

---

## MCP4922 DAC mathematics

The DAC layer model is:

\[
V_{ideal} = \frac{V_{ref} \cdot G \cdot D}{2^N}
\]

\[
V_{actual} = calGain \cdot V_{ideal} + calOffset
\]

Code generation inverts the full calibrated model:

\[
D = round\left(\frac{(V_{dac}-calOffset)}{calGain}\cdot\frac{2^N}{V_{ref}\cdot G}\right)
\]

The returned code is clamped only to the legal `0 … 2^N−1` range. Unreachable requests set the
`saturated` flag and include an explanatory error; they are never silently treated as valid.

The calculator checks neighbouring legal codes (±2) around the ideal code for the VCA gain and VCO
frequency. This reduces quantization error, especially near the VCA saturation transition at
`Vc = 3.4 V`.

### DAC calibration procedure

1. Configure the physical device, channel, reference voltage, output gain and resolution in **Settings → D**.
2. Measure the real output at two or more DAC codes.
3. Fit `V_actual = calGain·V_ideal + calOffset` and enter `calGain` and `calOffset`.
4. Set the legal `vmin`/`vmax` output limits.
5. Verify the effective range shown indirectly by the calculated DAC panels.
6. Keep `Vref`, gain and resolution matched to the actual MCP4922 circuit.

Each logical function (VCA, VCO, offset, reserved) has its own calibration and physical allocation.

---

## DC-offset mapping and clipping

The output offset mapping is:

\[
V_{out} = analogOffset + calibration + analogGain \cdot
\begin{cases}
V_{dac} & \text{normal}\\
DAC_{min}+DAC_{max}-V_{dac} & \text{inverted}
\end{cases}
\]

The requested offset is validated against the configured offset output range. The offset DAC voltage
is then quantized and the actual offset is recomputed.

Finally, the combined output window is checked:

\[
V_{max} = V_{offset} + \frac{V_{pp}}{2}
\qquad
V_{min} = V_{offset} - \frac{V_{pp}}{2}
\]

If either value is outside the configured analog output limits, the report marks the configuration as
invalid with an output-clipping error.

---

## Settings

The Settings page is a full editor for the hardware model. It contains six sections:

- **A. General** — frequency limits, default amplitude/offset, internal generator amplitude, output
  limits, display precision, solver tolerance and iteration limit.
- **B. VCO** — R5–R10, C2, V9, Vsat, rails, DAC→Vc mapping and Vc→Vdrain mapping.
- **C. VCA** — model selection, R3/R5/R6, JFET parameters, experimental coefficients, saturation
  limit and DAC→Vc mapping.
- **D. DACs** — MCP4922 CS pins, logical→physical channel allocation, Vref, gain, resolution, legal
  output range and calibration per channel.
- **E. Capacitor MUX** — address width and the complete capacitor bank (index, label, value, unit).
  Rows can be added and removed.
- **F. Signal MUX and offset** — placeholder signal encoding and the complete offset mapping.

Validation runs before saving. Invalid values are rejected with an explanatory status message and
nothing is written to LocalStorage. Saving recalculates the current report (unless a historical
snapshot is loaded).

Physical DAC allocation is kept unique. Changing a logical function to a device/channel already used
by another function **swaps** the two assignments automatically. CS-pin edits update the allocation
table immediately.

### Restore defaults vs reset

- **Restore defaults** fills the form with factory defaults. Nothing is saved until **Save settings**
  is pressed.
- **Reset saved settings** clears the saved settings key and reactivates factory defaults.
- Neither action deletes saved records. Historical records keep their embedded hardware snapshots.

---

## Records and LocalStorage

Records are stored under:

```
fungen.calculator.settings.v1
fungen.calculator.records.v1
```

Each record contains:

- id, name, notes, timestamps,
- the complete input,
- summary fields for the records table,
- the full calculation report,
- an immutable deep **hardware snapshot**,
- DAC codes and physical channel assignments.

Loading a record uses its snapshot, so changing global Settings later never alters a historical
result. The calculator shows a snapshot banner with **Use current settings** and **Recalculate**
actions.

### Record operations

| Action | Behaviour |
|---|---|
| Save | Creates a new record from the current report |
| Load | Restores the input and historical report, using the embedded snapshot |
| Edit | Recalculates with the original snapshot; preserves ID and `createdAt` |
| Duplicate | Deep-copies the record with a new ID and “(copy)” suffix |
| Delete | Removes the record after confirmation |
| Search | Filters by name, signal, model, capacitor label/code, frequency, amplitude, offset, notes |
| Sort | Newest/oldest, name A–Z, frequency ascending/descending |
| Export one | Downloads the record as `fungen-record-*.json` |
| Export all | Downloads a collection as `fungen-records-YYYY-MM-DD.json` |
| Import | Accepts single-record or collection exports, plus compatible raw arrays |

### Import modes

After parsing a file, the import dialog reports the valid/total/matching counts and offers:

- **Replace matching** — records with an existing ID overwrite the stored record.
- **Import as copies** — records with an existing ID are assigned a new ID and “(imported)” name;
  records with new IDs are added normally.

Invalid records are skipped and counted. Import never deletes unrelated records.

---

## Testing

Run the engine test suite with Node:

```powershell
cd "C:\Users\lap_shop\Desktop\FunGen Calculator"
node tests/run-tests.js
```

The suite covers defaults, DAC transfer/calibration/saturation, both VCA models and inverse solvers,
VCO reference equations, range analysis and bisection, offset mapping, complete configurations,
clipping, forced/automatic capacitor selection, report details, snapshots, records, and import/export
round trips.

Current result: **40/40 engine tests pass**.

The browser UI was also smoke-tested end-to-end in headless Chrome for calculation, save/load/edit/
duplicate/delete, search/sort data flow, export/import, snapshot immutability, settings save/restore/
reset, DAC allocation swapping, CS-pin updates, validation rejection, and capacitor row add/remove.

---

## Assumptions and limitations

- The **signal-MUX encoding is a placeholder**. The real hardware code must be entered in Settings.
  Every report warns about this until the placeholder flag is disabled.
- The VCO control mapping and MOSFET drain mapping are calibration relationships. They are configurable
  rather than hard-coded to a guessed circuit value; calibrate them against the real hardware.
- MCP4922 output is modelled as ideal plus a linear two-point calibration. Supply-rail headroom and
  op-amp output swing outside `vmin`/`vmax` are not simulated.
- Frequency limits apply both to the requested target and to the achieved frequency after DAC
  quantization.
- All calculations are deterministic and use SI units; the report keeps full precision and rounds only
  for display.
