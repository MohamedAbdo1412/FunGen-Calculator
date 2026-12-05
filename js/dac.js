/*
 * MCP4922 digital-to-analogue conversion maths.
 *
 * Layer model:
 *   ideal pin voltage   = Vref * G * D / 2^N
 *   calibrated voltage  = calGain * ideal + calOffset
 *
 * voltageToCode() inverts the full model. A requested voltage is never
 * silently clipped: the returned code is clamped to the legal hardware
 * range, but `saturated` and `error` report that the request is unreachable.
 */
(function (global) {
  'use strict';

  var FUNGEN = global.FUNGEN = global.FUNGEN || {};

  var EPS = 1e-12;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function maxCode(cfg) {
    var bits = Number(cfg.resolution) || 12;
    return Math.pow(2, bits) - 1;
  }

  function maxVoltage(cfg) {
    return Number(cfg.vref) * Number(cfg.gain);
  }

  function nominalVoltageForCode(code, cfg) {
    return (Number(code) * Number(cfg.vref) * Number(cfg.gain)) / Math.pow(2, Number(cfg.resolution));
  }

  function calibratedVoltage(nominal, cfg) {
    return Number(cfg.calGain) * nominal + Number(cfg.calOffset);
  }

  function actualVoltageForCode(code, cfg) {
    return calibratedVoltage(nominalVoltageForCode(code, cfg), cfg);
  }

  function effectiveRange(cfg) {
    var lo = actualVoltageForCode(0, cfg);
    var hi = calibratedVoltage(maxVoltage(cfg), cfg);
    if (hi < lo) {
      var tmp = lo;
      lo = hi;
      hi = tmp;
    }
    return {
      min: Math.max(lo, Number(cfg.vmin)),
      max: Math.min(hi, Number(cfg.vmax))
    };
  }

  function formatHex(code, resolution) {
    var digits = Math.max(1, Math.ceil((Number(resolution) || 12) / 4));
    var text = Math.round(code).toString(16).toUpperCase();
    while (text.length < digits) text = '0' + text;
    return '0x' + text;
  }

  function formatBinary(code, resolution) {
    var bits = Number(resolution) || 12;
    var text = Math.round(code).toString(2);
    while (text.length < bits) text = '0' + text;
    return text;
  }

  function atCode(code, cfg, requestedVoltage) {
    var bits = Number(cfg.resolution) || 12;
    var maxD = maxCode(cfg);
    var maxV = maxVoltage(cfg);
    var range = effectiveRange(cfg);
    var rounded = Math.round(Number(code));
    var legal = clamp(rounded, 0, maxD);
    var nominal = nominalVoltageForCode(legal, cfg);
    var actual = calibratedVoltage(nominal, cfg);

    return {
      resolution: bits,
      vref: Number(cfg.vref),
      gain: Number(cfg.gain),
      calGain: Number(cfg.calGain),
      calOffset: Number(cfg.calOffset),
      requestedVoltage: requestedVoltage === undefined ? actual : Number(requestedVoltage),
      rangeMin: range.min,
      rangeMax: range.max,
      saturated: rounded !== legal,
      error: rounded !== legal ? 'DAC code ' + rounded + ' was clamped to the legal range.' : null,
      code: legal,
      exactCode: rounded,
      codeClamped: rounded !== legal,
      hex: formatHex(legal, bits),
      binary: formatBinary(legal, bits),
      nominalVoltage: nominal,
      actualVoltage: actual,
      maxNominalVoltage: maxV
    };
  }

  function voltageToCode(requestedVoltage, cfg) {
    var bits = Number(cfg.resolution) || 12;
    var maxD = maxCode(cfg);
    var fullScaleCount = Math.pow(2, bits);
    var vrefGain = maxVoltage(cfg);
    var range = effectiveRange(cfg);
    var calGain = Number(cfg.calGain);
    var calOffset = Number(cfg.calOffset);
    var requested = Number(requestedVoltage);

    if (!isFinite(requested)) {
      var bad = atCode(0, cfg, requested);
      bad.saturated = true;
      bad.error = 'DAC target voltage is not a finite number.';
      bad.exactCode = NaN;
      return bad;
    }

    if (!(vrefGain > 0) || !isFinite(vrefGain)) {
      var badRef = atCode(0, cfg, requested);
      badRef.saturated = true;
      badRef.error = 'DAC reference voltage × gain must be greater than zero.';
      badRef.exactCode = NaN;
      return badRef;
    }

    /* Invert the calibration, then the ideal DAC transfer function. */
    var idealTarget = calGain !== 0 ? (requested - calOffset) / calGain : NaN;
    var exact = (idealTarget * fullScaleCount) / vrefGain;
    var rounded = Math.round(exact);
    var result = atCode(rounded, cfg, requested);
    result.exactCode = exact;

    var outsideConfig = requested < range.min - EPS || requested > range.max + EPS;
    /* exact == 2^N is full-scale quantization, not an unreachable request. */
    var outsideConvertible = exact < -EPS || exact > fullScaleCount + EPS;

    if (outsideConfig || outsideConvertible) {
      result.saturated = true;
      if (requested < range.min - EPS) {
        result.error = 'Requested ' + requested.toFixed(6) + ' V is below the DAC output range (' +
          range.min.toFixed(6) + ' V to ' + range.max.toFixed(6) + ' V). Code clamped.';
      } else if (requested > range.max + EPS) {
        result.error = 'Requested ' + requested.toFixed(6) + ' V is above the DAC output range (' +
          range.min.toFixed(6) + ' V to ' + range.max.toFixed(6) + ' V). Code clamped.';
      } else {
        result.error = 'Requested voltage cannot be represented after DAC calibration. Code clamped.';
      }
    } else {
      result.saturated = false;
      result.error = null;
    }

    return result;
  }

  function describe(cfg, config) {
    var cfgApi = FUNGEN.config;
    return {
      device: Number(cfg.device),
      channel: cfg.channel,
      csPin: config ? cfgApi.dacCsPin(config, cfg) : null,
      vref: Number(cfg.vref),
      gain: Number(cfg.gain),
      resolution: Number(cfg.resolution),
      label: cfg.label
    };
  }

  FUNGEN.dac = {
    clamp: clamp,
    maxCode: maxCode,
    maxVoltage: maxVoltage,
    nominalVoltageForCode: nominalVoltageForCode,
    calibratedVoltage: calibratedVoltage,
    actualVoltageForCode: actualVoltageForCode,
    effectiveRange: effectiveRange,
    formatHex: formatHex,
    formatBinary: formatBinary,
    atCode: atCode,
    voltageToCode: voltageToCode,
    describe: describe
  };
})(typeof window !== 'undefined' ? window : globalThis);
