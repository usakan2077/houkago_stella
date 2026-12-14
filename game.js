/**
 * game.js - ビジュアルノベルエンジン
 * 放課後のステラ
 */

class VNEngine {

  get _gameActive() { return !!this._gameActiveValue; }
  set _gameActive(value) {
    this.playHistory?.setRunning(value);
    this._gameActiveValue = !!value;
  }

  constructor() {
    this._debug      = VN_CONFIG.settings?.debug || false;
    this.parser      = new ScriptParser();
    this.labels      = {};           // { labelName: [cmd, ...] }
    this.scenarioTexts = {};
    this.currentLabel= 'start';
    this.currentIndex= 0;
    this._lastAnalyticsCheckpoint = '';
    this._isTouchDevice = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
    this._longPressTimer = null;
    this._longPressTriggered = false;
    this._resizeRaf = null;
    this.currentLanguage = this._normalizeLanguage(
      globalThis.StellaMedia?.initialLanguage() || localStorage.getItem('vn_language') || globalThis.StellaI18n?.browserLanguage() || VN_CONFIG.i18n?.defaultLanguage || 'ja'
    );

    // 入力待ち / モード
    this.waitingForInput = false;
    this.skipMode        = false;
    this.autoMode        = false;

    // タイマー
    this.typewriterTimer = null;
    this.autoTimer          = null;
    this.skipTimer          = null;
    this._waitTimer         = null;   // @wait コマンドの setTimeout 参照
    this._stillHideWaitTimer = null;  // @still_hide の最低表示時間待機タイマー
    this._stillLockUntil    = 0;      // スチル表示後の最低表示ロック解除時刻
    this._advanceToken      = 0;      // 古い非同期進行コールバックの無効化用

    // 現在表示中のテキスト
    this.currentText = '';

    // テキストログ
    this.textLog = [];

    // ゲームフラグ
    this.flags = {};

    // BGM
    this.bgmAudio    = null;
    this.currentBGM  = '';
    this.currentBGMLoop = true;
    this._bgmFadeTimer = null;
    this._inputLocked = false;
    this._skipLocked  = false;

    // SE（再生中のAudioを追跡して停止できるようにする）
    this.seAudios = [];

    // 現在の背景キー
    this.currentBG = '';

    // 現在表示中のスチル
    this.currentStill = null;
    this._hideStillTimer = null;
    this._creditsAnimEnd = null;
    this._creditsTimers = [];
    this._creditsSession = null;
    this._creditsMemoryIndex = 0;
    this._endingIntroTimer = null;
    this._endingIntroSession = null;

    // UI非表示モード
    this._uiHidden = false;

    // Canvasエフェクトレイヤー (ゲーム中)
    this.fx = new EffectsCanvas('canvas-effects');

    // トランジションCanvas
    this.tx = new TransitionCanvas('transition-canvas');

    // タイトル画面Canvasエフェクト (星瞬き・雲流れ)
    this.titleFx = new TitleEffectsCanvas();

    // キャラ状態: { left/center/right: { charKey, expr } | null }
    this.charState = { left: null, center: null, right: null };

    // 閲覧済みスチル (CG ギャラリー用)
    this.seenStills = new Set(
      JSON.parse(localStorage.getItem('vn_seen_stills') || '[]')
    );
    this.goodEndEpilogueStills = {
      sakura: 'sakura_epilogue',
      kotoha: 'kotoha_epilogue',
      mahiru: 'mahiru_epilogue',
    };
    this.seenGoodEnds = new Set(
      JSON.parse(localStorage.getItem('vn_seen_good_ends') || '[]')
    );

    // 既読行（既読スキップ用）。キー＝シナリオ行の生テキスト（$key 等）
    this.readLines = new Set(
      JSON.parse(localStorage.getItem('vn_read_lines') || '[]')
    );
    // Default to read-only skip; preserve an explicitly saved all-text setting.
    this._skipReadOnly = localStorage.getItem('vn_skip_read_only') !== 'false';
    this._curLineKey = null;
    this._readPersistTimer = null;

    // オート速度設定の復元
    const savedDelay = localStorage.getItem('vn_auto_delay');
    if (savedDelay) VN_CONFIG.settings.autoDelay = parseInt(savedDelay, 10);

    // 文字表示速度の復元
    const savedTypeSpeed = localStorage.getItem('vn_type_speed');
    if (savedTypeSpeed !== null) VN_CONFIG.settings.typeSpeed = parseInt(savedTypeSpeed, 10);

    // BGM/SE音量の復元
    const savedBgm = localStorage.getItem('vn_bgm_volume');
    if (savedBgm !== null) VN_CONFIG.settings.bgmVolume = parseFloat(savedBgm);
    const savedSe = localStorage.getItem('vn_se_volume');
    if (savedSe !== null) VN_CONFIG.settings.seVolume = parseFloat(savedSe);
    const savedVoice = localStorage.getItem('vn_voice_volume');
    const voiceVolume = savedVoice === null ? VN_CONFIG.settings.voiceVolume : Number(savedVoice);
    this.voice = new VNVoicePlayer(VN_CONFIG.voice);
    this.voice.setVolume(voiceVolume);
    VN_CONFIG.settings.voiceVolume = this.voice.volume;
    this._dialogVoicePromise = Promise.resolve(false);
    this._dialogVoiceId = null;
    this.voice.onStateChange = () => this._updateVoiceIndicator();
    this._autoScheduleToken = 0;

    // 文字サイズの復元
    const savedFontSize = localStorage.getItem('vn_font_size');
    if (savedFontSize) document.documentElement.style.setProperty('--vn-font-size', savedFontSize + 'px');

    // ウィンドウカラーパレットの復元
    const savedPalette = localStorage.getItem('vn_window_palette');
    if (savedPalette) this._applyWindowPalette(savedPalette);

    const savedWindowOpacity = localStorage.getItem('vn_window_opacity');
    this._setWindowOpacity(savedWindowOpacity === null ? VN_CONFIG.settings.windowOpacity : savedWindowOpacity);

    // ページ離脱ロック（ゲームプレイ中のみ有効）
    this._gameActive = false;
    this.playHistory = new VNPlayHistory({ priorProgress: this.readLines.size > 0 || this.seenGoodEnds.size > 0 || this.seenStills.size > 0
      || !!localStorage.getItem('vn_bonus_clear_receipt') || !!localStorage.getItem('vn_save_quick')
      || Array.from({ length: 10 }, (_, i) => localStorage.getItem(`vn_save_${i + 1}`)).some(Boolean) });
    window.addEventListener('beforeunload', (e) => {
      if (!this._gameActive) return;
      e.preventDefault();
    });

    // 連続セリフの2行表示用状態
    this._prevSpeaker   = null;
    this._dialogRow     = 1;
    this._line1Text     = '';
    this._line1Emphasis = null;

    // 2行表示モード: 'none' | 'dialogue' | 'all'
    this._chainMode = localStorage.getItem('vn_chain_mode') || 'dialogue';

    this._init();
  }

  // ============================================================
  //  初期化
  // ============================================================
  async _init() {
    this.assetLoader = new VNAssetLoader(VN_CONFIG);
    this._resolvedBGExt = this.assetLoader.backgrounds;
    this._resolvedStillExt = this.assetLoader.stills;
    document.documentElement.style.setProperty('--vn-title-bg', `url("${this._assetURL('assets/images/bg/title_bg.webp')}")`);
    document.documentElement.style.setProperty('--vn-title-end-bg', `url("${this._assetURL('assets/images/bg/title_end.webp')}")`);
    this.openingMovie = new OpeningMovie(this);
    this.bonus = new BonusScenario(this);
    this.soundMode = new SoundMode(this);
    this._bindEvents();
    this._preventMobileZoomGestures();
    this._resizeGame();
    this._initCursor();
    if (VN_CONFIG.settings.debug) this._initDebugPanel();
    this._tryLockLandscape();
    window.addEventListener('resize', () => this._scheduleResizeGame());
    window.addEventListener('orientationchange', () => setTimeout(() => this._scheduleResizeGame(), 300));
    const touchDevice = window.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches;
    if (window.visualViewport && !touchDevice) window.visualViewport.addEventListener('resize', () => this._scheduleResizeGame());
    this._applyStaticI18n();
    if (!await this._loadScenarioBundle()) return;
    await this.voice.loadManifest(this.currentLanguage, VN_CONFIG.voice?.manifests?.[this.currentLanguage]);
    await this._preloadAssets();
    this._scheduleShootingStars();
  }

  _normalizeLanguage(language) {
    language = globalThis.StellaI18n?.normalize(language) || language;
    const supported = VN_CONFIG.i18n?.supportedLanguages || ['ja'];
    return supported.includes(language) ? language : (VN_CONFIG.i18n?.defaultLanguage || 'ja');
  }

  _t(path) {
    const labels = VN_CONFIG.i18n?.labels || {};
    const current = labels[this.currentLanguage] || labels.ja || {};
    const fallback = labels[VN_CONFIG.i18n?.defaultLanguage || 'ja'] || labels.ja || {};
    const resolve = (obj) => path.split('.').reduce((acc, key) => acc && acc[key], obj);
    return this._localize(resolve(current) ?? resolve(fallback) ?? path);
  }

  _localize(text) {
    return globalThis.StellaI18n?.text(text, this.currentLanguage) ?? text;
  }

  _tf(path, vars = {}) {
    return String(this._t(path)).replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? '');
  }

  _getScenarioFiles() {
    const byLanguage = VN_CONFIG.scenarioFilesByLanguage || {};
    return byLanguage[this.currentLanguage] || VN_CONFIG.scenarioFiles || [];
  }

  _getScenarioTextFile(language = this.currentLanguage) {
    const files = VN_CONFIG.scenarioTextFiles || {};
    return files[language] || files[VN_CONFIG.i18n?.defaultLanguage || 'ja'] || null;
  }

  _getOpeningLines() {
    return ((VN_CONFIG.openingLinesByLanguage || {})[this.currentLanguage]
      || VN_CONFIG.openingLines
      || []).map(text => this._localize(text));
  }

  _getCharacterDisplayName(charKey) {
    if (!charKey) return '';
    const cfg = VN_CONFIG.characters[charKey];
    if (!cfg) {
      const speaker = VN_CONFIG.speakerNames?.[charKey];
      if (speaker) return this._localize(speaker[this.currentLanguage] || speaker.ja || charKey);
      return '';
    }
    if (this.currentLanguage === 'en' && cfg.nameEn) return cfg.nameEn;
    return this._localize(cfg.name || '');
  }

  _scrollDialogTextToBottom(targetEl = null) {
    const textEl = targetEl?.id === 'dialog-text'
      ? targetEl
      : targetEl?.closest?.('#dialog-text') || document.getElementById('dialog-text');
    if (!textEl) return;
    requestAnimationFrame(() => {
      textEl.scrollTop = textEl.scrollHeight;
    });
  }

  _applyStaticI18n() {
    document.documentElement.lang = this.currentLanguage;
    globalThis.StellaMedia?.apply(this.currentLanguage, {updateUrl: new URL(location.href).searchParams.has('lang')});
    document.title = this._t('loadingGameTitle');
    const setText = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    };

    setText('btn-newgame', this._t('titleNewGame'));
    setText('btn-continue', this._t('titleContinue'));
    setText('btn-gallery', this._t('titleGallery'));
    setText('btn-modal-close', this._t('close'));
    setText('btn-log-close', this._t('close'));
    setText('btn-gallery-close', this._t('close'));
    setText('btn-settings-close', this._t('close'));
    setText('btn-confirm-ok', this._t('yes'));
    setText('btn-confirm-no', this._t('no'));

    const logTitle = document.querySelector('#log-modal h2');
    if (logTitle) logTitle.textContent = this._t('textLog');
    document.querySelectorAll('[data-i18n]').forEach(el => {
      el.textContent = this._t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-html]').forEach(el => {
      el.innerHTML = this._t(el.dataset.i18nHtml);
    });

    document.querySelectorAll('[data-language]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.language === this.currentLanguage);
    });

    this._applyTitleLogo();
    this._applyTextLayoutMode();
    this._updateVoiceIndicator();
    this.soundMode?.localize();
    this.bonus?.refreshClearReceiptButton();
  }

  _getTitleLogoConfig() {
    const logos = VN_CONFIG.titleLogos || {};
    const defaultLanguage = VN_CONFIG.i18n?.defaultLanguage || 'ja';
    return logos[this.currentLanguage] || logos[defaultLanguage] || null;
  }

  _applyTitleLogo() {
    if (this.assetLoader && !this._startupImagesReady) return;
    const img = document.getElementById('title-logo-img');
    const logo = this._getTitleLogoConfig();
    if (!img || !logo) return;
    img.alt = logo.alt || '';

    const currentSrc = img.getAttribute('src');
    const targetSrc = this._assetURL(logo.src);
    if (currentSrc === targetSrc) {
      this._titleLogoApplied = true;
      return;
    }

    // 初回適用（インラインHTMLの初期srcと一致しない場合など）はフェードなしで即時切替
    if (!this._titleLogoApplied) {
      img.src = targetSrc;
      this._titleLogoApplied = true;
      return;
    }

    // 言語切替などによる差替え: 新画像をプリロード → フェードアウト → 差替え → フェードイン
    const preload = new Image();
    const restoreOpacity = () => { img.style.opacity = ''; };
    preload.onload = () => {
      let done = false;
      const swap = () => {
        if (done) return;
        done = true;
        img.removeEventListener('transitionend', swap);
        img.src = targetSrc;
        // 次フレームでフェードイン（src差替え直後は念のため1フレーム待つ）
        requestAnimationFrame(restoreOpacity);
      };
      img.addEventListener('transitionend', swap, { once: true });
      img.style.opacity = '0';
      // transitionend が来ないケースのフォールバック（CSSのtransitionより少し長め）
      setTimeout(swap, 380);
    };
    preload.onerror = () => {
      // プリロード失敗時は無理に演出せず即時切替
      restoreOpacity();
      img.src = targetSrc;
    };
    preload.src = targetSrc;
  }

  _getLocalizedConfigText(item, key = 'text') {
    if (!item) return '';
    if (this.currentLanguage === 'en' && item[`${key}En`]) return item[`${key}En`];
    return this._localize(item[key] || '');
  }

  _applyTextLayoutMode() {
    document.documentElement.classList.toggle('vn-chain-none', this._chainMode === 'none');
  }

  async _setLanguage(language, options = {}) {
    const next = this._normalizeLanguage(language);
    if (next === this.currentLanguage) {
      this._applyStaticI18n();
      return;
    }

    this._pauseForVoiceModal();
    this._stopTypewriter();
    this._advanceToken++;
    this.voice.reset();
    this.currentLanguage = next;
    localStorage.setItem('vn_language', next);
    this._applyStaticI18n();
    if (!await this._loadScenarioBundle()) return;

    if (typeof prepareStellaFonts === 'function') await prepareStellaFonts(this.scenarioTexts);
    await this.voice.loadManifest(next, VN_CONFIG.voice?.manifests?.[next]);

    if (options.returnToTitle && this._gameActive) {
      this._resetGameState();
      this._showTitleScreen();
    }
  }

  async _loadScenarioTexts() {
    const defaultLanguage = VN_CONFIG.i18n?.defaultLanguage || 'ja';
    const defaultFile = this._getScenarioTextFile(defaultLanguage);
    const currentFile = this._getScenarioTextFile(this.currentLanguage);

    const loadJson = async (file) => {
      if (!file) throw new Error('Scenario text file is not configured');
      const res = await fetch(this._scenarioRequestPath(file), { cache: 'no-store' });
      if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
      const data = await res.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)
        || !Object.entries(data).length
        || Object.entries(data).some(([key, value]) => !this._validScenarioText(key, value))) {
        throw new Error(`${file}: invalid scenario text data`);
      }
      return data;
    };

    const fallback = await loadJson(defaultFile);
    const current = currentFile === defaultFile ? fallback : await loadJson(currentFile);
    this.scenarioTexts = { ...fallback, ...current };
  }

  _scenarioRequestPath(file) {
    return `${file}${file.includes('?') ? '&' : '?'}v=${encodeURIComponent(VN_CONFIG.version)}`;
  }

  _validScenarioText(key, value) {
    return typeof value === 'string' && value.trim().length > 0
      && value.trim() !== key && value.trim() !== '$' + key
      && !/^\$?(?:chapter\d+|route_\w+|bad_end|bonus)\.[\w.]+$/.test(value.trim());
  }

  _commandTextReferences(cmd) {
    return [cmd.text, cmd.title, ...(cmd.options || []).map(option => option.text)]
      .filter(text => typeof text === 'string' && text.startsWith('$'));
  }

  _missingScenarioTexts() {
    const refs = Object.values(this.labels).flat().flatMap(cmd => this._commandTextReferences(cmd));
    refs.push(...Object.values(VN_CONFIG.endingCoda || {}).flat());
    return [...new Set(refs)].map(ref => ref.slice(1))
      .filter(key => !this._validScenarioText(key, this.scenarioTexts[key]));
  }

  async _loadScenarioBundle() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await this._loadScenarioTexts();
        await this._loadScenarios();
        const missing = this._missingScenarioTexts();
        if (missing.length) throw new Error(`Missing scenario texts (${missing.length}): ${missing.slice(0, 8).join(', ')}`);
        return true;
      } catch (error) {
        console.warn('[i18n] scenario load attempt failed:', error);
      }
    }
    this._showScenarioLoadError();
    return false;
  }

  _showScenarioLoadError() {
    this._inputLocked = true;
    this.voice?.stop();
    this._stopTypewriter();
    if (document.getElementById('scenario-load-error')) return;
    const modal = document.createElement('div');
    modal.id = 'scenario-load-error';
    modal.className = 'modal';
    modal.setAttribute('role', 'alertdialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'scenario-load-message');
    modal.style.zIndex = '9999';
    const panel = document.createElement('div');
    panel.className = 'modal-inner';
    const message = document.createElement('p');
    message.id = 'scenario-load-message';
    message.textContent = this._t('scenarioLoadError');
    const retry = document.createElement('button');
    retry.className = 'modal-close-btn';
    retry.textContent = this._t('reloadScenario');
    retry.onclick = () => window.location.reload();
    panel.append(message, retry);
    modal.appendChild(panel);
    document.getElementById('game-container').appendChild(modal);
    retry.focus();
  }

  _resolveScenarioText(text) {
    if (typeof text !== 'string' || !text.startsWith('$')) return text;
    const key = text.slice(1);
    if (!this._validScenarioText(key, this.scenarioTexts[key])) throw new Error(`Missing scenario text: ${key}`);
    return this.scenarioTexts[key];
  }

  // ============================================================
  //  アセットプリロード
  // ============================================================
  async _preloadAssets() {
    const bar    = document.getElementById('loading-bar-fill');
    const pctEl  = document.getElementById('loading-percent');
    const screen = document.getElementById('loading-screen');

    // Start cache registration alongside scenario loading; never wait forever
    // for a worker on hosting services that disallow it in their iframe.
    await Promise.race([stellaCacheReady, new Promise(resolve => setTimeout(resolve, 1500))]);
    this._startupImagesReady = true;
    this._applyTitleLogo();
    const firstScene = (this.labels[VN_CONFIG.startLabel] || []).find(cmd => cmd.cmd === 'scene');
    const tasks = [this.assetLoader.resolve('bg', VN_CONFIG.openingBG || 'title_bg', 10)];
    if (firstScene) tasks.push(this.assetLoader.command(firstScene, 10));

    // Fonts remain a startup requirement, unlike later scene images. On a
    // slow/failed connection the font loader pins stable system fonts.
    tasks.push(prepareStellaFonts(this.scenarioTexts));

    const total = tasks.length;
    let done = 0;
    const updateBar = () => {
      done++;
      const pct = Math.min(100, Math.round(done / total * 100));
      if (bar)   bar.style.width    = `${pct}%`;
      if (pctEl) pctEl.textContent  = `${pct}%`;
    };

    // フォント読み込み完了を待つ（FOUT防止）

    const okBtn = document.getElementById('btn-loading-ok');

    // ロード完了後にOKボタンを表示してクリックを待つ
    const loadDone = Promise.all(tasks.map(t => t.then(updateBar)));
    await loadDone;
    if (okBtn) okBtn.style.visibility = '';
    await new Promise(resolve => {
      const start = () => {
        if (screen) screen.classList.add('hidden');
        this.assetLoader.lookAhead(this.labels, VN_CONFIG.startLabel, 0, this.charState);
        // Keep play() inside the gesture so mobile browsers allow OP audio.
        this.openingMovie.play();
        resolve();
      };
      if (okBtn) okBtn.addEventListener('click', start, { once: true });
      else start();
    });
  }

  _assetURL(source) {
    return typeof stellaAssetURL === 'function' ? stellaAssetURL(source) : source;
  }

  /** スマホ横向きロック（可能な場合）*/
  _tryLockLandscape() {
    // Screen Orientation API でロックを試みる（Android Chrome + fullscreen 時に有効）
    if (screen.orientation && screen.orientation.lock) {
      screen.orientation.lock('landscape').catch(() => {
        // ロック不可（iOS等）の場合は CSS の @media portrait オーバーレイで対応
      });
    }
  }

  _scheduleResizeGame() {
    if (this._resizeRaf) return;
    this._resizeRaf = requestAnimationFrame(() => {
      this._resizeRaf = null;
      this._resizeGame();
    });
  }

  /** GA4イベント送信 */
  _trackEvent(name, params = {}) {
    if (!VN_CONFIG.analytics?.enabled || typeof window.gtag !== 'function') return;
    window.gtag('event', name, {
      game_title: 'houkago_stella',
      language: this.currentLanguage,
      ...params,
    });
  }

  _getAnalyticsStage(label = this.currentLabel) {
    if (!label) return 'unknown';
    if (label === 'start' || label.startsWith('chapter1_')) return 'chapter1';
    if (label.startsWith('chapter2_')) return 'chapter2';
    if (label.startsWith('chapter3_')) return 'chapter3';
    if (label.startsWith('chapter4_')) return 'chapter4';
    if (label.startsWith('chapter5_')) return 'chapter5';
    if (label.startsWith('chapter6_')) return 'chapter6';
    if (label.startsWith('chapter7_')) return 'chapter7';
    if (label.startsWith('chapter8_')) return 'chapter8';
    if (label.startsWith('sakura_')) return 'route_sakura';
    if (label.startsWith('kotoha_')) return 'route_kotoha';
    if (label.startsWith('mahiru_')) return 'route_mahiru';
    if (label.startsWith('bad_end_')) return 'bad_end';
    return 'other';
  }

  _trackProgress(reason = 'checkpoint') {
    const label = this.currentLabel || 'unknown';
    const index = Math.max(0, Number(this.currentIndex) || 0);
    const checkpoint = `${reason}:${label}:${index}`;
    if (checkpoint === this._lastAnalyticsCheckpoint) return;
    this._lastAnalyticsCheckpoint = checkpoint;
    this._trackEvent('vn_progress', {
      progress_reason: reason,
      scenario_stage: this._getAnalyticsStage(label),
      scenario_label: label,
      command_index: index,
    });
  }

  /** ゲームコンテナをウィンドウサイズに合わせてスケール */
  _resizeGame() {
    const container = document.getElementById('game-container');
    if (!container) return;
    // visualViewport はピンチズーム中に激しく変動するため、固定ゲーム画面の基準には layout viewport を使う。
    const W  = window.innerWidth  || document.documentElement.clientWidth  || 1280;
    const H  = window.innerHeight || document.documentElement.clientHeight || 720;
    const scaleX = W / 1280;
    const scaleY = H / 720;
    const scale = Math.max(0.1, Math.min(scaleX, scaleY));
    if (!Number.isFinite(scale)) return;
    container.style.setProperty('--game-scale', scale);
    container.style.transform       = `translate(-50%, -50%) scale(${scale})`;
    container.style.transformOrigin = 'center center';
  }

  _preventMobileZoomGestures() {
    const touchDevice = window.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches;
    if (!touchDevice) return;

    const prevent = (e) => e.preventDefault();
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(type => {
      document.addEventListener(type, prevent, { passive: false });
    });

    document.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches.length > 1) e.preventDefault();
    }, { passive: false });

    let lastTouchEnd = 0;
    document.addEventListener('touchend', (e) => {
      const now = Date.now();
      if (now - lastTouchEnd < 320) e.preventDefault();
      lastTouchEnd = now;
    }, { passive: false });
  }

  /** シナリオ .md ファイルを順番に読み込む */
  async _loadScenarios() {
    this.labels = {};
    for (const file of this._getScenarioFiles()) {
      try {
        const res = await fetch(this._scenarioRequestPath(file), { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text   = await res.text();
        const parsed = this.parser.parse(text);
        Object.assign(this.labels, parsed);
        if (this._debug) console.log(`[Engine] Loaded: ${file}`, Object.keys(parsed));
      } catch (e) {
        if (this._debug) console.error(`[Engine] Failed to load ${file}:`, e);
        throw e;
      }
    }
    this.bonus?.install();
  }

  _showLoadError(file) {
    const el = document.createElement('div');
    el.style.cssText = [
      'position:fixed;top:0;left:0;right:0;',
      'background:#7a0020;color:#fff;padding:12px;',
      'text-align:center;z-index:9999;font-size:14px;',
    ].join('');
    el.textContent = this._tf('loadError', { file });
    document.body.appendChild(el);
  }

  // ============================================================
  //  イベントバインド
  // ============================================================
  _bindEvents() {
    // Resume Web Audio inside a real user gesture (including touch browsers).
    const unlockVoice = () => { void this.voice.unlock(); };
    document.addEventListener('pointerdown', unlockVoice, { capture: true });
    document.addEventListener('keydown', unlockVoice, { capture: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this._pauseForVoiceModal();
    });
    window.addEventListener('pagehide', () => this.voice.reset());
    const on = (id, ev, fn) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener(ev, fn);
    };

    // タイトル
    on('btn-newgame',  'click', () => this._startNewGame());
    on('btn-continue', 'click', () => this._openSaveLoad('load'));
    on('btn-gallery',  'click', () => this._openGallery());
    on('btn-title-settings', 'click', () => this._openSettings());
    document.querySelectorAll('#title-language-switch [data-language]').forEach(btn => {
      btn.addEventListener('click', () => this._setLanguage(btn.dataset.language));
    });
    if (VN_CONFIG.settings.debug) {
      on('btn-debug', 'click', () => this._openDebugMenu());
    } else {
      const dbgBtn = document.getElementById('btn-debug');
      if (dbgBtn) dbgBtn.style.display = 'none';
    }

    // ゲームメニュー
    on('btn-save',     'click', () => this._openSaveLoad('save'));
    on('btn-load',     'click', () => this._openSaveLoad('load'));
    on('btn-quick-save', 'click', () => this._quickSave());
    on('btn-quick-load', 'click', () => this._quickLoad());
    on('btn-log',      'click', () => this._openLog());
    on('btn-skip',     'click', () => this._toggleSkip());
    on('btn-auto',     'click', () => this._toggleAuto());
    on('btn-settings', 'click', () => this._openSettings());
    on('btn-to-title', 'click', () => this._returnToTitle());

    const menuBar = document.getElementById('menu-bar');
    const menuToggle = document.getElementById('btn-menu-toggle');
    if (menuBar && menuToggle) {
      menuToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        this._setGameMenuOpen(!menuBar.classList.contains('is-open'));
      });
      menuBar.addEventListener('click', (e) => {
        if (e.target.closest('.radial-item')) this._setGameMenuOpen(false);
        e.stopPropagation();
      });
      document.addEventListener('click', (e) => {
        if (!menuBar.classList.contains('is-open')) return;
        if (!menuBar.contains(e.target)) this._setGameMenuOpen(false);
      });
    }

    // テキスト進行 (テキストエリアクリック)
    const textArea = document.getElementById('text-area');
    if (textArea) {
      textArea.addEventListener('click', (e) => {
        if (e.target.closest('button, #window-top')) return;
        if (document.getElementById('menu-bar')?.classList.contains('is-open')) {
          this._setGameMenuOpen(false);
          return;
        }
        this._onAdvance();
      });
    }

    // ゲーム画面背景クリック (テキストボックス外)
    const gameScreen = document.getElementById('game-screen');
    if (gameScreen) {
      gameScreen.addEventListener('click', (e) => {
        if (this._longPressTriggered) return;
        // UI非表示中は再表示して終了
        if (this._uiHidden) { this._showUI(); return; }
        if (document.getElementById('menu-bar')?.classList.contains('is-open')) {
          this._setGameMenuOpen(false);
          return;
        }
        const ignore = '#text-area, #choices-overlay, #menu-bar, .modal, #ending-screen';
        if (!e.target.closest(ignore)) this._onAdvance();
      });

      // 右クリック → UI切り替え / モーダルを閉じる
      gameScreen.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        const titleScreen = document.getElementById('title-screen');
        if (titleScreen && !titleScreen.classList.contains('hidden')) return;
        this._uiHidden ? this._showUI() : this._hideUI();
      });

      const cancelLongPress = () => {
        if (this._longPressTimer) {
          clearTimeout(this._longPressTimer);
          this._longPressTimer = null;
        }
      };

      gameScreen.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;

        const titleScreen = document.getElementById('title-screen');
        if (titleScreen && !titleScreen.classList.contains('hidden')) return;

        this._longPressTriggered = false;
        const touch = e.touches[0];
        this._spawnTouchParticles(touch.clientX, touch.clientY);
        cancelLongPress();
        this._longPressTimer = setTimeout(() => {
          this._longPressTriggered = true;
          this._uiHidden ? this._showUI() : this._hideUI();
        }, 300);
      }, { passive: true });

      gameScreen.addEventListener('touchend', () => {
        cancelLongPress();
        if (this._longPressTriggered) {
          setTimeout(() => { this._longPressTriggered = false; }, 350);
        }
      }, { passive: true });
      gameScreen.addEventListener('touchcancel', () => {
        cancelLongPress();
        this._longPressTriggered = false;
      }, { passive: true });
      gameScreen.addEventListener('touchmove', () => {
        cancelLongPress();
      }, { passive: true });
    }

    // キーボード
    document.addEventListener('keydown', (e) => {
      const hasModal  = document.querySelector('.modal:not(.hidden)');
      const hasChoice = !document.getElementById('choices-overlay').classList.contains('hidden');
      const hasEnding = !document.getElementById('ending-screen').classList.contains('hidden');
      const menuOpen = document.getElementById('menu-bar')?.classList.contains('is-open');

      if (e.code === 'Escape' && menuOpen) {
        e.preventDefault();
        this._setGameMenuOpen(false);
        return;
      }

      if (menuOpen && !['F5', 'F6', 'F7', 'F8'].includes(e.code)) {
        e.preventDefault();
        return;
      }

      // プロローグやタイトルなど本編外では、本編用ショートカットを動かさない。
      if (!this._gameActive) return;

      // F5/F7はモーダルが出ていなければ選択肢中・エンディング中でも有効
      if (['F5', 'F6', 'F7', 'F8'].includes(e.code)) {
        if (hasModal) return;
        e.preventDefault();
        this._setGameMenuOpen(false);
        if (e.code === 'F5') this._openSaveLoad('save');
        else if (e.code === 'F6') this._quickSave();
        else if (e.code === 'F7') this._openSaveLoad('load');
        else this._quickLoad();
        return;
      }

      // それ以外はモーダル / 選択肢 / エンディング中は無視
      if (hasModal || hasChoice || hasEnding) return;

      switch (e.code) {
        case 'Space': case 'Enter': case 'ArrowRight':
          this._onAdvance(); break;
        case 'KeyS': this._toggleSkip(); break;
        case 'KeyA': this._toggleAuto(); break;
      }
    });

    // マウスホイール上スクロール → ログ表示
    if (gameScreen) {
      gameScreen.addEventListener('wheel', (e) => {
        if (e.deltaY >= 0) return;
        const hasModal = document.querySelector('.modal:not(.hidden)');
        if (hasModal) return;
        const titleScreen = document.getElementById('title-screen');
        if (titleScreen && !titleScreen.classList.contains('hidden')) return;
        const creditsScreen = document.getElementById('credits-screen');
        if (creditsScreen && !creditsScreen.classList.contains('hidden')) return;
        e.preventDefault();
        this._openLog();
      }, { passive: false });
    }

    // モーダルクローズ
    on('btn-modal-close',    'click', () => this._closeVoiceModal('save-load-modal'));
    on('btn-log-close',      'click', () => this._closeVoiceLog());
    on('btn-gallery-close',  'click', () => this._closeVoiceModal('gallery-modal'));
    on('btn-settings-close', 'click', () => this._closeVoiceModal('settings-modal'));
    on('btn-reset-progress', 'click', () => this._showConfirm(this._t('settings.resetConfirm'), () => this._resetProgress()));
    on('btn-ending-title',  'click', () => this._returnFromEndingToTitle());
    on('btn-next-chapter',  'click', () => this._continueToNextChapter());
    on('btn-credits-skip',  'click', () => this._skipCredits());

    // モーダル外クリック / 右クリックで閉じる
    document.querySelectorAll('.modal').forEach(modal => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          if (modal.id === 'log-modal') this._closeVoiceLog();
          else this._closeVoiceModal(modal.id);
        }
      });
      modal.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (modal.id === 'log-modal') this._closeVoiceLog();
        else this._closeVoiceModal(modal.id);
      });
    });

    // ボタンクリック音 (選択肢ボタン含む全ボタンを一括カバー)
    document.getElementById('game-container').addEventListener('click', (e) => {
      const button = e.target.closest('button');
      if (button && button.id !== 'btn-loading-ok' && VN_CONFIG.clickSE) {
        this._playSE(VN_CONFIG.clickSE);
      }
    });
  }

  // ============================================================
  //  タイトル / ゲーム開始
  // ============================================================
  _showTitleScreen() {
    this.voice.reset();
    this.openingMovie?.resetIdle();
    this._gameActive = false;
    this._applyStaticI18n();
    const titleScreen = document.getElementById('title-screen');
    const verEl = document.getElementById('title-version');
    if (verEl && VN_CONFIG.version) verEl.textContent = 'ver ' + VN_CONFIG.version;
    this._renderTitleUpdates();
    titleScreen.classList.toggle('all-good-ends-cleared', this._hasAllGoodEndsSeen());
    this.soundMode.refreshUnlock();
    titleScreen.classList.remove('hidden');
    document.getElementById('game-screen').classList.add('hidden');
    this._startTitleBGM();
    this._playTitleLogoAnim();
    this.titleFx.start();
  }

  _renderTitleUpdates() {
    const details = document.getElementById('title-updates');
    const entries = document.getElementById('title-update-entries');
    const summary = document.getElementById('title-version');
    if (!details || !entries || !summary) return;
    details.open = false;
    summary.setAttribute('aria-label', `${summary.textContent}: ${this._t('openUpdateHistory')}`);
    entries.replaceChildren();
    for (const release of VN_CONFIG.releaseNotes || []) {
      const heading = document.createElement('h3');
      heading.textContent = `ver ${release.version}${release.date ? ' / ' + release.date : ''}`;
      const list = document.createElement('ul');
      for (const note of release[this.currentLanguage] || release.ja || []) {
        const item = document.createElement('li');
        item.textContent = this._localize(note);
        list.appendChild(item);
      }
      entries.append(heading, list);
    }
    details.onkeydown = event => {
      if (event.key === 'Escape') { details.open = false; summary.focus(); }
    };
  }

  _hasAllGoodEndsSeen() {
    const routes = Object.keys(this.goodEndEpilogueStills);
    return routes.every(route =>
      this.seenGoodEnds.has(route) || this.seenStills.has(this.goodEndEpilogueStills[route])
    );
  }

  _markLineRead(key) {
    if (!key || this.readLines.has(key)) return;
    this.readLines.add(key);
    // 連打/スキップ中の頻繁な書き込みを避けるためデバウンス保存
    if (this._readPersistTimer) clearTimeout(this._readPersistTimer);
    this._readPersistTimer = setTimeout(() => {
      this._readPersistTimer = null;
      localStorage.setItem('vn_read_lines', JSON.stringify([...this.readLines]));
    }, 800);
  }

  _markGoodEndSeen(route) {
    if (!route || this.seenGoodEnds.has(route)) return;
    this.seenGoodEnds.add(route);
    localStorage.setItem('vn_seen_good_ends', JSON.stringify([...this.seenGoodEnds]));
  }

  _getGoodEndRouteFromEnding(title) {
    if (!/Good End/.test(title || '')) return null;
    return Object.entries(this.goodEndEpilogueStills)
      .find(([, stillKey]) => stillKey === this.currentStill)?.[0] || null;
  }

  _playTitleLogoAnim() {
    const wrapper = document.getElementById('title-logo-wrapper');
    if (!wrapper) return;

    // アニメをリセット
    wrapper.classList.remove('logo-entering');

    // 2フレーム待って確実にリセット状態を描画してからアニメ開始
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        wrapper.classList.add('logo-entering');
      });
    });
  }

  _startTitleBGM() {
    if (!VN_CONFIG.titleBGM) return;
    this._playBGM(VN_CONFIG.titleBGM);
  }

  _startNewGame() {
    document.getElementById('title-screen').classList.add('hidden');
    this.titleFx.stop();
    this._stopBGM();
    if (VN_CONFIG.introVideo) {
      this._playIntroVideo();
    } else if (this._getOpeningLines().length > 0) {
      this._playOpeningMonologue();
    } else {
      this._beginGame();
    }
  }

  _playOpeningMonologue() {
    const screen = document.getElementById('opening-screen');
    const textEl  = document.getElementById('opening-text');
    const bgEl    = document.getElementById('opening-bg');
    const arrow   = document.getElementById('opening-arrow');

    // 背景: openingBG キーで参照、画像ファイルがあれば上書き
    const bgKey = VN_CONFIG.openingBG || 'title_bg';
    const gradient = VN_CONFIG.backgrounds[bgKey];
    if (gradient) bgEl.style.background = gradient;
    const resolvedExt = this._resolvedBGExt && this._resolvedBGExt[bgKey];
    if (resolvedExt) {
      bgEl.style.background         = '';
      bgEl.style.backgroundImage    = `url("${this._assetURL(`assets/images/bg/${bgKey}${resolvedExt}`)}")`;
      bgEl.style.backgroundSize     = 'cover';
      bgEl.style.backgroundPosition = 'center';
    }

    // 表示初期化
    textEl.style.opacity = '0';
    textEl.innerHTML = '';
    if (arrow) arrow.style.visibility = 'hidden';
    screen.classList.remove('hidden', 'fade-out');

    // BGM
    if (VN_CONFIG.openingBGM) this._playBGM(VN_CONFIG.openingBGM);

    const lines = [...this._getOpeningLines()];
    let idx      = 0;
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      screen.removeEventListener('click', onAdvance);
      document.removeEventListener('keydown', onKey);
      if (arrow) arrow.style.visibility = 'hidden';
      screen.classList.add('fade-out');
      setTimeout(() => {
        screen.classList.add('hidden');
        screen.classList.remove('fade-out');
        textEl.innerHTML = '';
        textEl.style.opacity = '0';
        this._stopBGM();
        this._beginGame();
      }, 800);
    };

    let transTimer = null;

    const showLine = () => {
      if (finished) return;
      if (idx >= lines.length) { finish(); return; }
      if (arrow) arrow.style.visibility = 'hidden';
      // 前のタイマーをキャンセルし、transitionを切って即クリア
      if (transTimer) clearTimeout(transTimer);
      textEl.style.transition = 'none';
      textEl.style.opacity = '0';
      textEl.innerHTML = '';
      // 次フレームでtransitionを戻して表示
      transTimer = setTimeout(() => {
        if (finished) return;
        textEl.innerHTML = lines[idx++];
        textEl.style.transition = 'opacity 0.45s ease';
        textEl.style.opacity = '1';
        setTimeout(() => {
          if (!finished && arrow) arrow.style.visibility = 'visible';
        }, 500);
      }, 50);
    };

    const onAdvance = () => showLine();
    const onKey = (e) => {
      if (e.code === 'Escape') finish();
      else if (e.code === 'Space' || e.code === 'Enter') showLine();
    };

    screen.addEventListener('click', onAdvance);
    document.addEventListener('keydown', onKey);

    // 最初の行は自動で表示
    setTimeout(showLine, 700);
  }

  _playIntroVideo() {
    const screen = document.getElementById('intro-video-screen');
    const video  = document.getElementById('intro-video');

    video.src = this._assetURL(VN_CONFIG.introVideo);
    video.currentTime = 0;
    screen.classList.remove('hidden', 'fade-out');

    const finish = () => {
      video.pause();
      screen.removeEventListener('click', onSkip);
      document.removeEventListener('keydown', onKeySkip);
      screen.classList.add('fade-out');
      setTimeout(() => {
        screen.classList.add('hidden');
        screen.classList.remove('fade-out');
        if (this._getOpeningLines().length > 0) {
          this._playOpeningMonologue();
        } else {
          this._beginGame();
        }
      }, 800);
    };

    const onSkip = () => finish();
    const onKeySkip = (e) => {
      if (e.code === 'Space' || e.code === 'Enter' || e.code === 'Escape') finish();
    };

    video.onended = finish;
    screen.addEventListener('click', onSkip, { once: true });
    document.addEventListener('keydown', onKeySkip);

    video.play().catch(() => finish()); // 再生不可時はそのままゲームへ
  }

  _beginGame() {
    this.tx.prepareChapterBackground?.();
    this._gameActive = true;
    document.getElementById('game-screen').classList.remove('hidden');
    this._resetGameState();
    this._gotoLabel(VN_CONFIG.startLabel);
  }

  _setWindowColor(target) {
    const COLORS = {
      sakura: {
        textBox:  'rgba(52, 6, 24, 0.88)',
        nameBox:  'rgba(62, 8, 30, 0.92)',
        shadow:   '0 0 36px 0 rgba(255, 100, 150, 0.30) inset, 0 0 3px 1px rgba(255, 100, 150, 0.14)',
      },
      kotoha: {
        textBox:  'rgba(6, 14, 58, 0.88)',
        nameBox:  'rgba(7, 18, 70, 0.92)',
        shadow:   '0 0 36px 0 rgba(100, 150, 255, 0.30) inset, 0 0 3px 1px rgba(100, 150, 255, 0.14)',
      },
      mahiru: {
        textBox:  'rgba(4, 42, 22, 0.88)',
        nameBox:  'rgba(5, 52, 28, 0.92)',
        shadow:   '0 0 36px 0 rgba(80, 220, 140, 0.28) inset, 0 0 3px 1px rgba(80, 220, 140, 0.13)',
      },
      reset: {
        textBox:  (this._paletteReset || {}).textBox || 'rgba(8, 3, 20, 0.8)',
        nameBox:  (this._paletteReset || {}).nameBox || 'rgba(12, 4, 24, 0.8)',
        shadow:   '',
      },
    };
    const c = COLORS[target] || COLORS.reset;
    const textBox = document.getElementById('text-box');
    const nameBox = document.getElementById('char-name-box');
    if (textBox) {
      textBox.style.background = c.textBox.replace(/,[\s\d.]+\)$/, ', var(--vn-window-opacity, .5))');
      textBox.style.boxShadow = c.shadow.replace(/rgba\(([^)]+),\s*([\d.]+)\)/g,
        (_, rgb, alpha) => `rgba(${rgb}, ${Math.min(1, Number(alpha) * (this._windowOpacity ?? .5) / .8)})`);
    }
    if (nameBox) nameBox.style.background = c.nameBox.replace(/,[\s\d.]+\)$/, ', var(--vn-window-opacity, .5))');
    const preview = document.getElementById('window-opacity-sample');
    if (preview && textBox) {
      preview.style.background = textBox.style.background;
      preview.style.boxShadow = textBox.style.boxShadow;
    }
    this.windowColor = target;
  }

  _setWindowOpacity(value) {
    const parsed = value === '' || value == null ? NaN : Number(value);
    this._windowOpacity = Number.isFinite(parsed) ? Math.max(0, Math.min(1, parsed)) : .5;
    VN_CONFIG.settings.windowOpacity = this._windowOpacity;
    document.documentElement.style.setProperty('--vn-window-opacity', String(this._windowOpacity));
    this._setWindowColor(this.windowColor || 'reset');
  }

  _resetGameState() {
    this.bonus?.reset();
    this.soundMode?.close({ resume: false });
    this.tx.cancel();
    this._backgroundSession = null;
    this._nextSceneInstant = false;
    this._nextSceneReveal = false;
    this._sceneEntryCover = null;
    this._backgroundMotion?.cancel();
    this._backgroundMotion = null;
    this.voice.reset();
    this._dialogVoiceId = null;
    this._updateVoiceIndicator();
    this._dialogVoicePromise = Promise.resolve(false);
    this._autoScheduleToken++;
    this._pendingModalAdvance = false;
    this.flags       = {};
    this.textLog     = [];
    this.charState   = { left: null, center: null, right: null };
    this.currentBG   = '';
    this.currentText = '';
    // 前回プレイの背景をDOMからクリア（残存背景が一瞬表示されるのを防ぐ）
    const bgEl = document.getElementById('background');
    if (bgEl) {
      bgEl.style.transition = '';
      bgEl.style.opacity = '';
      bgEl.style.backgroundImage = '';
      bgEl.style.background      = '';
    }
    this._stopTypewriter();
    this._clearAllChars('instant');
    this._hideStill('instant');
    this._clearEndingIntro();
    this.skipMode     = false;
    this.autoMode     = false;
    this._inputLocked = false;
    this._skipLocked  = false;
    document.getElementById('btn-skip').classList.remove('active');
    document.getElementById('btn-auto').classList.remove('active');
    document.getElementById('choices-overlay').classList.add('hidden');
    document.getElementById('credits-screen').classList.add('hidden');
    const endingEl = document.getElementById('ending-screen');
    endingEl.classList.add('hidden');
    endingEl.classList.remove('has-still', 'ending-exit');
    this._clearCreditsPresentation();
    document.getElementById('next-arrow').style.display = 'none';
    document.getElementById('dialog-text').textContent  = '';
    document.getElementById('char-name').textContent    = '';
    const nameBox = document.getElementById('char-name-box');
    nameBox.classList.add('no-speaker');
    nameBox.style.display = '';
    this._setGameMenuOpen(false);
    // UI非表示状態を解除（_displayEnding()がセットしたインラインスタイルも全クリア）
    this._uiHidden = false;
    ['text-area', 'menu-bar'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.style.visibility   = '';
      el.style.opacity      = '';
      el.style.transition   = '';
      el.style.pointerEvents = '';
    });
    this._prevSpeaker   = null;
    this._dialogRow     = 1;
    this._line1Text     = '';
    this._line1Emphasis = null;
    this._stopBGM();
    this._setWindowColor('reset');
  }

  // ============================================================
  //  シーン実行
  // ============================================================
  _gotoLabel(label) {
    if (!this.labels[label]) {
      if (this._debug) console.error(`[Engine] Label not found: "${label}"`);
      return;
    }
    this.voice.stop();
    this.voice.retainWindow([]);
    this._stopAllSE();
    this._stopTypewriter(); // 全タイマー（_stillHideWaitTimer含む）をキャンセル
    if (this.currentStill) this._hideStill('instant');
    this.currentLabel = label;
    this.currentIndex = 0;
    this._trackProgress('label_enter');
    this._executeNext();
  }

  _executeNext() {
    if (document.querySelector('.modal:not(.hidden)') && this._gameActive) {
      this._pendingModalAdvance = true;
      return;
    }
    this._pendingModalAdvance = false;
    this.voice.stop();
    this._dialogVoiceId = null;
    this._updateVoiceIndicator();
    this._advanceToken += 1;
    const cmds = this.labels[this.currentLabel];
    if (!cmds || this.currentIndex >= cmds.length) {
      // 選択肢表示中なら誤作動防止のため何もしない
      const choicesVisible = !document.getElementById('choices-overlay').classList.contains('hidden');
      if (choicesVisible) {
        if (this._debug) console.warn(`[Engine] _executeNext called at end of label "${this.currentLabel}" while choices are visible — ignoring`);
        return;
      }
      // ラベル末尾に達した → タイトルへ戻す（@endなし終端）
      if (this._debug) console.warn(`[Engine] Label "${this.currentLabel}" ran out of commands without @end/@jump — returning to title`);
      this._returnToTitle();
      return;
    }
    const cmd = cmds[this.currentIndex++];
    this.assetLoader?.lookAhead(this.labels, this.currentLabel, this.currentIndex, this.charState);
    const interval = VN_CONFIG.analytics?.progressCheckpointInterval || 0;
    if (interval > 0 && this.currentIndex % interval === 0) {
      this._trackProgress('checkpoint');
    }
    this._processCommand(cmd);
  }

  _continueIfAdvanceTokenMatches(token) {
    if (this._advanceToken !== token) return false;
    this._executeNext();
    return true;
  }

  _processCommand(cmd, assetReady = false) {
    if (!assetReady && this.assetLoader && ['scene', 'show', 'expr', 'still'].includes(cmd.cmd)) {
      const token = this._advanceToken;
      this.waitingForInput = false;
      this.assetLoader.command(cmd, 10, this.charState).then(() => {
        if (this._advanceToken === token) this._processCommand(cmd, true);
      });
      return;
    }
    if (this._commandTextReferences(cmd).some(ref => !this._validScenarioText(ref.slice(1), this.scenarioTexts[ref.slice(1)]))) {
      this._showScenarioLoadError();
      return;
    }
    switch (cmd.cmd) {

      case 'scene': {
        this._prevSpeaker = null;
        this._dialogRow   = 1;
        this.waitingForInput = false;
        const effect = this._nextSceneReveal ? 'reveal' : this._nextSceneInstant || this.skipMode ? 'instant' : cmd.effect;
        this._nextSceneReveal = false;
        this._nextSceneInstant = false;
        const reveal = this._sceneEntryCover;
        this._sceneEntryCover = null;
        const token = this._advanceToken;
        this._changeBackground(cmd.bg, effect, () => {
          if (!this._continueIfAdvanceTokenMatches(token)) return;
          if (reveal) reveal();
        });
        break;
      }

      case 'bgm':
        if (cmd.action === 'play') { this._stopAllSE(); this._playBGM(cmd.track, { loop: cmd.loop !== false }); }
        else this._stopBGM();
        this._executeNext();
        break;

      case 'se':
        if (cmd.action === 'stop') this._stopAllSE();
        else this._playSE(cmd.file, cmd.loop);
        this._executeNext();
        break;

      case 'show':
        this._showChar(cmd.char, cmd.pos, cmd.expr, cmd.effect);
        this._executeNext();
        break;

      case 'hide':
        this._hideChar(cmd.target, cmd.effect);
        this._executeNext();
        break;

      case 'hide_all':
        this._clearAllChars(cmd.effect);
        this._executeNext();
        break;

      case 'expr':
        this._changeExpr(cmd.char, cmd.expr);
        this._executeNext();
        break;

      case 'emote':
        if (!this.skipMode) this._emoteChar(cmd.target, cmd.name, cmd.strength);
        this._executeNext();
        break;

      case 'move':
        this._moveChar(cmd.char, cmd.pos, cmd.effect);
        this._executeNext();
        break;

      case 'still':
        this._showStill(cmd.image, cmd.effect);
        this._executeNext();
        break;

      case 'still_hide': {
        const remaining = this.skipMode ? 0 : this._stillLockUntil - Date.now();
        if (remaining > 0) {
          const token = this._advanceToken;
          // 最低表示時間が残っている → 解除まで待機（専用タイマーで管理）
          clearTimeout(this._stillHideWaitTimer);
          this._stillHideWaitTimer = setTimeout(() => {
            if (this._advanceToken !== token) return;
            this._stillHideWaitTimer = null;
            this._hideStill(cmd.effect);
            this._executeNext();
          }, remaining);
        } else {
          this._hideStill(cmd.effect);
          this._executeNext();
        }
        break;
      }

      case 'wait':
        if (this.skipMode) {
          this._executeNext();
        } else {
          const token = this._advanceToken;
          this._waitTimer = setTimeout(() => {
            if (this._advanceToken !== token) return;
            this._waitTimer = null;
            this._executeNext();
          }, cmd.ms);
        }
        break;

      case 'click_wait':
        this._stopTypewriter();
        this.waitingForInput = true;
        this.skipMode = false;
        this.autoMode = false;
        document.getElementById('btn-skip').classList.remove('active');
        document.getElementById('btn-auto').classList.remove('active');
        document.getElementById('next-arrow').style.display = 'block';
        break;

      case 'effect':
        this.fx.setEffect(cmd.type);
        this._executeNext();
        break;

      case 'bonus':
        this.bonus.run(cmd.action, cmd.args);
        break;

      case 'shake':
        this.fx.shake(cmd.strength, cmd.duration);
        this._executeNext();
        break;

      case 'flag':
        this.flags[cmd.name] = cmd.value;
        this._executeNext();
        break;

      case 'flag_add':
        this.flags[cmd.name] = (Number(this.flags[cmd.name]) || 0) + cmd.amount;
        this._debugUpdatePanel();
        this._executeNext();
        break;

      case 'flag_sub':
        this.flags[cmd.name] = (Number(this.flags[cmd.name]) || 0) - cmd.amount;
        this._debugUpdatePanel();
        this._executeNext();
        break;

      case 'flag_toggle':
        this.flags[cmd.name] = !this.flags[cmd.name];
        this._debugUpdatePanel();
        this._executeNext();
        break;

      case 'if': {
        const flagVal = this.flags[cmd.flag];
        const numFlag = Number(flagVal);
        const numVal  = Number(cmd.value);
        let   cond    = false;
        switch (cmd.op) {
          case '==': cond = String(flagVal) === String(cmd.value); break;
          case '!=': cond = String(flagVal) !== String(cmd.value); break;
          case '>=': cond = numFlag >= numVal; break;
          case '>':  cond = numFlag >  numVal; break;
          case '<=': cond = numFlag <= numVal; break;
          case '<':  cond = numFlag <  numVal; break;
          default:   if (this._debug) console.warn('[Engine] @if: 不明な演算子:', cmd.op);
        }
        if (cond) this._gotoLabel(cmd.to);
        else      this._executeNext();
        break;
      }

      case 'route_select': {
        // 数値フラグが最大のルートへジャンプ
        let bestLabel = cmd.fallback;
        let bestVal   = 0;
        for (const { flag, label } of cmd.routes) {
          const val = Number(this.flags[flag]) || 0;
          if (val > bestVal) { bestVal = val; bestLabel = label; }
        }
        if (this._debug) console.log(`[Engine] route_select → ${bestLabel} (best=${bestVal})`);
        this._gotoLabel(bestLabel || 'bad_end');
        break;
      }

      case 'jump':
        this._gotoLabel(cmd.to);
        break;

      case 'narrate':
        this._curLineKey = cmd.text;
        this._displayDialog(null, this._resolveScenarioText(cmd.text), cmd.emphasis);
        break;

      case 'say':
        this._curLineKey = cmd.text;
        this._displayDialog(cmd.char, this._resolveScenarioText(cmd.text));
        break;

      case 'choice':
        this._displayChoices(cmd.options);
        break;

      case 'credits':
        this._showCredits(cmd.bgm, cmd.profile);
        break;

      case 'ending_intro':
        this._startEndingIntro(cmd.track, cmd.profile, cmd.ms);
        break;

      case 'skip_lock':
        if (this.autoTimer) {
          clearTimeout(this.autoTimer);
          this.autoTimer = null;
        }
        if (this.skipTimer) {
          clearTimeout(this.skipTimer);
          this.skipTimer = null;
        }
        this.waitingForInput = false;
        document.getElementById('next-arrow').style.display = 'none';
        // スキップを無効化
        this.skipMode = false;
        document.getElementById('btn-skip').classList.remove('active');
        this._skipLocked = true;
        // AUTOを強制ON（ページ送りを自動化）
        if (!this.autoMode) {
          this.autoMode = true;
          document.getElementById('btn-auto').classList.add('active');
        }
        this._executeNext();
        break;

      case 'bgm_sync':
        this._bgmSync(cmd.seconds);
        return;

      case 'window_color':
        this._setWindowColor(cmd.target);
        this._executeNext();
        break;

      case 'end':
        this._displayEnding(this._resolveScenarioText(cmd.title), cmd.next);
        break;

      default:
        if (this._debug) console.warn('[Engine] Unknown command:', cmd);
        this._executeNext();
    }
  }

  // ============================================================
  //  背景
  // ============================================================
  _changeBackground(bgKey, effect = 'fade', onApplied = null) {
    const session = Symbol('background');
    this._backgroundSession = session;
    const isCurrent = () => this._backgroundSession === session;
    this._clearCharEmotes();
    this._stopAllSE();
    this._backgroundMotion?.cancel();
    this._backgroundMotion = null;
    this.currentBG = bgKey;
    const el = document.getElementById('background');
    const isFlashbackBG = /^elementary_/.test(bgKey);
    el.classList.toggle('flashback-bg', isFlashbackBG);
    document.getElementById('game-screen')?.classList.toggle('flashback-scene', isFlashbackBG);

    // 背景を適用してコールバックを呼ぶ
    const applyBG = (onReady) => {
      if (!isCurrent()) return;
      const gradient = VN_CONFIG.backgrounds[bgKey] || '#1a1a2e';
      const resolvedExt = this._resolvedBGExt && this._resolvedBGExt[bgKey];

      if (resolvedExt) {
        // プリロード済み: 即時適用（onload待ち不要）
        el.style.background         = '';
        el.style.backgroundImage    = `url("${this._assetURL(`assets/images/bg/${bgKey}${resolvedExt}`)}")`;
        el.style.backgroundSize     = 'cover';
        el.style.backgroundPosition = 'center';
        onReady();
      } else {
        // フォールバック: 拡張子を順に試す（プリロード前やconfig未登録の場合）
        const tryExts = [...new Set([VN_CONFIG.backgroundExtOverrides?.[bgKey], '.webp', '.png', '.jpg', '.jpeg'].filter(Boolean))];
        const tryNext = (i) => {
          if (!isCurrent()) return;
          if (i >= tryExts.length) {
            el.style.backgroundImage = '';
            el.style.background      = gradient;
            onReady();
            return;
          }
          const img = new Image();
          img.onload = () => {
            if (!isCurrent()) return;
            if (this._resolvedBGExt) this._resolvedBGExt[bgKey] = tryExts[i];
            el.style.background         = '';
            el.style.backgroundImage    = `url("${this._assetURL(`assets/images/bg/${bgKey}${tryExts[i]}`)}")`;
            el.style.backgroundSize     = 'cover';
            el.style.backgroundPosition = 'center';
            onReady();
          };
          img.onerror = () => tryNext(i + 1);
          img.src = this._assetURL(`assets/images/bg/${bgKey}${tryExts[i]}`);
        };
        tryNext(0);
      }
    };

    // A short forward push with footfall bobbing, confined to the background
    // so text and controls stay still. Each scene owns and cancels its motion.
    const startRush = () => {
      if (this.skipMode || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      this._backgroundMotion = el.animate([
        { transform: 'translate(0, 0) scale(1.025)', offset: 0 },
        { transform: 'translate(-0.25%, 0.55%) scale(1.045)', offset: 0.22 },
        { transform: 'translate(0.25%, -0.45%) scale(1.065)', offset: 0.46 },
        { transform: 'translate(-0.15%, 0.35%) scale(1.085)', offset: 0.70 },
        { transform: 'translate(0, 0) scale(1.105)', offset: 1 },
      ], { duration: 820, easing: 'linear', fill: 'forwards' });
    };

    const applied = () => { if (isCurrent() && onApplied) onApplied(); };
    if (effect === 'instant') {
      applyBG(applied);
    } else if (effect === 'reveal') {
      this.tx.coverBlack();
      applyBG(() => {
        applied();
        if (isCurrent()) this.tx.diamond(VN_CONFIG.settings.fadeTime, () => {}, null, { revealOnly: true });
      });
    } else if (effect === 'rush') {
      applyBG(() => { startRush(); applied(); });
    } else if (effect === 'fade') {
      this.tx.diamond(VN_CONFIG.settings.fadeTime, () => applyBG(applied), null);
    } else {
      applyBG(applied);
    }
  }

  // ============================================================
  //  キャラクター管理
  // ============================================================
  _showChar(charKey, pos, expr, effect = 'fade_in', reservedState = null) {
    const cfg = VN_CONFIG.characters[charKey];
    if (!cfg) {
      if (this._debug) console.warn(`[Engine] Unknown character: ${charKey}`);
      return;
    }
    const slot = document.getElementById(`char-${pos}`);
    if (!slot) return;

    if (reservedState && this.charState[pos] !== reservedState) return;
    const state = reservedState || { charKey, expr };
    this.charState[pos] = state;

    // スプライト構築
    const sprite = document.createElement('div');
    sprite.className         = 'char-sprite';
    sprite.dataset.charKey   = charKey;
    sprite._vnState = state;

    // キャラ画像はすべて PNG
    const imageSource = this._assetURL(cfg.images?.[expr] || `assets/images/chars/${charKey}/${expr}.png`);
    const imgEl = this.assetLoader?.borrowImage(imageSource) || new Image();
    imgEl.alt = cfg.name;
    // 立ち絵の表示倍率・接地オフセット（キャラ間のサイズ差を吸収）
    imgEl.style.transformOrigin = '50% 100%';
    imgEl.style.transform = `translateY(${cfg.offsetY || 0}px) scale(${cfg.scale || 1})`;
    let settled = false;
    const showSlot = () => {
      // Discard a sprite if skip, hide or another expression replaced it while decoding.
      if (settled || this.charState[pos] !== state) return;
      settled = true;
      if (!sprite.childNodes.length) sprite.appendChild(imgEl);
      if (typeof VNCharacterEmote !== 'undefined') VNCharacterEmote.clear(slot.querySelector?.('.char-sprite'));
      slot.innerHTML = '';
      slot.appendChild(sprite);
      const emote = state.pendingEmote;
      delete state.pendingEmote;
      if (emote && !this.skipMode && typeof VNCharacterEmote !== 'undefined') {
        VNCharacterEmote.play(sprite, emote.name, emote.strength);
      }
      // エフェクトで表示（decode完了後に行うことで空スプライトの表示を防ぐ）
      slot.className = 'character-slot';
      void slot.offsetWidth; // reflow
      slot.classList.add('visible');
      if (this._activeCharSpeaker != null) this._highlightChar(this._activeCharSpeaker);
      if (effect !== 'instant') {
        const animClass = {
          fade_in:         'anim-fade-in',
          slide_in_left:   'anim-slide-in-left',
          slide_in_right:  'anim-slide-in-right',
          pop_in:          'anim-pop-in',
        }[effect] || 'anim-fade-in';
        slot.classList.add(animClass);
        setTimeout(() => slot.classList.remove(animClass),
                   VN_CONFIG.settings.charFadeTime + 100);
      }
    };
    const showPlaceholder = () => {
      if (settled || this.charState[pos] !== state) return;
      const ph = document.createElement('div');
      ph.className = 'char-placeholder';
      ph.style.background = cfg.charColor || 'rgba(150,150,200,.7)';
      ph.innerHTML = `
        <div class="char-ph-icon">♡</div>
        <div class="char-ph-name">${cfg.name}</div>
        <div class="char-ph-expr">[${expr}]</div>
      `;
      sprite.appendChild(ph);
      showSlot();
    };
    imgEl.onerror = showPlaceholder;
    imgEl.onload = showSlot;
    if (imgEl.src !== imageSource) imgEl.src = imageSource;
    if (imgEl.complete && imgEl.naturalWidth > 0) showSlot();
    else if (imgEl.decode) imgEl.decode().then(showSlot).catch(() => {
      // A decode promise can abort while a valid image request is still loading.
      // Native load/error events remain the fallback; state identity still cancels stale requests.
      // Only the native error event establishes a failed download. A decode
      // rejection must not settle a placeholder before a late load event.
      if (imgEl.complete && imgEl.naturalWidth > 0) showSlot();
    });
  }

  _hideChar(target, effect = 'fade_out') {
    const positions = ['left', 'center', 'right'];
    if (positions.includes(target)) {
      this._doHideSlot(`char-${target}`, effect);
      this.charState[target] = null;
    } else {
      // Pending images and reserved moves must be canceled before they reach the DOM.
      for (const pos of positions) {
        if (this.charState[pos]?.charKey === target) {
          this._doHideSlot(`char-${pos}`, effect);
          this.charState[pos] = null;
          break;
        }
      }
    }
  }

  _doHideSlot(slotId, effect) {
    const slot = document.getElementById(slotId);
    if (typeof VNCharacterEmote !== 'undefined') VNCharacterEmote.clear(slot?.querySelector?.('.char-sprite'));
    if (!slot || !slot.classList.contains('visible')) return;

    if (effect === 'instant') {
      slot.innerHTML = '';
      slot.className = 'character-slot';
      return;
    }

    const animClass = {
      fade_out:          'anim-fade-out',
      slide_out_left:    'anim-slide-out-left',
      slide_out_right:   'anim-slide-out-right',
    }[effect] || 'anim-fade-out';

    slot.classList.add(animClass);
    setTimeout(() => {
      // タイムアウト発火前に別キャラが表示された場合はスキップ
      if (!slot.classList.contains(animClass)) return;
      slot.innerHTML  = '';
      slot.className  = 'character-slot';
    }, VN_CONFIG.settings.charFadeTime + 50);
  }

  _clearAllChars(effect = 'fade_out') {
    ['left', 'center', 'right'].forEach(pos => this._hideChar(pos, effect));
  }

  _changeExpr(charKey, expr) {
    for (const pos of ['left', 'center', 'right']) {
      const state = this.charState[pos];
      if (state?.charKey === charKey) {
        if (state.expr !== expr) this._showChar(charKey, pos, expr, 'instant');
        return;
      }
    }
  }

  _moveChar(charKey, newPos, effect = 'slide') {
    let fromPos = null;
    for (const pos of ['left', 'center', 'right']) {
      if (this.charState[pos]?.charKey === charKey) { fromPos = pos; break; }
    }
    if (!fromPos || fromPos === newPos) return;

    const state = { ...this.charState[fromPos] };
    const hideEffect  = effect === 'slide' ? 'fade_out' : 'instant';
    const showEffect  = effect === 'slide' ? 'fade_in'  : 'instant';
    const delay       = effect === 'slide' ? 300 : 0;

    this._hideChar(fromPos, hideEffect);
    this.charState[newPos] = state;
    setTimeout(() => this._showChar(charKey, newPos, state.expr, showEffect, state), delay);
  }

  _emoteChar(target, name, strength = 1) {
    if (typeof VNCharacterEmote === 'undefined' || this.skipMode) return;
    if (name !== 'clear' && !VNCharacterEmote.definitions[name]) return;
    const canonical = key => VN_CONFIG.characters[key]?.speakerKey || key;
    for (const pos of ['left', 'center', 'right']) {
      const state = this.charState[pos];
      if (!state || (target !== 'all' && target !== pos && state.charKey !== target && canonical(state.charKey) !== canonical(target))) continue;
      const sprite = document.getElementById(`char-${pos}`)?.querySelector?.('.char-sprite');
      delete state.pendingEmote;
      if (name === 'clear') { VNCharacterEmote.clear(sprite); continue; }
      if (sprite?._vnState === state) VNCharacterEmote.play(sprite, name, strength);
      else state.pendingEmote = { name, strength };
    }
  }

  _clearCharEmotes() {
    for (const pos of ['left', 'center', 'right']) {
      if (this.charState?.[pos]) delete this.charState[pos].pendingEmote;
      if (typeof VNCharacterEmote !== 'undefined') VNCharacterEmote.clear(document.getElementById(`char-${pos}`)?.querySelector?.('.char-sprite'));
    }
  }

  /** キャラクターをハイライト/ディム */
  _highlightChar(activeKey) {
    const activeSpeaker = VN_CONFIG.characters[activeKey]?.speakerKey || activeKey;
    this._activeCharSpeaker = activeSpeaker;
    ['left', 'center', 'right'].forEach(pos => {
      const slot = document.getElementById(`char-${pos}`);
      if (!slot.classList.contains('visible')) return;
      const key = this.charState[pos]?.charKey;
      const speaker = VN_CONFIG.characters[key]?.speakerKey || key;
      const isSpeaking = speaker === activeSpeaker;
      slot.classList.toggle('dimmed', !isSpeaking);
      slot.classList.toggle('highlighted', isSpeaking);
    });
  }

  _clearCharHighlights() {
    this._activeCharSpeaker = null;
    ['left', 'center', 'right'].forEach(pos => {
      document.getElementById(`char-${pos}`)
              .classList.remove('dimmed', 'highlighted');
    });
  }

  // ============================================================
  //  スチル (イベントCG)
  // ============================================================
  _showStill(imageName, effect = 'fade_in') {
    if (this.skipMode) effect = 'instant';
    this._clearCharEmotes();
    this._trackEvent('vn_still_show', {
      scenario_stage: this._getAnalyticsStage(),
      scenario_label: this.currentLabel,
      command_index: this.currentIndex,
      still_key: imageName,
    });
    // ペンディング中の fade_out タイマーをキャンセル（race condition 対策）
    if (this._hideStillTimer) { clearTimeout(this._hideStillTimer); this._hideStillTimer = null; }
    // instant（ロード復元時など）はロック不要、それ以外は連打でスチルが即流れないよう最低表示時間を設ける
    this._stillLockUntil = effect === 'instant' ? 0 : Date.now() + 2200;
    const el = document.getElementById('still-layer');
    const isFlashbackStill = effect === 'flashback' || effect === 'flashback_pan';
    const isFlashbackPan = effect === 'flashback_pan';
    el.className  = '';
    el.innerHTML  = '';
    el.style.backgroundImage = '';
    el.style.opacity    = '';
    el.style.transition = '';

    const applyStill = (src) => {
      el.style.background         = '';
      el.style.backgroundImage    = `url(${src})`;
      el.style.backgroundSize     = isFlashbackPan ? '185% auto' : 'contain';
      el.style.backgroundPosition = isFlashbackPan ? '65% 46%' : 'center';
      el.style.backgroundRepeat   = 'no-repeat';
      el.style.backgroundColor    = 'rgba(0,0,0,.85)';
      if (!this.seenStills.has(imageName)) {
        this.seenStills.add(imageName);
        localStorage.setItem('vn_seen_stills', JSON.stringify([...this.seenStills]));
      }
    };

    const resolvedExt = this._resolvedStillExt && this._resolvedStillExt[imageName];
    if (resolvedExt) {
      applyStill(this._getStillAssetPath(imageName, resolvedExt));
    } else {
      // フォールバック（config未登録のスチル）
      const tryExts = [...new Set([VN_CONFIG.stillExtOverrides?.[imageName], '.webp', '.png', '.jpg', '.jpeg'].filter(Boolean))];
      const tryImage = (i) => {
        if (i >= tryExts.length) {
          el.style.background = 'rgba(0,0,0,.85)';
          el.innerHTML = `<div class="still-placeholder">[スチル: ${imageName}]</div>`;
          return;
        }
        const img = new Image();
        img.onload  = () => {
          if (this._resolvedStillExt) this._resolvedStillExt[imageName] = tryExts[i];
          applyStill(img.src);
        };
        img.onerror = () => tryImage(i + 1);
        img.src = this._getStillAssetPath(imageName, tryExts[i]);
      };
      tryImage(0);
    }

    el.classList.remove('hidden');
    if (isFlashbackStill) el.classList.add('flashback-still');
    if (effect !== 'instant') el.classList.add(`effect-${effect}`);
    this.currentStill = imageName;
  }

  _clearStillFxClasses(el = document.getElementById('still-layer')) {
    if (!el) return;
    el.classList.remove(
      'effect-fade-in',
      'effect-fade_in_slow',
      'effect-slide-in-bottom',
      'effect-flashback',
      'effect-flashback_pan',
      'effect-pan_out',
      'flashback-still',
      'ending-intro-still',
      'ending-intro-kotoha',
      'ending-intro-sakura',
      'ending-intro-mahiru',
      'ending-intro-out'
    );
    el.style.opacity = '';
    el.style.transition = '';
    el.style.transform = '';
    el.style.filter = '';
    el.style.backgroundSize = '';
    el.style.backgroundPosition = '';
  }

  _hideStill(effect = 'fade_out') {
    if (this.skipMode) effect = 'instant';
    this._stillLockUntil = 0;
    this.currentStill = null;
    if (this._hideStillTimer) { clearTimeout(this._hideStillTimer); this._hideStillTimer = null; }
    const el = document.getElementById('still-layer');
    if (!el) return;
    if (effect === 'fade_out') {
      el.style.transition = 'opacity .5s ease';
      el.style.opacity    = '0';
      this._hideStillTimer = setTimeout(() => {
        this._hideStillTimer = null;
        el.classList.add('hidden');
        this._clearStillFxClasses(el);
        el.style.opacity    = '';
        el.style.transition = '';
        el.innerHTML        = '';
        el.style.backgroundImage = '';
        el.style.background      = '';
      }, 500);
    } else {
      el.classList.add('hidden');
      this._clearStillFxClasses(el);
      el.innerHTML        = '';
      el.style.backgroundImage = '';
    }
  }

  _applyEndingIntroStillFx() {
    const el = document.getElementById('still-layer');
    if (!el || !this.currentStill) return;

    this._clearStillFxClasses(el);
    el.classList.add('ending-intro-still');
    if (this.currentStill === 'kotoha_piano_side') {
      el.classList.add('ending-intro-kotoha');
    } else if (this.currentStill === 'sakura_good_end_rooftop2') {
      el.classList.add('ending-intro-sakura');
    } else if (this.currentStill === 'mahiru_rooftop_friends_photo') {
      el.classList.add('ending-intro-mahiru');
    }
  }

  async _playEndingIntroStillOutro(session) {
    const el = document.getElementById('still-layer');
    if (!el || !this.currentStill || !el.classList.contains('ending-intro-still')) return;

    const computed = window.getComputedStyle(el);
    el.style.transform = computed.transform === 'none' ? '' : computed.transform;
    el.style.filter = computed.filter === 'none' ? '' : computed.filter;
    el.style.opacity = computed.opacity;
    el.classList.add('ending-intro-out');
    await new Promise(resolve => setTimeout(resolve, 820));
    if (this._creditsSession !== session) return;
    this._clearStillFxClasses(el);
    el.style.backgroundImage = '';
    el.style.background = 'rgba(0,0,0,1)';
    el.style.opacity = '1';
  }

  // ============================================================
  //  ダイアログ表示
  // ============================================================
  _displayDialog(charKey, text, emphasis) {
    this._stopTypewriter();
    // 前行のオートタイマーが残っている場合は破棄（手動進行との二重発火を防ぐ）
    if (this.autoTimer) { clearTimeout(this.autoTimer); this.autoTimer = null; }
    this.waitingForInput = false;

    const nameBox  = document.getElementById('char-name-box');
    const nameEl   = document.getElementById('char-name');
    const textEl   = document.getElementById('dialog-text');
    const arrow    = document.getElementById('next-arrow');

    arrow.style.display = 'none';
    textEl.classList.remove('narrate-inner', 'narrate-climax');

    const cfg = charKey ? VN_CONFIG.characters[charKey] : null;
    const speakerName = this._getCharacterDisplayName(charKey);

    if (speakerName) {
      nameEl.textContent  = speakerName;
      nameEl.style.color  = cfg?.nameColor || '#ff99bb';
      nameBox.style.setProperty('--accent-color', cfg?.nameColor || '#ff99bb');
      nameBox.classList.remove('no-speaker');
      nameBox.style.display = '';
      if (cfg) this._highlightChar(charKey);
      else this._clearCharHighlights();
    } else {
      nameEl.textContent    = '';
      nameBox.style.setProperty('--accent-color', '#ff99bb');
      nameBox.classList.add('no-speaker');
      nameBox.style.display = '';
      if (!charKey) this._clearCharHighlights();
    }

    // ログに追加
    this._dialogVoiceId = this._getVoiceId({ cmd: 'say', char: charKey, text: this._curLineKey });
    this._updateVoiceIndicator();
    this.textLog.push({ name: speakerName, nameColor: cfg?.nameColor || '', text,
      voiceId: this._dialogVoiceId, language: this.currentLanguage });
    this.currentText     = text;
    this.currentEmphasis = emphasis || null;

    // 既読管理（既読スキップ用）。表示前に既読状態を確定してからマーク
    const _lineKey = this._curLineKey;
    const _wasRead = !_lineKey || this.readLines.has(_lineKey);
    this._markLineRead(_lineKey);

    // 連続2行表示の制御（emphasisモードは対象外）
    // 地の文は '__narration__' キーとして扱い、連続判定に使用
    const speakerKey = charKey || '__narration__';
    const chainEnabled = !emphasis && (
      this._chainMode === 'all' ||
      (this._chainMode === 'dialogue' && charKey !== null)
    );
    const sameSpeaker = chainEnabled && speakerKey === this._prevSpeaker && !this._line1Emphasis;
    let displayRow;
    if (sameSpeaker) {
      displayRow = this._dialogRow === 1 ? 2 : 1;
    } else {
      displayRow = 1;
    }
    this._prevSpeaker = speakerKey;
    this._dialogRow   = displayRow;

    const prefix = displayRow === 2 ? this._line1Text + '\n' : '';
    if (displayRow === 1) {
      this._line1Text     = text;
      this._line1Emphasis = emphasis || null;
      textEl.textContent  = '';
    }
    // displayRow===2 のときは行1を残すため textContent をクリアしない

    // 既読のみスキップ設定: 未読行に到達したらスキップを止め、通常表示に切り替える
    if (this.skipMode && this._skipReadOnly && !_wasRead) {
      this.skipMode = false;
      const _sb = document.getElementById('btn-skip');
      if (_sb) _sb.classList.remove('active');
    }

    this._dialogVoicePromise = Promise.resolve(false);
    if (!this.skipMode && !document.hidden) {
      this._dialogVoicePromise = this.voice.play(this._dialogVoiceId);
      this._preloadUpcomingVoices();
    } else {
      this.voice.stop();
      this.voice.retainWindow([]);
    }

    if (this.skipMode) {
      const token = this._advanceToken;
      if (!this._skipReadOnly) this.playHistory?.markAllSkip();
      // スキップ中は即表示して次へ
      if (emphasis === 'inner') {
        textEl.classList.add('narrate-inner');
        textEl.innerHTML = `<em>${text}</em>`;
      } else if (emphasis === 'climax') {
        textEl.classList.add('narrate-climax');
        textEl.textContent = prefix + text;
      } else {
        textEl.textContent = prefix + text;
      }
      this._scrollDialogTextToBottom(textEl);
      this.waitingForInput = true;
      arrow.style.display = 'block';
      this.skipTimer = setTimeout(() => {
        if (this._advanceToken !== token) return;
        this.skipTimer = null;
        if (!_wasRead && charKey) this.playHistory?.markUnreadSkip();
        this._executeNext();
      }, 50);
      return;
    }

    const onDone = () => {
      this.waitingForInput = true;
      arrow.style.display  = 'block';
      if (this.autoMode) this._scheduleAutoAdvance();
    };

    if (emphasis === 'inner') {
      // 内心：<em>で包んでタイプライター
      textEl.classList.add('narrate-inner');
      textEl.innerHTML = '<em></em>';
      this._startTypewriter(textEl.querySelector('em'), text, onDone);
    } else if (emphasis === 'climax') {
      // 締め：即表示＋CSSフェードイン
      textEl.classList.add('narrate-climax');
      textEl.textContent = prefix + text;
      this._scrollDialogTextToBottom(textEl);
      onDone();
    } else {
      // 2行目の場合は行1テキスト+改行をプレフィックスとしてセットしてからタイプライター開始
      textEl.textContent = prefix;
      this._scrollDialogTextToBottom(textEl);
      this._startTypewriter(textEl, text, onDone);
    }
  }

  _startTypewriter(el, text, onDone) {
    const speed = VN_CONFIG.settings.typeSpeed;
    if (speed === 0) {
      el.textContent += text;
      this._scrollDialogTextToBottom(el);
      onDone();
      return;
    }
    let i = 0;
    this.typewriterTimer = setInterval(() => {
      if (i < text.length) {
        el.textContent += text[i++];
        this._scrollDialogTextToBottom(el);
      } else {
        clearInterval(this.typewriterTimer);
        this.typewriterTimer = null;
        onDone();
      }
    }, speed);
  }

  _stopTypewriter() {
    if (this.typewriterTimer) {
      clearInterval(this.typewriterTimer);
      this.typewriterTimer = null;
    }
    if (this.autoTimer) {
      clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
    if (this.skipTimer) {
      clearTimeout(this.skipTimer);
      this.skipTimer = null;
    }
    if (this._waitTimer) {
      clearTimeout(this._waitTimer);
      this._waitTimer = null;
    }
    if (this._stillHideWaitTimer) {
      clearTimeout(this._stillHideWaitTimer);
      this._stillHideWaitTimer = null;
    }
  }

  /** クリック / スペース / Enter で進む */
  _onAdvance() {
    if (this._inputLocked || this._skipLocked) return;
    if (document.querySelector('.modal:not(.hidden)')) return;
    const choicesVisible = !document.getElementById('choices-overlay')
                                   .classList.contains('hidden');
    if (choicesVisible) return;

    // スキップ中のクリックでスキップ解除
    if (this.skipMode) {
      this._toggleSkip();
      return;
    }

    // スチル最低表示時間中はクリックを無視
    if (this._stillLockUntil > Date.now()) return;

    if (this.typewriterTimer) {
      // タイプライター実行中 → 全文即表示（emphasisに応じて正しいDOM構造を使う）
      this._stopTypewriter();
      const textEl = document.getElementById('dialog-text');
      const prefix = this._dialogRow === 2 ? this._line1Text + '\n' : '';
      if (this.currentEmphasis === 'inner') {
        // <em>が消えないようinnerHTMLで設定
        textEl.classList.add('narrate-inner');
        textEl.innerHTML = `<em>${this.currentText}</em>`;
      } else {
        textEl.textContent = prefix + this.currentText;
      }
      this._scrollDialogTextToBottom(textEl);
      this.waitingForInput = true;
      document.getElementById('next-arrow').style.display = 'block';
      if (this.autoMode) this._scheduleAutoAdvance();
      return;
    }

    if (this.waitingForInput) this._executeNext();
  }

  // ============================================================
  //  選択肢
  // ============================================================
  _displayChoices(options, onSelect = null) {
    this.voice.stop();
    this.voice.retainWindow([]);
    this._stopTypewriter();
    this.waitingForInput = false;
    document.getElementById('next-arrow').style.display = 'none';

    // スキップ・オートを停止（選択肢は必ず手動で選ばせる）
    if (this.skipMode) {
      this.skipMode = false;
      document.getElementById('btn-skip').classList.remove('active');
    }
    if (this.autoMode) {
      this.autoMode = false;
      document.getElementById('btn-auto').classList.remove('active');
    }

    const overlay   = document.getElementById('choices-overlay');
    const container = document.getElementById('choices-container');
    container.innerHTML = '';
    this._trackEvent('vn_choice_show', {
      scenario_stage: this._getAnalyticsStage(),
      scenario_label: this.currentLabel,
      command_index: this.currentIndex,
      choice_count: options.length,
    });

    options.forEach(opt => {
      const choiceText = this._resolveScenarioText(opt.text);
      const btn = document.createElement('button');
      btn.className   = 'choice-btn';
      btn.textContent = choiceText;
      btn.addEventListener('click', () => {
        this._trackEvent('vn_choice_select', {
          scenario_stage: this._getAnalyticsStage(),
          scenario_label: this.currentLabel,
          command_index: this.currentIndex,
          choice_text: String(choiceText || '').slice(0, 100),
          next_label: opt.next || '',
        });
        overlay.classList.add('hidden');
        // フラグ修飾子を適用 ([flag+10] など)
        if (opt.flags && opt.flags.length > 0) {
          for (const { name, op, amount } of opt.flags) {
            const cur = Number(this.flags[name]) || 0;
            this.flags[name] = op === '+' ? cur + amount : cur - amount;
          }
          this._debugUpdatePanel();
        }
        if (onSelect) onSelect(opt);
        else this._gotoLabel(opt.next);
      });
      container.appendChild(btn);
    });

    overlay.classList.remove('hidden');
  }

  // ============================================================
  //  スキップ / オート
  // ============================================================
  _getVoiceId(cmd) {
    if (cmd?.cmd !== 'say' || !cmd.char || /^player(?:_|$)/.test(cmd.char)) return null;
    return typeof cmd.text === 'string' && cmd.text.startsWith('$') ? cmd.text.slice(1) : null;
  }

  _updateVoiceIndicator() {
    const indicator = document.getElementById('dialog-voice-indicator');
    if (!indicator || !this.voice) return;
    const available = !!this._dialogVoiceId && this.voice.has(this._dialogVoiceId, this.currentLanguage);
    const playing = available && !!this.voice.session?.started
      && this.voice.session.id === this._dialogVoiceId && !this._logVoiceToken && !this.skipMode;
    indicator.hidden = !available;
    indicator.classList.toggle('is-playing', playing);
    indicator.classList.toggle('is-muted', this.voice.volume === 0);
    const label = this._t(this.voice.volume === 0 ? 'voiceAvailableMuted' : playing ? 'voicePlaying' : 'voiceAvailable');
    indicator.setAttribute('aria-label', label);
    indicator.title = label;
  }

  _setLogVoiceButtonState(button, playing) {
    const action = this._t(playing ? 'voiceStop' : 'voiceReplay');
    button.setAttribute('aria-pressed', String(playing));
    button.setAttribute('aria-label', `${action}: ${button.dataset.voiceLabel}`);
    button.title = action;
  }

  _preloadUpcomingVoices() {
    if (this.skipMode || document.hidden || this.voice.volume === 0
        || document.querySelector('.modal:not(.hidden)')) {
      this.voice.retainWindow([]);
      return;
    }
    const ids = this._dialogVoiceId ? [this._dialogVoiceId] : [];
    const commands = this.labels[this.currentLabel] || [];
    const boundaries = new Set(['jump', 'if', 'choice', 'route_select', 'end', 'credits', 'ending_intro', 'click_wait']);
    let count = 0;
    const limit = Math.max(0, Math.min(8, VN_CONFIG.voice?.lookAhead ?? 3));
    for (let i = this.currentIndex; i < commands.length && count < limit; i++) {
      const cmd = commands[i];
      if (boundaries.has(cmd.cmd)) break;
      const id = this._getVoiceId(cmd);
      if (id) { ids.push(id); count++; }
    }
    this.voice.retainWindow(ids);
  }

  _scheduleAutoAdvance() {
    clearTimeout(this.autoTimer);
    const schedule = ++this._autoScheduleToken;
    const token = this._advanceToken;
    // Preserve the existing reading delay, then wait for this line's audio too.
    const delay = Math.max(this.currentText.length * 60, VN_CONFIG.settings.autoDelay);
    const voiceDone = this._dialogVoicePromise;
    this.autoTimer = setTimeout(async () => {
      this.autoTimer = null;
      await voiceDone;
      if (schedule !== this._autoScheduleToken || token !== this._advanceToken
          || !this.autoMode || !this.waitingForInput || document.hidden
          || document.querySelector('.modal:not(.hidden)')) return;
      this._executeNext();
    }, delay);
  }

  _pauseForVoiceModal({ keepVoice = false } = {}) {
    this._autoScheduleToken++;
    clearTimeout(this.autoTimer);
    clearTimeout(this.skipTimer);
    this.autoTimer = null;
    this.skipTimer = null;
    this.autoMode = false;
    this.skipMode = false;
    document.getElementById('btn-auto')?.classList.remove('active');
    document.getElementById('btn-skip')?.classList.remove('active');
    if (!keepVoice) this._stopLogVoice();
    this.voice.retainWindow(keepVoice && this.voice.session ? [this.voice.session.id] : []);
  }

  _stopLogVoice() {
    this._logVoiceToken = null;
    this.voice.stop();
    this.voice.retainWindow([]);
    document.querySelectorAll('.log-voice-btn').forEach(button => {
      this._setLogVoiceButtonState(button, false);
    });
  }

  _closeVoiceModal(id) {
    if (id === 'sound-modal') this.soundMode.close();
    document.getElementById(id).classList.add('hidden');
    if (this._pendingModalAdvance && !document.querySelector('.modal:not(.hidden)')) this._executeNext();
  }

  _closeVoiceLog() {
    this._stopLogVoice();
    this.voice.retainWindow([]);
    this._closeVoiceModal('log-modal');
  }

  _toggleSkip() {
    if (this._inputLocked || this._skipLocked) return;
    this.skipMode = !this.skipMode;
    document.getElementById('btn-skip').classList.toggle('active', this.skipMode);
    if (this.skipMode) {
      if (!this._skipReadOnly) this.playHistory?.markAllSkip();
      this._clearCharEmotes();
      this.voice.stop();
      this.voice.retainWindow([]);
      this._autoScheduleToken++;
      if (this.autoMode) this._toggleAuto();
      this._stillLockUntil = 0;
      const canAdvance = this.typewriterTimer || this.waitingForInput || this._waitTimer || this._stillHideWaitTimer;
      if (this._stillHideWaitTimer) this._hideStill('instant');
      if (canAdvance) { this._stopTypewriter(); this._executeNext(); }
    } else {
      if (this.skipTimer) { clearTimeout(this.skipTimer); this.skipTimer = null; }
      this._preloadUpcomingVoices();
    }
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }

  _toggleAuto() {
    if (this._inputLocked || this._skipLocked) return;
    this.autoMode = !this.autoMode;
    document.getElementById('btn-auto').classList.toggle('active', this.autoMode);
    if (this.autoMode) {
      if (this.skipMode) this._toggleSkip();
      if (this.waitingForInput) this._scheduleAutoAdvance();
    } else {
      this._autoScheduleToken++;
      // autoTimer のみキャンセル（typewriterTimer は継続させる）
      // typewriter中にオートを切っても文字表示が止まらないようにする
      if (this.autoTimer) { clearTimeout(this.autoTimer); this.autoTimer = null; }
    }
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }

  _setGameMenuOpen(open) {
    const menuBar = document.getElementById('menu-bar');
    const menuToggle = document.getElementById('btn-menu-toggle');
    const uiLayer = document.getElementById('ui-layer');
    if (!menuBar) return;

    menuBar.classList.toggle('is-open', open);
    if (uiLayer) uiLayer.classList.toggle('menu-open', open);
    if (menuToggle) {
      menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      menuToggle.setAttribute('aria-label', open ? 'メニューを閉じる' : 'メニューを開く');
    }
  }

  _quickSave() {
    if (!this._gameActive || !this.currentLabel) {
      this._showToast(this._t('saveUnavailable'));
      return;
    }
    this._saveToSlot('quick', 'Q.SAVE');
  }

  _quickLoad() {
    this._loadFromSlot('quick', 'Q.LOAD');
  }

  _validSavePosition(data) {
    const commands = this.labels[data.label];
    return Array.isArray(commands) && data.index < commands.length;
  }

  _readSave(slot) {
    const raw = localStorage.getItem(`vn_save_${slot}`);
    if (raw === null) return { empty: true };
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return { invalid: true };
    }
    if (!data || typeof data.label !== 'string' || !Array.isArray(this.labels[data.label])
        || !Number.isInteger(data.index) || data.index < 0
        || (data.language != null && !VN_CONFIG.i18n.supportedLanguages.includes(data.language))) {
      return { invalid: true };
    }
    // English scripts can split a line into several commands. Check their
    // upper bound only when the corresponding script bundle is installed.
    if ((!data.language || data.language === this.currentLanguage) && !this._validSavePosition(data)) {
      return { invalid: true };
    }
    return { data };
  }

  // ============================================================
  //  セーブ / ロード
  // ============================================================
  _openSaveLoad(mode) {
    this._pauseForVoiceModal();
    this._setGameMenuOpen(false);
    // スキップ中はモーダルを開く前に停止
    if (this.skipMode) {
      this.skipMode = false;
      document.getElementById('btn-skip').classList.remove('active');
    }
    document.getElementById('modal-title').textContent = mode === 'save' ? 'SAVE' : 'LOAD';
    const slotsEl = document.getElementById('save-slots');
    slotsEl.innerHTML = '';

    const slots = Array.from({ length: 10 }, (_, i) => i + 1);
    if (mode === 'load') slots.unshift('quick');
    for (const id of slots) {
      const { data, empty, invalid } = this._readSave(id);
      const quick = id === 'quick';
      if (quick && empty) continue;
      const slot = document.createElement('div');
      slot.className = quick ? 'save-slot quick-save-slot' : 'save-slot';
      const addText = (parent, tag, className, value) => {
        const el = document.createElement(tag);
        el.className = className;
        el.textContent = typeof value === 'string' ? value : '';
        parent.appendChild(el);
        return el;
      };
      addText(slot, 'span', 'slot-num', quick ? 'Q.SAVE' : `SLOT ${id}`);
      if (data) {
        const info = addText(slot, 'div', 'slot-info', '');
        addText(info, 'div', 'slot-label', data.label);
        addText(info, 'div', 'slot-preview', data.preview);
        addText(slot, 'span', 'slot-date', data.date);
      } else {
        addText(slot, 'span', 'slot-empty', invalid ? this._t('saveUnreadable') : '--- Empty ---');
      }
      if (mode === 'save' || data) {
        slot.addEventListener('click', () => {
          document.getElementById('save-load-modal').classList.add('hidden');
          if (mode === 'load') this._loadFromSlot(id, quick ? 'Q.LOAD' : '');
          else if (empty) this._saveToSlot(id);
          else this._showConfirm(this._tf('saveOverwrite', { slot: id }), () => this._saveToSlot(id));
        });
      } else {
        slot.setAttribute('aria-disabled', 'true');
      }
      slotsEl.appendChild(slot);
    }

    document.getElementById('save-load-modal').classList.remove('hidden');
  }

  _saveToSlot(slot, slotLabel = `SLOT ${slot}`) {
    const preview = this.currentText.slice(0, 28) +
                    (this.currentText.length > 28 ? '…' : '');
    const data = {
      label:      this.currentLabel,
      index:      this.currentIndex - 1, // 現在実行中コマンドの index
      flags:      { ...this.flags },
      charState:  JSON.parse(JSON.stringify(this.charState)),
      currentBG:    this.currentBG,
      currentBGM:   this.currentBGM,
      currentBGMLoop: this.currentBGMLoop,
      currentStill: this.currentStill || null,
      windowColor:  this.windowColor || 'reset',
      language: this.currentLanguage,
      preview,
      date: new Date().toLocaleString('ja-JP', {
        month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit',
      }),
    };
    localStorage.setItem(`vn_save_${slot}`, JSON.stringify(data));
    this._trackEvent('vn_save', {
      slot: String(slot),
      scenario_stage: this._getAnalyticsStage(),
      scenario_label: this.currentLabel,
      command_index: this.currentIndex,
    });
    this._showToast(this._tf('saveDone', { slotLabel }));
  }

  async _loadFromSlot(slot, slotLabel = '') {
    const { data: d, empty } = this._readSave(slot);
    if (!d) {
      this._showToast(this._t(empty && slot === 'quick' ? 'quickEmpty' : 'saveUnreadable'));
      return;
    }
    // The temporary afternoon classroom was replaced by the corrected sunset asset.
    if (d.currentBG === 'classroom_late_afternoon') d.currentBG = 'classroom_evening';
    if (d.language && d.language !== this.currentLanguage) {
      const previous = this.currentLanguage;
      await this._setLanguage(d.language);
      if (!this._validSavePosition(d)) {
        await this._setLanguage(previous);
        this._showToast(this._t('saveUnreadable'));
        return;
      }
    }
    this._pauseForVoiceModal();
    this._stopTypewriter();
    this._advanceToken++;

    this._resetGameState();
    this._gameActive = true;
    document.getElementById('title-screen').classList.add('hidden');
    document.getElementById('game-screen').classList.remove('hidden');

    // 状態復元
    this.flags = d.flags || {};
    this.bonus?.restore();
    this.currentLabel = d.label;
    this.currentIndex = d.index;
    if (this.assetLoader) {
      const token = this._advanceToken;
      this.waitingForInput = false;
      await Promise.all([
        d.currentBG ? this.assetLoader.resolve('bg', d.currentBG, 10) : true,
        d.currentStill ? this.assetLoader.resolve('still', d.currentStill, 10) : true,
        ...Object.values(d.charState || {}).filter(Boolean).map(state => this.assetLoader.character(state.charKey, state.expr, 10)),
      ]);
      if (this._advanceToken !== token) return;
      this.assetLoader.lookAhead(this.labels, d.label, d.index, d.charState);
    }
    if (d.currentBG) this._changeBackground(d.currentBG, 'instant');
    if (d.currentBGM) this._playBGM(d.currentBGM, { loop: d.currentBGMLoop !== false });
    if (d.currentStill) this._showStill(d.currentStill, 'instant');
    this._setWindowColor(d.windowColor || 'reset');

    for (const [pos, state] of Object.entries(d.charState || {})) {
      if (state) this._showChar(state.charKey, pos, state.expr, 'instant');
    }

    // ラベル・インデックスを復元して再実行
    this.currentLabel = d.label;
    this.currentIndex = d.index; // executeNext がインクリメントするので -1 しない
    this._trackEvent('vn_load', {
      slot: String(slot),
      scenario_stage: this._getAnalyticsStage(),
      scenario_label: this.currentLabel,
      command_index: this.currentIndex,
    });
    this._trackProgress('load');
    this._executeNext();
    if (slotLabel) this._showToast(this._tf('loadDone', { slotLabel }));
  }

  _showConfirm(message, onOk, onCancel) {
    this._pauseForVoiceModal();
    const modal = document.getElementById('confirm-modal');
    document.getElementById('confirm-message').textContent = message;
    modal.classList.remove('hidden');

    const ok  = document.getElementById('btn-confirm-ok');
    const no  = document.getElementById('btn-confirm-no');

    const cleanup = () => {
      modal.classList.add('hidden');
      ok.replaceWith(ok.cloneNode(true));
      no.replaceWith(no.cloneNode(true));
    };

    // cloneNode後の要素を再取得
    document.getElementById('btn-confirm-ok').addEventListener('click', () => {
      cleanup(); if (onOk) onOk();
    }, { once: true });
    document.getElementById('btn-confirm-no').addEventListener('click', () => {
      cleanup(); if (onCancel) onCancel();
    }, { once: true });
  }

  /**
   * 進行状況の初期化：セーブスロット（クイック＋1〜10）とギャラリー解放状況を削除。
   * 設定（音量・速度・言語・ウィンドウ色など vn_ 系の設定キー）は残す。
   * 取り消し不可のため、必ず _showConfirm を通して呼ぶこと。
   */
  _resetProgress() {
    const keys = ['vn_save_quick', 'vn_seen_stills', 'vn_seen_good_ends', 'vn_read_lines', 'vn_sound_unlocked'];
    for (let i = 1; i <= 10; i++) keys.push(`vn_save_${i}`);
    keys.forEach(k => localStorage.removeItem(k));
    // メモリ上の解放状況もクリア
    this.seenStills    = new Set();
    this.seenGoodEnds  = new Set();
    // 既読行もクリア（スキップ設定 vn_skip_read_only は設定なので残す）
    if (this._readPersistTimer) { clearTimeout(this._readPersistTimer); this._readPersistTimer = null; }
    this.readLines     = new Set();
    // タイトル背景（全ルート制覇後の変化）を即座に元へ戻す。
    // CONTINUEは空スロット表示、ギャラリーは開く度に再構築されるためリロード不要。
    const titleScreen = document.getElementById('title-screen');
    if (titleScreen) titleScreen.classList.toggle('all-good-ends-cleared', this._hasAllGoodEndsSeen());
    this.soundMode.refreshUnlock();
    this._showToast(this._t('settings.resetDone'));
  }

  _showToast(msg) {
    const el = document.createElement('div');
    el.textContent  = msg;
    el.style.cssText = [
      'position:fixed;top:50%;left:50%;',
      'transform:translate(-50%,-50%);',
      'background:rgba(0,0,0,.85);',
      'color:#ffaac8;padding:16px 40px;',
      'border:1px solid rgba(220,140,190,.5);',
      'z-index:9999;pointer-events:none;',
      'font-size:15px;letter-spacing:.2em;',
      'transition:opacity 1s;',
    ].join('');
    document.body.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; }, 1200);
    setTimeout(() => { el.remove(); }, 2200);
  }

  // ============================================================
  //  UI 非表示モード（右クリック）
  // ============================================================
  _hideUI() {
    this._setGameMenuOpen(false);
    this._uiHidden = true;
    const ids = ['text-area', 'menu-bar', 'choices-overlay'];
    ids.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.visibility = 'hidden';
    });
  }

  _showUI() {
    this._uiHidden = false;
    const ids = ['text-area', 'menu-bar', 'choices-overlay'];
    ids.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.visibility = '';
    });
  }

  // ============================================================
  //  テキストログ
  // ============================================================
  _openLog() {
    this._pauseForVoiceModal();
    const content = document.getElementById('log-content');
    content.replaceChildren();
    for (const entry of this.textLog.slice(-40)) {
      const row = document.createElement('div');
      row.className = 'log-entry';
      if (entry.name) {
        const name = document.createElement('span');
        name.className = 'log-name';
        name.style.color = entry.nameColor || '#ff99bb';
        name.textContent = entry.name;
        row.appendChild(name);
      }
      if (entry.voiceId && this.voice.has(entry.voiceId, entry.language)) {
        const button = document.createElement('button');
        button.className = 'log-voice-btn';
        button.type = 'button';
        button.innerHTML = '<svg class="voice-speaker-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3 9h4l5-4v14l-5-4H3z"/><g class="voice-icon-waves"><path d="M16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"/></g><rect class="voice-icon-stop" x="16" y="9" width="6" height="6" rx="1" fill="currentColor" stroke="none"/></svg>';
        button.dataset.voiceLabel = `${entry.name} ${entry.text}`;
        this._setLogVoiceButtonState(button, false);
        button.addEventListener('click', async () => {
          const wasPlaying = button.getAttribute('aria-pressed') === 'true';
          this._stopLogVoice();
          if (wasPlaying) return;
          if (this.voice.volume === 0) return this._showToast(this._t('voiceMuted'));
          const token = Symbol('log-voice');
          this._logVoiceToken = token;
          this._setLogVoiceButtonState(button, true);
          const played = await this.voice.play(entry.voiceId, entry.language);
          if (this._logVoiceToken !== token) return;
          this._setLogVoiceButtonState(button, false);
          if (!played) this._showToast(this._t('voiceUnavailable'));
        });
        row.appendChild(button);
      }
      const text = document.createElement('span');
      text.textContent = entry.text;
      row.appendChild(text);
      content.appendChild(row);
    }
    document.getElementById('log-modal').classList.remove('hidden');
    requestAnimationFrame(() => { content.scrollTop = content.scrollHeight; });
  }

  // ============================================================
  //  クレジットロール
  // ============================================================
  async _showCredits(bgmFile, profileKey = null) {
    this.voice.stop();
    this.voice.retainWindow([]);
    this._clearEndingIntro();
    this._stopTypewriter();
    const screen   = document.getElementById('credits-screen');
    const roll     = document.getElementById('credits-roll');
    const profile  = this._resolveCreditsProfile(profileKey, bgmFile);
    const bgmTrack = profile.themeTrack || bgmFile || null;
    const session  = Symbol('credits');

    this._clearAllChars('fade_out');
    this._clearCreditsPresentation();
    this._bgmSyncSession = null;
    this.waitingForInput = false;
    this._inputLocked = true;
    document.getElementById('next-arrow').style.display = 'none';
    this._creditsSession = session;

    // クレジット行を生成
    const lines = VN_CONFIG.credits || [];
    roll.innerHTML = lines.map(item => {
      const text = this._getLocalizedConfigText(item);
      switch (item.type) {
        case 'game-title': return `<div class="credits-game-title">${text}</div>`;
        case 'heading':    return `<div class="credits-heading">${text}</div>`;
        case 'name':       return `<div class="credits-name">${text}</div>`;
        case 'sub':        return `<div class="credits-sub">${text}</div>`;
        case 'thanks':     return `<div class="credits-thanks">${text}</div>`;
        case 'spacer':     return `<div class="credits-spacer"></div>`;
        case 'logo':       return `<div class="credits-logo"><img src="${item.text}" alt="logo"></div>`;
        default:           return '';
      }
    }).join('');
    roll.style.animation = 'none';
    roll.style.opacity = '0';

    screen.classList.remove('hidden');
    await new Promise(resolve => requestAnimationFrame(resolve));
    if (this._creditsSession !== session) return;
    await this._playEndingIntroStillOutro(session);
    if (this._creditsSession !== session) return;
    this._hideStill('instant');

    // 同一トラックが既に再生中の場合は再起動しない（@bgm_sync連携）
    // bgmAudioがnullなら同一トラックでも再生する（安全策）
    if (bgmTrack && (this.currentBGM !== bgmTrack || !this.bgmAudio || this.currentBGMLoop !== false)) {
      this.currentBGM = '';
      this._playBGM(bgmTrack, { loop: false });
    }

    const fallbackDuration = this._estimateCreditsDuration(screen, roll, profile.scrollSpeed || 100);
    let audioDuration = null;
    if (bgmTrack) {
      audioDuration = await this._getRemainingBGMDuration(bgmTrack);
    }
    if (this._creditsSession !== session) return;

    requestAnimationFrame(() => {
      if (this._creditsSession !== session) return;

      const vh      = screen.clientHeight;
      const rollH   = roll.scrollHeight;
      const total   = vh + rollH;
      const speed   = profile.scrollSpeed || 100;
      const natural = total / speed;
      const dur     = Math.max(audioDuration || 0, natural, fallbackDuration);

      roll.style.setProperty('--credits-start', `${vh}px`);
      roll.style.setProperty('--credits-end',   `-${rollH}px`);
      roll.style.animation = `creditsScroll ${dur}s linear forwards`;
      roll.style.opacity = '1';

      this._startCreditsPresentation(profile, dur);

      this._creditsAnimEnd = () => {
        roll.removeEventListener('animationend', this._creditsAnimEnd);
        this._creditsAnimEnd = null;
        this._endCredits();
      };
      roll.addEventListener('animationend', this._creditsAnimEnd);
    });
  }

  _resolveCreditsProfile(profileKey, bgmFile) {
    const profile = (VN_CONFIG.creditsProfiles && profileKey)
      ? (VN_CONFIG.creditsProfiles[profileKey] || {})
      : {};
    return {
      key: profileKey || '',
      themeTrack: profile.themeTrack || bgmFile || null,
      themeTitle: profile.themeTitle || '',
      themeCredit: profile.themeCredit || '',
      memoryStills: Array.isArray(profile.memoryStills) ? profile.memoryStills : [],
      scrollSpeed: profile.scrollSpeed || 100,
      lyrics: Array.isArray(profile.lyrics) ? profile.lyrics : [],
      lyricsRomaji: Array.isArray(profile.lyricsRomaji) ? profile.lyricsRomaji : [],
      lyricsEn: Array.isArray(profile.lyricsEn) ? profile.lyricsEn : [],
      lyricAudioOffset: Number(profile.lyricAudioOffset) || 0,
      //lyricTimes: Array.isArray(profile.lyricTimes) ? profile.lyricTimes : null,

    };
  }

  _estimateCreditsDuration(screen, roll, speed) {
    const vh    = screen.clientHeight || 720;
    const rollH = roll.scrollHeight || 1080;
    return (vh + rollH) / speed;
  }

  _startCreditsPresentation(profile, durationSec) {
    this._creditsMemoryIndex = 0;
    const session = this._creditsSession;
    this._scheduleCreditsMemories(profile, durationSec, session);
    this._scheduleCreditsLyrics(profile, durationSec, session);
  }

  _scheduleCreditsMemories(profile, durationSec, session) {
    const stills = (profile.memoryStills || []).filter(Boolean);
    if (stills.length === 0) return;

    const introSec = 1.2;
    const usableSec = Math.max(durationSec - 3.4, stills.length * 1.8);
    const slotSec = usableSec / stills.length;

    stills.forEach((stillKey, index) => {
      const timer = setTimeout(() => {
        if (!session || this._creditsSession !== session) return;
        this._showCreditsMemory(stillKey);
      }, Math.max(0, (introSec + slotSec * index) * 1000));
      this._creditsTimers.push(timer);
    });
  }

  _showCreditsMemory(stillKey) {
    const cards = [
      document.getElementById('credits-memory-card-a'),
      document.getElementById('credits-memory-card-b'),
    ].filter(Boolean);
    if (cards.length === 0) return;

    const next = cards[this._creditsMemoryIndex % cards.length];
    const prev = cards[(this._creditsMemoryIndex + 1) % cards.length];
    const src = this._getStillAssetPath(stillKey);
    if (!src) return;

    next.style.backgroundImage = `url(${src})`;
    const labelEl = next.querySelector('.credits-memory-label');
    if (labelEl) labelEl.textContent = this._getStillLabel(stillKey);

    next.classList.add('active');
    if (prev) prev.classList.remove('active');
    this._creditsMemoryIndex++;
  }

  _getStillAssetPath(stillKey, extension = null) {
    const resolvedExt = extension || this._resolvedStillExt?.[stillKey] || VN_CONFIG.stillExtOverrides?.[stillKey] || '.webp';
    const revision = VN_CONFIG.stillRevisions?.[stillKey];
    return this._assetURL(`assets/images/stills/${stillKey}${resolvedExt}${revision ? '?v=' + encodeURIComponent(revision) : ''}`);
  }

  _getStillLabel(stillKey) {
    const item = (VN_CONFIG.cgList || []).find(cg => cg.key === stillKey);
    return this._getLocalizedConfigText(item, 'label') || stillKey;
  }



  _scheduleCreditsLyrics(profile, durationSec, session) {
    const lyricsEl = document.getElementById('credits-lyrics');

    if (!lyricsEl || !profile.lyrics || profile.lyrics.length === 0) {
      return;
    }

    const rawLyrics = profile.lyrics || [];
    const romajiLyrics = Array.isArray(profile.lyricsRomaji) ? profile.lyricsRomaji : [];
    const englishLyrics = Array.isArray(profile.lyricsEn) ? profile.lyricsEn : [];
    const hasExplicitTimes = rawLyrics.some(item =>
      item && !Array.isArray(item) && Number.isFinite(Number(item.time))
    );
    const introSec = hasExplicitTimes ? 0 : Math.min(2.5, durationSec * 0.08);
    const outroSec = hasExplicitTimes ? 0 : Math.min(4.0, durationSec * 0.10);
    const usableSec = Math.max(1, durationSec - introSec - outroSec);
    const slotSec = usableSec / Math.max(1, rawLyrics.length);

    const normalized = rawLyrics
      .map((item, index) => {
        let entry;
        let explicitTime = null;

        if (Array.isArray(item)) {
          entry = item;
        } else if (item && typeof item === 'object') {
          const romaji = Array.isArray(item.romaji) ? item.romaji : romajiLyrics[index];
          const en = Array.isArray(item.en) ? item.en : englishLyrics[index];
          entry = {
            ja: Array.isArray(item.text) ? item.text : [String(item.text || '')],
            romaji: Array.isArray(romaji) ? romaji : null,
            en: Array.isArray(en) ? en : null,
          };
          explicitTime = Number(item.time);
        } else {
          entry = [String(item || '')];
        }

        return {
          startSec: hasExplicitTimes && Number.isFinite(explicitTime)
            ? explicitTime
            : introSec + slotSec * index,
          entry,
        };
      })
      .filter(item => {
        const first = Array.isArray(item.entry) ? item.entry[0] : item.entry?.ja?.[0];
        return first !== '';
      });

    if (normalized.length === 0) return;

    const lyricsWithTimes = normalized.map((item, index) => {
      const startSec = item.startSec;
      let endSec;
      const nextItem = normalized[index + 1];
      if (nextItem) {
        const gapSec = nextItem.startSec - startSec;
        endSec = gapSec > 0
          ? startSec + Math.max(3.5, gapSec - 0.7)
          : startSec + 4.0;
      } else {
        const remaining = Math.max(0, durationSec - startSec);
        endSec = startSec + Math.max(6.5, Math.min(12.0, remaining * 0.65));
      }
      return { ...item, endSec };
    });

    // Explicit lyric cues are relative to the song's vocal entry, not to
    // when the roll happened to become visible (buffering/skip can vary).
    const initialAudioTime = profile.lyricAudioOffset || 0;
    const audioAtStart = this.bgmAudio?.currentTime || 0;
    const virtualStartTime = performance.now();

    let currentIndex = -1;

    const checkSync = () => {
      if (!session || this._creditsSession !== session) return;

      let elapsedSec;
      // ▼ 修正：BGMが存在すれば、pause状態であっても常にcurrentTime基準にする（曲と完全に同期させるため）
      if (this.bgmAudio) {
        elapsedSec = this.bgmAudio.currentTime - initialAudioTime;
      } else {
        elapsedSec = audioAtStart - initialAudioTime + (performance.now() - virtualStartTime) / 1000;
      }

      const activeIndex = lyricsWithTimes.findIndex(
        lyric => elapsedSec >= lyric.startSec && elapsedSec < lyric.endSec
      );

      if (activeIndex !== currentIndex) {
        if (activeIndex !== -1) {
          this._showCreditsLyricSync(lyricsWithTimes[activeIndex].entry);
        } else {
          this._hideCreditsLyricSync();
        }
        currentIndex = activeIndex;
      }

      requestAnimationFrame(checkSync);
    };

    checkSync();
  }
  // 古い _showCreditsLyric の代わりに、同期表示用のメソッドを2つ追加します

  _showCreditsLyricSync(entry) {
    const lyricsEl = document.getElementById('credits-lyrics');
    if (!lyricsEl) return;

    if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const lines = [];
      if (this.currentLanguage === 'en') {
        if (entry.romaji && entry.romaji.length) lines.push(...entry.romaji);
        if (entry.en && entry.en.length) lines.push('', ...entry.en);
        if (lines.length === 0) lines.push(...(entry.ja || []).map(text => this._localize(text)));
      } else {
        lines.push(...(entry.ja || []).map(text => this._localize(text)));
      }
      lyricsEl.textContent = lines.map(text => this._localize(text)).join('\n');
    } else {
      const lines = Array.isArray(entry) ? entry : [entry];
      lyricsEl.textContent = lines.map(text => this._localize(text)).join('\n');
    }

    // 非表示状態を解除してフェードイン
    lyricsEl.classList.remove('hidden');
    requestAnimationFrame(() => lyricsEl.classList.add('visible'));
  }

  _hideCreditsLyricSync() {
    const lyricsEl = document.getElementById('credits-lyrics');
    if (!lyricsEl) return;

    // .visible クラスを外すことで CSS の transition によりフェードアウトさせる
    lyricsEl.classList.remove('visible');
  }

  _clearCreditsPresentation() {
    this._creditsSession = null;
    this._creditsTimers.forEach(timer => clearTimeout(timer));
    this._creditsTimers = [];
    this._creditsMemoryIndex = 0;

    const roll = document.getElementById('credits-roll');
    if (roll && this._creditsAnimEnd) {
      roll.removeEventListener('animationend', this._creditsAnimEnd);
      this._creditsAnimEnd = null;
    }
    if (roll) {
      roll.style.animation = 'none';
      roll.style.opacity = '';
    }

    const lyricsEl = document.getElementById('credits-lyrics');
    if (lyricsEl) {
      lyricsEl.textContent = '';
      lyricsEl.classList.remove('visible');
      lyricsEl.classList.add('hidden');
    }

    ['credits-memory-card-a', 'credits-memory-card-b'].forEach(id => {
      const card = document.getElementById(id);
      if (!card) return;
      card.classList.remove('active');
      card.style.backgroundImage = '';
      const labelEl = card.querySelector('.credits-memory-label');
      if (labelEl) labelEl.textContent = '';
    });
  }

  async _getAudioDuration(track) {
    return await new Promise(resolve => {
      const audio = new Audio();
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        audio.removeEventListener('loadedmetadata', onLoaded);
        audio.removeEventListener('error', onError);
        resolve(value);
      };
      const onLoaded = () => finish(Number.isFinite(audio.duration) ? audio.duration : null);
      const onError  = () => finish(null);
      const timer    = setTimeout(() => finish(
        Number.isFinite(audio.duration) ? audio.duration : null
      ), 2000);

      audio.preload = 'metadata';
      audio.addEventListener('loadedmetadata', onLoaded, { once: true });
      audio.addEventListener('error', onError, { once: true });
      audio.src = this._assetURL(`assets/audio/bgm/${track}`);
    });
  }

  async _getAudioElementDuration(audio) {
    if (!audio) return null;
    if (Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;

    return await new Promise(resolve => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        audio.removeEventListener('loadedmetadata', onLoaded);
        audio.removeEventListener('error', onError);
        resolve(value);
      };
      const onLoaded = () => finish(Number.isFinite(audio.duration) ? audio.duration : null);
      const onError  = () => finish(null);
      const timer    = setTimeout(() => finish(
        Number.isFinite(audio.duration) ? audio.duration : null
      ), 2000);

      audio.addEventListener('loadedmetadata', onLoaded, { once: true });
      audio.addEventListener('error', onError, { once: true });
    });
  }

  async _getRemainingBGMDuration(track) {
    const currentAudio = (this.currentBGM === track) ? this.bgmAudio : null;
    if (currentAudio) {
      const duration = await this._getAudioElementDuration(currentAudio);
      if (this.currentBGM === track && this.bgmAudio === currentAudio && Number.isFinite(duration)) {
        return Math.max(0, duration - currentAudio.currentTime);
      }
    }

    const duration = await this._getAudioDuration(track);
    return Number.isFinite(duration) ? duration : null;
  }

  _bgmSync(targetSec) {
    if (this.autoTimer) {
      clearTimeout(this.autoTimer);
      this.autoTimer = null;
    }
    if (this.skipTimer) {
      clearTimeout(this.skipTimer);
      this.skipTimer = null;
    }
    this.waitingForInput = false;
    document.getElementById('next-arrow').style.display = 'none';
    this.skipMode = false;
    document.getElementById('btn-skip').classList.remove('active');
    this._inputLocked = true;

    const session = Symbol('bgmSync');
    this._bgmSyncSession = session;
    const goal = Math.max(0, Number(targetSec) || 0);
    if (goal === 0) {
      this._inputLocked = false;
      this._bgmSyncSession = null;
      this._executeNext();
      return;
    }

    const check = () => {
      if (this._bgmSyncSession !== session) return;
      const currentTime = this.bgmAudio ? (Number(this.bgmAudio.currentTime) || 0) : 0;
      if (currentTime >= goal - 0.05) {
        this._inputLocked = false;
        this._bgmSyncSession = null;
        this._executeNext();
        return;
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }

  _clearEndingCoda() {
    (this._endingCodaTimers || []).forEach(timer => clearTimeout(timer));
    this._endingCodaTimers = [];
    document.getElementById('ending-coda')?.remove();
    document.getElementById('game-screen')?.classList.remove('ending-coda-active');
  }

  _startEndingCoda(session, duration, profileKey, elapsedMs = null) {
    // Route branches can enter the same ending under different scene labels.
    const keys = VN_CONFIG.endingCoda?.[profileKey] || [];
    if (!keys.length || duration <= 0) return;
    const screen = document.getElementById('game-screen');
    const caption = document.createElement('p');
    caption.id = 'ending-coda';
    caption.setAttribute('aria-live', 'polite');
    screen.appendChild(caption);
    screen.classList.add('ending-coda-active');
    this._endingCodaTimers = [];
    keys.forEach((key, index) => {
      const show = () => {
        if (this._endingIntroSession !== session) return;
        if (elapsedMs && elapsedMs() < duration * index / keys.length) {
          this._endingCodaTimers.push(setTimeout(show, 50));
          return;
        }
        const text = this._resolveScenarioText(key);
        caption.textContent = text;
        caption.dataset.page = String(index + 1);
        this._markLineRead(key);
        this.textLog.push({ name: '', nameColor: '', text, voiceId: null, language: this.currentLanguage });
      };
      if (index === 0) show();
      else this._endingCodaTimers.push(setTimeout(show, Math.round(duration * index / keys.length)));
    });
  }

  _clearEndingIntro() {
    this._clearEndingCoda();
    if (this._endingIntroTimer) {
      clearTimeout(this._endingIntroTimer);
      this._endingIntroTimer = null;
    }
    this._endingIntroSession = null;
  }

  _cancelBGMFade() {
    if (this._bgmFadeTimer) {
      clearInterval(this._bgmFadeTimer);
      this._bgmFadeTimer = null;
    }
  }

  _fadeCurrentBGM(durationMs, options = {}) {
    const audio = this.bgmAudio;
    if (!audio) return;

    this._cancelBGMFade();

    let startVolume;
    try {
      startVolume = Number(audio.volume);
    } catch (e) {
      return;
    }
    if (!Number.isFinite(startVolume)) return;

    const total = Math.max(100, Number(durationMs) || 0);
    const stopAtEnd = options.stopAtEnd === true;
    const startedAt = performance.now();

    this._bgmFadeTimer = setInterval(() => {
      if (this.bgmAudio !== audio) {
        this._cancelBGMFade();
        return;
      }

      const elapsed = performance.now() - startedAt;
      const progress = Math.min(1, elapsed / total);
      const nextVolume = Math.max(0, startVolume * (1 - progress));

      try {
        audio.volume = nextVolume;
      } catch (e) {
        this._cancelBGMFade();
        return;
      }

      if (progress >= 1) {
        this._cancelBGMFade();
        if (stopAtEnd && this.bgmAudio === audio) {
          audio.pause();
        }
      }
    }, 80);
  }

  _startEndingIntro(track, profileKey, waitMs = 0) {
    this._clearEndingIntro();
    this._stopTypewriter();
    this.waitingForInput = false;
    document.getElementById('next-arrow').style.display = 'none';

    this.skipMode = false;
    this.autoMode = false;
    document.getElementById('btn-skip').classList.remove('active');
    document.getElementById('btn-auto').classList.remove('active');
    this._inputLocked = true;
    this._skipLocked = true;

    if (track && (this.currentBGM !== track || !this.bgmAudio || this.currentBGMLoop !== false)) {
      this.currentBGM = '';
      this._playBGM(track, { loop: false });
    } else if (!track && this.bgmAudio) {
      this._fadeCurrentBGM(waitMs);
    }

    this._applyEndingIntroStillFx();

    const delay = Math.max(0, Number(waitMs) || 0);
    const session = Symbol('endingIntro');
    this._endingIntroSession = session;
    const audio = track ? this.bgmAudio : null;
    const startedAt = performance.now();
    const elapsedMs = () => audio && !audio.error
      ? audio.currentTime * 1000 : performance.now() - startedAt;
    // Finish the 820ms still outro at the vocal entry, rather than adding
    // it after the instrumental intro. Sakura keeps her existing passage.
    const codaDuration = track ? Math.max(0, delay - 820) : delay;
    this._startEndingCoda(session, codaDuration, profileKey, elapsedMs);
    const finishIntro = () => {
      if (this._endingIntroSession !== session) return;
      if (elapsedMs() < codaDuration) {
        this._endingIntroTimer = setTimeout(finishIntro, 50);
        return;
      }
      this._endingIntroTimer = null;
      this._endingIntroSession = null;
      this._clearEndingCoda();
      this._showCredits(track, profileKey);
    };
    this._endingIntroTimer = setTimeout(finishIntro, codaDuration);
  }

  _skipCredits() {
    const roll = document.getElementById('credits-roll');
    if (this._creditsAnimEnd) {
      roll.removeEventListener('animationend', this._creditsAnimEnd);
      this._creditsAnimEnd = null;
    }
    roll.style.animation = 'none';
    this._endCredits();
  }

  _endCredits() {
    if (!this._creditsSession) return;
    this._clearCreditsPresentation();
    this._hideStill('instant');
    this._clearAllChars('instant');
    this._stopTypewriter();
    // Preserve the backlog, but never carry the outgoing message or image
    // into the playable epilogue while its first scene transition closes.
    this.currentText = '';
    this._prevSpeaker = null;
    this._dialogRow = 1;
    this._line1Text = '';
    document.getElementById('dialog-text').textContent = '';
    document.getElementById('char-name').textContent = '';
    document.getElementById('next-arrow').style.display = 'none';
    const background = document.getElementById('background');
    background.style.backgroundImage = '';
    background.style.background = '#000';
    this._stopBGM();
    this._inputLocked = false;
    this._skipLocked = false;
    document.getElementById('credits-roll').style.animation = 'none';
    document.getElementById('credits-roll').style.opacity = '0';
    // Prepare under the credits cover, then reveal the epilogue with the
    // same opening-only transition as a new chapter.
    this._nextSceneReveal = true;
    this._sceneEntryCover = () => document.getElementById('credits-screen').classList.add('hidden');
    this._executeNext();
    if (this._nextSceneReveal) {
      // BAD END has no following scene to prepare.
      this._nextSceneReveal = false;
      this._sceneEntryCover = null;
      document.getElementById('credits-screen').classList.add('hidden');
    }
  }

  // ============================================================
  //  エンディング
  // ============================================================
  _displayEnding(title, next = null) {
    this.voice.stop();
    this.voice.retainWindow([]);
    this._stopTypewriter();
    this.waitingForInput = false;
    this._trackEvent('vn_end', {
      scenario_stage: this._getAnalyticsStage(),
      scenario_label: this.currentLabel,
      command_index: this.currentIndex,
      ending_title: String(title || '').slice(0, 100),
      next_label: next || '',
    });

    // スキップ・オートも停止
    if (this.skipMode) {
      this.skipMode = false;
      document.getElementById('btn-skip').classList.remove('active');
    }
    if (this.autoMode) {
      this.autoMode = false;
      document.getElementById('btn-auto').classList.remove('active');
    }

    // メッセージウィンドウ・メニューバーをフェードアウト
    ['text-area', 'menu-bar'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.style.transition    = 'opacity 0.4s ease';
      el.style.opacity       = '0';
      el.style.pointerEvents = 'none';
    });
    // キャラをフェードアウト
    this._clearAllChars('fade_out');

    if (next) {
      const token = this._advanceToken;
      // 背景も暗転フェード（starPan開始までの間に旧背景が残らないよう）
      const bgEl = document.getElementById('background');
      bgEl.style.transition = 'opacity 0.6s ease';
      bgEl.style.opacity    = '0';
      // ── チャプター切り替え: ボタン不要、自動でstarPan ──
      setTimeout(() => {
        if (this._advanceToken !== token) return;
        this.tx.starPan(title, () => {
          if (this._advanceToken !== token) return;
          // canvas が非表示になった直後に旧背景・テキストを即クリア（一瞬残るちらつき防止）
          const bgEl = document.getElementById('background');
          bgEl.style.transition      = '';
          bgEl.style.opacity         = '1';
          bgEl.style.backgroundImage = '';
          bgEl.style.background      = '#08060f';

          const textEl   = document.getElementById('dialog-text');
          const nameBox  = document.getElementById('char-name-box');
          if (textEl)  textEl.textContent       = '';
          if (nameBox) {
            nameBox.classList.add('no-speaker');
            nameBox.style.display = '';
          }

          ['text-area', 'menu-bar'].forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.style.transition    = 'opacity 0.4s ease';
            el.style.opacity       = '1';
            el.style.pointerEvents = '';
          });
          this.tx.coverBlack();
          this._nextSceneReveal = true;
          this._gotoLabel(next);
        });
      }, 800);
    } else {
      // ── 最終エンディング: タイトルへ戻るボタンを表示 ──
      this._markGoodEndSeen(this._getGoodEndRouteFromEnding(title));
      this.soundMode.unlock();
      const endingEl = document.getElementById('ending-screen');
      endingEl.classList.remove('good-end-epilogue-bg');
      if (this.currentStill) {
        endingEl.classList.add('has-still');
      } else {
        endingEl.classList.remove('has-still');
      }
      if (['kotoha_epilogue', 'mahiru_epilogue', 'sakura_epilogue'].includes(this.currentStill) && /Good End/.test(title)) {
        endingEl.classList.add('good-end-epilogue-bg');
      }
      setTimeout(() => {
        document.getElementById('ending-title').textContent = title.replace(/\s*—\s*/g, '\n— ');
        document.getElementById('btn-next-chapter').classList.add('hidden');
        endingEl.classList.remove('hidden');
      }, 1200);
    }
  }

  _continueToNextChapter() {
    // 現在は最終エンディングのみ使用（チャプター切り替えは_displayEndingで自動化）
    document.getElementById('ending-screen').classList.add('hidden');
  }

  // ============================================================
  //  タイトルに戻る
  // ============================================================
  _returnFromEndingToTitle() {
    const endingEl = document.getElementById('ending-screen');
    this._stopAllSE();
    this._nextChapterLabel = null;

    if (!endingEl || endingEl.classList.contains('hidden')) {
      this._resetGameState();
      this._showTitleScreen();
      return;
    }
    if (endingEl.classList.contains('ending-exit')) return;

    const stillEl = document.getElementById('still-layer');
    if (stillEl && this.currentStill) {
      stillEl.classList.add('ending-return-still');
    }

    endingEl.classList.add('ending-exit');
    setTimeout(() => {
      this._resetGameState();
      this._showTitleScreen();
      const titleEl = document.getElementById('title-screen');
      if (titleEl) {
        titleEl.classList.add('title-return-reveal');
        setTimeout(() => titleEl.classList.remove('title-return-reveal'), 1800);
      }
    }, 2800);
  }

  _returnToTitle() {
    this._showConfirm(
      this._t('returnTitleConfirm'),
      () => {
        this._stopAllSE();
        this._nextChapterLabel = null;
        this._resetGameState();
        this._showTitleScreen();
      }
    );
  }

  // ============================================================
  //  設定
  // ============================================================
  _openSettings() {
    this._pauseForVoiceModal({ keepVoice: true });
    this._applyStaticI18n();
    document.querySelectorAll('#language-options .settings-opt').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.language === this.currentLanguage);
      btn.onclick = () => {
        const next = btn.dataset.language;
        if (next === this.currentLanguage) return;
        const change = () => this._setLanguage(next, { returnToTitle: true });
        if (this._gameActive) {
          document.getElementById('settings-modal').classList.add('hidden');
          this._showConfirm(this._t('languageSwitchConfirm'), change);
        } else {
          change();
        }
      };
    });

    // オート速度
    const currentDelay = VN_CONFIG.settings.autoDelay;
    document.querySelectorAll('#auto-speed-options .settings-opt').forEach(btn => {
      const delay = parseInt(btn.dataset.delay, 10);
      btn.classList.toggle('active', delay === currentDelay);
      btn.onclick = () => {
        VN_CONFIG.settings.autoDelay = delay;
        localStorage.setItem('vn_auto_delay', delay);
        document.querySelectorAll('#auto-speed-options .settings-opt')
          .forEach(b => b.classList.toggle('active', parseInt(b.dataset.delay, 10) === delay));
      };
    });

    // 文字表示速度
    const currentSpeed = VN_CONFIG.settings.typeSpeed;
    document.querySelectorAll('#type-speed-options .settings-opt').forEach(btn => {
      const speed = parseInt(btn.dataset.speed, 10);
      btn.classList.toggle('active', speed === currentSpeed);
      btn.onclick = () => {
        if (this._skipLocked || this._inputLocked) return;
        VN_CONFIG.settings.typeSpeed = speed;
        localStorage.setItem('vn_type_speed', speed);
        document.querySelectorAll('#type-speed-options .settings-opt')
          .forEach(b => b.classList.toggle('active', parseInt(b.dataset.speed, 10) === speed));
      };
    });

    // BGM音量スライダー
    const bgmSlider = document.getElementById('bgm-volume-slider');
    const bgmVal    = document.getElementById('bgm-volume-value');
    bgmSlider.value = Math.round(VN_CONFIG.settings.bgmVolume * 100);
    bgmVal.textContent = bgmSlider.value;
    bgmSlider.oninput = () => {
      const v = parseInt(bgmSlider.value, 10) / 100;
      VN_CONFIG.settings.bgmVolume = v;
      localStorage.setItem('vn_bgm_volume', v);
      bgmVal.textContent = bgmSlider.value;
      if (this.bgmAudio) try { this.bgmAudio.volume = v; } catch (e) {}
    };

    // SE音量スライダー
    const seSlider = document.getElementById('se-volume-slider');
    const seVal    = document.getElementById('se-volume-value');
    seSlider.value = Math.round(VN_CONFIG.settings.seVolume * 100);
    seVal.textContent = seSlider.value;
    seSlider.oninput = () => {
      const v = parseInt(seSlider.value, 10) / 100;
      VN_CONFIG.settings.seVolume = v;
      localStorage.setItem('vn_se_volume', v);
      seVal.textContent = seSlider.value;
    };

    const voiceSlider = document.getElementById('voice-volume-slider');
    const voiceValue = document.getElementById('voice-volume-value');
    voiceSlider.value = Math.round(this.voice.volume * 100);
    voiceValue.textContent = voiceSlider.value;
    voiceSlider.oninput = () => {
      this.voice.setVolume(Number(voiceSlider.value) / 100);
      VN_CONFIG.settings.voiceVolume = this.voice.volume;
      localStorage.setItem('vn_voice_volume', this.voice.volume);
      voiceValue.textContent = voiceSlider.value;
    };

    const opacitySlider = document.getElementById('window-opacity-slider');
    const opacityValue = document.getElementById('window-opacity-value');
    opacitySlider.value = Math.round((1 - VN_CONFIG.settings.windowOpacity) * 100);
    opacityValue.textContent = opacitySlider.value + '%';
    opacitySlider.oninput = () => {
      this._setWindowOpacity(1 - Number(opacitySlider.value) / 100);
      localStorage.setItem('vn_window_opacity', this._windowOpacity);
      opacityValue.textContent = opacitySlider.value + '%';
    };
    const previewBackground = document.getElementById(this.currentStill ? 'still-layer' : 'background');
    document.getElementById('window-opacity-preview').style.backgroundImage = previewBackground.style.backgroundImage;
    this._setWindowColor(this.windowColor || 'reset');

    // 文字サイズ
    const currentFontSize = parseInt(
      getComputedStyle(document.documentElement).getPropertyValue('--vn-font-size') || '26', 10
    );
    document.querySelectorAll('#font-size-options .settings-opt').forEach(btn => {
      const size = parseInt(btn.dataset.size, 10);
      btn.classList.toggle('active', size === currentFontSize);
      btn.onclick = () => {
        document.documentElement.style.setProperty('--vn-font-size', size + 'px');
        localStorage.setItem('vn_font_size', size);
        document.querySelectorAll('#font-size-options .settings-opt')
          .forEach(b => b.classList.toggle('active', parseInt(b.dataset.size, 10) === size));
      };
    });

    // ２行表示モード
    document.querySelectorAll('#chain-mode-options .settings-opt').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.chain === this._chainMode);
      btn.onclick = () => {
        this._chainMode = btn.dataset.chain;
        localStorage.setItem('vn_chain_mode', this._chainMode);
        // モード変更時は行状態をリセット
        this._prevSpeaker   = null;
        this._dialogRow     = 1;
        this._line1Text     = '';
        this._line1Emphasis = null;
        this._applyTextLayoutMode();
        document.querySelectorAll('#chain-mode-options .settings-opt')
          .forEach(b => b.classList.toggle('active', b.dataset.chain === this._chainMode));
      };
    });

    // スキップ対象（すべて / 既読のみ）
    const skipVal = () => (this._skipReadOnly ? 'read' : 'all');
    document.querySelectorAll('#skip-mode-options .settings-opt').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.skip === skipVal());
      btn.onclick = () => {
        this._skipReadOnly = (btn.dataset.skip === 'read');
        if (this.skipMode && !this._skipReadOnly) this.playHistory?.markAllSkip();
        localStorage.setItem('vn_skip_read_only', this._skipReadOnly ? 'true' : 'false');
        document.querySelectorAll('#skip-mode-options .settings-opt')
          .forEach(b => b.classList.toggle('active', b.dataset.skip === skipVal()));
      };
    });

    // ウィンドウカラーパレット
    const currentPalette = localStorage.getItem('vn_window_palette') || 'default';
    document.querySelectorAll('#palette-options .palette-swatch').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.palette === currentPalette);
      btn.onclick = () => {
        this._applyWindowPalette(btn.dataset.palette);
        localStorage.setItem('vn_window_palette', btn.dataset.palette);
        document.querySelectorAll('#palette-options .palette-swatch')
          .forEach(b => b.classList.toggle('active', b.dataset.palette === btn.dataset.palette));
      };
    });

    document.getElementById('settings-modal').classList.remove('hidden');
  }

  _applyWindowPalette(palette) {
    const PALETTES = {
      default: { textBox: 'rgba(8, 3, 20, 0.80)',  nameBox: 'rgba(12, 4, 24, 0.80)' },
      navy:    { textBox: 'rgba(3, 8, 40, 0.85)',   nameBox: 'rgba(4, 10, 50, 0.88)' },
      forest:  { textBox: 'rgba(3, 22, 10, 0.85)',  nameBox: 'rgba(4, 28, 14, 0.88)' },
      sepia:   { textBox: 'rgba(24, 14, 4, 0.85)',  nameBox: 'rgba(30, 18, 6, 0.88)' },
      black:   { textBox: 'rgba(0, 0, 0, 0.92)',    nameBox: 'rgba(5, 5, 5, 0.95)'  },
    };
    const p = PALETTES[palette] || PALETTES.default;
    // COLORS.reset を上書きして以降の _setWindowColor('reset') に反映
    this._paletteReset = p;
    // 現在 reset 状態なら即時反映
    if (!this.windowColor || this.windowColor === 'reset') {
      this._setWindowColor('reset');
    }
  }

  // ============================================================
  //  CG ギャラリー
  // ============================================================
  _openGallery() {
    const content = document.getElementById('gallery-content');
    const list    = VN_CONFIG.cgList || [];
    if (list.length === 0) {
      content.innerHTML = `<p style="color:rgba(255,255,255,0.4);text-align:center;margin-top:40px;">${this._t('galleryEmpty')}</p>`;
      document.getElementById('gallery-modal').classList.remove('hidden');
      return;
    }

    const seenCount = list.filter(it => this.seenStills.has(it.key)).length;
    let html = `<div class="cg-total-count">${seenCount} / ${list.length}</div>`;
    html += `<div class="cg-grid">`;
    for (const item of list) {
      const label = this._getStillLabel(item.key);
      if (this.seenStills.has(item.key)) {
        html += `<div class="cg-thumb unlocked" data-key="${item.key}" title="${label}">
          <div class="cg-thumb-img" style="background-image:url('${this._getStillAssetPath(item.key)}')"></div>
          <div class="cg-thumb-label">${label}</div>
        </div>`;
      } else {
        html += `<div class="cg-thumb locked">
          <div class="cg-thumb-img cg-thumb-locked">？</div>
          <div class="cg-thumb-label cg-label-locked">？？？</div>
        </div>`;
      }
    }
    html += `</div>`;
    content.innerHTML = html;

    content.querySelectorAll('.cg-thumb.unlocked').forEach(el => {
      el.addEventListener('click', () => this._openGalleryViewer(el.dataset.key));
    });

    document.getElementById('gallery-modal').classList.remove('hidden');
  }

  _openGalleryViewer(key) {
    const existing = document.getElementById('gallery-viewer');
    if (existing) existing.remove();

    const viewer = document.createElement('div');
    viewer.id = 'gallery-viewer';
    viewer.innerHTML = `
      <div id="gallery-viewer-bg"></div>
      <div id="gallery-viewer-img" style="background-image:url('${this._getStillAssetPath(key)}')"></div>
      <button id="gallery-viewer-close">✕</button>
    `;
    document.body.appendChild(viewer);

    const close = () => viewer.remove();
    viewer.querySelector('#gallery-viewer-close').addEventListener('click', close);
    viewer.querySelector('#gallery-viewer-bg').addEventListener('click', close);
  }

  // ============================================================
  //  モーダルを開く (汎用)
  // ============================================================
  _openModal(id) {
    document.getElementById(id).classList.remove('hidden');
  }

  // ============================================================
  //  BGM / SE
  // ============================================================
  _playBGM(track, options = {}) {
    const loop = options.loop !== false;
    if (this.currentBGM === track && this.currentBGMLoop === loop) return; // 同じ曲なら何もしない
    this._cancelBGMFade();
    this.currentBGM = track;
    this.currentBGMLoop = loop;

    // 直前のBGMを即座に停止
    // ※フェードアウト(setInterval)は iOS で audio.volume が read-only なため
    //   volume が 0 に達せず pause() が呼ばれずに BGM が積み重なるバグの原因
    if (this.bgmAudio) {
      this.bgmAudio.pause();
      this.bgmAudio = null;
    }

    const audio = new Audio(this._assetURL(`assets/audio/bgm/${track}`));
    audio.loop = loop;
    // iOS では volume は read-only のため 0 セットが効かない場合があるが
    // play() 後にフェードインを試みる（失敗しても音は出る）
    try { audio.volume = 0; } catch (e) { /* iOS read-only 無視 */ }
    this.bgmAudio = audio;

    const startFadeIn = () => {
      const target = VN_CONFIG.settings.bgmVolume;
      // 一度 volume を変更して iOS の read-only を検出
      try { audio.volume = 0; } catch (e) { return; } // 例外 = read-only → フェード不要
      const before = audio.volume;
      audio.volume = 0.01;
      if (audio.volume === before) return; // 変化なし = iOS read-only → フェード不要
      audio.volume = 0;
      const timer = setInterval(() => {
        if (!this.bgmAudio || this.bgmAudio !== audio) { clearInterval(timer); return; }
        try {
          audio.volume = Math.min(target, audio.volume + 0.05);
        } catch (e) { clearInterval(timer); return; }
        if (audio.volume >= target) clearInterval(timer);
      }, 80);
    };

    audio.play().then(startFadeIn).catch(() => {
      // 自動再生ブロック時は最初のクリックで再生
      // ガード必須: 別のBGMに切り替わっていたらこのAudioは再生しない
      const resume = () => {
        if (this.bgmAudio !== audio) { document.removeEventListener('click', resume); return; }
        audio.play().then(startFadeIn).catch(() => {});
        document.removeEventListener('click', resume);
      };
      document.addEventListener('click', resume);
    });
  }

  _stopBGM() {
    this._cancelBGMFade();
    this.currentBGM = '';
    this.currentBGMLoop = true;
    if (this.bgmAudio) {
      this.bgmAudio.pause();
      this.bgmAudio = null;
    }
  }

  _playSE(file, loop = false) {
    try {
      const audio = new Audio(this._assetURL(`assets/audio/se/${file}`));
      audio.volume = VN_CONFIG.settings.seVolume;
      audio.loop = loop;
      this.seAudios.push(audio);
      if (!loop) {
        audio.addEventListener('ended', () => {
          this.seAudios = this.seAudios.filter(a => a !== audio);
        });
      }
      audio.play().catch(() => {});
    } catch (e) {}
  }

  _stopAllSE() {
    this.seAudios.forEach(a => { a.pause(); a.currentTime = 0; });
    this.seAudios = [];
  }

  // ============================================================
  //  カスタムカーソル
  // ============================================================
  _initCursor() {
    if (this._isTouchDevice) return;

    const cursor = document.createElement('div');
    cursor.id = 'custom-cursor';
    cursor.innerHTML = '<div class="cursor-ring"></div><div class="cursor-core"></div>';
    document.body.appendChild(cursor);

    const sparkleColors = ['#ffb8e2', '#e090ff', '#ffffff', '#ffccee', '#bb88ff'];
    let lastSparkle = 0;

    document.addEventListener('mousemove', (e) => {
      cursor.style.left = e.clientX + 'px';
      cursor.style.top  = e.clientY + 'px';

      const now = Date.now();
      if (now - lastSparkle < 55) return;
      lastSparkle = now;

      const sp = document.createElement('div');
      sp.className  = 'cursor-sparkle';
      sp.style.left = e.clientX + 'px';
      sp.style.top  = e.clientY + 'px';
      sp.style.background = sparkleColors[Math.floor(Math.random() * sparkleColors.length)];
      const angle = Math.random() * Math.PI * 2;
      const dist  = Math.random() * 18 + 6;
      sp.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
      sp.style.setProperty('--dy', `${Math.sin(angle) * dist}px`);
      document.body.appendChild(sp);
      setTimeout(() => sp.remove(), 620);
    });
  }

  _spawnTouchParticles(clientX, clientY) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const gameScreen = document.getElementById('game-screen');
    if (!gameScreen) return;

    const rect = gameScreen.getBoundingClientRect();
    const scaleX = rect.width  ? gameScreen.offsetWidth  / rect.width  : 1;
    const scaleY = rect.height ? gameScreen.offsetHeight / rect.height : 1;
    const x = (clientX - rect.left) * scaleX;
    const y = (clientY - rect.top)  * scaleY;
    const count = 6 + Math.floor(Math.random() * 5);
    const colors = ['#fff6fc', '#ffd5ee', '#ffb6dd', '#e7c6ff', '#fff0a8'];

    for (let i = 0; i < count; i++) {
      const star = document.createElement('span');
      star.className = 'touch-star';
      star.textContent = '✦';
      star.style.left = `${x}px`;
      star.style.top = `${y}px`;
      star.style.color = colors[Math.floor(Math.random() * colors.length)];
      star.style.fontSize = `${18 + Math.random() * 14}px`;
      star.style.setProperty('--dx', `${(Math.random() - 0.5) * 92}px`);
      star.style.setProperty('--dy', `${-24 - Math.random() * 56}px`);
      star.style.setProperty('--rot', `${(Math.random() - 0.5) * 160}deg`);
      star.addEventListener('animationend', () => star.remove(), { once: true });
      setTimeout(() => { if (star.isConnected) star.remove(); }, 900);
      gameScreen.appendChild(star);
    }
  }

  // ============================================================
  //  DEBUG: チャプタージャンプメニュー (後で削除)
  // ============================================================
  _openDebugMenu() {
    // 既存パネルがあれば閉じる
    const existing = document.getElementById('debug-jump-overlay');
    if (existing) { existing.remove(); return; }

    const chapters = [
      { label: 'Chapter 1 — 星の見えない夜空',   key: 'start' },
      { label: 'Chapter 2 — 笑顔の境界線',       key: 'chapter2_start' },
      { label: 'Chapter 3 — 遠くの音',           key: 'chapter3_start' },
      { label: 'Chapter 4 — 理由を集める日々',   key: 'chapter4_start' },
      { label: 'Chapter 5 — 水面の午後',         key: 'chapter5_start' },
      { label: 'Chapter 6 — それぞれの放課後',   key: 'chapter6_start' },
      { label: 'Chapter 7 — 重なる孤独',         key: 'chapter7_start' },
      { label: 'Chapter 8 — 選ぶということ',     key: 'chapter8_start' },
      { label: '── 分岐: さくらルート',           key: 'sakura_interlude' },
      { label: '── 分岐: ことはルート',           key: 'kotoha_interlude' },
      { label: '── 分岐: まひるルート',           key: 'mahiru_interlude' },
      { label: 'まひる Ch10 — 屋上を発見',       key: 'mahiru_ch10_start' },
      { label: 'まひる Ch10 — 屋上へ走る演出',   key: 'mahiru_ch10_run' },
      { label: '── バッドエンド',                 key: 'bad_end_common' },
    ];

    // サブキャラが登場するシーン（デバッグ確認用）。ラベル先頭にジャンプ。
    const subcharScenes = [
      { label: 'Ch1 朝の校門',       who: '延原（初登場・プリント）',          key: 'chapter1_morning_gate' },
      { label: 'Ch1 ホームルーム',   who: '担任・延原（連絡＋傘ネタ）・転入生', key: 'chapter1_homeroom' },
      { label: 'Ch1 最後の教室',     who: '慎（回想・夕方の教室）',            key: 'chapter1_last_classroom' },
      { label: 'Ch2 体育',           who: '延原（体操服・PE）',                key: 'chapter2_pe' },
      { label: 'Ch3 朝の教室',       who: '延原＋クラス男・担任（丸投げ）',     key: 'chapter3_start' },
      { label: 'Ch3 昼休み（屋上前）', who: '自販機天丼①（売切）',             key: 'chapter3_lunch' },
      { label: 'Ch3 図書室',         who: 'クラスメイト女（誤読）',            key: 'chapter3_library' },
      { label: 'Ch4 帰り道（章末）', who: '慎（回想・スチル）',                key: 'chapter4_end' },
      { label: 'Ch5 まひる窓辺',     who: '自販機天丼②（最後の一本）',        key: 'chapter5_mahiru_window' },
      { label: 'Ch5 帰り道（章末）', who: '延原（荷物・倒れてから〜）',        key: 'chapter5_end' },
      { label: 'Ch6 さくら体育館',   who: 'バド部員A/B・橋本先輩',             key: 'chapter6_sakura_gym' },
      { label: 'Ch6 商店街（ことは前）', who: '延原（実家手伝い・素）',          key: 'chapter6_kotoha_piano' },
      { label: 'Ch7 朝',             who: '自販機天丼③（達観オチ）',          key: 'chapter7_start' },
      { label: 'Ch7 文化祭前日昼',   who: '担任（傘14本・着地）',              key: 'chapter7_festival_lunch' },
      { label: 'Ch7 文化祭準備',     who: '延原×2・実行委員・クラス男',        key: 'chapter7_festival' },
      { label: 'Ch8 当日朝',         who: '延原（会計係）',                    key: 'chapter8_start' },
      { label: 'Ch8 開場',           who: '担任（雨天連絡）・バド部員（反転）', key: 'chapter8_festival_open' },
      { label: 'Ch8 さくらカフェ',   who: 'クラスメイト女（助けて→助け返す）', key: 'chapter8_sakura_cafe' },
      { label: 'Ch8 分岐前',         who: '実行委員・延原（こっちは俺がやる）', key: 'chapter8_branch' },
    ];

    const overlay = document.createElement('div');
    overlay.id = 'debug-jump-overlay';
    overlay.style.cssText = [
      'position:fixed;inset:0;z-index:1000000;',
      'background:rgba(0,0,0,.78);',
      'display:flex;flex-direction:column;align-items:center;justify-content:flex-start;gap:8px;',
      'overflow-y:auto;padding:24px 12px;',
    ].join('');

    const title = document.createElement('div');
    title.textContent = '⚙ DEBUG: チャプタージャンプ';
    title.style.cssText = 'color:#ff8;font-size:1.1em;font-family:monospace;margin-bottom:8px;';
    overlay.appendChild(title);

    for (const ch of chapters) {
      const btn = document.createElement('button');
      btn.textContent = ch.label;
      btn.style.cssText = [
        'width:340px;padding:10px 20px;',
        'background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.25);',
        'color:#eee;font-size:.95em;font-family:monospace;cursor:pointer;',
        'transition:background .15s;',
      ].join('');
      btn.onmouseenter = () => { btn.style.background = 'rgba(255,255,180,.18)'; };
      btn.onmouseleave = () => { btn.style.background = 'rgba(255,255,255,.08)'; };
      btn.addEventListener('click', () => {
        overlay.remove();
        this._startFromLabel(ch.key);
      });
      overlay.appendChild(btn);
    }

    if (this.bonus?.debugEnabled) {
      const heading = document.createElement('div');
      heading.textContent = '── おまけ（全END不要・解放記録は変更しません）──';
      heading.style.cssText = 'color:#ffe0a8;font-family:monospace;margin:14px 0 4px;';
      overlay.appendChild(heading);
      for (const [key, name] of [
        ['bonus_start', 'おまけを最初から（注意画面あり）'],
        ['bonus_library', '図書室のFLASH'],
        ['bonus_table', 'ドタバタ麻雀'],
        ['bonus_board', '掲示板：VIP／英語版imageboard'],
        ['bonus_aa', 'やる夫・やらない夫'],
        ['bonus_yukkuri', 'ゆっくり解説'],
        ['bonus_nobuhara_round', '哲也なりきり／ツバメ返し（修正版）'],
        ['bonus_apology', '謝罪→爆発オチ（動画は最初から）'],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.bonusDebug = key;
        button.textContent = name;
        button.style.cssText = 'width:420px;max-width:90vw;padding:10px 16px;background:#342c22;color:#ffe0a8;border:1px solid #9c8355;cursor:pointer;';
        button.onclick = () => { overlay.remove(); this.bonus.startDebug(key); };
        overlay.appendChild(button);
      }
    }

    // ── サブキャラ登場シーン ──
    const subTitle = document.createElement('div');
    subTitle.textContent = '── サブキャラ登場シーン ──';
    subTitle.style.cssText = 'color:#9fe;font-size:.95em;font-family:monospace;margin:14px 0 4px;';
    overlay.appendChild(subTitle);

    for (const sc of subcharScenes) {
      const btn = document.createElement('button');
      btn.innerHTML = `${sc.label}<span style="opacity:.55;font-size:.78em;margin-left:8px;">${sc.who}</span>`;
      btn.style.cssText = [
        'width:420px;padding:8px 16px;text-align:left;',
        'background:rgba(120,220,200,.06);border:1px solid rgba(150,230,210,.25);',
        'color:#dfe;font-size:.9em;font-family:monospace;cursor:pointer;',
        'transition:background .15s;',
      ].join('');
      btn.onmouseenter = () => { btn.style.background = 'rgba(150,230,210,.18)'; };
      btn.onmouseleave = () => { btn.style.background = 'rgba(120,220,200,.06)'; };
      btn.addEventListener('click', () => {
        overlay.remove();
        this._startFromLabel(sc.key);
      });
      overlay.appendChild(btn);
    }

    const closeBtn = document.createElement('button');
    closeBtn.textContent = '閉じる';
    closeBtn.style.cssText = [
      'margin-top:12px;padding:6px 24px;',
      'background:transparent;border:1px solid rgba(255,255,255,.3);',
      'color:rgba(255,255,255,.5);font-family:monospace;cursor:pointer;',
    ].join('');
    closeBtn.addEventListener('click', () => overlay.remove());
    overlay.appendChild(closeBtn);

    // オーバーレイ外クリックで閉じる
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });

    document.body.appendChild(overlay);
  }

  _startFromLabel(label) {
    document.getElementById('title-screen').classList.add('hidden');
    this.titleFx.stop();
    this._stopBGM();
    document.getElementById('game-screen').classList.remove('hidden');
    this._resetGameState();
    this._gameActive = true;
    // デバッグ用: ルート分岐以降のラベルには好感度を自動設定
    const favorPresets = {
      sakura_interlude:  { sakura_favor: 12 },
      kotoha_interlude:  { kotoha_favor: 12 },
      mahiru_interlude:  { mahiru_favor: 12 },
      chapter8_start:    { sakura_favor: 10, kotoha_favor: 10, mahiru_favor: 10 },
      chapter8_branch:   { sakura_favor: 10, kotoha_favor: 10, mahiru_favor: 10 },
    };
    if (favorPresets[label]) Object.assign(this.flags, favorPresets[label]);
    this._gotoLabel(label);
  }

  // ============================================================
  //  デバッグ: フラグモニター (F2 でトグル)
  // ============================================================
  _initDebugPanel() {
    const panel = document.createElement('div');
    panel.id = 'debug-flag-panel';
    panel.style.cssText = [
      'position:fixed;top:8px;right:8px;',
      'background:rgba(8,6,18,.93);',
      'color:#ccc;font-family:monospace;font-size:11px;',
      'border:1px solid rgba(120,100,200,.5);border-radius:6px;',
      'z-index:999999;display:none;',
      'width:260px;max-height:85vh;overflow-y:auto;',
      'box-shadow:0 4px 24px rgba(0,0,0,.6);',
      'user-select:none;',
    ].join('');
    document.body.appendChild(panel);

    document.addEventListener('keydown', (e) => {
      if (e.code === 'F2') {
        e.preventDefault();
        const titleVisible = !document.getElementById('title-screen').classList.contains('hidden');
        if (titleVisible) {
          const dbgBtn = document.getElementById('btn-debug');
          if (dbgBtn) dbgBtn.style.display = dbgBtn.style.display === 'none' ? '' : 'none';
        } else {
          const visible = panel.style.display !== 'none';
          panel.style.display = visible ? 'none' : 'block';
          if (!visible) this._debugUpdatePanel();
        }
      }
    });

    this._debugPanel = panel;
  }

  _debugUpdatePanel() {
    if (!VN_CONFIG.settings.debug) return;
    if (!this._debugPanel || this._debugPanel.style.display === 'none') return;

    const entries = Object.entries(this.flags);

    // 好感度フラグ（_favor / _affection）と真偽フラグに分類
    const favorKeys  = ['sakura_favor', 'kotoha_favor', 'mahiru_favor'];
    const numEntries = entries.filter(([k, v]) => typeof v === 'number' || (typeof v === 'string' && !isNaN(Number(v)) && v !== ''));
    const boolEntries = entries.filter(([k, v]) => v === true || v === false || v === 'true' || v === 'false');
    const otherEntries = entries.filter(([k, v]) =>
      !numEntries.find(e => e[0] === k) && !boolEntries.find(e => e[0] === k));

    const makeNumRow = ([k, v]) => {
      const num = Number(v);
      const isFavor = favorKeys.includes(k);
      const barMax = isFavor ? 100 : null;
      const bar = barMax !== null
        ? `<div style="height:3px;background:#222;border-radius:2px;margin:2px 0 4px;">` +
          `<div style="height:3px;width:${Math.min(num/barMax*100,100)}%;` +
          `background:linear-gradient(90deg,#9060d0,#e080ff);border-radius:2px;"></div></div>`
        : '';
      return `<div style="margin:3px 0;">` +
        `<div style="display:flex;justify-content:space-between;align-items:center;">` +
        `<span style="color:#aaa;">${k}</span>` +
        `<span style="display:flex;align-items:center;gap:4px;">` +
        `<button onclick="window._dbg.add('${k}',-1)" style="${btnS('#333')}">−</button>` +
        `<span style="color:#ffdd66;min-width:28px;text-align:center;">${num}</span>` +
        `<button onclick="window._dbg.add('${k}',1)"  style="${btnS('#333')}">＋</button>` +
        `</span></div>${bar}</div>`;
    };

    const makeBoolRow = ([k, v]) => {
      const bool = v === true || v === 'true';
      return `<div style="display:flex;justify-content:space-between;margin:3px 0;">` +
        `<span style="color:#aaa;">${k}</span>` +
        `<button onclick="window._dbg.toggle('${k}')" style="${btnS(bool ? '#1a3a1a' : '#2a1a1a')};color:${bool ? '#88ffaa' : '#ff8888'};">` +
        `${bool ? 'true' : 'false'}</button></div>`;
    };

    const makeOtherRow = ([k, v]) =>
      `<div style="display:flex;justify-content:space-between;margin:3px 0;">` +
      `<span style="color:#aaa;">${k}</span>` +
      `<span style="color:#ccc;">${v}</span></div>`;

    const section = (title, color, rows) => rows.length === 0 ? '' :
      `<div style="color:${color};border-bottom:1px solid rgba(255,255,255,.1);` +
      `padding:6px 12px 3px;font-size:10px;letter-spacing:.1em;">${title}</div>` +
      `<div style="padding:4px 12px 8px;">` + rows.map(r => r).join('') + `</div>`;

    const btnS = (bg) =>
      `background:${bg};border:1px solid rgba(255,255,255,.15);color:#ccc;` +
      `border-radius:3px;padding:1px 5px;cursor:pointer;font-size:10px;font-family:monospace;`;

    this._debugPanel.innerHTML =
      `<div style="padding:8px 12px;border-bottom:1px solid rgba(120,100,200,.3);` +
      `display:flex;justify-content:space-between;align-items:center;">` +
      `<span style="color:#c090ff;font-size:11px;letter-spacing:.05em;">⚙ DEBUG PANEL</span>` +
      `<span style="color:#555;font-size:10px;">F2</span></div>` +

      // 現在位置
      `<div style="padding:6px 12px;background:rgba(255,255,255,.04);` +
      `border-bottom:1px solid rgba(255,255,255,.07);font-size:10px;line-height:1.8;">` +
      `<span style="color:#6688cc;">label</span>  ${this.currentLabel}<br>` +
      `<span style="color:#6688cc;">index</span>  ${this.currentIndex}</div>` +

      // 好感度（数値フラグ）
      section('▸ 数値フラグ', '#ffcc44', numEntries.map(makeNumRow)) +

      // 真偽フラグ
      section('▸ 真偽フラグ', '#88aaff', boolEntries.map(makeBoolRow)) +

      // その他
      (otherEntries.length > 0 ? section('▸ その他', '#aaa', otherEntries.map(makeOtherRow)) : '') +

      (entries.length === 0 ? `<div style="padding:12px;color:#555;text-align:center;">フラグなし</div>` : '');

    // 操作ハンドラ
    window._dbg = {
      add: (key, delta) => {
        this.flags[key] = (Number(this.flags[key]) || 0) + delta;
        this._debugUpdatePanel();
      },
      toggle: (key) => {
        const cur = this.flags[key] === true || this.flags[key] === 'true';
        this.flags[key] = !cur;
        this._debugUpdatePanel();
      },
    };
  }

  // ============================================================
  //  流れ星 (タイトル画面)
  // ============================================================
  _createShootingStar() {
    const container = document.getElementById('shooting-stars');
    if (!container) return;
    const star     = document.createElement('div');
    star.className = 'shooting-star';
    const x        = Math.random() * 1000 + 150;
    const y        = Math.random() * 280;
    const length   = Math.random() * 90 + 55;
    const duration = (Math.random() * 0.5 + 0.7).toFixed(2);
    star.style.left   = `${x}px`;
    star.style.top    = `${y}px`;
    star.style.height = `${length}px`;
    star.style.setProperty('--dur', `${duration}s`);
    container.appendChild(star);
    setTimeout(() => star.remove(), parseFloat(duration) * 1000 + 300);
  }

  _scheduleShootingStars() {
    const spawn = () => {
      const title = document.getElementById('title-screen');
      if (title && !title.classList.contains('hidden')) {
        this._createShootingStar();
        if (Math.random() < 0.2) {
          setTimeout(() => this._createShootingStar(), 120 + Math.random() * 180);
        }
      }
      setTimeout(spawn, Math.random() * 4000 + 3000);
    };
    setTimeout(spawn, Math.random() * 1500 + 1500);
  }
}

// ============================================================
//  タイトル画面 Canvasエフェクト (星個別瞬き・雲流れ)
// ============================================================
class TitleEffectsCanvas {
  constructor() {
    this._canvas = null;
    this._ctx    = null;
    this._rafId  = null;
    this._t0     = 0;
    this._stars  = [];
    this._w      = 0;
    this._h      = 0;
  }

  start() {
    if (!this._canvas) {
      this._canvas = document.getElementById('title-canvas');
      if (!this._canvas) return;
      this._ctx = this._canvas.getContext('2d');
      window.addEventListener('resize', () => {
        this._resize();
        this._initStars();
      });
    }
    this.stop(); // 多重起動防止
    // display:none 解除直後はlayout reflowが終わっていないため
    // 1フレーム遅延してからサイズを取得する
    requestAnimationFrame(() => {
      this._resize();
      this._initStars();
      this._t0 = performance.now();
      const loop = (now) => {
        this._rafId = requestAnimationFrame(loop);
        this._draw(now);
      };
      this._rafId = requestAnimationFrame(loop);
    });
  }

  stop() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this._ctx) this._ctx.clearRect(0, 0, this._w, this._h);
  }

  _resize() {
    if (!this._canvas) return;
    const p = this._canvas.parentElement;
    const w = (p && p.clientWidth  > 0) ? p.clientWidth  : window.innerWidth;
    const h = (p && p.clientHeight > 0) ? p.clientHeight : window.innerHeight;
    this._w = this._canvas.width  = w;
    this._h = this._canvas.height = h;
  }

  _initStars() {
    this._stars = [];
    const topMargin = 70; // 上部の黒帯を避ける
    for (let i = 0; i < 55; i++) {
      this._stars.push({
        x:     Math.random() * this._w,
        y:     topMargin + Math.random() * (this._h - topMargin) * 0.88,
        r:     0.6 + Math.random() * 1.6,
        phase: Math.random() * Math.PI * 2,
        freq:  0.3 + Math.random() * 1.1,
        base:  0.2 + Math.random() * 0.4,
      });
    }
  }

  _draw(now) {
    const ctx = this._ctx;
    const t   = (now - this._t0) / 1000;
    ctx.clearRect(0, 0, this._w, this._h);

    // ── 星 (個別瞬き) ─────────────────────────────────────
    for (const s of this._stars) {
      const alpha = s.base + (1 - s.base) * 0.5 *
        (1 + Math.sin(t * s.freq * Math.PI * 2 + s.phase));
      ctx.save();
      ctx.globalAlpha = Math.min(1, alpha);
      if (s.r > 1.3) {
        const glow = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r * 3.5);
        glow.addColorStop(0, 'rgba(220,185,255,0.55)');
        glow.addColorStop(1, 'rgba(200,160,255,0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r * 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }
}

// ============================================================
//  トランジションCanvas（シーン・チャプター切り替え）
// ============================================================
class TransitionCanvas {
  constructor(canvasId) {
    this.canvas = document.getElementById(canvasId);
    this.ctx    = this.canvas ? this.canvas.getContext('2d') : null;
    this._resize();
    window.addEventListener('resize', () => this._resize());
    // The chapter card is not needed until the player starts reading.
    this._chapterBg = new Image();
  }

  prepareChapterBackground() {
    if (!this._chapterBg.src) this._chapterBg.src = typeof stellaAssetURL === 'function' ? stellaAssetURL('assets/images/bg/chapter_bg.png') : 'assets/images/bg/chapter_bg.png';
  }

  _resize() {
    if (!this.canvas) return;
    this.canvas.width  = this.canvas.offsetWidth  || 1280;
    this.canvas.height = this.canvas.offsetHeight || 720;
  }

  _clear() {
    if (this.ctx) this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  cancel() {
    this._animationToken = null;
    this._clear();
    if (this.canvas) {
      this.canvas.style.display = 'none';
      this.canvas.style.pointerEvents = 'none';
    }
  }

  _animate(duration, onFrame, onDone) {
    const token = Symbol('transition');
    this._animationToken = token;
    const start = performance.now();
    const tick = (now) => {
      if (this._animationToken !== token) return;
      const t = Math.min((now - start) / duration, 1);
      onFrame(t);
      if (t < 1) requestAnimationFrame(tick);
      else if (onDone) onDone();
    };
    requestAnimationFrame(tick);
  }

  _easeIn(t)    { return t * t; }
  _easeOut(t)   { return t * (2 - t); }
  _easeInOut(t) { return t < .5 ? 2*t*t : -1+(4-2*t)*t; }

  // ── ダイヤモンドトランジション（シーン切り替え） ───────────
  coverBlack() {
    if (!this.ctx) return;
    this.canvas.style.display = 'block';
    this.canvas.style.pointerEvents = 'auto';
    this._clear();
    this.ctx.fillStyle = '#000';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  diamond(duration, onSwap, onDone, { revealOnly = false } = {}) {
    if (!this.ctx) { onSwap(); if (onDone) onDone(); return; }
    const W = this.canvas.width, H = this.canvas.height;
    const SIZE = Math.min(W, H) / 7;
    // At 45 degrees both grid axes must span the projected width AND height.
    const span = (W + H) / Math.SQRT2;
    const cols = Math.ceil(span / SIZE) + 2;
    const rows = Math.ceil(span / SIZE) + 2;
    const hold = Math.min(150, duration * .2) / duration;
    const closeEnd = (1 - hold) / 2;
    const openStart = closeEnd + hold;
    let swapped = false;
    const ctx  = this.ctx;

    const draw = (progress) => {
      this._clear();
      ctx.fillStyle = '#000';
      if (progress >= 1) {
        ctx.fillRect(0, 0, W, H);
        return;
      }
      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.rotate(Math.PI / 4);
      const ox = -cols * SIZE / 2;
      const oy = -rows * SIZE / 2;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const delay = (c + r) / (cols + rows);
          const t = Math.max(0, Math.min(1, (progress - delay * .6) / .4));
          const s = (SIZE + 2) * t;
          ctx.fillRect(ox + c * SIZE + SIZE / 2 - s / 2, oy + r * SIZE + SIZE / 2 - s / 2, s, s);
        }
      }
      ctx.restore();
    };

    this.canvas.style.display = 'block';
    if (revealOnly) { draw(1); onSwap(); }
    this._animate(duration, t => {
      if (revealOnly) {
        draw(1 - this._easeOut(t));
      } else if (t < closeEnd) {
        draw(this._easeIn(t / closeEnd));
      } else {
        // Keep an opaque black frame while swapping the background.
        if (!swapped) {
          draw(1);
          swapped = true;
          onSwap();
        }
        draw(t <= openStart ? 1 : 1 - this._easeOut((t - openStart) / closeEnd));
      }
    }, () => {
      this._clear();
      this.canvas.style.display = 'none';
      if (onDone) onDone();
    });
  }

  // ── 星空パン（チャプター切り替え） ─────────────────────────
  starPan(title, onDone) {
    this.prepareChapterBackground();
    if (!this.ctx) { if (onDone) onDone(); return; }
    const W = this.canvas.width, H = this.canvas.height;
    const ctx = this.ctx;
    const img = this._chapterBg;

    const scale  = W / 1536;
    const dH     = 2752 * scale;
    const startY = -(dH - H);
    const endY   = 0;

    const drawBg = (y, alpha) => {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      if (img.complete && img.naturalWidth > 0) {
        ctx.drawImage(img, 0, y, W, dH);
      } else {
        const grd = ctx.createLinearGradient(0, 0, 0, H);
        grd.addColorStop(0,   '#03040f');
        grd.addColorStop(0.6, '#080c20');
        grd.addColorStop(1,   '#141828');
        ctx.fillStyle = grd;
        ctx.fillRect(0, 0, W, H);
      }
      ctx.restore();
    };

    const drawTitle = (alpha) => {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.textAlign = 'center';
      ctx.font = `${W * 0.028}px 'Shippori Mincho B1', 'Yu Mincho', 'YuMincho', 'Hiragino Mincho ProN', serif`;
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(100,120,255,0.5)';
      ctx.shadowBlur  = 18;
      ctx.fillText(title, W / 2, H * 0.5);
      ctx.shadowBlur  = 0;
      ctx.restore();
    };

    const drawTitleDissolve = (alpha, amount) => {
      const a = Math.max(0, Math.min(1, alpha));
      const spread = 8 + amount * 34;
      ctx.save();
      ctx.textAlign = 'center';
      ctx.font = `${W * 0.028}px 'Shippori Mincho B1', 'Yu Mincho', 'YuMincho', 'Hiragino Mincho ProN', serif`;
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(180,200,255,0.42)';
      ctx.shadowBlur = 22 + amount * 28;

      for (let i = 0; i < 12; i++) {
        const angle = (i / 12) * Math.PI * 2;
        const wave = Math.sin(amount * Math.PI + i) * 0.35 + 0.65;
        const dx = Math.cos(angle) * spread * wave;
        const dy = Math.sin(angle) * spread * wave * 0.46;
        ctx.globalAlpha = a * (0.08 + amount * 0.08);
        ctx.fillText(title, W / 2 + dx, H * 0.5 + dy);
      }

      if ('filter' in ctx) ctx.filter = `blur(${amount * 28}px)`;
      ctx.globalAlpha = a;
      ctx.fillText(title, W / 2, H * 0.5);
      ctx.restore();
    };

    const drawShootingStar = (progress) => {
      if (progress <= 0) return;
      const sx = W * 0.78, sy = H * 0.12;
      const ex = W * 0.22, ey = H * 0.38;
      const head = Math.min(progress, 1);
      const tail = Math.max(0, progress - 0.18);
      const hx = sx + (ex - sx) * head, hy = sy + (ey - sy) * head;
      const tx = sx + (ex - sx) * tail, ty = sy + (ey - sy) * tail;
      ctx.save();
      const grad = ctx.createLinearGradient(tx, ty, hx, hy);
      grad.addColorStop(0, 'rgba(180,200,255,0)');
      grad.addColorStop(1, 'rgba(255,255,255,0.95)');
      ctx.strokeStyle = grad;
      ctx.lineWidth   = 1.5;
      ctx.shadowColor = '#b0c8ff';
      ctx.shadowBlur  = 10;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy);
      ctx.stroke();
      if (head < 1) {
        ctx.beginPath();
        ctx.arc(hx, hy, 2, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.shadowBlur = 14;
        ctx.fill();
      }
      ctx.restore();
    };

    const PAN_DUR     = 2000;
    const TITLE_DUR   = 700;
    const HOLD_DUR    = 1200;
    const STAR_DUR    = 900;
    const FADEOUT_DUR = 1400;

    this.canvas.style.display       = 'block';
    this.canvas.style.pointerEvents = 'auto'; // 演出中のクリック貫通を防ぐ

    this._animate(PAN_DUR, t => {
      this._clear();
      drawBg(startY + (endY - startY) * this._easeInOut(t), Math.min(t * 5, 1));
    }, () => {
      this._animate(TITLE_DUR, t => {
        this._clear();
        drawBg(endY, 1);
        drawTitle(this._easeOut(t));
      }, () => {
        this._animate(HOLD_DUR + STAR_DUR, t => {
          this._clear();
          drawBg(endY, 1);
          drawTitle(1);
          drawShootingStar(Math.max(0, (t * (HOLD_DUR + STAR_DUR) - HOLD_DUR) / STAR_DUR) * 1.2);
        }, () => {
          this._animate(FADEOUT_DUR, t => {
            const ease = this._easeIn(t);
            this._clear();
            drawBg(endY, 1);
            drawTitleDissolve(1 - ease, ease);
          }, () => {
            this._clear();
            this.canvas.style.display       = 'none';
            this.canvas.style.pointerEvents = 'none';
            if (onDone) onDone();
          });
        });
      });
    });
  }
}

// ============================================================
//  Canvasエフェクトレイヤー
// ============================================================
class EffectsCanvas {
  constructor(canvasId) {
    this.canvas  = document.getElementById(canvasId);
    this.ctx     = this.canvas ? this.canvas.getContext('2d') : null;
    this.effect  = null;       // 現在のエフェクト名 ('sakura'|'rain'|'snow'|null)
    this.particles = [];
    this._shakeEl  = null;     // シェイク対象要素
    this._rafId    = null;
    this._resize();
    window.addEventListener('resize', () => this._resize());
    this._loop();
  }

  _resize() {
    if (!this.canvas) return;
    this.canvas.width  = this.canvas.offsetWidth  || window.innerWidth;
    this.canvas.height = this.canvas.offsetHeight || window.innerHeight;
  }

  // エフェクト設定 ('sakura'|'rain'|'snow'|'stop')
  setEffect(type) {
    if (type === 'stop') {
      this.effect    = null;
      this.particles = [];
    } else {
      this.effect    = type;
      this.particles = [];
    }
  }

  // 画面シェイク
  shake(strength, duration) {
    const target = document.getElementById('game-screen');
    if (!target) return;
    const start = performance.now();
    const animate = (now) => {
      const elapsed = now - start;
      if (elapsed >= duration) {
        target.style.transform = '';
        return;
      }
      const decay = 1 - elapsed / duration;
      const dx = (Math.random() * 2 - 1) * strength * decay;
      const dy = (Math.random() * 2 - 1) * strength * decay;
      target.style.transform = `translate(${dx}px,${dy}px)`;
      requestAnimationFrame(animate);
    };
    requestAnimationFrame(animate);
  }

  _spawnParticle() {
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (this.effect === 'sakura') {
      return {
        x:     Math.random() * w,
        y:     -10,
        size:  Math.random() * 6 + 4,
        speedX: (Math.random() - 0.4) * 1.2,
        speedY: Math.random() * 1.5 + 0.8,
        angle: Math.random() * Math.PI * 2,
        spin:  (Math.random() - 0.5) * 0.06,
        alpha: Math.random() * 0.5 + 0.5,
        color: `hsl(${Math.random() * 20 + 340},${Math.floor(Math.random()*20+70)}%,${Math.floor(Math.random()*10+80)}%)`,
      };
    } else if (this.effect === 'rain') {
      return {
        x:     Math.random() * w,
        y:     -20,
        size:  Math.random() * 10 + 8,
        speedX: 1.5,
        speedY: Math.random() * 8 + 12,
        alpha: Math.random() * 0.3 + 0.2,
      };
    } else if (this.effect === 'snow') {
      return {
        x:     Math.random() * w,
        y:     -10,
        size:  Math.random() * 4 + 2,
        speedX: (Math.random() - 0.5) * 0.8,
        speedY: Math.random() * 1.2 + 0.4,
        alpha: Math.random() * 0.5 + 0.5,
        sway:  Math.random() * 0.02,
        age:   0,
      };
    }
  }

  _drawParticle(p) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = p.alpha;
    if (this.effect === 'sakura') {
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle = p.color;
      // 花びら形（楕円）
      ctx.beginPath();
      ctx.ellipse(0, 0, p.size, p.size * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (this.effect === 'rain') {
      ctx.strokeStyle = 'rgba(174,214,241,0.7)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + p.speedX * 1.5, p.y + p.size);
      ctx.stroke();
    } else if (this.effect === 'snow') {
      ctx.fillStyle = '#fff';
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  _loop() {
    if (!this.ctx) return;
    const ctx  = this.ctx;
    const w    = this.canvas.width;
    const h    = this.canvas.height;

    ctx.clearRect(0, 0, w, h);

    if (this.effect) {
      // スポーン
      const maxParticles = this.effect === 'rain' ? 120 : 60;
      const spawnRate    = this.effect === 'rain' ? 5 : 1;
      if (this.particles.length < maxParticles) {
        for (let i = 0; i < spawnRate; i++) {
          this.particles.push(this._spawnParticle());
        }
      }

      // 更新・描画
      this.particles = this.particles.filter(p => {
        if (this.effect === 'sakura') {
          p.x     += p.speedX + Math.sin(p.age || 0) * 0.4;
          p.y     += p.speedY;
          p.angle += p.spin;
          p.age   = (p.age || 0) + 0.03;
        } else if (this.effect === 'rain') {
          p.x += p.speedX;
          p.y += p.speedY;
        } else if (this.effect === 'snow') {
          p.x += p.speedX + Math.sin(p.age) * 0.5;
          p.y += p.speedY;
          p.age += p.sway;
        }
        this._drawParticle(p);
        return p.y < h + 20;
      });
    }

    this._rafId = requestAnimationFrame(() => this._loop());
  }
}

// ============================================================
//  エンジン起動
// ============================================================
const engine = new VNEngine();
