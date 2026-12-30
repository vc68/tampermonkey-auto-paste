// ==UserScript==
// @name         一键自动粘贴 (Auto Paste to Input)
// @namespace    http://tampermonkey.net/
// @version      2.2.2
// @downloadURL  https://raw.githubusercontent.com/vc68/tampermonkey-auto-paste/main/%E4%B8%80%E9%94%AE%E8%87%AA%E5%8A%A8%E7%B2%98%E8%B4%B4.user.js
// @updateURL    https://raw.githubusercontent.com/vc68/tampermonkey-auto-paste/main/%E4%B8%80%E9%94%AE%E8%87%AA%E5%8A%A8%E7%B2%98%E8%B4%B4.user.js
// @description  点击悬浮按钮或按 Alt+V，将剪贴板文本粘贴到当前或最合适的网页编辑区域。
// @author       Qwen
// @match        *://*/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

/*
 * ===== v2.2.2 改动说明 =====
 * [重构] contenteditable 插入按"编辑器类型"分层，不再所有站点跑同一条三级降级：
 *        - 框架编辑器（ProseMirror / Lexical / Slate / Quill / Draft / Monaco 等）：paste 优先，
 *          因为只有编辑器自己的粘贴管线才会同步它的内部模型；DOM 不是真相来源。
 *        - 原生 contenteditable：execCommand 优先，不先发 paste —— 没有监听器时那 150ms 是白等。
 *        - 原生 + execCommand 都失败时才走 Range（此时 DOM 就是模型，硬插是安全的）。
 * [修复] 框架编辑器彻底禁用 Range 兜底：既然硬插必然"看着有、回车不认"，就明确拒绝并提示手动
 *        Ctrl+V，而不是留一段按回车没用的字。
 * [修复] 合成 paste 事件的 clipboardData 注入加兜底：部分内核会丢弃构造参数里的 clipboardData，
 *        用 Object.defineProperty 补一层，避免编辑器拿到 null 直接放弃。
 * [修复] .disabled 去掉 pointer-events:none：成功后那段时间点击会穿透到按钮下方的页面元素，
 *        可能误点链接。已有 isProcessing 锁，不需要这个副作用。
 * [修复] 目标编辑器原本没有焦点时，focus() 会把光标顶到编辑区开头（HTML 规范行为），导致文本被
 *        插到最前面。现在未聚焦过的编辑器一律显式落到末尾。
 *
 * ===== v2.2.1 修复说明 =====
 * 症状①「点一下要等很久」
 * [修复] 去掉默认的 navigator.clipboard.read()：它会弹"允许查看剪贴板"权限气泡、还要解码
 *        全部 MIME（含图片），是卡顿主因。改回 readText()。富文本 HTML 变成可选开关 + 超时。
 * [优化] 读剪贴板与查找目标改为并行，不再串行排队。
 * [优化] 可见性判断优先用 checkVisibility()，避免对每个候选元素做 getComputedStyle。
 * [优化] 候选扫描加"主文档快路径"：主文档有候选就不再去遍历 shadow root / iframe。
 * [优化] 去掉 pasteInto 里写死的 sleep(20)，只在真的需要切焦点时等一帧。
 * [优化] 成功后按钮锁定 900ms → 200ms。
 *
 * 症状②「回车了输入框里还有字」
 * [修复] 插入校验从 innerText 改为 textContent / value（innerText 强制重排且会漏判）。
 * [修复] 用 MutationObserver 判断"编辑器到底吃没吃下这次粘贴"，取代 sleep(0)/sleep(30)。
 * [修复] 编辑器 preventDefault 接管了但没写进去时，不再继续降级插入 —— 否则会重复粘贴，
 *        并造成"模型为空 / DOM 有字"的脱节（回车不生效、字还留在框里）。
 * [修复] Range 兜底标记为 risky，明确提示"兼容模式"，不再静默制造模型不同步。
 *        （2.2.2 起进一步收紧：框架编辑器直接拒绝走 Range，见上）
 * [修复] verifyInserted 用空白归一化比对，避免误报"粘贴可能未成功"。
 *
 * ===== v2.2.0 改动说明 =====
 * [修复] iframe 内重复渲染悬浮按钮：加 @noframes + 顶层守卫
 * [修复] Toast 淡出被 animation forwards 覆盖：去掉 fill-mode，基态 opacity:1，改用 transition 淡出
 * [修复] contenteditable 后代会冒充编辑区：只认自身带 contenteditable 属性的编辑宿主
 * [修复] document.contains 不穿透 Shadow DOM：改用 isConnected；focusin 改用 composedPath 取真实目标
 * [修复] 焦点落在 shadow root 内无法识别：deepActiveElement 逐层下钻
 * [修复] 粘贴成功却误报失败：由插入函数回传实际插入内容，不再反推长度
 * [修复] contenteditable 兜底用 innerText 追加会摧毁富文本结构：改为 Range 插入文本节点
 * [修复] 粘贴无法 Ctrl+Z 撤销：优先 execCommand('insertText')，失败才降级原生 setter
 * [修复] 隐藏状态下"重置位置"会存成 (0,0)：直接持久化内存坐标，不读 getBoundingClientRect
 * [修复] 菜单文案切换后不刷新：unregister 后重注册
 * [修复] 命中黑名单后无法再从菜单解除：黑名单站点仍注册一个"移出黑名单"入口
 * [优化] 扫描不再每次全量 querySelectorAll('*')：根节点列表带 TTL 缓存 + 遍历上限
 * [新增] 合成 paste 事件（含 text/html），让 Slate / ProseMirror / Quill 走原生粘贴流程
 * [新增] Alt+V 快捷键（可在菜单开关）
 * [新增] maxlength 截断时明确提示，不再静默丢字
 * [新增] 粘贴前先备份选区 Range，避免 focus() 挪动光标
 */

(function () {
    'use strict';

    // 双保险：部分管理器忽略 @noframes
    if (window.top !== window) return;

    // ================= 1. 常量与状态 =================
    const STORAGE_KEYS = {
        POS: 'auto_paste_btn_pos',
        HIDDEN: 'auto_paste_hidden',
        BLACKLIST: 'auto_paste_blacklist',
        SHORTCUT: 'auto_paste_shortcut',
        RICH: 'auto_paste_rich'
    };
    const DRAG_THRESHOLD = 8;        // 拖动与点击的判定阈值 (px)
    const SHADOW_MAX_DEPTH = 12;     // Shadow DOM / iframe 递归深度上限
    const TOAST_DURATION = 1800;     // Toast 停留时长 (ms)
    const SCAN_CACHE_TTL = 3000;     // 扫描根节点缓存有效期 (ms)
    const MAX_CANDIDATES = 400;      // 候选元素上限，防超大页面卡顿
    const MAX_TRAVERSE = 20000;      // 慢路径下遍历的元素上限
    const LOCK_OK = 200;             // 成功后按钮复位延时 (ms)
    const LOCK_FAIL = 900;           // 失败后按钮复位延时 (ms)，给用户看清图标

    let isProcessing = false;       // 防重复触发锁
    let lastFocusedEditable = null; // 最近一次获得焦点的可编辑元素
    let isDragging = false;         // 拖动状态
    let dragActive = false;         // 指针是否按下中
    let startX = 0, startY = 0;     // 拖动起点
    let initialLeft = 0, initialTop = 0; // 拖动前的按钮位置
    let manualPos = null;           // 手动拖动后的位置（内存优先，避免 resize 回滚）
    let shortcutEnabled = true;     // Alt+V 快捷键开关
    let richEnabled = false;        // 富文本（text/html）粘贴开关，默认关：纯文本更快也更干净

    // ================= 2. 存储读写兜底 =================
    function storeGet(key, dflt) {
        try {
            const v = GM_getValue(key, dflt);
            return v === undefined ? dflt : v;
        } catch (_) {
            return dflt;
        }
    }

    function storeSet(key, value) {
        try { GM_setValue(key, value); } catch (_) { /* ignore */ }
    }

    // ================= 3. 站点黑名单 =================
    function getBlacklist() {
        const list = storeGet(STORAGE_KEYS.BLACKLIST, []);
        return Array.isArray(list) ? list : [];
    }

    function escapeRegExp(str) {
        return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function isBlacklisted() {
        const host = location.hostname;
        return getBlacklist().some(pattern => {
            if (!pattern) return false;
            if (pattern.includes('*')) {
                try {
                    const re = new RegExp('^' + pattern.split('*').map(escapeRegExp).join('.*') + '$');
                    return re.test(host);
                } catch (_) {
                    return false;
                }
            }
            return host === pattern || host.endsWith('.' + pattern);
        });
    }

    function addToBlacklist(pattern) {
        const list = getBlacklist();
        if (!list.includes(pattern)) {
            list.push(pattern);
            storeSet(STORAGE_KEYS.BLACKLIST, list);
        }
    }

    function removeFromBlacklist(pattern) {
        storeSet(STORAGE_KEYS.BLACKLIST, getBlacklist().filter(p => p !== pattern));
    }

    // ================= 4. 菜单注册（可重建） =================
    let menuIds = [];

    function registerMenu(label, fn) {
        if (typeof GM_registerMenuCommand !== 'function') return;
        try {
            const id = GM_registerMenuCommand(label, fn);
            if (id !== undefined && id !== null) menuIds.push(id);
        } catch (_) { /* ignore */ }
    }

    function unregisterMenus() {
        if (typeof GM_unregisterMenuCommand !== 'function') return false;
        for (const id of menuIds) {
            try { GM_unregisterMenuCommand(id); } catch (_) { /* ignore */ }
        }
        menuIds = [];
        return true;
    }

    // 命中黑名单：不渲染任何 UI，但必须留一个出口，否则用户无法从菜单把自己救出来
    if (isBlacklisted()) {
        registerMenu(`将 ${location.hostname} 移出黑名单（一键自动粘贴）`, () => {
            removeFromBlacklist(location.hostname);
            console.info('[Auto Paste] 已移出黑名单，刷新页面后按钮恢复显示');
        });
        return;
    }

    // ================= 5. UI 创建与 CSS 隔离 (Shadow DOM) =================
    const host = document.createElement('div');
    host.id = 'auto-paste-host';
    // 挂到 documentElement，避免被 body 上的 transform/filter 劫持 fixed 定位
    Object.assign(host.style, {
        position: 'fixed', top: '0', left: '0', width: '0', height: '0',
        zIndex: '2147483647', pointerEvents: 'none'
    });
    (document.documentElement || document.body).appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });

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
        #paste-btn.disabled { opacity: 0.6; cursor: not-allowed; }
        #paste-btn.dragging { transition: none; cursor: grabbing; }
        #paste-btn.hidden { display: none; }

        #toast-container {
            position: fixed; top: 20px; left: 50%; transform: translateX(-50%);
            display: flex; flex-direction: column; align-items: center; gap: 10px;
            pointer-events: none; z-index: 2147483647;
        }
        /* 基态即为动画终态（opacity:1），不使用 forwards，
           否则 animation 的填充状态会压住 .leaving 的 opacity，导致淡出失效 */
        .toast {
            padding: 10px 20px; border-radius: 8px; color: #fff; font-size: 14px;
            font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
            box-shadow: 0 4px 12px rgba(0,0,0,0.15);
            opacity: 1; transform: translateY(0);
            animation: toast-in 0.22s ease-out;
            pointer-events: auto;
            transition: opacity 0.25s ease, transform 0.25s ease;
            max-width: 60vw; text-align: center; word-break: break-word;
        }
        .toast.leaving { opacity: 0; transform: translateY(-12px); }
        .toast.success { background: #10b981; }
        .toast.error { background: #ef4444; }
        .toast.warning { background: #f59e0b; }
        .toast.info { background: #3b82f6; }

        @keyframes toast-in {
            from { opacity: 0; transform: translateY(-12px); }
            to   { opacity: 1; transform: translateY(0); }
        }
    `;
    shadow.appendChild(style);

    const btn = document.createElement('button');
    btn.id = 'paste-btn';
    btn.textContent = '📋';
    btn.title = '一键自动粘贴（Alt+V）';
    btn.setAttribute('aria-label', '一键自动粘贴');
    shadow.appendChild(btn);

    const toastContainer = document.createElement('div');
    toastContainer.id = 'toast-container';
    shadow.appendChild(toastContainer);

    // ================= 6. 位置保存、恢复与窗口自适应 =================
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
        manualPos = p; // 实时写回内存，供 resize / 持久化使用
    }

    // 直接持久化内存坐标。按钮隐藏时 getBoundingClientRect 全为 0，
    // 旧实现会把位置存成 (0,0)，下次加载按钮贴到左上角。
    function savePosition() {
        if (!manualPos) return;
        storeSet(STORAGE_KEYS.POS, {
            left: Math.round(manualPos.left),
            top: Math.round(manualPos.top)
        });
    }

    function restorePosition() {
        const stored = storeGet(STORAGE_KEYS.POS, null);
        const usable = stored && typeof stored.left === 'number' && typeof stored.top === 'number';
        const base = manualPos || (usable ? stored : null);
        if (base) {
            setPosition(base.left, base.top);
        } else {
            setPosition(window.innerWidth - 70, window.innerHeight - 70);
        }
    }

    window.addEventListener('resize', restorePosition);
    window.addEventListener('orientationchange', restorePosition);
    restorePosition();

    if (storeGet(STORAGE_KEYS.HIDDEN, false)) btn.classList.add('hidden');
    shortcutEnabled = storeGet(STORAGE_KEYS.SHORTCUT, true) !== false;
    richEnabled = storeGet(STORAGE_KEYS.RICH, false) === true;

    // ================= 7. 菜单构建 =================
    function rebuildMenus() {
        if (typeof GM_registerMenuCommand !== 'function') return;
        // 不支持反注册的管理器不做重建，否则会堆出重复项
        if (menuIds.length > 0 && !unregisterMenus()) return;

        const hidden = !!storeGet(STORAGE_KEYS.HIDDEN, false);
        registerMenu(hidden ? '显示悬浮按钮' : '隐藏悬浮按钮', () => {
            const next = !storeGet(STORAGE_KEYS.HIDDEN, false);
            storeSet(STORAGE_KEYS.HIDDEN, next);
            btn.classList.toggle('hidden', next);
            if (!next) showToast('按钮已显示', 'info');
            rebuildMenus();
        });

        const listed = getBlacklist().includes(location.hostname);
        registerMenu(listed ? '将当前站点移出黑名单' : '将当前站点加入黑名单', () => {
            if (getBlacklist().includes(location.hostname)) {
                removeFromBlacklist(location.hostname);
                showToast('已移出黑名单，刷新后生效', 'success');
            } else {
                addToBlacklist(location.hostname);
                showToast('已加入黑名单，刷新后按钮不再显示', 'success');
            }
            rebuildMenus();
        });

        registerMenu(shortcutEnabled ? '快捷键 Alt+V：已开启' : '快捷键 Alt+V：已关闭', () => {
            shortcutEnabled = !shortcutEnabled;
            storeSet(STORAGE_KEYS.SHORTCUT, shortcutEnabled);
            showToast(shortcutEnabled ? '快捷键已开启（Alt+V）' : '快捷键已关闭', 'info');
            rebuildMenus();
        });

        // 默认关闭：纯文本粘贴最快，也不会把网页/Word 的乱七八糟样式带进编辑器
        registerMenu(richEnabled ? '粘贴富文本格式：已开启' : '粘贴富文本格式：已关闭（更快）', () => {
            richEnabled = !richEnabled;
            storeSet(STORAGE_KEYS.RICH, richEnabled);
            showToast(richEnabled ? '已开启富文本粘贴（需多读一次剪贴板，稍慢）' : '已关闭富文本粘贴（纯文本，更快）', 'info');
            rebuildMenus();
        });

        registerMenu('重置按钮位置', () => {
            manualPos = null;
            setPosition(window.innerWidth - 70, window.innerHeight - 70);
            savePosition();
            showToast('按钮位置已重置', 'success');
        });

        const bl = getBlacklist();
        if (bl.length > 0) {
            registerMenu(`清空黑名单（当前 ${bl.length} 项）`, () => {
                storeSet(STORAGE_KEYS.BLACKLIST, []);
                showToast('黑名单已清空', 'success');
                rebuildMenus();
            });
        }
    }

    rebuildMenus();

    // ================= 8. 拖动与点击事件 (Pointer Events) =================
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

        if (isDragging) setPosition(initialLeft + dx, initialTop + dy);
    });

    function endDrag(e) {
        if (!dragActive) return;
        dragActive = false;
        btn.classList.remove('dragging');

        if (isDragging) {
            savePosition(); // 拖动结束立即持久化
        } else {
            handleClick();
        }
        isDragging = false;
        if (e && e.pointerId !== undefined) {
            try { btn.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
        }
    }

    btn.addEventListener('pointerup', endDrag);
    // 键盘/辅助技术产生的 click 没有 pointerup，单独支持这类激活（detail === 0）
    btn.addEventListener('click', (e) => {
        if (e.detail === 0) handleClick();
    });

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

    // ================= 9. 焦点追踪 (记录最近使用的输入框) =================
    // focusin 在 shadow 边界会被重定向到宿主，必须用 composedPath 取真实目标
    document.addEventListener('focusin', (e) => {
        const real = (typeof e.composedPath === 'function' && e.composedPath()[0]) || e.target;
        if (!real || real === host || host.contains(real)) return;
        const target = normalizeTarget(real);
        if (target && isEditable(target)) lastFocusedEditable = target;
    }, true);

    // ================= 10. 核心逻辑：元素评估与寻找 =================
    function isField(el) {
        const tag = el.tagName;
        return tag === 'INPUT' || tag === 'TEXTAREA';
    }

    // 统一的"内容长度"取值：input/textarea 用 value，其余用 textContent。
    // 绝不用 innerText —— 它会强制重排，且在编辑器异步渲染时会漏判，是上一版卡顿与误判的来源之一。
    function contentLen(el) {
        return isField(el) ? (el.value || '').length : (el.textContent || '').length;
    }

    function isEditable(el) {
        if (!el || el.nodeType !== 1) return false;
        if (el.disabled || el.readOnly) return false;

        const tag = el.tagName.toLowerCase();
        if (tag === 'input') {
            const type = (el.type || 'text').toLowerCase();
            if (type === 'password') return false;           // 排除密码框
            // 剔除 number / date 等：无法用 setter 写入长文本，也不是文本粘贴场景
            return ['text', 'search', 'email', 'url', 'tel'].includes(type);
        }
        if (tag === 'textarea') return true;

        if (el.isContentEditable) {
            const own = el.getAttribute('contenteditable');
            // 编辑区内部的 span/div 也报告 isContentEditable=true，
            // 只有当元素自己拥有 contenteditable 属性时才算"编辑宿主"
            if (own === null) return document.designMode === 'on' && el === document.body;
            return !/^false$/i.test(own.trim());
        }
        return false;
    }

    function isVisible(el) {
        if (!el || !el.getClientRects) return false;

        // 快路径：checkVisibility 一次性判掉 display:none / visibility / content-visibility，
        // 比"先 getClientRects 再 getComputedStyle"省掉大量样式重算
        if (typeof el.checkVisibility === 'function') {
            try {
                if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
            } catch (_) { /* 参数不被支持则走慢路径 */ }
        }

        if (el.getClientRects().length === 0) return false;

        // 慢路径兜底（老内核 / checkVisibility 不可用）
        if (typeof el.checkVisibility !== 'function') {
            const st = window.getComputedStyle(el);
            if (!st) return false;
            if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return false;
            if (parseFloat(st.opacity) === 0) return false;
        }
        return true;
    }

    // 向上归一到最外层编辑宿主，避免往子节点里塞文本
    function getEditingHost(el) {
        if (!el || !el.isContentEditable) return el;
        let node = el;
        let guard = 0;
        while (node.parentElement && node.parentElement.isContentEditable && guard++ < 64) {
            node = node.parentElement;
        }
        return node;
    }

    function normalizeTarget(el) {
        if (!el || el.nodeType !== 1) return null;
        const t = getEditingHost(el);
        return t && t.nodeType === 1 ? t : null;
    }

    // activeElement 停在 shadow 宿主上，需要逐层下钻
    function deepActiveElement(doc) {
        let ae = doc.activeElement;
        let guard = 0;
        while (ae && ae.shadowRoot && ae.shadowRoot.activeElement && guard++ < 16) {
            ae = ae.shadowRoot.activeElement;
        }
        return ae;
    }

    function getScore(el) {
        let score = 0;
        const tag = el.tagName.toLowerCase();
        const rect = el.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;

        if (tag === 'textarea') score += 500;
        else if (tag === 'input') {
            const type = (el.type || 'text').toLowerCase();
            if (['text', 'email', 'url', 'tel'].includes(type)) score += 300;
            else if (type === 'search') score += 250;
        } else if (el.isContentEditable) score += 450;

        if (rect.top < vh && rect.bottom > 0 && rect.left < vw && rect.right > 0) score += 200;

        const area = rect.width * rect.height;
        if (area > 10000) score += 150;
        else if (area > 2000) score += 50;

        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        score += Math.max(0, 50 - Math.hypot(cx - vw / 2, cy - vh / 2) / 20);

        if (el.getAttribute('aria-hidden') === 'true') score -= 100;
        return score;
    }

    // 根节点（shadow root / 同源 iframe 文档）集合带 TTL 缓存。
    // 只在"主文档一个候选都没有"的慢路径里才会用到。
    let rootCache = null;

    function collectRoots() {
        const now = Date.now();
        if (rootCache && now - rootCache.at < SCAN_CACHE_TTL) {
            const alive = rootCache.items.filter(it => !it.host || it.host.isConnected);
            if (alive.length === rootCache.items.length) return alive.map(it => it.root);
        }

        const items = [];
        const seen = new Set();

        const walk = (root, hostEl, depth) => {
            if (!root || depth > SHADOW_MAX_DEPTH || seen.has(root)) return;
            seen.add(root);
            items.push({ root, host: hostEl });

            let all;
            try {
                // Document 用 getElementsByTagName（惰性集合，不物化整棵树）；
                // ShadowRoot 是 DocumentFragment，只能用 querySelectorAll
                all = root.getElementsByTagName ? root.getElementsByTagName('*') : root.querySelectorAll('*');
            } catch (_) {
                return;
            }
            const len = Math.min(all.length, MAX_TRAVERSE);
            for (let i = 0; i < len; i++) {
                const el = all[i];
                if (!el || el.nodeType !== 1) continue;
                if (el.shadowRoot) walk(el.shadowRoot, el, depth + 1);
                if (el.tagName === 'IFRAME') {
                    try {
                        if (el.contentDocument) walk(el.contentDocument, el, depth + 1);
                    } catch (_) { /* 跨域 iframe 忽略 */ }
                }
            }
        };

        walk(document, null, 0);
        rootCache = { at: now, items };
        return items.map(it => it.root);
    }

    const CANDIDATE_SEL = 'textarea, input, [contenteditable]';

    function pushCandidates(root, out) {
        let nodes;
        try { nodes = root.querySelectorAll(CANDIDATE_SEL); } catch (_) { return; }
        for (let i = 0; i < nodes.length && out.length < MAX_CANDIDATES; i++) {
            const el = nodes[i];
            if (!el || el.nodeType !== 1) continue;
            if (isEditable(el) && isVisible(el)) out.push(el);
        }
    }

    function collectCandidates() {
        const out = [];
        // 快路径：绝大多数站点的主文档就够，一条原生选择器搞定，不碰 shadow/iframe
        pushCandidates(document, out);
        if (out.length > 0) return out;

        // 慢路径：主文档没有候选，才去遍历 shadow root / 同源 iframe
        for (const root of collectRoots()) {
            if (root === document) continue;
            pushCandidates(root, out);
            if (out.length >= MAX_CANDIDATES) break;
        }
        return out;
    }

    function findTarget() {
        // 优先级 1：最近获得焦点且仍然有效的元素
        const recent = normalizeTarget(lastFocusedEditable);
        if (recent && recent.isConnected && isEditable(recent) && isVisible(recent)) return recent;

        // 优先级 2：当前 activeElement（穿透 shadow root）
        const active = normalizeTarget(deepActiveElement(document));
        if (active && active.isConnected && isEditable(active) && isVisible(active)) return active;

        // 优先级 3：全局扫描与评分，单次遍历取最高分
        const candidates = collectCandidates();
        let best = null;
        let bestScore = -Infinity;
        for (const el of candidates) {
            const s = getScore(el);
            if (s > bestScore) {
                best = el;
                bestScore = s;
            }
        }
        return best;
    }

    // ================= 11. 模拟真实输入/粘贴 (React/Vue 兼容) =================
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

    // input / textarea 插入：按 maxlength 截断 + 在光标处局部插入 + 尽量保留撤销栈
    function insertIntoField(el, text) {
        const doc = el.ownerDocument;
        const raw = typeof el.value === 'string' ? el.value : '';

        let start = el.selectionStart;
        let end = el.selectionEnd;
        if (typeof start !== 'number' || typeof end !== 'number') {
            start = raw.length;
            end = raw.length;
        }
        if (start > end) { const t = start; start = end; end = t; }

        const max = typeof el.maxLength === 'number' && el.maxLength >= 0 ? el.maxLength : Infinity;
        const retained = raw.length - (end - start); // 替换选区后仍保留的字符数
        const available = Number.isFinite(max) ? Math.max(0, max - retained) : text.length;
        const limited = available >= text.length ? text : text.slice(0, Math.max(0, available));
        const truncated = limited.length < text.length;

        if (!limited) {
            return { ok: false, inserted: '', truncated, reason: 'maxlength' };
        }

        try { el.focus({ preventScroll: true }); } catch (_) { try { el.focus(); } catch (__) { /* ignore */ } }
        try { el.setSelectionRange(start, end); } catch (_) { /* 部分 type 不支持 selection API */ }

        // 1) 原生插入命令：进入撤销栈，且会派发 beforeinput / input
        let done = false;
        try { done = doc.execCommand('insertText', false, limited); } catch (_) { done = false; }

        // 校验是否真的写进去了（execCommand 在个别 type 上会假成功）
        const wrote = typeof el.value === 'string' && el.value.slice(start, start + limited.length) === limited;
        if (!done || !wrote) {
            // 2) 原生 setter 兜底
            const next = raw.slice(0, start) + limited + raw.slice(end);
            setNativeValue(el, next);
            const caret = start + limited.length;
            try { el.setSelectionRange(caret, caret); } catch (_) { /* ignore */ }

            const win = doc.defaultView || window;
            const InputEv = win.InputEvent;
            if (InputEv) {
                el.dispatchEvent(new InputEv('input', {
                    bubbles: true, composed: true, data: limited, inputType: 'insertFromPaste'
                }));
            } else {
                el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            }
            el.dispatchEvent(new Event('change', { bubbles: true }));
        }

        return { ok: true, inserted: limited, truncated };
    }

    // 保证选区落在编辑宿主内。preferEnd=true 时强制落到末尾：
    // 对没聚焦过的 contenteditable 调用 focus()，规范行为是把光标放到编辑区"开头"，
    // 不纠正的话文本会被插到最前面。
    function ensureCaretInside(hostEl, doc, preferEnd) {
        const sel = doc.getSelection ? doc.getSelection() : null;
        if (!sel) return;
        if (!preferEnd && sel.rangeCount > 0) {
            const node = sel.getRangeAt(0).commonAncestorContainer;
            if (node === hostEl || hostEl.contains(node)) return;
        }
        const range = doc.createRange();
        range.selectNodeContents(hostEl);
        range.collapse(false); // 落到末尾
        sel.removeAllRanges();
        sel.addRange(range);
    }

    function nextFrame(doc) {
        const win = doc.defaultView || window;
        return new Promise(resolve => {
            let done = false;
            const fin = () => { if (done) return; done = true; resolve(); };
            try { win.requestAnimationFrame(fin); } catch (_) { /* ignore */ }
            setTimeout(fin, 40); // 后台标签页里 rAF 可能不触发，兜底
        });
    }

    // 等"内容真的变长了"，而不是拍脑袋 sleep 一个固定时长。
    // 同步插入会立刻返回；异步渲染的编辑器一旦写入 DOM，MutationObserver 立刻放行。
    function waitForGrowth(el, before, timeoutMs) {
        return new Promise(resolve => {
            let settled = false;
            let mo = null;
            const finish = (val) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (mo) { try { mo.disconnect(); } catch (_) { /* ignore */ } }
                resolve(val);
            };
            const timer = setTimeout(() => finish(contentLen(el) > before), timeoutMs);
            try {
                mo = new MutationObserver(() => { if (contentLen(el) > before) finish(true); });
                mo.observe(el, { childList: true, subtree: true, characterData: true });
            } catch (_) { mo = null; }
            if (contentLen(el) > before) finish(true);
        });
    }

    // 已知的富文本编辑器特征：这类编辑器的 DOM 只是渲染结果，真相在内核模型里
    const FRAMEWORK_SEL = [
        '.ProseMirror', '.ql-editor', '.DraftEditor-root', '.CodeMirror', '.cm-editor',
        '.monaco-editor', '.tox-edit-area', '[data-lexical-editor]', '[data-slate-editor]',
        '[data-lexical-editor="true"]'
    ].join(',');

    function isFrameworkEditor(el) {
        try {
            if (el.matches(FRAMEWORK_SEL)) return true;
            if (el.closest && el.closest(FRAMEWORK_SEL)) return true;
            if (el.querySelector && el.querySelector(FRAMEWORK_SEL)) return true;
        } catch (_) { /* 选择器异常按原生处理 */ }
        return false;
    }

    // 构造合成 paste 事件。部分内核会丢弃构造参数里的 clipboardData（拿到 null），
    // 编辑器取不到数据就直接放弃，所以补一层自有属性兜底。
    function makePasteEvent(win, clip) {
        const dt = new win.DataTransfer();
        dt.setData('text/plain', clip.text);
        if (clip.html) dt.setData('text/html', clip.html);
        const ev = new win.ClipboardEvent('paste', {
            bubbles: true, cancelable: true, composed: true, clipboardData: dt
        });
        if (!ev.clipboardData) {
            try { Object.defineProperty(ev, 'clipboardData', { value: dt, configurable: true }); } catch (_) { /* ignore */ }
        }
        return ev;
    }

    // contenteditable 插入：按"编辑器是否自己维护模型"分层，不做无差别的三级降级。
    async function insertIntoContentEditable(hostEl, clip, preferEnd) {
        const doc = hostEl.ownerDocument;
        const win = doc.defaultView || window;

        ensureCaretInside(hostEl, doc, preferEnd);

        const framework = isFrameworkEditor(hostEl);
        // 框架编辑器只能走它自己的粘贴管线；原生编辑器不先发 paste（没监听器，纯白等）。
        // 用户开了富文本时也优先 paste，否则 HTML 会丢。
        const allowPaste = (framework || !!clip.html) &&
            typeof win.ClipboardEvent === 'function' && typeof win.DataTransfer === 'function';

        const tryPaste = async () => {
            const before = contentLen(hostEl);
            let ev;
            try { ev = makePasteEvent(win, clip); } catch (_) { return null; }
            try { hostEl.dispatchEvent(ev); } catch (_) { return null; }

            if (ev.defaultPrevented) {
                // 编辑器接管了这次粘贴：只等它自己写进去，绝不再降级插入。
                // 继续降级 = 同一段文字插两份，且模型/DOM 必然错位（回车不生效、字留在框里）。
                return (await waitForGrowth(hostEl, before, 300))
                    ? { ok: true, inserted: clip.text, method: 'paste-event' }
                    : { ok: false, reason: 'editor-claimed' };
            }
            return (await waitForGrowth(hostEl, before, 180))
                ? { ok: true, inserted: clip.text, method: 'paste-event' }
                : null;
        };

        const tryExec = async () => {
            const before = contentLen(hostEl);
            let done = false;
            try { done = doc.execCommand('insertText', false, clip.text); } catch (_) { done = false; }
            if (!done) return null;
            if (contentLen(hostEl) > before) {
                return { ok: true, inserted: clip.text, method: 'execCommand' };
            }
            return (await waitForGrowth(hostEl, before, 80))
                ? { ok: true, inserted: clip.text, method: 'execCommand' }
                : null;
        };

        const steps = allowPaste ? [tryPaste, tryExec] : [tryExec];
        for (const step of steps) {
            const r = await step();
            if (r && r.ok) return r;
            // 编辑器已经接管却没能写进去：再试下一条只会重复插入，直接收手
            if (r && r.reason === 'editor-claimed') return r;
        }

        // 框架编辑器到此为止：硬插 DOM 必然"看着有、回车不认"，宁可明确拒绝并让用户手动 Ctrl+V，
        // 也不留一段按回车无效的字。
        if (framework) return { ok: false, reason: 'framework-reject' };

        // 原生 contenteditable：DOM 就是模型本身，Range 插入是安全的最后一级
        const sel = doc.getSelection ? doc.getSelection() : null;
        let range = null;
        if (sel && sel.rangeCount > 0) {
            const r = sel.getRangeAt(0);
            if (hostEl === r.commonAncestorContainer || hostEl.contains(r.commonAncestorContainer)) {
                range = r.cloneRange();
            }
        }
        if (!range) {
            range = doc.createRange();
            range.selectNodeContents(hostEl);
            range.collapse(false);
        }
        range.deleteContents();
        const textNode = doc.createTextNode(clip.text);
        range.insertNode(textNode);
        range.setStartAfter(textNode);
        range.collapse(true);
        if (sel) {
            sel.removeAllRanges();
            sel.addRange(range);
        }

        const InputEv = win.InputEvent;
        if (InputEv) {
            hostEl.dispatchEvent(new InputEv('input', {
                bubbles: true, composed: true, data: clip.text, inputType: 'insertFromPaste'
            }));
        } else {
            hostEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        }
        return { ok: true, inserted: clip.text, truncated: false, method: 'range' };
    }

    async function pasteInto(target, clip) {
        const doc = target.ownerDocument || document;
        const alreadyFocused = doc.activeElement === target;

        if (!alreadyFocused) {
            // 只有真的需要切焦点时才等一帧，让编辑器把选区准备好。
            try { target.focus({ preventScroll: true }); } catch (_) { try { target.focus(); } catch (__) { /* ignore */ } }
            await nextFrame(doc);
        }

        if (isField(target)) return insertIntoField(target, clip.text);
        // 原本没聚焦过的编辑器，focus() 会把光标顶到开头，必须显式落到末尾
        if (target.isContentEditable) return insertIntoContentEditable(target, clip, !alreadyFocused);
        return { ok: false, reason: 'unsupported' };
    }

    // 用"实际插入了什么"做校验，并把空白归一化，避免编辑器重排导致误报失败
    function verifyInserted(target, inserted) {
        if (!inserted) return false;
        const norm = s => String(s).replace(/\s+/g, ' ').trim();
        const want = norm(inserted);
        if (!want) return true;

        const content = norm(isField(target) ? (target.value || '') : (target.textContent || ''));
        if (!content) return false;
        if (content.includes(want)) return true;

        // 长文本被编辑器拆成多段/加了换行时，退一步用最长行做样本
        const sample = want.slice(0, 48);
        return content.includes(sample);
    }

    // ================= 12. Toast 提示系统 =================
    function showToast(message, type = 'info') {
        const toast = document.createElement('div');
        toast.className = `toast ${type}`;
        toast.textContent = message;
        toastContainer.appendChild(toast);

        let removed = false;
        const remove = () => {
            if (removed) return;
            removed = true;
            toast.classList.add('leaving');
            const drop = () => { if (toast.parentNode) toast.parentNode.removeChild(toast); };
            toast.addEventListener('transitionend', drop, { once: true });
            setTimeout(drop, 320); // 兜底：reduced-motion 下 transitionend 可能不触发
        };

        const timer = setTimeout(remove, TOAST_DURATION);
        toast.addEventListener('click', () => {
            clearTimeout(timer);
            remove();
        });
    }

    // ================= 13. 剪贴板读取 =================
    function withTimeout(promise, ms) {
        return Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))
        ]);
    }

    // 只读纯文本：readText 比 read() 快一个量级，也不会弹"允许查看剪贴板"的权限气泡。
    // 必须在用户手势的同一个 task 里调用（handleClick 一进来就调），否则会丢用户激活。
    function readClipboardText() {
        if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
            return Promise.reject(new Error('Clipboard API unavailable'));
        }
        return navigator.clipboard.readText().then(t => t || '');
    }

    // 富文本 HTML 只在用户主动开启、且目标是 contenteditable 时才去取，并且带超时，
    // 避免 clipboard.read() 卡住主流程（上一版"点一下等很久"的主因）
    async function readRichHtml(timeoutMs) {
        if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') return '';
        try {
            const items = await withTimeout(navigator.clipboard.read(), timeoutMs);
            for (const item of items) {
                if (item.types && item.types.includes('text/html')) {
                    return await (await item.getType('text/html')).text();
                }
            }
        } catch (_) { /* 权限/超时/不支持，一律降级为纯文本 */ }
        return '';
    }

    // ================= 14. 主执行流程 =================
    function setBtnState(icon, disabled) {
        btn.textContent = icon;
        btn.classList.toggle('disabled', !!disabled);
    }

    async function handleClick() {
        if (isProcessing) return;
        isProcessing = true;
        btn.classList.add('disabled');

        const widthBackup = btn.style.width;
        btn.style.width = '50px'; // 锁定宽度，避免 emoji 宽度差异导致抖动
        let lockMs = LOCK_OK;

        try {
            // 关键：先在用户手势的同一个 task 里发起剪贴板读取，再同步扫描目标，
            // 两者并行，不再"读完剪贴板才去扫页面"。
            const clipPromise = readClipboardText();
            setBtnState('🔍', true);
            const target = findTarget();

            let text;
            try {
                text = await clipPromise;
            } catch (_) {
                showToast('无法读取剪贴板，请检查浏览器权限', 'error');
                setBtnState('❌', true);
                lockMs = LOCK_FAIL;
                return;
            }

            if (!text || !text.trim()) {
                showToast('剪贴板中没有可粘贴的文本', 'warning');
                setBtnState('⚠️', true);
                lockMs = LOCK_FAIL;
                return;
            }

            if (!target) {
                showToast('未找到可输入的文本框', 'error');
                setBtnState('❌', true);
                lockMs = LOCK_FAIL;
                return;
            }

            const clip = { text: text, html: '' };
            if (richEnabled && target.isContentEditable) {
                clip.html = await readRichHtml(400);
            }

            setBtnState('📋', true); // 粘贴中
            const result = await pasteInto(target, clip);

            if (!result || !result.ok) {
                if (result && result.reason === 'framework-reject') {
                    // 宁可少一次"假成功"，也不留一段回车不认的字
                    showToast('该编辑器不支持自动写入，请按 Ctrl+V 手动粘贴', 'warning');
                } else if (result && result.reason === 'editor-claimed') {
                    showToast('编辑器未接受这次粘贴，请手动 Ctrl+V 一次', 'warning');
                } else {
                    showToast('粘贴失败，请重试', 'error');
                }
                setBtnState('⚠️', true);
                lockMs = LOCK_FAIL;
                console.warn('[Auto Paste] 插入未生效:', result, target);
                return;
            }

            if (!verifyInserted(target, result.inserted)) {
                showToast('粘贴可能未成功，请检查', 'warning');
                setBtnState('⚠️', true);
                lockMs = LOCK_FAIL;
                return;
            }

            setBtnState('✅', true);
            if (result.truncated) {
                showToast(`已粘贴，但受 maxlength 限制截断为 ${result.inserted.length} 字符`, 'warning');
            } else {
                showToast('✓ 已粘贴', 'success');
            }
            if (result.method === 'range') {
                console.info('[Auto Paste] 走了 Range 兜底（原生 contenteditable），无撤销记录');
            }
        } catch (err) {
            showToast('发生未知错误', 'error');
            setBtnState('❌', true);
            lockMs = LOCK_FAIL;
            console.error('[Auto Paste] Error:', err);
        } finally {
            btn.style.width = widthBackup;
            setTimeout(() => {
                setBtnState('📋', false);
                isProcessing = false;
            }, lockMs);
        }
    }

    // ================= 15. Alt+V 快捷键 =================
    document.addEventListener('keydown', (e) => {
        if (!shortcutEnabled || e.repeat) return;
        if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
        if (e.key !== 'v' && e.key !== 'V') return;
        e.preventDefault();
        handleClick();
    }, true);

})();
