// popup.js - Agent Ghost UI Controller

document.addEventListener('DOMContentLoaded', () => {
    const VALID_PROVIDERS = ['openai', 'gemini', 'anthropic', 'openrouter', 'groq', 'deepseek', 'custom', 'mock'];

    // ── Tab Switching ──────────────────────────────────────────────────
    function switchTab(name) {
        document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
        document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
        document.getElementById(`tab${name}`).classList.add('active');
        document.getElementById(`view${name}`).classList.add('active');
    }

    document.getElementById('tabMission').addEventListener('click', () => switchTab('Mission'));
    document.getElementById('tabExecution').addEventListener('click', () => switchTab('Execution'));
    document.getElementById('tabReport').addEventListener('click', () => switchTab('Report'));
    document.getElementById('tabSettings').addEventListener('click', () => switchTab('Settings'));

    // ── Model / Custom Endpoint UI Helpers ─────────────────────────────
    function getSelectedModel() {
        const sel = document.getElementById('apiModel').value;
        return sel === '__custom__'
            ? document.getElementById('customModel').value.trim()
            : sel;
    }

    function providerFromModel(model) {
        if (!model) return 'unknown';
        const slash = model.indexOf('/');
        if (slash < 1) return 'unknown';
        const prefix = model.slice(0, slash);
        return VALID_PROVIDERS.includes(prefix) ? prefix : 'unknown';
    }

    function toggleCustomFields() {
        const isCustom = document.getElementById('apiModel').value === '__custom__';
        document.getElementById('customModelWrap').style.display = isCustom ? 'block' : 'none';
        const model = getSelectedModel();
        document.getElementById('customBaseUrlWrap').style.display =
            (isCustom && providerFromModel(model) === 'custom') ? 'block' : 'none';
    }

    function validateModel(model) {
        if (!model) return 'Please enter a custom model ID.';
        const slash = model.indexOf('/');
        if (slash < 1) return 'Model must be in the form provider/model.';
        const provider = model.slice(0, slash);
        if (!VALID_PROVIDERS.includes(provider)) {
            return `Provider must be one of: ${VALID_PROVIDERS.join(', ')}.`;
        }
        if (!model.slice(slash + 1)) return 'Model name after the provider is missing.';
        if (provider === 'custom') {
            const base = document.getElementById('customBaseUrl').value.trim();
            if (!base || !/^https?:\/\//i.test(base)) {
                return 'Custom Base URL must start with http:// or https:// (e.g. http://localhost:11434/v1).';
            }
        }
        return null;
    }

    function updateDemoBanner() {
        const banner = document.getElementById('demoBanner');
        const model = getSelectedModel();
        banner.style.display = (model === 'mock/simulated-agent') ? 'block' : 'none';
    }

    function updateStatusUI(active, statusText = '', step = 0, maxSteps = 20) {
        const badge = document.getElementById('statusBadge');
        const txt = document.getElementById('statusText');
        const deployBtn = document.getElementById('deployBtn');
        const cancelBtn = document.getElementById('cancelBtn');
        const stepCounter = document.getElementById('stepCounter');

        badge.classList.remove('running', 'failed');
        if (active) {
            badge.classList.add('running');
            txt.textContent = 'Running';
            deployBtn.disabled = true;
            cancelBtn.disabled = false;
            stepCounter.textContent = step ? `Step ${step} / ${maxSteps}` : 'Starting…';
        } else {
            if (statusText === 'failed') {
                badge.classList.add('failed');
                txt.textContent = 'Failed';
            } else if (statusText === 'done') {
                txt.textContent = 'Done';
            } else if (statusText === 'cancelled') {
                txt.textContent = 'Cancelled';
            } else {
                txt.textContent = 'Idle';
            }
            deployBtn.disabled = false;
            cancelBtn.disabled = true;
            stepCounter.textContent = '';
        }
    }

    // ── Load Saved Settings ────────────────────────────────────────────
    chrome.storage.local.get(
        ['apiKey', 'apiModel', 'customBaseUrl', 'maxSteps', 'enableVision'],
        (result) => {
            if (result.apiKey) document.getElementById('apiKey').value = result.apiKey;
            if (result.customBaseUrl) document.getElementById('customBaseUrl').value = result.customBaseUrl;
            if (result.maxSteps) document.getElementById('maxSteps').value = String(result.maxSteps);
            document.getElementById('enableVision').checked = Boolean(result.enableVision);

            const modelSelect = document.getElementById('apiModel');
            if (result.apiModel && result.apiModel !== '__custom__') {
                modelSelect.value = result.apiModel;
                if (modelSelect.value !== result.apiModel) {
                    modelSelect.value = '__custom__';
                    document.getElementById('customModel').value = result.apiModel;
                }
            } else {
                modelSelect.selectedIndex = 0;
            }

            // Only initialize default model if storage didn't have a valid one yet
            // (never overwrite a saved custom model with '__custom__')
            if (!result.apiModel || result.apiModel === '__custom__') {
                chrome.storage.local.set({ apiModel: getSelectedModel() || 'mock/simulated-agent' });
            }

            toggleCustomFields();
            updateDemoBanner();
            checkTokenBalance();
        }
    );

    // ── Restore Execution Log (from live worker, or persisted state) ───
    chrome.runtime.sendMessage({ type: "GET_STATUS" }, (response) => {
        if (chrome.runtime.lastError) response = null;
        if (response && response.active) {
            updateExecutionLog(response.log);
            updateStatusUI(true, 'running', response.step, response.maxSteps);
            switchTab('Execution');
        } else if (response && response.log && response.log.length > 0) {
            updateExecutionLog(response.log);
            updateStatusUI(false, response.status || 'idle');
        } else {
            chrome.storage.local.get('missionState', ({ missionState }) => {
                if (missionState && missionState.log && missionState.log.length) {
                    updateExecutionLog(missionState.log);
                    updateStatusUI(Boolean(missionState.active), missionState.status, missionState.step, missionState.maxSteps);
                    if (missionState.active) switchTab('Execution');
                }
            });
        }
    });

    let latestRawReport = '';

    // ── Safe Markdown-to-DOM Report Renderer (no innerHTML on report text) ──
    function appendInlineFormatted(parent, text) {
        const tokenRe = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|https?:\/\/[^\s)<>]+)/g;
        let lastIdx = 0;
        let m;
        while ((m = tokenRe.exec(text)) !== null) {
            if (m.index > lastIdx) {
                parent.appendChild(document.createTextNode(text.slice(lastIdx, m.index)));
            }
            const tok = m[0];
            if (tok.startsWith('**') && tok.endsWith('**')) {
                const el = document.createElement('strong');
                el.textContent = tok.slice(2, -2);
                parent.appendChild(el);
            } else if (tok.startsWith('*') && tok.endsWith('*')) {
                const el = document.createElement('em');
                el.textContent = tok.slice(1, -1);
                parent.appendChild(el);
            } else if (tok.startsWith('`') && tok.endsWith('`')) {
                const el = document.createElement('code');
                el.textContent = tok.slice(1, -1);
                parent.appendChild(el);
            } else if (/^https?:\/\//i.test(tok)) {
                const a = document.createElement('a');
                a.href = tok;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.textContent = tok.length > 52 ? tok.slice(0, 49) + '…' : tok;
                a.title = tok;
                parent.appendChild(a);
            }
            lastIdx = tokenRe.lastIndex;
        }
        if (lastIdx < text.length) {
            parent.appendChild(document.createTextNode(text.slice(lastIdx)));
        }
    }

    function renderReport(rawText, meta = null) {
        const text = (rawText || '').toString().trim();
        latestRawReport = text;

        const container = document.getElementById('reportText');
        const banner = document.getElementById('reportBanner');
        const bannerLabel = document.getElementById('reportBannerLabel');
        const bannerMeta = document.getElementById('reportBannerMeta');

        if (meta && meta.status) {
            banner.style.display = 'flex';
            banner.classList.remove('done', 'failed');
            if (meta.status === 'done') {
                banner.classList.add('done');
                bannerLabel.textContent = '✅ Mission Complete';
            } else if (meta.status === 'failed') {
                banner.classList.add('failed');
                bannerLabel.textContent = '❌ Mission Stopped';
            } else {
                bannerLabel.textContent = '⏳ Mission Running';
            }
            bannerMeta.textContent = meta.steps ? `${meta.steps} step${meta.steps === 1 ? '' : 's'}` : '';
        } else {
            banner.style.display = 'none';
        }

        container.replaceChildren();
        if (!text) {
            const p = document.createElement('p');
            p.textContent = 'No report available yet. Deploy a mission first!';
            container.appendChild(p);
            return;
        }

        const lines = text.split(/\r?\n/);
        let listEl = null;
        let listTag = null;

        const flushList = () => {
            if (listEl) {
                container.appendChild(listEl);
                listEl = null;
                listTag = null;
            }
        };

        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) {
                flushList();
                continue;
            }
            if (/^---+$/.test(line)) {
                flushList();
                container.appendChild(document.createElement('hr'));
                continue;
            }
            const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
            if (headingMatch) {
                flushList();
                const h = document.createElement(`h${headingMatch[1].length}`);
                appendInlineFormatted(h, headingMatch[2]);
                container.appendChild(h);
                continue;
            }
            const bulletMatch = line.match(/^(?:[-*•])\s+(.+)$/);
            if (bulletMatch) {
                if (listTag !== 'ul') {
                    flushList();
                    listTag = 'ul';
                    listEl = document.createElement('ul');
                }
                const li = document.createElement('li');
                appendInlineFormatted(li, bulletMatch[1]);
                listEl.appendChild(li);
                continue;
            }
            const numMatch = line.match(/^\d+\.\s+(.+)$/);
            if (numMatch) {
                if (listTag !== 'ol') {
                    flushList();
                    listTag = 'ol';
                    listEl = document.createElement('ol');
                }
                const li = document.createElement('li');
                appendInlineFormatted(li, numMatch[1]);
                listEl.appendChild(li);
                continue;
            }
            flushList();
            const p = document.createElement('p');
            appendInlineFormatted(p, line);
            container.appendChild(p);
        }
        flushList();
    }

    // ── Load last report ───────────────────────────────────────────────
    chrome.storage.local.get(['lastReport', 'lastReportMeta'], (result) => {
        if (result.lastReport) {
            renderReport(result.lastReport, result.lastReportMeta || null);
        }
    });

    // ── Deploy Agent ───────────────────────────────────────────────────
    function deployMission(goal, targetUrl) {
        if (!goal) {
            alert('Please enter a mission goal!');
            return;
        }
        if (targetUrl && !/^https?:\/\//i.test(targetUrl)) {
            alert('Target URL must start with http:// or https://');
            return;
        }

        chrome.storage.local.get(['apiKey', 'apiModel', 'customBaseUrl'], (result) => {
            const currentModel = result.apiModel || 'mock/simulated-agent';
            const isMock = (currentModel === 'mock/simulated-agent');
            const isCustomLocal = currentModel.startsWith('custom/') &&
                /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])/i.test(result.customBaseUrl || '');

            if (!isMock && !isCustomLocal && (!result.apiKey || !result.apiKey.trim())) {
                alert('Please add your API key in the Settings tab first.');
                switchTab('Settings');
                return;
            }

            renderReport('Mission in progress…', { status: 'running' });
            document.getElementById('executionLog').textContent = 'Initializing agent...\n';
            updateStatusUI(true, 'running', 0, Number(document.getElementById('maxSteps').value) || 20);

            chrome.runtime.sendMessage({
                type: "START_MISSION",
                goal: goal,
                targetUrl: targetUrl || null
            }, (response) => {
                if (chrome.runtime.lastError) return;
                if (response && response.status === 'already_running') {
                    alert('A mission is already running. Cancel it first.');
                }
            });

            switchTab('Execution');
        });
    }

    document.getElementById('deployBtn').addEventListener('click', () => {
        const goal = document.getElementById('missionGoal').value.trim();
        const targetUrl = document.getElementById('targetUrl').value.trim();
        deployMission(goal, targetUrl);
    });

    document.getElementById('tryDemoBtn').addEventListener('click', () => {
        const modelSelect = document.getElementById('apiModel');
        modelSelect.value = 'mock/simulated-agent';
        chrome.storage.local.set({ apiModel: 'mock/simulated-agent' });
        toggleCustomFields();
        updateDemoBanner();

        const goalEl = document.getElementById('missionGoal');
        const urlEl = document.getElementById('targetUrl');
        if (!goalEl.value.trim()) goalEl.value = 'Search for the latest AI news';
        if (!urlEl.value.trim()) urlEl.value = 'https://www.google.com';

        deployMission(goalEl.value.trim(), urlEl.value.trim());
    });

    document.getElementById('cancelBtn').addEventListener('click', () => {
        chrome.runtime.sendMessage({ type: "CANCEL_MISSION" });
        updateStatusUI(false, 'cancelled');
    });

    document.getElementById('copyReportBtn').addEventListener('click', async () => {
        const text = latestRawReport || document.getElementById('reportText').innerText;
        const btn = document.getElementById('copyReportBtn');
        try {
            await navigator.clipboard.writeText(text);
            btn.innerText = '✅ Copied!';
            setTimeout(() => { btn.innerText = '📋 Copy Report'; }, 1800);
        } catch (e) {
            btn.innerText = '❌ Copy failed';
            setTimeout(() => { btn.innerText = '📋 Copy Report'; }, 1800);
        }
    });

    // ── Save Settings ──────────────────────────────────────────────────
    document.getElementById('saveKeyBtn').addEventListener('click', () => {
        const key = document.getElementById('apiKey').value.trim();
        const model = getSelectedModel();
        const customBaseUrl = document.getElementById('customBaseUrl').value.trim();
        const maxSteps = Number(document.getElementById('maxSteps').value) || 20;
        const enableVision = document.getElementById('enableVision').checked;

        const err = validateModel(model);
        if (err) {
            alert(err);
            return;
        }

        chrome.storage.local.set({
            apiKey: key,
            apiModel: model,
            customBaseUrl,
            maxSteps,
            enableVision
        }, () => {
            const btn = document.getElementById('saveKeyBtn');
            btn.innerText = '✅ Saved!';
            updateDemoBanner();
            checkTokenBalance();
            setTimeout(() => { btn.innerHTML = '💾 Save Settings'; }, 1800);
        });
    });

    // ── Live Mission Updates ───────────────────────────────────────────
    chrome.runtime.onMessage.addListener((message) => {
        if (message.type === "MISSION_UPDATE") {
            updateExecutionLog(message.log);
            const active = (message.status === "running");
            updateStatusUI(active, message.status, message.step, message.maxSteps);

            if (message.status === "done" || message.status === "failed") {
                const fallback = (message.log && message.log.length)
                    ? message.log[message.log.length - 1]
                    : 'Mission ended.';
                renderReport(message.report || fallback, message.reportMeta || { status: message.status, steps: message.step });
                setTimeout(() => switchTab('Report'), 800);
            }
        }
    });

    // ── Provider-Aware Key & Balance Check ─────────────────────────────
    function setBalance(html) {
        document.getElementById('tokenBalance').innerHTML = html;
    }

    async function checkTokenBalance() {
        const result = await chrome.storage.local.get(['apiKey', 'apiModel', 'customBaseUrl']);
        const inputKey = document.getElementById('apiKey').value.trim();
        const key = inputKey || (result.apiKey || '').trim();
        const model = getSelectedModel() || result.apiModel;
        const provider = providerFromModel(model);

        if (provider === 'mock') {
            setBalance('<span>✅ Demo mode — ready to use (no key required)</span>');
            return;
        }

        if (provider === 'custom') {
            const base = (document.getElementById('customBaseUrl').value.trim() || result.customBaseUrl || '').replace(/\/+$/, '');
            if (!base || !/^https?:\/\//i.test(base)) {
                setBalance('<span style="color:#7c8db5">Enter Custom Base URL to check</span>');
                return;
            }
            setBalance('<span style="color:#7c8db5">Checking endpoint…</span>');
            try {
                const headers = key ? { 'Authorization': `Bearer ${key}` } : {};
                const res = await fetch(`${base}/models`, { headers });
                setBalance(res.ok
                    ? '<span>Custom endpoint reachable ✓</span>'
                    : `<span style="color:#f59e0b">Endpoint returned HTTP ${res.status}</span>`);
            } catch (e) {
                setBalance('<span style="color:#f87171">Endpoint unreachable</span>');
            }
            return;
        }

        if (!key) {
            setBalance('<span style="color:#7c8db5">Add your API key to check</span>');
            return;
        }

        setBalance('<span style="color:#7c8db5">Checking…</span>');
        try {
            if (provider === 'openrouter') {
                const res = await fetch('https://openrouter.ai/api/v1/auth/key', {
                    headers: { 'Authorization': `Bearer ${key}` }
                });
                if (!res.ok) return setBalance('<span style="color:#f87171">Invalid OpenRouter key</span>');
                const data = await res.json();
                const limit = data.data?.limit;
                const usage = data.data?.usage || 0;
                if (limit === null || limit === undefined) {
                    setBalance(`Balance: <span>Unlimited (Used: $${usage.toFixed(4)})</span>`);
                } else {
                    setBalance(`Balance: <span>$${(limit - usage).toFixed(4)} remaining</span>`);
                }
            } else if (provider === 'openai') {
                const res = await fetch('https://api.openai.com/v1/models', {
                    headers: { 'Authorization': `Bearer ${key}` }
                });
                setBalance(res.ok
                    ? '<span>OpenAI key valid ✓</span>'
                    : '<span style="color:#f87171">Invalid OpenAI key</span>');
            } else if (provider === 'groq') {
                const res = await fetch('https://api.groq.com/openai/v1/models', {
                    headers: { 'Authorization': `Bearer ${key}` }
                });
                setBalance(res.ok
                    ? '<span>Groq key valid ✓</span>'
                    : '<span style="color:#f87171">Invalid Groq key</span>');
            } else if (provider === 'deepseek') {
                const res = await fetch('https://api.deepseek.com/v1/models', {
                    headers: { 'Authorization': `Bearer ${key}` }
                });
                setBalance(res.ok
                    ? '<span>DeepSeek key valid ✓</span>'
                    : '<span style="color:#f87171">Invalid DeepSeek key</span>');
            } else if (provider === 'gemini') {
                const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`);
                setBalance(res.ok
                    ? '<span>Gemini key valid ✓</span>'
                    : '<span style="color:#f87171">Invalid Gemini key</span>');
            } else if (provider === 'anthropic') {
                const res = await fetch('https://api.anthropic.com/v1/models', {
                    headers: {
                        'x-api-key': key,
                        'anthropic-version': '2023-06-01',
                        'anthropic-dangerous-direct-browser-access': 'true'
                    }
                });
                setBalance(res.ok
                    ? '<span>Anthropic key valid ✓</span>'
                    : '<span style="color:#f87171">Invalid Anthropic key</span>');
            } else {
                setBalance('<span style="color:#7c8db5">Select a valid provider/model to check</span>');
            }
        } catch (e) {
            setBalance('<span style="color:#7c8db5">Unable to verify (network/CORS)</span>');
        }
    }

    let checkTimer = null;
    const scheduleCheck = () => {
        clearTimeout(checkTimer);
        checkTimer = setTimeout(checkTokenBalance, 350);
    };

    document.getElementById('apiModel').addEventListener('change', () => {
        toggleCustomFields();
        updateDemoBanner();
        checkTokenBalance();
    });
    document.getElementById('customModel').addEventListener('input', () => {
        toggleCustomFields();
        scheduleCheck();
    });
    document.getElementById('customBaseUrl').addEventListener('input', scheduleCheck);
    document.getElementById('apiKey').addEventListener('input', scheduleCheck);

    function updateExecutionLog(log) {
        if (!log || log.length === 0) return;
        const terminal = document.getElementById('executionLog');
        terminal.textContent = log.join('\n');
        terminal.scrollTop = terminal.scrollHeight;
    }
});
