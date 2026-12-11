/*
 * FUNGEN Live Control
 * - Pure protocol parser/formatter/adapter (testable in Node)
 * - Browser Web Serial controller (only when navigator.serial exists)
 *
 * Protocol: FunGen-Serial v1 (ASCII, 115200 8-N-1, newline-terminated)
 */
(function (global) {
  'use strict';

  var FUNGEN = global.FUNGEN = global.FUNGEN || {};
  var PROTOCOL = 'FunGen-Serial v1';
  var PROTOCOL_VERSION = '1.0';
  var BAUD_RATE = 115200;

  var BUTTON_NAMES = ['RESET', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'SELECT'];
  var BUTTON_MASK = { RESET: 1, UP: 2, DOWN: 4, LEFT: 8, RIGHT: 16, SELECT: 32 };

  // Firmware waveform mux U8 mapping (source of truth: firmware/README)
  var FIRMWARE_WAVE = {
    TRIANGLE: 0,
    SQUARE: 1,
    SINE: 2
  };
  var TYPE_TO_FIRMWARE_WAVE = {
    triangle: 0,
    square: 1,
    sine: 2
  };
  var FIRMWARE_WAVE_TO_TYPE = {
    0: 'triangle',
    1: 'square',
    2: 'sine'
  };

  // Firmware capacitor mux U5 mapping (indices 0-6 match calculator)
  var CAP_CHANNELS = [
    { index: 0, label: '1 uF', value: 1e-6 },
    { index: 1, label: '100 nF', value: 100e-9 },
    { index: 2, label: '50 nF', value: 50e-9 },
    { index: 3, label: '10 nF', value: 10e-9 },
    { index: 4, label: '1 nF', value: 1e-9 },
    { index: 5, label: '50 pF', value: 50e-12 },
    { index: 6, label: '500 pF', value: 500e-12 }
  ];

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function isFiniteNum(value) {
    return typeof value === 'number' && isFinite(value);
  }

  function toInt(value) {
    if (typeof value === 'number') return Number.isInteger(value) ? value : NaN;
    if (typeof value !== 'string' || !/^-?\d+$/.test(value.trim())) return NaN;
    var n = Number(value);
    return Number.isInteger(n) ? n : NaN;
  }

  function normalizeLine(line) {
    return String(line || '').replace(/\r$/, '').trim();
  }

  function parseHelloLike(prefix, line) {
    var parts = line.split(',');
    if (parts.length !== 4 || parts[0] !== prefix || parts[1] !== 'FUNGEN') return null;
    var adcPart = parts[3];
    if (adcPart !== 'ADC=0' && adcPart !== 'ADC=1') return null;
    return {
      type: prefix.toLowerCase(),
      raw: line,
      protocol: parts[1],
      version: parts[2],
      adcEnabled: adcPart === 'ADC=1'
    };
  }

  function parseState(line) {
    var parts = line.split(',');
    if (parts.length !== 10 || parts[0] !== 'STATE') return null;
    var nums = [];
    for (var i = 1; i < parts.length; i++) {
      var n = toInt(parts[i]);
      if (!Number.isInteger(n)) return null;
      nums.push(n);
    }
    var offsetPwm = nums[0];
    var vcaPwm = nums[1];
    var vcoPwm = nums[2];
    var capIndex = nums[3];
    var waveIndex = nums[4];
    var buttonsMask = nums[5];
    var offsetMv = nums[6];
    var vcaMv = nums[7];
    var vcoMv = nums[8];
    if (offsetPwm < 0 || offsetPwm > 255) return null;
    if (vcaPwm < 0 || vcaPwm > 255) return null;
    if (vcoPwm < 0 || vcoPwm > 255) return null;
    if (capIndex < 0 || capIndex > 6) return null;
    if (waveIndex < 0 || waveIndex > 2) return null;
    if (buttonsMask < 0 || buttonsMask > 255) return null;
    function validMv(v) { return v === -1 || (v >= 0 && v <= 32767); }
    if (!validMv(offsetMv) || !validMv(vcaMv) || !validMv(vcoMv)) return null;
    return {
      type: 'state',
      raw: line,
      offsetPwm: offsetPwm,
      vcaPwm: vcaPwm,
      vcoPwm: vcoPwm,
      capIndex: capIndex,
      waveIndex: waveIndex,
      buttonsMask: buttonsMask,
      offsetMv: offsetMv,
      vcaMv: vcaMv,
      vcoMv: vcoMv,
      adcAvailable: { offset: offsetMv !== -1, vca: vcaMv !== -1, vco: vcoMv !== -1 }
    };
  }

  function parseButtonEvent(line) {
    var parts = line.split(',');
    if (parts.length !== 4 || parts[0] !== 'EVENT' || parts[1] !== 'BUTTON') return null;
    var name = parts[2];
    if (BUTTON_NAMES.indexOf(name) === -1) return null;
    if (parts[3] !== '0' && parts[3] !== '1') return null;
    return { type: 'button_event', raw: line, name: name, pressed: parts[3] === '1' };
  }

  function parseOk(line) {
    var parts = line.split(',');
    if (parts.length < 2 || parts[0] !== 'OK') return null;
    var msg = { type: 'ok', raw: line, command: parts[1], parts: parts.slice(1) };
    if (parts[1] === 'RESET' && parts.length === 2) return msg;
    if (parts[1] === 'SET' && parts[2] === 'ALL' && parts.length === 6) {
      var o = toInt(parts[3]), a = toInt(parts[4]), v = toInt(parts[5]);
      if ([o, a, v].some(function (n) { return !Number.isInteger(n) || n < 0 || n > 255; })) return null;
      msg.subcommand = 'ALL'; msg.offsetPwm = o; msg.vcaPwm = a; msg.vcoPwm = v; return msg;
    }
    if (parts[1] === 'SET' && (parts[2] === 'OFFSET' || parts[2] === 'VCA' || parts[2] === 'VCO') && parts.length === 4) {
      var p = toInt(parts[3]);
      if (!Number.isInteger(p) || p < 0 || p > 255) return null;
      msg.subcommand = parts[2]; msg.pwm = p; return msg;
    }
    if (parts[1] === 'MUX' && parts[2] === 'CAP' && parts.length === 4) {
      var ci = toInt(parts[3]);
      if (!Number.isInteger(ci) || ci < 0 || ci > 6) return null;
      msg.subcommand = 'CAP'; msg.index = ci; return msg;
    }
    if (parts[1] === 'MUX' && parts[2] === 'WAVE' && parts.length === 4) {
      var wi = toInt(parts[3]);
      if (!Number.isInteger(wi) || wi < 0 || wi > 2) return null;
      msg.subcommand = 'WAVE'; msg.index = wi; return msg;
    }
    msg.unknown = true;
    return msg;
  }

  function parseErr(line) {
    var parts = line.split(',');
    if (parts.length < 2 || parts[0] !== 'ERR') return null;
    return { type: 'err', raw: line, reason: parts.slice(1).join(',') };
  }

  function parseLine(line) {
    var clean = normalizeLine(line);
    if (!clean) return null;
    var ready = parseHelloLike('READY', clean);
    if (ready) { ready.type = 'ready'; return ready; }
    var hello = parseHelloLike('HELLO', clean);
    if (hello) return hello;
    if (clean === 'PONG') return { type: 'pong', raw: clean };
    var state = parseState(clean);
    if (state) return state;
    var ok = parseOk(clean);
    if (ok) return ok;
    var err = parseErr(clean);
    if (err) return err;
    var evt = parseButtonEvent(clean);
    if (evt) return evt;
    return { type: 'unknown', raw: clean };
  }

  function createLineBuffer() { return { carry: '' }; }
  function pushChunk(buffer, chunk) {
    var text = buffer.carry + String(chunk || '');
    var lines = text.split(/\r?\n/);
    buffer.carry = lines.pop();
    var messages = [];
    for (var i = 0; i < lines.length; i++) {
      var parsed = parseLine(lines[i]);
      if (parsed) messages.push(parsed);
    }
    return messages;
  }
  function flushBuffer(buffer) {
    if (!buffer.carry) return [];
    var parsed = parseLine(buffer.carry);
    buffer.carry = '';
    return parsed ? [parsed] : [];
  }

  function assertPwm(value, label) {
    var n = toInt(value);
    if (!Number.isInteger(n) || n < 0 || n > 255) throw new Error('PWM out of range for ' + label + ': ' + value);
    return n;
  }
  function assertCapIndex(value) {
    var n = toInt(value);
    if (!Number.isInteger(n) || n < 0 || n > 6) throw new Error('Capacitor mux index out of range: ' + value);
    return n;
  }
  function assertWaveIndex(value) {
    var n = toInt(value);
    if (!Number.isInteger(n) || n < 0 || n > 2) throw new Error('Waveform mux index out of range: ' + value);
    return n;
  }

  function formatCommand(name, a, b, c) {
    switch (name) {
      case 'HELLO?': return 'HELLO?\n';
      case 'GET': return 'GET\n';
      case 'PING': return 'PING\n';
      case 'RESET': return 'RESET\n';
      case 'SET_ALL':
        return 'SET,ALL,' + assertPwm(a, 'offset') + ',' + assertPwm(b, 'vca') + ',' + assertPwm(c, 'vco') + '\n';
      case 'SET_OFFSET': return 'SET,OFFSET,' + assertPwm(a, 'offset') + '\n';
      case 'SET_VCA': return 'SET,VCA,' + assertPwm(a, 'vca') + '\n';
      case 'SET_VCO': return 'SET,VCO,' + assertPwm(a, 'vco') + '\n';
      case 'MUX_CAP': return 'MUX,CAP,' + assertCapIndex(a) + '\n';
      case 'MUX_WAVE': return 'MUX,WAVE,' + assertWaveIndex(a) + '\n';
      default:
        throw new Error('Unknown command: ' + name);
    }
  }

  function voltageToPwm(voltage, vMin, vMax) {
    var min = isFiniteNum(vMin) ? vMin : 0;
    var max = isFiniteNum(vMax) ? vMax : 5;
    if (!(max > min)) return { valid: false, pwm: null, reason: 'Invalid voltage range.' };
    if (!isFiniteNum(voltage)) return { valid: false, pwm: null, reason: 'Voltage is not a finite number.' };
    var clamped = clamp(voltage, min, max);
    var pwm = clamp(Math.round(((clamped - min) / (max - min)) * 255), 0, 255);
    var outOfRange = voltage < min - 1e-9 || voltage > max + 1e-9;
    return {
      valid: !outOfRange,
      pwm: pwm,
      unclampedPwm: Math.round(((voltage - min) / (max - min)) * 255),
      voltage: voltage,
      clampedVoltage: clamped,
      min: min,
      max: max,
      outOfRange: outOfRange,
      reason: outOfRange ? 'Voltage ' + voltage.toFixed(6) + ' V is outside PWM range ' + min + '-' + max + ' V.' : null
    };
  }

  function signalTypeToFirmwareWave(type) {
    var key = String(type || '').toLowerCase();
    if (Object.prototype.hasOwnProperty.call(TYPE_TO_FIRMWARE_WAVE, key)) return TYPE_TO_FIRMWARE_WAVE[key];
    return null;
  }
  function firmwareWaveToSignalType(index) {
    var n = toInt(index);
    if (n === null || !Object.prototype.hasOwnProperty.call(FIRMWARE_WAVE_TO_TYPE, n)) return null;
    return FIRMWARE_WAVE_TO_TYPE[n];
  }

  function decodeButtons(mask) {
    var m = Number(mask) || 0;
    var out = {};
    for (var i = 0; i < BUTTON_NAMES.length; i++) {
      var name = BUTTON_NAMES[i];
      out[name] = (m & BUTTON_MASK[name]) !== 0;
    }
    return out;
  }
  function encodeButtons(state) {
    var mask = 0;
    for (var i = 0; i < BUTTON_NAMES.length; i++) {
      var name = BUTTON_NAMES[i];
      if (state && state[name]) mask |= BUTTON_MASK[name];
    }
    return mask;
  }

  function getDacTargetVoltage(report, channel) {
    if (!report) return { valid: false, voltage: NaN, reason: 'No calculator report.' };
    if (channel === 'offset') {
      if (report.offset && report.offset.dac && isFiniteNum(report.offset.dac.requiredVoltage)) {
        return { valid: true, voltage: report.offset.dac.requiredVoltage, source: 'offset.dac.requiredVoltage' };
      }
      if (report.offset && isFiniteNum(report.offset.requiredDacVoltage)) {
        return { valid: true, voltage: report.offset.requiredDacVoltage, source: 'offset.requiredDacVoltage' };
      }
      return { valid: false, voltage: NaN, reason: 'Offset DAC target voltage not available.' };
    }
    var block = report[channel];
    if (block && block.dac && isFiniteNum(block.dac.requiredVoltage)) {
      return { valid: true, voltage: block.dac.requiredVoltage, source: channel + '.dac.requiredVoltage' };
    }
    return { valid: false, voltage: NaN, reason: channel.toUpperCase() + ' DAC target voltage not available.' };
  }

  function reportToHardwareTargets(report, config) {
    // Uses existing calculator report as single source of truth. No math duplication.
    var cfg = config || (report && report.configSnapshot) || (FUNGEN.config && FUNGEN.config.defaults());
    var dacVco = cfg && cfg.dacs && cfg.dacs.vco ? cfg.dacs.vco : { vmin: 0, vmax: 5 };
    var dacVca = cfg && cfg.dacs && cfg.dacs.vca ? cfg.dacs.vca : { vmin: 0, vmax: 5 };
    var dacOff = cfg && cfg.dacs && cfg.dacs.offset ? cfg.dacs.offset : { vmin: 0, vmax: 5 };

    var vcoV = getDacTargetVoltage(report, 'vco');
    var vcaV = getDacTargetVoltage(report, 'vca');
    var offV = getDacTargetVoltage(report, 'offset');

    var vcoPwm = vcoV.valid ? voltageToPwm(vcoV.voltage, dacVco.vmin, dacVco.vmax) : { valid: false, pwm: null, reason: vcoV.reason };
    var vcaPwm = vcaV.valid ? voltageToPwm(vcaV.voltage, dacVca.vmin, dacVca.vmax) : { valid: false, pwm: null, reason: vcaV.reason };
    var offPwm = offV.valid ? voltageToPwm(offV.voltage, dacOff.vmin, dacOff.vmax) : { valid: false, pwm: null, reason: offV.reason };

    var capIndex = null;
    var capReason = null;
    if (report && report.capacitor && report.capacitor.selected && isFiniteNum(report.capacitor.selected.index)) {
      capIndex = Number(report.capacitor.selected.index);
      if (capIndex < 0 || capIndex > 6) capReason = 'Selected capacitor index ' + capIndex + ' is not supported by firmware (valid 0-6).';
    } else {
      capReason = 'No capacitor selected by calculator.';
    }

    var signalType = report && report.signalMux ? report.signalMux.type : (report && report.input ? report.input.signalType : null);
    var waveIndex = signalTypeToFirmwareWave(signalType);
    var waveReason = waveIndex === null ? 'Unknown signal type for firmware waveform mux: ' + signalType : null;

    var errors = [];
    if (!offPwm.valid) errors.push('OFFSET: ' + (offPwm.reason || 'invalid'));
    if (!vcaPwm.valid) errors.push('VCA: ' + (vcaPwm.reason || 'invalid'));
    if (!vcoPwm.valid) errors.push('VCO: ' + (vcoPwm.reason || 'invalid'));
    if (capIndex === null || capIndex < 0 || capIndex > 6) errors.push('CAP: ' + (capReason || 'invalid'));
    if (waveIndex === null) errors.push('WAVE: ' + (waveReason || 'invalid'));
    if (report && report.valid === false) errors.push('Calculator report is not valid.');

    return {
      valid: errors.length === 0,
      errors: errors,
      offset: { voltage: offV.voltage, pwm: offPwm.pwm, min: dacOff.vmin, max: dacOff.vmax, valid: offPwm.valid, reason: offPwm.reason, source: offV.source },
      vca: { voltage: vcaV.voltage, pwm: vcaPwm.pwm, min: dacVca.vmin, max: dacVca.vmax, valid: vcaPwm.valid, reason: vcaPwm.reason, source: vcaV.source },
      vco: { voltage: vcoV.voltage, pwm: vcoPwm.pwm, min: dacVco.vmin, max: dacVco.vmax, valid: vcoPwm.valid, reason: vcoPwm.reason, source: vcoV.source },
      capIndex: capIndex,
      capValid: capIndex !== null && capIndex >= 0 && capIndex <= 6,
      capReason: capReason,
      waveIndex: waveIndex,
      waveType: signalType,
      waveValid: waveIndex !== null,
      waveReason: waveReason
    };
  }

  function describeCapIndex(index) {
    var n = toInt(index);
    for (var i = 0; i < CAP_CHANNELS.length; i++) if (CAP_CHANNELS[i].index === n) return CAP_CHANNELS[i];
    return null;
  }
  function describeWaveIndex(index) {
    var n = toInt(index);
    if (n === null || !Object.prototype.hasOwnProperty.call(FIRMWARE_WAVE_TO_TYPE, n)) return null;
    return { index: n, type: FIRMWARE_WAVE_TO_TYPE[n], label: FIRMWARE_WAVE_TO_TYPE[n].charAt(0).toUpperCase() + FIRMWARE_WAVE_TO_TYPE[n].slice(1) };
  }
  function pwmToPercent(pwm) {
    var n = Number(pwm);
    if (!isFiniteNum(n)) return null;
    return (clamp(n, 0, 255) / 255) * 100;
  }
  function pwmToVoltage(pwm, vMin, vMax) {
    var min = isFiniteNum(vMin) ? vMin : 0;
    var max = isFiniteNum(vMax) ? vMax : 5;
    var n = Number(pwm);
    if (!isFiniteNum(n)) return null;
    return min + (clamp(n, 0, 255) / 255) * (max - min);
  }

  // --------------------------- Browser serial controller ---------------------------
  function createSerialController(options) {
    var opts = options || {};
    var onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : function () {};
    var onMessage = typeof opts.onMessage === 'function' ? opts.onMessage : function () {};
    var onError = typeof opts.onError === 'function' ? opts.onError : function () {};
    var onLog = typeof opts.onLog === 'function' ? opts.onLog : function () {};
    var now = opts.now || function () { return Date.now(); };

    var port = null;
    var reader = null;
    var writer = null;
    var readLoopPromise = null;
    var disconnecting = false;
    var commandQueue = Promise.resolve();
    var state = { status: 'disconnected', portInfo: null, protocolVersion: null, adcEnabled: null, lastMessageAt: null, lastState: null, lastError: null };

    function setStatus(status, patch) {
      state.status = status;
      if (patch && typeof patch === 'object') Object.keys(patch).forEach(function (k) { state[k] = patch[k]; });
      onStatus(getState());
    }
    function getState() { return JSON.parse(JSON.stringify(state)); }
    function log(direction, text, meta) { onLog({ ts: now(), direction: direction, text: String(text || ''), meta: meta || null }); }
    function fail(err) { var message = err && err.message ? err.message : String(err); state.lastError = message; onError(message); return message; }
    function ensureSupported() { if (!global.navigator || !global.navigator.serial) throw new Error('Web Serial API is not available in this browser. Use Chrome or Edge on desktop.'); }
    function safePortInfo(p) {
      try { if (!p || typeof p.getInfo !== 'function') return null; var info = p.getInfo() || {}; return { usbVendorId: info.usbVendorId || null, usbProductId: info.usbProductId || null }; } catch (e) { return null; }
    }
    async function requestPort() { ensureSupported(); port = await global.navigator.serial.requestPort(); state.portInfo = safePortInfo(port); setStatus(state.status, { portInfo: state.portInfo }); return state.portInfo; }
    function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

    var waiters = [];
    function waitForMessage(predicate, timeoutMs) {
      return new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          waiters = waiters.filter(function (w) { return w !== waiter; });
          reject(new Error('Timeout waiting for device response.'));
        }, timeoutMs || 2000);
        var waiter = { predicate: predicate, resolve: function (msg) { clearTimeout(timer); resolve(msg); }, reject: function (err) { clearTimeout(timer); reject(err); } };
        waiters.push(waiter);
      });
    }
    function handleMessage(msg) {
      state.lastMessageAt = now();
      if (msg.type === 'state') state.lastState = msg;
      if (msg.type === 'hello' || msg.type === 'ready') { state.protocolVersion = msg.version; state.adcEnabled = !!msg.adcEnabled; }
      var matched = [];
      waiters = waiters.filter(function (w) { try { if (w.predicate(msg)) { matched.push(w); return false; } } catch (e) {} return true; });
      for (var i = 0; i < matched.length; i++) matched[i].resolve(msg);
      log('rx', msg.raw, { type: msg.type });
      onMessage(msg, getState());
    }
    function startReadLoop() {
      var buffer = createLineBuffer();
      readLoopPromise = (async function () {
        try {
          while (true) {
            var result = await reader.read();
            if (result.done) break;
            if (result.value) {
              var msgs = pushChunk(buffer, result.value);
              for (var i = 0; i < msgs.length; i++) handleMessage(msgs[i]);
            }
          }
          var tail = flushBuffer(buffer);
          for (var j = 0; j < tail.length; j++) handleMessage(tail[j]);
        } catch (err) {
          if (!disconnecting) { fail(err); setStatus('error', { lastError: err && err.message ? err.message : String(err) }); }
        } finally {
          if (!disconnecting && state.status === 'connected') setStatus('error', { lastError: 'Serial connection closed.' });
        }
      })();
    }
    async function writeRaw(text) {
      if (!writer) throw new Error('Serial writer is not available.');
      log('tx', String(text).replace(/\n$/, ''));
      await writer.write(text);
    }
    async function sendCommand(commandText, options2) {
      var opts2 = options2 || {};
      var timeoutMs = opts2.timeoutMs || 2000;
      var expect = opts2.expect || function (msg) { return msg.type === 'ok' || msg.type === 'err'; };
      var run = commandQueue.then(async function () {
        await writeRaw(commandText);
        var msg = await waitForMessage(function (m) { return expect(m) || m.type === 'err'; }, timeoutMs);
        if (msg.type === 'err') throw new Error('Device error: ' + msg.reason);
        return msg;
      });
      commandQueue = run.catch(function () {});
      return run;
    }
    async function sendAndWait(text, predicate, timeoutMs) {
      var run = commandQueue.then(async function () { await writeRaw(text); return await waitForMessage(predicate, timeoutMs); });
      commandQueue = run.catch(function () {});
      return run;
    }

    async function connect(existingPort) {
      ensureSupported();
      if (state.status === 'connected' || state.status === 'connecting') throw new Error('Serial port is already connected.');
      disconnecting = false;
      setStatus('connecting', { lastError: null, protocolVersion: null, adcEnabled: null, lastState: null });
      try {
        if (existingPort) port = existingPort;
        if (!port) throw new Error('No serial port selected.');
        state.portInfo = safePortInfo(port);
        await port.open({ baudRate: BAUD_RATE, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
        log('sys', 'Port opened at 115200 8-N-1');
        var decoder = new global.TextDecoderStream();
        var inputDone = port.readable.pipeTo(decoder.writable).catch(function (e) { if (!disconnecting) fail(e); });
        var encoder = new global.TextEncoderStream();
        var outputDone = encoder.readable.pipeTo(port.writable).catch(function (e) { if (!disconnecting) fail(e); });
        reader = decoder.readable.getReader();
        writer = encoder.writable.getWriter();
        startReadLoop();
        await sleep(1600); // allow Nano USB-serial reset/startup
        var hello = await sendAndWait('HELLO?\n', function (msg) { return msg.type === 'hello' || msg.type === 'ready'; }, 2500);
        if (!hello) throw new Error('Handshake timeout: no HELLO/READY response from device.');
        if (hello.version !== PROTOCOL_VERSION) throw new Error('Unsupported protocol version: ' + hello.version + ' (expected ' + PROTOCOL_VERSION + ').');
        state.protocolVersion = hello.version;
        state.adcEnabled = !!hello.adcEnabled;
        var gotState = null;
        gotState = await waitForMessage(function (msg) { return msg.type === 'state'; }, 1200).catch(function () { return null; });
        if (!gotState) { await writeRaw('GET\n'); gotState = await waitForMessage(function (msg) { return msg.type === 'state'; }, 2000); }
        if (!gotState) throw new Error('No valid STATE received after handshake.');
        handleMessage(gotState);
        setStatus('connected', { lastError: null, protocolVersion: hello.version, adcEnabled: !!hello.adcEnabled });
        log('sys', 'Handshake OK (FUNGEN ' + hello.version + ', ADC=' + (hello.adcEnabled ? '1' : '0') + ')');
        return getState();
      } catch (err) {
        var message = fail(err);
        try { await disconnectInternal(false); } catch (e) {}
        setStatus('error', { lastError: message });
        throw err;
      }
    }
    async function disconnectInternal(userInitiated) {
      disconnecting = true;
      var pending = waiters.slice();
      waiters = [];
      pending.forEach(function (w) { w.reject(new Error('Disconnected.')); });
      try { if (reader) await reader.cancel(); } catch (e) {}
      try { if (readLoopPromise) await readLoopPromise; } catch (e) {}
      try { if (writer) await writer.close(); } catch (e) {}
      try { if (port) await port.close(); } catch (e) {}
      reader = null; writer = null; readLoopPromise = null; commandQueue = Promise.resolve();
      log('sys', userInitiated ? 'Disconnected by user' : 'Disconnected');
    }
    async function disconnect() { await disconnectInternal(true); setStatus('disconnected', { lastError: null }); }
    async function getPorts() { ensureSupported(); var ports = await global.navigator.serial.getPorts(); return ports.map(safePortInfo); }

    return {
      getState: getState, requestPort: requestPort, getPorts: getPorts, connect: connect, disconnect: disconnect,
      sendCommand: sendCommand, sendRaw: writeRaw, waitForMessage: waitForMessage,
      isSupported: function () { return !!(global.navigator && global.navigator.serial); },
      getPort: function () { return port; }
    };
  }

  FUNGEN.liveControl = {
    PROTOCOL: PROTOCOL, PROTOCOL_VERSION: PROTOCOL_VERSION, BAUD_RATE: BAUD_RATE,
    BUTTON_NAMES: BUTTON_NAMES, BUTTON_MASK: BUTTON_MASK,
    FIRMWARE_WAVE: FIRMWARE_WAVE, TYPE_TO_FIRMWARE_WAVE: TYPE_TO_FIRMWARE_WAVE, FIRMWARE_WAVE_TO_TYPE: FIRMWARE_WAVE_TO_TYPE,
    CAP_CHANNELS: CAP_CHANNELS,
    clamp: clamp, toInt: toInt, normalizeLine: normalizeLine, parseLine: parseLine,
    createLineBuffer: createLineBuffer, pushChunk: pushChunk, flushBuffer: flushBuffer,
    formatCommand: formatCommand, voltageToPwm: voltageToPwm,
    signalTypeToFirmwareWave: signalTypeToFirmwareWave, firmwareWaveToSignalType: firmwareWaveToSignalType,
    decodeButtons: decodeButtons, encodeButtons: encodeButtons,
    getDacTargetVoltage: getDacTargetVoltage, reportToHardwareTargets: reportToHardwareTargets,
    describeCapIndex: describeCapIndex, describeWaveIndex: describeWaveIndex,
    pwmToPercent: pwmToPercent, pwmToVoltage: pwmToVoltage,
    createSerialController: createSerialController
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = FUNGEN.liveControl;
})(typeof window !== 'undefined' ? window : globalThis);

