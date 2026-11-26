// background.js - Agent Ghost Service Worker
// Universal autonomous web agent: multi-frame, multi-tab, multi-provider, optional vision,
// balanced JSON repair, loop detection, and resilient MV3 state persistence.

let missionActive = false;
let missionStatus = "idle";
let missionLog = [];
let currentGoal = "";
let currentUrl = "";
let currentMaxSteps = 20;
let activeMissionId = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── Recover stale active state if MV3 service worker was restarted ───────────
chrome.storage.local.get("missionState", ({ missionState }) => {
    if (missionState && missionState.active && !missionActive) {
        const log = Array.isArray(missionState.log) ? [...missionState.log] : [];
        log.push("Previous mission was interrupted when the browser suspended the background worker.");
        chrome.storage.local.set({
            missionState: { ...missionState, active: false, status: "failed", log }
        });
    }
});

// ─── Broadcast status to popup & persist for recovery ────────────────────────
function broadcastStatus(step, status, log, report, reportMeta) {
    missionStatus = status;
    const payload = {
        step,
        maxSteps: currentMaxSteps,
        status,
        log: log || missionLog,
        goal: currentGoal,
        currentUrl
    };
    if (report !== undefined) payload.report = report;
    if (reportMeta !== undefined) payload.reportMeta = reportMeta;

    chrome.storage.local.set({
        missionState: {
            active: missionActive,
            status,
            step,
            maxSteps: currentMaxSteps,
            log: payload.log,
            goal: currentGoal,
            currentUrl
        }
    });
    chrome.runtime.sendMessage({ type: "MISSION_UPDATE", ...payload }).catch(() => {});
}

// ─── Restricted browser page detection ───────────────────────────────────────
function isRestrictedUrl(url) {
    if (!url) return true;
    const lower = url.toLowerCase();
    return (
        lower.startsWith("chrome://") ||
        lower.startsWith("chrome-extension://") ||
        lower.startsWith("moz-extension://") ||
        lower.startsWith("edge://") ||
        lower.startsWith("brave://") ||
        lower.startsWith("opera://") ||
        lower.startsWith("vivaldi://") ||
        lower.startsWith("about:") ||
        lower.startsWith("view-source:") ||
        lower.startsWith("devtools://") ||
        lower.startsWith("https://chrome.google.com/webstore") ||
        lower.startsWith("https://chromewebstore.google.com") ||
        lower.startsWith("https://microsoftedge.microsoft.com/addons") ||
        lower.startsWith("https://addons.mozilla.org")
    );
}

// ─── Wait for a tab to finish loading ────────────────────────────────────────
function waitForTabLoad(tabId, timeoutMs = 20000) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            chrome.tabs.onUpdated.removeListener(listener);
            resolve();
        };
        const listener = (id, info) => {
            if (id === tabId && info.status === "complete") finish();
        };
        const timer = setTimeout(finish, timeoutMs);
        chrome.tabs.onUpdated.addListener(listener);
        chrome.tabs.get(tabId, (tab) => {
            if (!chrome.runtime.lastError && tab && tab.status === "complete") finish();
        });
    });
}

// ─── Multi-Frame Content Script Injection & Observation ──────────────────────
async function injectAllFrames(tabId) {
    try {
        await chrome.scripting.executeScript({
            target: { tabId, allFrames: true },
            files: ["content.js"]
        });
        await sleep(250);
    } catch (e) {
        // Fallback to top frame only if an individual child frame rejects injection
        try {
            await chrome.scripting.executeScript({
                target: { tabId },
                files: ["content.js"]
            });
            await sleep(250);
        } catch (e2) { /* restricted */ }
    }
}

async function observeTab(tabId) {
    const tab = await chrome.tabs.get(tabId);
    if (!tab) throw new Error("Active tab no longer exists.");

    if (isRestrictedUrl(tab.url)) {
        return {
            restricted: true,
            url: tab.url || "about:blank",
            title: tab.title || "Restricted Browser Page",
            scroll: { scrollY: 0, scrollHeight: 0, viewportHeight: 0, percent: 0 },
            focused: "",
            html: "This is a browser internal or restricted page that extensions cannot read. Use the 'navigate' action with an https:// URL to open a website, or 'fail' if the task cannot leave this page.",
            elements: ""
        };
    }

    const runObserve = async (allFrames = true) => {
        return await chrome.scripting.executeScript({
            target: allFrames ? { tabId, allFrames: true } : { tabId },
            func: () => (window.__ghostAgent ? window.__ghostAgent.observe() : null)
        });
    };

    let results;
    try {
        results = await runObserve(true);
    } catch (e) {
        await injectAllFrames(tabId);
        try {
            results = await runObserve(true);
        } catch (e2) {
            // Fallback to top frame only if a sandboxed subframe rejects allFrames
            results = await runObserve(false);
        }
    }

    // If any frame was missing __ghostAgent, inject and retry once
    if (Array.isArray(results) && results.some((r) => r && r.result === null)) {
        await injectAllFrames(tabId);
        try {
            results = await runObserve(true);
        } catch (e) {
            results = await runObserve(false);
        }
    }

    if (!Array.isArray(results) || results.length === 0) {
        throw new Error("Could not observe any frame on this page.");
    }

    const topEntry = results.find((r) => r.frameId === 0 && r.result) || results.find((r) => r.result);
    if (!topEntry || !topEntry.result) {
        throw new Error("Page returned no observation data.");
    }

    const main = topEntry.result;
    const prefixElements = (rawText, frameId) => {
        if (!rawText) return [];
        return rawText.split("\n").filter(Boolean).map((line) => {
            return line.replace(/^(el_\d+:)/, `f${frameId}_$1`);
        });
    };

    const mergedLines = prefixElements(main.elements, topEntry.frameId);
    const extraTexts = [];

    for (const entry of results) {
        if (!entry || !entry.result || entry.frameId === topEntry.frameId) continue;
        const r = entry.result;
        const frameLines = prefixElements(r.elements, entry.frameId);
        if (frameLines.length > 0) {
            const label = (r.title || r.url || `frame ${entry.frameId}`).slice(0, 60);
            mergedLines.push(`--- [iframe: ${label}] ---`);
            mergedLines.push(...frameLines.slice(0, 35));
        }
        if (r.html && r.html.trim().length > 20) {
            extraTexts.push(`[iframe content]: ${r.html.trim().slice(0, 1200)}`);
        }
    }

    const combinedHtml = [main.html || "", ...extraTexts].filter(Boolean).join("\n\n").slice(0, 9000);

    return {
        restricted: false,
        url: main.url || tab.url || "",
        title: main.title || tab.title || "",
        windowId: tab.windowId,
        scroll: main.scroll || { scrollY: 0, scrollHeight: 0, viewportHeight: 0, percent: 0 },
        focused: main.focused || "",
        html: combinedHtml,
        elements: mergedLines.slice(0, 165).join("\n")
    };
}

// ─── Execute Action (handles background actions, frames, and new tabs) ───────
async function executeTabAction(tabId, actionObj) {
    const act = actionObj.action;

    if (act === "navigate") {
        let url = (actionObj.text || "").trim();
        if (!url) throw new Error("No URL provided for navigate.");
        if (!/^https?:\/\//i.test(url)) url = "https://" + url;
        await chrome.tabs.update(tabId, { url });
        await waitForTabLoad(tabId, 20000);
        await sleep(500);
        return { success: true, message: `Navigated to ${url}`, tabId };
    }

    if (act === "go_back") {
        await chrome.tabs.goBack(tabId);
        await waitForTabLoad(tabId, 15000);
        await sleep(400);
        return { success: true, message: "Went back", tabId };
    }

    if (act === "wait") {
        const ms = Math.min(5000, Math.max(500, parseInt(actionObj.text, 10) || 2000));
        await sleep(ms);
        return { success: true, message: `Waited ${ms}ms`, tabId };
    }

    // Parse frame-aware element ID: f<frameId>_el_<num> or fallback to frame 0
    let frameId = 0;
    let localId = actionObj.element_id || null;
    if (typeof localId === "string") {
        const m = localId.match(/^f(\d+)_(el_\d+)$/);
        if (m) {
            frameId = Number(m[1]);
            localId = m[2];
        }
    }

    // Listen for newly opened tabs (target="_blank" / window.open)
    let createdTabId = null;
    const onTabCreated = (newTab) => {
        if (newTab.openerTabId === tabId && !createdTabId) {
            createdTabId = newTab.id;
        }
    };
    chrome.tabs.onCreated.addListener(onTabCreated);

    try {
        const execRes = await chrome.scripting.executeScript({
            target: { tabId, frameIds: [frameId] },
            func: (a, id, txt) => {
                if (!window.__ghostAgent) {
                    throw new Error("Content script not loaded in target frame.");
                }
                return window.__ghostAgent.execute(a, id, txt);
            },
            args: [act, localId, actionObj.text ?? null]
        });

        const msg = execRes?.[0]?.result || "Executed";
        await sleep(900);

        // If the action opened a new tab, follow it
        if (createdTabId) {
            await waitForTabLoad(createdTabId, 15000);
            try { await chrome.tabs.update(createdTabId, { active: true }); } catch (e) {}
            await sleep(400);
            return { success: true, message: `${msg} (opened new tab)`, tabId: createdTabId, switchedTab: true };
        }

        await waitForTabLoad(tabId, 8000);
        return { success: true, message: msg, tabId };
    } catch (e) {
        // If frame was destroyed mid-action due to immediate navigation, treat as navigation
        if (/frame.*removed|cannot find.*frame|back\/forward cache/i.test(e.message || "")) {
            await waitForTabLoad(tabId, 10000);
            return { success: true, message: "Triggered navigation", tabId };
        }
        throw e;
    } finally {
        chrome.tabs.onCreated.removeListener(onTabCreated);
    }
}

// ─── Optional Screenshot Capture for Vision Mode ─────────────────────────────
async function captureScreenshot(windowId) {
    try {
        return await chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 65 });
    } catch (e) {
        return null;
    }
}

// ─── Main Mission Runner ─────────────────────────────────────────────────────
async function runMission(goal, targetUrl) {
    const myId = ++activeMissionId;
    missionActive = true;
    missionLog = [];
    currentGoal = goal;
    currentUrl = targetUrl || "";

    const settings = await chrome.storage.local.get(["maxSteps", "enableVision"]);
    const MAX_STEPS = Math.min(50, Math.max(5, Number(settings.maxSteps) || 20));
    const visionEnabled = Boolean(settings.enableVision);
    currentMaxSteps = MAX_STEPS;

    const cancelled = () => myId !== activeMissionId || !missionActive;

    const log = (msg, stepNum = missionLog.length) => {
        if (cancelled()) return;
        missionLog.push(msg);
        broadcastStatus(stepNum, "running", missionLog);
        console.log("[Agent Ghost]", msg);
    };

    const finish = (status, title, message, meta = null) => {
        missionActive = false;
        const reportMeta = meta || {
            status,
            goal,
            url: currentUrl || "",
            steps: missionLog.length,
            timestamp: new Date().toISOString()
        };
        if (status === "done" || status === "failed") {
            chrome.storage.local.set({ lastReport: message, lastReportMeta: reportMeta });
        }
        broadcastStatus(missionLog.length, status, missionLog, message, reportMeta);
        sendNotification(title, String(message).replace(/[#*`]/g, "").substring(0, 150));
    };

    try {
        log("Initializing agent...", 0);

        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        let tabId = tabs[0]?.id;

        if (!tabId) {
            const newTab = await chrome.tabs.create({ url: targetUrl || "https://www.google.com" });
            tabId = newTab.id;
            await waitForTabLoad(tabId);
        } else if (targetUrl) {
            log(`Navigating to ${targetUrl}...`, 0);
            await chrome.tabs.update(tabId, { url: targetUrl });
            await waitForTabLoad(tabId);
            await sleep(400);
        }
        if (cancelled()) return;

        const history = [];
        let lastPageData = null;

        for (let step = 1; step <= MAX_STEPS; step++) {
            if (cancelled()) return;
            log(`Step ${step}/${MAX_STEPS}: Observing page...`, step);

            let pageData;
            try {
                pageData = await observeTab(tabId);
                lastPageData = pageData;
                currentUrl = pageData.url || "";
            } catch (e) {
                return finish("failed", "Mission Failed 👻",
                    formatFinalReport("failed", `Cannot access this page (${e.message}). Try navigating to a normal website URL.`, goal, lastPageData, history));
            }
            if (cancelled()) return;

            let screenshotUrl = null;
            if (visionEnabled && !pageData.restricted && pageData.windowId) {
                screenshotUrl = await captureScreenshot(pageData.windowId);
            }

            // Detect repeated / failing actions to warn the LLM
            let stuckHint = "";
            if (history.length >= 2) {
                const last = history[history.length - 1];
                const prev = history[history.length - 2];
                if (last.sig === prev.sig && last.url === prev.url) {
                    stuckHint = "WARNING: You repeated the exact same action twice on the same URL without progress. Try a DIFFERENT element, scroll, press_key (e.g. Escape or Enter), navigate, or finish.";
                } else if (!last.ok) {
                    stuckHint = `WARNING: Your last action failed (${last.outcome}). Do NOT repeat it — choose a different element or action.`;
                }
            }

            log(`Step ${step}/${MAX_STEPS}: Thinking...`, step);
            let action;
            try {
                action = await getLLMAction(goal, pageData, history, stuckHint, screenshotUrl);
            } catch (e) {
                return finish("failed", "Mission Failed 👻",
                    formatFinalReport("failed", e.message, goal, lastPageData, history));
            }
            if (cancelled()) return;

            if (!action || typeof action.action !== "string") {
                return finish("failed", "Mission Failed 👻",
                    formatFinalReport("failed", "AI returned an invalid action structure.", goal, lastPageData, history));
            }

            const actName = action.action.toLowerCase().trim();
            log(`Step ${step}/${MAX_STEPS}: [${actName}] ${action.thought || "(no reasoning)"}`, step);

            if (actName === "done") {
                const formatted = formatFinalReport("done", action.report, goal, pageData, history);
                return finish("done", "Mission Complete! 👻✅", formatted, {
                    status: "done",
                    goal,
                    url: pageData.url || currentUrl,
                    title: pageData.title || "",
                    steps: history.length + 1,
                    timestamp: new Date().toISOString()
                });
            }
            if (actName === "fail") {
                const formatted = formatFinalReport("failed", action.report || "Agent determined the goal cannot be achieved.", goal, pageData, history);
                return finish("failed", "Mission Failed 👻", formatted, {
                    status: "failed",
                    goal,
                    url: pageData.url || currentUrl,
                    title: pageData.title || "",
                    steps: history.length + 1,
                    timestamp: new Date().toISOString()
                });
            }

            const allowedActions = new Set([
                "click", "type", "select", "scroll", "hover", "press_key", "navigate", "go_back", "wait"
            ]);
            if (!allowedActions.has(actName)) {
                history.push({
                    step,
                    action: actName,
                    element_id: action.element_id,
                    text: action.text,
                    url: pageData.url,
                    sig: `${actName}|${action.element_id}|${action.text}`,
                    ok: false,
                    outcome: `Unknown action "${actName}"`
                });
                log(`Step ${step}/${MAX_STEPS}: Unknown action "${actName}" — skipping.`, step);
                continue;
            }

            try {
                const res = await executeTabAction(tabId, { ...action, action: actName });
                if (res.switchedTab && res.tabId) {
                    tabId = res.tabId;
                    log(`Step ${step}/${MAX_STEPS}: Followed new tab.`, step);
                }
                history.push({
                    step,
                    action: actName,
                    element_id: action.element_id,
                    text: action.text,
                    url: pageData.url,
                    sig: `${actName}|${action.element_id}|${action.text}`,
                    ok: true,
                    outcome: res.message || "OK"
                });
            } catch (e) {
                log(`Step ${step}/${MAX_STEPS}: Action error — ${e.message}`, step);
                history.push({
                    step,
                    action: actName,
                    element_id: action.element_id,
                    text: action.text,
                    url: pageData.url,
                    sig: `${actName}|${action.element_id}|${action.text}`,
                    ok: false,
                    outcome: `ERROR: ${e.message}`
                });
            }
        }

        finish("failed", "Mission Failed 👻",
            formatFinalReport(
                "failed",
                `Reached the maximum of ${MAX_STEPS} steps without completing the goal. You can increase Max Steps in Settings.`,
                goal,
                lastPageData,
                history
            ));
    } catch (e) {
        if (!cancelled()) {
            finish("failed", "Mission Failed 👻",
                formatFinalReport("failed", `Unexpected error: ${e.message}`, goal, null, []));
        }
    }
}

// ─── Structured Final Report Builder ─────────────────────────────────────────
function stringifyReportValue(val) {
    if (val === null || val === undefined) return "";
    if (typeof val === "string") return val.replace(/\\n/g, "\n").trim();
    if (Array.isArray(val)) {
        return val.map((item) => `- ${stringifyReportValue(item)}`).join("\n");
    }
    if (typeof val === "object") {
        return Object.entries(val)
            .map(([k, v]) => `- **${k}**: ${stringifyReportValue(v)}`)
            .join("\n");
    }
    return String(val).trim();
}

function formatFinalReport(status, rawReport, goal, pageData, history) {
    const body = stringifyReportValue(rawReport);
    const stepsCount = Array.isArray(history) ? history.length : 0;
    const url = pageData?.url || "";
    const title = pageData?.title || "";

    if (status === "done") {
        const mainBody = body || "Mission completed successfully.";
        const hasFooterInfo = url && mainBody.includes(url);
        const sections = [mainBody];
        if (!hasFooterInfo) {
            const metaLines = [`---`, `**Mission Details**`, `- **Goal:** ${goal}`];
            if (title) metaLines.push(`- **Final Page:** ${title}`);
            if (url) metaLines.push(`- **URL:** ${url}`);
            metaLines.push(`- **Actions Taken:** ${stepsCount}`);
            sections.push(metaLines.join("\n"));
        }
        return sections.join("\n\n");
    }

    // Failed or max-steps report: explain why + summarize partial progress
    const parts = [
        `## Reason`,
        body || "The agent could not complete the goal.",
        ``,
        `## Mission Info`,
        `- **Goal:** ${goal}`
    ];
    if (title) parts.push(`- **Last Page:** ${title}`);
    if (url) parts.push(`- **URL:** ${url}`);
    parts.push(`- **Steps Completed:** ${stepsCount}`);

    if (Array.isArray(history) && history.length > 0) {
        parts.push(``, `## Recent Actions`);
        history.slice(-5).forEach((h) => {
            parts.push(`- Step ${h.step}: \`${h.action}\` (${h.outcome})`);
        });
    }

    const preview = (pageData?.html || "").replace(/\s+/g, " ").trim().slice(0, 320);
    if (preview) {
        parts.push(``, `## Last Page Snapshot`, preview + (pageData.html.length > 320 ? "…" : ""));
    }
    return parts.join("\n");
}

// ─── Desktop Notifications ───────────────────────────────────────────────────
function sendNotification(title, message) {
    try {
        chrome.notifications.create({
            type: "basic",
            iconUrl: "icon.png",
            title,
            message: message || ""
        });
    } catch (e) { /* non-fatal */ }
}

// ─── Prompt Builder ──────────────────────────────────────────────────────────
function buildPrompt(goal, pageData, history, stuckHint) {
    const historyStr = history && history.length
        ? history.slice(-10).map((h) =>
            `Step ${h.step}: ${h.action}(${h.element_id || ""}${h.text ? `, ${JSON.stringify(h.text)}` : ""}) -> ${h.outcome}`
        ).join("\n")
        : "None";

    const sc = pageData.scroll || {};
    const scrollLine = sc.scrollHeight
        ? `Scroll: ${sc.scrollY}px / ${sc.scrollHeight}px (${sc.percent || 0}%, viewport ${sc.viewportHeight}px)`
        : "Scroll: top";

    return `You are an autonomous web browser agent. Output ONLY a single raw JSON object (no markdown fences, no commentary).

GOAL: ${goal}

CURRENT PAGE:
URL: ${pageData.url || "unknown"}
Title: ${pageData.title || "unknown"}
${scrollLine}${pageData.focused ? `\nFocused: ${pageData.focused}` : ""}

PREVIOUS STEPS:
${historyStr}
${stuckHint ? `\n${stuckHint}\n` : ""}
INTERACTIVE ELEMENTS (use exact id, e.g. f0_el_3):
${pageData.elements || "(none visible)"}

PAGE TEXT:
${pageData.html || "(empty)"}

Respond with ONE JSON object matching this schema:
{"thought": "brief reasoning", "action": "click|type|select|scroll|hover|press_key|navigate|go_back|wait|done|fail", "element_id": "id_or_null", "text": "value_or_null", "report": "final_answer_if_done_or_fail_else_null"}

Action reference:
- click: click element_id
- type: type "text" into element_id (append "\\n" to submit/press Enter)
- select: choose option matching "text" inside <select> element_id
- scroll: "text" = "down" | "up" | "top" | "bottom" (optionally element_id to scroll inside a panel)
- hover: hover over element_id (reveals hover menus)
- press_key: press "text" key ("Enter", "Escape", "Tab", "ArrowDown", etc.)
- navigate: go to URL in "text" (must be https:// or http://)
- go_back: go back to previous page
- wait: pause "text" ms (e.g. "2000") for dynamic content to load
- done: goal achieved — write a clear, well-structured Markdown report in "report" containing: (1) a direct answer/summary under "## Summary", (2) key findings or extracted data as bullet points, and (3) any relevant links/caveats.
- fail: impossible — explain clearly why in "report" and note what was tried.

Rules:
- Never click [disabled] elements.
- Dismiss blocking cookie banners/modals if they prevent progress (click accept/close or press_key "Escape").
- If desired content or buttons aren't visible yet, scroll "down".`;
}

// ─── Balanced JSON Extractor (handles prose, markdown fences, trailing commas) ─
function extractJson(content) {
    if (typeof content !== "string" || !content.trim()) {
        throw new Error("AI returned an empty response.");
    }
    let cleaned = content.trim();
    const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch) cleaned = fenceMatch[1].trim();

    const start = cleaned.indexOf("{");
    if (start === -1) throw new Error(`No JSON found in AI response: ${content.slice(0, 200)}`);

    // Scan balanced braces outside string literals
    let depth = 0;
    let inString = false;
    let escaped = false;
    let end = -1;
    for (let i = start; i < cleaned.length; i++) {
        const ch = cleaned[i];
        if (inString) {
            if (escaped) escaped = false;
            else if (ch === "\\") escaped = true;
            else if (ch === '"') inString = false;
        } else {
            if (ch === '"') inString = true;
            else if (ch === "{") depth++;
            else if (ch === "}") {
                depth--;
                if (depth === 0) {
                    end = i;
                    break;
                }
            }
        }
    }

    const candidate = end !== -1 ? cleaned.slice(start, end + 1) : cleaned.slice(start);
    try {
        return JSON.parse(candidate);
    } catch (e) {
        try {
            return JSON.parse(candidate.replace(/,\s*([}\]])/g, "$1"));
        } catch (e2) {
            throw new Error(`Could not parse AI JSON: ${candidate.slice(0, 200)}`);
        }
    }
}

// ─── fetch with timeout + retry on 429 / 5xx ───────────────────────────────────
async function fetchJson(url, options, { retries = 2, timeoutMs = 60000 } = {}) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let resp;
        try {
            resp = await fetch(url, { ...options, signal: controller.signal });
        } catch (e) {
            clearTimeout(timer);
            lastErr = e.name === "AbortError"
                ? new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`)
                : new Error(`Network error: ${e.message}`);
            if (attempt < retries) { await sleep(800 * (attempt + 1)); continue; }
            throw lastErr;
        }
        clearTimeout(timer);
        if (resp.ok) return await resp.json();

        const body = await resp.text().catch(() => "");
        if ((resp.status === 429 || resp.status >= 500) && attempt < retries) {
            await sleep(1000 * (attempt + 1));
            continue;
        }
        const detail = body ? `: ${body.slice(0, 300)}` : "";
        const err = new Error(`HTTP ${resp.status}${detail}`);
        err.status = resp.status;
        throw err;
    }
    throw lastErr || new Error("Request failed");
}

// ─── Provider Callers (with automatic text-only fallback if vision unsupported) ─
async function callOpenAICompatible(endpoint, apiKey, model, prompt, extraHeaders = {}, screenshotUrl = null) {
    const send = async (withImage) => {
        const userContent = (withImage && screenshotUrl)
            ? [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: screenshotUrl } }
              ]
            : prompt;

        const headers = { "Content-Type": "application/json", ...extraHeaders };
        if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

        const data = await fetchJson(endpoint, {
            method: "POST",
            headers,
            body: JSON.stringify({ model, messages: [{ role: "user", content: userContent }], temperature: 0.1 })
        });
        const content = data?.choices?.[0]?.message?.content;
        if (typeof content !== "string") {
            throw new Error(`Unexpected response: ${JSON.stringify(data).slice(0, 200)}`);
        }
        return content;
    };

    try {
        return await send(Boolean(screenshotUrl));
    } catch (e) {
        if (screenshotUrl && (e.status === 400 || e.status === 415 || e.status === 422)) {
            return await send(false);
        }
        throw e;
    }
}

async function callAnthropic(apiKey, model, prompt, screenshotUrl = null) {
    const send = async (withImage) => {
        const contentPayload = (withImage && screenshotUrl && screenshotUrl.includes(","))
            ? [
                {
                    type: "image",
                    source: {
                        type: "base64",
                        media_type: "image/jpeg",
                        data: screenshotUrl.split(",")[1]
                    }
                },
                { type: "text", text: prompt }
              ]
            : [{ type: "text", text: prompt }];

        const data = await fetchJson("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: {
                "x-api-key": apiKey,
                "anthropic-version": "2023-06-01",
                "anthropic-dangerous-direct-browser-access": "true",
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                model, max_tokens: 1024, temperature: 0.1,
                messages: [{ role: "user", content: contentPayload }]
            })
        });
        const content = data?.content?.[0]?.text;
        if (typeof content !== "string") {
            throw new Error(`Unexpected Anthropic response: ${JSON.stringify(data).slice(0, 200)}`);
        }
        return content;
    };

    try {
        return await send(Boolean(screenshotUrl));
    } catch (e) {
        if (screenshotUrl && (e.status === 400 || e.status === 422)) {
            return await send(false);
        }
        throw e;
    }
}

async function callGemini(apiKey, model, prompt, screenshotUrl = null) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const send = async (withImage) => {
        const parts = [{ text: prompt }];
        if (withImage && screenshotUrl && screenshotUrl.includes(",")) {
            parts.push({
                inlineData: {
                    mimeType: "image/jpeg",
                    data: screenshotUrl.split(",")[1]
                }
            });
        }
        const data = await fetchJson(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.1 } })
        });
        if (data?.promptFeedback?.blockReason) {
            throw new Error(`Gemini blocked the request: ${data.promptFeedback.blockReason}`);
        }
        const content = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (typeof content !== "string") {
            throw new Error(`Unexpected Gemini response: ${JSON.stringify(data).slice(0, 200)}`);
        }
        return content;
    };

    try {
        return await send(Boolean(screenshotUrl));
    } catch (e) {
        if (screenshotUrl && e.status === 400) {
            return await send(false);
        }
        throw e;
    }
}

// ─── Smart Built-in Offline / Heuristic Demo Agent ───────────────────────────
function getMockLLMAction(goal, pageData, history) {
    const step = history.length + 1;
    const goalLower = (goal || "").toLowerCase();

    // If on a restricted page (e.g. chrome://newtab), navigate to a URL in goal or Google
    if (pageData.restricted) {
        const urlMatch = goal.match(/https?:\/\/[^\s]+/i) || goal.match(/\b([a-z0-9-]+\.(?:com|org|net|io|dev|ai|edu|gov))\b/i);
        const dest = urlMatch
            ? (/^https?:\/\//i.test(urlMatch[0]) ? urlMatch[0] : `https://${urlMatch[0]}`)
            : "https://www.google.com";
        return {
            thought: `On restricted browser page; navigating to ${dest}.`,
            action: "navigate",
            element_id: null,
            text: dest,
            report: null
        };
    }

    const lines = (pageData.elements || "").split("\n").filter(Boolean);
    const elements = lines.map((line) => {
        const match = line.match(/^(f\d+_el_\d+):\s*\[([^\]]+)\]\s*"([^"]*)"(.*)$/);
        if (!match) return null;
        return {
            id: match[1],
            kind: match[2].toLowerCase(),
            label: match[3],
            labelLower: match[3].toLowerCase(),
            meta: match[4] || "",
            disabled: (match[4] || "").includes("disabled")
        };
    }).filter((el) => el && !el.disabled);

    const stopWords = new Set([
        "the", "and", "for", "with", "that", "this", "from", "into", "what", "find",
        "search", "look", "tell", "about", "latest", "page", "site", "open", "click",
        "goto", "please", "summarize", "summary", "check", "show"
    ]);
    const keywords = goalLower
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 2 && !stopWords.has(w));

    const usedIds = new Set(history.map((h) => h.element_id).filter(Boolean));

    // Step 1: Check if goal mentions a specific domain we aren't on yet
    if (step === 1) {
        const domainMatch = goal.match(/\b([a-z0-9-]+\.(?:com|org|net|io|dev|ai|edu|gov))\b/i);
        if (domainMatch && !(pageData.url || "").toLowerCase().includes(domainMatch[1].toLowerCase())) {
            return {
                thought: `Goal mentions ${domainMatch[1]}; navigating there first.`,
                action: "navigate",
                element_id: null,
                text: `https://${domainMatch[1]}`,
                report: null
            };
        }
    }

    // Look for search input if we haven't typed yet
    const alreadyTyped = history.some((h) => h.action === "type" && h.ok);
    if (!alreadyTyped) {
        const searchBox = elements.find((el) =>
            (el.kind.startsWith("input:search") || el.kind.startsWith("input:text") ||
             el.kind === "textarea" || el.kind.includes("searchbox") || el.kind.includes("combobox")) &&
            (el.labelLower.includes("search") || el.labelLower.includes("query") ||
             el.labelLower.includes("find") || el.labelLower.includes("ask") ||
             el.meta.toLowerCase().includes("search"))
        );
        if (searchBox) {
            const cleanQuery = keywords.length ? keywords.join(" ") : goal;
            return {
                thought: `Found search input "${searchBox.label}". Typing "${cleanQuery}" and submitting.`,
                action: "type",
                element_id: searchBox.id,
                text: cleanQuery + "\n",
                report: null
            };
        }
    }

    // Dismiss cookie/consent banners if present
    if (step <= 2) {
        const cookieBtn = elements.find((el) =>
            !usedIds.has(el.id) &&
            (el.kind === "button" || el.kind.includes("role=button")) &&
            /\b(accept all|accept cookies|i agree|got it|dismiss|close)\b/i.test(el.labelLower)
        );
        if (cookieBtn) {
            return {
                thought: `Dismissing banner/modal by clicking "${cookieBtn.label}".`,
                action: "click",
                element_id: cookieBtn.id,
                text: null,
                report: null
            };
        }
    }

    // Score interactive links/buttons against goal keywords (skip nav boilerplate)
    if (step <= 3 && keywords.length > 0) {
        const scored = elements
            .filter((el) => !usedIds.has(el.id) && (el.kind === "a" || el.kind === "button" || el.kind.includes("role=")))
            .filter((el) => !/^(skip to|sign in|log in|menu|home)$/i.test(el.labelLower))
            .map((el) => {
                let score = 0;
                for (const kw of keywords) {
                    if (el.labelLower.includes(kw)) score += 3;
                }
                if (!el.meta.includes("offscreen")) score += 1;
                return { el, score };
            })
            .filter((x) => x.score >= 3)
            .sort((a, b) => b.score - a.score);

        if (scored.length > 0) {
            const pick = scored[0].el;
            return {
                thought: `Clicking best matching element "${pick.label}".`,
                action: "click",
                element_id: pick.id,
                text: null,
                report: null
            };
        }
    }

    // Extract clean, deduplicated sentences/lines matched to goal keywords
    const rawLines = (pageData.html || "")
        .split(/\n+/)
        .map((l) => l.replace(/\s+/g, " ").trim())
        .filter((l) => l.length > 25 && !/^(cookie|privacy|sign in|log in|menu|skip to)/i.test(l));
    const uniqueLines = Array.from(new Set(rawLines));
    const matchedLines = keywords.length
        ? uniqueLines.filter((l) => keywords.some((kw) => l.toLowerCase().includes(kw))).slice(0, 6)
        : [];
    const findings = (matchedLines.length ? matchedLines : uniqueLines.slice(0, 6))
        .map((l) => `- ${l.slice(0, 240)}`);

    const actionsSummary = history.length
        ? history.map((h) => `- Step ${h.step}: \`${h.action}\` → ${h.outcome}`).join("\n")
        : "- Observed current page directly";

    return {
        thought: "Gathered relevant page content. Compiling Demo Agent report.",
        action: "done",
        element_id: null,
        text: null,
        report: [
            `## Summary`,
            findings.length
                ? `Completed mission for **${goal}** on **${pageData.title || pageData.url}**.`
                : `Visited **${pageData.title || pageData.url}**, though little readable text was found.`,
            ``,
            `## Key Findings`,
            findings.length ? findings.join("\n") : `- No readable body text extracted on this page.`,
            ``,
            `## Actions Taken`,
            actionsSummary,
            ``,
            `---`,
            `- **URL:** ${pageData.url}`,
            `- **Mode:** Built-in Demo Agent *(add an AI provider key in Settings for deeper reasoning and synthesis)*`
        ].join("\n")
    };
}

// ─── Provider Router ─────────────────────────────────────────────────────────
async function getLLMAction(goal, pageData, history, stuckHint, screenshotUrl) {
    const { apiKey, apiModel, customBaseUrl } = await chrome.storage.local.get([
        "apiKey", "apiModel", "customBaseUrl"
    ]);
    const model = apiModel || "mock/simulated-agent";

    if (model === "mock/simulated-agent") {
        return getMockLLMAction(goal, pageData, history);
    }

    const key = (apiKey || "").trim();
    const isCustomLocal = model.startsWith("custom/") &&
        /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(customBaseUrl || "");

    if (!key && !isCustomLocal) {
        throw new Error("No API key set. Open Settings and add the API key for your selected provider.");
    }

    const prompt = buildPrompt(goal, pageData, history, stuckHint);

    if (model.startsWith("openrouter/")) {
        return extractJson(await callOpenAICompatible(
            "https://openrouter.ai/api/v1/chat/completions", key, model.slice("openrouter/".length), prompt,
            { "HTTP-Referer": "https://agentghost.local", "X-Title": "Agent Ghost" }, screenshotUrl
        ));
    }
    if (model.startsWith("openai/")) {
        return extractJson(await callOpenAICompatible(
            "https://api.openai.com/v1/chat/completions", key, model.slice("openai/".length), prompt,
            {}, screenshotUrl
        ));
    }
    if (model.startsWith("groq/")) {
        return extractJson(await callOpenAICompatible(
            "https://api.groq.com/openai/v1/chat/completions", key, model.slice("groq/".length), prompt,
            {}, screenshotUrl
        ));
    }
    if (model.startsWith("deepseek/")) {
        return extractJson(await callOpenAICompatible(
            "https://api.deepseek.com/v1/chat/completions", key, model.slice("deepseek/".length), prompt,
            {}, screenshotUrl
        ));
    }
    if (model.startsWith("custom/")) {
        const base = (customBaseUrl || "").trim().replace(/\/+$/, "");
        if (!base || !/^https?:\/\//i.test(base)) {
            throw new Error("Custom Base URL is missing or invalid. Set it in Settings (e.g. http://localhost:11434/v1).");
        }
        return extractJson(await callOpenAICompatible(
            `${base}/chat/completions`, key, model.slice("custom/".length), prompt,
            {}, screenshotUrl
        ));
    }
    if (model.startsWith("anthropic/")) {
        return extractJson(await callAnthropic(key, model.slice("anthropic/".length), prompt, screenshotUrl));
    }
    if (model.startsWith("gemini/")) {
        return extractJson(await callGemini(key, model.slice("gemini/".length), prompt, screenshotUrl));
    }

    throw new Error(`Unsupported model: ${model}`);
}

// ─── Install Defaults ────────────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === "install") {
        chrome.storage.local.set({
            apiModel: "mock/simulated-agent",
            maxSteps: 20,
            enableVision: false
        });
    }
});

// ─── Message Listener ────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "START_MISSION") {
        if (missionActive) {
            sendResponse({ status: "already_running" });
            return false;
        }
        runMission(message.goal, message.targetUrl);
        sendResponse({ status: "started" });
    } else if (message.type === "CANCEL_MISSION") {
        activeMissionId++;
        missionActive = false;
        missionLog.push("Mission cancelled by user.");
        broadcastStatus(missionLog.length, "cancelled", missionLog);
        sendResponse({ status: "cancelled" });
    } else if (message.type === "GET_STATUS") {
        sendResponse({
            active: missionActive,
            status: missionStatus,
            step: missionLog.length,
            maxSteps: currentMaxSteps,
            log: missionLog,
            goal: currentGoal,
            currentUrl
        });
    }
    return false;
});
