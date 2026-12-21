# MoonVM IP Reallocator

**English** | [简体中文](README_CN.md)

A one-click dynamic IP reallocation tool for **[MoonVM](https://store.moonvm.com/aff.php?aff=639
)** VPS instances, based on **Cloudflare Workers**.

Because MoonVM's legacy `ddns.php` IP-change endpoint has been deprecated in favor of CSRF-protected WHMCS client area APIs (`csrf-token.php` + `api.php?action=net-reallocate`), this project uses Cloudflare's free tier to automate session persistence, CSRF token fetching, IP reallocation, and background status polling.

<img width="602" height="425" alt="2026-12-17_134140" src="https://github.com/user-attachments/assets/c6e15583-626e-43de-8031-1fd43c8cf2b4" />

---

## Features

- **Zero-Server Hosting**: Runs completely on **Cloudflare Workers** + **Workers KV** (free tier).
- **Automatic Login & Session Management**: Automatically logs in via `/index.php?rp=/login` (`rememberme=on`), persists `WHMCSlogin_auth_tk` and PHP session cookies in Cloudflare Workers KV, and re-authenticates automatically if a session expires.
- **Web Dashboard (English UI)**:
  - Does **not** trigger an IP change on page load.
  - Displays the current IP (click to copy) and a persistent **Previous IP**.
  - **Refresh** button to manually check the current IP status.
  - Disables the **Change IP** button while reallocation is in progress (before the new IP is ready) to prevent duplicate triggers.
  - Syncs state across both **Cloudflare KV** and browser `localStorage` so refreshing or closing the page does not interrupt the ongoing reallocation or status tracking.

---

## How It Works

1. **Login / Session Refresh**: Fetches the login form `token` from `GET /index.php?rp=/login`, submits credentials via `POST` with `rememberme=on`, and saves the returned cookies to KV.
2. **Status Check**: Calls `GET /modules/servers/hevp/api.php?sid={SID}&action=get-status` to read the current IPv4 address and automatically detect the primary network interface MAC address.
3. **CSRF Token Fetch**: Requests `GET /modules/servers/hevp/csrf-token.php` using the active PHP session.
4. **IP Reallocation**: Sends `POST /modules/servers/hevp/api.php?sid={SID}&action=net-reallocate` with header `x-csrf-token` and JSON body `{"mac": "<NIC_MAC>"}`.
5. **Status Polling**: Polls `get-status` every **10 seconds** (both frontend and background `ctx.waitUntil`) until `ipList` returns a new IPv4 address different from the previous IP.

---

## Deployment Guide

### 1. Create a KV Namespace
1. Log in to the **Cloudflare Dashboard**.
2. Go to **Storage & Databases** → **Workers KV**.
3. Create a KV namespace (e.g., `moonvm_session`).

### 2. Create the Worker
1. Go to **Compute** → **Workers & Pages** → **Create application** → **Start with Hello World!**.
2. Name your Worker and click **Deploy**.
3. Click **Edit code**, clear the existing code, paste the `worker.js` code from this repository, and click **Deploy**.

### 3. Bind KV & Configure Environment Variables
In your Worker's **Settings** tab:

#### KV Namespace Bindings
| Variable Name | KV Namespace |
| :--- | :--- |
| `MOONVM_KV` | `moonvm_session` (the namespace created in Step 1) |

#### Runtime Variables and Secrets
*(Encrypt sensitive values such as passwords and API secrets.)*

| Variable | Required | Description | Example |
| :--- | :---: | :--- | :--- |
| `SID` | Yes | Your MoonVM VPS product/service ID (from the client area URL) | `12345` |
| `MOONVM_USER` | Yes | MoonVM client area login email | `you@example.com` |
| `MOONVM_PASS` | Yes | MoonVM client area login password | `your_password` |
| `API_SECRET` | Yes | Random secret key to protect the web UI and API endpoints | `your_random_secret` |
| `TARGET_MAC` | No | Specific NIC MAC address to reallocate (leave blank by default) | `8A:A2:2B:87:84:CA` |

### 4. (Optional) Configure Cron Triggers for Scheduled IP Rotation
To rotate your IP on a schedule:
1. Go to **Settings** → **Triggers** → **Cron Triggers**.
2. Add a cron expression (e.g., `0 20 * * *` to run daily at 20:00 UTC / 04:00 UTC+8 (Beijing Time)).

---

## Usage

### Web Dashboard
Open in your browser:
```text
https://<your-worker-subdomain>.workers.dev/?key=<YOUR_API_SECRET>
```

### API Endpoints
All requests require authentication via `?key=<YOUR_API_SECRET>` or the `x-api-key: <YOUR_API_SECRET>` header.

| Method | Path | Description |
| :--- | :--- | :--- |
| `GET` | `/` | Opens the MoonVM IP Reallocator web dashboard (read-only on load). |
| `GET` | `/status` | Returns JSON containing `ok`, `ip`, `mac`, `lastTask`, and raw status data. |
| `GET` | `/login` | Triggers a fresh WHMCS login and updates `WHMCSlogin_auth_tk` in KV. |
| `POST` | `/change-ip` | Triggers `net-reallocate` and starts background polling. Returns `409` if already in progress. |

#### cURL Examples
```bash
# Check current IP and task status
curl -s "https://<your-worker>.workers.dev/status?key=<YOUR_API_SECRET>"

# Trigger an IP change
curl -s -X POST "https://<your-worker>.workers.dev/change-ip" \
  -H "x-api-key: <YOUR_API_SECRET>"
```

---

## Security Notes & Limitations

- **Never commit credentials or cookies**: Always store `MOONVM_USER`, `MOONVM_PASS`, and `API_SECRET` as encrypted Cloudflare Worker Secrets.
- **2FA / Captcha**: Automatic login requires that your MoonVM account does not enforce 2FA or interactive CAPTCHAs on `/index.php?rp=/login`. If enabled, you can manually insert a KV entry with key `cookies` and value:
  ```json
  { "WHMCSlogin_auth_tk": "your_cookie_value" }
  ```

---

## Disclaimer

This project is an unofficial tool for personal VPS management and has no affiliation with MoonVM. Please use it responsibly and in accordance with your provider's Terms of Service.

---

## License

[MIT License](LICENSE)

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)
