/*
 * VCA gain models.
 *
 * Experimental model (default, from measured hardware):
 *   Av = 0.0019 + 0.635*Vc + 0.023*Vc^2   0 <= Vc < 3.4
 *   Av = 2.477                            Vc >= 3.4
 *
 * Theoretical JFET model:
 *   g1(Vc) = 2*IDSS1/VP1 * (1 - Vc/VP1)
 *   g2     = 2*IDSS2/VP2
 *   Av     = R3*(g2 - g1) / (1 + R5/R6 + R5*g2)
 */
(function (global) {
  'use strict';

  var FUNGEN = global.FUNGEN = global.FUNGEN || {};
  var EPS = 1e-12;

  function finite(n) {
    return typeof n === 'number' && isFinite(n);
  }

  function experimentalGainValue(vc, cfg) {
    if (!finite(vc)) return NaN;
    if (vc < 0) return NaN;
    if (vc >= cfg.vcLimit) return cfg.avMax;
    return cfg.a + cfg.b * vc + cfg.c * vc * vc;
  }

  function experimentalValueAtLimit(cfg) {
    return cfg.a + cfg.b * cfg.vcLimit + cfg.c * cfg.vcLimit * cfg.vcLimit;
  }

  function theoreticalConductances(vc, cfg) {
    var vp1 = cfg.vp1;
    var vp2 = cfg.vp2;
    var g2 = vp2 > 0 ? (2 * cfg.idss2) / vp2 : NaN;
    var g1;
    if (vc < 0) {
      g1 = NaN;
    } else if (vc >= vp1) {
      g1 = 0;
    } else {
      g1 = (2 * cfg.idss1 / vp1) * (1 - vc / vp1);
    }
    return {
      g1: g1,
      g2: g2,
      g1Formula: 'g1 = 2·IDSS1/VP1 · (1 − Vc/VP1)',
      g2Formula: 'g2 = 2·IDSS2/VP2'
    };
  }

  function theoreticalGainValue(vc, cfg) {
    var g = theoreticalConductances(vc, cfg);
    var denom = 1 + cfg.r5 / cfg.r6 + cfg.r5 * g.g2;
    if (!finite(g.g1) || !finite(g.g2) || Math.abs(denom) < EPS) return NaN;
    return (cfg.r3 * (g.g2 - g.g1)) / denom;
  }

  function gainAt(vc, cfg, model) {
    var useModel = model || cfg.model || 'experimental';
    var value;
    if (!finite(vc)) {
      return { valid: false, gain: NaN, error: 'Control voltage is not a finite number.', model: useModel };
    }
    if (vc < 0) {
      return { valid: false, gain: NaN, error: 'VCA control voltage cannot be negative.', model: useModel };
    }

    if (useModel === 'theoretical') {
      value = theoreticalGainValue(vc, cfg);
      if (!finite(value)) {
        return {
          valid: false,
          gain: NaN,
          error: 'Theoretical VCA model is undefined for these component values.',
          model: useModel,
          conductances: theoreticalConductances(vc, cfg)
        };
      }
      var g = theoreticalConductances(vc, cfg);
      return {
        valid: true,
        gain: value,
        model: useModel,
        conductances: g,
        saturated: false,
        error: null
      };
    }

    if (!finite(experimentalGainValue(vc, cfg))) {
      return { valid: false, gain: NaN, error: 'Experimental VCA model is undefined.', model: useModel };
    }
    value = experimentalGainValue(vc, cfg);
    return {
      valid: true,
      gain: value,
      model: useModel,
      saturated: vc >= cfg.vcLimit,
      error: null
    };
  }

  function solveExperimental(av, cfg) {
    if (av > cfg.avMax + 1e-12) {
      return {
        valid: false,
        vc: null,
        actualGain: cfg.avMax,
        error: 'Requested gain ' + av.toFixed(6) + ' exceeds the maximum calibrated gain ' +
          cfg.avMax.toFixed(6) + '.',
        model: 'experimental'
      };
    }

    var gainAtLimit = experimentalValueAtLimit(cfg);
    var root = null;
    var rootKind = 'quadratic';

    if (Math.abs(cfg.c) < 1e-15) {
      if (Math.abs(cfg.b) < 1e-15) {
        return {
          valid: false,
          vc: null,
          actualGain: NaN,
          error: 'Experimental coefficients cannot be inverted (b and c are both zero).',
          model: 'experimental'
        };
      }
      root = (av - cfg.a) / cfg.b;
      rootKind = 'linear';
    } else {
      var A = cfg.c;
      var B = cfg.b;
      var C = cfg.a - av;
      var disc = B * B - 4 * A * C;
      if (disc < -1e-15) {
        return {
          valid: false,
          vc: null,
          actualGain: NaN,
          error: 'No real control voltage solves the calibrated gain equation for Av = ' + av.toFixed(6) + '.',
          model: 'experimental',
          discriminant: disc
        };
      }
      root = (-B + Math.sqrt(Math.max(0, disc))) / (2 * A);
    }

    if (root < -1e-9) {
      return {
        valid: false,
        vc: 0,
        actualGain: cfg.a,
        error: 'Requested gain ' + av.toFixed(6) + ' is below the minimum calibrated gain ' +
          cfg.a.toFixed(6) + '.',
        model: 'experimental',
        root: root
      };
    }

    if (root >= cfg.vcLimit) {
      return {
        valid: true,
        vc: cfg.vcLimit,
        actualGain: cfg.avMax,
        saturated: true,
        warning: 'Requested gain lies in the calibrated saturation transition. Vc is limited to ' +
          cfg.vcLimit.toFixed(4) + ' V and the model delivers Av = ' + cfg.avMax.toFixed(4) + '.',
        model: 'experimental',
        root: root,
        rootKind: rootKind,
        gainAtLimit: gainAtLimit
      };
    }

    return {
      valid: true,
      vc: root,
      actualGain: experimentalGainValue(root, cfg),
      saturated: false,
      warning: null,
      model: 'experimental',
      root: root,
      rootKind: rootKind,
      gainAtLimit: gainAtLimit
    };
  }

  function solveTheoretical(av, cfg) {
    var upper = Math.min(cfg.vp1, cfg.vp1 > 0 ? cfg.vp1 : 0);
    if (!(upper > 0)) {
      return {
        valid: false,
        vc: null,
        actualGain: NaN,
        error: 'Theoretical VCA model needs VP1 > 0.',
        model: 'theoretical'
      };
    }

    var fLow = theoreticalGainValue(0, cfg);
    var fHigh = theoreticalGainValue(upper, cfg);
    if (!finite(fLow) || !finite(fHigh)) {
      return {
        valid: false,
        vc: null,
        actualGain: NaN,
        error: 'Theoretical VCA model is undefined at the endpoint control voltages.',
        model: 'theoretical'
      };
    }

    var minGain = Math.min(fLow, fHigh);
    var maxGain = Math.max(fLow, fHigh);
    if (av < minGain - 1e-9 || av > maxGain + 1e-9) {
      return {
        valid: false,
        vc: null,
        actualGain: av < minGain ? minGain : maxGain,
        error: 'Requested gain ' + av.toFixed(6) + ' is outside the theoretical model range ' +
          minGain.toFixed(6) + ' to ' + maxGain.toFixed(6) + '.',
        model: 'theoretical',
        minGain: minGain,
        maxGain: maxGain
      };
    }

    var lo = 0;
    var hi = upper;
    var increasing = fHigh >= fLow;
    var iterations = 0;
    var mid = 0;
    for (iterations = 0; iterations < 200; iterations++) {
      mid = (lo + hi) / 2;
      var f = theoreticalGainValue(mid, cfg);
      if (Math.abs(f - av) <= 1e-11) break;
      if ((f < av) === increasing) lo = mid;
      else hi = mid;
    }
    var result = gainAt(mid, cfg, 'theoretical');
    return {
      valid: true,
      vc: mid,
      actualGain: result.gain,
      saturated: false,
      warning: null,
      model: 'theoretical',
      iterations: iterations,
      converged: Math.abs(result.gain - av) <= 1e-8,
      conductances: result.conductances
    };
  }

  function solveGain(av, cfg, model) {
    var useModel = model || cfg.model || 'experimental';
    if (!finite(av)) {
      return { valid: false, vc: null, actualGain: NaN, error: 'Requested gain is not a finite number.', model: useModel };
    }
    if (av < 0) {
      return { valid: false, vc: null, actualGain: NaN, error: 'Requested gain cannot be negative.', model: useModel };
    }
    if (useModel === 'theoretical') return solveTheoretical(av, cfg);
    return solveExperimental(av, cfg);
  }

  function maxGain(cfg, model) {
    var useModel = model || cfg.model || 'experimental';
    if (useModel === 'theoretical') {
      return theoreticalGainValue(cfg.vp1, cfg);
    }
    return cfg.avMax;
  }

  FUNGEN.vca = {
    experimentalGainValue: experimentalGainValue,
    experimentalValueAtLimit: experimentalValueAtLimit,
    theoreticalConductances: theoreticalConductances,
    theoreticalGainValue: theoreticalGainValue,
    gainAt: gainAt,
    solveGain: solveGain,
    maxGain: maxGain
  };
})(typeof window !== 'undefined' ? window : globalThis);
