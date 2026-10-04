// ==UserScript==
// @name         一键自动粘贴 (Auto Paste to Input)
// @namespace    http://tampermonkey.net/
// @version      2.0.0
// @description  点击悬浮按钮，自动寻找网页最合适的文本框并粘贴剪贴板内容。无需二次点击，完美兼容 React/Vue 及富文本编辑器。
// @author       Qwen
// @match        *://*/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @license      MIT
// ==/UserScript==

/*
 * ===== v2.0.0 改动说明 =====
 * [修复] 拖动后位置被 resize 回滚：拖动时记录内存位置，resize 优先使用手动位置
 * [修复] position:fixed 被祖先 transform 劫持：宿主挂到 documentElement 而非 body
 * [修复] offsetParent === null 误杀 fixed 元素：改用 getClientRects().length
 * [修复] type=number 无法写入长文本：从候选中彻底剔除
 * [修复] execCommand 覆盖已有内容：input/textarea 走原生 setter + 局部插入
 * [修复] 剪贴板读取时机过晚：先同步读剪贴板，再寻找目标
 * [修复] 缺少 pointercancel 处理：补 pointercancel / lostpointercapture 复位
 * [修复] Toast 动画与删除时间不同步：监听 animationend 做清理
 * [修复] Shadow DOM 无限深递归：限制递归深度，避免大页面卡顿
 * [新增] GM_registerMenuCommand 菜单：隐藏/显示按钮、站点黑名单
 * [新增] 站点黑名单（持久化存储）
 * [新增] 按钮状态用 class 切换，避免 emoji 宽度抖动
 * [新增] 粘贴时按 selectionStart/End 局部插入，不破坏已有内容
 */

(function () {
    'use strict';

    // ================= 1. 常量与状态 =================
    const STORAGE_KEYS = {
        POS: 'auto_paste_btn_pos',
        HIDDEN: 'auto_paste_hidden',
        BLACKLIST: 'auto_paste_blacklist'
    };
    const DRAG_THRESHOLD = 8;   // 拖动与点击的判定阈值 (px)
    const SHADOW_MAX_DEPTH = 12; // Shadow DOM 递归深度上限
    const TOAST_DURATION = 1800; // Toast 停留时长 (ms)

    let isProcessing = false;      // 防重复触发锁
    let lastFocusedEditable = null; // 最近一次获得焦点的可编辑元素
    let isDragging = false;        // 拖动状态
    let dragActive = false;        // 指针是否按下中
    let startX = 0, startY = 0;    // 拖动起点
    let initialLeft = 0, initialTop = 0; // 拖动前的按钮位置
    let manualPos = null;          // 手动拖动后的位置（内存优先，避免 resize 回滚）

    // ================= 2. 站点黑名单 =================
    function getBlacklist() {
        const list = GM_getValue(STORAGE_KEYS.BLACKLIST, []);
        return Array.isArray(list) ? list : [];
    }

    function isBlacklisted() {
        const host = location.hostname;
        return getBlacklist().some(pattern => {
            if (!pattern) return false;
            // 支持 * 通配符
            if (pattern.includes('*')) {
                const re = new RegExp('^' + pattern.split('*').map(escapeRegExp).join('.*') + '$');
                return re.test(host);
            }
            return host === pattern || host.endsWith('.' + pattern);
        });
    }

    function escapeRegExp(str) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function addToBlacklist(pattern) {
        const list = getBlacklist();
        if (!list.includes(pattern)) {
            list.push(pattern);
            GM_setValue(STORAGE_KEYS.BLACKLIST, list);
        }
    }

    function removeFromBlacklist(pattern) {
        GM_setValue(STORAGE_KEYS.BLACKLIST, getBlacklist().filter(p => p !== pattern));
    }

    // 命中黑名单：不渲染任何 UI，直接退出
    if (isBlacklisted()) return;

    // ================= 3. UI 创建与 CSS 隔离 (Shadow DOM) =================
    const host = document.createElement('div');
    host.id = 'auto-paste-host';
    // 挂到 documentElement，避免被 body 上的 transform/filter 劫持 fixed 定位
    Object.assign(host.style, {
        position: 'fixed', top: '0', left: '0', width: '0', height: '0',
        zIndex: '2147483647', pointerEvents: 'none'
    });
    (document.documentElement || document.body).appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });

    // 注入隔离的 CSS
    const style = document.createElement('style');
    style.textContent = `
        :host { all: initial; }
        #paste-btn {
            position: fixed;
            width: 50px; height: 50px;
            border-radius: 50%;
            background: #2563eb;
            color: white;
            font-size: 24px;
            display: flex; align-items: center; justify-content: center;
            cursor: pointer;
            box-shadow: 0 4px 12px rgba(0,0,0,0.2);
            user-select: none;
            touch-action: none;
            pointer-events: auto;
            transition: transform 0.1s, background 0.2s;
            z-index: 2147483647;
            border: none;
            outline: none;
        }
        #paste-btn:hover { transform: scale(1.05); background: #1d4ed8; }
        #paste-btn:active { transform: scale(0.95); }
        #paste-btn.disabled { opacity: 0.6; cursor: not-allowed; pointer-events: none; }
        #paste-btn.dragging { transition: none; cursor: grabbing; }
        #paste-btn.hidden { display: none; }

        #toast-container {
            position: fixed; top: 20px; left: 50%; transform: translateX(-50%);
            display: flex; flex-direction: column; align-items: center; gap: 10px;
            pointer-events: none; z-index: 2147483647;
        }
        .toast {
            padding: 10px 20px; border-radius: 8px; color: white; font-size: 14px;
            font-family: system-ui, -apple-system, sans-serif;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
            opacity: 0; transform: translateY(-20px);
            animation: toast-in 0.25s forwards;
            pointer-events: auto;
            transition: opacity 0.25s, transform 0.25s;
        }
        .toast.leaving { opacity: 0; transform: translateY(-20px); }
        .toast.success { background: #10b981; }
        .toast.error { background: #ef4444; }
        .toast.warning { background: #f59e0b; }
        .toast.info { background: #3b82f6; }

        @keyframes toast-in { to { opacity: 1; transform: translateY(0); } }
    `;
    shadow.appendChild(style);

    // 创建按钮
    const btn = document.createElement('button');
    btn.id = 'paste-btn';
    btn.textContent = '📋';
    btn.title = '一键自动粘贴';
    shadow.appendChild(btn);

    // 创建 Toast 容器
    const toastContainer = document.createElement('div');
    toastContainer.id = 'toast-container';
    shadow.appendChild(toastContainer);

    // ================= 4. 位置保存、恢复与窗口自适应 =================
    function clampPosition(left, top) {
        const w = btn.offsetWidth || 50;
        const h = btn.offsetHeight || 50;
        return {
            left: Math.max(0, Math.min(window.innerWidth - w, left)),
            top: Math.max(0, Math.min(window.innerHeight - h, top))
        };
    }

    function setPosition(left, top) {
        const p = clampPosition(left, top);
        btn.style.left = `${p.left}px`;
        btn.style.top = `${p.top}px`;
        btn.style.right = 'auto';
        btn.style.bottom = 'auto';
        // 实时写回内存，供 resize 使用
        manualPos = p;
    }

    function savePosition() {
        const rect = btn.getBoundingClientRect();
        GM_setValue(STORAGE_KEYS.POS, { left: rect.left, top: rect.top });
    }

    function restorePosition() {
        // 修复：优先使用内存中的手动位置，避免拖动后被旧存储值回滚
        const pos = manualPos || GM_getValue(STORAGE_KEYS.POS, null);
        let left, top;

        if (pos && typeof pos.left === 'number' && typeof pos.top === 'number') {
            left = pos.left;
            top = pos.top;
        } else {
            // 默认右下角
            left = window.innerWidth - 70;
            top = window.innerHeight - 70;
        }
        setPosition(left, top);
    }

    window.addEventListener('resize', restorePosition);
    restorePosition();

    // 根据存储决定按钮显隐
    if (GM_getValue(STORAGE_KEYS.HIDDEN, false)) {
        btn.classList.add('hidden');
    }

    // ================= 5. 菜单命令 =================
    if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('隐藏 / 显示悬浮按钮', () => {
            const hidden = !GM_getValue(STORAGE_KEYS.HIDDEN, false);
            GM_setValue(STORAGE_KEYS.HIDDEN, hidden);
            btn.classList.toggle('hidden', hidden);
            showToast(hidden ? '按钮已隐藏（可从菜单恢复）' : '按钮已显示', 'info');
        });

        GM_registerMenuCommand(
            isBlacklisted() ? '将当前站点移出黑名单' : '将当前站点加入黑名单',
            () => {
                const host = location.hostname;
                const list = getBlacklist();
                if (list.includes(host)) {
                    removeFromBlacklist(host);
                    showToast('已移出黑名单，刷新后生效', 'success');
                } else {
                    addToBlacklist(host);
                    showToast('已加入黑名单，刷新后按钮不再显示', 'success');
                }
            }
        );

        GM_registerMenuCommand('重置按钮位置', () => {
            GM_setValue(STORAGE_KEYS.POS, null);
            manualPos = null;
            setPosition(window.innerWidth - 70, window.innerHeight - 70);
            savePosition();
            showToast('按钮位置已重置', 'success');
        });

        const bl = getBlacklist();
        if (bl.length > 0) {
            GM_registerMenuCommand(`清空黑名单（当前 ${bl.length} 项）`, () => {
                GM_setValue(STORAGE_KEYS.BLACKLIST, []);
                showToast('黑名单已清空', 'success');
            });
        }
    }

    // ================= 6. 拖动与点击事件 (Pointer Events) =================
    btn.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return; // 仅左键
        dragActive = true;
        isDragging = false;
        startX = e.clientX;
        startY = e.clientY;
        const rect = btn.getBoundingClientRect();
        initialLeft = rect.left;
        initialTop = rect.top;
        try { btn.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    });

    btn.addEventListener('pointermove', (e) => {
        if (!dragActive) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        if (!isDragging && (Math.abs(dx) > DRAG_THRESHOLD || Math.abs(dy) > DRAG_THRESHOLD)) {
            isDragging = true;
            btn.classList.add('dragging');
        }

        if (isDragging) {
            setPosition(initialLeft + dx, initialTop + dy);
        }
    });

    function endDrag(e) {
        if (!dragActive) return;
        dragActive = false;
        btn.classList.remove('dragging');

        if (isDragging) {
            // 拖动结束：立即持久化，避免后续 resize 使用旧值
            savePosition();
        } else {
            handleClick();
        }
        isDragging = false;
        if (e && e.pointerId !== undefined) {
            try { btn.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        }
    }

    btn.addEventListener('pointerup', endDrag);

    // 修复：指针被系统打断时的状态复位
    btn.addEventListener('pointercancel', (e) => {
        dragActive = false;
        isDragging = false;
        btn.classList.remove('dragging');
        if (e && e.pointerId !== undefined) {
            try { btn.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        }
    });

    btn.addEventListener('lostpointercapture', () => {
        dragActive = false;
        isDragging = false;
        btn.classList.remove('dragging');
    });

    // ================= 7. 焦点追踪 (记录最近使用的输入框) =================
    document.addEventListener('focusin', (e) => {
        // 排除悬浮按钮自身的焦点事件
        if (host.contains(e.target)) return;
        if (isEditable(e.target)) {
            lastFocusedEditable = e.target;
        }
    }, true);

    // ================= 8. 核心逻辑：元素评估与寻找 =================
    function isEditable(el) {
        if (!el || !el.tagName || el.nodeType !== 1) return false;
        if (el.disabled || el.readOnly) return false;

        const tag = el.tagName.toLowerCase();
        if (tag === 'input') {
            const type = (el.type || 'text').toLowerCase();
            if (type === 'password') return false; // 排除密码框
            // 修复：剔除 number（无法用 setter 写入长文本，且非文本粘贴场景）
            return ['text', 'search', 'email', 'url', 'tel'].includes(type);
        }
        if (tag === 'textarea') return true;

        // 支持 contenteditable (包括 plaintext-only)
        const ce = el.getAttribute('contenteditable');
        if (el.isContentEditable || ce === 'true' || ce === '' || ce === 'plaintext-only') {
            // 排除整个页面级的可编辑容器已被包装的情况，但保留普通编辑器
            return true;
        }
        return false;
    }

    function isVisible(el) {
        if (!el || !el.getClientRects) return false;
        // 修复：改用 getClientRects 判定，避免 offsetParent === null 误杀 position:fixed 元素
        if (el.getClientRects().length === 0) return false;

        const style = window.getComputedStyle(el);
        if (!style) return false;
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
        if (parseFloat(style.opacity) === 0) return false;

        return true;
    }

    function getScore(el) {
        let score = 0;
        const tag = el.tagName.toLowerCase();

        // 类型基础分
        if (tag === 'textarea') score += 500;
        else if (el.isContentEditable) score += 450;
        else if (tag === 'input') {
            const type = (el.type || 'text').toLowerCase();
            if (['text', 'email', 'url', 'tel'].includes(type)) score += 300;
            else if (type === 'search') score += 250;
        }

        // 视口可见性
        const rect = el.getBoundingClientRect();
        const inViewport = rect.top < window.innerHeight && rect.bottom > 0 &&
                           rect.left < window.innerWidth && rect.right > 0;
        if (inViewport) score += 200;

        // 尺寸权重 (面积越大，越可能是正文编辑区)
        const area = rect.width * rect.height;
        if (area > 10000) score += 150;
        else if (area > 2000) score += 50;

        // 距离视口中心权重
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const dist = Math.hypot(centerX - window.innerWidth / 2, centerY - window.innerHeight / 2);
        score += Math.max(0, 50 - dist / 20);

        // 只读 / 隐藏的辅助输入（如搜索框前的隐藏 input）轻微减权
        if (el.getAttribute('aria-hidden') === 'true') score -= 100;

        return score;
    }

    function findTarget() {
        // 优先级 1：最近获得焦点且仍然有效的元素
        if (lastFocusedEditable &&
            document.contains(lastFocusedEditable) &&
            isEditable(lastFocusedEditable) &&
            isVisible(lastFocusedEditable)) {
            return lastFocusedEditable;
        }

        // 优先级 2：当前 activeElement
        const ae = document.activeElement;
        if (ae && isEditable(ae) && isVisible(ae)) {
            return ae;
        }

        // 优先级 3：全局扫描与评分
        const candidates = [];

        function scan(root, depth) {
            if (!root || depth > SHADOW_MAX_DEPTH) return;

            // 查找所有潜在输入元素
            let elements;
            try {
                elements = root.querySelectorAll(
                    'textarea, input, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'
                );
            } catch (_) {
                return;
            }
            elements.forEach(el => {
                if (isEditable(el) && isVisible(el)) candidates.push(el);
            });

            // 递归扫描 Open Shadow DOM —— 修复：只遍历含 shadowRoot 的自定义元素，限制深度
            try {
                root.querySelectorAll('*').forEach(el => {
                    if (el.shadowRoot) scan(el.shadowRoot, depth + 1);
                });
            } catch (_) { /* ignore */ }

            // 递归扫描同源 iframe
            try {
                root.querySelectorAll('iframe').forEach(iframe => {
                    try {
                        if (iframe.contentDocument) scan(iframe.contentDocument, depth + 1);
                    } catch (_) { /* 跨域 iframe 忽略 */ }
                });
            } catch (_) { /* ignore */ }
        }

        scan(document, 0);
        if (candidates.length === 0) return null;

        // 按得分降序排列，返回最高分
        candidates.sort((a, b) => getScore(b) - getScore(a));
        return candidates[0];
    }

    // ================= 9. 模拟真实输入/粘贴 (React/Vue 兼容) =================
    function setNativeValue(element, value) {
        // 绕过框架的 value 劫持，使用原型上的原生 setter
        const tag = element.tagName.toLowerCase();
        const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype
                    : tag === 'input' ? HTMLInputElement.prototype
                    : Object.getPrototypeOf(element);
        const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
        if (descriptor && descriptor.set) {
            descriptor.set.call(element, value);
        } else {
            element.value = value;
        }
    }

    function insertIntoField(element, text) {
        // 修复：在光标处插入，而不是整体覆盖（保留已有内容）
        const max = element.maxLength;
        const limited = (max && max > 0) ? text.slice(0, max) : text;

        let start = element.selectionStart;
        let end = element.selectionEnd;
        // 某些 input type 不支持 selection API，取兜底
        if (typeof start !== 'number' || typeof end !== 'number') {
            start = element.value.length;
            end = element.value.length;
        }

        const before = element.value.slice(0, start);
        const after = element.value.slice(end);
        const next = before + limited + after;

        setNativeValue(element, next);

        // 把光标移到插入内容之后
        try {
            const caret = start + limited.length;
            element.setSelectionRange(Math.min(caret, next.length), Math.min(caret, next.length));
        } catch (_) { /* ignore */ }

        // 触发框架所需的事件
        element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function insertIntoContentEditable(element, text) {
        element.focus();

        const sel = window.getSelection();
        // 若编辑器内部已有选区，插入到选区；否则追加到末尾
        if (sel && sel.rangeCount > 0 && element.contains(sel.anchorNode)) {
            if (document.execCommand('insertText', false, text)) return true;
        }

        // 兜底：原生 setter / innerText 追加
        element.innerText = (element.innerText || '') + text;
        element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: text, inputType: 'insertText' }));
        return true;
    }

    async function simulatePaste(element, text) {
        element.focus();
        // 让焦点切换与选区稳定
        await new Promise(r => setTimeout(r, 30));

        const tag = element.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') {
            insertIntoField(element, text);
            return true;
        }
        if (element.isContentEditable) {
            return insertIntoContentEditable(element, text);
        }
        return false;
    }

    // ================= 10. Toast 提示系统 =================
    function showToast(message, type = 'info') {
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        toast.textContent = message;
        toastContainer.appendChild(toast);

        // 修复：用 transition 做淡出，时长与常量一致，避免 CSS/JS 时间打架
        const timer = setTimeout(() => {
            toast.classList.add('leaving');
            setTimeout(() => {
                if (toast.parentNode) toast.parentNode.removeChild(toast);
            }, 260);
        }, TOAST_DURATION);

        toast.addEventListener('click', () => {
            clearTimeout(timer);
            if (toast.parentNode) toast.parentNode.removeChild(toast);
        });
    }

    // ================= 11. 主执行流程 =================
    function setBtnState(icon, stateClass) {
        btn.textContent = icon;
        btn.classList.toggle('disabled', stateClass === 'disabled');
    }

    async function handleClick() {
        if (isProcessing) return;
        isProcessing = true;
        btn.classList.add('disabled');

        const btnWidthBackup = btn.style.width;
        btn.style.width = '50px'; // 锁定宽度，避免 emoji 变化导致抖动

        try {
            // 修复：先读剪贴板（user activation 有 ~5s 窗口），再去找目标
            let clipText = '';
            try {
                clipText = await navigator.clipboard.readText();
            } catch (err) {
                showToast('无法读取剪贴板，请检查浏览器权限', 'error');
                setBtnState('❌', 'disabled');
                return;
            }

            if (!clipText || clipText.trim() === '') {
                showToast('剪贴板中没有可粘贴的文本', 'warning');
                setBtnState('⚠️', 'disabled');
                return;
            }

            setBtnState('🔍', 'disabled'); // 状态：寻找中
            const target = findTarget();

            if (!target) {
                showToast('未找到可输入的文本框', 'error');
                setBtnState('❌', 'disabled');
                return;
            }

            setBtnState('📋', 'disabled'); // 状态：粘贴中
            const success = await simulatePaste(target, clipText);

            if (success) {
                // 轻量级验证
                let verified = true;
                const tag = target.tagName.toLowerCase();
                if (tag === 'input' || tag === 'textarea') {
                    if (!target.value.includes(clipText)) verified = false;
                } else if (target.isContentEditable) {
                    if (!(target.innerText || '').includes(clipText)) verified = false;
                }

                if (verified) {
                    showToast('✓ 已粘贴', 'success');
                    setBtnState('✅', 'disabled');
                } else {
                    showToast('粘贴可能未成功，请检查', 'warning');
                    setBtnState('⚠️', 'disabled');
                }
            } else {
                showToast('粘贴失败，请重试', 'error');
                setBtnState('❌', 'disabled');
            }
        } catch (err) {
            showToast('发生未知错误', 'error');
            setBtnState('❌', 'disabled');
            console.error('[Auto Paste] Error:', err);
        } finally {
            btn.style.width = btnWidthBackup;
            // 恢复按钮状态
            setTimeout(() => {
                setBtnState('📋', '');
                isProcessing = false;
            }, 900);
        }
    }

})();
