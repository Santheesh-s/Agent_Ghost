// content.js - Agent Ghost Universal DOM Observation & Interaction Layer
// Supports Light DOM, Shadow DOM, iframes, controlled React/Vue/Angular inputs,
// contenteditable editors, custom dropdowns, nested scroll containers, and keyboard navigation.

(function () {
    if (window.__ghostAgentInitialized) return;
    window.__ghostAgentInitialized = true;

    const elementMap = new Map();
    const INTERACTIVE_TAGS = new Set(["A", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"]);
    const INTERACTIVE_ROLES = new Set([
        "button", "link", "textbox", "searchbox", "combobox", "listbox",
        "option", "checkbox", "radio", "switch", "tab", "menuitem",
        "menuitemcheckbox", "menuitemradio", "slider", "spinbutton", "treeitem"
    ]);
    const MAX_ELEMENTS = 140;
    const MAX_PAGE_TEXT = 8000;

    // ─── Visibility & Geometry Helpers ──────────────────────────────────────
    const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "META", "LINK", "HEAD", "BR", "HR"]);

    function isHiddenByStyle(el) {
        if (!el || el.nodeType !== 1) return true;
        if (el.hasAttribute("hidden") || el.hasAttribute("inert")) return true;
        if (el.getAttribute("aria-hidden") === "true") return true;

        if (typeof el.checkVisibility === "function") {
            try {
                if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
                    return true;
                }
                return false;
            } catch (e) { /* fallback below */ }
        }

        const style = window.getComputedStyle(el);
        if (!style) return false;
        if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) {
            return true;
        }
        return false;
    }

    function isElementVisible(el) {
        if (!el || el.nodeType !== 1) return false;
        if (el.tagName === "INPUT" && (el.type || "").toLowerCase() === "hidden") return false;

        // Check element style/visibility (checkVisibility covers CSS ancestors natively)
        if (isHiddenByStyle(el)) return false;

        // Check non-CSS hiding attributes across ancestors & shadow boundaries
        let cur = el;
        const hasNativeVis = typeof el.checkVisibility === "function";
        while (cur && cur.nodeType === 1) {
            if (cur !== el) {
                if (hasNativeVis) {
                    if (cur.hasAttribute("hidden") || cur.hasAttribute("inert") || cur.getAttribute("aria-hidden") === "true") {
                        return false;
                    }
                } else if (isHiddenByStyle(cur)) {
                    return false;
                }
            }
            const parent = cur.parentElement;
            if (parent) {
                cur = parent;
            } else {
                const root = cur.getRootNode && cur.getRootNode();
                cur = (root && root.host) ? root.host : null;
            }
        }

        const rect = el.getBoundingClientRect();
        if (rect.width < 1 && rect.height < 1) return false;

        // Filter common screen-reader-only 1px clipped elements
        if (rect.width <= 2 && rect.height <= 2) {
            const style = window.getComputedStyle(el);
            if (style.overflow === "hidden" || style.clip === "rect(0px, 0px, 0px, 0px)") {
                return false;
            }
        }
        return true;
    }

    function isInViewport(rect) {
        const vw = window.innerWidth || document.documentElement.clientWidth || 0;
        const vh = window.innerHeight || document.documentElement.clientHeight || 0;
        return rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw;
    }

    function isDisabled(el) {
        return Boolean(el.disabled || el.getAttribute("aria-disabled") === "true");
    }

    function isEditableContent(el) {
        const ce = el.getAttribute && el.getAttribute("contenteditable");
        return ce === "" || ce === "true" || ce === "plaintext-only";
    }

    function isInteractiveElement(el) {
        const tag = el.tagName;
        if (INTERACTIVE_TAGS.has(tag)) {
            // Skip <a> without href unless it has onclick/role/tabindex
            if (tag === "A" && !el.hasAttribute("href") && !el.hasAttribute("onclick") && !el.getAttribute("role")) {
                return false;
            }
            return true;
        }

        const role = (el.getAttribute("role") || "").toLowerCase().trim();
        if (role && INTERACTIVE_ROLES.has(role)) return true;

        if (isEditableContent(el)) return true;
        if (el.hasAttribute("onclick")) return true;

        const tabIdx = el.getAttribute("tabindex");
        if (tabIdx !== null && tabIdx !== "-1" && !Number.isNaN(Number(tabIdx))) {
            // Avoid giant page containers with tabindex="0"
            if (tag !== "BODY" && tag !== "HTML" && tag !== "MAIN") return true;
        }

        // Catch clickable custom leaf elements with cursor: pointer (check cheap filters before getComputedStyle)
        if (tag === "DIV" || tag === "SPAN" || tag === "LI" || tag === "IMG" || tag === "SVG") {
            if ((el.childElementCount || 0) <= 3 && !el.querySelector("a, button, input, select, textarea")) {
                const textLen = (el.innerText || "").trim().length;
                if (textLen <= 120) {
                    const style = window.getComputedStyle(el);
                    if (style && style.cursor === "pointer") return true;
                }
            }
        }

        return false;
    }

    // ─── Recursive Light + Shadow DOM Traversal ─────────────────────────────
    function collectElements(root, out, seen) {
        if (!root) return;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        let node = walker.currentNode;
        while (node) {
            if (node.nodeType === 1 && !seen.has(node)) {
                seen.add(node);
                if (!SKIP_TAGS.has(node.tagName)) {
                    if (isInteractiveElement(node) && isElementVisible(node)) {
                        out.push(node);
                    }
                    if (node.shadowRoot) {
                        collectElements(node.shadowRoot, out, seen);
                    }
                }
            }
            node = walker.nextNode();
        }
    }

    // ─── Label & Descriptor Builder ─────────────────────────────────────────
    function cleanStr(s, maxLen = 80) {
        return (s || "").toString().replace(/\s+/g, " ").trim().substring(0, maxLen);
    }

    function resolveAriaLabelledBy(el) {
        const ids = (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/).filter(Boolean);
        if (!ids.length) return "";
        const root = el.getRootNode ? el.getRootNode() : document;
        const parts = ids.map((id) => {
            const target = (root.getElementById ? root.getElementById(id) : null) || document.getElementById(id);
            return target ? (target.innerText || target.textContent || "") : "";
        }).filter(Boolean);
        return cleanStr(parts.join(" "));
    }

    function getElementLabel(el) {
        // 1. Explicit <label> for form controls
        if (el.labels && el.labels.length > 0) {
            const lbl = Array.from(el.labels).map((l) => l.innerText || l.textContent).join(" ");
            const cleaned = cleanStr(lbl);
            if (cleaned) return cleaned;
        }
        // 2. aria-labelledby / aria-label
        const labelledBy = resolveAriaLabelledBy(el);
        if (labelledBy) return labelledBy;

        const ariaLabel = cleanStr(el.getAttribute("aria-label"));
        if (ariaLabel) return ariaLabel;

        // 3. Text content (for buttons/links/options/tabs) vs placeholder/title
        const tag = el.tagName;
        if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") {
            const text = cleanStr(el.innerText || el.textContent);
            if (text) return text;
        }

        const placeholder = cleanStr(el.getAttribute("placeholder"));
        if (placeholder) return placeholder;

        const title = cleanStr(el.getAttribute("title"));
        if (title) return title;

        // 4. Child img alt or svg title (common on icon buttons)
        const img = el.querySelector && el.querySelector("img[alt], svg title");
        if (img) {
            const alt = cleanStr(img.getAttribute ? (img.getAttribute("alt") || img.textContent) : img.textContent);
            if (alt) return alt;
        }

        const name = cleanStr(el.getAttribute("name"));
        if (name) return name;

        if (tag === "INPUT" && ["submit", "button", "reset"].includes((el.type || "").toLowerCase())) {
            const val = cleanStr(el.value);
            if (val) return val;
        }

        return tag.toLowerCase();
    }

    function formatElementDescriptor(id, el, inView) {
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute("role");
        const inputType = tag === "input" ? (el.type || "text").toLowerCase() : "";
        const label = getElementLabel(el);

        let kind = tag;
        if (inputType) kind = `input:${inputType}`;
        else if (role && role !== tag) kind = `${tag}[role=${role}]`;
        else if (isEditableContent(el)) kind = `${tag}[editable]`;

        const extras = [];
        if (!inView) extras.push("offscreen");
        if (isDisabled(el)) extras.push("disabled");

        if (tag === "input") {
            if (inputType === "checkbox" || inputType === "radio") {
                extras.push(`checked=${Boolean(el.checked)}`);
            } else if (inputType === "password") {
                extras.push(el.value ? 'val="***"' : 'val=""');
            } else if (!["submit", "button", "reset"].includes(inputType)) {
                if (el.value) extras.push(`val="${cleanStr(el.value, 40)}"`);
            }
            if (el.placeholder && el.placeholder !== label) {
                extras.push(`placeholder="${cleanStr(el.placeholder, 35)}"`);
            }
        } else if (tag === "textarea") {
            if (el.value) extras.push(`val="${cleanStr(el.value, 40)}"`);
        } else if (tag === "select") {
            const opts = Array.from(el.options || []).slice(0, 12).map((o) => cleanStr(o.text || o.value, 25));
            const curOpt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
            if (curOpt) extras.push(`val="${cleanStr(curOpt.text || curOpt.value, 25)}"`);
            if (opts.length) extras.push(`options=[${opts.join(", ")}]`);
        } else if (tag === "a") {
            const href = el.getAttribute("href") || "";
            if (href && !href.startsWith("javascript:")) {
                extras.push(`href="${cleanStr(href, 55)}"`);
            }
        }

        const ariaExpanded = el.getAttribute("aria-expanded");
        if (ariaExpanded === "true" || ariaExpanded === "false") {
            extras.push(`expanded=${ariaExpanded}`);
        }
        const ariaChecked = el.getAttribute("aria-checked");
        if (ariaChecked === "true" || ariaChecked === "false") {
            extras.push(`checked=${ariaChecked}`);
        }

        const extraStr = extras.length ? ` (${extras.join(", ")})` : "";
        return `${id}: [${kind}] "${label}"${extraStr}`;
    }

    // ─── Page Text & Scroll Extraction ──────────────────────────────────────
    function collectShadowText(root, chunks, depth = 0) {
        if (!root || depth > 8) return;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        let node = walker.currentNode;
        while (node) {
            if (node.shadowRoot && !isHiddenByStyle(node)) {
                const txt = (node.shadowRoot.textContent || "").replace(/\s+/g, " ").trim();
                if (txt) chunks.push(txt);
                collectShadowText(node.shadowRoot, chunks, depth + 1);
            }
            node = walker.nextNode();
        }
    }

    function getPrimaryScrollContainer() {
        const docEl = document.documentElement;
        if (docEl && docEl.scrollHeight > window.innerHeight + 20) {
            return null; // window itself scrolls
        }
        // Check for SPA inner scroll containers (modals, Gmail, Slack, dashboards)
        let best = null;
        let bestArea = 0;
        const candidates = document.querySelectorAll("main, [role='main'], [role='dialog'], div, section");
        for (let i = 0; i < Math.min(candidates.length, 250); i++) {
            const el = candidates[i];
            if (el.scrollHeight > el.clientHeight + 30 && el.clientHeight >= 150) {
                const style = window.getComputedStyle(el);
                if (style.overflowY === "auto" || style.overflowY === "scroll") {
                    const area = el.clientWidth * el.clientHeight;
                    if (area > bestArea) {
                        bestArea = area;
                        best = el;
                    }
                }
            }
        }
        return best;
    }

    function getScrollMetrics() {
        const container = getPrimaryScrollContainer();
        if (container) {
            return {
                scrollY: Math.round(container.scrollTop),
                scrollHeight: Math.round(container.scrollHeight),
                viewportHeight: Math.round(container.clientHeight),
                percent: Math.round((container.scrollTop / Math.max(1, container.scrollHeight - container.clientHeight)) * 100),
                containerScrollable: true
            };
        }
        const docH = Math.max(
            document.body ? document.body.scrollHeight : 0,
            document.documentElement ? document.documentElement.scrollHeight : 0
        );
        const sy = window.scrollY || window.pageYOffset || 0;
        const vh = window.innerHeight || 0;
        return {
            scrollY: Math.round(sy),
            scrollHeight: Math.round(docH),
            viewportHeight: Math.round(vh),
            percent: Math.round((sy / Math.max(1, docH - vh)) * 100),
            containerScrollable: false
        };
    }

    function extractPageText(scrollInfo) {
        let raw = document.body ? (document.body.innerText || "") : "";
        const shadowChunks = [];
        if (document.body) collectShadowText(document.body, shadowChunks);
        if (shadowChunks.length) {
            raw = raw + "\n" + shadowChunks.join("\n");
        }
        const cleaned = raw.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
        if (cleaned.length <= MAX_PAGE_TEXT) return cleaned;

        // Slice centered around scroll position while keeping the page header
        const headerBudget = 1500;
        const bodyBudget = MAX_PAGE_TEXT - headerBudget - 80;
        const ratio = Math.min(1, Math.max(0, (scrollInfo.percent || 0) / 100));
        const startOffset = Math.max(headerBudget, Math.floor((cleaned.length - bodyBudget) * ratio));
        const header = cleaned.slice(0, headerBudget);
        const bodySlice = cleaned.slice(startOffset, startOffset + bodyBudget);
        return `${header}\n\n[... scrolled ~${scrollInfo.percent}% ...]\n\n${bodySlice}`;
    }

    // ─── Main Observe Entrypoint ────────────────────────────────────────────
    function observePage() {
        elementMap.clear();

        const rawNodes = [];
        const seen = new Set();
        collectElements(document.documentElement || document.body, rawNodes, seen);

        // Score and prioritize in-viewport elements first while preserving relative order
        const withMeta = rawNodes.map((el, idx) => {
            const rect = el.getBoundingClientRect();
            return { el, idx, inView: isInViewport(rect) };
        });

        withMeta.sort((a, b) => {
            if (a.inView !== b.inView) return a.inView ? -1 : 1;
            return a.idx - b.idx;
        });

        const totalCount = withMeta.length;
        const selected = withMeta.slice(0, MAX_ELEMENTS);
        const descriptions = selected.map((item, i) => {
            const id = `el_${i}`;
            elementMap.set(id, item.el);
            return formatElementDescriptor(id, item.el, item.inView);
        });

        if (totalCount > MAX_ELEMENTS) {
            descriptions.push(`... (${totalCount - MAX_ELEMENTS} more elements omitted; scroll to reveal more)`);
        }

        const scrollInfo = getScrollMetrics();
        const activeEl = document.activeElement;
        let focused = "";
        if (activeEl && activeEl !== document.body && activeEl !== document.documentElement) {
            focused = `${activeEl.tagName.toLowerCase()} "${getElementLabel(activeEl)}"`;
        }

        return {
            url: window.location.href,
            title: document.title || "",
            scroll: scrollInfo,
            focused,
            html: extractPageText(scrollInfo),
            elements: descriptions.join("\n"),
            elementCount: totalCount
        };
    }

    // ─── Interaction Helpers ────────────────────────────────────────────────
    function setNativeValue(el, value) {
        const proto = el.tagName === "TEXTAREA"
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value");
        if (setter && setter.set) {
            setter.set.call(el, value);
        } else {
            el.value = value;
        }
    }

    function dispatchMouseSequence(el, includeClickEvents = true) {
        const rect = el.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const opts = {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: 1
        };

        const pointerOpts = { ...opts, pointerId: 1, pointerType: "mouse", isPrimary: true };
        for (const ev of ["pointerover", "pointerenter"]) {
            try { el.dispatchEvent(new PointerEvent(ev, pointerOpts)); } catch (e) {}
        }
        for (const ev of ["mouseover", "mouseenter"]) {
            el.dispatchEvent(new MouseEvent(ev, opts));
        }

        if (!includeClickEvents) {
            el.dispatchEvent(new MouseEvent("mousemove", opts));
            return;
        }

        try { el.dispatchEvent(new PointerEvent("pointerdown", pointerOpts)); } catch (e) {}
        el.dispatchEvent(new MouseEvent("mousedown", opts));
        if (typeof el.focus === "function") {
            try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
        }
        try { el.dispatchEvent(new PointerEvent("pointerup", pointerOpts)); } catch (e) {}
        el.dispatchEvent(new MouseEvent("mouseup", { ...opts, buttons: 0 }));

        if (typeof el.click === "function") {
            el.click();
        } else {
            el.dispatchEvent(new MouseEvent("click", { ...opts, buttons: 0 }));
        }
    }

    function selectDropdownOption(el, valueOrLabel) {
        const target = (valueOrLabel || "").toString().trim();
        const lower = target.toLowerCase();
        const options = Array.from(el.options || []);
        if (!options.length) throw new Error("Select element has no options.");

        let matched = options.find((o) => o.value === target)
            || options.find((o) => (o.text || "").trim().toLowerCase() === lower)
            || options.find((o) => (o.text || "").trim().toLowerCase().includes(lower))
            || options.find((o) => (o.value || "").toLowerCase().includes(lower));

        if (!matched) {
            const available = options.slice(0, 10).map((o) => `"${cleanStr(o.text || o.value, 30)}"`).join(", ");
            throw new Error(`Option "${target}" not found. Available: ${available}`);
        }

        el.value = matched.value;
        matched.selected = true;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return `Selected "${cleanStr(matched.text || matched.value, 40)}"`;
    }

    function resolveKeySpec(keyName) {
        const raw = (keyName || "Enter").toString().trim();
        const map = {
            enter: { key: "Enter", code: "Enter", keyCode: 13 },
            escape: { key: "Escape", code: "Escape", keyCode: 27 },
            esc: { key: "Escape", code: "Escape", keyCode: 27 },
            tab: { key: "Tab", code: "Tab", keyCode: 9 },
            arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
            arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
            arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
            arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
            backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
            space: { key: " ", code: "Space", keyCode: 32 }
        };
        const found = map[raw.toLowerCase()];
        if (found) return found;
        const ch = raw.length === 1 ? raw : "Enter";
        const code = /^[a-z]$/i.test(ch) ? `Key${ch.toUpperCase()}` : ch;
        return { key: ch, code, keyCode: ch.charCodeAt(0) };
    }

    function findScrollableAncestor(el) {
        let cur = el;
        while (cur && cur !== document.documentElement) {
            if (cur.scrollHeight > cur.clientHeight + 20) {
                const st = window.getComputedStyle(cur);
                if (st.overflowY === "auto" || st.overflowY === "scroll") return cur;
            }
            cur = cur.parentElement;
        }
        return null;
    }

    // ─── Main Execute Entrypoint ────────────────────────────────────────────
    async function executeAction(type, elementId, text, extra = {}) {
        const el = elementId ? elementMap.get(elementId) : null;

        if (type === "click") {
            if (!el || !el.isConnected) throw new Error(`Element not found: ${elementId}`);
            if (isDisabled(el)) throw new Error(`Element ${elementId} is disabled`);
            el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
            await new Promise((r) => setTimeout(r, 120));
            dispatchMouseSequence(el, true);
            return "Clicked";
        }

        if (type === "hover") {
            if (!el || !el.isConnected) throw new Error(`Element not found: ${elementId}`);
            el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
            await new Promise((r) => setTimeout(r, 100));
            dispatchMouseSequence(el, false);
            return "Hovered";
        }

        if (type === "select") {
            if (!el || !el.isConnected) throw new Error(`Element not found: ${elementId}`);
            el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
            if (el.tagName === "SELECT") {
                return selectDropdownOption(el, text);
            }
            // Custom dropdown / combobox: click to open or click matching option
            dispatchMouseSequence(el, true);
            return "Clicked custom select";
        }

        if (type === "type") {
            if (!el || !el.isConnected) throw new Error(`Element not found: ${elementId}`);
            if (isDisabled(el)) throw new Error(`Element ${elementId} is disabled`);
            el.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
            await new Promise((r) => setTimeout(r, 80));

            if (el.tagName === "SELECT") {
                return selectDropdownOption(el, (text || "").replace(/\n$/, ""));
            }

            dispatchMouseSequence(el, true);
            el.focus();

            const rawText = typeof text === "string" ? text : "";
            const pressEnter = Boolean(extra.submit) || rawText.endsWith("\n");
            const cleanText = rawText.replace(/\n$/, "");

            const isFormField = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
            if (isFormField) {
                try {
                    el.dispatchEvent(new InputEvent("beforeinput", {
                        bubbles: true, cancelable: true, inputType: "insertText", data: cleanText
                    }));
                } catch (e) {}

                setNativeValue(el, cleanText);

                try {
                    el.dispatchEvent(new InputEvent("input", {
                        bubbles: true, inputType: "insertText", data: cleanText
                    }));
                } catch (e) {
                    el.dispatchEvent(new Event("input", { bubbles: true }));
                }
                el.dispatchEvent(new Event("change", { bubbles: true }));
            } else {
                // contenteditable / rich text editors
                try {
                    const sel = window.getSelection();
                    const range = document.createRange();
                    range.selectNodeContents(el);
                    sel.removeAllRanges();
                    sel.addRange(range);
                    const ok = document.execCommand("insertText", false, cleanText);
                    if (!ok) throw new Error("execCommand returned false");
                } catch (e) {
                    el.textContent = cleanText;
                    el.dispatchEvent(new Event("input", { bubbles: true }));
                }
            }

            if (pressEnter) {
                await new Promise((r) => setTimeout(r, 120));
                const spec = resolveKeySpec("Enter");
                const kdOk = el.dispatchEvent(new KeyboardEvent("keydown", {
                    ...spec, which: spec.keyCode, bubbles: true, cancelable: true
                }));
                el.dispatchEvent(new KeyboardEvent("keypress", {
                    ...spec, which: spec.keyCode, bubbles: true, cancelable: true
                }));
                el.dispatchEvent(new KeyboardEvent("keyup", {
                    ...spec, which: spec.keyCode, bubbles: true, cancelable: true
                }));

                // Only call requestSubmit if keydown wasn't already handled via preventDefault()
                if (kdOk && el.tagName !== "TEXTAREA") {
                    const form = el.form || (el.closest && el.closest("form"));
                    if (form && typeof form.requestSubmit === "function") {
                        try { form.requestSubmit(); } catch (e) {}
                    }
                }
            }
            return "Typed";
        }

        if (type === "scroll") {
            const dir = (text || "down").toString().toLowerCase().trim();
            const targetContainer = (el && findScrollableAncestor(el)) || getPrimaryScrollContainer();
            const step = Math.round((targetContainer ? targetContainer.clientHeight : window.innerHeight) * 0.78);

            if (targetContainer) {
                if (dir === "top") targetContainer.scrollTop = 0;
                else if (dir === "bottom") targetContainer.scrollTop = targetContainer.scrollHeight;
                else if (dir === "up") targetContainer.scrollBy({ top: -step, behavior: "instant" });
                else targetContainer.scrollBy({ top: step, behavior: "instant" });
            } else {
                if (dir === "top") window.scrollTo({ top: 0, behavior: "instant" });
                else if (dir === "bottom") window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
                else if (dir === "up") window.scrollBy({ top: -step, behavior: "instant" });
                else window.scrollBy({ top: step, behavior: "instant" });
            }
            await new Promise((r) => setTimeout(r, 250));
            return `Scrolled ${dir}`;
        }

        if (type === "press_key") {
            const target = (el && el.isConnected ? el : null) || document.activeElement || document.body;
            const spec = resolveKeySpec(text);
            if (target && typeof target.focus === "function") {
                try { target.focus({ preventScroll: true }); } catch (e) {}
            }
            target.dispatchEvent(new KeyboardEvent("keydown", {
                ...spec, which: spec.keyCode, bubbles: true, cancelable: true
            }));
            if (spec.key === "Enter" || spec.key.length === 1) {
                target.dispatchEvent(new KeyboardEvent("keypress", {
                    ...spec, which: spec.keyCode, bubbles: true, cancelable: true
                }));
            }
            target.dispatchEvent(new KeyboardEvent("keyup", {
                ...spec, which: spec.keyCode, bubbles: true, cancelable: true
            }));
            return `Pressed ${spec.key}`;
        }

        throw new Error(`Unknown action type: ${type}`);
    }

    // Expose frame API for multi-frame chrome.scripting.executeScript orchestration
    window.__ghostAgent = {
        observe: observePage,
        execute: executeAction
    };

    // Keep top-frame message listener for compatibility
    if (window === window.top) {
        chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
            if (message.type === "OBSERVE") {
                try {
                    sendResponse(observePage());
                } catch (e) {
                    sendResponse({ error: e.message, elements: "", html: "" });
                }
                return false;
            }
            if (message.type === "EXECUTE") {
                executeAction(message.action, message.elementId, message.text, message.extra)
                    .then((result) => sendResponse({ success: true, result }))
                    .catch((err) => sendResponse({ success: false, error: err.message }));
                return true;
            }
            return false;
        });
    }
})();
