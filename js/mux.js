/*
 * Capacitor MUX and signal-type MUX helpers.
 *
 * The signal-MUX encoding is intentionally marked as a placeholder because
 * the real circuit encoding has not been supplied. It lives entirely in
 * Settings and is never hard-coded into the calculation engine.
 */
(function (global) {
  'use strict';

  var FUNGEN = global.FUNGEN = global.FUNGEN || {};

  function toBits(value, bits) {
    var text = Math.round(Number(value) || 0).toString(2);
    while (text.length < bits) text = '0' + text;
    if (text.length > bits) text = text.slice(text.length - bits);
    return text;
  }

  function normalizeCode(code, bits) {
    if (typeof code === 'string' && /^[01]+$/.test(code.trim())) {
      var text = code.trim();
      while (text.length < bits) text = '0' + text;
      if (text.length > bits) text = text.slice(text.length - bits);
      return text;
    }
    return toBits(Number(code) || 0, bits);
  }

  function capMux(entry, config) {
    var bits = Number(config.capMux.bits) || 3;
    var index = Number(entry.index);
    return {
      index: index,
      binary: toBits(index, bits),
      bits: bits,
      valid: isFinite(index) && index >= 0 && index < Math.pow(2, bits)
    };
  }

  function signalMux(type, config) {
    var bits = Number(config.signalMux.bits) || 3;
    var map = config.signalMux.mapping[type];
    if (!map) {
      return {
        type: type,
        index: null,
        binary: null,
        bits: bits,
        valid: false,
        error: 'Unknown signal type: ' + type
      };
    }
    var index = Number(map.index);
    var binary = normalizeCode(map.code, bits);
    var codeValue = parseInt(binary, 2);
    return {
      type: type,
      label: type.charAt(0).toUpperCase() + type.slice(1),
      index: index,
      binary: binary,
      codeValue: isFinite(codeValue) ? codeValue : null,
      bits: bits,
      placeholder: !!config.signalMux.placeholder,
      valid: isFinite(index) && index >= 0,
      bitLines: binary.split('').map(function (bit, i) {
        return {
          name: 'MUX_' + (bits - 1 - i),
          value: bit
        };
      })
    };
  }

  function capacitanceLabel(value) {
    var v = Number(value);
    if (!isFinite(v)) return '—';
    if (v >= 1e-3) return (v * 1e3).toFixed(3).replace(/\.?0+$/, '') + ' mF';
    if (v >= 1e-6) return (v * 1e6).toFixed(4).replace(/\.?0+$/, '') + ' µF';
    if (v >= 1e-9) return (v * 1e9).toFixed(4).replace(/\.?0+$/, '') + ' nF';
    if (v >= 1e-12) return (v * 1e12).toFixed(4).replace(/\.?0+$/, '') + ' pF';
    return v.toExponential(3) + ' F';
  }

  FUNGEN.mux = {
    toBits: toBits,
    normalizeCode: normalizeCode,
    capMux: capMux,
    signalMux: signalMux,
    capacitanceLabel: capacitanceLabel
  };
})(typeof window !== 'undefined' ? window : globalThis);
