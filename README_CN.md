# MoonVM IP Reallocator

[English](README.md) | **简体中文**

用于 **[MoonVM](https://store.moonvm.com/aff.php?aff=639
)** VPS 的动态 IP 一键切换工具，基于 **Cloudflare Workers**。

由于 MoonVM 旧版 `ddns.php` 换 IP 接口已失效，并切换为受 CSRF 保护的 WHMCS 客户中心接口（`csrf-token.php` + `api.php?action=net-reallocate`），本项目通过 Cloudflare 免费服务自动化完成会话持久化、CSRF Token 获取、触发换 IP 及后台状态轮询。

<img width="602" height="425" alt="2026-12-17_134140" src="https://github.com/user-attachments/assets/c6e15583-626e-43de-8031-1fd43c8cf2b4" />

---

## 功能特性

- **零服务器托管**：完全运行在 **Cloudflare Workers** + **Workers KV** 上（免费套餐）。
- **自动登录与会话维护**：通过 `/index.php?rp=/login`（`rememberme=on`）自动登录，将 `WHMCSlogin_auth_tk` 与 PHP Session Cookie 持久化存储在 Cloudflare Workers KV 中，会话过期时自动重新登录。
- **Web 管理面板（英文界面）**：
  - 打开页面时**不会**直接触发更换 IP。
  - 展示当前 IP（点击即可复制）及持久化的 **Previous IP**（上一次 IP）。
  - **Refresh** 按钮用于手动获取当前 IP 状态。
  - 在 IP 更换过程中（新 IP 未就绪）禁用 **Change IP** 按钮，防止重复触发。
  - 同时在 **Cloudflare KV** 与浏览器 `localStorage` 中同步状态，刷新或关闭页面不会中断正在进行的换 IP 任务与状态获取。

---

## 工作原理

1. **登录 / 会话刷新**：向 `GET /index.php?rp=/login` 获取登录表单 `token`，随后携带账号密码与 `rememberme=on` 通过 `POST` 提交登录，将服务端下发的 Cookie 保存至 KV。
2. **状态查询**：调用 `GET /modules/servers/hevp/api.php?sid={SID}&action=get-status`，读取当前 IPv4 地址并自动识别主网卡 MAC 地址。
3. **获取 CSRF Token**：携带有效 PHP Session 请求 `GET /modules/servers/hevp/csrf-token.php`。
4. **IP 更换**：向 `POST /modules/servers/hevp/api.php?sid={SID}&action=net-reallocate` 发送请求，请求头携带 `x-csrf-token`，JSON 请求体为 `{"mac": "<NIC_MAC>"}`。
5. **状态轮询**：前端与后台（`ctx.waitUntil`）均每隔 **10 秒**轮询一次 `get-status`，直到 `ipList` 返回不同于旧 IP 的新 IPv4 地址。

---

## 部署指南

### 1. 创建 KV 命名空间
1. 登录 **Cloudflare 控制台**。
2. 进入 **存储和数据库** → **Workers KV**。
3. 创建 KV 命名空间（例如 `moonvm_session`）。

### 2. 创建 Worker
1. 进入 **计算** → **Workers 和 Pages** → **创建应用程序** → **从 Hello World! 开始**。
2. 为 Worker 命名并点击 **部署**。
3. 点击 **编辑代码**，清空现有代码，粘贴本仓库中的 `worker.js` 代码并点击 **部署**。

### 3. 绑定 KV 与配置环境变量
在 Worker 的 **设置** 页面中完成以下配置：

#### KV 命名空间绑定
| 变量名（Variable Name） | KV 命名空间 |
| :--- | :--- |
| `MOONVM_KV` | `moonvm_session`（第 1 步创建的命名空间） |

#### 运行时变量和密钥
*（建议对密码、密钥等敏感变量开启加密。）*

| 变量名 | 必填 | 说明 | 示例 |
| :--- | :---: | :--- | :--- |
| `SID` | 是 | MoonVM VPS 的产品/服务 ID（可从客户中心 URL 中获取） | `12345` |
| `MOONVM_USER` | 是 | MoonVM 客户中心登录邮箱 | `you@example.com` |
| `MOONVM_PASS` | 是 | MoonVM 客户中心登录密码 | `your_password` |
| `API_SECRET` | 是 | 自定义随机密钥，用于保护 Web 面板与 API 接口 | `your_random_secret` |
| `TARGET_MAC` | 否 | 指定要重新分配 IP 的网卡 MAC 地址（默认留空即可） | `8A:A2:2B:87:84:CA` |

### 4. （可选）配置定时任务自动更新 IP
如需按计划自动轮换 IP：
1. 进入 **设置（Settings）** → **触发器（Triggers）** → **Cron 触发器（Cron Triggers）**。
2. 添加 Cron 表达式（例如 `0 20 * * *` 表示每天 UTC 20:00 / UTC+8 04:00（北京时间）执行）。

---

## 使用说明

### Web 管理面板
在浏览器中访问：
```text
https://<你的-worker-子域名>.workers.dev/?key=<你的_API_SECRET>
```

### API 接口列表
所有接口均需通过 `?key=<你的_API_SECRET>` 或 `x-api-key: <你的_API_SECRET>` 请求头进行鉴权。

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/` | 打开 MoonVM IP Reallocator Web 管理面板（加载时仅查询状态，不触发换 IP）。 |
| `GET` | `/status` | 返回 JSON，包含 `ok`、`ip`、`mac`、`lastTask` 及原始状态数据。 |
| `GET` | `/login` | 强制重新执行 WHMCS 登录，并更新 KV 中的 `WHMCSlogin_auth_tk`。 |
| `POST` | `/change-ip` | 触发 `net-reallocate` 并在后台开始轮询；若任务正在进行中则返回 `409`。 |

#### cURL 示例
```bash
# 查询当前 IP 与任务状态
curl -s "https://<你的-worker>.workers.dev/status?key=<你的_API_SECRET>"

# 触发更换 IP
curl -s -X POST "https://<你的-worker>.workers.dev/change-ip" \
  -H "x-api-key: <你的_API_SECRET>"
```

---

## 安全提示与限制

- **切勿提交凭证或 Cookie**：请务必将 `MOONVM_USER`、`MOONVM_PASS` 和 `API_SECRET` 配置为加密的 Cloudflare Worker Secrets。
- **两步验证（2FA）与验证码**：自动登录要求账户在 `/index.php?rp=/login` 未强制开启 2FA 或交互式验证码。若已开启，可手动在 KV 中新增一条键为 `cookies` 的记录，值为：
  ```json
  { "WHMCSlogin_auth_tk": "你的_cookie_值" }
  ```

---

## 免责声明

本项目为用于个人 VPS 管理的非官方工具，与 MoonVM 官方无任何关系。请合理使用并遵守服务商的服务条款。

---

## 许可证

[MIT License](LICENSE)

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/the-shop/mitnc/blob/main/LICENSE)
