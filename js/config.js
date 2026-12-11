/*
 * FUNGEN Calculator – configuration defaults and utilities.
 *
 * All physical quantities are stored in SI base units:
 *   resistance  -> ohm
 *   capacitance -> farad
 *   voltage     -> volt
 *   current     -> ampere
 *   frequency   -> hertz
 *
 * Values entered in the UI are converted to SI before being stored here.
 */
(function (global) {
  'use strict';

  var FUNGEN = global.FUNGEN = global.FUNGEN || {};

  var DEFAULT_CONFIG = {
    version: 1,
    general: {
      frequencyMinHz: 0.1,
      frequencyMaxHz: 10000000,
      defaultAmplitudeVpp: 4.0,
      defaultOffsetV: 0.0,
      defaultCapMode: 'auto',
      internalAmplitudeVpp: 7.00,
      outputMinV: -15.0,
      outputMaxV: 15.0,
      precision: 4,
      solverRelTolerance: 1e-10,
      solverMaxIterations: 200
    },

    vco: {
      r5: 3740,
      r6: 10000,
      r7: 7500,
      r8: 10000,
      r9: 10000,
      r10: 10000,

      c2: 100e-9,

      vcc: 15.0,
      vee: -15.0,
      vsat: 3.5,

      // Vc is dynamically calculated (solver output). It is NOT a fixed configuration value.
      // DAC control mapping: Vc = offset + gain * (invert ? span - Vdac : Vdac)
      // Default identity means the VCO DAC output voltage is Vc directly.
      control: {
        gain: 1.0,
        offset: 0.0,
        invert: false,
        span: 5.0,
        min: 0.0,
        max: 5.0
      },

      // MOSFET drain voltage drop parameter (piecewise empirical equation).
      // Vd is calculated from the requested frequency using calibrated piecewise equations.
      // Two ranges: 1000-10000 Hz and 10000-100000 Hz.
      // For f in [1000, 10000]: x = log10(f/1000); y = c3*x^3 + c2*x^2 + c1*x + c0; Vd = 10^y
      // For f in (10000, 100000]: t = log10(f/10000); y = d3*t^3 + d2*t^2 + d1*t + d0; Vd = 10^y
      vd: {
        mode: 'piecewise',
        ranges: [
          {
            fMinHz: 1000,
            fMaxHz: 10000,
            referenceHz: 1000,
            coeffs: {
              c3: -0.000691230072893845,
              c2: -0.0235965062209673,
              c1: 0.90197314351171,
              c0: -1.95860731484178
            }
          },
          {
            fMinHz: 10000,
            fMaxHz: 100000,
            referenceHz: 10000,
            coeffs: {
              c3: -0.000705703155832451,
              c2: -0.02288220175426715,
              c1: 0.8526977490313373,
              c0: -1.080921944537738
            }
          }
        ]
      }
    },

    vca: {
      model: 'experimental',
      r3: 3900,
      r5: 1000,
      r6: 10000,
      jfetType: '2N5460',
      idss1: 0.002,
      vp1: 2.0,
      idss2: 0.002,
      vp2: 2.0,
      a: 0.0019,
      b: 0.635,
      c: 0.023,
      vcLimit: 3.4,
      avMax: 2.477,
      control: {
        gain: 1.0,
        offset: 0.0,
        invert: false,
        span: 5.0,
        min: 0.0,
        max: 5.0
      }
    },

    dacs: {
      vca: {
        label: 'VCA amplitude',
        device: 1,
        channel: 'A',
        vref: 5,
        gain: 2,
        resolution: 12,
        vmin: 0.0,
        vmax: 5.0,
        calGain: 1.0,
        calOffset: 0.0
      },
      vco: {
        label: 'VCO frequency',
        device: 1,
        channel: 'B',
        vref: 5,
        gain: 1,
        resolution: 12,
        vmin: 0.0,
        vmax: 5.0,
        calGain: 1.0,
        calOffset: 0.0
      },
      offset: {
        label: 'Output DC offset',
        device: 2,
        channel: 'A',
        vref: 5,
        gain: 2,
        resolution: 12,
        vmin: 0.0,
        vmax: 5.0,
        calGain: 1.0,
        calOffset: 0.0
      },
      reserved: {
        label: 'Reserved',
        device: 2,
        channel: 'B',
        vref: 2.5,
        gain: 2,
        resolution: 12,
        vmin: 0.0,
        vmax: 5.0,
        calGain: 1.0,
        calOffset: 0.0
      }
    },

    devices: [
      { id: 1, csPin: 10 },
      { id: 2, csPin: 9 }
    ],

    offset: {
      dacMin: 0.0,
      dacMax: 5.0,
      outMin: -5,
      outMax: 5,
      analogGain: 1.0,
      analogOffset: 0,
      invert: false,
      calibration: 0.0
    },

    capacitors: [
      { index: 0, label: '1 µF', value: 1e-6 },
      { index: 1, label: '100 nF', value: 100e-9 },
      { index: 2, label: '50 nF', value: 50e-9 },
      { index: 3, label: '10 nF', value: 10e-9 },
      { index: 4, label: '1 nF', value: 1e-9 },
      { index: 5, label: '500 pF', value: 500e-12 },
      { index: 6, label: '50 pF', value: 50e-12 },
      { index: 7, label: '1 pF', value: 1e-12 }
    ],

    capMux: {
      bits: 3
    },

    signalMux: {
      bits: 3,
      placeholder: true,
      mapping: {
        sine: { index: 0, code: '000' },
        triangle: { index: 1, code: '001' },
        square: { index: 2, code: '010' }
      }
    }
  };

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(deepClone);
    var out = {};
    Object.keys(value).forEach(function (key) {
      out[key] = deepClone(value[key]);
    });
    return out;
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function deepMerge(defaults, incoming) {
    var out = deepClone(defaults);
    if (!isPlainObject(incoming)) return out;
    Object.keys(incoming).forEach(function (key) {
      if (!Object.prototype.hasOwnProperty.call(out, key)) return;
      if (isPlainObject(out[key]) && isPlainObject(incoming[key])) {
        out[key] = deepMerge(out[key], incoming[key]);
      } else if (Array.isArray(out[key]) && Array.isArray(incoming[key])) {
        out[key] = deepClone(incoming[key]);
      } else if (
        (typeof out[key] === 'number' && typeof incoming[key] === 'number' && isFinite(incoming[key])) ||
        (typeof out[key] === 'string' && typeof incoming[key] === 'string') ||
        (typeof out[key] === 'boolean' && typeof incoming[key] === 'boolean')
      ) {
        out[key] = incoming[key];
      }
    });
    return out;
  }

  function defaults() {
    return deepClone(DEFAULT_CONFIG);
  }

  function getDevice(config, id) {
    var list = config.devices || [];
    for (var i = 0; i < list.length; i++) {
      if (Number(list[i].id) === Number(id)) return list[i];
    }
    return { id: Number(id), csPin: null };
  }

  function dacChannelId(dac) {
    return 'MCP' + dac.device + dac.channel;
  }

  function dacCsPin(config, dac) {
    var d = getDevice(config, dac.device);
    return d.csPin;
  }

  FUNGEN.config = {
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    defaults: defaults,
    deepClone: deepClone,
    deepMerge: deepMerge,
    getDevice: getDevice,
    dacChannelId: dacChannelId,
    dacCsPin: dacCsPin
  };
})(typeof window !== 'undefined' ? window : globalThis);
