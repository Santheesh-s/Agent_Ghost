<div align="center">

# 👻 Agent Ghost

### An Autonomous AI Web Agent — Right Inside Your Browser

*Give it a goal in plain English. It reads the page, decides what to click and type, acts, and repeats — until the job is done.*

**No backend. No shared keys. No data leaving your machine except the call to your own AI provider.**

<br>

![Manifest](https://img.shields.io/badge/Manifest-V3-7c3aed?style=for-the-badge)
![Chrome](https://img.shields.io/badge/Chrome-supported-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)
![Firefox](https://img.shields.io/badge/Firefox-supported-FF7139?style=for-the-badge&logo=firefoxbrowser&logoColor=white)
![No Backend](https://img.shields.io/badge/Backend-none-16a34a?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)

</div>

---

## 📖 Table of Contents

- [What is Agent Ghost?](#-what-is-agent-ghost)
- [What Makes It Novel](#-what-makes-it-novel)
- [Feature Overview](#-feature-overview)
- [How It Works](#-how-it-works)
- [Supported Providers & Models](#-supported-providers--models)
- [Project Structure](#-project-structure)
- [Installation](#-installation)
- [Setup — Add Your API Key](#-setup--add-your-api-key)
- [Custom Model IDs](#-custom-model-ids)
- [Running a Mission](#-running-a-mission)
- [Reliability Engineering](#️-reliability-engineering)
- [Full Functionality Checklist](#-full-functionality-checklist)
- [Privacy & Security](#-privacy--security)
- [Limitations](#️-limitations)
- [Troubleshooting](#-troubleshooting)
- [FAQ](#-faq)

---

## 🎯 What is Agent Ghost?

Agent Ghost is a **browser extension** that deploys an autonomous AI agent onto any
website. You describe an outcome — *“Search for the latest AI news and summarize the
top result”* — and the agent runs a loop:

> **Observe** the page → **Think** (ask your chosen LLM) → **Act** (click / type) → repeat → **Report**

It behaves like a ghost quietly operating your browser: navigating, filling fields,
clicking buttons, and reading results, all on its own, until the goal is complete or
it decides it can’t proceed.

Everything runs **100% client‑side**. There is no server to deploy and no proxy in
the middle. The extension talks **directly** to the AI provider you pick, using
**your** API key, stored **only** in your browser.

---

## 💡 What Makes It Novel

Most “AI browser agent” tools fall into one of two camps: they either (a) route
everything through the vendor’s **cloud backend** (your pages and prompts touch a
third‑party server), or (b) lock you into **one model provider**. Agent Ghost is
different:

| # | Novelty | Why it matters |
|---|---------|----------------|
| 🧩 **1** | **Zero‑backend, fully client‑side agent loop** | The entire observe→think→act loop lives in the extension’s service worker. Nothing to host, nothing to pay for, no server that can see your data. Earlier versions used a FastAPI proxy on Hugging Face — that was **removed** so the agent is now self‑contained. |
| 🔑 **2** | **True multi‑provider, bring‑your‑own‑key** | One extension, four providers — **OpenAI, Gemini, Anthropic, OpenRouter** — each called with its *native* API directly from the browser. Switch providers from a dropdown; the request routing adapts automatically. |
| ✏️ **3** | **Custom model IDs** | Not limited to a hard‑coded list. Type any `provider/model` (e.g. `openrouter/qwen/qwen-2.5-72b-instruct`) and the agent routes it correctly — so new models work the day they launch. |
| 💰 **4** | **Provider‑aware key & balance check** | Shows a *real dollar balance* for OpenRouter and a live *key‑valid* check for OpenAI / Gemini / Anthropic — honest about what each provider actually exposes, instead of faking a number. |
| 🧠 **5** | **Model‑agnostic structured protocol** | The agent forces every model into the same strict JSON action schema and self‑heals malformed output (JSON extraction + trailing‑comma repair), so weaker/cheaper models still drive the loop reliably. |
| 🛡️ **6** | **Production‑grade resilience in a browser extension** | Request timeouts, automatic retry on rate‑limits, a *genuinely* interruptible mission loop, real page‑load synchronization, and state that survives the MV3 service worker being suspended — engineering usually missing from hobby extensions. |
| ⚛️ **7** | **Framework‑proof DOM interaction** | Typing uses the native value setter so **React/Vue controlled inputs** actually register input — a notoriously common failure point for naive automation. |

**In one line:** *A privacy‑first, provider‑agnostic, self‑contained web agent that
runs entirely in your browser and works with any model you can supply a key for.*

---

## ✨ Feature Overview

- 🤖 **Autonomous multi‑step missions** — up to 12 observe→think→act cycles per goal.
- 🌐 **Works on any website** — reads buttons, links, inputs, ARIA roles, and
  contenteditable regions.
- 🔌 **Four providers out of the box** — OpenAI, Google Gemini, Anthropic, OpenRouter.
- ✏️ **Custom model IDs** — use any model via `provider/model`.
- 💰 **Balance / key validation** — real balance (OpenRouter) or key‑valid check.
- 📜 **Live execution log** — watch the agent think and act in real time.
- 📋 **Mission report** — a clean summary (or failure reason) when it finishes.
- 🔔 **Desktop notifications** on completion or failure.
- ✖️ **Real cancel** — stops the agent immediately, mid‑step.
- 💾 **Local‑only storage** — keys and settings never leave your browser.
- 🦊 **Chrome + Firefox** — a single MV3 codebase targets both.

---

## 🔄 How It Works

```
┌──────────────┐     goal      ┌───────────────────────┐
│   Popup UI   │ ────────────▶ │  Background (worker)   │
│ popup.html/js│               │      runMission()      │
└──────────────┘               └───────────┬───────────┘
      ▲  live log / report                  │  1. OBSERVE
      │                                      ▼
┌─────┴────────┐               ┌───────────────────────┐
│  Execution / │◀── updates ───│  Content script        │
│  Report tabs │               │  (reads page DOM)      │
└──────────────┘               └───────────┬───────────┘
                                            │  elements + page text
                                            ▼
                               ┌───────────────────────┐
                               │  2. THINK              │
                               │  Direct API call to    │
                               │  your chosen provider  │
                               └───────────┬───────────┘
                                            │  JSON action
                                            ▼
                               ┌───────────────────────┐
                               │  3. ACT (click / type) │
                               │  via content script    │
                               └───────────┬───────────┘
                                            │  loop until done / fail / max steps
                                            ▼
                                        📋 Report
```

Each turn the model returns exactly one JSON action:

```json
{
  "thought": "The search box is empty; I'll type the query and submit.",
  "action": "type",
  "element_id": "ghost_el_4",
  "text": "latest AI news\n",
  "report": null
}
```

- `action` is one of `click`, `type`, `done`, `fail`.
- A trailing `\n` in `text` submits the field/form.
- On `done` / `fail`, `report` carries the final answer or reason.

---

## 🤝 Supported Providers & Models

| Provider | Example presets | Key from | Balance shown? |
|----------|-----------------|----------|----------------|
| **OpenAI** | `gpt-4o-mini`, `gpt-4o` | platform.openai.com/api-keys | Key‑valid ✓ |
| **Google Gemini** | `gemini-1.5-flash-latest`, `gemini-1.5-pro-latest` | aistudio.google.com/app/apikey | Key‑valid ✓ |
| **Anthropic** | `claude-3-5-sonnet-latest`, `claude-3-haiku` | console.anthropic.com | Key‑valid ✓ |
| **OpenRouter** | `google/gemini-2.0-flash-001`, `meta-llama/llama-3.3-70b-instruct`, `…llama-3.2-3b-instruct:free` | openrouter.ai/keys | 💵 **Real $ balance** |

> Plus **any** model via a [custom ID](#-custom-model-ids).

---

## 🗂 Project Structure

```
Personal-Web-Agent/
├── README.md
└── extension/
    ├── manifest.json    # MV3 manifest (Chrome + Firefox via gecko block)
    ├── background.js    # Service worker: mission loop + direct provider API calls
    ├── content.js       # Injected into pages: observe DOM, click/type
    ├── popup.html       # UI — Mission / Execution / Report / Settings tabs
    ├── popup.js         # UI controller + key/balance checker + custom models
    └── icon.png
```

> ℹ️ **No backend files.** The old `main.py` / `Dockerfile` / `requirements.txt`
> FastAPI proxy has been fully removed — the agent is now 100% client‑side.

---

## 🚀 Installation

### Chrome / Edge / Brave
1. Open `chrome://extensions`.
2. Enable **Developer mode** (top‑right toggle).
3. Click **Load unpacked** → select the **`extension/`** folder.
4. Pin the 👻 icon and open it.

### Firefox
1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add‑on…**.
3. Select `extension/manifest.json`.

> 🔁 After editing any file, click the **reload** icon on the extension card so the
> new code loads.

---

## 🔑 Setup — Add Your API Key

Open the extension → **⚙️ Settings**:

1. **Pick a model** from the dropdown (grouped by provider), **or** choose
   **“✏️ Custom model ID…”** and type your own.
2. **Paste the API key for that provider** into *Your API Key*.
3. Click **💾 Save Settings**. The status line confirms:
   - **OpenRouter** → `Balance: $4.9812 remaining`
   - **OpenAI / Gemini / Anthropic** → `key valid ✓`

Key formats:

| Provider   | Key prefix    |
|------------|---------------|
| OpenAI     | `sk-...`      |
| Gemini     | `AIza...`     |
| Anthropic  | `sk-ant-...`  |
| OpenRouter | `sk-or-...`   |

> 🔒 Your key is saved in `chrome.storage.local` and is only ever sent to the
> matching provider’s API.

---

## ✏️ Custom Model IDs

Select **“✏️ Custom model ID…”** in the model dropdown to reveal a text field.
Enter the model as **`provider/model`**, where `provider` is one of
`openai`, `gemini`, `anthropic`, `openrouter`:

```
openai/gpt-4-turbo
gemini/gemini-2.0-flash-exp
anthropic/claude-3-5-haiku-latest
openrouter/qwen/qwen-2.5-72b-instruct
```

- The format is **validated on save** (must be `provider/model` with a known provider).
- The request is **routed to the matching provider** automatically.
- Your custom choice is **remembered** and restored the next time you open Settings.
- The **balance/key check** re‑runs live as you type.

---

## 🎮 Running a Mission

1. Go to the **🎯 Mission** tab.
2. *(Optional)* **Target URL** — where to start (must begin with `http://` or
   `https://`). Leave blank to use the current tab.
3. **Mission Goal** — describe the outcome, e.g.
   > *“Go to Wikipedia, search for the Eiffel Tower, and tell me its height.”*
4. Click **🚀 Deploy Agent**.

Watch live progress in **⚡ Execution**, and read the outcome in **📋 Report**.
Press **✖ Cancel Mission** to stop instantly.

---

## 🛡️ Reliability Engineering

These are the robustness measures baked into the agent:

| Area | What it does |
|------|--------------|
| ⏱️ **Request timeouts** | Every provider call aborts after 60s so a hung API can’t freeze a mission. |
| 🔁 **Auto‑retry** | Automatic retry with backoff on HTTP `429` (rate‑limit) and `5xx` errors. |
| ✖️ **True cancel** | The loop checks a mission token every step and halts immediately — cancel actually stops the agent, not just a flag. |
| 🌐 **Page‑load sync** | Waits for tabs to reach `complete` (with a cap) instead of blind fixed delays — reliable on slow pages and after click‑triggered navigation. |
| 🧹 **Self‑healing JSON** | Extracts the JSON object from model output and repairs trailing commas; clear errors if it truly can’t parse. |
| ⚛️ **Controlled‑input typing** | Uses the native value setter + input/change events so React/Vue fields register text; presses Enter and submits the form when asked. |
| 💾 **Crash‑resilient state** | Execution log & report are persisted, so they survive the MV3 service worker being suspended and the popup being reopened. |
| 🧷 **Safe injection** | The content script guards against being injected twice (no re‑declaration crashes). |
| 🚫 **Restricted‑page handling** | Detects pages that can’t be scripted and fails gracefully with a clear message. |
| 🧯 **Whole‑loop guard** | The mission runner is wrapped in try/catch and validates every AI action’s shape before acting. |

---

## ✅ Full Functionality Checklist

Everything implemented and verified (static analysis + logic tracing):

- [x] Four‑provider direct API integration (OpenAI, Gemini, Anthropic, OpenRouter)
- [x] Custom `provider/model` IDs with validation, routing, and persistence
- [x] Provider‑aware balance / key‑validity checker (live‑updating)
- [x] Autonomous observe→think→act mission loop (12 steps)
- [x] DOM observation: buttons, links, inputs, ARIA roles, contenteditable, `[onclick]`
- [x] Element visibility filtering (catches fixed/sticky elements)
- [x] Click & framework‑safe type actions, with Enter/form‑submit
- [x] Strict JSON action protocol + self‑healing parser
- [x] Request timeouts + retry on 429/5xx
- [x] Genuinely interruptible **Cancel**
- [x] Real page‑load synchronization
- [x] Live execution log + final mission report (race‑free delivery)
- [x] Desktop notifications on done/fail
- [x] Deploy guards: empty goal, malformed URL, missing key, already‑running
- [x] Settings persistence + restore (including custom models)
- [x] State recovery across service‑worker suspension
- [x] Chrome **and** Firefox support from one MV3 manifest
- [x] Zero backend — fully client‑side

---

## 🔐 Privacy & Security

- **No backend, no telemetry.** Keys and settings live in `chrome.storage.local`.
- **Direct calls only.** Page content (text + element labels) is sent solely to the
  AI provider you select, only to decide the next action.
- **You control cost.** All usage is billed to *your* provider account.

> ⚠️ **Anthropic from the browser** uses the
> `anthropic-dangerous-direct-browser-access` header. It works for personal use but
> exposes the key to page context and isn’t Anthropic’s recommended production
> pattern. OpenAI, Gemini, and OpenRouter are fine directly.

---

## ⚠️ Limitations

- **Restricted pages** (`chrome://`, the Web Store, `about:` pages) can’t be scripted
  by any extension — run missions on normal websites.
- **Balance in dollars** is only available for OpenRouter; other providers show key
  validity only (they don’t expose a spendable balance via API key).
- The agent acts on the **currently active tab** — don’t switch tabs mid‑mission.
- Some sites (heavy shadow DOM, cross‑origin iframes, bot protection) may resist
  synthetic clicks/typing — a fundamental constraint of any DOM‑based agent.
- Missions are capped at **12 steps** to bound cost and runaway loops.

---

## 🧯 Troubleshooting

| Symptom | Fix |
|---|---|
| *“No API key set”* | Add the key for the selected provider in Settings and Save. |
| *Invalid key* | Make sure the key matches the selected model’s provider. |
| *“Cannot access this page”* | You’re on a restricted page; open a normal website. |
| Mission stalls | Provider may be slow/rate‑limited; it retries, then times out at 60s. Try again or switch models. |
| Nothing happens on click/type | Some sites block synthetic events; try different phrasing or another model. |
| Report looks stale | Fixed — reports are now delivered directly with the completion event. Reload the extension if you edited files. |

**Debugging:** open `chrome://extensions` → Agent Ghost → **service worker** for
background logs, or right‑click the popup → **Inspect** for UI logs.

---

## ❓ FAQ

**Do I need to host anything?**
No. There’s no server. The extension calls your AI provider directly.

**Whose key/credits does it use?**
Yours. You paste your own key; usage is billed to your provider account.

**Can I use a model that isn’t in the list?**
Yes — pick “Custom model ID…” and enter `provider/model`.

**Is my browsing data sent anywhere else?**
No. Only the current page’s text/elements go to the provider you chose, only to
decide the next action.

**Which model should I use?**
Fast/cheap models (Gemini Flash, GPT‑4o‑mini, OpenRouter free tiers) are great for
simple tasks; stronger models (GPT‑4o, Claude 3.5 Sonnet) handle complex, multi‑step
pages better.

---

<div align="center">

**Built with 👻 for autonomous, private, provider‑agnostic web automation.**

*Deploy a ghost. Give it a goal. Watch it work.*

</div>
