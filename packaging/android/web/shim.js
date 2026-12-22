/*
 * Pianalytics in one page: the Android app's bridge between the web app and the Python server.
 *
 * Loaded before the app (a classic script, so it runs first). It starts Python (Pyodide) with the server
 * package, then answers the app's fetch('/api/...') calls and its /ws/play WebSocket by calling the FastAPI
 * app directly (pianalytics.embedded). Requests made while Python is still starting wait for it.
 *
 * The database lives in /data, kept in IndexedDB: it is saved after every change and when the app goes to
 * the background. USB MIDI comes from the Android shell (window.PianalyticsAndroid), which calls
 * window.__pianalyticsMidi(status, data1, data2, heard) for each message. The sound comes first: the page's audio
 * thread gets the note (window.__pianalyticsLive, see web/src/audio/live.ts) before Python does, unless the shell has
 * already sent it there itself (heard).
 */
(function () {
  'use strict';
  var PYODIDE = new URL('/pyodide/', location.href).href; // absolute: Pyodide resolves package files against it
  var PACKAGES = ['pydantic', 'starlette', 'anyio', 'sniffio', 'idna', 'typing-extensions', 'annotated-types', 'typing-inspection', 'annotated-doc', 'packaging'];
  var realFetch = window.fetch.bind(window);
  var RealWebSocket = window.WebSocket;
  var py = null;
  var pyodide = null;

  // -- the start-up screen --------------------------------------------------------------------------------
  var splash = document.createElement('div');
  splash.id = 'pianalytics-boot';
  splash.setAttribute('role', 'status');
  splash.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;' +
    'background:#0f1115;color:#f2ede4;font:15px/1.4 system-ui,sans-serif;transition:opacity .3s';
  splash.innerHTML =
    '<div style="font:600 30px/1 Georgia,serif;letter-spacing:.01em"><span style="color:#c9a24b">\u2014 </span>Pianalytics</div>' +
    '<div id="pianalytics-boot-text" style="color:rgba(242,237,228,.6)">Starting\u2026</div>';
  function say(text) {
    var el = document.getElementById('pianalytics-boot-text');
    if (el) el.textContent = text;
  }
  function showSplash() {
    if (!splash.isConnected) document.body.appendChild(splash);
  }
  if (document.body) showSplash();
  else document.addEventListener('DOMContentLoaded', showSplash);

  // -- saving the data folder -----------------------------------------------------------------------------
  var saveTimer = 0;
  var saving = Promise.resolve();
  function syncfs(populate) {
    return new Promise(function (resolve, reject) {
      pyodide.FS.syncfs(populate, function (err) {
        if (err) reject(err);
        else resolve();
      });
    });
  }
  function saveSoon() {
    if (!pyodide) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      saving = saving.then(function () {
        return syncfs(false).catch(function (e) {
          console.error('Pianalytics: saving failed', e);
        });
      });
    }, 250);
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden' && pyodide) {
      clearTimeout(saveTimer);
      saving = saving.then(function () {
        return syncfs(false).catch(function () {});
      });
    }
  });

  // -- start Python ---------------------------------------------------------------------------------------
  async function boot() {
    var started = performance.now();
    say('Starting Python\u2026');
    var mod = await import(PYODIDE + 'pyodide.mjs');
    pyodide = await mod.loadPyodide({ indexURL: PYODIDE, packageBaseUrl: PYODIDE, fullStdLib: false });
    say('Loading the tutor\u2026');
    await pyodide.loadPackage(PACKAGES, { messageCallback: function () {} });
    var site = pyodide.runPython("import sys; f'/lib/python{sys.version_info[0]}.{sys.version_info[1]}/site-packages'");
    var zip = await (await realFetch(PYODIDE + 'site.zip')).arrayBuffer();
    pyodide.unpackArchive(zip, 'zip', { extractDir: site });
    pyodide.FS.mkdirTree('/data');
    pyodide.FS.mount(pyodide.FS.filesystems.IDBFS, {}, '/data');
    await syncfs(true);
    say('Opening your pieces\u2026');
    py = pyodide.pyimport('pianalytics.embedded');
    py.boot('/data');
    await syncfs(false);
    window.__pianalyticsMidi = function (status, data1, data2, heard) {
      if (!heard && window.__pianalyticsLive) window.__pianalyticsLive(status, data1, data2);
      py.midi_message(status, data1, data2);
    };
    console.info('Pianalytics: Python ready in ' + Math.round(performance.now() - started) + ' ms');
    splash.style.opacity = '0';
    setTimeout(function () {
      splash.remove();
    }, 350);
  }
  var ready = boot();
  ready.catch(function (e) {
    console.error('Pianalytics: start-up failed', e);
    say('Pianalytics could not start: ' + (e && e.message ? e.message : e));
  });
  window.__pianalyticsReady = ready;

  // -- fetch ----------------------------------------------------------------------------------------------
  function isApi(url) {
    return url.origin === location.origin && url.pathname.indexOf('/api/') === 0;
  }
  window.fetch = async function (input, init) {
    var req = new Request(input, init);
    var url = new URL(req.url);
    if (!isApi(url)) return realFetch(input, init);
    await ready;
    var body = req.method === 'GET' || req.method === 'HEAD' ? new Uint8Array(0) : new Uint8Array(await req.arrayBuffer());
    var headers = [];
    req.headers.forEach(function (v, k) {
      headers.push([k, v]);
    });
    var res = await py.http(req.method, url.pathname, url.search.replace(/^\?/, ''), headers, body);
    var out = res.toJs({ create_proxies: false });
    res.destroy();
    var status = out[0];
    var data = out[2];
    if (req.method !== 'GET' && req.method !== 'HEAD') saveSoon();
    return new Response(status === 204 || status === 304 ? null : data, { status: status, headers: out[1] });
  };

  // -- the play WebSocket ---------------------------------------------------------------------------------
  function PageSocket(url, protocols) {
    var u = new URL(url, location.href);
    if (u.host !== location.host || u.pathname.indexOf('/ws/') !== 0) return new RealWebSocket(url, protocols);
    var self = this;
    this.url = u.href;
    this.readyState = 0;
    this.protocol = '';
    this.extensions = '';
    this.binaryType = 'blob';
    this.bufferedAmount = 0;
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    this._listeners = {};
    this._sock = null;
    function fire(type, ev) {
      ev.type = type;
      ev.target = self;
      var h = self['on' + type];
      if (h) h.call(self, ev);
      (self._listeners[type] || []).slice().forEach(function (f) {
        f.call(self, ev);
      });
    }
    ready.then(
      function () {
        if (self.readyState !== 0) return;
        self._sock = py.open_socket(u.pathname, u.search.replace(/^\?/, ''), function (kind, data) {
          setTimeout(function () {
            if (kind === 'open') {
              self.readyState = 1;
              fire('open', {});
            } else if (kind === 'message') {
              if (self.readyState !== 1) return;
              if (data.indexOf('"type": "result"') >= 0 || data.indexOf('"type":"result"') >= 0) saveSoon();
              fire('message', { data: data });
            } else if (kind === 'close') {
              if (self.readyState === 3) return;
              self.readyState = 3;
              if (self._sock) {
                self._sock.destroy();
                self._sock = null;
              }
              fire('close', { code: data || 1000, reason: '', wasClean: true });
            }
          }, 0);
        });
      },
      function () {
        self.readyState = 3;
        fire('error', {});
        fire('close', { code: 1006, reason: 'Python did not start', wasClean: false });
      },
    );
  }
  PageSocket.CONNECTING = 0;
  PageSocket.OPEN = 1;
  PageSocket.CLOSING = 2;
  PageSocket.CLOSED = 3;
  PageSocket.prototype.CONNECTING = 0;
  PageSocket.prototype.OPEN = 1;
  PageSocket.prototype.CLOSING = 2;
  PageSocket.prototype.CLOSED = 3;
  PageSocket.prototype.send = function (data) {
    if (this.readyState !== 1) throw new DOMException('the socket is not open', 'InvalidStateError');
    this._sock.send(String(data));
  };
  PageSocket.prototype.close = function (code) {
    if (this.readyState >= 2) return;
    if (this.readyState === 0) {
      this.readyState = 3;
      return;
    }
    this.readyState = 2;
    this._sock.close(code || 1000);
  };
  PageSocket.prototype.addEventListener = function (type, f) {
    (this._listeners[type] = this._listeners[type] || []).push(f);
  };
  PageSocket.prototype.removeEventListener = function (type, f) {
    this._listeners[type] = (this._listeners[type] || []).filter(function (g) {
      return g !== f;
    });
  };
  window.WebSocket = PageSocket;
})();
