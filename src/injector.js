/**
 * Antigravity 无侵入式增强插件注入脚本（v7）
 * 集成：中文汉化（WeakMap 无损还原）+ 背景媒体库（图片/视频/原生选文件/文件夹）+ 开源参考特效 + 分栏插件控制中心
 */
(function initAntigravityZhPlugin(payload) {
  const GLOBAL_KEY = '__AGY_ZH_PLUGIN__';
  const VERSION = 29;
  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEXTAREA',
    'INPUT',
    'CODE',
    'PRE',
    'KBD',
    'SAMP',
    'SVG',
  ]);
  const SKIP_SELECTORS = [
    ...Array.from(SKIP_TAGS, tag => tag.toLowerCase()),
    '.monaco-editor',
    '.xterm',
    '.view-lines',
    '.prose',
    '.markdown-body',
    '[contenteditable]:not([contenteditable="false"])',
    '[translate="no"]',
    '[data-agy-zh-ignore="true"]',
    '#agy-zh-toggle-pill',
    '#agy-zh-dock',
    '#agy-pixel-office',
    '#agy-ops-modal',
  ].join(',');
  const TRANSLATABLE_ATTRS = ['placeholder', 'title', 'aria-label'];
  const VIDEO_RE = /\.(mp4|webm|mov)$/i;

  function shouldSkipElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.closest && el.closest(SKIP_SELECTORS)) return true;
    return false;
  }

  function looksLikeCodeOrPath(text) {
    if (!text || text.length > 500) return true;
    if (/^[\d\s.,:%+\-*/=<>()[\]{}]+$/.test(text)) return true;
    if (/^(https?:\/\/|file:\/\/|\/Users\/|~\/|[A-Za-z]:\\)/.test(text)) return true;
    return false;
  }

  function restorePreviousVersion(existing) {
    if (typeof existing.restoreSubtree === 'function') {
      existing.restoreSubtree(document);
      return;
    }
    // Older injectors kept the first source forever. Undo only changes that still
    // match that injector's translation, keeping labels the host has since reused.
    if (existing.locale === 'en' || typeof existing.applyAll !== 'function' ||
        typeof existing.translateString !== 'function') return;
    const changes = new MutationObserver(() => {});
    changes.observe(document, {
      subtree: true, characterDataOldValue: true, attributeOldValue: true,
      attributeFilter: TRANSLATABLE_ATTRS,
    });
    try {
      existing.locale = 'en';
      existing.applyAll();
      for (const { target, attributeName, oldValue } of changes.takeRecords()) {
        const restored = attributeName ? target.getAttribute(attributeName) : target.nodeValue;
        if (existing.translateString(restored) === oldValue) continue;
        if (!attributeName) target.nodeValue = oldValue;
        else if (oldValue === null) target.removeAttribute(attributeName);
        else target.setAttribute(attributeName, oldValue);
      }
    } finally {
      changes.disconnect();
    }
  }

  function createOrUpdateState(data) {
    const existing = window[GLOBAL_KEY];
    if (existing) {
      if (existing.version !== VERSION) {
        if (existing.observer) existing.observer.disconnect();
        restorePreviousVersion(existing);
        if (existing.pendingTimer) {
          clearTimeout(existing.pendingTimer);
          existing.pendingTimer = null;
        }
        if (existing.confirmTimer) {
          clearTimeout(existing.confirmTimer);
          existing.confirmTimer = null;
        }
        if (typeof existing.destroyEffects === 'function') existing.destroyEffects();
        if (typeof existing.destroyPixelOffice === 'function') existing.destroyPixelOffice();
        if (typeof existing.destroyOpsOverlay === 'function') existing.destroyOpsOverlay();
        if (typeof existing.destroyBgMedia === 'function') existing.destroyBgMedia();
        if (typeof existing.destroyBgVideo === 'function') existing.destroyBgVideo();
        if (typeof existing.cleanupDockListeners === 'function') existing.cleanupDockListeners();
        for (const id of ['agy-zh-toggle-pill', 'agy-zh-dock', 'agy-bg-video', 'agy-bg-media', 'agy-pixel-office', 'agy-ops-modal', 'agy-fx-canvas']) {
          const el = document.getElementById(id);
          if (el) el.remove();
        }
      } else {
        if (data.sessionKey) existing.updateSession(data.sessionKey, data.apiBase);
        existing.dict = data.dict || existing.dict;
        existing.locale = data.locale || existing.locale;
        existing.floatingToggle =
          typeof data.floatingToggle === 'boolean'
            ? data.floatingToggle
            : existing.floatingToggle;
        if (typeof data.customCssEnabled === 'boolean') {
          existing.customCssEnabled = data.customCssEnabled;
        }
        if (typeof data.customCss === 'string') {
          existing.customCss = data.customCss;
        }
        if (typeof data.themePreset === 'string') {
          existing.themePreset = data.themePreset;
        }
        if (typeof data.chatWidth === 'number') {
          existing.chatWidth = data.chatWidth;
        }
        if (typeof data.fontSize === 'number') {
          existing.fontSize = data.fontSize;
        }
        if (typeof data.effects === 'boolean') {
          existing.effects = data.effects;
        }
        if (typeof data.effectPreset === 'string') {
          existing.effectPreset = data.effectPreset;
        }
        if (typeof data.pixelOffice === 'boolean') {
          existing.pixelOffice = data.pixelOffice;
        }
        if (typeof data.bgEnabled === 'boolean') {
          existing.bgEnabled = data.bgEnabled;
        }
        if (typeof data.bgCurrentPath === 'string') {
          existing.bgCurrentPath = data.bgCurrentPath;
        }
        if (typeof data.bgOpacity === 'number') {
          existing.bgOpacity = data.bgOpacity;
        }
        if (typeof data.bgBlur === 'number') {
          existing.bgBlur = data.bgBlur;
        }
        if (data.bgFit === 'cover' || data.bgFit === 'contain') {
          existing.bgFit = data.bgFit;
        }
        if (data.mediaLibrary && Array.isArray(data.mediaLibrary.items)) {
          existing.mediaLibrary = data.mediaLibrary;
        }
        if (typeof data.apiBase === 'string') {
          existing.apiBase = data.apiBase;
        }
        existing.applyAll();
        existing.syncCustomCss();
        existing.syncTheme();
        existing.syncBgMedia();
        existing.syncEffects();
        existing.syncPixelOffice();
        existing.syncDock();
        return { updated: true, count: existing.translatedCount };
      }
    }

    const originalTextMap = new WeakMap();
    const originalAttrMap = new WeakMap();

    // Keep the capability in this closure. Never put it in a media URL, DOM or config file.
    let sessionKey = data.sessionKey;
    let serviceBase = data.apiBase;
    function studioFetch(endpoint, options = {}) {
      if (!serviceBase || !/^\/(?!\/)/.test(endpoint)) throw new Error('Studio 服务不可用');
      const headers = { ...options.headers };
      if (sessionKey) headers['X-Studio-Session'] = sessionKey;
      return fetch(serviceBase + endpoint, { ...options, headers, redirect: 'error', credentials: 'omit' });
    }

    const state = {
      version: VERSION,
      updateSession(key, base) {
        if (sessionKey !== key) {
          this.accountsLastFetch = 0;
          this.tokenUsageLastFetch = 0;
        }
        sessionKey = key;
        serviceBase = base;
      },
      dict: data.dict || {},
      locale: data.locale || 'zh-CN',
      floatingToggle: Boolean(data.floatingToggle),
      customCssEnabled: data.customCssEnabled !== false,
      customCss: typeof data.customCss === 'string' ? data.customCss : '',
      themePreset: data.themePreset || 'default',
      chatWidth: typeof data.chatWidth === 'number' ? data.chatWidth : 960,
      fontSize: typeof data.fontSize === 'number' ? data.fontSize : 14,
      effects: data.effects !== false,
      effectPreset: data.effectPreset || 'sakura',
      pixelOffice: data.pixelOffice !== false,
      activeEffectPreset: null,
      bgEnabled: data.bgEnabled !== false,
      bgCurrentPath: typeof data.bgCurrentPath === 'string' ? data.bgCurrentPath : '',
      bgOpacity: typeof data.bgOpacity === 'number' ? data.bgOpacity : 0.2,
      bgBlur: typeof data.bgBlur === 'number' ? data.bgBlur : 0,
      bgFit: data.bgFit === 'contain' ? 'contain' : 'cover',
      mediaLibrary: data.mediaLibrary || { folders: [], items: [] },
      apiBase: typeof data.apiBase === 'string' ? data.apiBase : 'http://127.0.0.1:9223',
      panelOpen: false,
      activeTab: 'look',
      busyAction: false,
      dictMaintOpen: false,
      accountsData: null,
      accountsFetching: false,
      accountsLastFetch: 0,
      accountNotice: '',
      accountError: '',
      editingAccountId: null,
      confirmActionKey: null,
      confirmTimer: null,
      translatedCount: 0,
      observer: null,
      pendingTimer: null,
      fxCleanup: null,
      officeCleanup: null,
      opsCleanup: null,
      mediaCleanup: null,
      tokenUsage: null,
      tokenUsageFetching: false,
      tokenUsageLastFetch: 0,
      tokenPage: 0,

      formatCompactTokens(n) {
        const val = Number(n) || 0;
        if (val >= 1e9) return `${(val / 1e9).toFixed(2)}B`;
        if (val >= 1e6) return `${(val / 1e6).toFixed(1)}M`;
        if (val >= 1e3) return `${(val / 1e3).toFixed(1)}K`;
        return String(Math.round(val));
      },

      async fetchTokenUsage(force = false) {
        if (!this.apiBase || this.tokenUsageFetching) return;
        const now = Date.now();
        if (!force && now - this.tokenUsageLastFetch < 12000) return;
        this.tokenUsageFetching = true;
        try {
          const res = await studioFetch('/token-usage', { cache: 'no-store' });
          if (res.ok) {
            this.tokenUsage = await res.json();
            this.tokenUsageLastFetch = Date.now();
            this.renderTokenUsageUI();
          }
        } catch {
          // ignore network errors
        } finally {
          this.tokenUsageFetching = false;
        }
      },

      setConfirmAction(key) {
        if (this.confirmTimer) {
          clearTimeout(this.confirmTimer);
          this.confirmTimer = null;
        }
        this.confirmActionKey = key || null;
        if (key) {
          this.confirmTimer = setTimeout(() => {
            this.confirmActionKey = null;
            this.confirmTimer = null;
            this.renderAccountsUI();
          }, 4000);
        }
      },

      async fetchAccounts(force = false, interactive = false) {
        if (!this.apiBase || this.accountsFetching) return;
        const now = Date.now();
        if (!force && now - this.accountsLastFetch < 15000) return;
        this.accountsFetching = true;
        try {
          const qs = interactive ? '?interactive=1' : '';
          const res = await studioFetch(`/accounts${qs}`, { cache: 'no-store' });
          if (res.status === 404) {
            this.accountError = '守护进程未重载（404），请重启 com.antigravity.zh-studio';
            return;
          }
          const raw = await res.text();
          let json = null;
          try {
            json = raw ? JSON.parse(raw) : null;
          } catch {
            this.accountError = raw ? raw.slice(0, 120) : `HTTP ${res.status}`;
            return;
          }
          if (res.ok && json?.ok) {
            this.accountsData = json;
            this.accountsLastFetch = Date.now();
            this.accountError = json.lastActionError || '';
          } else {
            this.accountError = json?.error || `读取账号状态失败 (HTTP ${res.status})`;
          }
        } catch (err) {
          this.accountError = `连接守护进程失败：${err.message}`;
        } finally {
          this.accountsFetching = false;
          this.renderAccountsUI();
        }
      },

      renderAccountsUI() {
        const data = this.accountsData;
        const active = data?.active || null;
        const accounts = Array.isArray(data?.accounts) ? data.accounts : [];

        // 1. 更新顶栏账号状态胶囊
        const pill = document.getElementById('agy-header-account-pill');
        if (pill) {
          pill.innerHTML = '';
          const dot = document.createElement('span');
          Object.assign(dot.style, {
            width: '6px',
            height: '6px',
            borderRadius: '50%',
            flexShrink: '0',
          });
          const label = document.createElement('span');
          Object.assign(label.style, {
            maxWidth: '92px',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          });
          if (active?.needsLogin || this.googleLoginVisible()) {
            dot.style.background = '#f59e0b';
            label.textContent = '请先登录';
          } else if (active?.savedOnly) {
            dot.style.background = '#94a3b8';
            label.textContent = data.lastUsed ? '上次 · ' + data.lastUsed.alias : '账号管理';
          } else if (active?.matchedAlias) {
            dot.style.background = '#22c55e';
            label.textContent = active.matchedAlias;
          } else if (active?.exists) {
            dot.style.background = '#f59e0b';
            label.textContent = active.email ? active.email.split('@')[0] : '未存档账号';
          } else if (active?.needsAuth) {
            dot.style.background = '#f59e0b';
            label.textContent = '待授权';
          } else {
            dot.style.background = '#64748b';
            label.textContent = '账号管理';
          }
          const caret = document.createElement('span');
          caret.textContent = '▾';
          caret.style.fontSize = '9px';
          caret.style.opacity = '0.75';
          pill.appendChild(dot);
          pill.appendChild(label);
          pill.appendChild(caret);
        }

        // 2. 更新账号页当前账号卡片
        const curTitle = document.getElementById('agy-acc-cur-title');
        const curTag = document.getElementById('agy-acc-cur-tag');
        if (curTitle && curTag) {
          if (!data) {
            curTitle.textContent = this.accountsFetching ? '正在读取账号信息...' : '等待守护进程响应...';
            curTag.textContent = '';
            curTag.style.display = 'none';
          } else if (active?.savedOnly && !this.googleLoginVisible()) {
            curTitle.textContent = data.lastUsed?.email || data.lastUsed?.alias || '尚未记录最近使用的账号';
            curTag.textContent = data.lastUsed ? '上次使用' : '未核验';
            curTag.style.display = 'inline-block';
            curTag.style.background = 'rgba(148, 163, 184, 0.2)';
            curTag.style.color = '#cbd5e1';
          } else if (active?.needsAuth) {
            curTitle.textContent = '本次未能核验登录，已保存账号仍保留';
            curTag.textContent = '待授权';
            curTag.style.display = 'inline-block';
            curTag.style.background = 'rgba(245, 158, 11, 0.22)';
            curTag.style.color = '#fcd34d';
          } else if (active?.unavailable) {
            curTitle.textContent = active.error || '钥匙串暂不可用';
            curTag.textContent = '不可用';
            curTag.style.display = 'inline-block';
            curTag.style.background = 'rgba(239, 68, 68, 0.22)';
            curTag.style.color = '#fca5a5';
          } else if (!active?.exists || active.needsLogin || this.googleLoginVisible()) {
            curTitle.textContent = '请先完成 Google 登录';
            curTag.textContent = '未登录';
            curTag.style.display = 'inline-block';
            curTag.style.background = 'rgba(148, 163, 184, 0.2)';
            curTag.style.color = '#cbd5e1';
          } else {
            curTitle.textContent = active.email || `本机凭据 (${active.slot || 'keychain'})`;
            curTag.style.display = 'inline-block';
            if (active.matchedId) {
              curTag.textContent = `已存档: ${active.matchedAlias || '未命名'}`;
              curTag.style.background = 'rgba(34, 197, 94, 0.2)';
              curTag.style.color = '#86efac';
            } else {
              curTag.textContent = '未存档';
              curTag.style.background = 'rgba(245, 158, 11, 0.2)';
              curTag.style.color = '#fcd34d';
            }
          }
        }

        // 3. 更新「+ 登录新号」二段确认文案
        const addNewBtn = document.getElementById('agy-acc-add-new');
        if (addNewBtn) {
          const confirming = this.confirmActionKey === 'add-new';
          addNewBtn.textContent = confirming ? '确认退出并登新号?' : '+ 登录新号';
          addNewBtn.style.background = confirming
            ? 'rgba(245, 158, 11, 0.32)'
            : 'rgba(255, 255, 255, 0.07)';
          addNewBtn.style.borderColor = confirming
            ? 'rgba(251, 191, 36, 0.7)'
            : 'rgba(255, 255, 255, 0.14)';
          addNewBtn.style.color = confirming ? '#fde68a' : '#e2e8f0';
        }

        // 4. 更新提示与错误栏
        const banner = document.getElementById('agy-acc-banner');
        if (banner) {
          if (this.accountError) {
            banner.style.display = 'block';
            banner.style.background = 'rgba(239, 68, 68, 0.16)';
            banner.style.borderColor = 'rgba(248, 113, 113, 0.38)';
            banner.style.color = '#fecaca';
            banner.textContent = this.accountError;
          } else if (this.accountNotice) {
            banner.style.display = 'block';
            banner.style.background = 'rgba(59, 130, 246, 0.16)';
            banner.style.borderColor = 'rgba(96, 165, 250, 0.38)';
            banner.style.color = '#bfdbfe';
            banner.textContent = this.accountNotice;
          } else {
            banner.style.display = 'none';
            banner.textContent = '';
          }
        }

        // 5. 渲染已保存账号列表
        const listEl = document.getElementById('agy-account-list');
        if (!listEl) return;
        listEl.innerHTML = '';

        if (accounts.length === 0) {
          const empty = document.createElement('div');
          empty.textContent = '暂无已保存账号，点击上方「保存/更新当前」开始存档';
          Object.assign(empty.style, {
            fontSize: '10.5px',
            color: '#94a3b8',
            textAlign: 'center',
            padding: '12px 6px',
            lineHeight: '1.5',
            borderRadius: '8px',
            border: '1px dashed rgba(255, 255, 255, 0.12)',
          });
          listEl.appendChild(empty);
          return;
        }

        const makeMiniBtn = (label, styles, onClick) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.textContent = label;
          Object.assign(b.style, {
            padding: '2px 6px',
            fontSize: '10px',
            fontWeight: '600',
            borderRadius: '5px',
            border: '1px solid rgba(255, 255, 255, 0.14)',
            background: 'rgba(255, 255, 255, 0.06)',
            color: '#e2e8f0',
            cursor: 'pointer',
            flexShrink: '0',
            ...styles,
          });
          b.addEventListener('click', (e) => {
            e.stopPropagation();
            onClick();
          });
          return b;
        };

        for (const item of accounts) {
          const row = document.createElement('div');
          Object.assign(row.style, {
            display: 'flex',
            flexDirection: 'column',
            gap: '5px',
            padding: '7px 8px',
            borderRadius: '8px',
            background: item.isActive
              ? 'rgba(34, 197, 94, 0.12)'
              : 'rgba(255, 255, 255, 0.05)',
            border: item.isActive
              ? '1px solid rgba(74, 222, 128, 0.42)'
              : '1px solid rgba(255, 255, 255, 0.1)',
          });

          if (this.editingAccountId === item.id) {
            const editRow = document.createElement('div');
            Object.assign(editRow.style, { display: 'flex', gap: '4px', alignItems: 'center' });
            const inp = document.createElement('input');
            inp.type = 'text';
            inp.value = item.alias || '';
            inp.placeholder = '输入新别名...';
            inp.maxLength = 32;
            Object.assign(inp.style, {
              flex: '1',
              minWidth: '0',
              padding: '3px 6px',
              fontSize: '11px',
              borderRadius: '5px',
              border: '1px solid rgba(96, 165, 250, 0.6)',
              background: 'rgba(15, 23, 32, 0.9)',
              color: '#f8fafc',
              outline: 'none',
            });
            inp.addEventListener('click', (e) => e.stopPropagation());
            const doSave = async () => {
              const nextAlias = inp.value.trim();
              if (!nextAlias) {
                this.accountError = '别名不能为空';
                this.renderAccountsUI();
                return;
              }
              try {
                const res = await this.apiPost('/accounts/rename', {
                  id: item.id,
                  alias: nextAlias,
                });
                if (res?.ok) {
                  this.accountsData = res;
                  this.editingAccountId = null;
                  this.accountError = '';
                  this.accountNotice = `已重命名为「${nextAlias}」`;
                } else {
                  this.accountError = res?.error || '重命名失败';
                }
              } catch (err) {
                this.accountError = `重命名失败：${err.message}`;
              }
              this.renderAccountsUI();
            };
            inp.addEventListener('keydown', (e) => {
              e.stopPropagation();
              if (e.key === 'Enter') doSave();
              if (e.key === 'Escape') {
                this.editingAccountId = null;
                this.renderAccountsUI();
              }
            });
            editRow.appendChild(inp);
            editRow.appendChild(
              makeMiniBtn('存', { background: '#3b82f6', borderColor: '#3b82f6', color: '#fff' }, doSave)
            );
            editRow.appendChild(
              makeMiniBtn('取消', {}, () => {
                this.editingAccountId = null;
                this.renderAccountsUI();
              })
            );
            row.appendChild(editRow);
            listEl.appendChild(row);
            requestAnimationFrame(() => inp.focus());
            continue;
          }

          const top = document.createElement('div');
          Object.assign(top.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '6px',
          });

          const left = document.createElement('div');
          Object.assign(left.style, {
            display: 'flex',
            alignItems: 'center',
            gap: '7px',
            minWidth: '0',
            flex: '1',
          });
          const dot = document.createElement('span');
          Object.assign(dot.style, {
            width: '7px',
            height: '7px',
            borderRadius: '50%',
            background: item.isActive ? '#22c55e' : '#64748b',
            flexShrink: '0',
          });
          const infoCol = document.createElement('div');
          Object.assign(infoCol.style, { minWidth: '0', flex: '1' });
          const nameEl = document.createElement('div');
          nameEl.textContent = item.alias || '未命名账号';
          Object.assign(nameEl.style, {
            fontSize: '11.5px',
            fontWeight: '600',
            color: '#f8fafc',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          });
          const mailEl = document.createElement('div');
          mailEl.textContent = item.email || item.id;
          mailEl.title = item.email || item.id;
          Object.assign(mailEl.style, {
            fontSize: '9.5px',
            color: '#94a3b8',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          });
          infoCol.appendChild(nameEl);
          infoCol.appendChild(mailEl);
          left.appendChild(dot);
          left.appendChild(infoCol);

          const actions = document.createElement('div');
          Object.assign(actions.style, {
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            flexShrink: '0',
          });

          if (item.isActive) {
            const badge = document.createElement('span');
            badge.textContent = '当前';
            Object.assign(badge.style, {
              padding: '2px 5px',
              fontSize: '9.5px',
              fontWeight: '600',
              borderRadius: '4px',
              background: 'rgba(34, 197, 94, 0.22)',
              color: '#86efac',
            });
            actions.appendChild(badge);
          } else {
            const switchKey = `switch:${item.id}`;
            const confirmingSwitch = this.confirmActionKey === switchKey;
            actions.appendChild(
              makeMiniBtn(
                confirmingSwitch ? '确认重启?' : '切换',
                confirmingSwitch
                  ? { background: 'rgba(59, 130, 246, 0.85)', borderColor: '#60a5fa', color: '#fff' }
                  : { background: 'rgba(59, 130, 246, 0.24)', borderColor: 'rgba(96, 165, 250, 0.45)', color: '#dbeafe' },
                async () => {
                  if (this.busyAction) return;
                  if (active?.needsLogin || this.googleLoginVisible()) {
                    this.accountError = '请先完成 Google 登录，再核验当前登录';
                    this.renderAccountsUI();
                    return;
                  }
                  if (!confirmingSwitch) {
                    this.setConfirmAction(switchKey);
                    this.renderAccountsUI();
                    return;
                  }
                  this.setConfirmAction(null);
                  this.accountError = '';
                  this.busyAction = true;
                  this.accountNotice = `正在检查登录状态，准备切换到「${item.alias || item.email}」...`;
                  this.renderAccountsUI();
                  try {
                    const res = await this.apiPost('/accounts/switch', { id: item.id });
                    if (!res?.ok) {
                      this.accountNotice = '';
                      this.accountError = res?.error || '切换账号失败';
                      this.renderAccountsUI();
                    }
                  } catch (err) {
                    this.accountNotice = '';
                    this.accountError = `切换失败：${err.message}`;
                    this.renderAccountsUI();
                  } finally {
                    this.busyAction = false;
                  }
                }
              )
            );
          }

          actions.appendChild(
            makeMiniBtn('✎', { padding: '2px 5px' }, () => {
              this.setConfirmAction(null);
              this.editingAccountId = item.id;
              this.renderAccountsUI();
            })
          );

          if (!item.isActive && item.id !== data.lastUsed?.id) {
            const delKey = `del:${item.id}`;
            const confirmingDel = this.confirmActionKey === delKey;
            actions.appendChild(
              makeMiniBtn(
                confirmingDel ? '删?' : '×',
                confirmingDel
                  ? { background: 'rgba(239, 68, 68, 0.72)', borderColor: '#f87171', color: '#fff' }
                  : { padding: '2px 5px', color: '#fca5a5' },
                async () => {
                  if (!confirmingDel) {
                    this.setConfirmAction(delKey);
                    this.renderAccountsUI();
                    return;
                  }
                  this.setConfirmAction(null);
                  try {
                    const res = await this.apiPost('/accounts/remove', { id: item.id });
                    if (res?.ok) {
                      this.accountsData = res;
                      this.accountError = '';
                      this.accountNotice = `已移除「${item.alias || item.email}」`;
                    } else {
                      this.accountError = res?.error || '移除失败';
                    }
                  } catch (err) {
                    this.accountError = `移除失败：${err.message}`;
                  }
                  this.renderAccountsUI();
                }
              )
            );
          }

          top.appendChild(left);
          top.appendChild(actions);
          row.appendChild(top);
          listEl.appendChild(row);
        }
      },

      setTokenPage(nextPage) {
        const total = 4;
        this.tokenPage = ((nextPage % total) + total) % total;
        this.renderTokenUsageUI();
      },

      renderTokenUsageUI() {
        const data = this.tokenUsage;
        const badge = document.getElementById('agy-token-badge');
        const allTokens =
          data && data.ok
            ? (data.totalAllTokens ??
                (data.totalInputTokens || 0) +
                  (data.totalCacheReadTokens || 0) +
                  (data.totalOutputTokens || 0))
            : 0;
        if (badge) {
          if (data && data.ok) {
            badge.textContent = this.formatCompactTokens(allTokens);
            badge.title = `累计总 Token ${this.formatCompactTokens(allTokens)}（非缓存 ${this.formatCompactTokens(data.totalRealTokens)} · 缓存 ${this.formatCompactTokens(data.totalCacheReadTokens)}）`;
          } else {
            badge.textContent = '···';
          }
        }
        const card = document.getElementById('agy-token-card');
        if (!card) return;
        if (!data || !data.ok) {
          card.innerHTML = '<div style="color:#94a3b8;font-size:11px;">正在读取本地会话 Token 统计...</div>';
          return;
        }

        const pageTitles = ['总 Token 消耗', '今日与近 7 个自然日', '估算费用与 7 日趋势', '模型消耗排行'];
        const page = this.tokenPage || 0;
        const hitPct = ((data.cacheHitRate || 0) * 100).toFixed(1);
        const fmt = (n) => this.formatCompactTokens(n);
        const fmtUsd = (v) => `$${(Number(v) || 0).toFixed(2)}`;

        let bodyHtml = '';
        if (page === 0) {
          bodyHtml = `
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:4px;">
              <div style="font-size:18px;font-weight:700;color:#f8fafc;letter-spacing:-0.01em;">${fmt(allTokens)}</div>
              <div style="font-size:10px;color:#94a3b8;">${data.sessionsCount || 0} 会话 · ${data.requestsCount || 0} 次</div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:7px;">
              <div style="padding:5px 7px;border-radius:6px;background:rgba(255,255,255,0.045);">
                <div style="font-size:9.5px;color:#94a3b8;">非缓存输入</div>
                <div style="font-size:12px;font-weight:700;color:#e2e8f0;">${fmt(data.totalInputTokens)}</div>
              </div>
              <div style="padding:5px 7px;border-radius:6px;background:rgba(255,255,255,0.045);">
                <div style="font-size:9.5px;color:#94a3b8;">模型输出</div>
                <div style="font-size:12px;font-weight:700;color:#93c5fd;">${fmt(data.totalOutputTokens)}</div>
              </div>
              <div style="padding:5px 7px;border-radius:6px;background:rgba(255,255,255,0.045);">
                <div style="font-size:9.5px;color:#94a3b8;">缓存读取</div>
                <div style="font-size:12px;font-weight:700;color:#c4b5fd;">${fmt(data.totalCacheReadTokens)}</div>
              </div>
              <div style="padding:5px 7px;border-radius:6px;background:rgba(255,255,255,0.045);">
                <div style="font-size:9.5px;color:#94a3b8;">缓存命中率</div>
                <div style="font-size:12px;font-weight:700;color:#34d399;">${hitPct}%</div>
              </div>
            </div>
          `;
        } else if (page === 1) {
          const td = data.today || { allTokens: 0, realTokens: 0, cacheReadTokens: 0, outputTokens: 0, requests: 0 };
          const w7 = data.window7d || { allTokens: 0, realTokens: 0, cacheReadTokens: 0, outputTokens: 0, requests: 0 };
          const w7All = w7.allTokens ?? (w7.inputTokens || 0) + (w7.cacheReadTokens || 0) + (w7.outputTokens || 0);
          bodyHtml = `
            <div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">
              <div style="padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.045);">
                <div style="display:flex;justify-content:space-between;align-items:baseline;">
                  <span style="font-size:10px;color:#94a3b8;">今日总计</span>
                  <span style="font-size:13px;font-weight:700;color:#f8fafc;">${fmt(td.allTokens)}</span>
                </div>
                <div style="font-size:9.5px;color:#94a3b8;margin-top:2px;">非缓存 ${fmt(td.realTokens)} · 缓存 ${fmt(td.cacheReadTokens)} · ${td.requests || 0} 次</div>
              </div>
              <div style="padding:6px 8px;border-radius:6px;background:rgba(255,255,255,0.045);">
                <div style="display:flex;justify-content:space-between;align-items:baseline;">
                  <span style="font-size:10px;color:#94a3b8;">近 7 个自然日总计</span>
                  <span style="font-size:13px;font-weight:700;color:#93c5fd;">${fmt(w7All)}</span>
                </div>
                <div style="font-size:9.5px;color:#94a3b8;margin-top:2px;">非缓存 ${fmt(w7.realTokens)} · 缓存 ${fmt(w7.cacheReadTokens)} · ${w7.requests || 0} 次</div>
              </div>
              <div style="display:flex;justify-content:space-between;font-size:10px;color:#cbd5e1;padding:0 2px;">
                <span>累计有效 (输入+输出)</span>
                <span style="font-weight:600;color:#34d399;">${fmt(data.totalRealTokens)}</span>
              </div>
            </div>
          `;
        } else if (page === 2) {
          const cost = data.cost || { totalUsd: 0, todayUsd: 0, window7dUsd: 0, cacheSavedUsd: 0 };
          const daily = Array.isArray(data.daily7d) ? data.daily7d : [];
          const maxDay = Math.max(1, ...daily.map((d) => d.allTokens || 0));
          const barsHtml = daily
            .map((d, idx) => {
              const hPct = d.allTokens > 0 ? Math.max(12, Math.round((d.allTokens / maxDay) * 100)) : 4;
              const isToday = idx === daily.length - 1;
              const bg = isToday
                ? 'linear-gradient(180deg,#34d399,#10b981)'
                : d.allTokens > 0
                  ? 'linear-gradient(180deg,#60a5fa,#6366f1)'
                  : 'rgba(148,163,184,0.22)';
              const tip = this.escapeHtml(`${d.date} · 总计 ${fmt(d.allTokens)} · 约 ${fmtUsd(d.costUsd)} · ${d.requests} 次`);
              return `
                <div title="${tip}" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:3px;min-width:0;">
                  <div style="width:100%;height:46px;display:flex;align-items:flex-end;justify-content:center;">
                    <div style="width:72%;height:${hPct}%;border-radius:3px 3px 1px 1px;background:${bg};transition:height 0.2s ease;"></div>
                  </div>
                  <span style="font-size:8.5px;color:${isToday ? '#6ee7b7' : '#94a3b8'};">${(d.label || '').slice(3)}</span>
                </div>
              `;
            })
            .join('');
          bodyHtml = `
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin-top:4px;">
              <div style="font-size:17px;font-weight:700;color:#fbbf24;">${fmtUsd(cost.totalUsd)}</div>
              <div style="font-size:9.5px;color:#34d399;">缓存约省 ${fmtUsd(cost.cacheSavedUsd)}</div>
            </div>
            <div style="display:flex;justify-content:space-between;font-size:9.5px;color:#94a3b8;margin-top:2px;">
              <span>今日约 ${fmtUsd(cost.todayUsd)}</span>
              <span>近 7 个自然日约 ${fmtUsd(cost.window7dUsd)}</span>
            </div>
            <div style="display:flex;align-items:flex-end;gap:4px;margin-top:7px;padding:6px 6px 4px;border-radius:7px;background:rgba(255,255,255,0.035);">
              ${barsHtml || '<div style="width:100%;text-align:center;font-size:10px;color:#94a3b8;">暂无近 7 天数据</div>'}
            </div>
          `;
        } else {
          const topModels = (data.models || []).slice(0, 5);
          const maxVal = Math.max(1, topModels[0]?.allTokens || topModels[0]?.realTokens || 1);
          const rowsHtml = topModels.length
            ? topModels
                .map((m) => {
                  const mAll = m.allTokens ?? (m.inputTokens || 0) + (m.cacheReadTokens || 0) + (m.outputTokens || 0);
                  const pct = Math.max(4, Math.round((mAll / maxVal) * 100));
                  const mHit = Math.round((m.cacheHitRate || 0) * 100);
                  const safeModel = this.escapeHtml(m.model);
                  return `
                    <div style="display:flex;flex-direction:column;gap:2px;">
                      <div style="display:flex;justify-content:space-between;align-items:center;font-size:10px;gap:6px;">
                        <span style="color:#e2e8f0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;" title="${safeModel}">${safeModel}</span>
                        <span style="color:#93c5fd;font-weight:600;flex-shrink:0;">${fmt(mAll)}</span>
                        <span style="color:#34d399;font-size:9px;flex-shrink:0;">${mHit}%</span>
                      </div>
                      <div style="height:3px;border-radius:999px;background:rgba(255,255,255,0.08);overflow:hidden;">
                        <div style="height:100%;width:${pct}%;background:linear-gradient(90deg,#38bdf8,#818cf8);"></div>
                      </div>
                    </div>
                  `;
                })
                .join('')
            : '<div style="font-size:10px;color:#94a3b8;padding:12px 0;text-align:center;">暂无模型记录</div>';
          bodyHtml = `<div style="display:flex;flex-direction:column;gap:6px;margin-top:6px;">${rowsHtml}</div>`;
        }

        const dotsHtml = [0, 1, 2, 3]
          .map(
            (i) =>
              `<button type="button" data-agy-tp="${i}" style="width:${i === page ? '14px' : '5px'};height:5px;border-radius:999px;border:none;padding:0;cursor:pointer;background:${i === page ? '#60a5fa' : 'rgba(148,163,184,0.4)'};transition:all 0.16s ease;"></button>`
          )
          .join('');

        card.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span style="font-weight:600;color:#cbd5e1;font-size:11px;">${pageTitles[page]}</span>
            <div style="display:inline-flex;align-items:center;gap:3px;">
              <button type="button" id="agy-tp-refresh" title="刷新统计" style="background:transparent;border:none;color:#94a3b8;cursor:pointer;font-size:11px;padding:1px 4px;border-radius:4px;">↻</button>
              <button type="button" id="agy-tp-prev" title="上一页" style="background:rgba(255,255,255,0.08);border:none;color:#e2e8f0;cursor:pointer;font-size:12px;line-height:1;padding:2px 6px;border-radius:5px;">‹</button>
              <button type="button" id="agy-tp-next" title="下一页" style="background:rgba(255,255,255,0.08);border:none;color:#e2e8f0;cursor:pointer;font-size:12px;line-height:1;padding:2px 6px;border-radius:5px;">›</button>
            </div>
          </div>
          ${bodyHtml}
          <div style="display:flex;justify-content:center;align-items:center;gap:5px;margin-top:8px;">
            ${dotsHtml}
          </div>
        `;

        const prevBtn = card.querySelector('#agy-tp-prev');
        const nextBtn = card.querySelector('#agy-tp-next');
        const refBtn = card.querySelector('#agy-tp-refresh');
        if (prevBtn) {
          prevBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.setTokenPage(this.tokenPage - 1);
          });
        }
        if (nextBtn) {
          nextBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.setTokenPage(this.tokenPage + 1);
          });
        }
        if (refBtn) {
          refBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.fetchTokenUsage(true);
          });
        }
        for (const dot of card.querySelectorAll('[data-agy-tp]')) {
          dot.addEventListener('click', (e) => {
            e.stopPropagation();
            const idx = Number.parseInt(dot.getAttribute('data-agy-tp'), 10);
            if (!Number.isNaN(idx)) this.setTokenPage(idx);
          });
        }
      },

      persistConfig(patch) {
        if (!this.apiBase) return;
        studioFetch('/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        }).catch(() => {});
      },

      googleLoginVisible() {
        const login = /^(?:(?:sign in|log in|continue|sign up) with google|(?:sign in|log in) to antigravity|continue to sign in|继续登录|(?:使用|通过|用)\s*Google\s*(?:账号|帐号|账户)?\s*(?:登录|继续)|登录 Antigravity)$/i;
        return Array.from(document.querySelectorAll('button, a, [role="button"]')).some(el =>
          login.test((el.innerText || el.getAttribute('aria-label') || '').trim()) &&
          el.getClientRects().length > 0);
      },

      async apiPost(endpoint, body = {}) {
        if (['/accounts/switch', '/accounts/save-current', '/accounts/add-new'].includes(endpoint) &&
            this.googleLoginVisible()) {
          return { ok: false, error: '请先在 Antigravity 完成 Google 登录，再保存或切换账号。原备份已保留。' };
        }
        const res = await studioFetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const raw = await res.text();
        if (res.status === 404) {
          return {
            ok: false,
            error: '后台守护进程未重载（404），请重启 com.antigravity.zh-studio',
          };
        }
        try {
          return raw ? JSON.parse(raw) : { ok: res.ok };
        } catch {
          return {
            ok: false,
            error: raw ? raw.slice(0, 120) : `HTTP ${res.status}`,
          };
        }
      },

      translateDynamic(trimmed) {
        const fmtDur = (s) =>
          s
            .replace(/(\d+)\s*h\b/g, '$1小时')
            .replace(/(\d+)\s*m\b/g, '$1分')
            .replace(/(\d+)\s*s\b/g, '$1秒');

        let m;
        if ((m = trimmed.match(/^Worked for (\d+\s*[hms](?:\s+\d+\s*[hms])*)$/i))) {
          return `已工作 ${fmtDur(m[1])}`;
        }
        if ((m = trimmed.match(/^Thought for (\d+\s*[hms](?:\s+\d+\s*[hms])*)$/i))) {
          return `已思考 ${fmtDur(m[1])}`;
        }
        if ((m = trimmed.match(/^(\d+)\s+files?\s+changed$/i))) {
          return `已更改 ${m[1]} 个文件`;
        }
        if ((m = trimmed.match(/^(\d+)\s*\/\s*(\d+)\s+steps?$/i))) {
          return `步骤 ${m[1]}/${m[2]}`;
        }
        if ((m = trimmed.match(/^(\d+)\s*(s|m|h|d|w|mo|y)\s+ago$/i))) {
          const unitMap = {
            s: '秒前',
            m: '分钟前',
            h: '小时前',
            d: '天前',
            w: '周前',
            mo: '个月前',
            y: '年前',
          };
          return `${m[1]}${unitMap[m[2].toLowerCase()] || '前'}`;
        }
        if ((m = trimmed.match(/^(\d+)\s+(seconds?|minutes?|hours?|days?)\s+ago$/i))) {
          const u = m[2].toLowerCase();
          const zh = u.startsWith('sec')
            ? '秒前'
            : u.startsWith('min')
              ? '分钟前'
              : u.startsWith('hour')
                ? '小时前'
                : '天前';
          return `${m[1]}${zh}`;
        }
        if ((m = trimmed.match(/^Show\s+(\d+)\s+more$/i))) {
          return `展开其余 ${m[1]} 项`;
        }
        if ((m = trimmed.match(/^(\d+)\s+more$/i))) {
          return `其余 ${m[1]} 项`;
        }
        if ((m = trimmed.match(/^(\d+)\s+matches?$/i))) {
          return `${m[1]} 个匹配`;
        }
        if ((m = trimmed.match(/^(\d+)\s+results?$/i))) {
          return `${m[1]} 条结果`;
        }
        if ((m = trimmed.match(/^(\d+)\s+items?$/i))) {
          return `${m[1]} 项`;
        }
        return null;
      },

      escapeHtml(str) {
        return String(str ?? '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      },

      translateString(raw) {
        if (typeof raw !== 'string') return raw;
        const trimmed = raw.trim();
        if (!trimmed || looksLikeCodeOrPath(trimmed)) return raw;
        const known = Object.hasOwn(this.dict, trimmed) && this.dict[trimmed];
        const translated = (typeof known === 'string' && known) || this.translateDynamic(trimmed);
        if (!translated) return raw;
        const leading = raw.match(/^\s*/)?.[0] || '';
        const trailing = raw.match(/\s*$/)?.[0] || '';
        return `${leading}${translated}${trailing}`;
      },

      scanUntranslated() {
        const found = new Set();
        const walker = document.createTreeWalker(
          document.body || document.documentElement,
          NodeFilter.SHOW_TEXT,
          {
            acceptNode(node) {
              const p = node.parentElement;
              if (!p || shouldSkipElement(p)) return NodeFilter.FILTER_REJECT;
              return NodeFilter.FILTER_ACCEPT;
            },
          }
        );
        let node;
        while ((node = walker.nextNode())) {
          const s = (node.nodeValue || '').trim();
          if (s.length < 2 || s.length > 64) continue;
          if (!/[A-Za-z]{2,}/.test(s) || /[\u4e00-\u9fa5]/.test(s)) continue;
          if (looksLikeCodeOrPath(s)) continue;
          // 排除常见文件名、斜杠命令、模型名
          if (/\.[a-z0-9]{1,5}$/i.test(s) || /^\/?[a-z0-9_-]+$/.test(s)) continue;
          if (/^(Gemini|Claude|GPT|OpenAI|Antigravity)\b/i.test(s)) continue;
          if (this.dict[s] || this.translateDynamic(s)) continue;
          found.add(s);
          if (found.size >= 60) break;
        }
        return Array.from(found);
      },

      // A cached source is valid only while the visible value is our own output.
      // Both maps are weak and only contain fields actually changed by this plugin.
      processTextNode(node, restore = false) {
        if (!node || node.nodeType !== Node.TEXT_NODE) return;
        const previous = originalTextMap.get(node);
        if (restore && !previous) return;
        const current = node.nodeValue;
        const source = previous?.rendered === current ? previous.source : current;
        const rendered = restore || this.locale === 'en' || shouldSkipElement(node.parentElement)
          ? source : this.translateString(source);
        if (rendered === source) originalTextMap.delete(node);
        else originalTextMap.set(node, { source, rendered });
        if (current !== rendered) {
          node.nodeValue = rendered;
          if (rendered !== source) this.translatedCount++;
        }
      },

      processAttributes(el, restore = false) {
        let store = originalAttrMap.get(el);
        if (restore && !store) return;
        const keepOriginal = restore || this.locale === 'en' || shouldSkipElement(el);
        for (const attr of TRANSLATABLE_ATTRS) {
          const previous = store?.[attr];
          if (restore && !previous) continue;
          const current = el.getAttribute(attr);
          if (current === null) {
            if (previous) delete store[attr];
            continue;
          }
          const source = previous?.rendered === current ? previous.source : current;
          const rendered = keepOriginal ? source : this.translateString(source);
          if (rendered === source) {
            if (previous) delete store[attr];
          } else {
            if (!store) {
              store = Object.create(null);
              originalAttrMap.set(el, store);
            }
            store[attr] = { source, rendered };
          }
          if (current !== rendered) el.setAttribute(attr, rendered);
        }
        if (store && !Object.keys(store).length) originalAttrMap.delete(el);
      },

      restoreSubtree(root) {
        // Walk live or just-detached nodes rather than retaining a permanent set.
        const restore = node => {
          if (node.nodeType === Node.TEXT_NODE) this.processTextNode(node, true);
          if (node.nodeType === Node.ELEMENT_NODE) this.processAttributes(node, true);
        };
        const start = root === document ? document.body || document.documentElement : root;
        if (!start) return;
        restore(start);
        if (start.nodeType !== Node.ELEMENT_NODE) return;
        const walker = document.createTreeWalker(start, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) restore(node);
      },

      walk(root) {
        if (root === document) root = document.body || document.documentElement;
        if (!root) return;
        if (root.nodeType === Node.TEXT_NODE) {
          this.processTextNode(root);
          return;
        }
        if (shouldSkipElement(root)) return;
        this.processAttributes(root);

        const walker = document.createTreeWalker(
          root,
          NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
          {
            acceptNode(node) {
              if (node.nodeType === Node.ELEMENT_NODE) {
                return shouldSkipElement(node)
                  ? NodeFilter.FILTER_REJECT
                  : NodeFilter.FILTER_ACCEPT;
              }
              return NodeFilter.FILTER_ACCEPT;
            },
          }
        );

        let current;
        while ((current = walker.nextNode())) {
          if (current.nodeType === Node.TEXT_NODE) {
            this.processTextNode(current);
          } else if (current.nodeType === Node.ELEMENT_NODE) {
            this.processAttributes(current);
          }
        }
      },

      applyAll() {
        this.translatedCount = 0;
        if (this.locale === 'en') {
          this.pendingRoots?.clear();
          this.restoreSubtree(document);
        } else {
          this.walk(document);
        }
      },

      scheduleWalk(addedNodes) {
        if (this.locale === 'en') return;
        if (!this.pendingRoots) this.pendingRoots = new Set();
        if (addedNodes && addedNodes.length > 0) {
          for (const node of addedNodes) {
            if (!node) continue;
            if (node.nodeType === Node.ELEMENT_NODE && shouldSkipElement(node)) continue;
            this.pendingRoots.add(node);
            if (this.pendingRoots.size > 80) {
              this.pendingRoots.clear();
              this.pendingRoots.add(document);
              break;
            }
          }
        } else {
          this.pendingRoots.add(document);
        }
        if (this.pendingTimer || this.pendingRoots.size === 0) return;
        this.pendingTimer = setTimeout(() => {
          this.pendingTimer = null;
          if (this.locale === 'en') {
            this.pendingRoots.clear();
            return;
          }
          const roots = Array.from(this.pendingRoots);
          this.pendingRoots.clear();
          if (roots.includes(document)) {
            this.walk(document);
            return;
          }
          for (const root of roots) {
            if (root.isConnected) this.walk(root);
          }
        }, 140);
      },

      syncCustomCss() {
        const STYLE_ID = 'agy-zh-custom-css';
        const existingStyle = document.getElementById(STYLE_ID);
        if (!this.customCssEnabled || !this.customCss || !this.customCss.trim()) {
          if (existingStyle) existingStyle.remove();
          return;
        }
        const host = document.head || document.documentElement;
        if (!host) return;
        const styleEl = existingStyle || document.createElement('style');
        styleEl.id = STYLE_ID;
        if (styleEl.textContent !== this.customCss) {
          styleEl.textContent = this.customCss;
        }
        if (!existingStyle) host.appendChild(styleEl);
      },

      syncTheme() {
        const THEME_STYLE_ID = 'agy-zh-theme-css';
        const existingStyle = document.getElementById(THEME_STYLE_ID);
        if (location.protocol === 'data:') {
          if (existingStyle) existingStyle.remove();
          return;
        }
        const THEMES = {
          warm: `
            :root {
              --background: #FAF6F0 !important;
              --foreground: #2A241E !important;
              --card: #FDFBF7 !important;
              --primary: #B45309 !important;
              --secondary: rgba(42, 36, 30, 0.065) !important;
              --muted: rgba(42, 36, 30, 0.04) !important;
              --muted-foreground: #786B5D !important;
              --border: rgba(42, 36, 30, 0.09) !important;
              --sidebar: #F2ECE1 !important;
              --sidebar-secondary: rgba(42, 36, 30, 0.08) !important;
            }
          `,
          matcha: `
            :root {
              --background: #F2F6F3 !important;
              --foreground: #1C2621 !important;
              --card: #F8FBF9 !important;
              --primary: #1F7A5C !important;
              --secondary: rgba(28, 38, 33, 0.06) !important;
              --muted: rgba(28, 38, 33, 0.04) !important;
              --muted-foreground: #5E7066 !important;
              --border: rgba(28, 38, 33, 0.09) !important;
              --sidebar: #E8EFEA !important;
              --sidebar-secondary: rgba(28, 38, 33, 0.08) !important;
            }
          `,
          obsidian: `
            :root {
              color-scheme: dark;
              --background: #14161B !important;
              --foreground: #E6E8EE !important;
              --card: #1B1E26 !important;
              --primary: #60A5FA !important;
              --secondary: rgba(255, 255, 255, 0.075) !important;
              --muted: rgba(255, 255, 255, 0.045) !important;
              --muted-foreground: #9CA3AF !important;
              --border: rgba(255, 255, 255, 0.1) !important;
              --sidebar: #101216 !important;
              --sidebar-secondary: rgba(255, 255, 255, 0.085) !important;
            }
          `,
          'obsidian-glass': `
            :root {
              color-scheme: dark;
              --background: rgba(12, 16, 24, 0.78) !important;
              --foreground: #E6EEF8 !important;
              --card: rgba(18, 24, 36, 0.72) !important;
              --primary: #38BDF8 !important;
              --secondary: rgba(56, 189, 248, 0.12) !important;
              --muted: rgba(255, 255, 255, 0.05) !important;
              --muted-foreground: #94A3B8 !important;
              --border: rgba(148, 163, 184, 0.18) !important;
              --sidebar: rgba(10, 14, 22, 0.78) !important;
              --sidebar-secondary: rgba(56, 189, 248, 0.12) !important;
            }
            [role="dialog"], [data-radix-popper-content-wrapper], .monaco-menu-container {
              backdrop-filter: blur(14px) saturate(135%) !important;
            }
          `,
          'warm-glass': `
            :root {
              color-scheme: dark;
              --background: rgba(24, 19, 15, 0.80) !important;
              --foreground: #F5EBE0 !important;
              --card: rgba(34, 27, 21, 0.74) !important;
              --primary: #F59E0B !important;
              --secondary: rgba(245, 158, 11, 0.12) !important;
              --muted: rgba(255, 240, 220, 0.05) !important;
              --muted-foreground: #B8A694 !important;
              --border: rgba(245, 158, 11, 0.18) !important;
              --sidebar: rgba(20, 16, 12, 0.80) !important;
              --sidebar-secondary: rgba(245, 158, 11, 0.12) !important;
            }
            [role="dialog"], [data-radix-popper-content-wrapper], .monaco-menu-container {
              backdrop-filter: blur(14px) saturate(130%) !important;
            }
          `,
          'daylight-glass': `
            :root {
              color-scheme: light;
              --background: rgba(244, 248, 255, 0.78) !important;
              --foreground: #1E293B !important;
              --card: rgba(255, 255, 255, 0.72) !important;
              --primary: #0284C7 !important;
              --secondary: rgba(2, 132, 199, 0.09) !important;
              --muted: rgba(15, 23, 42, 0.045) !important;
              --muted-foreground: #64748B !important;
              --border: rgba(15, 23, 42, 0.10) !important;
              --sidebar: rgba(236, 243, 252, 0.78) !important;
              --sidebar-secondary: rgba(2, 132, 199, 0.10) !important;
            }
            [role="dialog"], [data-radix-popper-content-wrapper], .monaco-menu-container {
              backdrop-filter: blur(14px) saturate(140%) !important;
            }
          `,
          'starlight-glass': `
            :root {
              color-scheme: dark;
              --background: rgba(10, 12, 26, 0.74) !important;
              --foreground: #EEF2FF !important;
              --card: rgba(18, 20, 42, 0.68) !important;
              --primary: #A78BFA !important;
              --secondary: rgba(167, 139, 250, 0.14) !important;
              --muted: rgba(255, 255, 255, 0.055) !important;
              --muted-foreground: #A5B4FC !important;
              --border: rgba(167, 139, 250, 0.22) !important;
              --sidebar: rgba(8, 10, 22, 0.76) !important;
              --sidebar-secondary: rgba(167, 139, 250, 0.14) !important;
            }
            [role="dialog"], [data-radix-popper-content-wrapper], .monaco-menu-container {
              backdrop-filter: blur(14px) saturate(145%) !important;
            }
          `,
        };

        const parts = [];
        if (THEMES[this.themePreset]) {
          parts.push(THEMES[this.themePreset]);
        }
        if (this.chatWidth && this.chatWidth !== 960) {
          const widthVal = this.chatWidth >= 1560 ? '100%' : `${this.chatWidth}px`;
          parts.push(`
            .mx-auto.w-full[style*="max-width"],
            .mx-auto.w-full {
              max-width: ${widthVal} !important;
            }
          `);
        }
        if (this.fontSize && this.fontSize !== 14) {
          parts.push(`
            body {
              font-size: ${this.fontSize}px !important;
            }
            .prose, .markdown-body {
              font-size: ${this.fontSize}px !important;
            }
          `);
        }

        const cssText = parts.join('\n').trim();
        if (!cssText) {
          if (existingStyle) existingStyle.remove();
          return;
        }
        const host = document.head || document.documentElement;
        if (!host) return;
        const styleEl = existingStyle || document.createElement('style');
        styleEl.id = THEME_STYLE_ID;
        if (styleEl.textContent !== cssText) {
          styleEl.textContent = cssText;
        }
        if (!existingStyle) host.appendChild(styleEl);
      },

      destroyBgMedia() {
        if (typeof this.mediaCleanup === 'function') {
          this.mediaCleanup();
          this.mediaCleanup = null;
        }
        const el = document.getElementById('agy-bg-media');
        if (el) {
          if (el.tagName === 'VIDEO') {
            try {
              el.pause();
              el.removeAttribute('src');
              el.load();
            } catch {
              // ignore
            }
          }
          el.remove();
        }
      },

      applyBgStyle(el) {
        if (!el) return;
        el.style.opacity = String(this.bgOpacity);
        el.style.objectFit = this.bgFit;
        el.style.filter = this.bgBlur > 0 ? `blur(${this.bgBlur}px)` : 'none';
        el.style.transform = this.bgBlur > 0 ? 'scale(1.03)' : 'none';
      },

      syncBgMedia() {
        if (location.protocol === 'data:' || !document.body) {
          this.destroyBgMedia();
          return;
        }
        if (!this.bgEnabled || !this.bgCurrentPath) {
          this.destroyBgMedia();
          return;
        }
        const isVideo = VIDEO_RE.test(this.bgCurrentPath);
        const mediaUrl = `${this.apiBase}/media?path=${encodeURIComponent(this.bgCurrentPath)}`;
        const existingEl = document.getElementById('agy-bg-media');

        if (
          existingEl &&
          existingEl.dataset.path === this.bgCurrentPath && !existingEl.error && existingEl.src === mediaUrl &&
          existingEl.tagName === (isVideo ? 'VIDEO' : 'IMG')
        ) {
          this.applyBgStyle(existingEl);
          if (isVideo && !document.hidden && existingEl.paused) {
            existingEl.play().catch(() => {});
          }
          return;
        }

        this.destroyBgMedia();

        const el = document.createElement(isVideo ? 'video' : 'img');
        el.id = 'agy-bg-media';
        el.dataset.path = this.bgCurrentPath;
        el.setAttribute('data-agy-zh-ignore', 'true');
        el.crossOrigin = 'anonymous';
        el.src = mediaUrl;
        Object.assign(el.style, {
          position: 'fixed',
          inset: '0',
          width: '100vw',
          height: '100vh',
          pointerEvents: 'none',
          zIndex: '2147483639',
          transition: 'opacity 0.25s ease, filter 0.2s ease',
        });
        this.applyBgStyle(el);

        if (isVideo) {
          el.autoplay = true;
          el.loop = true;
          el.muted = true;
          el.playsInline = true;
          el.crossOrigin = 'anonymous';
          const onVisibility = () => {
            if (document.hidden) el.pause();
            else el.play().catch(() => {});
          };
          document.addEventListener('visibilitychange', onVisibility);
          this.mediaCleanup = () => {
            document.removeEventListener('visibilitychange', onVisibility);
          };
          document.body.appendChild(el);
          el.play().catch(() => {});
        } else {
          el.alt = '';
          document.body.appendChild(el);
        }
      },

      destroyEffects() {
        if (typeof this.fxCleanup === 'function') {
          this.fxCleanup();
          this.fxCleanup = null;
        }
        this.activeEffectPreset = null;
        const oldCanvas = document.getElementById('agy-fx-canvas');
        if (oldCanvas) oldCanvas.remove();
      },

      syncEffects() {
        if (location.protocol === 'data:' || !document.body) {
          this.destroyEffects();
          return;
        }
        if (!this.effects) {
          this.destroyEffects();
          return;
        }
        const preset = this.effectPreset || 'sakura';
        if (
          this.fxCleanup &&
          this.activeEffectPreset === preset &&
          document.getElementById('agy-fx-canvas')
        ) {
          return;
        }
        this.destroyEffects();
        this.activeEffectPreset = preset;

        const isContinuous = preset === 'sakura' || preset === 'meteor';
        const canvas = document.createElement('canvas');
        canvas.id = 'agy-fx-canvas';
        canvas.setAttribute('data-agy-zh-ignore', 'true');
        Object.assign(canvas.style, {
          position: 'fixed',
          inset: '0',
          width: '100vw',
          height: '100vh',
          pointerEvents: 'none',
          zIndex: '2147483640',
          display: isContinuous ? 'block' : 'none',
        });
        document.body.appendChild(canvas);

        const ctx = canvas.getContext('2d', { alpha: true });
        if (!ctx) return;

        let width = window.innerWidth;
        let height = window.innerHeight;
        // 使用 1x 逻辑像素渲染，减少 75% GPU 显存与合成填充开销
        const resize = () => {
          width = window.innerWidth;
          height = window.innerHeight;
          canvas.width = Math.max(1, Math.floor(width));
          canvas.height = Math.max(1, Math.floor(height));
          ctx.setTransform(1, 0, 0, 1, 0, 0);
        };
        resize();

        const petals =
          preset === 'sakura'
            ? Array.from({ length: 18 }, () => ({
                x: Math.random() * width,
                y: Math.random() * height,
                size: 7 + Math.random() * 6,
                vx: -0.35 - Math.random() * 0.45,
                vy: 0.65 + Math.random() * 0.75,
                rot: Math.random() * Math.PI * 2,
                rotSpeed: (Math.random() - 0.5) * 0.03,
                flip: Math.random() * Math.PI * 2,
                flipSpeed: 0.02 + Math.random() * 0.03,
                swayPhase: Math.random() * Math.PI * 2,
                tint: ['#ffb7c5', '#ffc8d6', '#ffa3b8', '#ffd6e0'][
                  Math.floor(Math.random() * 4)
                ],
              }))
            : [];

        const drawPetal = (p) => {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.scale(1, Math.max(0.28, Math.abs(Math.cos(p.flip))));
          const s = p.size;
          const grad = ctx.createLinearGradient(0, -s, 0, s);
          grad.addColorStop(0, '#fff5f7');
          grad.addColorStop(0.55, p.tint);
          grad.addColorStop(1, '#ff8fab');
          ctx.fillStyle = grad;
          ctx.globalAlpha = 0.78;
          ctx.beginPath();
          ctx.moveTo(0, s * 0.75);
          ctx.bezierCurveTo(s * 0.9, s * 0.25, s * 0.85, -s * 0.75, s * 0.16, -s * 0.85);
          ctx.lineTo(0, -s * 0.52);
          ctx.lineTo(-s * 0.16, -s * 0.85);
          ctx.bezierCurveTo(-s * 0.85, -s * 0.75, -s * 0.9, s * 0.25, 0, s * 0.75);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        };

        const stars = [];
        let lastMouseX = null;
        let lastMouseY = null;
        const STAR_COLORS = ['#60a5fa', '#a78bfa', '#f472b6', '#fbbf24', '#38bdf8'];

        const drawFourPointStar = (x, y, outerR, innerR, rot) => {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(rot);
          ctx.beginPath();
          for (let i = 0; i < 8; i++) {
            const r = i % 2 === 0 ? outerR : innerR;
            const a = (i * Math.PI) / 4;
            if (i === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
            else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
          }
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        };

        const meteors =
          preset === 'meteor'
            ? Array.from({ length: 7 }, (_, idx) => ({
                x: width * (0.25 + Math.random() * 0.9),
                y: -40 - idx * 70 - Math.random() * 120,
                len: 75 + Math.random() * 85,
                speed: 7.5 + Math.random() * 5.5,
                alpha: 0.55 + Math.random() * 0.4,
                hue: idx % 2 === 0 ? '#a5f3fc' : '#c4b5fd',
              }))
            : [];

        const bursts = [];
        const rings = [];
        const FIREWORK_PALETTES = {
          sakura: ['#ff8fab', '#ffb3c6', '#ffd1dc', '#fde68a', '#ffffff'],
          stardust: ['#60a5fa', '#a78bfa', '#38bdf8', '#f472b6', '#fde047'],
          firework: ['#ff6b8b', '#ffd166', '#6ec6ff', '#c792ea', '#80cbc4'],
          meteor: ['#a5f3fc', '#38bdf8', '#c4b5fd', '#e0f2fe', '#ffffff'],
        };

        const spawnFirework = (x, y) => {
          const palette = FIREWORK_PALETTES[preset] || FIREWORK_PALETTES.firework;
          const count = preset === 'firework' ? 22 : 14;
          for (let i = 0; i < count; i++) {
            const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
            const speed = (preset === 'firework' ? 2.4 : 1.7) + Math.random() * 3.4;
            bursts.push({
              x,
              y,
              vx: Math.cos(angle) * speed,
              vy: Math.sin(angle) * speed,
              r: 2.2 + Math.random() * 2.8,
              color: palette[Math.floor(Math.random() * palette.length)],
              alpha: 0.95,
              decay: 0.022 + Math.random() * 0.014,
              isStar: preset === 'stardust',
              rot: Math.random() * Math.PI,
            });
          }
          rings.push({
            x,
            y,
            r: 4,
            maxR: preset === 'firework' ? 56 : 44,
            color: palette[0],
            alpha: 0.55,
          });
          if (bursts.length > 160) bursts.splice(0, bursts.length - 160);
        };

        const onMouseMove = (e) => {
          if (preset !== 'stardust') return;
          const x = e.clientX;
          const y = e.clientY;
          if (lastMouseX === null) {
            lastMouseX = x;
            lastMouseY = y;
            return;
          }
          const dist = Math.hypot(x - lastMouseX, y - lastMouseY);
          if (dist < 14) return;
          lastMouseX = x;
          lastMouseY = y;
          stars.push({
            x: x + (Math.random() - 0.5) * 8,
            y: y + (Math.random() - 0.5) * 8,
            vx: (Math.random() - 0.5) * 0.6,
            vy: 0.35 + Math.random() * 0.65,
            size: 3.5 + Math.random() * 4.5,
            rot: Math.random() * Math.PI,
            rotSpeed: (Math.random() - 0.5) * 0.08,
            life: 1,
            decay: 0.022 + Math.random() * 0.015,
            color: STAR_COLORS[Math.floor(Math.random() * STAR_COLORS.length)],
          });
          if (stars.length > 90) stars.shift();
          wakeLoop();
        };

        const onMouseDown = (e) => {
          if (e.button !== 0) return;
          spawnFirework(e.clientX, e.clientY);
          wakeLoop();
        };

        window.addEventListener('resize', resize, { passive: true });
        window.addEventListener('mousemove', onMouseMove, { passive: true });
        window.addEventListener('mousedown', onMouseDown, { passive: true });

        let rafId = 0;
        let lastFrameTs = 0;

        const hasActiveParticles = () =>
          petals.length > 0 ||
          meteors.length > 0 ||
          stars.length > 0 ||
          bursts.length > 0 ||
          rings.length > 0;

        const wakeLoop = () => {
          if (document.hidden || rafId) return;
          if (canvas.style.display === 'none') {
            canvas.style.display = 'block';
          }
          rafId = requestAnimationFrame(render);
        };

        const render = (now) => {
          if (document.hidden) {
            rafId = 0;
            return;
          }
          // 持续动画（樱花/流星）限制在 ~30fps，显著降低 GPU 占用
          if (isContinuous && bursts.length === 0 && rings.length === 0 && now - lastFrameTs < 32) {
            rafId = requestAnimationFrame(render);
            return;
          }
          lastFrameTs = now;
          ctx.clearRect(0, 0, width, height);

          for (const p of petals) {
            p.swayPhase += 0.018;
            p.x += p.vx + Math.sin(p.swayPhase) * 0.45;
            p.y += p.vy;
            p.rot += p.rotSpeed;
            p.flip += p.flipSpeed;
            if (p.y > height + 16 || p.x < -20) {
              p.x = Math.random() * (width + 120);
              p.y = -16;
            }
            drawPetal(p);
          }

          for (const m of meteors) {
            m.x -= m.speed * 1.15;
            m.y += m.speed * 0.72;
            if (m.y - m.len > height + 60 || m.x + m.len < -60) {
              m.x = width * (0.25 + Math.random() * 0.95);
              m.y = -30 - Math.random() * 180;
              m.len = 75 + Math.random() * 85;
              m.speed = 7.5 + Math.random() * 5.5;
            }
            const tailX = m.x + m.len * 0.85;
            const tailY = m.y - m.len * 0.53;
            const grad = ctx.createLinearGradient(m.x, m.y, tailX, tailY);
            grad.addColorStop(0, m.hue);
            grad.addColorStop(0.35, 'rgba(165, 243, 252, 0.45)');
            grad.addColorStop(1, 'rgba(165, 243, 252, 0)');
            ctx.save();
            ctx.globalAlpha = m.alpha;
            ctx.strokeStyle = grad;
            ctx.lineWidth = 1.6;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(m.x, m.y);
            ctx.lineTo(tailX, tailY);
            ctx.stroke();
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(m.x, m.y, 1.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }

          for (let i = stars.length - 1; i >= 0; i--) {
            const st = stars[i];
            st.x += st.vx;
            st.y += st.vy;
            st.rot += st.rotSpeed;
            st.life -= st.decay;
            if (st.life <= 0) {
              stars.splice(i, 1);
              continue;
            }
            ctx.save();
            ctx.globalAlpha = st.life * 0.85;
            ctx.fillStyle = st.color;
            drawFourPointStar(
              st.x,
              st.y,
              st.size * st.life,
              st.size * st.life * 0.35,
              st.rot
            );
            ctx.restore();
          }

          for (let i = bursts.length - 1; i >= 0; i--) {
            const b = bursts[i];
            b.x += b.vx;
            b.y += b.vy;
            b.vx *= 0.93;
            b.vy = b.vy * 0.93 + 0.04;
            b.alpha -= b.decay;
            b.r *= 0.975;
            if (b.alpha <= 0.02 || b.r <= 0.4) {
              bursts.splice(i, 1);
              continue;
            }
            ctx.save();
            ctx.globalAlpha = b.alpha;
            ctx.fillStyle = b.color;
            if (b.isStar) {
              drawFourPointStar(b.x, b.y, b.r * 1.8, b.r * 0.6, b.rot);
            } else {
              ctx.beginPath();
              ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.restore();
          }

          for (let i = rings.length - 1; i >= 0; i--) {
            const rg = rings[i];
            rg.r += (rg.maxR - rg.r) * 0.16 + 0.5;
            rg.alpha *= 0.9;
            if (rg.alpha <= 0.02 || rg.r >= rg.maxR) {
              rings.splice(i, 1);
              continue;
            }
            ctx.save();
            ctx.globalAlpha = rg.alpha;
            ctx.strokeStyle = rg.color;
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(rg.x, rg.y, rg.r, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          }

          if (!hasActiveParticles()) {
            ctx.clearRect(0, 0, width, height);
            canvas.style.display = 'none';
            rafId = 0;
            return;
          }

          rafId = requestAnimationFrame(render);
        };

        const onVisibility = () => {
          if (!document.hidden && hasActiveParticles()) {
            wakeLoop();
          }
        };
        document.addEventListener('visibilitychange', onVisibility);
        if (isContinuous) {
          wakeLoop();
        }

        this.fxCleanup = () => {
          if (rafId) cancelAnimationFrame(rafId);
          window.removeEventListener('resize', resize);
          window.removeEventListener('mousemove', onMouseMove);
          window.removeEventListener('mousedown', onMouseDown);
          document.removeEventListener('visibilitychange', onVisibility);
        };
      },

      destroyOpsOverlay() {
        if (typeof this.opsCleanup === 'function') {
          this.opsCleanup();
          this.opsCleanup = null;
        }
        const el = document.getElementById('agy-ops-modal');
        if (el) el.remove();
      },

      openOpsOverlay() {
        const existing = document.getElementById('agy-ops-modal');
        if (existing) {
          this.destroyOpsOverlay();
          return;
        }
        const wrap = document.createElement('div');
        wrap.id = 'agy-ops-modal';
        wrap.setAttribute('data-agy-zh-ignore', 'true');
        Object.assign(wrap.style, {
          position: 'fixed',
          inset: '0',
          zIndex: '2147483646',
          background: 'rgba(2, 6, 12, 0.72)',
          backdropFilter: 'blur(6px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        });

        const frameBox = document.createElement('div');
        Object.assign(frameBox.style, {
          position: 'relative',
          width: '90vw',
          height: '86vh',
          borderRadius: '12px',
          overflow: 'hidden',
          border: '1px solid rgba(94, 234, 212, 0.45)',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.65)',
          background: '#05080b',
        });

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = '× 关闭大屏 (ESC)';
        Object.assign(closeBtn.style, {
          position: 'absolute',
          top: '10px',
          right: '210px',
          zIndex: '10',
          padding: '4px 10px',
          fontSize: '11px',
          fontFamily: 'ui-monospace, monospace',
          color: '#e2e8f0',
          background: 'rgba(15, 23, 32, 0.85)',
          border: '1px solid rgba(94, 234, 212, 0.4)',
          borderRadius: '4px',
          cursor: 'pointer',
        });
        const cleanup = () => {
          window.removeEventListener('keydown', onEsc);
          this.opsCleanup = null;
          wrap.remove();
        };
        this.opsCleanup = cleanup;
        const onEsc = (e) => {
          if (e.key === 'Escape') cleanup();
        };
        window.addEventListener('keydown', onEsc);
        closeBtn.addEventListener('click', cleanup);
        wrap.addEventListener('click', (e) => {
          if (e.target === wrap) cleanup();
        });

        const iframe = document.createElement('iframe');
        iframe.src = `${this.apiBase}/ops`;
        Object.assign(iframe.style, {
          width: '100%',
          height: '100%',
          border: 'none',
          display: 'block',
        });

        frameBox.appendChild(closeBtn);
        frameBox.appendChild(iframe);
        wrap.appendChild(frameBox);
        document.body.appendChild(wrap);
      },

      destroyPixelOffice() {
        if (typeof this.officeCleanup === 'function') {
          this.officeCleanup();
          this.officeCleanup = null;
        }
        const el = document.getElementById('agy-pixel-office');
        if (el) el.remove();
      },

      syncPixelOffice() {
        if (location.protocol === 'data:' || !document.body) {
          this.destroyPixelOffice();
          return;
        }
        if (!this.pixelOffice) {
          this.destroyPixelOffice();
          return;
        }
        if (this.officeCleanup && document.getElementById('agy-pixel-office')) {
          return;
        }
        this.destroyPixelOffice();

        const box = document.createElement('div');
        box.id = 'agy-pixel-office';
        box.setAttribute('data-agy-zh-ignore', 'true');
        Object.assign(box.style, {
          position: 'fixed',
          left: '16px',
          bottom: '16px',
          zIndex: '2147483645',
          width: '248px',
          borderRadius: '12px',
          overflow: 'hidden',
          background: 'rgba(18, 21, 30, 0.92)',
          border: '1px solid rgba(255, 255, 255, 0.14)',
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.35)',
          backdropFilter: 'blur(12px)',
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif',
          userSelect: 'none',
        });

        // 可拖拽标题栏
        const header = document.createElement('div');
        Object.assign(header.style, {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '5px 9px',
          background: 'rgba(255, 255, 255, 0.05)',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
          cursor: 'grab',
        });

        const titleWrap = document.createElement('div');
        Object.assign(titleWrap.style, {
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          minWidth: '0',
        });
        const statusDot = document.createElement('span');
        Object.assign(statusDot.style, {
          width: '7px',
          height: '7px',
          borderRadius: '50%',
          background: '#22c55e',
          boxShadow: '0 0 8px #22c55e',
          flexShrink: '0',
        });
        const statusText = document.createElement('span');
        statusText.textContent = 'AI 像素工位 · 待机中';
        Object.assign(statusText.style, {
          fontSize: '11px',
          fontWeight: '600',
          color: '#e2e8f0',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        });
        titleWrap.appendChild(statusDot);
        titleWrap.appendChild(statusText);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = '×';
        closeBtn.title = '隐藏像素办公室（可在右下角 ⚙ 特效栏重新开启）';
        Object.assign(closeBtn.style, {
          background: 'transparent',
          border: 'none',
          color: '#94a3b8',
          cursor: 'pointer',
          fontSize: '14px',
          lineHeight: '1',
          padding: '0 2px',
        });
        closeBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.pixelOffice = false;
          this.destroyPixelOffice();
          this.syncDock();
          this.persistConfig({ pixelOffice: false });
        });

        header.appendChild(titleWrap);
        header.appendChild(closeBtn);
        box.appendChild(header);

        // 拖拽移动逻辑
        let dragging = false;
        let dragOffsetX = 0;
        let dragOffsetY = 0;
        const onHeaderDown = (e) => {
          if (e.target === closeBtn) return;
          dragging = true;
          header.style.cursor = 'grabbing';
          const rect = box.getBoundingClientRect();
          dragOffsetX = e.clientX - rect.left;
          dragOffsetY = e.clientY - rect.top;
          box.style.bottom = 'auto';
          box.style.right = 'auto';
          box.style.left = `${rect.left}px`;
          box.style.top = `${rect.top}px`;
        };
        const onDocMove = (e) => {
          if (!dragging) return;
          const nx = Math.max(4, Math.min(window.innerWidth - 252, e.clientX - dragOffsetX));
          const ny = Math.max(4, Math.min(window.innerHeight - 160, e.clientY - dragOffsetY));
          box.style.left = `${nx}px`;
          box.style.top = `${ny}px`;
        };
        const onDocUp = () => {
          if (!dragging) return;
          dragging = false;
          header.style.cursor = 'grab';
        };
        header.addEventListener('mousedown', onHeaderDown);
        window.addEventListener('mousemove', onDocMove, { passive: true });
        window.addEventListener('mouseup', onDocUp, { passive: true });

        // 248x128 像素画布（逻辑网格 124x64，2x 锐利放大）
        const canvas = document.createElement('canvas');
        canvas.width = 248;
        canvas.height = 128;
        Object.assign(canvas.style, {
          display: 'block',
          width: '248px',
          height: '128px',
          imageRendering: 'pixelated',
        });
        box.appendChild(canvas);
        document.body.appendChild(box);

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.imageSmoothingEnabled = false;

        const S = 2; // 像素缩放倍率
        const px = (x, y, w, h, color) => {
          ctx.fillStyle = color;
          ctx.fillRect(Math.round(x) * S, Math.round(y) * S, Math.round(w) * S, Math.round(h) * S);
        };

        let agentState = { state: 'idle', label: '喝咖啡待机中', tool: '' };
        let charX = 94; // 初始在沙发区
        let targetX = 94;
        let frame = 0;

        const ZONE_X = {
          reading: 21,
          coding: 58,
          terminal: 58,
          searching: 58,
          thinking: 58,
          delegating: 58,
          idle: 95,
        };
        const STATE_COLORS = {
          coding: '#38bdf8',
          terminal: '#f59e0b',
          reading: '#a78bfa',
          searching: '#2dd4bf',
          thinking: '#f472b6',
          delegating: '#818cf8',
          idle: '#22c55e',
        };

        const pollStatus = async () => {
          if (document.hidden || !this.apiBase) return;
          try {
            const res = await studioFetch('/agent-status', { cache: 'no-store' });
            const data = await res.json();
            if (data?.ok) {
              agentState = data;
              targetX = ZONE_X[data.state] ?? 58;
              const col = STATE_COLORS[data.state] || '#22c55e';
              statusDot.style.background = col;
              statusDot.style.boxShadow = `0 0 8px ${col}`;
              statusText.textContent = `AI 工位 · ${data.label}`;
            }
          } catch {
            // ignore transient fetch errors
          }
        };
        pollStatus();
        const pollTimer = setInterval(pollStatus, 1300);

        const drawRoom = () => {
          // 墙面 & 踢脚线
          px(0, 0, 124, 40, '#1f2433');
          px(0, 38, 124, 2, '#151822');
          // 暖木地板
          px(0, 40, 124, 24, '#362b26');
          for (let gx = 0; gx < 124; gx += 16) {
            px(gx, 40, 1, 24, '#2d231f');
          }
          px(0, 52, 124, 1, '#2d231f');

          // 左侧窗户（夜空 + 闪烁星星）
          px(36, 7, 22, 16, '#0f172a');
          px(36, 7, 22, 1, '#475569');
          px(36, 22, 22, 1, '#475569');
          px(36, 7, 1, 16, '#475569');
          px(57, 7, 1, 16, '#475569');
          px(46, 8, 1, 14, '#334155');
          // 月亮与星星
          px(40, 10, 3, 3, '#fde68a');
          if (Math.floor(frame / 25) % 2 === 0) px(51, 11, 1, 1, '#e0f2fe');
          if (Math.floor(frame / 18) % 2 === 1) px(54, 15, 1, 1, '#bae6fd');

          // 左侧书架（reading 区）
          px(7, 13, 22, 27, '#5c4033');
          px(9, 15, 18, 6, '#3b2820');
          px(9, 23, 18, 6, '#3b2820');
          px(9, 31, 18, 7, '#3b2820');
          // 彩色书本
          const books = ['#f87171', '#60a5fa', '#fbbf24', '#34d399', '#c084fc', '#f472b6'];
          for (let i = 0; i < 6; i++) {
            px(10 + i * 3, 16, 2, 5, books[i]);
            px(10 + i * 3, 24, 2, 5, books[(i + 2) % 6]);
          }
          // 盆栽
          px(31, 33, 4, 6, '#b45309');
          px(30, 29, 6, 4, '#22c55e');
          px(31, 27, 4, 2, '#4ade80');

          // 中间工位桌 + 像素显示器
          px(46, 36, 30, 3, '#8b5e3c'); // 桌面
          px(48, 39, 2, 10, '#6b4428'); // 左腿
          px(72, 39, 2, 10, '#6b4428'); // 右腿
          // 显示器
          px(54, 24, 15, 10, '#0f172a');
          px(53, 23, 17, 1, '#64748b');
          px(53, 34, 17, 1, '#64748b');
          px(60, 35, 3, 1, '#475569');
          // 屏幕内容随状态动画
          const st = agentState.state;
          if (st === 'coding' || st === 'delegating') {
            const shift = Math.floor(frame / 6) % 4;
            px(55, 25 + shift, 8, 1, '#4ade80');
            px(55, 27 + ((shift + 1) % 4), 11, 1, '#38bdf8');
            px(55, 26 + ((shift + 2) % 4), 6, 1, '#c084fc');
          } else if (st === 'terminal') {
            px(55, 26, 7, 1, '#f59e0b');
            px(55, 28, 10, 1, '#fbbf24');
            if (Math.floor(frame / 10) % 2 === 0) px(55, 30, 3, 2, '#fde68a');
          } else if (st === 'searching') {
            const bar = (Math.floor(frame / 5) % 10) + 2;
            px(55, 28, bar, 2, '#2dd4bf');
          } else if (st === 'thinking') {
            px(58, 28, 2, 2, '#f472b6');
            if (Math.floor(frame / 12) % 2 === 0) px(62, 28, 2, 2, '#f9a8d4');
          } else {
            px(55, 25, 13, 8, '#1e293b'); // 屏保
          }
          // 键盘
          px(56, 37, 10, 1, '#cbd5e1');

          // 右侧沙发与咖啡桌（idle 摸鱼区）
          px(89, 29, 24, 11, '#7c2d12'); // 沙发靠背
          px(87, 34, 28, 8, '#9a3412'); // 坐垫
          px(87, 32, 3, 10, '#7c2d12'); // 左扶手
          px(112, 32, 3, 10, '#7c2d12'); // 右扶手
          // 墙上小钟
          px(98, 11, 8, 8, '#e2e8f0');
          px(99, 12, 6, 6, '#1e293b');
          px(102, 13, 1, 2, '#f8fafc');
          px(102, 15, 2, 1, '#f87171');
        };

        const drawCharacter = (x, y, isMoving, st) => {
          const bob = isMoving ? (Math.floor(frame / 5) % 2) : 0;
          const cy = y - bob;
          // 头发 & 头
          px(x - 3, cy - 13, 7, 3, '#1e1b4b');
          px(x - 3, cy - 10, 7, 5, '#fed7aa');
          // 眼睛（idle 打盹闭眼）
          if (st === 'idle' && !isMoving && Math.floor(frame / 60) % 2 === 1) {
            px(x - 2, cy - 8, 2, 1, '#1e293b');
            px(x + 1, cy - 8, 2, 1, '#1e293b');
          } else {
            px(x - 2, cy - 9, 1, 2, '#0f172a');
            px(x + 2, cy - 9, 1, 2, '#0f172a');
          }
          // 蓝色帽衫身体
          px(x - 4, cy - 5, 9, 6, '#3b82f6');
          px(x - 2, cy - 5, 5, 1, '#60a5fa');
          // 手臂动作
          if (!isMoving && (st === 'coding' || st === 'terminal' || st === 'delegating')) {
            const tap = Math.floor(frame / 4) % 2;
            px(x - 5, cy - 4 + tap, 2, 3, '#fed7aa');
            px(x + 4, cy - 3 - tap, 2, 3, '#fed7aa');
          } else if (!isMoving && st === 'reading') {
            // 手捧书本
            px(x - 5, cy - 4, 3, 4, '#fbbf24');
            px(x + 3, cy - 4, 2, 3, '#fed7aa');
          } else if (!isMoving && st === 'idle') {
            // 端咖啡杯 + 热气
            px(x + 4, cy - 4, 3, 3, '#f8fafc');
            if (Math.floor(frame / 14) % 2 === 0) px(x + 5, cy - 7, 1, 2, 'rgba(255,255,255,0.6)');
          } else {
            px(x - 5, cy - 4, 1, 4, '#2563eb');
            px(x + 5, cy - 4, 1, 4, '#2563eb');
          }
          // 腿部迈步
          const step = isMoving ? (Math.floor(frame / 5) % 2 === 0 ? 1 : -1) : 0;
          px(x - 3, cy + 1, 2, 4 + step, '#1e293b');
          px(x + 2, cy + 1, 2, 4 - step, '#1e293b');

          // 头顶微动效图标
          if (!isMoving) {
            if (st === 'idle') {
              const zOff = Math.floor(frame / 18) % 3;
              ctx.fillStyle = '#94a3b8';
              ctx.font = 'bold 10px monospace';
              ctx.fillText('z', (x + 5) * S, (cy - 14 - zOff * 2) * S);
            } else if (st === 'thinking') {
              const dots = '.'.repeat((Math.floor(frame / 15) % 3) + 1);
              ctx.fillStyle = '#f9a8d4';
              ctx.font = 'bold 11px monospace';
              ctx.fillText(dots, (x - 4) * S, (cy - 16) * S);
            } else if (st === 'searching') {
              const wave = Math.floor(frame / 10) % 2;
              px(x - 1, cy - 17 - wave, 3, 1, '#2dd4bf');
              px(x - 3, cy - 19 - wave, 7, 1, '#5eead4');
            }
          }
        };

        let rafId = 0;
        const render = () => {
          if (document.hidden) {
            rafId = 0;
            return;
          }
          frame++;
          const diff = targetX - charX;
          const isMoving = Math.abs(diff) > 1;
          if (isMoving) {
            charX += Math.sign(diff) * 0.85;
          }

          drawRoom();
          drawCharacter(charX, 45, isMoving, agentState.state);

          // 派发子任务时，旁边多一只小助手机器人一起敲代码
          if (agentState.state === 'delegating') {
            const rx = 74;
            const ry = 46;
            px(rx - 2, ry - 8, 5, 5, '#818cf8');
            px(rx - 1, ry - 7, 1, 1, '#e0f2fe');
            px(rx + 1, ry - 7, 1, 1, '#e0f2fe');
            px(rx, ry - 10, 1, 2, '#facc15');
          }

          rafId = requestAnimationFrame(render);
        };

        const onVisibility = () => {
          if (!document.hidden && !rafId) {
            pollStatus();
            rafId = requestAnimationFrame(render);
          }
        };
        document.addEventListener('visibilitychange', onVisibility);
        rafId = requestAnimationFrame(render);

        this.officeCleanup = () => {
          clearInterval(pollTimer);
          if (rafId) cancelAnimationFrame(rafId);
          header.removeEventListener('mousedown', onHeaderDown);
          window.removeEventListener('mousemove', onDocMove);
          window.removeEventListener('mouseup', onDocUp);
          document.removeEventListener('visibilitychange', onVisibility);
        };
      },

      renderMediaList() {
        const listEl = document.getElementById('agy-media-list');
        const folderBar = document.getElementById('agy-folder-tags');
        if (!listEl || !folderBar) return;

        // 绑定文件夹标签
        folderBar.innerHTML = '';
        const folders = this.mediaLibrary?.folders || [];
        if (folders.length > 0) {
          folderBar.style.display = 'flex';
          for (const folder of folders) {
            const tag = document.createElement('span');
            Object.assign(tag.style, {
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 6px',
              borderRadius: '6px',
              background: 'rgba(255,255,255,0.08)',
              color: '#cbd5e1',
              fontSize: '10px',
              maxWidth: '100%',
            });
            const shortName = folder.split('/').filter(Boolean).pop() || folder;
            const txt = document.createElement('span');
            txt.textContent = `📁 ${shortName}`;
            txt.title = folder;
            txt.style.overflow = 'hidden';
            txt.style.textOverflow = 'ellipsis';
            txt.style.whiteSpace = 'nowrap';

            const rm = document.createElement('button');
            rm.type = 'button';
            rm.textContent = '×';
            rm.title = '解绑此文件夹（不删除原文件）';
            Object.assign(rm.style, {
              background: 'transparent',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              padding: '0 2px',
              fontSize: '12px',
              lineHeight: '1',
            });
            rm.addEventListener('click', async (e) => {
              e.stopPropagation();
              const res = await this.apiPost('/remove-item', {
                kind: 'folder',
                path: folder,
              });
              if (res?.ok) {
                this.mediaLibrary = { folders: res.folders, items: res.items };
                this.renderMediaList();
              }
            });
            tag.appendChild(txt);
            tag.appendChild(rm);
            folderBar.appendChild(tag);
          }
        } else {
          folderBar.style.display = 'none';
        }

        // 背景文件列表
        listEl.innerHTML = '';
        const items = this.mediaLibrary?.items || [];
        if (items.length === 0) {
          const empty = document.createElement('div');
          empty.textContent = '暂无背景素材，点击上方「+ 文件」或「+ 文件夹」添加';
          Object.assign(empty.style, {
            fontSize: '11px',
            color: '#94a3b8',
            padding: '10px 4px',
            textAlign: 'center',
          });
          listEl.appendChild(empty);
          return;
        }

        for (const item of items) {
          const active = this.bgEnabled && this.bgCurrentPath === item.path;
          const row = document.createElement('div');
          Object.assign(row.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '6px',
            padding: '5px 7px',
            borderRadius: '7px',
            cursor: 'pointer',
            background: active
              ? 'rgba(59, 130, 246, 0.28)'
              : 'rgba(255, 255, 255, 0.04)',
            border: active
              ? '1px solid rgba(96, 165, 250, 0.65)'
              : '1px solid transparent',
            transition: 'background-color 0.14s ease',
          });

          const left = document.createElement('div');
          Object.assign(left.style, {
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            minWidth: '0',
            flex: '1',
          });
          const badge = document.createElement('span');
          badge.textContent = item.type === 'video' ? '🎬' : '🖼';
          badge.style.fontSize = '11px';
          const name = document.createElement('span');
          name.textContent = item.name;
          name.title = item.path;
          Object.assign(name.style, {
            fontSize: '11px',
            color: active ? '#ffffff' : '#e2e8f0',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          });
          left.appendChild(badge);
          left.appendChild(name);
          row.appendChild(left);

          if (item.source === 'file') {
            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.textContent = '×';
            delBtn.title = '从列表移除（不删硬盘原文件）';
            Object.assign(delBtn.style, {
              background: 'transparent',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              padding: '0 3px',
              fontSize: '13px',
              lineHeight: '1',
            });
            delBtn.addEventListener('click', async (e) => {
              e.stopPropagation();
              const res = await this.apiPost('/remove-item', {
                kind: 'file',
                path: item.path,
              });
              if (res?.ok) {
                this.mediaLibrary = { folders: res.folders, items: res.items };
                this.bgCurrentPath = res.currentPath || '';
                this.syncBgMedia();
                this.renderMediaList();
              }
            });
            row.appendChild(delBtn);
          }

          row.addEventListener('click', (e) => {
            e.stopPropagation();
            this.bgCurrentPath = item.path;
            this.bgEnabled = true;
            this.syncBgMedia();
            this.syncDock();
            this.persistConfig({
              bgCurrentPath: this.bgCurrentPath,
              bgEnabled: true,
            });
          });
          listEl.appendChild(row);
        }
      },

      syncDock() {
        const existingDock = document.getElementById('agy-zh-dock');
        if (!this.floatingToggle || location.protocol === 'data:' || !document.body) {
          if (existingDock) existingDock.remove();
          return;
        }

        let dock = existingDock;
        if (dock && !document.getElementById('agy-tab-look')) {
          dock.remove();
          dock = null;
        }
        if (!dock) {
          dock = document.createElement('div');
          dock.id = 'agy-zh-dock';
          dock.setAttribute('data-agy-zh-ignore', 'true');
          Object.assign(dock.style, {
            position: 'fixed',
            right: '14px',
            bottom: '34px',
            zIndex: '2147483647',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            gap: '8px',
            fontFamily:
              '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif',
            userSelect: 'none',
            WebkitAppRegion: 'no-drag',
          });

          const panel = document.createElement('div');
          panel.id = 'agy-zh-panel';
          Object.assign(panel.style, {
            display: 'none',
            width: '312px',
            maxHeight: 'calc(100vh - 80px)',
            overflowY: 'auto',
            padding: '10px 12px',
            borderRadius: '14px',
            background: 'rgba(20, 22, 28, 0.92)',
            border: '1px solid rgba(255, 255, 255, 0.14)',
            backdropFilter: 'blur(16px)',
            boxShadow: '0 14px 36px rgba(0, 0, 0, 0.36)',
            color: '#f3f4f6',
            fontSize: '12px',
            flexDirection: 'column',
            gap: '9px',
          });

          // 顶部身份栏：标题 + 当前账号状态胶囊
          const headerBar = document.createElement('div');
          headerBar.id = 'agy-panel-header';
          Object.assign(headerBar.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            height: '26px',
            gap: '8px',
            paddingBottom: '2px',
          });
          const titleEl = document.createElement('span');
          titleEl.textContent = 'Antigravity ZH';
          Object.assign(titleEl.style, {
            fontSize: '11.5px',
            fontWeight: '700',
            color: '#f8fafc',
            letterSpacing: '0.01em',
          });
          const headerAccountPill = document.createElement('button');
          headerAccountPill.id = 'agy-header-account-pill';
          headerAccountPill.type = 'button';
          headerAccountPill.title = '查看或切换 Antigravity 账号';
          Object.assign(headerAccountPill.style, {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '5px',
            padding: '3px 8px',
            fontSize: '10.5px',
            fontWeight: '600',
            color: '#e2e8f0',
            borderRadius: '999px',
            border: '1px solid rgba(255, 255, 255, 0.14)',
            background: 'rgba(255, 255, 255, 0.06)',
            cursor: 'pointer',
          });
          headerAccountPill.addEventListener('click', (e) => {
            e.stopPropagation();
            this.activeTab = 'account';
            this.fetchAccounts(true);
            this.syncDock();
          });
          headerBar.appendChild(titleEl);
          headerBar.appendChild(headerAccountPill);
          panel.appendChild(headerBar);

          // 顶部分栏 Tab（外观 / 背景 / 效率 / 账号）
          const tabBar = document.createElement('div');
          Object.assign(tabBar.style, {
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: '4px',
            padding: '3px',
            borderRadius: '9px',
            background: 'rgba(255, 255, 255, 0.06)',
          });
          for (const tab of [
            { key: 'look', label: '外观' },
            { key: 'bg', label: '背景' },
            { key: 'tools', label: '效率' },
            { key: 'account', label: '账号' },
          ]) {
            const tb = document.createElement('button');
            tb.id = `agy-tab-${tab.key}`;
            tb.type = 'button';
            tb.textContent = tab.label;
            Object.assign(tb.style, {
              padding: '4px 0',
              fontSize: '11px',
              fontWeight: '600',
              borderRadius: '6px',
              border: 'none',
              cursor: 'pointer',
              transition: 'background-color 0.15s ease, color 0.15s ease',
            });
            tb.addEventListener('click', (e) => {
              e.stopPropagation();
              this.activeTab = tab.key;
              if (tab.key === 'account') this.fetchAccounts(false);
              this.syncDock();
            });
            tabBar.appendChild(tb);
          }
          panel.appendChild(tabBar);

          const makeRow = (labelText, controlEl) => {
            const row = document.createElement('div');
            Object.assign(row.style, {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            });
            const label = document.createElement('span');
            label.textContent = labelText;
            label.style.color = '#e5e7eb';
            row.appendChild(label);
            row.appendChild(controlEl);
            return row;
          };

          const makeSwitch = (id, onChange) => {
            const btn = document.createElement('button');
            btn.id = id;
            btn.type = 'button';
            Object.assign(btn.style, {
              width: '34px',
              height: '18px',
              borderRadius: '999px',
              border: 'none',
              padding: '2px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              transition: 'background-color 0.18s ease',
            });
            const knob = document.createElement('span');
            Object.assign(knob.style, {
              width: '14px',
              height: '14px',
              borderRadius: '50%',
              background: '#ffffff',
              transition: 'transform 0.18s ease',
              display: 'block',
            });
            btn.appendChild(knob);
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              onChange();
            });
            return btn;
          };

          const makeSlider = (labelText, id, valId, min, max, step, onInput, onChange) => {
            const wrap = document.createElement('div');
            Object.assign(wrap.style, { display: 'flex', flexDirection: 'column', gap: '3px' });
            const hdr = document.createElement('div');
            Object.assign(hdr.style, {
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '11px',
              color: '#cbd5e1',
            });
            const l = document.createElement('span');
            l.textContent = labelText;
            const v = document.createElement('span');
            v.id = valId;
            hdr.appendChild(l);
            hdr.appendChild(v);
            const inp = document.createElement('input');
            inp.id = id;
            inp.type = 'range';
            inp.min = String(min);
            inp.max = String(max);
            inp.step = String(step);
            Object.assign(inp.style, {
              width: '100%',
              accentColor: '#3b82f6',
              cursor: 'pointer',
              margin: '0',
            });
            inp.addEventListener('input', onInput);
            inp.addEventListener('change', onChange);
            wrap.appendChild(hdr);
            wrap.appendChild(inp);
            return wrap;
          };

          // === TAB 0: 外观（纯色/毛玻璃主题 + 排版 + 粒子特效） ===
          const secLook = document.createElement('div');
          secLook.id = 'agy-sec-look';
          Object.assign(secLook.style, { display: 'none', flexDirection: 'column', gap: '8px' });

          const makeSubLabel = (text) => {
            const el = document.createElement('div');
            el.textContent = text;
            Object.assign(el.style, {
              fontSize: '10px',
              fontWeight: '600',
              color: '#94a3b8',
              letterSpacing: '0.02em',
            });
            return el;
          };

          const makeThemeGrid = (items) => {
            const grid = document.createElement('div');
            Object.assign(grid.style, {
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gap: '6px',
            });
            for (const item of items) {
              const tb = document.createElement('button');
              tb.id = `agy-theme-${item.key}`;
              tb.type = 'button';
              Object.assign(tb.style, {
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 8px',
                fontSize: '11px',
                borderRadius: '8px',
                border: '1px solid rgba(255,255,255,0.14)',
                cursor: 'pointer',
              });
              const dot = document.createElement('span');
              Object.assign(dot.style, {
                width: '10px',
                height: '10px',
                borderRadius: '50%',
                background: item.dot,
                border: '1px solid rgba(255,255,255,0.35)',
                flexShrink: '0',
              });
              const lbl = document.createElement('span');
              lbl.textContent = item.label;
              tb.appendChild(dot);
              tb.appendChild(lbl);
              tb.addEventListener('click', (e) => {
                e.stopPropagation();
                this.themePreset = item.key;
                this.syncTheme();
                this.syncDock();
                this.persistConfig({ themePreset: this.themePreset });
              });
              grid.appendChild(tb);
            }
            return grid;
          };

          secLook.appendChild(makeSubLabel('纯色主题'));
          secLook.appendChild(
            makeThemeGrid([
              { key: 'default', label: '原生默认', dot: '#ffffff' },
              { key: 'warm', label: '暖纸张', dot: '#f5e6d3' },
              { key: 'matcha', label: '护眼青', dot: '#cde4d5' },
              { key: 'obsidian', label: '暗夜黑', dot: '#1e222b' },
            ])
          );
          secLook.appendChild(makeSubLabel('毛玻璃主题'));
          secLook.appendChild(
            makeThemeGrid([
              { key: 'obsidian-glass', label: '黑曜棱镜', dot: '#38bdf8' },
              { key: 'warm-glass', label: '暖炭玻璃', dot: '#f59e0b' },
              { key: 'daylight-glass', label: '日光晶透', dot: '#e0f2fe' },
              { key: 'starlight-glass', label: '星海夜幕', dot: '#a78bfa' },
            ])
          );

          secLook.appendChild(
            makeSlider(
              '对话栏宽度',
              'agy-width-slider',
              'agy-width-val',
              760,
              1600,
              20,
              (e) => {
                const v = Number.parseInt(e.target.value, 10);
                if (!Number.isNaN(v)) {
                  this.chatWidth = v;
                  const el = document.getElementById('agy-width-val');
                  if (el) el.textContent = v >= 1560 ? '宽屏 100%' : `${v}px`;
                  this.syncTheme();
                }
              },
              (e) => {
                const v = Number.parseInt(e.target.value, 10);
                if (!Number.isNaN(v)) this.persistConfig({ chatWidth: v });
              }
            )
          );

          secLook.appendChild(
            makeSlider(
              '阅读字号',
              'agy-font-slider',
              'agy-font-val',
              12,
              18,
              1,
              (e) => {
                const v = Number.parseInt(e.target.value, 10);
                if (!Number.isNaN(v)) {
                  this.fontSize = v;
                  const el = document.getElementById('agy-font-val');
                  if (el) el.textContent = `${v}px`;
                  this.syncTheme();
                }
              },
              (e) => {
                const v = Number.parseInt(e.target.value, 10);
                if (!Number.isNaN(v)) this.persistConfig({ fontSize: v });
              }
            )
          );

          const fxDivider = document.createElement('div');
          Object.assign(fxDivider.style, {
            height: '1px',
            background: 'rgba(255,255,255,0.08)',
            margin: '2px 0',
          });
          secLook.appendChild(fxDivider);

          const swFx = makeSwitch('agy-sw-fx', () => {
            this.effects = !this.effects;
            this.syncEffects();
            this.syncDock();
            this.persistConfig({ effects: this.effects });
          });
          secLook.appendChild(makeRow('粒子与鼠标特效', swFx));

          const presetRow = document.createElement('div');
          Object.assign(presetRow.style, {
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: '5px',
          });
          for (const item of [
            { key: 'sakura', label: '樱花' },
            { key: 'stardust', label: '星尘' },
            { key: 'firework', label: '烟花' },
            { key: 'meteor', label: '流星' },
          ]) {
            const pBtn = document.createElement('button');
            pBtn.id = `agy-preset-${item.key}`;
            pBtn.type = 'button';
            pBtn.textContent = item.label;
            Object.assign(pBtn.style, {
              padding: '5px 0',
              fontSize: '11px',
              borderRadius: '7px',
              border: '1px solid rgba(255,255,255,0.14)',
              cursor: 'pointer',
            });
            pBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              this.effectPreset = item.key;
              if (!this.effects) this.effects = true;
              this.syncEffects();
              this.syncDock();
              this.persistConfig({
                effects: this.effects,
                effectPreset: this.effectPreset,
              });
            });
            presetRow.appendChild(pBtn);
          }
          secLook.appendChild(presetRow);

          const resetThemeBtn = document.createElement('button');
          resetThemeBtn.type = 'button';
          resetThemeBtn.textContent = '恢复默认主题与排版';
          Object.assign(resetThemeBtn.style, {
            padding: '5px 0',
            fontSize: '11px',
            borderRadius: '6px',
            border: '1px solid rgba(255,255,255,0.12)',
            background: 'rgba(255,255,255,0.05)',
            color: '#cbd5e1',
            cursor: 'pointer',
          });
          resetThemeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.themePreset = 'default';
            this.chatWidth = 960;
            this.fontSize = 14;
            this.syncTheme();
            this.syncDock();
            this.persistConfig({ themePreset: 'default', chatWidth: 960, fontSize: 14 });
          });
          secLook.appendChild(resetThemeBtn);
          panel.appendChild(secLook);

          // === TAB 1: 背景 ===
          const secBg = document.createElement('div');
          secBg.id = 'agy-sec-bg';
          Object.assign(secBg.style, { display: 'flex', flexDirection: 'column', gap: '8px' });

          const swBg = makeSwitch('agy-sw-bg', () => {
            this.bgEnabled = !this.bgEnabled;
            this.syncBgMedia();
            this.syncDock();
            this.persistConfig({ bgEnabled: this.bgEnabled });
          });
          secBg.appendChild(makeRow('开启图片/视频背景', swBg));

          // 添加文件 / 文件夹按钮
          const addRow = document.createElement('div');
          Object.assign(addRow.style, {
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '6px',
          });
          const makeActionBtn = (id, label, onClick) => {
            const b = document.createElement('button');
            b.id = id;
            b.type = 'button';
            b.textContent = label;
            Object.assign(b.style, {
              padding: '5px 8px',
              fontSize: '11px',
              fontWeight: '600',
              borderRadius: '7px',
              border: '1px solid rgba(255,255,255,0.14)',
              background: 'rgba(59, 130, 246, 0.22)',
              color: '#e0f2fe',
              cursor: 'pointer',
            });
            b.addEventListener('click', (e) => {
              e.stopPropagation();
              onClick(b);
            });
            return b;
          };
          addRow.appendChild(
            makeActionBtn('agy-add-file', '+ 添加文件', async (b) => {
              if (this.busyAction) return;
              this.busyAction = true;
              b.textContent = '选择中...';
              try {
                const res = await this.apiPost('/pick-file');
                if (res?.ok) {
                  this.mediaLibrary = { folders: res.folders, items: res.items };
                  if (res.currentPath) {
                    this.bgCurrentPath = res.currentPath;
                    this.bgEnabled = true;
                  }
                  this.syncBgMedia();
                  this.syncDock();
                }
              } finally {
                b.textContent = '+ 添加文件';
                this.busyAction = false;
              }
            })
          );
          addRow.appendChild(
            makeActionBtn('agy-add-folder', '+ 绑定文件夹', async (b) => {
              if (this.busyAction) return;
              this.busyAction = true;
              b.textContent = '选择中...';
              try {
                const res = await this.apiPost('/pick-folder');
                if (res?.ok) {
                  this.mediaLibrary = { folders: res.folders, items: res.items };
                  this.syncDock();
                }
              } finally {
                b.textContent = '+ 绑定文件夹';
                this.busyAction = false;
              }
            })
          );
          secBg.appendChild(addRow);

          const folderTags = document.createElement('div');
          folderTags.id = 'agy-folder-tags';
          Object.assign(folderTags.style, {
            display: 'none',
            flexWrap: 'wrap',
            gap: '4px',
          });
          secBg.appendChild(folderTags);

          const mediaList = document.createElement('div');
          mediaList.id = 'agy-media-list';
          Object.assign(mediaList.style, {
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            maxHeight: '144px',
            overflowY: 'auto',
            paddingRight: '2px',
          });
          secBg.appendChild(mediaList);

          secBg.appendChild(
            makeSlider(
              '透明度',
              'agy-opacity-slider',
              'agy-opacity-val',
              0.05,
              0.6,
              0.01,
              (e) => {
                const v = Number.parseFloat(e.target.value);
                if (!Number.isNaN(v)) {
                  this.bgOpacity = v;
                  const el = document.getElementById('agy-opacity-val');
                  if (el) el.textContent = `${Math.round(v * 100)}%`;
                  this.applyBgStyle(document.getElementById('agy-bg-media'));
                }
              },
              (e) => {
                const v = Number.parseFloat(e.target.value);
                if (!Number.isNaN(v)) this.persistConfig({ bgOpacity: v });
              }
            )
          );

          secBg.appendChild(
            makeSlider(
              '模糊度',
              'agy-blur-slider',
              'agy-blur-val',
              0,
              12,
              1,
              (e) => {
                const v = Number.parseInt(e.target.value, 10);
                if (!Number.isNaN(v)) {
                  this.bgBlur = v;
                  const el = document.getElementById('agy-blur-val');
                  if (el) el.textContent = `${v}px`;
                  this.applyBgStyle(document.getElementById('agy-bg-media'));
                }
              },
              (e) => {
                const v = Number.parseInt(e.target.value, 10);
                if (!Number.isNaN(v)) this.persistConfig({ bgBlur: v });
              }
            )
          );

          // 缩放模式 cover / contain
          const fitRow = document.createElement('div');
          Object.assign(fitRow.style, {
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '6px',
          });
          for (const f of [
            { key: 'cover', label: '铺满屏幕' },
            { key: 'contain', label: '完整显示' },
          ]) {
            const fb = document.createElement('button');
            fb.id = `agy-fit-${f.key}`;
            fb.type = 'button';
            fb.textContent = f.label;
            Object.assign(fb.style, {
              padding: '4px 0',
              fontSize: '11px',
              borderRadius: '6px',
              border: '1px solid rgba(255,255,255,0.14)',
              cursor: 'pointer',
            });
            fb.addEventListener('click', (e) => {
              e.stopPropagation();
              this.bgFit = f.key;
              this.applyBgStyle(document.getElementById('agy-bg-media'));
              this.syncDock();
              this.persistConfig({ bgFit: this.bgFit });
            });
            fitRow.appendChild(fb);
          }
          secBg.appendChild(fitRow);
          panel.appendChild(secBg);

          // === TAB 2: 效率（Token 统计 + 指挥大屏 + 汉化 + 可折叠词库维护） ===
          const secTools = document.createElement('div');
          secTools.id = 'agy-sec-tools';
          Object.assign(secTools.style, { display: 'none', flexDirection: 'column', gap: '9px' });

          const tokenCard = document.createElement('div');
          tokenCard.id = 'agy-token-card';
          Object.assign(tokenCard.style, {
            padding: '8px 9px',
            borderRadius: '9px',
            background: 'rgba(255, 255, 255, 0.05)',
            border: '1px solid rgba(255, 255, 255, 0.1)',
            touchAction: 'pan-y',
            cursor: 'grab',
          });
          let swipeStartX = null;
          let lastWheelAt = 0;
          tokenCard.addEventListener('pointerdown', (e) => {
            if (e.target && e.target.closest && e.target.closest('button')) return;
            swipeStartX = e.clientX;
          });
          tokenCard.addEventListener('pointerup', (e) => {
            if (swipeStartX === null) return;
            const dx = e.clientX - swipeStartX;
            swipeStartX = null;
            if (Math.abs(dx) >= 28) {
              this.setTokenPage(this.tokenPage + (dx < 0 ? 1 : -1));
            }
          });
          tokenCard.addEventListener(
            'wheel',
            (e) => {
              if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 22) {
                const now = Date.now();
                if (now - lastWheelAt > 280) {
                  lastWheelAt = now;
                  this.setTokenPage(this.tokenPage + (e.deltaX > 0 ? 1 : -1));
                }
              }
            },
            { passive: true }
          );
          secTools.appendChild(tokenCard);

          // 监控工具区
          const opsRow = document.createElement('div');
          Object.assign(opsRow.style, {
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '6px',
          });
          const btnOpsModal = document.createElement('button');
          btnOpsModal.id = 'agy-btn-ops-modal';
          btnOpsModal.type = 'button';
          btnOpsModal.textContent = '⚡ 窗内指挥大屏';
          Object.assign(btnOpsModal.style, {
            padding: '6px 6px',
            fontSize: '11px',
            fontWeight: '600',
            borderRadius: '7px',
            border: '1px solid rgba(94, 234, 212, 0.45)',
            background: 'rgba(20, 184, 166, 0.22)',
            color: '#99f6e4',
            cursor: 'pointer',
          });
          btnOpsModal.addEventListener('click', (e) => {
            e.stopPropagation();
            this.panelOpen = false;
            this.syncDock();
            this.openOpsOverlay();
          });

          const btnOpsExt = document.createElement('button');
          btnOpsExt.id = 'agy-btn-ops-ext';
          btnOpsExt.type = 'button';
          btnOpsExt.textContent = '↗ 浏览器全屏';
          Object.assign(btnOpsExt.style, {
            padding: '6px 6px',
            fontSize: '11px',
            fontWeight: '600',
            borderRadius: '7px',
            border: '1px solid rgba(56, 189, 248, 0.4)',
            background: 'rgba(56, 189, 248, 0.16)',
            color: '#bae6fd',
            cursor: 'pointer',
          });
          btnOpsExt.addEventListener('click', (e) => {
            e.stopPropagation();
            this.apiPost('/open-ops').catch(() => {});
          });
          opsRow.appendChild(btnOpsModal);
          opsRow.appendChild(btnOpsExt);
          secTools.appendChild(opsRow);

          const swOffice = makeSwitch('agy-sw-office', () => {
            this.pixelOffice = !this.pixelOffice;
            this.syncPixelOffice();
            this.syncDock();
            this.persistConfig({ pixelOffice: this.pixelOffice });
          });
          secTools.appendChild(makeRow('像素办公室 (AI干活小窗)', swOffice));

          const toolsDivider = document.createElement('div');
          Object.assign(toolsDivider.style, {
            height: '1px',
            background: 'rgba(255,255,255,0.08)',
          });
          secTools.appendChild(toolsDivider);

          const swLang = makeSwitch('agy-sw-lang', () => {
            this.locale = this.locale === 'en' ? 'zh-CN' : 'en';
            this.applyAll();
            this.syncDock();
            this.persistConfig({ locale: this.locale });
          });
          secTools.appendChild(makeRow('中文界面汉化', swLang));

          const swCss = makeSwitch('agy-sw-css', () => {
            this.customCssEnabled = !this.customCssEnabled;
            this.syncCustomCss();
            this.syncDock();
            this.persistConfig({ customCss: this.customCssEnabled });
          });
          secTools.appendChild(makeRow('字体与弹窗过渡 CSS', swCss));

          // 可折叠「词库维护」区
          const dictToggleBtn = document.createElement('button');
          dictToggleBtn.id = 'agy-dict-toggle';
          dictToggleBtn.type = 'button';
          Object.assign(dictToggleBtn.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '5px 8px',
            fontSize: '11px',
            fontWeight: '600',
            borderRadius: '7px',
            border: '1px solid rgba(255,255,255,0.12)',
            background: 'rgba(255,255,255,0.04)',
            color: '#cbd5e1',
            cursor: 'pointer',
          });
          dictToggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.dictMaintOpen = !this.dictMaintOpen;
            this.syncDock();
          });
          secTools.appendChild(dictToggleBtn);

          const dictMaintWrap = document.createElement('div');
          dictMaintWrap.id = 'agy-dict-maint-wrap';
          Object.assign(dictMaintWrap.style, {
            display: 'none',
            flexDirection: 'column',
            gap: '6px',
          });

          const dictBtnRow = document.createElement('div');
          Object.assign(dictBtnRow.style, {
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '6px',
          });
          const dictStatus = document.createElement('div');
          dictStatus.id = 'agy-dict-status';
          Object.assign(dictStatus.style, {
            display: 'none',
            fontSize: '10px',
            color: '#93c5fd',
            lineHeight: '1.4',
          });
          const missingList = document.createElement('div');
          missingList.id = 'agy-missing-list';
          Object.assign(missingList.style, {
            display: 'none',
            flexDirection: 'column',
            gap: '5px',
            maxHeight: '140px',
            overflowY: 'auto',
            paddingRight: '2px',
          });

          const btnSyncDict = makeActionBtn('agy-sync-dict', '↻ 同步词库', async (b) => {
            if (this.busyAction) return;
            this.busyAction = true;
            b.textContent = '同步中...';
            dictStatus.style.display = 'block';
            dictStatus.textContent = '正在从 GitHub 拉取最新基础词库...';
            try {
              const res = await this.apiPost('/sync-dict');
              if (res?.ok && res.dict) {
                this.dict = res.dict;
                this.applyAll();
                dictStatus.textContent = `已同步：${res.beforeCount} → ${res.afterCount} 条（已实时生效）`;
              } else {
                dictStatus.textContent = `同步失败：${res?.error || '未知错误'}`;
              }
            } catch (err) {
              dictStatus.textContent = `同步失败：${err.message}`;
            } finally {
              b.textContent = '↻ 同步词库';
              this.busyAction = false;
            }
          });

          const btnScanMissing = makeActionBtn('agy-scan-missing', '🔍 扫描漏词', async () => {
            const items = this.scanUntranslated();
            dictStatus.style.display = 'block';
            dictStatus.textContent = `当前页扫出 ${items.length} 条疑似漏词（已导出 dict/untranslated.json）`;
            this.apiPost('/save-untranslated', { items }).catch(() => {});

            missingList.innerHTML = '';
            if (items.length === 0) {
              missingList.style.display = 'none';
              return;
            }
            missingList.style.display = 'flex';
            for (const srcText of items.slice(0, 20)) {
              const card = document.createElement('div');
              Object.assign(card.style, {
                display: 'flex',
                flexDirection: 'column',
                gap: '3px',
                padding: '5px 6px',
                borderRadius: '6px',
                background: 'rgba(255,255,255,0.05)',
                border: '1px solid rgba(255,255,255,0.08)',
              });
              const origEl = document.createElement('div');
              origEl.textContent = srcText;
              origEl.title = srcText;
              Object.assign(origEl.style, {
                fontSize: '10px',
                color: '#cbd5e1',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              });
              const editRow = document.createElement('div');
              Object.assign(editRow.style, { display: 'flex', gap: '4px' });
              const inp = document.createElement('input');
              inp.type = 'text';
              inp.placeholder = '输入中文译文...';
              Object.assign(inp.style, {
                flex: '1',
                minWidth: '0',
                padding: '2px 5px',
                fontSize: '10.5px',
                borderRadius: '4px',
                border: '1px solid rgba(255,255,255,0.16)',
                background: 'rgba(15, 23, 32, 0.85)',
                color: '#f8fafc',
                outline: 'none',
              });
              inp.addEventListener('click', (e) => e.stopPropagation());
              const saveBtn = document.createElement('button');
              saveBtn.type = 'button';
              saveBtn.textContent = '存';
              Object.assign(saveBtn.style, {
                padding: '2px 7px',
                fontSize: '10px',
                borderRadius: '4px',
                border: 'none',
                background: '#3b82f6',
                color: '#ffffff',
                cursor: 'pointer',
              });
              saveBtn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const zh = inp.value.trim();
                if (!zh) return;
                saveBtn.textContent = '...';
                const res = await this.apiPost('/add-translation', {
                  key: srcText,
                  value: zh,
                });
                if (res?.ok && res.dict) {
                  this.dict = res.dict;
                  this.applyAll();
                  card.remove();
                  dictStatus.textContent = `已添加「${srcText} → ${zh}」并生效`;
                } else {
                  saveBtn.textContent = '存';
                }
              });
              editRow.appendChild(inp);
              editRow.appendChild(saveBtn);
              card.appendChild(origEl);
              card.appendChild(editRow);
              missingList.appendChild(card);
            }
          });

          dictBtnRow.appendChild(btnSyncDict);
          dictBtnRow.appendChild(btnScanMissing);
          dictMaintWrap.appendChild(dictBtnRow);
          dictMaintWrap.appendChild(dictStatus);
          dictMaintWrap.appendChild(missingList);
          secTools.appendChild(dictMaintWrap);

          const foot = document.createElement('div');
          foot.textContent = '无侵入插件模式 · Antigravity 更新自动保留';
          Object.assign(foot.style, {
            fontSize: '10px',
            color: '#94a3b8',
            paddingTop: '4px',
            borderTop: '1px solid rgba(255,255,255,0.08)',
          });
          secTools.appendChild(foot);
          panel.appendChild(secTools);

          // === TAB 3: 账号（轻量多账号切换，凭据仅存 macOS 钥匙串） ===
          const secAccount = document.createElement('div');
          secAccount.id = 'agy-sec-account';
          Object.assign(secAccount.style, { display: 'none', flexDirection: 'column', gap: '8px' });

          const curCard = document.createElement('div');
          Object.assign(curCard.style, {
            display: 'flex',
            flexDirection: 'column',
            gap: '7px',
            padding: '8px 9px',
            borderRadius: '9px',
            background: 'rgba(255, 255, 255, 0.05)',
            border: '1px solid rgba(255, 255, 255, 0.1)',
          });
          const curHdr = document.createElement('div');
          Object.assign(curHdr.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '6px',
          });
          const curLabel = document.createElement('span');
          curLabel.textContent = '账号信息';
          Object.assign(curLabel.style, { fontSize: '10px', color: '#94a3b8', fontWeight: '600' });
          const curTag = document.createElement('span');
          curTag.id = 'agy-acc-cur-tag';
          Object.assign(curTag.style, {
            display: 'none',
            padding: '1px 6px',
            fontSize: '9.5px',
            fontWeight: '600',
            borderRadius: '999px',
          });
          curHdr.appendChild(curLabel);
          curHdr.appendChild(curTag);

          const curTitle = document.createElement('div');
          curTitle.id = 'agy-acc-cur-title';
          curTitle.textContent = '正在读取钥匙串状态...';
          Object.assign(curTitle.style, {
            fontSize: '11.5px',
            fontWeight: '600',
            color: '#f8fafc',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          });

          const aliasInput = document.createElement('input');
          aliasInput.id = 'agy-acc-alias-input';
          aliasInput.type = 'text';
          aliasInput.maxLength = 32;
          aliasInput.placeholder = '输入别名，如：主号（可选）';
          Object.assign(aliasInput.style, {
            width: '100%',
            boxSizing: 'border-box',
            padding: '4px 7px',
            fontSize: '11px',
            borderRadius: '6px',
            border: '1px solid rgba(255, 255, 255, 0.14)',
            background: 'rgba(15, 23, 32, 0.72)',
            color: '#f8fafc',
            outline: 'none',
          });
          aliasInput.addEventListener('click', (e) => e.stopPropagation());
          aliasInput.addEventListener('keydown', (e) => e.stopPropagation());

          const accBtnRow = document.createElement('div');
          Object.assign(accBtnRow.style, {
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '6px',
          });
          const btnSaveCur = makeActionBtn('agy-acc-save', '保存/更新当前', async (b) => {
            if (this.busyAction) return;
            this.busyAction = true;
            this.accountError = '';
            b.textContent = '保存中...';
            try {
              const res = await this.apiPost('/accounts/save-current', {
                alias: aliasInput.value.trim(),
              });
              if (res?.ok) {
                this.accountsData = res;
                this.accountsLastFetch = Date.now();
                aliasInput.value = '';
                this.accountNotice = `已存档「${res.savedAccount?.alias || res.savedAccount?.email || '当前账号'}」`;
              } else {
                this.accountNotice = '';
                this.accountError = res?.error || '保存当前账号失败';
              }
            } catch (err) {
              this.accountNotice = '';
              this.accountError = `保存失败：${err.message}`;
            } finally {
              b.textContent = '保存/更新当前';
              this.busyAction = false;
              this.renderAccountsUI();
            }
          });
          const btnAddNew = makeActionBtn('agy-acc-add-new', '+ 登录新号', async () => {
            if (this.busyAction) return;
            if (this.confirmActionKey !== 'add-new') {
              this.setConfirmAction('add-new');
              this.renderAccountsUI();
              return;
            }
            this.setConfirmAction(null);
            this.accountError = '';
            this.busyAction = true;
            this.accountNotice = '正在检查当前账号，准备打开登录页...';
            this.renderAccountsUI();
            try {
              const res = await this.apiPost('/accounts/add-new', {});
              if (!res?.ok) {
                this.accountNotice = '';
                this.accountError = res?.error || '启动新号登录失败';
                this.renderAccountsUI();
              }
            } catch (err) {
              this.accountNotice = '';
              this.accountError = `操作失败：${err.message}`;
              this.renderAccountsUI();
            } finally {
              this.busyAction = false;
            }
          });
          Object.assign(btnAddNew.style, {
            background: 'rgba(255, 255, 255, 0.07)',
            borderColor: 'rgba(255, 255, 255, 0.14)',
            color: '#e2e8f0',
          });
          accBtnRow.appendChild(btnSaveCur);
          accBtnRow.appendChild(btnAddNew);

          curCard.appendChild(curHdr);
          curCard.appendChild(curTitle);
          curCard.appendChild(aliasInput);
          curCard.appendChild(accBtnRow);
          secAccount.appendChild(curCard);

          const accBanner = document.createElement('div');
          accBanner.id = 'agy-acc-banner';
          Object.assign(accBanner.style, {
            display: 'none',
            padding: '5px 8px',
            borderRadius: '6px',
            border: '1px solid rgba(96, 165, 250, 0.38)',
            background: 'rgba(59, 130, 246, 0.16)',
            color: '#bfdbfe',
            fontSize: '10.5px',
            lineHeight: '1.4',
          });
          secAccount.appendChild(accBanner);

          const savedHdr = document.createElement('div');
          Object.assign(savedHdr.style, {
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          });
          const savedLbl = document.createElement('span');
          savedLbl.textContent = '已保存账号';
          Object.assign(savedLbl.style, { fontSize: '10px', fontWeight: '600', color: '#94a3b8' });
          const refreshAccBtn = document.createElement('button');
          refreshAccBtn.type = 'button';
          refreshAccBtn.textContent = '核验当前登录';
          refreshAccBtn.title = '读取钥匙串，系统可能要求授权';
          Object.assign(refreshAccBtn.style, {
            padding: '1px 6px',
            fontSize: '10px',
            borderRadius: '5px',
            border: '1px solid rgba(255,255,255,0.12)',
            background: 'transparent',
            color: '#93c5fd',
            cursor: 'pointer',
          });
          refreshAccBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.accountNotice = '';
            this.accountError = '';
            this.fetchAccounts(true, true);
          });
          savedHdr.appendChild(savedLbl);
          savedHdr.appendChild(refreshAccBtn);
          secAccount.appendChild(savedHdr);

          const accountList = document.createElement('div');
          accountList.id = 'agy-account-list';
          Object.assign(accountList.style, {
            display: 'flex',
            flexDirection: 'column',
            gap: '5px',
            maxHeight: '210px',
            overflowY: 'auto',
            paddingRight: '2px',
          });
          secAccount.appendChild(accountList);

          const accHint = document.createElement('div');
          accHint.textContent =
            '打开面板只显示本地记录。核验当前登录、保存或切换时，系统可能要求授权。如遇登录页，请先完成 Google 登录。';
          Object.assign(accHint.style, {
            fontSize: '10px',
            color: '#94a3b8',
            lineHeight: '1.4',
            paddingTop: '4px',
            borderTop: '1px solid rgba(255,255,255,0.08)',
          });
          secAccount.appendChild(accHint);
          panel.appendChild(secAccount);

          // 底部胶囊栏（按住任意处拖动可自由移动位置并自动记忆）
          const bar = document.createElement('div');
          bar.id = 'agy-zh-bar';
          Object.assign(bar.style, {
            display: 'inline-flex',
            alignItems: 'center',
            borderRadius: '999px',
            background: 'rgba(20, 22, 28, 0.84)',
            border: '1px solid rgba(255, 255, 255, 0.16)',
            backdropFilter: 'blur(10px)',
            overflow: 'hidden',
            opacity: '0.8',
            transition: 'opacity 0.15s ease',
            cursor: 'grab',
            touchAction: 'none',
            WebkitAppRegion: 'no-drag',
          });
          bar.addEventListener('mouseenter', () => {
            bar.style.opacity = '1';
          });
          bar.addEventListener('mouseleave', () => {
            if (!this.panelOpen) bar.style.opacity = '0.8';
          });

          let suppressClick = false;
          const POS_KEY = 'agy_zh_dock_pos';

          const clampDockInViewport = () => {
            const r = dock.getBoundingClientRect();
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            if (r.width === 0 || r.height === 0) return;

            if (dock.style.left && dock.style.left !== 'auto') {
              const curL = Number.parseFloat(dock.style.left) || r.left;
              const maxL = Math.max(8, vw - r.width - 8);
              dock.style.left = `${Math.round(Math.max(8, Math.min(maxL, curL)))}px`;
            } else if (dock.style.right && dock.style.right !== 'auto') {
              const curR = Number.parseFloat(dock.style.right) || (vw - r.right);
              const maxR = Math.max(8, vw - r.width - 8);
              dock.style.right = `${Math.round(Math.max(8, Math.min(maxR, curR)))}px`;
            }

            if (dock.style.top && dock.style.top !== 'auto') {
              const curT = Number.parseFloat(dock.style.top) || r.top;
              const maxT = Math.max(8, vh - r.height - 8);
              dock.style.top = `${Math.round(Math.max(8, Math.min(maxT, curT)))}px`;
            } else if (dock.style.bottom && dock.style.bottom !== 'auto') {
              const curB = Number.parseFloat(dock.style.bottom) || (vh - r.bottom);
              const maxB = Math.max(8, vh - r.height - 8);
              dock.style.bottom = `${Math.round(Math.max(8, Math.min(maxB, curB)))}px`;
            }
          };

          const updateDockDirection = () => {
            const r = dock.getBoundingClientRect();
            const vw = window.innerWidth;
            const vh = window.innerHeight;
            const isLeft = r.left + r.width / 2 < vw / 2;
            const isTop = r.top + r.height / 2 < vh / 2;
            dock.style.alignItems = isLeft ? 'flex-start' : 'flex-end';
            dock.style.flexDirection = isTop ? 'column-reverse' : 'column';
            if (isLeft) {
              dock.style.right = 'auto';
              dock.style.left = `${Math.round(Math.max(8, Math.min(vw - r.width - 8, r.left)))}px`;
            } else {
              dock.style.left = 'auto';
              dock.style.right = `${Math.round(Math.max(8, Math.min(vw - r.width - 8, vw - r.right)))}px`;
            }
            if (isTop) {
              dock.style.bottom = 'auto';
              dock.style.top = `${Math.round(Math.max(8, Math.min(vh - r.height - 8, r.top)))}px`;
            } else {
              dock.style.top = 'auto';
              dock.style.bottom = `${Math.round(Math.max(8, Math.min(vh - r.height - 8, vh - r.bottom)))}px`;
            }
          };

          const applySavedPos = () => {
            try {
              const raw = localStorage.getItem(POS_KEY);
              if (!raw) return;
              const pos = JSON.parse(raw);
              const vw = window.innerWidth;
              const vh = window.innerHeight;
              const bw = bar.offsetWidth || 170;
              const bh = bar.offsetHeight || 28;

              if (pos.anchorX && pos.anchorY) {
                const isLeft = pos.anchorX === 'left';
                const isTop = pos.anchorY === 'top';
                dock.style.alignItems = isLeft ? 'flex-start' : 'flex-end';
                dock.style.flexDirection = isTop ? 'column-reverse' : 'column';
                if (isLeft) {
                  dock.style.right = 'auto';
                  dock.style.left = `${Math.round(Math.max(8, Math.min(vw - bw - 8, pos.x)))}px`;
                } else {
                  dock.style.left = 'auto';
                  dock.style.right = `${Math.round(Math.max(8, Math.min(vw - bw - 8, pos.x)))}px`;
                }
                if (isTop) {
                  dock.style.bottom = 'auto';
                  dock.style.top = `${Math.round(Math.max(8, Math.min(vh - bh - 8, pos.y)))}px`;
                } else {
                  dock.style.top = 'auto';
                  dock.style.bottom = `${Math.round(Math.max(8, Math.min(vh - bh - 8, pos.y)))}px`;
                }
                requestAnimationFrame(clampDockInViewport);
                return;
              }

              if (typeof pos.left === 'number' && typeof pos.top === 'number') {
                const clampedL = Math.max(8, Math.min(Math.max(8, vw - bw - 8), pos.left));
                const clampedT = Math.max(8, Math.min(Math.max(8, vh - bh - 8), pos.top));
                dock.style.right = 'auto';
                dock.style.bottom = 'auto';
                dock.style.left = `${clampedL}px`;
                dock.style.top = `${clampedT}px`;
                requestAnimationFrame(updateDockDirection);
              }
            } catch {
              // ignore storage errors
            }
          };

          let dragActive = false;
          let dragMoved = false;
          let activePointerId = null;
          let startX = 0;
          let startY = 0;
          let startLeft = 0;
          let startTop = 0;

          bar.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            dragActive = true;
            dragMoved = false;
            activePointerId = e.pointerId;
            startX = e.clientX;
            startY = e.clientY;
            const rect = dock.getBoundingClientRect();
            startLeft = rect.left;
            startTop = rect.top;
          });

          const onPointerMove = (e) => {
            if (!dragActive || e.pointerId !== activePointerId) return;
            if (!document.body.contains(bar)) {
              dragActive = false;
              activePointerId = null;
              return;
            }
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            if (!dragMoved && Math.hypot(dx, dy) < 6) return;
            e.preventDefault();
            if (!dragMoved) {
              dragMoved = true;
              bar.style.cursor = 'grabbing';
              try {
                bar.setPointerCapture(e.pointerId);
              } catch {
                // ignore
              }
              if (this.panelOpen) {
                this.panelOpen = false;
                panel.style.display = 'none';
              }
            }
            const barRect = bar.getBoundingClientRect();
            const maxL = Math.max(8, window.innerWidth - barRect.width - 8);
            const maxT = Math.max(8, window.innerHeight - barRect.height - 8);
            const nl = Math.max(8, Math.min(maxL, startLeft + dx));
            const nt = Math.max(8, Math.min(maxT, startTop + dy));
            dock.style.right = 'auto';
            dock.style.bottom = 'auto';
            dock.style.left = `${nl}px`;
            dock.style.top = `${nt}px`;
          };

          const endDrag = (e) => {
            if (!dragActive || (e && e.pointerId !== undefined && e.pointerId !== activePointerId)) return;
            if (activePointerId !== null && dragMoved) {
              try {
                bar.releasePointerCapture(activePointerId);
              } catch {
                // ignore
              }
            }
            dragActive = false;
            activePointerId = null;
            bar.style.cursor = 'grab';
            if (dragMoved) {
              suppressClick = true;
              setTimeout(() => {
                suppressClick = false;
              }, 100);
              updateDockDirection();
              try {
                const isLeft = dock.style.left && dock.style.left !== 'auto';
                const isTop = dock.style.top && dock.style.top !== 'auto';
                localStorage.setItem(
                  POS_KEY,
                  JSON.stringify({
                    anchorX: isLeft ? 'left' : 'right',
                    x: Math.round(Number.parseFloat(isLeft ? dock.style.left : dock.style.right) || 14),
                    anchorY: isTop ? 'top' : 'bottom',
                    y: Math.round(Number.parseFloat(isTop ? dock.style.top : dock.style.bottom) || 34),
                  })
                );
              } catch {
                // ignore
              }
            }
          };

          const onResize = () => {
            applySavedPos();
            requestAnimationFrame(clampDockInViewport);
          };

          window.addEventListener('pointermove', onPointerMove);
          window.addEventListener('pointerup', endDrag);
          window.addEventListener('pointercancel', endDrag);
          window.addEventListener('resize', onResize, { passive: true });

          const dragGrip = document.createElement('span');
          dragGrip.textContent = '⋮⋮';
          dragGrip.title = '按住拖动悬浮标位置';
          Object.assign(dragGrip.style, {
            padding: '4px 2px 4px 8px',
            fontSize: '10px',
            letterSpacing: '-1px',
            color: 'rgba(203, 213, 225, 0.55)',
            cursor: 'grab',
          });

          const quickLangBtn = document.createElement('button');
          quickLangBtn.id = 'agy-quick-lang';
          quickLangBtn.type = 'button';
          quickLangBtn.title = '一键切换中/英文界面（按住拖动可移动位置）';
          Object.assign(quickLangBtn.style, {
            padding: '4px 8px 4px 6px',
            fontSize: '11px',
            fontWeight: '600',
            color: '#e5e7eb',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
          });
          quickLangBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (suppressClick) return;
            this.locale = this.locale === 'en' ? 'zh-CN' : 'en';
            this.applyAll();
            this.syncDock();
            this.persistConfig({ locale: this.locale });
          });

          const divider = document.createElement('span');
          Object.assign(divider.style, {
            width: '1px',
            height: '12px',
            background: 'rgba(255, 255, 255, 0.18)',
          });

          const tokenBadge = document.createElement('button');
          tokenBadge.id = 'agy-token-badge';
          tokenBadge.type = 'button';
          tokenBadge.textContent = '···';
          tokenBadge.title = '查看本地 Token 消耗与配额';
          Object.assign(tokenBadge.style, {
            padding: '4px 7px',
            fontSize: '10px',
            fontWeight: '600',
            color: '#93c5fd',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
            letterSpacing: '0.01em',
          });
          tokenBadge.addEventListener('click', (e) => {
            e.stopPropagation();
            if (suppressClick) return;
            updateDockDirection();
            this.activeTab = 'tools';
            this.panelOpen = true;
            this.fetchTokenUsage(true);
            this.syncDock();
          });

          const divider2 = document.createElement('span');
          Object.assign(divider2.style, {
            width: '1px',
            height: '12px',
            background: 'rgba(255, 255, 255, 0.18)',
          });

          const menuBtn = document.createElement('button');
          menuBtn.id = 'agy-menu-btn';
          menuBtn.type = 'button';
          menuBtn.title = '打开插件控制中心（按住拖动可移动位置）';
          menuBtn.textContent = '⚙';
          Object.assign(menuBtn.style, {
            padding: '4px 10px 4px 8px',
            fontSize: '12px',
            color: '#e5e7eb',
            background: 'transparent',
            border: 'none',
            cursor: 'pointer',
          });
          menuBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (suppressClick) return;
            updateDockDirection();
            this.panelOpen = !this.panelOpen;
            this.syncDock();
          });

          const onDocClick = (e) => {
            if (this.panelOpen && !dock.contains(e.target)) {
              this.panelOpen = false;
              this.syncDock();
            }
          };
          document.addEventListener('click', onDocClick);

          this.cleanupDockListeners = () => {
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', endDrag);
            window.removeEventListener('pointercancel', endDrag);
            window.removeEventListener('resize', onResize);
            document.removeEventListener('click', onDocClick);
            if (this.confirmTimer) {
              clearTimeout(this.confirmTimer);
              this.confirmTimer = null;
            }
          };

          bar.appendChild(dragGrip);
          bar.appendChild(quickLangBtn);
          bar.appendChild(divider);
          bar.appendChild(tokenBadge);
          bar.appendChild(divider2);
          bar.appendChild(menuBtn);
          dock.appendChild(panel);
          dock.appendChild(bar);
          dock.clampInViewport = clampDockInViewport;
          document.body.appendChild(dock);
          applySavedPos();
        }

        // 同步 UI 状态
        const setSwitchState = (id, on) => {
          const btn = document.getElementById(id);
          if (!btn) return;
          btn.style.backgroundColor = on ? '#3b82f6' : 'rgba(148, 163, 184, 0.35)';
          const knob = btn.firstElementChild;
          if (knob) knob.style.transform = on ? 'translateX(16px)' : 'translateX(0)';
        };

        const quickLang = document.getElementById('agy-quick-lang');
        if (quickLang) quickLang.textContent = this.locale === 'en' ? 'EN' : '中';

        if (this.activeTab === 'theme' || this.activeTab === 'fx') this.activeTab = 'look';
        if (this.activeTab === 'gen') this.activeTab = 'tools';
        if (!['look', 'bg', 'tools', 'account'].includes(this.activeTab)) {
          this.activeTab = 'look';
        }

        const panelEl = document.getElementById('agy-zh-panel');
        if (panelEl) panelEl.style.display = this.panelOpen ? 'flex' : 'none';

        for (const key of ['look', 'bg', 'tools', 'account']) {
          const tb = document.getElementById(`agy-tab-${key}`);
          const sec = document.getElementById(`agy-sec-${key}`);
          const active = this.activeTab === key;
          if (tb) {
            tb.style.backgroundColor = active ? 'rgba(59, 130, 246, 0.85)' : 'transparent';
            tb.style.color = active ? '#ffffff' : '#94a3b8';
          }
          if (sec) sec.style.display = active ? 'flex' : 'none';
        }

        const dictToggle = document.getElementById('agy-dict-toggle');
        const dictWrap = document.getElementById('agy-dict-maint-wrap');
        if (dictToggle) {
          dictToggle.textContent = this.dictMaintOpen ? '词库维护（同步 / 扫漏） ▾' : '词库维护（同步 / 扫漏） ▸';
        }
        if (dictWrap) {
          dictWrap.style.display = this.dictMaintOpen ? 'flex' : 'none';
        }

        for (const key of [
          'default',
          'warm',
          'matcha',
          'obsidian',
          'obsidian-glass',
          'warm-glass',
          'daylight-glass',
          'starlight-glass',
        ]) {
          const btn = document.getElementById(`agy-theme-${key}`);
          if (!btn) continue;
          const active = this.themePreset === key;
          btn.style.backgroundColor = active
            ? 'rgba(59, 130, 246, 0.35)'
            : 'rgba(255, 255, 255, 0.05)';
          btn.style.borderColor = active
            ? 'rgba(96, 165, 250, 0.85)'
            : 'rgba(255, 255, 255, 0.14)';
          btn.style.color = active ? '#ffffff' : '#cbd5e1';
        }

        const wSlider = document.getElementById('agy-width-slider');
        const wVal = document.getElementById('agy-width-val');
        if (wSlider) wSlider.value = String(this.chatWidth);
        if (wVal) wVal.textContent = this.chatWidth >= 1560 ? '宽屏 100%' : `${this.chatWidth}px`;

        const fSlider = document.getElementById('agy-font-slider');
        const fVal = document.getElementById('agy-font-val');
        if (fSlider) fSlider.value = String(this.fontSize);
        if (fVal) fVal.textContent = `${this.fontSize}px`;

        setSwitchState('agy-sw-bg', this.bgEnabled);
        setSwitchState('agy-sw-fx', this.effects);
        setSwitchState('agy-sw-office', this.pixelOffice);
        setSwitchState('agy-sw-lang', this.locale !== 'en');
        setSwitchState('agy-sw-css', this.customCssEnabled);

        for (const key of ['sakura', 'stardust', 'firework', 'meteor']) {
          const btn = document.getElementById(`agy-preset-${key}`);
          if (!btn) continue;
          const active = this.effects && this.effectPreset === key;
          btn.style.backgroundColor = active
            ? 'rgba(59, 130, 246, 0.88)'
            : 'rgba(255, 255, 255, 0.06)';
          btn.style.color = active ? '#ffffff' : '#cbd5e1';
        }

        for (const key of ['cover', 'contain']) {
          const btn = document.getElementById(`agy-fit-${key}`);
          if (!btn) continue;
          const active = this.bgFit === key;
          btn.style.backgroundColor = active
            ? 'rgba(59, 130, 246, 0.85)'
            : 'rgba(255, 255, 255, 0.06)';
          btn.style.color = active ? '#ffffff' : '#cbd5e1';
        }

        const opSlider = document.getElementById('agy-opacity-slider');
        const opVal = document.getElementById('agy-opacity-val');
        if (opSlider) opSlider.value = String(this.bgOpacity);
        if (opVal) opVal.textContent = `${Math.round(this.bgOpacity * 100)}%`;

        const blSlider = document.getElementById('agy-blur-slider');
        const blVal = document.getElementById('agy-blur-val');
        if (blSlider) blSlider.value = String(this.bgBlur);
        if (blVal) blVal.textContent = `${this.bgBlur}px`;

        this.renderMediaList();
        this.renderTokenUsageUI();
        this.fetchTokenUsage(false);
        this.renderAccountsUI();
        if (this.panelOpen) {
          this.fetchAccounts(false);
        }
        if (typeof dock.clampInViewport === 'function') {
          requestAnimationFrame(() => dock.clampInViewport());
        }
      },

      startObserver() {
        if (this.observer) return;
        this.observer = new MutationObserver((mutations) => {
          const added = [];
          for (const m of mutations) {
            const target = m.target;
            if (m.type === 'childList') {
              for (const n of m.removedNodes) {
                this.pendingRoots?.delete(n);
                this.restoreSubtree(n);
              }
              if (this.locale !== 'en' && !shouldSkipElement(target)) {
                for (const n of m.addedNodes) added.push(n);
              }
              continue;
            }
            if (this.locale === 'en' || !target.isConnected) continue;
            if (m.type === 'characterData') {
              if (originalTextMap.get(target)?.rendered !== target.nodeValue) this.processTextNode(target);
            } else if (TRANSLATABLE_ATTRS.includes(m.attributeName)) {
              const own = originalAttrMap.get(target)?.[m.attributeName];
              if (own?.rendered !== target.getAttribute(m.attributeName)) this.processAttributes(target);
            } else {
              if (shouldSkipElement(target)) this.restoreSubtree(target);
              else added.push(target);
            }
          }
          if (added.length > 0) this.scheduleWalk(added);
        });
        this.observer.observe(document, {
          childList: true, subtree: true, characterData: true, attributes: true,
          attributeFilter: [...TRANSLATABLE_ATTRS, 'contenteditable', 'data-agy-zh-ignore', 'translate'],
        });
      },
    };

    window[GLOBAL_KEY] = state;
    state.applyAll();
    state.startObserver();
    state.syncCustomCss();
    state.syncTheme();
    state.syncBgMedia();
    state.syncEffects();
    state.syncPixelOffice();
    state.syncDock();
    return { updated: false, count: state.translatedCount };
  }

  return createOrUpdateState(payload || {});
})
