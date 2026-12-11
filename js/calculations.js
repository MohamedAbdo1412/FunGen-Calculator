/*
 * FUNGEN calculation orchestrator.
 *
 * This is the only module that knows how the VCA, VCO, DAC, MUX and offset
 * models fit together. It never touches the DOM, so the complete engine can
 * be exercised from automated tests.
 */
(function (global) {
  'use strict';

  var FUNGEN = global.FUNGEN = global.FUNGEN || {};
  var EPS = 1e-12;

  function finite(n) {
    return typeof n === 'number' && isFinite(n);
  }

  function num(value) {
    return typeof value === 'number' ? value : Number(value);
  }

  function addError(report, section, message, code) {
    report.errors.push({ section: section, message: message, code: code || 'error' });
  }

  function addWarning(report, section, message, code) {
    report.warnings.push({ section: section, message: message, code: code || 'warning' });
  }

  function addDetail(report, section, title, formula, substitution, result, units, note) {
    report.details.push({
      section: section,
      title: title,
      formula: formula || '',
      substitution: substitution || '',
      result: result === undefined || result === null ? '' : String(result),
      units: units || '',
      note: note || ''
    });
  }

  function applyMapping(value, mapping) {
    return FUNGEN.vco.applyMapping(value, mapping);
  }

  function inverseMapping(value, mapping) {
    return FUNGEN.vco.inverseMapping(value, mapping);
  }

  function makeDacPanel(logical, cfg, dacConfig, electrical) {
    var desc = FUNGEN.dac.describe(dacConfig, cfg);
    return {
      logical: logical,
      label: desc.label,
      device: desc.device,
      channel: desc.channel,
      csPin: desc.csPin,
      vref: desc.vref,
      gain: desc.gain,
      resolution: desc.resolution,
      calGain: electrical.calGain,
      calOffset: electrical.calOffset,
      requiredVoltage: electrical.requestedVoltage,
      code: electrical.code,
      hex: electrical.hex,
      binary: electrical.binary,
      nominalVoltage: electrical.nominalVoltage,
      actualVoltage: electrical.actualVoltage,
      saturated: electrical.saturated,
      error: electrical.error
    };
  }

  function offsetMapVoltage(dacVoltage, offsetCfg) {
    var base = offsetCfg.invert
      ? (offsetCfg.dacMin + offsetCfg.dacMax - dacVoltage)
      : dacVoltage;
    return offsetCfg.analogOffset + offsetCfg.calibration + offsetCfg.analogGain * base;
  }

  function resolveCapacitanceSelections(cfg, vcoWindow, targetHz, general, report, input) {
    var vcoTh = FUNGEN.vco.threshold(cfg.vco);
    var candidates = [];
    var selected = null;
    var selectedIndex = null;

    if (input.capMode === 'forced') {
      selectedIndex = Number(input.forcedCapIndex);
      if (!isFinite(selectedIndex)) {
        addError(report, 'Capacitor MUX', 'Forced capacitor mode requires a valid MUX index.', 'cap_forced_missing');
      }
    }

    cfg.capacitors.forEach(function (cap) {
      var candidate = {
        index: Number(cap.index),
        label: cap.label || FUNGEN.mux.capacitanceLabel(cap.value),
        capacitance: Number(cap.value),
        fMin: NaN,
        fMax: NaN,
        fSym: NaN,
        feasible: false,
        reason: '',
        score: null,
        rank: null,
        solve: null,
        vc: null,
        dacVoltage: null,
        dacCode: null,
        actualFrequency: null
      };

      if (!(candidate.capacitance > 0)) {
        candidate.reason = 'Capacitance must be greater than zero.';
        candidates.push(candidate);
        return;
      }

      var range = FUNGEN.vco.analyzeRange(cfg.vco, candidate.capacitance, vcoWindow.vcMin, vcoWindow.vcMax, targetHz);
      candidate.rangeValid = range.valid;
      if (range.valid) {
        candidate.fMin = range.fMin;
        candidate.fMax = range.fMax;
        candidate.fMinAsymptotic = range.asymptoticMin;
      } else {
        candidate.reason = range.errors.join(' ');
        candidates.push(candidate);
        return;
      }

      var solve = FUNGEN.vco.solveForFrequency(
        targetHz,
        cfg.vco,
        candidate.capacitance,
        vcoWindow.vcMin,
        vcoWindow.vcMax,
        cfg.general.solverRelTolerance,
        cfg.general.solverMaxIterations
      );
      candidate.solve = solve;

      if (solve.vc !== null && finite(solve.vc)) {
        candidate.vc = solve.vc;
        candidate.currentRatio = solve.vco ? solve.vco.currentRatio : NaN;
        // Symmetrical frequency at the solved operating point: f_sym = Iref/(4*C*Vth)
        if (solve.vco && finite(solve.vco.iRef) && finite(solve.vco.vth) && candidate.capacitance > 0) {
          candidate.fSym = solve.vco.iRef / (4 * candidate.capacitance * solve.vco.vth);
        }
        var inv = inverseMapping(solve.vc, cfg.vco.control);
        if (inv.valid) {
          candidate.dacVoltage = inv.value;
          var elec = FUNGEN.dac.voltageToCode(inv.value, cfg.dacs.vco);
          candidate.dacCode = elec.code;
          candidate.dacSaturated = elec.saturated;
          candidate.dacActualVoltage = elec.actualVoltage;
        }
      }

      var frequencyInLimits = targetHz >= general.frequencyMinHz - EPS &&
        targetHz <= general.frequencyMaxHz + EPS;

      var vcInRange = finite(candidate.vc) && candidate.vc >= vcoWindow.vcMin - 1e-9 && candidate.vc <= vcoWindow.vcMax + 1e-9;
      candidate.feasible = solve.converged && frequencyInLimits && !candidate.dacSaturated && vcInRange;
      if (!solve.converged) {
        candidate.reason = solve.reason || 'Target frequency is not achievable with this capacitor.';
      } else if (!frequencyInLimits) {
        candidate.reason = 'Target frequency is outside the configured general frequency limits.';
      } else if (candidate.dacSaturated) {
        candidate.reason = 'Required VCO DAC voltage saturates (Vc outside DAC range).';
      } else if (!vcInRange) {
        candidate.reason = 'Solved Vc is outside the configured VCO DAC/control range.';
      } else {
        candidate.reason = 'Feasible.';
      }

      if (candidate.feasible) {
        candidate.score = scoreCandidate(candidate, vcoWindow);
      }

      candidates.push(candidate);
    });

    var feasible = candidates.filter(function (c) { return c.feasible; })
      .sort(function (a, b) { return a.score.total - b.score.total; });
    feasible.forEach(function (c, i) { c.rank = i + 1; });

    if (input.capMode === 'forced') {
      candidates.forEach(function (c) {
        if (c.index === selectedIndex) selected = c;
      });
      if (!selected) {
        addError(report, 'Capacitor MUX', 'Forced capacitor MUX index ' + selectedIndex + ' was not found.', 'cap_forced_not_found');
      } else if (!selected.feasible) {
        addError(report, 'Capacitor MUX',
          'Forced capacitor ' + selected.label + ' (MUX ' + selected.index + ') cannot achieve ' +
          formatHz(targetHz) + '. ' + selected.reason,
          'cap_forced_infeasible');
      }
    } else {
      selected = feasible.length ? feasible[0] : null;
      if (!selected) {
        addError(report, 'Capacitor MUX',
          'No integrator capacitor can achieve ' + formatHz(targetHz) +
          ' within the configured hardware limits.',
          'cap_none_feasible');
      }
    }

    if (selected && selected.score) {
      var vcPos = (selected.vc - vcoWindow.vcMin) / (vcoWindow.vcMax - vcoWindow.vcMin);
      if (vcPos < 0.03 || vcPos > 0.97) {
        addWarning(report, 'Capacitor MUX',
          'Selected capacitor operates within 3% of the VCO control-voltage limit. Verify margin on real hardware.',
          'cap_control_margin');
      }
      if (selected.fMax > 0 && targetHz > selected.fMax * 0.95) {
        addWarning(report, 'Capacitor MUX',
          'Requested frequency is within 5% of the selected capacitor\'s maximum achievable frequency.',
          'cap_frequency_margin');
      }
    }

    var explanation;
    if (input.capMode === 'forced') {
      if (!selected) {
        explanation = 'Forced mode: the selected capacitor index is invalid.';
      } else {
        explanation = 'Forced mode: capacitor ' + selected.label + ' (MUX ' + selected.index + ') was held fixed. ' +
          (selected.feasible
            ? 'The requested frequency is achievable with Vc = ' + selected.vc.toFixed(6) + ' V.'
            : 'The requested frequency is NOT achievable. ' + selected.reason);
      }
    } else if (selected) {
      var runnerUp = feasible.length > 1 ? feasible[1] : null;
      explanation = 'Automatic mode: evaluated ' + candidates.length + ' capacitors; ' + feasible.length +
        ' feasible. Selected ' + selected.label + ' (MUX ' + selected.index + '). ' +
        'Its symmetric-current frequency at the solved point is ' + formatHz(selected.fSym) + ' versus the requested ' +
        formatHz(targetHz) + ' (score ' + selected.score.total.toFixed(2) + '). ' +
        'The operating point is ' + (selected.vc >= 0 ? selected.vc.toFixed(4) : '—') +
        ' V, with Im1/Iref = ' + (finite(selected.currentRatio) ? selected.currentRatio.toFixed(3) : '—') + '. ' +
        (runnerUp ? 'Next-best feasible choice was ' + runnerUp.label + ' (score ' +
          runnerUp.score.total.toFixed(2) + ').' : 'No other capacitor was feasible.');
    } else {
      explanation = 'Automatic mode found no feasible capacitor. Review the candidate table for the limiting reason.';
    }

    return {
      mode: input.capMode,
      forcedIndex: input.capMode === 'forced' ? selectedIndex : null,
      selected: selected ? {
        index: selected.index,
        label: selected.label,
        capacitance: selected.capacitance,
        mux: FUNGEN.mux.capMux(selected, cfg),
        fMin: selected.fMin,
        fMax: selected.fMax,
        fSym: selected.fSym,
        vc: selected.vc,
        dacVoltage: selected.dacVoltage,
        dacCode: selected.dacCode,
        currentRatio: selected.currentRatio,
        score: selected.score,
        solve: selected.solve
      } : null,
      candidates: candidates.map(function (c) {
        return {
          index: c.index,
          label: c.label,
          capacitance: c.capacitance,
          muxBinary: FUNGEN.mux.toBits(c.index, cfg.capMux.bits),
          fMin: c.fMin,
          fMax: c.fMax,
          fSym: c.fSym,
          fMinAsymptotic: !!c.fMinAsymptotic,
          feasible: c.feasible,
          selected: !!selected && c.index === selected.index,
          rank: c.rank,
          reason: c.reason,
          score: c.score ? c.score.total : null,
          vc: c.vc,
          dacVoltage: c.dacVoltage,
          dacCode: c.dacCode,
          currentRatio: c.currentRatio
        };
      }),
      feasibleCount: feasible.length,
      explanation: explanation,
      window: vcoWindow
    };
  }

  function scoreCandidate(candidate, window) {
    var symOctaves = Math.abs(Math.log(candidate.fSym > 0 ? candidate.fSym / candidate.solve.target : 1) / Math.LN2);
    var vcPos = (candidate.vc - window.vcMin) / (window.vcMax - window.vcMin);
    var rail = 0;
    if (vcPos < 0.03 || vcPos > 0.97) rail = 40;
    else if (vcPos < 0.08 || vcPos > 0.92) rail = 10;

    var ratioPenalty = 0;
    if (finite(candidate.currentRatio)) {
      ratioPenalty = Math.max(0, 1.15 - candidate.currentRatio) * 25;
    }

    var frequencyMargin = 0;
    if (candidate.fMax > 0) {
      var topMargin = (candidate.fMax - candidate.solve.target) / candidate.fMax;
      if (topMargin < 0.03) frequencyMargin = 20;
    }

    return {
      total: symOctaves * 10 + rail + ratioPenalty + frequencyMargin,
      symOctaves: symOctaves,
      rail: rail,
      ratioPenalty: ratioPenalty,
      frequencyMargin: frequencyMargin,
      vcPosition: vcPos
    };
  }

  function formatHz(value) {
    if (!finite(value)) return '—';
    var abs = Math.abs(value);
    if (abs >= 1e9) return (value / 1e9).toFixed(6) + ' GHz';
    if (abs >= 1e6) return (value / 1e6).toFixed(6) + ' MHz';
    if (abs >= 1e3) return (value / 1e3).toFixed(6) + ' kHz';
    return value.toFixed(6) + ' Hz';
  }

  function calculateConfiguration(rawInput, rawConfig) {
    var cfg = FUNGEN.config.deepClone(rawConfig || FUNGEN.config.defaults());
    var input = {
      name: String(rawInput && rawInput.name ? rawInput.name : 'Untitled configuration').trim(),
      frequency: num(rawInput && rawInput.frequency),
      signalType: String((rawInput && rawInput.signalType) || 'sine').toLowerCase(),
      amplitudeMode: (rawInput && rawInput.amplitudeMode) === 'gain' ? 'gain' : 'amplitude',
      amplitudeVpp: num(rawInput && rawInput.amplitudeVpp),
      vcaGain: num(rawInput && rawInput.vcaGain),
      dcOffset: num(rawInput && rawInput.dcOffset),
      capMode: (rawInput && rawInput.capMode) === 'forced' ? 'forced' : 'auto',
      forcedCapIndex: rawInput && rawInput.forcedCapIndex !== undefined && rawInput.forcedCapIndex !== null
        ? Number(rawInput.forcedCapIndex) : null,
      vcaModel: (rawInput && rawInput.vcaModel) || cfg.vca.model || 'experimental'
    };
    if (!input.name) input.name = 'Untitled configuration';
    cfg.vca.model = input.vcaModel === 'theoretical' ? 'theoretical' : 'experimental';

    var report = {
      version: 1,
      calculatedAt: new Date().toISOString(),
      input: input,
      configSnapshot: cfg,
      errors: [],
      warnings: [],
      details: [],
      general: {},
      capacitor: {},
      signalMux: {},
      vca: {},
      vco: {},
      offset: {},
      dacSummary: {},
      valid: false,
      status: 'invalid'
    };

    var general = cfg.general;
    if (!(general.frequencyMinHz > 0) || !(general.frequencyMaxHz > 0) ||
      general.frequencyMinHz >= general.frequencyMaxHz) {
      addError(report, 'General', 'Frequency limits must satisfy 0 < minimum < maximum.', 'bad_frequency_limits');
    }
    if (!(general.internalAmplitudeVpp > 0)) {
      addError(report, 'General', 'Internal signal-generator amplitude must be greater than zero.', 'bad_internal_amplitude');
    }
    if (!(general.outputMinV < general.outputMaxV)) {
      addError(report, 'General', 'Output voltage limits must satisfy minimum < maximum.', 'bad_output_limits');
    }

    if (!finite(input.frequency) || input.frequency <= 0) {
      addError(report, 'General', 'Requested frequency must be a finite value greater than zero.', 'bad_frequency');
    } else if (input.frequency < general.frequencyMinHz || input.frequency > general.frequencyMaxHz) {
      addError(report, 'General',
        'Requested frequency ' + formatHz(input.frequency) + ' is outside the configured limits (' +
        formatHz(general.frequencyMinHz) + ' to ' + formatHz(general.frequencyMaxHz) + ').',
        'frequency_limit');
    }

    if (['sine', 'triangle', 'square'].indexOf(input.signalType) === -1) {
      addError(report, 'Signal MUX', 'Signal type must be sine, triangle or square.', 'bad_signal');
    }

    if (!finite(input.dcOffset)) {
      addError(report, 'DC Offset', 'Requested DC offset must be a finite number.', 'bad_offset');
    }

    var signalMux = FUNGEN.mux.signalMux(input.signalType, cfg);
    report.signalMux = signalMux;
    if (!signalMux.valid) {
      addError(report, 'Signal MUX', signalMux.error || 'Invalid signal MUX selection.', 'signal_mux_invalid');
    }
    if (signalMux.placeholder) {
      addWarning(report, 'Signal MUX',
        'Signal MUX indices/codes are editable placeholders. Confirm the real hardware encoding before use.',
        'signal_mux_placeholder');
    }
    if (signalMux.valid) {
      addDetail(report, 'Signal MUX', 'Signal-type selection',
        'MUX index = configured index; binary control = configured code',
        input.signalType + ' → index ' + signalMux.index + ', code ' + signalMux.binary,
        signalMux.binary, '', 'Placeholder encoding — verify against hardware.');
    }

    /* ----- Amplitude / gain resolution ----- */
    var internalAmp = general.internalAmplitudeVpp;
    var desiredGain = NaN;
    var requestedAmplitude = NaN;
    if (input.amplitudeMode === 'amplitude') {
      requestedAmplitude = input.amplitudeVpp;
      if (!finite(requestedAmplitude) || requestedAmplitude <= 0) {
        addError(report, 'VCA', 'Requested Vpp amplitude must be a finite value greater than zero.', 'bad_amplitude');
      } else if (internalAmp > 0) {
        desiredGain = requestedAmplitude / internalAmp;
        addDetail(report, 'VCA', 'Required gain from output amplitude',
          'Av = Vpp_out / Vpp_internal',
          'Av = ' + requestedAmplitude.toFixed(6) + ' / ' + internalAmp.toFixed(6),
          desiredGain.toFixed(8), 'V/V');
      }
    } else {
      desiredGain = input.vcaGain;
      if (!finite(desiredGain)) {
        addError(report, 'VCA', 'Direct VCA gain must be a finite number.', 'bad_gain');
      } else if (internalAmp > 0) {
        requestedAmplitude = desiredGain * internalAmp;
        addDetail(report, 'VCA', 'Output amplitude from direct gain',
          'Vpp_out = Av · Vpp_internal',
          'Vpp_out = ' + desiredGain.toFixed(8) + ' × ' + internalAmp.toFixed(6),
          requestedAmplitude.toFixed(6), 'Vpp');
      }
    }
    input.amplitudeVpp = requestedAmplitude;

    /* ----- VCA ----- */
    var vcaCfg = cfg.vca;
    var vcaMap = vcaCfg.control;
    var vcaModel = cfg.vca.model;
    var vcaResult = {
      model: vcaModel,
      desiredGain: desiredGain,
      requiredControlVoltage: null,
      actualControlVoltage: null,
      actualGain: null,
      actualAmplitudeVpp: null,
      conductances: null,
      saturated: false,
      dac: null,
      solver: null
    };

    if (finite(desiredGain) && desiredGain >= 0) {
      var gainSolve = FUNGEN.vca.solveGain(desiredGain, vcaCfg, vcaModel);
      vcaResult.solver = gainSolve;
      if (!gainSolve.valid) {
        addError(report, 'VCA', gainSolve.error, 'vca_gain');
      } else {
        if (gainSolve.warning) addWarning(report, 'VCA', gainSolve.warning, 'vca_saturation');
        vcaResult.requiredControlVoltage = gainSolve.vc;
        vcaResult.saturated = !!gainSolve.saturated;

        if (gainSolve.vc < vcaMap.min - 1e-9 || gainSolve.vc > vcaMap.max + 1e-9) {
          addError(report, 'VCA',
            'Required control voltage ' + gainSolve.vc.toFixed(6) + ' V is outside the configured VCA control range (' +
            vcaMap.min.toFixed(4) + ' V to ' + vcaMap.max.toFixed(4) + ' V).',
            'vca_control_range');
        }

        var invVca = inverseMapping(gainSolve.vc, vcaMap);
        if (!invVca.valid) {
          addError(report, 'VCA', invVca.error, 'vca_mapping');
        } else {
          var vcaElec = FUNGEN.dac.voltageToCode(invVca.value, cfg.dacs.vca);
          /*
           * Around the calibrated saturation discontinuity a normal nearest-
           * voltage rounding can fall just below Vc,limit and miss Av,max.
           * Check neighbouring legal codes and keep the one that best matches
           * the requested gain (still a real 12-bit code, never out of range).
           */
          if (!vcaElec.saturated) {
            var bestElec = vcaElec;
            var bestError = Infinity;
            for (var off = -2; off <= 2; off++) {
              var candElec = FUNGEN.dac.atCode(vcaElec.code + off, cfg.dacs.vca, invVca.value);
              if (candElec.codeClamped) continue;
              var candMap = applyMapping(candElec.actualVoltage, vcaMap);
              var candGain = FUNGEN.vca.gainAt(candMap.value, vcaCfg, vcaModel);
              if (!candGain.valid) continue;
              var gainError = Math.abs(candGain.gain - desiredGain);
              if (gainError < bestError - 1e-12) {
                bestError = gainError;
                bestElec = candElec;
              }
            }
            vcaElec = bestElec;
          }
          vcaResult.dac = makeDacPanel('vca', cfg, cfg.dacs.vca, vcaElec);
          report.dacSummary.vca = vcaResult.dac;
          if (vcaElec.error) addError(report, 'VCA', vcaElec.error, 'vca_dac_saturation');

          var actualVcaMap = applyMapping(vcaElec.actualVoltage, vcaMap);
          if (actualVcaMap.clamped) {
            addWarning(report, 'VCA', 'Quantized VCA DAC voltage exceeds the configured VCA control mapping and was clamped.',
              'vca_map_clamp');
          }
          vcaResult.actualControlVoltage = actualVcaMap.value;
          var actualGain = FUNGEN.vca.gainAt(actualVcaMap.value, vcaCfg, vcaModel);
          if (!actualGain.valid) {
            addError(report, 'VCA', actualGain.error, 'vca_actual_invalid');
          } else {
            vcaResult.actualGain = actualGain.gain;
            vcaResult.actualAmplitudeVpp = actualGain.gain * internalAmp;
            vcaResult.conductances = actualGain.conductances || null;
            if (actualGain.saturated) {
              addWarning(report, 'VCA', 'VCA is operating in its calibrated saturation region.', 'vca_actual_saturation');
            }
          }

          addDetail(report, 'VCA', 'VCA DAC control mapping',
            'Vc = offset + gain·(invert ? span − Vdac : Vdac)',
            'Vc = ' + vcaMap.offset.toFixed(6) + ' + ' + vcaMap.gain.toFixed(6) + '·' +
              (vcaMap.invert ? '(' + vcaMap.span.toFixed(4) + ' − ' + invVca.value.toFixed(6) + ')' : invVca.value.toFixed(6)),
            gainSolve.vc.toFixed(8), 'V', 'Inverse mapping used to obtain the required DAC voltage.');
          addDetail(report, 'VCA', 'VCA DAC quantization',
            'D = round(((Vdac − calOffset)/calGain) · 2^N / (Vref · G))',
            'D = round(((' + invVca.value.toFixed(8) + ' − ' + cfg.dacs.vca.calOffset.toFixed(6) + ')/' +
              cfg.dacs.vca.calGain.toFixed(6) + ') · 2^' + cfg.dacs.vca.resolution + ' / (' +
              cfg.dacs.vca.vref.toFixed(6) + ' · ' + cfg.dacs.vca.gain + '))',
            vcaElec.code + '  (' + vcaElec.hex + ', ' + vcaElec.binary + ')', '', 'Code is clamped only at the legal DAC limits; saturation is reported.');
          addDetail(report, 'VCA', 'Actual gain after quantization',
            vcaModel === 'theoretical'
              ? 'Av = R3·(g2 − g1(Vc)) / (1 + R5/R6 + R5·g2)'
              : 'Av = a + b·Vc + c·Vc²   (Vc < Vc,limit)',
            'Vc,actual = ' + actualVcaMap.value.toFixed(8) + ' V',
            finite(vcaResult.actualGain) ? vcaResult.actualGain.toFixed(8) : '—', 'V/V');
        }
      }
    }

    if (vcaModel === 'experimental') {
      addDetail(report, 'VCA', 'Experimental inverse equation',
        'a + b·Vc + c·Vc² = Av',
        vcaCfg.a.toFixed(6) + ' + ' + vcaCfg.b.toFixed(6) + '·Vc + ' + vcaCfg.c.toFixed(6) + '·Vc² = ' +
          (finite(desiredGain) ? desiredGain.toFixed(8) : '—'),
        gainSolve && gainSolve.valid ? 'Vc = ' + gainSolve.vc.toFixed(8) : 'No solution',
        'V', 'Analytical quadratic inversion; saturation at Vc,limit = ' + vcaCfg.vcLimit.toFixed(4) + ' V, Av,max = ' + vcaCfg.avMax.toFixed(4) + '.');
      if (gainSolve && gainSolve.rootKind) {
        addDetail(report, 'VCA', 'Quadratic root',
          'Vc = (−b + √(b² − 4·c·(a − Av))) / (2·c)',
          'Root kind: ' + gainSolve.rootKind,
          finite(gainSolve.root) ? gainSolve.root.toFixed(10) : '—', 'V',
          'Value before saturation limiting.');
      }
    } else {
      if (vcaResult.conductances) {
        addDetail(report, 'VCA', 'Theoretical JFET conductances',
          'g1 = 2·IDSS1/VP1·(1 − Vc/VP1);  g2 = 2·IDSS2/VP2',
          'g1 = 2·' + vcaCfg.idss1.toExponential(4) + '/' + vcaCfg.vp1.toFixed(4) + '·(1 − ' +
            vcaResult.actualControlVoltage.toFixed(6) + '/' + vcaCfg.vp1.toFixed(4) + ');  g2 = 2·' +
            vcaCfg.idss2.toExponential(4) + '/' + vcaCfg.vp2.toFixed(4),
          'g1 = ' + vcaResult.conductances.g1.toExponential(8) + ' S, g2 = ' +
            vcaResult.conductances.g2.toExponential(8) + ' S', 'S');
      }
      if (gainSolve) {
        addDetail(report, 'VCA', 'Theoretical inverse solver',
          'Bisection on Av(Vc) over [0, VP1]',
          'Target Av = ' + (finite(desiredGain) ? desiredGain.toFixed(8) : '—') +
            '; iterations = ' + (gainSolve.iterations !== undefined ? gainSolve.iterations : '—'),
          finite(gainSolve.actualGain) ? 'Av = ' + gainSolve.actualGain.toFixed(8) : '—', 'V/V',
          gainSolve.converged === false ? 'Solver did not fully converge.' : 'Converged within 1e-8.');
      }
    }

    /* ----- VCO control window and capacitor selection ----- */
    var vcoWindow = FUNGEN.vco.controlWindow(cfg.dacs.vco, cfg.vco.control);
    report.vco.controlWindow = vcoWindow;
    if (!vcoWindow.valid) {
      addError(report, 'VCO', 'VCO DAC/control mapping is invalid; check reference voltage, gain and mapping gain.', 'vco_window');
    }

    var capResult = resolveCapacitanceSelections(cfg, vcoWindow, input.frequency, general, report, input);
    report.capacitor = capResult;
    var selectedCap = capResult.selected;

    if (capResult.mode === 'auto') {
      addDetail(report, 'Capacitor MUX', 'Automatic selection criterion',
        'score = 10·|log2(f_sym/f_target)| + rail penalty + current-ratio penalty + frequency-margin penalty',
        capResult.explanation,
        selectedCap ? 'MUX ' + selectedCap.index + ' — ' + selectedCap.label : 'No selection', '',
        'Lower score is better. Symmetric-current frequency f_sym = Iref/(4·C·Vth).');
    } else {
      addDetail(report, 'Capacitor MUX', 'Forced selection',
        'Capacitor is held fixed regardless of score',
        capResult.explanation,
        selectedCap ? 'MUX ' + selectedCap.index + ' — ' + selectedCap.label : 'No valid selection', '');
    }

    if (selectedCap) {
      addDetail(report, 'Capacitor MUX', 'Selected capacitor MUX code',
        'Binary MUX address = index in ' + cfg.capMux.bits + ' bits',
        selectedCap.label + ' → index ' + selectedCap.index,
        selectedCap.mux.binary, '', 'MUX address bits are the binary representation of the configured index.');
    }

    /* ----- VCO calculation using the selected capacitor ----- */
    var vcoResult = {
      targetFrequency: input.frequency,
      idealFrequency: null,
      actualFrequency: null,
      capacitance: selectedCap ? selectedCap.capacitance : null,
      capacitorLabel: selectedCap ? selectedCap.label : null,
      capacitorIndex: selectedCap ? selectedCap.index : null,
      requiredControlVoltage: null,
      actualControlVoltage: null,
      dac: null,
      solver: null,
      derived: null,
      actualDerived: null
    };

    if (selectedCap) {
      var solve = selectedCap.solve;
      vcoResult.solver = solve;
      if (!solve) {
        addError(report, 'VCO', 'No VCO solution was produced for the selected capacitor.', 'vco_no_solution');
      } else {
        if (!solve.converged) {
          addError(report, 'VCO',
            (solve.reason || 'VCO solver did not converge.') +
            (finite(solve.vco && solve.vco.frequency) ? ' Nearest achievable frequency: ' + formatHz(solve.vco.frequency) + '.' : ''),
            'vco_solver');
        }
        if (solve.vc !== null && finite(solve.vc)) {
          vcoResult.requiredControlVoltage = solve.vc;
          vcoResult.derived = solve.vco;
          if (solve.vco) {
            vcoResult.idealFrequency = solve.vco.frequency;
          }

          var invVco = inverseMapping(solve.vc, cfg.vco.control);
          if (!invVco.valid) {
            addError(report, 'VCO', invVco.error, 'vco_mapping');
          } else {
            var vcoElec = FUNGEN.dac.voltageToCode(invVco.value, cfg.dacs.vco);
            if (!vcoElec.saturated && finite(input.frequency) && input.frequency > 0) {
              var bestVcoElec = vcoElec;
              var bestVcoError = Infinity;
              for (var vcoOff = -2; vcoOff <= 2; vcoOff++) {
                var vcoCand = FUNGEN.dac.atCode(vcoElec.code + vcoOff, cfg.dacs.vco, invVco.value);
                if (vcoCand.codeClamped) continue;
                var vcoCandMap = applyMapping(vcoCand.actualVoltage, cfg.vco.control);
                var vcoCandAt = FUNGEN.vco.computeAtVc(vcoCandMap.value, cfg.vco, selectedCap.capacitance, input.frequency, true);
                if (!vcoCandAt.valid) continue;
                var vcoError = Math.abs(vcoCandAt.frequency - input.frequency);
                if (vcoError < bestVcoError - 1e-12) {
                  bestVcoError = vcoError;
                  bestVcoElec = vcoCand;
                }
              }
              vcoElec = bestVcoElec;
            }
            vcoResult.dac = makeDacPanel('vco', cfg, cfg.dacs.vco, vcoElec);
            report.dacSummary.vco = vcoResult.dac;
            if (vcoElec.error) addError(report, 'VCO', vcoElec.error, 'vco_dac_saturation');

            var actualVcoMap = applyMapping(vcoElec.actualVoltage, cfg.vco.control);
            if (actualVcoMap.clamped) {
              addWarning(report, 'VCO', 'Quantized VCO DAC voltage exceeds the configured VCO control mapping and was clamped.',
                'vco_map_clamp');
            }
            vcoResult.actualControlVoltage = actualVcoMap.value;
            var actualVco = FUNGEN.vco.computeAtVc(actualVcoMap.value, cfg.vco, selectedCap.capacitance, input.frequency, true);
            vcoResult.actualDerived = actualVco;
            if (!actualVco.valid) {
              addError(report, 'VCO', 'Actual VCO operating point is invalid: ' + actualVco.errors.join(' '), 'vco_actual_invalid');
            } else {
              vcoResult.actualFrequency = actualVco.frequency;
              if (input.frequency > 0) {
                var relError = Math.abs(actualVco.frequency - input.frequency) / input.frequency;
                if (relError > 5e-3) {
                  addWarning(report, 'VCO',
                    'Frequency error after DAC quantization is ' + (relError * 100).toFixed(6) + '%.',
                    'vco_frequency_error');
                }
              }
              if (actualVco.frequency < general.frequencyMinHz || actualVco.frequency > general.frequencyMaxHz) {
                addError(report, 'VCO', 'Actual oscillation frequency is outside the configured general frequency limits.',
                  'vco_actual_limit');
              }
            }

            addDetail(report, 'VCO', 'VCO DAC control mapping',
              'Vc = offset + gain·(invert ? span − Vdac : Vdac)',
              'Vc = ' + cfg.vco.control.offset.toFixed(6) + ' + ' + cfg.vco.control.gain.toFixed(6) + '·' +
                (cfg.vco.control.invert ? '(' + cfg.vco.control.span.toFixed(4) + ' − ' + invVco.value.toFixed(6) + ')' : invVco.value.toFixed(6)),
              solve.vc.toFixed(8), 'V', 'Inverse mapping gives the required VCO DAC voltage.');
            addDetail(report, 'VCO', 'VCO DAC quantization',
              'D = round(((Vdac − calOffset)/calGain) · 2^N / (Vref · G))',
              'D = round(((' + invVco.value.toFixed(8) + ' − ' + cfg.dacs.vco.calOffset.toFixed(6) + ')/' +
                cfg.dacs.vco.calGain.toFixed(6) + ') · 2^' + cfg.dacs.vco.resolution + ' / (' +
                cfg.dacs.vco.vref.toFixed(6) + ' · ' + cfg.dacs.vco.gain + '))',
              vcoElec.code + '  (' + vcoElec.hex + ', ' + vcoElec.binary + ')', '', 'Code is clamped only at legal DAC limits.');
            addDetail(report, 'VCO', 'Actual frequency after quantization',
              'Recompute all VCO equations at Vc,actual',
              'Vc,actual = ' + actualVcoMap.value.toFixed(8) + ' V',
              finite(vcoResult.actualFrequency) ? formatHz(vcoResult.actualFrequency) : '—', 'Hz');
          }
        }
      }

      var derived = vcoResult.derived || (selectedCap.solve && selectedCap.solve.vco);
      if (derived) {
        addDetail(report, 'VCO', 'Reference voltage',
          'V+ = Vc * R8 / (R6 + R8)',
          'V+ = ' + (finite(derived.vc) ? derived.vc.toFixed(6) : '?') + ' * ' + cfg.vco.r8.toFixed(2) + ' / (' +
            cfg.vco.r6.toFixed(2) + ' + ' + cfg.vco.r8.toFixed(2) + ')',
          finite(derived.vPlus) ? derived.vPlus.toFixed(8) : '-', 'V');
        addDetail(report, 'VCO', 'Reference current',
          'Iref = (Vc - V+) / R7',
          'Iref = (' + (finite(derived.vc) ? derived.vc.toFixed(6) : '?') + ' - ' + (finite(derived.vPlus) ? derived.vPlus.toFixed(8) : '?') + ') / ' + cfg.vco.r7.toFixed(2),
          finite(derived.iRef) ? derived.iRef.toExponential(8) : '-', 'A');
        addDetail(report, 'VCO', 'Schmitt trigger threshold',
          'Vth = Vsat * R10 / (R9 + R10)',
          'Vth = ' + cfg.vco.vsat.toFixed(6) + ' * ' + cfg.vco.r10.toFixed(2) + ' / (' +
            cfg.vco.r9.toFixed(2) + ' + ' + cfg.vco.r10.toFixed(2) + ')',
          finite(derived.vth) ? derived.vth.toFixed(8) : '-', 'V');

        // Piecewise empirical Vd equation details
        var vdCfg = cfg.vco.vd || {};
        if (vdCfg.mode === 'piecewise' && Array.isArray(vdCfg.ranges)) {
          var f = input.frequency;
          var range = vdCfg.ranges.find(function (r) { return f >= r.fMinHz && f <= r.fMaxHz; }) || vdCfg.ranges[0];
          var ref = range.referenceHz || 1000;
          var c = range.coeffs || {};
          var x = Math.log10(f / ref);
          var x2 = x * x;
          var x3 = x2 * x;
          var y = (c.c3 || 0) * x3 + (c.c2 || 0) * x2 + (c.c1 || 0) * x + (c.c0 || 0);
          var Vd_calc = Math.pow(10, y);

          addDetail(report, 'VCO', 'MOSFET drain voltage (piecewise empirical)',
            'Vd = 10^(c3·x³ + c2·x² + c1·x + c0)  where  x = log10(f / f_ref)',
            'Range: ' + range.fMinHz + '–' + range.fMaxHz + ' Hz, f_ref = ' + ref + ' Hz, x = log10(' + f + '/' + ref + ') = ' + x.toFixed(6) +
            ', y = ' + (c.c3 || 0).toExponential(4) + '·' + x3.toExponential(4) + ' + ' + (c.c2 || 0).toExponential(4) + '·' + x2.toExponential(4) + ' + ' + (c.c1 || 0).toExponential(4) + '·' + x.toExponential(4) + ' + ' + (c.c0 || 0).toExponential(4) + ' = ' + y.toExponential(4),
            'Vd = 10^' + y.toExponential(4) + ' = ' + Vd_calc.toExponential(4) + ' V (calc), ' + (finite(derived.vd) ? Number(derived.vd).toFixed(8) : '-') + ' V (used)',
            'V', 'Vd is calculated from the piecewise empirical equation using the requested frequency. Coefficients from calibration.');
        } else {
          // Legacy power-law mode
          var vdCoeff = finite(vdCfg.coefficient) ? Number(vdCfg.coefficient) : 3.0853e-5;
          var vdExp = finite(vdCfg.exponent) ? Number(vdCfg.exponent) : 0.8534;
          addDetail(report, 'VCO', 'MOSFET drain voltage (frequency-dependent)',
            'Vd = coefficient * frequency_hz^exponent',
            'Vd = ' + vdCoeff.toExponential(6) + ' * ' + (finite(derived.vc) ? derived.vc.toFixed(8) : '?') + '^' + vdExp.toFixed(4),
            finite(derived.vd) ? Number(derived.vd).toFixed(8) : '-', 'V',
            'Vd is calculated from the desired/requested VCO frequency, not a fixed parameter.');
        }

        addDetail(report, 'VCO', 'MOSFET current',
          'Im1 = (V+ - Vd) / R5',
          'Im1 = (' + (finite(derived.vPlus) ? derived.vPlus.toFixed(8) : '?') + ' - ' + (finite(derived.vd) ? Number(derived.vd).toFixed(8) : '?') +
            ') / ' + cfg.vco.r5.toFixed(2),
          finite(derived.im1) ? derived.im1.toExponential(8) : '-', 'A');
        addDetail(report, 'VCO', 'Integrator slope S1 (discharge/off)',
          'S1 = Iref / C',
          'S1 = ' + (finite(derived.iRef) ? derived.iRef.toExponential(8) : '?') + ' / ' + selectedCap.capacitance.toExponential(8),
          finite(derived.s1) ? derived.s1.toExponential(8) : '-', 'V/s');
        addDetail(report, 'VCO', 'Integrator slope S2 (charge/on)',
          'S2 = (Im1 - Iref) / C',
          'S2 = (' + (finite(derived.im1) ? derived.im1.toExponential(8) : '?') + ' - ' + (finite(derived.iRef) ? derived.iRef.toExponential(8) : '?') + ') / ' +
            selectedCap.capacitance.toExponential(8),
          finite(derived.s2) ? derived.s2.toExponential(8) : '-', 'V/s');
        addDetail(report, 'VCO', 'Discharge half-period',
          't_off = 2*Vth / S1',
          't_off = 2*' + (finite(derived.vth) ? derived.vth.toFixed(8) : '?') + ' / ' + (finite(derived.s1) ? derived.s1.toExponential(8) : '?'),
          finite(derived.tOff) ? derived.tOff.toExponential(8) : '-', 's');
        addDetail(report, 'VCO', 'Charge half-period',
          't_on = 2*Vth / S2',
          't_on = 2*' + (finite(derived.vth) ? derived.vth.toFixed(8) : '?') + ' / ' + (finite(derived.s2) ? derived.s2.toExponential(8) : '?'),
          finite(derived.tOn) ? derived.tOn.toExponential(8) : '-', 's');
        addDetail(report, 'VCO', 'Oscillation period',
          'T = t_off + t_on',
          'T = ' + (finite(derived.tOff) ? derived.tOff.toExponential(8) : '?') + ' + ' +
            (finite(derived.tOn) ? derived.tOn.toExponential(8) : '?'),
          finite(derived.period) ? derived.period.toExponential(10) : '-', 's');
        addDetail(report, 'VCO', 'Symmetrical-current check',
          'Im1 = 2*Iref  (symmetrical case)',
          'Im1 / Iref = ' + (finite(derived.currentRatio) ? derived.currentRatio.toFixed(8) : '-') +
            '; Im1 - 2*Iref = ' + (finite(derived.symmetryError) ? derived.symmetryError.toExponential(8) : '-'),
          derived.symmetrical ? 'Symmetrical' : 'Asymmetrical', '', 'Symmetry is a diagnostic, not a requirement.');
        addDetail(report, 'VCO', 'Frequency equation (general/asymmetrical)',
          'f = 1 / (2*C*Vth*(1/Iref + 1/(Im1-Iref)))',
          'C = ' + selectedCap.capacitance.toExponential(8) + ' F, Vth = ' + (finite(derived.vth) ? derived.vth.toFixed(8) : '?') + ' V, Iref = ' + (finite(derived.iRef) ? derived.iRef.toExponential(8) : '?') + ' A, Im1 = ' + (finite(derived.im1) ? derived.im1.toExponential(8) : '?') + ' A',
          finite(derived.frequency) ? formatHz(derived.frequency) : '-', 'Hz',
          'Symmetrical reference: f_sym = Iref/(4*C*Vth) = ' + (finite(derived.frequencySym) ? formatHz(derived.frequencySym) : '-') + '.');
        if (solve) {
          addDetail(report, 'VCO', 'Frequency solver',
            'Bisection on Vc; residual = f(Vc) - f_target',
            'Bracket: ' + formatHz(solve.range && solve.range.fMin) + ' to ' +
              formatHz(solve.range && solve.range.fMax) + '; tolerance = ' +
              (solve.tolerance !== undefined ? solve.tolerance.toExponential(4) + ' Hz' : '-'),
            (solve.converged ? 'Converged' : 'Not converged') + ' in ' + solve.iterations + ' iterations; residual = ' +
              (finite(solve.residual) ? solve.residual.toExponential(4) + ' Hz' : '-'),
            '', solve.reason || 'Numerical inversion of the complete VCO equation; no linear approximation is used.');
        }
      }
    }

    /* ----- DC offset ----- */
    var offCfg = cfg.offset;
    var offsetResult = {
      requestedOffset: input.dcOffset,
      requiredDacVoltage: null,
      actualOutputOffset: null,
      offsetError: null,
      dac: null,
      outputMin: null,
      outputMax: null,
      peakAmplitude: null,
      clipping: false,
      requiredDacVoltageOutsideRange: false
    };

    if (!(offCfg.analogGain !== 0)) {
      addError(report, 'DC Offset', 'Offset analog gain cannot be zero.', 'offset_gain');
    }
    if (!(offCfg.dacMin < offCfg.dacMax) || !(offCfg.outMin < offCfg.outMax)) {
      addError(report, 'DC Offset', 'Offset DAC and output ranges must be increasing.', 'offset_range');
    }

    if (finite(input.dcOffset)) {
      if (input.dcOffset < offCfg.outMin - EPS || input.dcOffset > offCfg.outMax + EPS) {
        addError(report, 'DC Offset',
          'Requested DC offset ' + input.dcOffset.toFixed(6) + ' V is outside the configured output offset range (' +
          offCfg.outMin.toFixed(4) + ' V to ' + offCfg.outMax.toFixed(4) + ' V).',
          'offset_range');
      }

      if (offCfg.analogGain !== 0) {
        var base = (input.dcOffset - offCfg.analogOffset - offCfg.calibration) / offCfg.analogGain;
        var requiredDac = offCfg.invert
          ? (offCfg.dacMin + offCfg.dacMax - base)
          : base;
        offsetResult.requiredDacVoltage = requiredDac;

        if (requiredDac < offCfg.dacMin - EPS || requiredDac > offCfg.dacMax + EPS) {
          offsetResult.requiredDacVoltageOutsideRange = true;
          addError(report, 'DC Offset',
            'Required offset DAC voltage ' + requiredDac.toFixed(6) + ' V is outside the configured mapping range (' +
            offCfg.dacMin.toFixed(4) + ' V to ' + offCfg.dacMax.toFixed(4) + ' V).',
            'offset_dac_mapping');
        }

        var offElec = FUNGEN.dac.voltageToCode(requiredDac, cfg.dacs.offset);
        offsetResult.dac = makeDacPanel('offset', cfg, cfg.dacs.offset, offElec);
        report.dacSummary.offset = offsetResult.dac;
        if (offElec.error) addError(report, 'DC Offset', offElec.error, 'offset_dac_saturation');

        var actualOffset = offsetMapVoltage(offElec.actualVoltage, offCfg);
        offsetResult.actualOutputOffset = actualOffset;
        offsetResult.offsetError = actualOffset - input.dcOffset;
        if (actualOffset < offCfg.outMin - EPS || actualOffset > offCfg.outMax + EPS) {
          addError(report, 'DC Offset',
            'Actual output offset after quantization (' + actualOffset.toFixed(6) +
            ' V) is outside the configured output offset range.',
            'offset_actual_range');
        }

        addDetail(report, 'DC Offset', 'Offset voltage mapping',
          'Vout = analogOffset + calibration + analogGain·(invert ? DACmin+DACmax−Vdac : Vdac)',
          'Vout = ' + offCfg.analogOffset.toFixed(6) + ' + ' + offCfg.calibration.toFixed(6) + ' + ' +
            offCfg.analogGain.toFixed(6) + '·' + (offCfg.invert ? '(' + offCfg.dacMin.toFixed(4) + '+' +
              offCfg.dacMax.toFixed(4) + '−' + requiredDac.toFixed(6) + ')' : requiredDac.toFixed(6)),
          finite(actualOffset) ? actualOffset.toFixed(8) : '—', 'V');
        addDetail(report, 'DC Offset', 'Offset DAC quantization',
          'D = round(((Vdac − calOffset)/calGain) · 2^N / (Vref · G))',
          'D = round(((' + requiredDac.toFixed(8) + ' − ' + cfg.dacs.offset.calOffset.toFixed(6) + ')/' +
            cfg.dacs.offset.calGain.toFixed(6) + ') · 2^' + cfg.dacs.offset.resolution + ' / (' +
            cfg.dacs.offset.vref.toFixed(6) + ' · ' + cfg.dacs.offset.gain + '))',
          offElec.code + '  (' + offElec.hex + ', ' + offElec.binary + ')', '', 'Code is clamped only at legal DAC limits.');
        addDetail(report, 'DC Offset', 'Actual output offset after quantization',
          'Apply the same offset mapping to the quantized DAC voltage',
          'Vdac,actual = ' + offElec.actualVoltage.toFixed(8) + ' V',
          finite(actualOffset) ? actualOffset.toFixed(8) : '—', 'V',
          'Offset error = actual − requested = ' + (finite(offsetResult.offsetError) ?
            offsetResult.offsetError.toExponential(6) + ' V' : '—'));
      }
    }

    var outputAmplitude = finite(vcaResult.actualAmplitudeVpp)
      ? vcaResult.actualAmplitudeVpp
      : requestedAmplitude;
    if (finite(outputAmplitude) && finite(offsetResult.actualOutputOffset)) {
      var peak = outputAmplitude / 2;
      offsetResult.peakAmplitude = peak;
      offsetResult.outputMax = offsetResult.actualOutputOffset + peak;
      offsetResult.outputMin = offsetResult.actualOutputOffset - peak;
      offsetResult.clipping = offsetResult.outputMax > general.outputMaxV + EPS ||
        offsetResult.outputMin < general.outputMinV - EPS;
      if (offsetResult.clipping) {
        addError(report, 'DC Offset',
          'Output clipping: waveform reaches ' + offsetResult.outputMax.toFixed(4) + ' V / ' +
          offsetResult.outputMin.toFixed(4) + ' V, outside the configured output limits (' +
          general.outputMinV.toFixed(4) + ' V to ' + general.outputMaxV.toFixed(4) + ' V).',
          'output_clipping');
      }
      addDetail(report, 'DC Offset', 'Combined amplitude and offset validation',
        'Vmax = Voffset + Vpp/2;  Vmin = Voffset − Vpp/2',
        'Vmax = ' + offsetResult.actualOutputOffset.toFixed(8) + ' + ' + peak.toFixed(8) + ';  Vmin = ' +
          offsetResult.actualOutputOffset.toFixed(8) + ' − ' + peak.toFixed(8),
        'Vmax = ' + offsetResult.outputMax.toFixed(8) + ' V, Vmin = ' + offsetResult.outputMin.toFixed(8) + ' V',
        'V', offsetResult.clipping ? 'CLIPPING against configured output limits.' : 'Within configured output limits.');
    }

    /* ----- General / summary ----- */
    var actualFrequency = finite(vcoResult.actualFrequency)
      ? vcoResult.actualFrequency
      : (vcoResult.idealFrequency || null);
    var actualOffset = finite(offsetResult.actualOutputOffset) ? offsetResult.actualOutputOffset : null;
    var actualAmplitude = finite(vcaResult.actualAmplitudeVpp) ? vcaResult.actualAmplitudeVpp : null;

    report.vca = vcaResult;
    vcoResult.controlWindow = vcoWindow;
    report.vco = vcoResult;
    report.offset = offsetResult;

    report.general = {
      configurationName: input.name,
      requestedFrequency: input.frequency,
      signalType: input.signalType,
      requestedAmplitudeVpp: requestedAmplitude,
      requestedOffset: input.dcOffset,
      amplitudeMode: input.amplitudeMode,
      desiredGain: desiredGain,
      vcaModel: vcaModel,
      capMode: input.capMode,
      internalAmplitudeVpp: internalAmp,
      actualFrequency: actualFrequency,
      idealFrequency: vcoResult.idealFrequency,
      actualAmplitudeVpp: actualAmplitude,
      actualOffset: actualOffset,
      outputMax: offsetResult.outputMax,
      outputMin: offsetResult.outputMin,
      selectedCapacitor: selectedCap ? selectedCap.label : null,
      selectedCapIndex: selectedCap ? selectedCap.index : null,
      selectedCapMux: selectedCap ? selectedCap.mux.binary : null,
      selectedSignalMux: signalMux.binary,
      selectedSignalMuxIndex: signalMux.index,
      dacCodes: {
        vca: vcaResult.dac ? vcaResult.dac.code : null,
        vco: vcoResult.dac ? vcoResult.dac.code : null,
        offset: offsetResult.dac ? offsetResult.dac.code : null
      }
    };

    if (!finite(input.frequency) || !(input.frequency > 0)) {
      addDetail(report, 'General', 'Frequency validation',
        'f > 0 and f_min ≤ f ≤ f_max', 'Requested: ' + String(input.frequency),
        'Invalid', 'Hz', 'Calculation cannot proceed to capacitor selection.');
    }

    report.valid = report.errors.length === 0;
    report.status = report.valid ? (report.warnings.length ? 'warning' : 'valid') : 'invalid';
    return report;
  }

  FUNGEN.calculations = {
    calculateConfiguration: calculateConfiguration,
    offsetMapVoltage: offsetMapVoltage,
    formatHz: formatHz
  };
})(typeof window !== 'undefined' ? window : globalThis);
