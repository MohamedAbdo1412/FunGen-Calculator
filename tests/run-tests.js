/*
 * FUNGEN engine test suite.
 *
 * Run with:  node tests/run-tests.js
 *
 * No third-party test framework is required.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const files = [
  'js/config.js',
  'js/dac.js',
  'js/mux.js',
  'js/vca.js',
  'js/vco.js',
  'js/calculations.js',
  'js/storage.js',
  'js/live-control.js'
];

const memory = new Map();
const localStorage = {
  getItem(key) { return memory.has(key) ? memory.get(key) : null; },
  setItem(key, value) { memory.set(key, String(value)); },
  removeItem(key) { memory.delete(key); },
  clear() { memory.clear(); }
};

const sandbox = { console, localStorage };
vm.createContext(sandbox);
files.forEach((file) => {
  const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
  vm.runInContext(source, sandbox, { filename: file });
});

const F = sandbox.FUNGEN;
const defaults = () => F.config.defaults();
const approx = (actual, expected, tol, message) => {
  assert.ok(Number.isFinite(actual), (message || '') + ' expected finite, got ' + actual);
  assert.ok(Math.abs(actual - expected) <= tol,
    (message || '') + ' expected ' + expected + ' Â± ' + tol + ', got ' + actual);
};

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  PASS  ' + name);
  } catch (error) {
    failed++;
    failures.push({ name, error });
    console.log('  FAIL  ' + name);
    console.log('        ' + error.message);
  }
}

function section(title) {
  console.log('\n' + title);
}

/* ------------------------------------------------------------------ */
section('Configuration and defaults');

test('default capacitor table matches the specification', () => {
  const cfg = defaults();
  assert.strictEqual(cfg.capacitors.length, 8);
  approx(cfg.capacitors[0].value, 1e-6, 1e-18);
  approx(cfg.capacitors[1].value, 100e-9, 1e-18);
  approx(cfg.capacitors[2].value, 50e-9, 1e-18);
  approx(cfg.capacitors[3].value, 10e-9, 1e-18);
  approx(cfg.capacitors[4].value, 1e-9, 1e-18);
  approx(cfg.capacitors[5].value, 500e-12, 1e-18);
  approx(cfg.capacitors[6].value, 50e-12, 1e-18);
  approx(cfg.capacitors[7].value, 1e-12, 1e-18);
});

test('default physical DAC allocation and CS pins', () => {
  const cfg = defaults();
  assert.strictEqual(cfg.dacs.vca.device, 1);
  assert.strictEqual(cfg.dacs.vca.channel, 'A');
  assert.strictEqual(cfg.dacs.vco.device, 1);
  assert.strictEqual(cfg.dacs.vco.channel, 'B');
  assert.strictEqual(cfg.dacs.offset.device, 2);
  assert.strictEqual(cfg.dacs.offset.channel, 'A');
  assert.strictEqual(cfg.dacs.reserved.channel, 'B');
  assert.strictEqual(F.config.getDevice(cfg, 1).csPin, 10);
  assert.strictEqual(F.config.getDevice(cfg, 2).csPin, 9);
});

/* ------------------------------------------------------------------ */
section('DAC transfer function');

test('DAC code and voltage at 2.5 V, Vref 2.5 V, gain 2', () => {
  const cfg = defaults().dacs.vca;
  const r = F.dac.voltageToCode(2.5, cfg);
  assert.strictEqual(r.code, 2048);
  approx(r.actualVoltage, 2.5, 1e-12);
  assert.strictEqual(r.saturated, false);
  assert.strictEqual(r.hex, '0x800');
  assert.strictEqual(r.binary.length, 12);
});

test('DAC top code clamps to 4095 and reports saturation above range', () => {
  const cfg = defaults().dacs.vca;
  const atTop = F.dac.voltageToCode(5.0, cfg);
  assert.strictEqual(atTop.code, 4095);
  assert.strictEqual(atTop.saturated, false);
  approx(atTop.actualVoltage, 4095 * 5 / 4096, 1e-12);

  const over = F.dac.voltageToCode(6.0, cfg);
  assert.strictEqual(over.code, 4095);
  assert.strictEqual(over.saturated, true);
  assert.ok(over.error);
});

test('DAC calibration is inverted correctly', () => {
  const cfg = defaults().dacs.vca;
  cfg.calGain = 1.01;
  cfg.calOffset = 0.004;
  const r = F.dac.voltageToCode(3.0, cfg);
  approx(r.actualVoltage, 3.0, 5 * 1.01 / 4096 + 1e-12);
});

test('hex and binary formatting', () => {
  assert.strictEqual(F.dac.formatHex(0, 12), '0x000');
  assert.strictEqual(F.dac.formatHex(4095, 12), '0xFFF');
  assert.strictEqual(F.dac.formatBinary(5, 12), '000000000101');
});

/* ------------------------------------------------------------------ */
section('VCA');

test('experimental gain at Vc = 0, 1, 3.4 and saturation', () => {
  const cfg = defaults().vca;
  approx(F.vca.gainAt(0, cfg, 'experimental').gain, 0.0019, 1e-12);
  approx(F.vca.gainAt(1, cfg, 'experimental').gain, 0.6599, 1e-12);
  approx(F.vca.gainAt(3.4, cfg, 'experimental').gain, 2.477, 1e-12);
  approx(F.vca.gainAt(5, cfg, 'experimental').gain, 2.477, 1e-12);
});

test('experimental inverse gain for Av = 1', () => {
  const cfg = defaults().vca;
  const r = F.vca.solveGain(1.0, cfg, 'experimental');
  assert.strictEqual(r.valid, true);
  approx(r.actualGain, 1.0, 1e-10);
  approx(r.vc, 1.491293, 1e-4);
});

test('experimental inverse gain clamps in saturation transition', () => {
  const cfg = defaults().vca;
  const r = F.vca.solveGain(2.45, cfg, 'experimental');
  assert.strictEqual(r.valid, true);
  assert.strictEqual(r.saturated, true);
  approx(r.vc, 3.4, 1e-12);
  approx(r.actualGain, 2.477, 1e-12);
  assert.ok(r.warning);
});

test('experimental inverse rejects gain above Av,max', () => {
  const cfg = defaults().vca;
  const r = F.vca.solveGain(3.0, cfg, 'experimental');
  assert.strictEqual(r.valid, false);
  assert.ok(/exceeds/.test(r.error));
});

test('theoretical JFET conductances and gain', () => {
  const cfg = defaults().vca;
  cfg.idss1 = 0.002;
  cfg.vp1 = 2;
  cfg.idss2 = 0.002;
  cfg.vp2 = 2;
  const g0 = F.vca.theoreticalConductances(0, cfg);
  approx(g0.g1, 0.002, 1e-12);
  approx(g0.g2, 0.002, 1e-12);
  approx(F.vca.theoreticalGainValue(0, cfg), 0, 1e-12);
  const g1 = F.vca.theoreticalConductances(1, cfg);
  approx(g1.g1, 0.001, 1e-12);
  assert.ok(F.vca.theoreticalGainValue(1, cfg) > 0);
});

test('theoretical inverse solver', () => {
  const cfg = defaults().vca;
  const target = 1.0;
  const r = F.vca.solveGain(target, cfg, 'theoretical');
  assert.strictEqual(r.valid, true);
  approx(r.actualGain, target, 1e-7);
  assert.ok(r.vc > 0 && r.vc < cfg.vp1);
});

/* ------------------------------------------------------------------ */
section('VCO reference and equations');

test('forward calculation Vc=1V with 100nF (2N7002 MOSFET model)', () => {
  const cfg = defaults().vco;
  const C = 100e-9;
  const out = F.vco.computeAtVc(1, cfg, C);
  approx(out.vPlus, 0.5, 1e-12);
  approx(out.iRef, 1/15000, 1e-15);
  approx(out.vth, 1.75, 1e-12);
  approx(out.vgs, 1.0, 1e-12);
  // VGS < VTO => cutoff, VDS pulled to V+, IM1 = 0
  assert.strictEqual(out.valid, false);
  assert.ok(out.vds >= 0);
});

test('forward calculation Vc=2V with 100nF (2N7002 MOSFET model)', () => {
  const cfg = defaults().vco;
  const C = 100e-9;
  const out = F.vco.computeAtVc(2, cfg, C);
  approx(out.vPlus, 1.0, 1e-12);
  approx(out.iRef, 2/15000, 1e-15);
  approx(out.vth, 1.75, 1e-12);
  approx(out.vgs, 2.0, 1e-12);
  assert.strictEqual(out.valid, false); // cutoff (VGS <= VTO)
  assert.ok(out.vds >= 0);
});

test('forward calculation Vc=3V with 100nF (2N7002 MOSFET model)', () => {
  const cfg = defaults().vco;
  const C = 100e-9;
  const out = F.vco.computeAtVc(3, cfg, C);
  assert.strictEqual(out.valid, true, out.errors.join('; '));
  approx(out.vPlus, 1.5, 1e-12);
  approx(out.iRef, 3/15000, 1e-15);
  approx(out.vth, 1.75, 1e-12);
  approx(out.vgs, 3.0, 1e-12);
  assert.ok(out.vds >= 0, 'VDS must not be negative');
  // simultaneous solution: I_M1 = (V+ - VDS)/R5 = I_D(VGS,VDS)
  approx(out.im1, (out.vPlus - out.vds) / cfg.r5, 1e-12);
  approx(out.im1, F.vco.mosfetId(out.vgs, out.vds, cfg.mosfet), 1e-12);
  const expected = 1 / (2*C*out.vth*((1/out.iRef) + (1/(out.im1 - out.iRef))));
  approx(out.frequency, expected, 1e-9);
});

test('forward calculation Vc=5V with 100nF (2N7002 MOSFET model)', () => {
  const cfg = defaults().vco;
  const C = 100e-9;
  const out = F.vco.computeAtVc(5, cfg, C);
  assert.strictEqual(out.valid, true, out.errors.join('; '));
  approx(out.vPlus, 2.5, 1e-12);
  approx(out.iRef, 5/15000, 1e-15);
  approx(out.vth, 1.75, 1e-12);
  approx(out.vgs, 5.0, 1e-12);
  assert.ok(out.vds >= 0, 'VDS must not be negative');
  approx(out.im1, (out.vPlus - out.vds) / cfg.r5, 1e-12);
  approx(out.im1, F.vco.mosfetId(out.vgs, out.vds, cfg.mosfet), 1e-12);
  const expected = 1 / (2*C*out.vth*((1/out.iRef) + (1/(out.im1 - out.iRef))));
  approx(out.frequency, expected, 1e-9);
});

test('MOSFET operating point is simultaneous and physically valid', () => {
  const cfg = defaults().vco;
  const C = 100e-9;
  [2.5, 3, 4, 5].forEach(vc => {
    const out = F.vco.computeAtVc(vc, cfg, C);
    assert.strictEqual(out.valid, true, out.errors.join('; '));
    assert.ok(out.vds >= 0 && out.vds <= out.vPlus + 1e-9, 'VDS out of range at Vc=' + vc);
    assert.ok(out.im1 > 0, 'IM1 must be positive');
    approx(out.im1, (out.vPlus - out.vds) / cfg.r5, 1e-12);
    approx(out.im1, F.vco.mosfetId(out.vgs, out.vds, cfg.mosfet), 1e-12);
  });
});

test('inverse solve finds Vc for 100 Hz / 1 kHz / 10 kHz when achievable', () => {
  const cfg = defaults().vco;
  const window = F.vco.controlWindow(defaults().dacs.vco, cfg.control);
  const targets = [
    { hz: 100, C: 100e-9 },
    { hz: 1000, C: 10e-9 },
    { hz: 10000, C: 1e-9 }
  ];
  targets.forEach(t => {
    const solve = F.vco.solveForFrequency(t.hz, cfg, t.C, window.vcMin, window.vcMax, 1e-10, 200);
    assert.strictEqual(solve.converged, true, 'not converged for ' + t.hz + 'Hz: ' + solve.reason);
    assert.ok(solve.vco && solve.vco.valid, 'invalid solution for ' + t.hz);
    assert.ok(solve.vco.vds >= 0, 'VDS negative');
    approx(solve.vco.frequency, t.hz, Math.max(1e-6, t.hz * 1e-9));
  });
});

test('forward/inverse consistency', () => {
  const cfg = defaults().vco;
  const C = 100e-9;
  const window = F.vco.controlWindow(defaults().dacs.vco, cfg.control);
  [3, 4, 5].forEach(vc => {
    const fwd = F.vco.computeAtVc(vc, cfg, C);
    assert.strictEqual(fwd.valid, true, 'forward invalid at Vc=' + vc);
    const solve = F.vco.solveForFrequency(fwd.frequency, cfg, C, window.vcMin, window.vcMax, 1e-10, 200);
    assert.strictEqual(solve.converged, true, 'inverse not converged for Vc=' + vc);
    approx(solve.vc, vc, 1e-6);
    approx(solve.vco.frequency, fwd.frequency, 1e-6);
  });
});

test('invalid when MOSFET cannot support oscillation (cutoff / Im1 <= Iref)', () => {
  const cfg = defaults().vco;
  const out = F.vco.computeAtVc(1, cfg, 100e-9); // VGS below VTO
  assert.strictEqual(out.valid, false);
  assert.ok(out.errors.length > 0);
});

test('solver rejects frequency outside achievable range', () => {
  const cfg = defaults().vco;
  const window = F.vco.controlWindow(defaults().dacs.vco, cfg.control);
  const solve = F.vco.solveForFrequency(1e9, cfg, 1e-6, window.vcMin, window.vcMax, 1e-10, 200);
  assert.strictEqual(solve.converged, false);
  assert.ok(solve.aboveMax === true || solve.reason);
});

/* ------------------------------------------------------------------ */
section('Offset mapping');

test('offset mapping end points -2.5 V, 0 V, +2.5 V', () => {
  const cfg = defaults().offset;
  approx(F.calculations.offsetMapVoltage(0, cfg), -2.5, 1e-12);
  approx(F.calculations.offsetMapVoltage(2.5, cfg), 0, 1e-12);
  approx(F.calculations.offsetMapVoltage(5, cfg), 2.5, 1e-12);
});

/* ------------------------------------------------------------------ */
section('Complete configuration');

function calc(overrides, config) {
  const input = Object.assign({
    name: 'Test configuration',
    frequency: 1000,
    signalType: 'sine',
    amplitudeMode: 'amplitude',
    amplitudeVpp: 4,
    vcaGain: 1,
    dcOffset: 0,
    capMode: 'auto',
    forcedCapIndex: null,
    vcaModel: 'experimental'
  }, overrides || {});
  return F.calculations.calculateConfiguration(input, config || defaults());
}

test('sine 1 kHz 4 Vpp zero offset is valid', () => {
  const r = calc({});
  assert.strictEqual(r.valid, true, JSON.stringify(r.errors));
  approx(r.vca.desiredGain, 2.0, 1e-12);
  approx(r.vca.actualGain, 2.0, 5e-4);
  approx(r.general.actualFrequency, 1000, 2);
  assert.strictEqual(r.capacitor.selected.index, 3);
  assert.strictEqual(r.signalMux.type, 'sine');
  assert.ok(r.dacSummary.vca && r.dacSummary.vco && r.dacSummary.offset);
  assert.strictEqual(r.offset.dac.code, 2048);
  approx(r.offset.actualOutputOffset, 0, 1e-3);
});

test('triangle and square configurations are valid', () => {
  ['triangle', 'square'].forEach((type) => {
    const r = calc({ frequency: 200, signalType: type });
    assert.strictEqual(r.valid, true, type + ': ' + JSON.stringify(r.errors));
    assert.strictEqual(r.signalMux.type, type);
    assert.strictEqual(r.signalMux.index, type === 'triangle' ? 1 : 2);
  });
});

test('positive, negative and zero offsets are calculated', () => {
  [2.0, -2.0, 0].forEach((offset) => {
    const r = calc({ frequency: 100, dcOffset: offset, amplitudeVpp: 2 });
    assert.strictEqual(r.valid, true, offset + ' V: ' + JSON.stringify(r.errors));
    approx(r.offset.actualOutputOffset, offset, 2e-3);
    approx(r.offset.outputMax, offset + 1, 2e-3);
    approx(r.offset.outputMin, offset - 1, 2e-3);
  });
});

test('offset outside mapping range is rejected', () => {
  const r = calc({ dcOffset: 3.0 });
  assert.strictEqual(r.valid, false);
  assert.ok(r.errors.some((e) => e.code === 'offset_range'));
});

test('combined amplitude and offset clipping is detected', () => {
  const cfg = defaults();
  cfg.general.outputMaxV = 4.0;
  cfg.general.outputMinV = -4.0;
  const r = calc({ amplitudeVpp: 4, dcOffset: 2.5 }, cfg);
  assert.strictEqual(r.valid, false);
  assert.ok(r.errors.some((e) => e.code === 'output_clipping'), JSON.stringify(r.errors));
});

test('maximum calibrated amplitude is accepted', () => {
  const r = calc({ amplitudeVpp: 4.954, dcOffset: 0 });
  assert.strictEqual(r.valid, true, JSON.stringify(r.errors));
  approx(r.vca.desiredGain, 2.477, 1e-4);
  approx(r.vca.actualGain, 2.477, 1e-4);
});

test('amplitude above maximum calibrated gain is rejected', () => {
  const r = calc({ amplitudeVpp: 5.2, dcOffset: 0 });
  assert.strictEqual(r.valid, false);
  assert.ok(r.errors.some((e) => e.code === 'vca_gain'));
});

test('direct VCA gain mode computes output amplitude', () => {
  const r = calc({ amplitudeMode: 'gain', vcaGain: 1.5, frequency: 1000 });
  assert.strictEqual(r.valid, true, JSON.stringify(r.errors));
  approx(r.general.actualAmplitudeVpp, 3.0, 2e-3);
});

test('forced capacitor is held fixed and infeasibility is reported', () => {
  const good = calc({ capMode: 'forced', forcedCapIndex: 3, frequency: 1000 });
  assert.strictEqual(good.capacitor.selected.index, 3);
  assert.strictEqual(good.valid, true, JSON.stringify(good.errors));

  const bad = calc({ capMode: 'forced', forcedCapIndex: 2, frequency: 1000 });
  assert.strictEqual(bad.capacitor.selected.index, 2);
  assert.strictEqual(bad.valid, false);
  assert.ok(bad.errors.some((e) => e.code === 'cap_forced_infeasible'), JSON.stringify(bad.errors));
});

test('automatic capacitor selection covers low and high frequencies', () => {
  const low = calc({ frequency: 1, amplitudeVpp: 2 });
  assert.strictEqual(low.valid, true, JSON.stringify(low.errors));
  assert.ok(low.capacitor.selected, 'low frequency should select a capacitor');
  assert.ok(Number.isFinite(low.capacitor.selected.vc), 'low frequency should solve Vc');
  approx(low.general.actualFrequency, 1, 0.05);

  const high = calc({ frequency: 200000, amplitudeVpp: 2 });
  assert.strictEqual(high.valid, true, JSON.stringify(high.errors));
  assert.ok(high.capacitor.selected.index >= 4, 'expected a small capacitor');
  approx(high.general.actualFrequency, 200000, 200);
});

test('frequency outside general limits is rejected', () => {
  const r = calc({ frequency: 50e6 });
  assert.strictEqual(r.valid, false);
  assert.ok(r.errors.some((e) => e.code === 'frequency_limit'));
});

test('VCO DAC saturation is reported, not silently clipped', () => {
  const cfg = defaults();
  cfg.dacs.vco.vref = 0.5;
  cfg.dacs.vco.gain = 1;
  cfg.dacs.vco.vmax = 0.3;
  const r = calc({ frequency: 1000, capMode: 'forced', forcedCapIndex: 3 }, cfg);
  assert.strictEqual(r.valid, false);
  assert.ok(r.errors.some((e) =>
    e.code === 'vco_dac_saturation' || e.code === 'cap_none_feasible' || e.code === 'cap_forced_infeasible'),
    JSON.stringify(r.errors));
});

test('calculation details include formulas and substitutions', () => {
  const r = calc({});
  assert.ok(r.details.length > 15);
  const titles = r.details.map((d) => d.title);
  ['Reference voltage', 'Reference current', 'Schmitt trigger threshold', 'MOSFET current',
    'Integrator slope S1 (discharge/off)', 'Integrator slope S2 (charge/on)', 'Discharge half-period', 'Charge half-period'].forEach((t) => {
    assert.ok(titles.includes(t), 'missing detail: ' + t);
  });
  assert.ok(r.details.every((d) => d.formula && d.result !== ''));
});

test('configuration snapshot is embedded in the report', () => {
  const cfg = defaults();
  cfg.vca.a = 0.002;
  const r = calc({}, cfg);
  approx(r.configSnapshot.vca.a, 0.002, 1e-12);
});

/* ------------------------------------------------------------------ */
section('Records and persistence');

test('settings persist and clearing settings keeps records', () => {
  const cfg = defaults();
  cfg.general.defaultAmplitudeVpp = 3.2;
  F.storage.saveSettings(cfg);
  const loaded = F.storage.loadSettings();
  approx(loaded.general.defaultAmplitudeVpp, 3.2, 1e-12);

  const report = calc({});
  const record = F.storage.buildRecord(report, 'Saved sine');
  F.storage.addRecord(record);
  assert.strictEqual(F.storage.loadRecords().length, 1);

  F.storage.clearSettings();
  approx(F.storage.loadSettings().general.defaultAmplitudeVpp, 4.0, 1e-12);
  assert.strictEqual(F.storage.loadRecords().length, 1);
});

test('record contains all required summary fields', () => {
  const report = calc({});
  const rec = F.storage.buildRecord(report, 'Record fields');
  assert.ok(rec.id.startsWith('rec_'));
  assert.strictEqual(rec.name, 'Record fields');
  assert.strictEqual(rec.requestedFrequency, 1000);
  assert.strictEqual(rec.signalType, 'sine');
  approx(rec.amplitudeVpp, 4, 1e-9);
  approx(rec.dcOffset, 0, 1e-9);
  assert.strictEqual(rec.capMode, 'auto');
  assert.strictEqual(rec.selectedCapacitor.index, 3);
  assert.strictEqual(rec.capMuxIndex, 3);
  assert.strictEqual(rec.signalMuxIndex, 0);
  assert.ok(rec.dacCodes.vca && rec.dacCodes.vco && rec.dacCodes.offset);
  assert.ok(rec.dacAssignments.vca && rec.dacAssignments.vco && rec.dacAssignments.offset);
  assert.ok(rec.vcaControlVoltage > 0);
  assert.ok(rec.vcoControlVoltage > 0);
  assert.ok(rec.offsetDacVoltage > 0);
  assert.ok(rec.hardwareSnapshot && rec.report);
});

test('record snapshot is independent of later settings changes', () => {
  const cfg = defaults();
  const report = calc({}, cfg);
  const rec = F.storage.buildRecord(report, 'Historical');
  cfg.vca.a = 0.5;
  approx(rec.hardwareSnapshot.vca.a, 0.0019, 1e-12);
  assert.strictEqual(rec.report.valid, true);
});

test('record update, duplicate, delete', () => {
  const store = F.storage.loadRecords();
  store.slice().forEach((r) => F.storage.deleteRecord(r.id));

  const report = calc({ frequency: 500 });
  const a = F.storage.buildRecord(report, 'Original');
  F.storage.addRecord(a);
  const b = F.storage.duplicateRecord(a.id);
  assert.notStrictEqual(a.id, b.id);
  assert.ok(/copy/.test(b.name));
  assert.strictEqual(F.storage.loadRecords().length, 2);

  const updated = F.storage.updateRecord(a.id, { name: 'Renamed', notes: 'hello' });
  assert.strictEqual(updated.name, 'Renamed');
  assert.strictEqual(updated.notes, 'hello');
  assert.strictEqual(updated.createdAt, a.createdAt);

  F.storage.deleteRecord(b.id);
  assert.strictEqual(F.storage.loadRecords().length, 1);
});

test('single-record and collection export/import round trip', () => {
  const records = F.storage.loadRecords();
  const one = F.storage.serializeRecord(records[0]);
  const parsedOne = F.storage.parseImport(one);
  assert.strictEqual(parsedOne.ok, true);
  assert.strictEqual(parsedOne.records.length, 1);

  const all = F.storage.serializeAll(records);
  const parsedAll = F.storage.parseImport(all);
  assert.strictEqual(parsedAll.ok, true);
  assert.strictEqual(parsedAll.records.length, records.length);

  const merged = F.storage.mergeRecords(records, parsedAll.records, 'replace');
  assert.strictEqual(merged.length, records.length);

  const copied = F.storage.mergeRecords(records, parsedAll.records, 'copy');
  assert.strictEqual(copied.length, records.length * 2);
});

test('invalid import is rejected cleanly', () => {
  const bad = F.storage.parseImport('{ not json');
  assert.strictEqual(bad.ok, false);
  const wrong = F.storage.parseImport(JSON.stringify({ hello: 'world' }));
  assert.strictEqual(wrong.ok, false);
});

/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
section('Live Control protocol parser/adapter');

test('parses READY and HELLO with ADC flag', () => {
  const ready = F.liveControl.parseLine('READY,FUNGEN,1.0,ADC=0');
  assert.strictEqual(ready.type, 'ready');
  assert.strictEqual(ready.version, '1.0');
  assert.strictEqual(ready.adcEnabled, false);
  const hello = F.liveControl.parseLine('HELLO,FUNGEN,1.0,ADC=1');
  assert.strictEqual(hello.type, 'hello');
  assert.strictEqual(hello.version, '1.0');
  assert.strictEqual(hello.adcEnabled, true);
});

test('parses valid 10-field STATE line', () => {
  const s = F.liveControl.parseLine('STATE,10,20,30,3,2,33,-1,-1,-1');
  assert.strictEqual(s.type, 'state');
  assert.strictEqual(s.offsetPwm, 10);
  assert.strictEqual(s.vcaPwm, 20);
  assert.strictEqual(s.vcoPwm, 30);
  assert.strictEqual(s.capIndex, 3);
  assert.strictEqual(s.waveIndex, 2);
  assert.strictEqual(s.buttonsMask, 33);
  assert.strictEqual(s.offsetMv, -1);
  assert.strictEqual(s.vcaMv, -1);
  assert.strictEqual(s.vcoMv, -1);
});

test('STATE with ADC values parses mv fields', () => {
  const s = F.liveControl.parseLine('STATE,255,128,0,6,0,0,1234,2345,3456');
  assert.strictEqual(s.type, 'state');
  assert.strictEqual(s.offsetMv, 1234);
  assert.strictEqual(s.vcaMv, 2345);
  assert.strictEqual(s.vcoMv, 3456);
  assert.strictEqual(s.adcAvailable.offset, true);
});

test('rejects invalid STATE fields/ranges', () => {
  const bad = [
    'STATE,256,0,0,0,0,0,-1,-1,-1',
    'STATE,0,0,0,7,0,0,-1,-1,-1',
    'STATE,0,0,0,0,3,0,-1,-1,-1',
    'STATE,0,0,0,0,0',
    'STATE,0,0,0,0,0,0,-2,-1,-1'
  ];
  bad.forEach((line) => {
    const msg = F.liveControl.parseLine(line);
    assert.ok(!msg || msg.type !== 'state', 'should not parse as valid state: ' + line);
  });
});

test('parses button events and pressed/released values', () => {
  const names = ['RESET','UP','DOWN','LEFT','RIGHT','SELECT'];
  names.forEach((name) => {
    const p = F.liveControl.parseLine('EVENT,BUTTON,' + name + ',1');
    const r = F.liveControl.parseLine('EVENT,BUTTON,' + name + ',0');
    assert.strictEqual(p.type, 'button_event');
    assert.strictEqual(p.name, name);
    assert.strictEqual(p.pressed, true);
    assert.strictEqual(r.pressed, false);
  });
  const bad = F.liveControl.parseLine('EVENT,BUTTON,NOPE,1');
  assert.ok(!bad || bad.type !== 'button_event');
});

test('parses OK responses', () => {
  const all = F.liveControl.parseLine('OK,SET,ALL,1,2,3');
  assert.deepStrictEqual({type:all.type,subcommand:all.subcommand,offsetPwm:all.offsetPwm,vcaPwm:all.vcaPwm,vcoPwm:all.vcoPwm}, {type:'ok',subcommand:'ALL',offsetPwm:1,vcaPwm:2,vcoPwm:3});
  const off = F.liveControl.parseLine('OK,SET,OFFSET,9');
  assert.strictEqual(off.subcommand, 'OFFSET');
  assert.strictEqual(off.pwm, 9);
  const vca = F.liveControl.parseLine('OK,SET,VCA,10');
  assert.strictEqual(vca.subcommand, 'VCA');
  const vco = F.liveControl.parseLine('OK,SET,VCO,11');
  assert.strictEqual(vco.subcommand, 'VCO');
  const cap = F.liveControl.parseLine('OK,MUX,CAP,6');
  assert.strictEqual(cap.subcommand, 'CAP');
  assert.strictEqual(cap.index, 6);
  const wave = F.liveControl.parseLine('OK,MUX,WAVE,2');
  assert.strictEqual(wave.subcommand, 'WAVE');
  assert.strictEqual(wave.index, 2);
  const reset = F.liveControl.parseLine('OK,RESET');
  assert.strictEqual(reset.command, 'RESET');
});

test('parses ERR and PONG', () => {
  const err = F.liveControl.parseLine('ERR,PWM_RANGE_0_255');
  assert.strictEqual(err.type, 'err');
  assert.strictEqual(err.reason, 'PWM_RANGE_0_255');
  const pong = F.liveControl.parseLine('PONG');
  assert.strictEqual(pong.type, 'pong');
});

test('handles partial chunks and multiple lines in one chunk', () => {
  const buf = F.liveControl.createLineBuffer();
  let msgs = F.liveControl.pushChunk(buf, 'READY,FUNGEN,1.0,ADC=0\r\nSTA');
  assert.strictEqual(msgs.length, 1);
  assert.strictEqual(msgs[0].type, 'ready');
  msgs = F.liveControl.pushChunk(buf, 'TE,1,2,3,4,2,0,-1,-1,-1\nPONG\n');
  assert.strictEqual(msgs.length, 2);
  assert.strictEqual(msgs[0].type, 'state');
  assert.strictEqual(msgs[1].type, 'pong');
});

test('formats commands byte-for-byte with newline', () => {
  assert.strictEqual(F.liveControl.formatCommand('HELLO?'), 'HELLO?\n');
  assert.strictEqual(F.liveControl.formatCommand('GET'), 'GET\n');
  assert.strictEqual(F.liveControl.formatCommand('PING'), 'PING\n');
  assert.strictEqual(F.liveControl.formatCommand('RESET'), 'RESET\n');
  assert.strictEqual(F.liveControl.formatCommand('SET_ALL', 0, 255, 128), 'SET,ALL,0,255,128\n');
  assert.strictEqual(F.liveControl.formatCommand('SET_OFFSET', 9), 'SET,OFFSET,9\n');
  assert.strictEqual(F.liveControl.formatCommand('SET_VCA', 10), 'SET,VCA,10\n');
  assert.strictEqual(F.liveControl.formatCommand('SET_VCO', 11), 'SET,VCO,11\n');
  assert.strictEqual(F.liveControl.formatCommand('MUX_CAP', 6), 'MUX,CAP,6\n');
  assert.strictEqual(F.liveControl.formatCommand('MUX_WAVE', 2), 'MUX,WAVE,2\n');
});

test('rejects invalid PWM/mux command ranges', () => {
  assert.throws(() => F.liveControl.formatCommand('SET_ALL', -1, 0, 0));
  assert.throws(() => F.liveControl.formatCommand('SET_ALL', 256, 0, 0));
  assert.throws(() => F.liveControl.formatCommand('MUX_CAP', 7));
  assert.throws(() => F.liveControl.formatCommand('MUX_WAVE', 3));
});

test('voltageToPwm maps 0-5V to 0-255 and clamps', () => {
  const a = F.liveControl.voltageToPwm(0, 0, 5);
  const b = F.liveControl.voltageToPwm(5, 0, 5);
  const c = F.liveControl.voltageToPwm(2.5, 0, 5);
  assert.strictEqual(a.pwm, 0);
  assert.strictEqual(b.pwm, 255);
  assert.ok(Math.abs(c.pwm - 128) <= 1);
  const over = F.liveControl.voltageToPwm(5.2, 0, 5);
  assert.strictEqual(over.pwm, 255);
  assert.strictEqual(over.valid, false);
});

test('maps calculator signal type to firmware waveform mux index', () => {
  assert.strictEqual(F.liveControl.signalTypeToFirmwareWave('triangle'), 0);
  assert.strictEqual(F.liveControl.signalTypeToFirmwareWave('square'), 1);
  assert.strictEqual(F.liveControl.signalTypeToFirmwareWave('sine'), 2);
  assert.strictEqual(F.liveControl.firmwareWaveToSignalType(0), 'triangle');
  assert.strictEqual(F.liveControl.firmwareWaveToSignalType(1), 'square');
  assert.strictEqual(F.liveControl.firmwareWaveToSignalType(2), 'sine');
});

test('reportToHardwareTargets uses calculator report voltages and command order', () => {
  const cfg = defaults();
  const report = F.calculations.calculateConfiguration({
    name: 'Live test',
    frequency: 1000,
    signalType: 'sine',
    amplitudeMode: 'amplitude',
    amplitudeVpp: 4,
    vcaGain: NaN,
    dcOffset: 0,
    capMode: 'auto',
    forcedCapIndex: null,
    vcaModel: 'experimental'
  }, cfg);
  const t = F.liveControl.reportToHardwareTargets(report, cfg);
  assert.strictEqual(t.valid, true);
  assert.strictEqual(t.waveIndex, 2); // sine
  assert.strictEqual(t.capIndex, report.capacitor.selected.index);
  // Compare PWM with direct voltage conversion from calculator report.
  const expOffset = F.liveControl.voltageToPwm(report.offset.dac.requiredVoltage, cfg.dacs.offset.vmin, cfg.dacs.offset.vmax).pwm;
  const expVca = F.liveControl.voltageToPwm(report.vca.dac.requiredVoltage, cfg.dacs.vca.vmin, cfg.dacs.vca.vmax).pwm;
  const expVco = F.liveControl.voltageToPwm(report.vco.dac.requiredVoltage, cfg.dacs.vco.vmin, cfg.dacs.vco.vmax).pwm;
  assert.strictEqual(t.offset.pwm, expOffset);
  assert.strictEqual(t.vca.pwm, expVca);
  assert.strictEqual(t.vco.pwm, expVco);
  // command order is offset,vca,vco
  const cmd = F.liveControl.formatCommand('SET_ALL', t.offset.pwm, t.vca.pwm, t.vco.pwm);
  assert.strictEqual(cmd, 'SET,ALL,' + expOffset + ',' + expVca + ',' + expVco + '\n');
});

test('reportToHardwareTargets rejects unsupported capacitor index (firmware 0-6)', () => {
  const cfg = defaults();
  const report = F.calculations.calculateConfiguration({
    name: 'Live test cap7',
    frequency: 1000,
    signalType: 'sine',
    amplitudeMode: 'amplitude',
    amplitudeVpp: 4,
    vcaGain: NaN,
    dcOffset: 0,
    capMode: 'forced',
    forcedCapIndex: 7,
    vcaModel: 'experimental'
  }, cfg);
  const t = F.liveControl.reportToHardwareTargets(report, cfg);
  assert.strictEqual(t.capValid, false);
  assert.strictEqual(t.valid, false);
  assert.ok(t.errors.some((e) => /CAP/.test(e)));
});

console.log('\n' + '='.repeat(60));
console.log('Passed: ' + passed + '   Failed: ' + failed);
if (failed) {
  console.log('\nFailures:');
  failures.forEach((f) => {
    console.log('  - ' + f.name);
    console.log('    ' + (f.error.stack || f.error.message));
  });
  process.exitCode = 1;
} else {
  console.log('All tests passed.');
}




