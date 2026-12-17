/**
 * MoonVM IP Reallocator
 * Repository: https://github.com/DT27/MoonVM-IP-Reallocator
 * Update: 2026-12-17 13:38:27
 *
 * A one-click dynamic IP reallocation tool for MoonVM VPS instances,
 * based on Cloudflare Workers and Workers KV.
 *
 * Features:
 * - Auto-login via /index.php?rp=/login (rememberme=on) with KV session persistence
 * - Automatic CSRF token fetching & NIC MAC address detection
 * - Non-blocking IP reallocation with frontend & background status polling (10s interval)
 * - Read-only dashboard on page load; strict button lock while reallocation is in progress
 * - Concurrency guard (409 Conflict) and persistent Previous IP state via KV + localStorage
 *
 * Required Bindings & Environment Variables:
 * - KV Binding:  MOONVM_KV    (Stores session cookies & last_change_task state)
 * - Variable:    SID          (MoonVM VPS product/service ID)
 * - Secret:      MOONVM_USER  (MoonVM client area login email)
 * - Secret:      MOONVM_PASS  (MoonVM client area login password)
 * - Secret:      API_SECRET   (Auth key passed via ?key=... or x-api-key header)
 * - Optional:    TARGET_MAC   (Explicit NIC MAC address; auto-detected if omitted)
 *
 * Endpoints:
 * - GET  /           Web dashboard (does not trigger IP change on load)
 * - GET  /status     Returns current IP, MAC, and lastTask JSON
 * - GET  /login      Triggers a fresh WHMCS login and updates KV cookies
 * - POST /change-ip  Triggers net-reallocate and starts background polling
 *
 * License: MIT
 */

export default {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      const authKey = url.searchParams.get("key") || request.headers.get("x-api-key");
  
      if (!env.API_SECRET || authKey !== env.API_SECRET) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
  
      // 1. Get current VM status and IP
      if (url.pathname === "/status") {
        const status = await getVmStatus(env);
        return Response.json(status);
      }
  
      // 2. Manual login check
      if (url.pathname === "/login") {
        await autoLogin(env);
        return Response.json({ ok: true, message: "Login successful. Session updated in KV." });
      }
  
      // 3. Trigger IP change ONLY on POST request
      if (url.pathname === "/change-ip" && request.method === "POST") {
        try {
          // Prevent duplicate trigger if an active reallocation is still in progress
          const existingTask = await env.MOONVM_KV.get("last_change_task", { type: "json" });
          if (existingTask?.state === "triggered" && existingTask?.triggeredAt) {
            const elapsedMs = Date.now() - Date.parse(existingTask.triggeredAt);
            if (elapsedMs < 300000) {
              const current = await getVmStatus(env);
              if (!current.ip || current.ip === existingTask.oldIp) {
                return Response.json(
                  {
                    ok: false,
                    error: "IP reallocation is still in progress. Please wait until the new IP is ready.",
                    oldIp: existingTask.oldIp
                  },
                  { status: 409 }
                );
              }
            }
          }
  
          const triggerInfo = await triggerChangeIp(env);
          ctx.waitUntil(pollAndSaveNewIp(env, triggerInfo.oldIp));
  
          return Response.json({
            ok: true,
            message: "IP reallocation triggered. Polling for new IP...",
            ...triggerInfo
          });
        } catch (err) {
          return Response.json({ ok: false, error: err.message }, { status: 500 });
        }
      }
  
      // 4. GET request renders the dashboard without triggering IP change
      return new Response(renderMonitorHtml(authKey), {
        headers: { "content-type": "text/html; charset=utf-8" }
      });
    },
  
    async scheduled(event, env, ctx) {
      ctx.waitUntil(
        triggerChangeIp(env).then((info) => pollAndSaveNewIp(env, info.oldIp))
      );
    }
  };
  
  const BASE_URL = "https://store.moonvm.com";
  const LOGIN_PATH = "/index.php?rp=/login";
  const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36 Edg/151.0.0.0";
  
  /**
   * Render English-only interactive monitor page with persistent Previous IP & state
   */
  function renderMonitorHtml(authKey) {
    const initData = JSON.stringify({ key: authKey });
  
    return `<!DOCTYPE html>
  <html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>MoonVM IP Reallocator</title>
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #e2e8f0; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; padding: 16px; }
      .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 24px; max-width: 480px; width: 100%; box-shadow: 0 10px 25px rgba(0,0,0,0.3); }
      h2 { margin: 0 0 16px; font-size: 20px; color: #f8fafc; }
      .row { display: flex; justify-content: space-between; align-items: center; padding: 12px 0; border-bottom: 1px solid #334155; }
      .row:last-of-type { border-bottom: none; }
      .label { color: #94a3b8; font-size: 14px; }
      .val { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 15px; font-weight: 600; }
      .ip-box { background: #0f172a; border: 1px solid #38bdf8; color: #38bdf8; padding: 6px 12px; border-radius: 6px; cursor: pointer; transition: opacity 0.15s; }
      .ip-box.loading { opacity: 0.55; }
      .badge { padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; }
      .badge-wait { background: #854d0e; color: #fef08a; }
      .badge-ok { background: #166534; color: #bbf7d0; }
      .badge-err { background: #991b1b; color: #fecaca; }
      .actions { margin-top: 20px; display: flex; gap: 10px; }
      button { flex: 1; padding: 10px 16px; border: none; border-radius: 8px; font-size: 14px; font-weight: 600; cursor: pointer; background: #2563eb; color: #fff; transition: background 0.15s, opacity 0.15s, transform 0.08s; display: inline-flex; align-items: center; justify-content: center; gap: 8px; }
      button:hover:not(:disabled) { background: #1d4ed8; }
      button:active:not(:disabled) { transform: scale(0.98); }
      button:disabled { opacity: 0.55; cursor: not-allowed; background: #475569; }
      button.secondary { background: #334155; color: #e2e8f0; }
      button.secondary:hover:not(:disabled) { background: #475569; }
      .spinner { width: 14px; height: 14px; border: 2px solid rgba(255,255,255,0.3); border-top-color: #fff; border-radius: 50%; animation: spin 0.7s linear infinite; display: inline-block; }
      @keyframes spin { to { transform: rotate(360deg); } }
      .log { margin-top: 14px; font-size: 12px; color: #94a3b8; word-break: break-all; min-height: 18px; }
    </style>
  </head>
  <body>
    <div class="card">
      <h2>MoonVM IP Reallocator</h2>
      <div class="row">
        <span class="label">Status</span>
        <span id="statusBadge" class="badge badge-wait">Loading...</span>
      </div>
      <div class="row">
        <span class="label">Previous IP</span>
        <span id="oldIp" class="val">-</span>
      </div>
      <div class="row">
        <span class="label">Current IP (Click to copy)</span>
        <span id="currentIp" class="val ip-box" onclick="copyIp()">Fetching...</span>
      </div>
      <div class="row">
        <span class="label">Polling Progress (10s interval)</span>
        <span id="progress" class="val">Idle</span>
      </div>
      <div class="actions">
        <button id="changeBtn" disabled onclick="startChangeIp()">Change IP</button>
        <button id="refreshBtn" class="secondary" onclick="fetchStatus(false, true)">Refresh</button>
      </div>
      <div id="log" class="log"></div>
    </div>
  
    <script>
      const CFG = ${initData};
      const STORAGE_KEY = "moonvm_ip_manager_state";
      const POLL_INTERVAL_MS = 10000;
      const maxAttempts = 20;
      let attempts = 0;
      let timer = null;
      let previousIp = "";
      let isChanging = false;
      let isRefreshing = false;
  
      function loadLocalState() {
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          return raw ? JSON.parse(raw) : {};
        } catch {
          return {};
        }
      }
  
      function saveLocalState(patch) {
        try {
          const next = { ...loadLocalState(), ...patch };
          localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {}
      }
  
      function setPreviousIp(ip) {
        if (ip && /^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(ip)) {
          previousIp = ip;
          document.getElementById("oldIp").textContent = ip;
          saveLocalState({ previousIp: ip });
        }
      }
  
      function setBadge(text, cls) {
        const el = document.getElementById("statusBadge");
        el.textContent = text;
        el.className = "badge " + cls;
      }
  
      function setLog(text) {
        document.getElementById("log").textContent = text;
      }
  
      function lockChangeButton(locked, label = "Change IP") {
        const btn = document.getElementById("changeBtn");
        btn.disabled = locked;
        btn.textContent = label;
      }
  
      function setRefreshLoading(loading) {
        isRefreshing = loading;
        const btn = document.getElementById("refreshBtn");
        const ipEl = document.getElementById("currentIp");
        btn.disabled = loading;
        if (loading) {
          btn.innerHTML = '<span class="spinner"></span>Refreshing...';
          ipEl.classList.add("loading");
        } else {
          btn.textContent = "Refresh";
          ipEl.classList.remove("loading");
        }
      }
  
      function copyIp() {
        const ip = document.getElementById("currentIp").textContent;
        if (/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(ip)) {
          navigator.clipboard.writeText(ip);
          setBadge("Copied: " + ip, "badge-ok");
        }
      }
  
      function startPollingLoop() {
        if (timer) clearInterval(timer);
        timer = setInterval(() => fetchStatus(true, false), POLL_INTERVAL_MS);
      }
  
      function finishChanging(unlockButton) {
        isChanging = false;
        saveLocalState({ isChanging: false });
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
        if (unlockButton) {
          lockChangeButton(false, "Change IP");
        }
      }
  
      // Restore cached Previous IP & in-progress lock immediately before network response
      (function hydrateFromLocal() {
        const saved = loadLocalState();
        if (saved.previousIp) {
          setPreviousIp(saved.previousIp);
        }
        if (saved.isChanging && saved.triggeredAt && (Date.now() - saved.triggeredAt < 300000)) {
          isChanging = true;
          lockChangeButton(true, "Waiting for New IP...");
          setBadge("Waiting for new IP...", "badge-wait");
          startPollingLoop();
        }
      })();
  
      async function fetchStatus(fromPolling = false, manualRefresh = false) {
        if (isRefreshing) return;
  
        if (fromPolling) {
          attempts++;
          document.getElementById("progress").textContent = attempts + " / " + maxAttempts;
        }
  
        if (manualRefresh) {
          setRefreshLoading(true);
          setLog("Refreshing status...");
        }
  
        try {
          const res = await fetch("/status?key=" + encodeURIComponent(CFG.key) + "&_t=" + Date.now());
          const data = await res.json();
          const ipEl = document.getElementById("currentIp");
          const nowStr = new Date().toLocaleTimeString();
  
          // Always sync persistent Previous IP from KV lastTask
          if (data.lastTask?.oldIp) {
            setPreviousIp(data.lastTask.oldIp);
          }
  
          // Recover or maintain in-progress lock if backend task is still triggered
          if (data.lastTask?.state === "triggered" && data.lastTask?.triggeredAt) {
            const elapsed = Date.now() - Date.parse(data.lastTask.triggeredAt);
            if (elapsed < 300000 && (!data.ip || data.ip === data.lastTask.oldIp)) {
              if (!isChanging) {
                isChanging = true;
                saveLocalState({
                  isChanging: true,
                  previousIp: data.lastTask.oldIp || previousIp,
                  triggeredAt: Date.parse(data.lastTask.triggeredAt)
                });
                startPollingLoop();
              }
              lockChangeButton(true, "Waiting for New IP...");
            }
          }
  
          if (data.ip) {
            ipEl.textContent = data.ip;
  
            if (isChanging) {
              if (previousIp && data.ip !== previousIp) {
                setBadge("IP Changed Successfully", "badge-ok");
                setLog("New IP is ready (" + nowStr + ").");
                document.getElementById("progress").textContent = "Completed";
                finishChanging(true);
                return;
              }
              setBadge("Releasing old IP...", "badge-wait");
              lockChangeButton(true, "Waiting for New IP...");
              if (manualRefresh) {
                setLog("Refreshed at " + nowStr + " — still waiting for old IP release.");
              }
            } else {
              if (data.lastTask?.state === "success" && data.lastTask?.newIp === data.ip) {
                setBadge("Online (IP Changed)", "badge-ok");
              } else {
                setBadge("Online", "badge-ok");
              }
              lockChangeButton(false, "Change IP");
              if (manualRefresh) {
                setLog("Last refreshed at " + nowStr);
              }
            }
          } else {
            ipEl.textContent = "Allocating new IP...";
            setBadge("Allocating new IP...", "badge-wait");
            lockChangeButton(true, "Waiting for New IP...");
            if (manualRefresh) {
              setLog("Refreshed at " + nowStr + " — new IP not assigned yet.");
            }
          }
  
          if (isChanging && attempts >= maxAttempts) {
            setBadge("Polling Timeout", "badge-err");
            setLog("New IP not ready yet. Change IP remains locked until new IP appears. Click Refresh to check.");
            finishChanging(false);
            lockChangeButton(true, "Waiting for New IP...");
          }
        } catch (e) {
          setLog("Status error: " + e.message);
          if (!isChanging) {
            setBadge("Error", "badge-err");
          }
        } finally {
          if (manualRefresh) {
            setRefreshLoading(false);
          }
        }
      }
  
      async function startChangeIp() {
        if (isChanging) return;
  
        const currentText = document.getElementById("currentIp").textContent;
        if (/^\\d+\\.\\d+\\.\\d+\\.\\d+$/.test(currentText)) {
          setPreviousIp(currentText);
        }
  
        isChanging = true;
        attempts = 0;
        saveLocalState({
          isChanging: true,
          previousIp,
          triggeredAt: Date.now()
        });
  
        lockChangeButton(true, "Changing IP...");
        document.getElementById("progress").textContent = "0 / " + maxAttempts;
        setBadge("Triggering IP change...", "badge-wait");
        setLog("Sending net-reallocate request...");
  
        try {
          const res = await fetch("/change-ip?key=" + encodeURIComponent(CFG.key), {
            method: "POST"
          });
          const data = await res.json();
  
          if (!res.ok || !data.ok) {
            if (data.oldIp) {
              setPreviousIp(data.oldIp);
            }
            setBadge("Trigger Failed", "badge-err");
            setLog("Error: " + (data.error || data.changeResultText || "Unknown error"));
            finishChanging(res.status !== 409);
            if (res.status === 409) {
              isChanging = true;
              saveLocalState({ isChanging: true });
              lockChangeButton(true, "Waiting for New IP...");
              startPollingLoop();
            }
            return;
          }
  
          if (data.oldIp) {
            setPreviousIp(data.oldIp);
          }
  
          setLog("Response: " + (data.changeResultText || "OK"));
          setBadge("Waiting for new IP...", "badge-wait");
          lockChangeButton(true, "Waiting for New IP...");
  
          startPollingLoop();
        } catch (e) {
          setBadge("Request Error", "badge-err");
          setLog("Request failed: " + e.message);
          finishChanging(true);
        }
      }
  
      // Initial status load on page open
      fetchStatus(false, true);
    </script>
  </body>
  </html>`;
  }
  
  async function sessionFetch(env, path, options = {}) {
    let cookieMap = (await env.MOONVM_KV.get("cookies", { type: "json" })) || {};
    const cookieHeader = Object.entries(cookieMap)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  
    const headers = new Headers(options.headers || {});
    headers.set("user-agent", UA);
    if (!headers.has("referer")) {
      headers.set("referer", `${BASE_URL}/clientarea.php?action=productdetails&id=${env.SID}`);
    }
    if (cookieHeader) {
      headers.set("cookie", cookieHeader);
    }
  
    const resp = await fetch(`${BASE_URL}${path}`, {
      ...options,
      headers,
      redirect: "manual"
    });
  
    const setCookies = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [];
    let updated = false;
    for (const rawCookie of setCookies) {
      const firstPart = rawCookie.split(";")[0];
      const eqIdx = firstPart.indexOf("=");
      if (eqIdx > 0) {
        const name = firstPart.slice(0, eqIdx).trim();
        const val = firstPart.slice(eqIdx + 1).trim();
        if (val && val !== "deleted") {
          cookieMap[name] = val;
        } else {
          delete cookieMap[name];
        }
        updated = true;
      }
    }
  
    if (updated) {
      await env.MOONVM_KV.put("cookies", JSON.stringify(cookieMap));
    }
  
    return resp;
  }
  
  async function autoLogin(env) {
    await env.MOONVM_KV.delete("cookies");
  
    const loginPageResp = await sessionFetch(env, LOGIN_PATH, {
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        referer: `${BASE_URL}${LOGIN_PATH}`
      }
    });
    const html = await loginPageResp.text();
    const match = html.match(/<input[^>]*name="token"[^>]*value="([^"]+)"/i);
    if (!match) {
      throw new Error(`Failed to extract form token from ${LOGIN_PATH}`);
    }
  
    const form = new URLSearchParams({
      token: match[1],
      username: env.MOONVM_USER,
      password: env.MOONVM_PASS,
      rememberme: "on"
    });
  
    await sessionFetch(env, LOGIN_PATH, {
      method: "POST",
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "content-type": "application/x-www-form-urlencoded",
        origin: BASE_URL,
        referer: `${BASE_URL}${LOGIN_PATH}`
      },
      body: form.toString()
    });
  
    const savedCookies = (await env.MOONVM_KV.get("cookies", { type: "json" })) || {};
    if (!savedCookies.WHMCSlogin_auth_tk) {
      throw new Error("Login failed: WHMCSlogin_auth_tk was not returned by server.");
    }
  }
  
  async function getVmStatus(env) {
    let resp = await sessionFetch(env, `/modules/servers/hevp/api.php?sid=${env.SID}&action=get-status`, {
      headers: { accept: "application/json, text/plain, */*" }
    });
    let text = await resp.text();
  
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  
    if (!json || !json.ok) {
      await autoLogin(env);
      resp = await sessionFetch(env, `/modules/servers/hevp/api.php?sid=${env.SID}&action=get-status`, {
        headers: { accept: "application/json, text/plain, */*" }
      });
      text = await resp.text();
      try {
        json = JSON.parse(text);
      } catch {
        return { ok: false, ip: null, mac: null, rawText: text.slice(0, 200) };
      }
    }
  
    let ip = null;
    let mac = null;
  
    if (json?.data?.network) {
      const entries = Object.entries(json.data.network);
      if (entries.length > 0) {
        mac = entries[0][0];
        const nic = entries[0][1];
        if (Array.isArray(nic?.ipList) && nic.ipList.length > 0) {
          ip = nic.ipList[0];
        }
      }
    }
  
    let lastTask = await env.MOONVM_KV.get("last_change_task", { type: "json" });
  
    // Sync completion state if a triggered task has resolved when /status is polled
    if (lastTask?.state === "triggered" && ip && lastTask.oldIp && ip !== lastTask.oldIp) {
      lastTask = {
        ...lastTask,
        state: "success",
        newIp: ip,
        finishedAt: new Date().toISOString()
      };
      await env.MOONVM_KV.put("last_change_task", JSON.stringify(lastTask));
    }
  
    return { ok: Boolean(json.ok), ip, mac, lastTask, raw: json };
  }
  
  async function triggerChangeIp(env) {
    const cookies = (await env.MOONVM_KV.get("cookies", { type: "json" })) || {};
    if (!cookies.WHMCSlogin_auth_tk) {
      await autoLogin(env);
    }
  
    const statusBefore = await getVmStatus(env);
    const oldIp = statusBefore.ip;
    const targetMac = env.TARGET_MAC || statusBefore.mac;
  
    if (!targetMac) {
      throw new Error("Unable to detect network interface MAC address.");
    }
  
    const tokenResp = await sessionFetch(env, "/modules/servers/hevp/csrf-token.php", {
      headers: { accept: "application/json, text/plain, */*" }
    });
    const tokenJson = await tokenResp.json();
    const csrfToken = tokenJson?.token;
    if (!csrfToken) {
      throw new Error(`Failed to fetch CSRF token: ${JSON.stringify(tokenJson)}`);
    }
  
    const changeResp = await sessionFetch(
      env,
      `/modules/servers/hevp/api.php?sid=${env.SID}&action=net-reallocate`,
      {
        method: "POST",
        headers: {
          accept: "application/json, text/plain, */*",
          "content-type": "application/json",
          origin: BASE_URL,
          "x-csrf-token": csrfToken
        },
        body: JSON.stringify({ mac: targetMac })
      }
    );
  
    const changeHttpStatus = changeResp.status;
    const changeResultText = await changeResp.text();
  
    await env.MOONVM_KV.put(
      "last_change_task",
      JSON.stringify({
        state: "triggered",
        mac: targetMac,
        oldIp,
        changeHttpStatus,
        changeResultText,
        triggeredAt: new Date().toISOString()
      })
    );
  
    return {
      mac: targetMac,
      oldIp,
      changeHttpStatus,
      changeResultText
    };
  }
  
  async function pollAndSaveNewIp(env, oldIp) {
    // Backend background polling: 10s interval, up to 20 attempts (200s)
    for (let i = 1; i <= 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10000));
      const current = await getVmStatus(env);
      if (current.ok && current.ip && current.ip !== oldIp) {
        await env.MOONVM_KV.put(
          "last_change_task",
          JSON.stringify({
            state: "success",
            oldIp,
            newIp: current.ip,
            attempts: i,
            finishedAt: new Date().toISOString()
          })
        );
        return;
      }
    }
  
    await env.MOONVM_KV.put(
      "last_change_task",
      JSON.stringify({
        state: "timeout",
        oldIp,
        finishedAt: new Date().toISOString()
      })
    );
  }
  