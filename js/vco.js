/*
 * VCO calculation engine.
 *
 * Vc is the VARIABLE VCO control voltage (from the VCO DAC output).
 * It is NOT a fixed supply rail. VCC/VEE are op-amp power supplies only.
 *
 * Equations (all SI units):
 *   V+      = Vc * R8 / (R6 + R8)
 *   Iref    = (Vc - V+) / R7
 *   Vth     = Vsat * R10 / (R9 + R10)
 *   Im1     = (V+ - Vd) / R5
 *   S1      = Iref / C
 *   S2      = (Im1 - Iref) / C
 *
 * General/asymmetrical:  f = 1 / (2*C*Vth*(1/Iref + 1/(Im1-Iref)))
 * Symmetrical (diagnostic): f = Iref / (4 * C * Vth)
 *
 * C is the selected integrator capacitor (not C2).
 */
(function (global) {
  'use strict';

  var FUNGEN = global.FUNGEN = global.FUNGEN || {};
  var EPS = 1e-15;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function finite(n) {
    return typeof n === 'number' && isFinite(n);
  }

  function applyMapping(x, mapping) {
    var span = finite(mapping.span) ? mapping.span : 5;
    var input = mapping.invert ? span - x : x;
    var raw = mapping.offset + mapping.gain * input;
    var value = clamp(raw, mapping.min, mapping.max);
    return {
      value: value,
      raw: raw,
      clamped: Math.abs(raw - value) > 1e-12,
      input: x
    };
  }

  function inverseMapping(y, mapping) {
    if (!finite(mapping.gain) || Math.abs(mapping.gain) < EPS) {
      return { valid: false, value: NaN, error: 'Voltage mapping gain cannot be zero.' };
    }
    var span = finite(mapping.span) ? mapping.span : 5;
    var base = (y - mapping.offset) / mapping.gain;
    var value = mapping.invert ? span - base : base;
    return { valid: true, value: value, error: null };
  }

  function threshold(cfg) {
    var vth = (cfg.r9 + cfg.r10) !== 0 ? (cfg.vsat * cfg.r10) / (cfg.r9 + cfg.r10) : NaN;
    return {
      vth: vth,
      valid: finite(vth) && vth > 0,
      error: !finite(vth) ? 'Schmitt threshold is undefined (R9 + R10 = 0).' :
        (vth <= 0 ? 'Schmitt threshold must be positive; check Vsat and divider values.' : null)
    };
  }

  function referenceValues(cfg) {
    var th = threshold(cfg);
    return {
      vth: th.vth,
      valid: th.valid,
      errors: th.error ? [th.error] : [],
      formulas: {
        vPlus: 'V+ = Vc * R8 / (R6 + R8)',
        iRef: 'Iref = (Vc - V+) / R7',
        vth: 'Vth = Vsat * R10 / (R9 + R10)'
      }
    };
  }

  /**
   * Compute VCO frequency given Vc, Vd, C, and config.
   * This is the forward model: f = f(Vc, Vd, C).
   * Returns { frequency, valid, errors, vPlus, iRef, vth, im1, iDiff, s1, s2, ... }
   */
  function computeFrequencyAtVcVd(vc, vd, cfg, capacitance) {
    var C = Number(capacitance);
    var errors = [];
    var vPlus = NaN;
    var iRef = NaN;
    var vth = NaN;
    var im1 = NaN;
    var iDiff = NaN;
    var s1 = NaN;
    var s2 = NaN;
    var tOff = NaN;
    var tOn = NaN;
    var period = NaN;
    var frequency = NaN;
    var frequencySym = NaN;

    if (!finite(vc)) errors.push('Control voltage Vc is not a finite number.');
    if (!finite(C) || C <= 0) errors.push('Integrator capacitance must be greater than zero.');
    if (!finite(cfg.r5) || cfg.r5 <= 0) errors.push('R5 must be greater than zero.');
    if (!finite(cfg.r6) || !finite(cfg.r8) || (cfg.r6 + cfg.r8) === 0) errors.push('Reference divider is undefined (R6 + R8 = 0).');
    if (!finite(cfg.r7) || cfg.r7 === 0) errors.push('Reference current is undefined (R7 = 0).');
    if (!finite(cfg.r9) || !finite(cfg.r10) || (cfg.r9 + cfg.r10) === 0) errors.push('Schmitt threshold is undefined (R9 + R10 = 0).');
    if (!finite(cfg.vsat)) errors.push('Vsat is not defined.');
    if (!finite(vd)) errors.push('MOSFET voltage drop Vd is not a finite number.');

    if (errors.length === 0) {
      vPlus = (vc * cfg.r8) / (cfg.r6 + cfg.r8);
      iRef = (vc - vPlus) / cfg.r7;
      vth = (cfg.vsat * cfg.r10) / (cfg.r9 + cfg.r10);

      if (!finite(vPlus)) errors.push('V+ is undefined.');
      if (!finite(iRef)) errors.push('Iref is undefined.');
      if (!finite(vth)) errors.push('Vth is undefined.');
      if (finite(vth) && vth <= 0) errors.push('Schmitt threshold Vth must be positive.');
      if (finite(iRef) && iRef <= 0) errors.push('Reference current Iref must be positive (Vc too low or resistor values invalid).');

      if (finite(vPlus) && finite(vd)) {
        im1 = (vPlus - vd) / cfg.r5;
      }
      if (!finite(im1)) errors.push('MOSFET current Im1 is undefined.');

      if (finite(im1) && finite(vPlus) && im1 <= 0) {
        errors.push('MOSFET current Im1 must be positive (invalid MOSFET operating point).');
      }
      if (finite(im1) && finite(vPlus) && vd > vPlus) {
        errors.push('MOSFET voltage drop Vd exceeds V+ (invalid MOSFET operating point).');
      }

      if (finite(im1) && finite(iRef)) {
        iDiff = im1 - iRef;
        if (iDiff <= 0) {
          errors.push('Im1 must be greater than Iref for oscillation (Im1 - Iref <= 0).');
        }
      }

      if (errors.length === 0 && finite(iRef) && finite(iDiff) && finite(vth) && C > 0) {
        s1 = iRef / C;
        s2 = iDiff / C;
        tOff = (2 * vth) / s1;
        tOn = (2 * vth) / s2;
        period = tOff + tOn;
        frequency = 1 / (2 * C * vth * ((1 / iRef) + (1 / iDiff)));
        frequencySym = iRef / (4 * C * vth);
      }
    }

    var valid = errors.length === 0 && finite(frequency) && frequency > 0;
    var ratio = finite(im1) && finite(iRef) && iRef !== 0 ? im1 / iRef : NaN;
    var symmetryError = finite(im1) && finite(iRef) ? im1 - 2 * iRef : NaN;

    return {
      valid: valid,
      errors: errors,
      vc: vc,
      vd: vd,
      vds: vd,
      capacitance: C,
      vPlus: vPlus,
      iRef: iRef,
      vth: vth,
      im1: im1,
      iDiff: iDiff,
      s1: s1,
      s2: s2,
      tOff: tOff,
      tOn: tOn,
      tCharge: tOn,
      tDischarge: tOff,
      period: period,
      frequency: frequency,
      frequencySym: frequencySym,
      currentRatio: ratio,
      symmetryError: symmetryError,
      symmetrical: finite(im1) && finite(iRef) ? Math.abs(im1 - 2 * iRef) <= Math.max(1e-12, Math.abs(iRef) * 1e-6) : false
    };
  }

  // computeAtVc uses piecewise Vd equation from config
  function computeAtVc(vc, cfg, capacitance, targetHz) {
    var vd = computeVdLegacy(cfg, targetHz);
    return computeFrequencyAtVcVd(vc, vd, cfg, capacitance);
  }

  function computeVdFromPiecewise(vdCfg, targetHz) {
    if (!vdCfg || typeof vdCfg !== 'object') return finite(vdCfg) ? Number(vdCfg) : 0;
    if (vdCfg.mode === 'piecewise' && Array.isArray(vdCfg.ranges)) {
      var f = finite(targetHz) && targetHz > 0 ? Number(targetHz) : 0;
      for (var i = 0; i < vdCfg.ranges.length; i++) {
        var range = vdCfg.ranges[i];
        if (f >= range.fMinHz && f <= range.fMaxHz) {
          var ref = range.referenceHz || 1000;
          var c = range.coeffs || {};
          var x = Math.log10(f / ref);
          var x2 = x * x;
          var x3 = x2 * x;
          var y = (c.c3 || 0) * x3 + (c.c2 || 0) * x2 + (c.c1 || 0) * x + (c.c0 || 0);
          return Math.pow(10, y);
        }
      }
      // Frequency outside defined ranges - extrapolate using nearest range
      var nearestRange = vdCfg.ranges[0];
      if (f > vdCfg.ranges[vdCfg.ranges.length - 1].fMaxHz) {
        nearestRange = vdCfg.ranges[vdCfg.ranges.length - 1];
      }
      var ref2 = nearestRange.referenceHz || 1000;
      var c2 = nearestRange.coeffs || {};
      var x2v = Math.log10(f / ref2);
      var x2v2 = x2v * x2v;
      var x2v3 = x2v2 * x2v;
      var y2 = (c2.c3 || 0) * x2v3 + (c2.c2 || 0) * x2v2 + (c2.c1 || 0) * x2v + (c2.c0 || 0);
      return Math.pow(10, y2);
    }
    // Fallback to old power-law if not piecewise
    var coeff = finite(vdCfg.coefficient) ? Number(vdCfg.coefficient) : 3.0853e-5;
    var exp = finite(vdCfg.exponent) ? Number(vdCfg.exponent) : 0.8534;
    var f2 = finite(targetHz) && targetHz > 0 ? Number(targetHz) : 0;
    return coeff * Math.pow(f2, exp);
  }

  function computeVdLegacy(cfg, targetHz) {
    var vdCfg = cfg.vd;
    return computeVdFromPiecewise(vdCfg, targetHz);
  }

  function frequencyAtVc(vc, cfg, capacitance, targetHz) {
    return computeAtVc(vc, cfg, capacitance, targetHz);
  }

  function currentBoundaryVc(cfg, targetHz) {
    // Find Vc where Im1 == Iref (boundary of oscillation).
    // For inverse numeric mode, we need to consider Vd at that Vc.
    // Use legacy computeVd for boundary estimation.
    var vd = computeVdLegacy(cfg, targetHz);
    var denom = (cfg.r6 + cfg.r8);
    if (denom === 0 || cfg.r5 === 0 || cfg.r7 === 0) return { valid: false, reason: 'Invalid resistor configuration.' };
    var a = cfg.r8 / (denom * cfg.r5) - cfg.r6 / (denom * cfg.r7);
    var b = vd / cfg.r5;
    if (Math.abs(a) < EPS) return { valid: false, reason: 'Cannot determine Vc boundary (degenerate resistor network).' };
    return { valid: true, vc: b / a };
  }

  function minValidVc(cfg, targetHz) {
    var vd = computeVdLegacy(cfg, targetHz);
    var denom = (cfg.r6 + cfg.r8);
    var vcIm1 = denom !== 0 && cfg.r8 !== 0 ? (vd * denom) / cfg.r8 : 0;
    var boundary = currentBoundaryVc(cfg, targetHz);
    var vcBoundary = boundary.valid ? boundary.vc : -Infinity;
    return Math.max(0, vcIm1, vcBoundary);
  }

  function analyzeRange(cfg, capacitance, vcLow, vcHigh, targetHz) {
    var lo = Math.min(vcLow, vcHigh);
    var hi = Math.max(vcLow, vcHigh);

    if (!finite(lo) || !finite(hi)) {
      return { valid: false, errors: ['VCO control voltage range is not defined.'], fMin: NaN, fMax: NaN, vcMin: lo, vcMax: hi };
    }
    if (!(hi > lo)) {
      return { valid: false, errors: ['VCO control voltage range is empty.'], fMin: NaN, fMax: NaN, vcMin: lo, vcMax: hi };
    }

    var minVc = minValidVc(cfg, targetHz);
    var effectiveLo = Math.max(lo, minVc);
    var span = hi - lo;
    var margin = Math.max(span * 1e-9, 1e-12);
    if (effectiveLo >= hi) {
      return { valid: false, asymptoticMin: false, vcMin: lo, vcMax: hi, fMin: NaN, fMax: NaN, errors: ['No physically valid Vc exists in the configured DAC range.'] };
    }

    var probeLo = Math.min(hi - margin, effectiveLo + margin);
    var atLo = computeAtVc(probeLo, cfg, capacitance, targetHz);
    var atHi = computeAtVc(hi, cfg, capacitance, targetHz);

    if (!atHi.valid && atLo.valid) {
      var a = probeLo, b = hi;
      for (var i = 0; i < 100; i++) {
        var m = (a + b) / 2;
        var am = computeAtVc(m, cfg, capacitance, targetHz);
        if (am.valid) a = m; else b = m;
      }
      hi = a;
      atHi = computeAtVc(hi, cfg, capacitance, targetHz);
    }
    if (!atLo.valid && atHi.valid) {
      var a2 = probeLo, b2 = hi;
      for (var j = 0; j < 100; j++) {
        var m2 = (a2 + b2) / 2;
        var am2 = computeAtVc(m2, cfg, capacitance, targetHz);
        if (am2.valid) b2 = m2; else a2 = m2;
      }
      probeLo = b2;
      atLo = computeAtVc(probeLo, cfg, capacitance, targetHz);
    }

    if (!atLo.valid || !atHi.valid) {
      var errs = [];
      if (!atLo.valid) errs.push('Low Vc bound invalid: ' + atLo.errors.join(' '));
      if (!atHi.valid) errs.push('High Vc bound invalid: ' + atHi.errors.join(' '));
      return { valid: false, asymptoticMin: false, vcMin: lo, vcMax: hi, fMin: NaN, fMax: NaN, errors: errs };
    }

    var fLo = atLo.frequency;
    var fHi = atHi.frequency;
    var fMin = Math.min(fLo, fHi);
    var fMax = Math.max(fLo, fHi);
    var increasing = fHi >= fLo;
    var asymptoticMin = minVc > lo + margin;

    return {
      valid: true,
      asymptoticMin: asymptoticMin,
      vcMin: probeLo,
      vcMax: hi,
      vcAtMinFreq: increasing ? probeLo : hi,
      vcAtMaxFreq: increasing ? hi : probeLo,
      fMin: asymptoticMin ? 0 : fMin,
      fMax: fMax,
      fAtLow: fLo,
      fAtHigh: fHi,
      increasing: increasing,
      atLow: atLo,
      atHigh: atHi,
      errors: []
    };
  }

  function solveForFrequency(targetHz, cfg, capacitance, vcLow, vcHigh, relTolerance, maxIterations) {
    var target = Number(targetHz);
    var range = analyzeRange(cfg, capacitance, vcLow, vcHigh, targetHz);
    var tolerance = Math.max(Math.abs(target) * (relTolerance || 1e-10), 1e-12);
    var iterationsLimit = maxIterations || 200;

    if (!range.valid) {
      return { converged: false, validRange: false, target: target, vc: null, vco: null, range: range, iterations: 0, residual: NaN, reason: range.errors.join(' ') };
    }
    if (!finite(target) || target <= 0) {
      return { converged: false, validRange: true, target: target, vc: null, vco: null, range: range, iterations: 0, residual: NaN, reason: 'Requested frequency must be greater than zero.' };
    }

    var maxCheck = computeAtVc(range.vcAtMaxFreq, cfg, capacitance, targetHz);
    var minCheck = computeAtVc(range.vcAtMinFreq, cfg, capacitance, targetHz);
    var fMax = maxCheck.valid ? maxCheck.frequency : range.fMax;
    var fMinBound = range.asymptoticMin ? 0 : (minCheck.valid ? minCheck.frequency : range.fMin);

    if (target > fMax + Math.max(tolerance, fMax * 1e-12)) {
      return { converged: false, validRange: true, target: target, vc: range.vcAtMaxFreq, vco: maxCheck, range: range, iterations: 0, residual: (maxCheck.valid ? maxCheck.frequency : NaN) - target, reason: 'Requested frequency is above the maximum achievable frequency for this capacitor in the allowed Vc range.', aboveMax: true };
    }
    if (!range.asymptoticMin && target < fMinBound - Math.max(tolerance, fMinBound * 1e-12)) {
      return { converged: false, validRange: true, target: target, vc: range.vcAtMinFreq, vco: minCheck, range: range, iterations: 0, residual: (minCheck.valid ? minCheck.frequency : NaN) - target, reason: 'Requested frequency is below the minimum achievable frequency for this capacitor in the allowed Vc range.', belowMin: true };
    }

    var lo = range.vcMin;
    var hi = range.vcMax;
    var fLo = computeAtVc(lo, cfg, capacitance, targetHz).frequency;
    var fHi = computeAtVc(hi, cfg, capacitance, targetHz).frequency;
    var increasing = fHi >= fLo;
    var mid = (lo + hi) / 2;
    var iterations = 0;
    var converged = false;
    var at = null;

    if (Math.abs(fLo - target) <= tolerance) { mid = lo; converged = true; }
    else if (Math.abs(fHi - target) <= tolerance) { mid = hi; converged = true; }

    if (!converged) {
      for (iterations = 0; iterations < iterationsLimit; iterations++) {
        mid = (lo + hi) / 2;
        at = computeAtVc(mid, cfg, capacitance, targetHz);
        if (!at.valid) {
          var nudged = mid + (hi - lo) * 0.01;
          at = computeAtVc(nudged, cfg, capacitance, targetHz);
          if (!at.valid) { lo = mid; continue; }
          mid = nudged;
        }
        var residual = at.frequency - target;
        if (Math.abs(residual) <= tolerance) { converged = true; break; }
        if ((residual < 0) === increasing) lo = mid; else hi = mid;
        if (Math.abs(hi - lo) <= 1e-15) {
          at = computeAtVc(mid, cfg, capacitance, targetHz);
          converged = Math.abs(at.frequency - target) <= Math.max(tolerance, target * 1e-9);
          break;
        }
      }
    }

    var finalAt = computeAtVc(mid, cfg, capacitance, targetHz);
    return {
      converged: converged && finalAt.valid,
      validRange: true,
      target: target,
      vc: mid,
      vco: finalAt,
      range: range,
      iterations: iterations,
      residual: finalAt.valid ? (finalAt.frequency - target) : NaN,
      tolerance: tolerance,
      reason: (converged && finalAt.valid) ? null : (!finalAt.valid ? 'Solver reached an invalid operating point: ' + finalAt.errors.join(' ') : 'Bisection did not converge within the iteration limit.')
    };
  }

  function controlWindow(dacCfg, mapping) {
    var dacApi = FUNGEN.dac;
    var range = dacApi.effectiveRange(dacCfg);
    var atMin = applyMapping(range.min, mapping);
    var atMax = applyMapping(range.max, mapping);
    return {
      dacMin: range.min,
      dacMax: range.max,
      vcMin: Math.min(atMin.value, atMax.value),
      vcMax: Math.max(atMin.value, atMax.value),
      atMin: atMin,
      atMax: atMax,
      valid: dacApi.maxVoltage(dacCfg) > 0 && Math.abs(mapping.gain) > EPS
    };
  }

  FUNGEN.vco = {
    clamp: clamp,
    applyMapping: applyMapping,
    inverseMapping: inverseMapping,
    threshold: threshold,
    referenceValues: referenceValues,
    computeVd: computeVdLegacy, // For backward compatibility
    computeFrequencyAtVcVd: computeFrequencyAtVcVd,
    computeAtVc: computeAtVc,
    frequencyAtVc: frequencyAtVc,
    currentBoundaryVc: currentBoundaryVc,
    minValidVc: minValidVc,
    analyzeRange: analyzeRange,
    solveForFrequency: solveForFrequency,
    controlWindow: controlWindow
  };
})(typeof window !== 'undefined' ? window : globalThis);