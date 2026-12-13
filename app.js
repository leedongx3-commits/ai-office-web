/*!
 * ai-office-web — AI 비서실
 * 정적 파일만으로 동작하는 프런트엔드입니다. 비밀값은 두지 않습니다(config.js 참고).
 *  · 로그인: Google Identity Services ID 토큰 → POST /api/auth/google → 24시간 세션 토큰
 *  · 세션 토큰과 사용자 정보는 sessionStorage 에만 보관하고, API 가 401 이면 즉시 로그아웃합니다.
 */
(function () {
  'use strict';

  // ──────────────────────────────────────────────────────────────── 설정값
  var RAW_CONFIG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = 'ai-office.session';
  var THREAD_KEY = 'ai-office.desk-thread';
  var MODE_KEY = 'ai-office.room-mode';

  var POLL_DESK_MS = 25000; // 비서실 지시: 완료 응답 25초 폴링
  var POLL_ROOM_MS = 28000; // 채팅방: 피드 28초 동기화
  var DESK_THREAD_LIMIT = 60;
  var TIDY_KEEP = 8;

  var PEOPLE = {
    'agent-room': { name: '메타 뮤즈', initial: '뮤', cls: 'muse' },
    pickle: { name: '피클 AI', initial: '피', cls: 'pickle' },
    web: { name: '나', initial: '나', cls: 'me' }
  };

  var state = {
    session: null,
    tab: 'desk',
    desk: { target: 'agent-room', thread: [], polling: false, sending: false },
    room: {
      mode: 'single',
      turns: 4,
      target: 'agent-room',
      items: [],
      sig: null,
      syncing: false,
      sending: false,
      tidy: false
    },
    timers: { desk: 0, room: 0 },
    acked: Object.create(null),
    googleAttempts: 0,
    googleTimer: 0
  };

  // ──────────────────────────────────────────────────────────────── 작은 도구
  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function isPlaceholder(value) {
    var v = String(value || '').trim();
    if (!v) return true;
    return /YOUR_|your-relay|example\.com|^GOOGLE_CLIENT_ID$|^RELAY_BASE_URL$/i.test(v);
  }

  function googleClientId() {
    var v = String(RAW_CONFIG.GOOGLE_CLIENT_ID || '').trim();
    return isPlaceholder(v) ? '' : v;
  }

  function relayBaseUrl() {
    var v = String(RAW_CONFIG.RELAY_BASE_URL || '').trim().replace(/\/+$/, '');
    return isPlaceholder(v) ? '' : v;
  }

  function hhmm(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
    } catch (err) {
      return '';
    }
  }

  function readJson(key, fallback) {
    try {
      var raw = sessionStorage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (err) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* 저장 공간이 막혀 있어도 화면은 계속 동작합니다. */
    }
  }

  function removeKey(key) {
    try {
      sessionStorage.removeItem(key);
    } catch (err) {
      /* noop */
    }
  }

  function clearStorage() {
    try {
      sessionStorage.clear();
    } catch (err) {
      /* noop */
    }
  }

  function personOf(source) {
    return PEOPLE[source] || { name: source || '알 수 없음', initial: '?', cls: 'muse' };
  }

  function turnOf(item) {
    return Number(item && item.turn_index) || 1;
  }

  function maxTurnsOf(item) {
    return Number(item && item.max_turns) || 1;
  }

  function isMeeting(item) {
    return Boolean(item && item.meeting_id) && maxTurnsOf(item) >= 2;
  }

  /** 1턴 본문의 머리말(`[자동 회의 n/m] 주제`)을 떼고 주제 원문만 남깁니다. */
  function meetingTopic(item) {
    var topic = String((item && item.topic) || '').trim();
    if (topic) return topic;
    var raw = String((item && item.message) || '');
    var first = raw.split('\n')[0] || '';
    first = first.replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\]\s*/, '').trim();
    first = first.replace(/^주제\s*[:：]\s*/, '').trim();
    return first || raw.trim();
  }

  function isAtBottom(node) {
    return node.scrollHeight - node.scrollTop - node.clientHeight < 48;
  }

  function scrollToBottom(node) {
    node.scrollTop = node.scrollHeight;
  }

  function errorText(err) {
    if (!err) return '알 수 없는 오류가 났어요.';
    if (err.status === 0) return err.message || '중계 서버에 연결하지 못했어요.';
    if (err.status === 403) return '이 계정은 허용 목록(ALLOWED_EMAILS)에 없어요.';
    if (err.status === 404) return '해당 항목을 찾지 못했어요.';
    if (err.status === 409) return '이미 완료된 항목이에요.';
    if (err.status === 422) return '입력 값을 다시 확인해 주세요.';
    if (err.status === 429) return '요청이 너무 잦아요. 잠시 뒤 다시 시도해 주세요.';
    return err.detail || err.message || ('오류 ' + err.status);
  }

  function toast(message, kind) {
    var node = $('toast');
    node.textContent = String(message || '');
    node.classList.toggle('toast--error', kind === 'error');
    node.hidden = false;
    window.clearTimeout(toast._timer);
    toast._timer = window.setTimeout(function () {
      node.hidden = true;
    }, 3400);
  }

  // ──────────────────────────────────────────────────────────────── API 호출
  function ApiError(status, detail) {
    this.name = 'ApiError';
    this.status = status;
    this.detail = detail;
    this.message = detail || ('오류 ' + status);
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  async function api(path, options) {
    options = options || {};
    var base = relayBaseUrl();
    if (!base) throw new ApiError(0, 'config.js 의 RELAY_BASE_URL 이 설정되지 않았어요.');

    var headers = {};
    if (state.session && state.session.token) {
      headers.Authorization = 'Bearer ' + state.session.token;
    }
    var init = { method: options.method || 'GET', headers: headers, cache: 'no-store' };
    if (options.body !== undefined && options.body !== null) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    var res;
    try {
      res = await fetch(base + path, init);
    } catch (err) {
      throw new ApiError(0, '중계 서버에 연결하지 못했어요.');
    }

    if (res.status === 401) {
      handleUnauthorized();
      throw new ApiError(401, '세션이 만료되었어요. 다시 로그인해 주세요.');
    }

    var text = '';
    try {
      text = await res.text();
    } catch (err) {
      text = '';
    }
    var data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (err) {
        data = null;
      }
    }

    if (!res.ok) {
      var detail = data && data.detail ? data.detail : null;
      if (Array.isArray(detail)) {
        detail = detail
          .map(function (d) {
            return (d && (d.msg || d.message)) || JSON.stringify(d);
          })
          .join(' / ');
      } else if (detail && typeof detail === 'object') {
        detail = JSON.stringify(detail);
      }
      throw new ApiError(res.status, detail || '오류 ' + res.status);
    }
    return data;
  }

  // ──────────────────────────────────────────────────────────────── 세션
  function loadSession() {
    var saved = readJson(SESSION_KEY, null);
    if (!saved || !saved.token) return null;
    if (saved.expires_at && Date.now() > Number(saved.expires_at)) {
      removeKey(SESSION_KEY);
      return null;
    }
    return saved;
  }

  function saveSession(session) {
    writeJson(SESSION_KEY, session);
  }

  function handleUnauthorized() {
    stopTimers();
    state.session = null;
    state.desk.thread = [];
    state.room.items = [];
    state.room.sig = null;
    state.acked = Object.create(null);
    clearStorage();
    showGate('세션이 만료되었어요. 다시 로그인해 주세요.');
  }

  // ─────────────────────────────────────────────────────────── 로그인 게이트
  function showGate(message) {
    stopTimers();
    $('app').hidden = true;
    $('gate').hidden = false;
    $('gate-message').textContent = message || 'Google 계정으로 로그인해 주세요.';
    renderConfigNotices($('gate-config'));
    setupGoogle();
  }

  function renderConfigNotices(box) {
    var problems = [];
    if (!relayBaseUrl()) {
      problems.push('config.js 의 RELAY_BASE_URL 을 중계 서버 주소로 바꿔 주세요. (예: https://ai-office-relay.onrender.com)');
    }
    if (!googleClientId()) {
      problems.push('config.js 의 GOOGLE_CLIENT_ID 를 Google OAuth 웹 클라이언트 ID 로 바꿔 주세요.');
    }
    box.textContent = '';
    if (!problems.length) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.appendChild(el('strong', 'notice__title', '설정이 아직 비어 있어요'));
    problems.forEach(function (line) {
      box.appendChild(el('div', 'notice__line', line));
    });
  }

  function renderConfigBanner() {
    renderConfigNotices($('config-banner'));
  }

  function setupGoogle() {
    var buttonBox = $('google-button');
    var retry = $('gate-retry');
    buttonBox.textContent = '';
    window.clearTimeout(state.googleTimer);

    if (!googleClientId() || !relayBaseUrl()) {
      var blocked = el('button', 'gbtn gbtn--disabled', 'Google 로그인');
      blocked.type = 'button';
      blocked.disabled = true;
      buttonBox.appendChild(blocked);
      retry.hidden = true;
      return;
    }

    var gsi = window.google && window.google.accounts && window.google.accounts.id;
    if (!gsi) {
      state.googleAttempts += 1;
      if (state.googleAttempts > 14) {
        buttonBox.appendChild(
          el('p', 'gbtn-error', 'Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인한 뒤 다시 시도해 주세요.')
        );
        retry.hidden = false;
        return;
      }
      buttonBox.appendChild(el('p', 'gbtn-loading', 'Google 로그인을 준비하는 중이에요…'));
      retry.hidden = true;
      state.googleTimer = window.setTimeout(setupGoogle, 700);
      return;
    }

    state.googleAttempts = 0;
    retry.hidden = true;
    try {
      gsi.initialize({
        client_id: googleClientId(),
        callback: onGoogleCredential,
        ux_mode: 'popup',
        auto_select: false,
        cancel_on_tap_outside: true,
        locale: 'ko'
      });
    } catch (err) {
      buttonBox.appendChild(el('p', 'gbtn-error', 'Google 로그인 초기화에 실패했어요. GOOGLE_CLIENT_ID 를 확인해 주세요.'));
      return;
    }

    var width = Math.max(220, Math.min(320, (window.innerWidth || 360) - 88));
    try {
      gsi.renderButton(buttonBox, {
        type: 'standard',
        theme: 'filled_black',
        size: 'large',
        text: 'signin_with',
        shape: 'pill',
        logo_alignment: 'left',
        width: Math.round(width)
      });
    } catch (err) {
      buttonBox.appendChild(el('p', 'gbtn-error', 'Google 로그인 버튼을 만들지 못했어요. GOOGLE_CLIENT_ID 를 확인해 주세요.'));
    }
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    var base = relayBaseUrl();
    var message = $('gate-message');
    message.textContent = '로그인 확인 중…';
    $('google-button').textContent = '';

    var res;
    try {
      res = await fetch(base + '/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id_token: response.credential })
      });
    } catch (err) {
      message.textContent = '중계 서버에 연결하지 못했어요. RELAY_BASE_URL 을 확인해 주세요.';
      setupGoogle();
      return;
    }

    var data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }

    if (!res.ok || !data || !data.token) {
      if (res.status === 403) {
        message.textContent = '이 계정은 허용 목록(ALLOWED_EMAILS)에 없어요.';
      } else {
        var detail = data && data.detail ? data.detail : '오류 ' + res.status;
        message.textContent = String(detail);
      }
      setupGoogle();
      return;
    }

    var expiresIn = Number(data.expires_in) || 86400;
    var session = {
      token: data.token,
      expires_in: expiresIn,
      expires_at: Date.now() + expiresIn * 1000,
      email: data.email || '',
      name: data.name || '',
      picture: data.picture || ''
    };
    state.session = session;
    saveSession(session);
    enterApp('반가워요, ' + (session.name || session.email) + '님.');
  }

  // ─────────────────────────────────────────────────────────── 앱 시작/종료
  function enterApp(greeting) {
    $('gate').hidden = true;
    $('app').hidden = false;
    renderMe();
    renderConfigBanner();
    loadDeskThread();
    loadRoomMode();
    renderDesk();
    renderRoomComposer();
    showTab(state.tab || 'desk');
    startDeskTimer();
    pollDeskReplies();
    syncRoomFeed();
    if (greeting) toast(greeting);
  }

  function renderMe() {
    var s = state.session || {};
    var name = s.name || s.email || '나';
    $('me-name').textContent = name;
    $('me-email').textContent = s.email || '';
    $('me-initial').textContent = name.slice(0, 1) || '나';
    var photo = $('me-photo');
    if (s.picture) {
      photo.src = s.picture;
      photo.alt = name + ' 프로필 사진';
      photo.hidden = false;
      $('me-initial').hidden = true;
      photo.onerror = function () {
        photo.hidden = true;
        $('me-initial').hidden = false;
      };
    } else {
      photo.hidden = true;
      photo.removeAttribute('src');
      $('me-initial').hidden = false;
    }
  }

  function logout() {
    stopTimers();
    state.session = null;
    state.desk.thread = [];
    state.room.items = [];
    state.room.sig = null;
    state.acked = Object.create(null);
    clearStorage();
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (err) {
        /* noop */
      }
    }
    showGate('로그아웃했어요. 다시 이용하려면 로그인해 주세요.');
  }

  // ──────────────────────────────────────────────────────────── 탭 / 타이머
  function showTab(tab) {
    state.tab = tab === 'room' ? 'room' : 'desk';
    $('panel-desk').hidden = state.tab !== 'desk';
    $('panel-room').hidden = state.tab !== 'room';

    var deskBtn = $('tab-btn-desk');
    var roomBtn = $('tab-btn-room');
    deskBtn.classList.toggle('is-active', state.tab === 'desk');
    roomBtn.classList.toggle('is-active', state.tab === 'room');
    deskBtn.setAttribute('aria-selected', state.tab === 'desk' ? 'true' : 'false');
    roomBtn.setAttribute('aria-selected', state.tab === 'room' ? 'true' : 'false');

    if (state.tab === 'room') {
      startRoomTimer();
      syncRoomFeed();
    } else {
      stopRoomTimer();
      pollDeskReplies();
    }
  }

  function startDeskTimer() {
    stopDeskTimer();
    state.timers.desk = window.setInterval(pollDeskReplies, POLL_DESK_MS);
  }

  function stopDeskTimer() {
    if (state.timers.desk) {
      window.clearInterval(state.timers.desk);
      state.timers.desk = 0;
    }
  }

  function startRoomTimer() {
    stopRoomTimer();
    state.timers.room = window.setInterval(syncRoomFeed, POLL_ROOM_MS);
  }

  function stopRoomTimer() {
    if (state.timers.room) {
      window.clearInterval(state.timers.room);
      state.timers.room = 0;
    }
  }

  function stopTimers() {
    stopDeskTimer();
    stopRoomTimer();
  }

  // ─────────────────────────────────────────────────────── 탭 1 · 비서실 지시
  function loadDeskThread() {
    var saved = readJson(THREAD_KEY, []);
    state.desk.thread = Array.isArray(saved) ? saved.slice(-DESK_THREAD_LIMIT) : [];
  }

  function saveDeskThread() {
    writeJson(THREAD_KEY, state.desk.thread.slice(-DESK_THREAD_LIMIT));
  }

  function deskEntryToItem(entry) {
    return {
      id: entry.id,
      message: entry.message,
      source: entry.target,
      status: entry.status === 'done' ? 'done' : 'pending',
      reply: entry.reply || null,
      created_at: entry.created_at,
      replied_at: entry.replied_at || null,
      meeting_id: null,
      topic: null,
      turn_index: 1,
      max_turns: 1,
      turns_left: 0
    };
  }

  function renderDesk() {
    var thread = $('desk-thread');
    var stick = isAtBottom(thread);
    thread.textContent = '';

    if (!state.desk.thread.length) {
      thread.appendChild(
        emptyState('🗂', '아직 지시가 없어요.', '대상을 고르고 한 가지만 물어보세요. 답변은 이 화면에 도착해요.')
      );
    } else {
      state.desk.thread.forEach(function (entry) {
        var item = deskEntryToItem(entry);
        requestNode(item, {
          sending: entry.status === 'sending',
          failed: entry.status === 'failed'
        }).forEach(function (node) {
          thread.appendChild(node);
        });
        if (entry.status === 'done' && entry.reply) {
          replyNode(item).forEach(function (node) {
            thread.appendChild(node);
          });
        }
      });
    }

    updateDeskStatus();
    if (stick) scrollToBottom(thread);
  }

  function updateDeskStatus() {
    var pending = state.desk.thread.filter(function (entry) {
      return entry.status === 'pending' || entry.status === 'sending';
    }).length;
    setStatusLine($('desk-status'), pending);
  }

  async function sendDesk(text) {
    if (state.desk.sending) return;
    var target = state.desk.target;
    var entry = {
      id: 'local-' + Date.now(),
      target: target,
      message: text,
      status: 'sending',
      reply: null,
      created_at: new Date().toISOString(),
      replied_at: null
    };

    state.desk.thread.push(entry);
    state.desk.sending = true;
    saveDeskThread();
    renderDesk();
    scrollToBottom($('desk-thread'));
    setComposerBusy('desk', true);

    try {
      var item = await api('/api/muse-chat/send', {
        method: 'POST',
        body: { message: text, source: target, meeting_turns: 1 }
      });
      entry.id = item && item.id ? item.id : entry.id;
      entry.status = item && item.status === 'done' ? 'done' : 'pending';
      entry.created_at = (item && item.created_at) || entry.created_at;
      entry.reply = (item && item.reply) || null;
    } catch (err) {
      if (err.status === 401) {
        state.desk.thread = state.desk.thread.filter(function (e) {
          return e !== entry;
        });
      } else {
        entry.status = 'failed';
        toast(errorText(err), 'error');
      }
    } finally {
      state.desk.sending = false;
      saveDeskThread();
      renderDesk();
      setComposerBusy('desk', false);
    }
  }

  function applyReplyToDesk(item) {
    var entry = null;
    for (var i = 0; i < state.desk.thread.length; i += 1) {
      if (state.desk.thread[i].id === item.id) {
        entry = state.desk.thread[i];
        break;
      }
    }
    if (!entry) {
      entry = {
        id: item.id,
        target: item.source,
        message: item.message,
        status: 'done',
        reply: item.reply || '',
        created_at: item.created_at,
        replied_at: item.replied_at || null
      };
      state.desk.thread.push(entry);
      return;
    }
    entry.status = 'done';
    entry.reply = item.reply || '';
    entry.replied_at = item.replied_at || null;
  }

  /** 25초마다 미확인 완료 응답을 가져와 화면에 붙이고, 곧바로 ack 합니다. */
  async function pollDeskReplies() {
    if (!state.session || state.desk.polling) return;
    state.desk.polling = true;
    try {
      var replies = await api('/api/muse-chat/replies?acked=false&limit=50');
      if (!Array.isArray(replies) || !replies.length) return;

      var ids = replies.map(function (item) {
        return item.id;
      });
      var singles = replies.filter(function (item) {
        return !item.meeting_id && !state.acked[item.id];
      });
      singles.forEach(function (item) {
        state.acked[item.id] = true;
        applyReplyToDesk(item);
      });

      // 화면에 먼저 띄우고, 곧바로 확인 처리(ack)합니다. 회의 댓글은 채팅방에서 보이므로 함께 ack.
      if (singles.length) {
        saveDeskThread();
        renderDesk();
        toast('새 답변이 도착했어요.');
      }

      try {
        await api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } });
      } catch (err) {
        if (err.status === 401) return;
      }
    } catch (err) {
      if (err.status !== 401) {
        setStatusLine($('desk-status'), state.desk.thread.filter(isPendingEntry).length, errorText(err));
      }
    } finally {
      state.desk.polling = false;
    }
  }

  function isPendingEntry(entry) {
    return entry.status === 'pending' || entry.status === 'sending';
  }

  // ──────────────────────────────────────────────────── 탭 2 · 에이전트 채팅방
  function loadRoomMode() {
    var saved = readJson(MODE_KEY, null);
    if (saved && (saved.mode === 'meeting' || saved.mode === 'single')) {
      state.room.mode = saved.mode;
    }
    var turns = saved ? Number(saved.turns) : 0;
    state.room.turns = turns === 4 || turns === 6 || turns === 8 ? turns : 4;
  }

  function persistRoomMode() {
    writeJson(MODE_KEY, { mode: state.room.mode, turns: state.room.turns });
  }

  function renderRoomComposer() {
    var meeting = state.room.mode === 'meeting';
    var modeGroup = $('room-mode');
    Array.prototype.forEach.call(modeGroup.querySelectorAll('.seg__btn'), function (btn) {
      btn.classList.toggle('is-active', btn.dataset.mode === state.room.mode);
    });

    $('room-turns').hidden = !meeting;
    $('room-target').hidden = meeting;
    Array.prototype.forEach.call($('room-turns').querySelectorAll('.pill'), function (btn) {
      btn.classList.toggle('is-active', Number(btn.dataset.turns) === state.room.turns);
    });
    Array.prototype.forEach.call($('room-target').querySelectorAll('.seg__btn'), function (btn) {
      btn.classList.toggle('is-active', btn.dataset.source === state.room.target);
    });

    var input = $('room-input');
    if (meeting) {
      input.placeholder = state.room.turns + '턴 회의 주제를 입력하세요';
      $('room-hint').textContent =
        state.room.turns + '턴 회의 · 메타 뮤즈부터 시작해 피클 AI와 ' + state.room.turns / 2 + '번씩 주고받아요.';
    } else {
      input.placeholder = personOf(state.room.target).name + '에게 한 가지 물어보세요';
      $('room-hint').textContent = '1회 질문 · 답변이 도착하면 이 방에 말풍선으로 표시돼요.';
    }
  }

  function updateDeskPlaceholder() {
    $('desk-input').placeholder = personOf(state.desk.target).name + '에게 한 가지만 물어보세요';
  }

  async function syncRoomFeed() {
    if (!state.session || state.room.syncing) return;
    state.room.syncing = true;
    setSync('syncing');
    try {
      var items = await api('/api/agent-chat/feed?limit=200');
      state.room.items = Array.isArray(items) ? items : [];
      renderRoom();
      setSync('ok');
    } catch (err) {
      if (err.status === 401) {
        setSync('off');
        return;
      }
      setSync('error');
      if (!state.room.items.length) toast(errorText(err), 'error');
    } finally {
      state.room.syncing = false;
    }
  }

  function setSync(mode) {
    var dot = $('sync-dot');
    dot.className = 'sync sync--' + mode;
    var labels = {
      idle: '동기화 대기',
      ok: '방금 동기화됨',
      syncing: '동기화 중',
      error: '동기화 실패',
      off: '로그아웃 상태'
    };
    dot.title = labels[mode] || '';
    dot.setAttribute('aria-label', labels[mode] || '동기화 상태');
  }

  function renderRoom(force) {
    var thread = $('room-thread');
    var items = state.room.items || [];
    var sig = items
      .map(function (i) {
        return [i.id, i.status, i.turn_index, i.max_turns, i.reply ? i.reply.length : 0, i.replied_at || ''].join('|');
      })
      .join('~');

    if (!force && sig === state.room.sig) {
      updateRoomStatus();
      updateRoomCount();
      return;
    }
    state.room.sig = sig;

    var stick = isAtBottom(thread);
    thread.textContent = '';

    if (!items.length) {
      thread.appendChild(
        emptyState('💬', '대화방이 비어 있어요.', '아래에서 1회 질문을 보내거나 🤝 자동 회의를 시작해 보세요.')
      );
    } else {
      items.forEach(function (item) {
        buildItemNodes(item).forEach(function (node) {
          thread.appendChild(node);
        });
      });
    }

    applyTidy();
    updateRoomCount();
    updateRoomStatus();
    if (stick) scrollToBottom(thread);
  }

  function updateRoomCount() {
    $('room-count').textContent = state.room.items.length + '개 메시지';
    var note = $('tidy-note');
    if (!state.room.tidy) {
      note.hidden = true;
      return;
    }
    var total = countThreadNodes($('room-thread'));
    var hidden = Math.max(0, total - TIDY_KEEP);
    note.hidden = false;
    note.textContent =
      hidden > 0
        ? '최근 ' + TIDY_KEEP + '개만 보여요 · ' + hidden + '개 숨김 · 서버 데이터는 그대로 있어요'
        : '숨길 메시지가 없어요 · 서버 데이터는 그대로 있어요';
  }

  function updateRoomStatus() {
    var pending = (state.room.items || []).filter(function (item) {
      return item.status === 'pending';
    }).length;
    setStatusLine($('room-status'), pending);
  }

  function countThreadNodes(thread) {
    return Array.prototype.filter.call(thread.children, function (node) {
      return node.classList.contains('msg') || node.classList.contains('relay');
    }).length;
  }

  function toggleTidy() {
    state.room.tidy = !state.room.tidy;
    var btn = $('tidy');
    btn.classList.toggle('is-on', state.room.tidy);
    btn.setAttribute('aria-pressed', state.room.tidy ? 'true' : 'false');
    btn.textContent = state.room.tidy ? '↩︎ 되돌리기' : '🧹 정리';
    applyTidy();
    updateRoomCount();
    if (state.room.tidy) toast('화면에서만 접었어요. 서버 데이터는 그대로예요.');
  }

  function applyTidy() {
    var thread = $('room-thread');
    var nodes = Array.prototype.filter.call(thread.children, function (node) {
      return node.classList.contains('msg') || node.classList.contains('relay');
    });
    var cutoff = Math.max(0, nodes.length - TIDY_KEEP);
    nodes.forEach(function (node, index) {
      node.classList.toggle('is-tidy-hidden', state.room.tidy && index < cutoff);
    });
  }

  async function sendRoom(text) {
    if (state.room.sending) return;
    var meeting = state.room.mode === 'meeting';
    var body = {
      message: text,
      source: meeting ? 'agent-room' : state.room.target,
      meeting_turns: meeting ? state.room.turns : 1
    };

    state.room.sending = true;
    setComposerBusy('room', true);
    try {
      await api('/api/muse-chat/send', { method: 'POST', body: body });
      $('room-input').value = '';
      autoGrow($('room-input'));
      toast(meeting ? state.room.turns + '턴 회의를 시작했어요.' : '질문을 보냈어요.');
      await syncRoomFeed();
      scrollToBottom($('room-thread'));
    } catch (err) {
      if (err.status !== 401) toast(errorText(err), 'error');
    } finally {
      state.room.sending = false;
      setComposerBusy('room', false);
    }
  }

  // ────────────────────────────────────────────────────── 말풍선 DOM 만들기
  function emptyState(icon, title, sub) {
    var box = el('div', 'empty');
    box.appendChild(el('span', 'empty__icon', icon));
    box.appendChild(el('strong', null, title));
    box.appendChild(el('span', null, sub));
    return box;
  }

  function avatarEl(person, small) {
    return el('div', 'avatar avatar--' + person.cls + (small ? ' avatar--sm' : ''), person.initial);
  }

  function setStatusLine(node, pending, extra) {
    node.textContent = '';
    if (pending > 0) {
      node.hidden = false;
      node.appendChild(el('span', 'dotpulse'));
      node.appendChild(el('span', null, '다음 답변을 기다려요'));
      if (pending > 1) node.appendChild(el('span', 'statusline__count', pending + '건 대기'));
      return;
    }
    if (extra) {
      node.hidden = false;
      node.appendChild(el('span', null, extra));
      return;
    }
    node.hidden = true;
  }

  /** 내가 보낸 요청 말풍선(오른쪽 노랑). 회의 1턴은 머리말을 떼고 주제만 보여 줍니다. */
  function requestNode(item, opts) {
    opts = opts || {};
    var me = PEOPLE.web;
    var target = personOf(item.source);
    var meeting = isMeeting(item);
    var text = meeting ? meetingTopic(item) : String(item.message || '');

    var row = el('div', 'msg msg--right msg--me');
    row.appendChild(avatarEl(me));

    var body = el('div', 'msg__body');
    var nameRow = el('div', 'msg__name');
    nameRow.appendChild(el('strong', null, '나'));
    nameRow.appendChild(el('span', 'msg__to', '→ ' + target.name));
    body.appendChild(nameRow);
    body.appendChild(el('div', 'bubble bubble--me', text));

    var foot = el('div', 'msg__foot');
    if (meeting) foot.appendChild(el('span', 'chip chip--turn', '회의 ' + turnOf(item) + '/' + maxTurnsOf(item)));
    if (opts.failed) {
      foot.appendChild(el('span', 'chip chip--error', '전송 실패'));
    } else if (opts.sending || item.status === 'pending') {
      var stateRow = el('span', 'state');
      stateRow.appendChild(el('span', 'dotpulse'));
      stateRow.appendChild(el('span', null, opts.sending ? '보내는 중' : '답변 대기 중'));
      foot.appendChild(stateRow);
    }
    if (foot.childNodes.length) body.appendChild(foot);

    row.appendChild(body);
    return [row];
  }

  /** 상대 AI 말풍선(왼쪽). source 가 답한 상대입니다. */
  function replyNode(item) {
    var person = personOf(item.source);
    var row = el('div', 'msg msg--left msg--' + person.cls);
    row.appendChild(avatarEl(person));

    var body = el('div', 'msg__body');
    var nameRow = el('div', 'msg__name');
    nameRow.appendChild(el('strong', null, person.name));
    var time = hhmm(item.replied_at || item.created_at);
    if (time) nameRow.appendChild(el('span', 'msg__time', time));
    body.appendChild(nameRow);
    body.appendChild(el('div', 'bubble bubble--' + person.cls, String(item.reply || '')));

    if (isMeeting(item)) {
      var foot = el('div', 'msg__foot');
      foot.appendChild(el('span', 'chip chip--turn', '회의 ' + turnOf(item) + '/' + maxTurnsOf(item)));
      body.appendChild(foot);
    }

    row.appendChild(body);
    return [row];
  }

  /** 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접습니다. */
  function relayNode(item) {
    var person = personOf(item.source);
    var badge = el('div', 'relay');
    badge.appendChild(
      el('span', 'relay__text', '🤝 회의 ' + turnOf(item) + '/' + maxTurnsOf(item) + ' · ' + person.name + '에게 전달 중')
    );
    badge.title = String(item.message || '');
    return badge;
  }

  function buildItemNodes(item) {
    var meeting = isMeeting(item);
    var turn = turnOf(item);

    if (meeting && turn >= 2) {
      var reply = String(item.reply || '').trim();
      if (item.status === 'done' && reply) return replyNode(item);
      return [relayNode(item)];
    }

    var nodes = requestNode(item);
    if (item.status === 'done' && String(item.reply || '').trim()) {
      nodes = nodes.concat(replyNode(item));
    }
    return nodes;
  }

  // ──────────────────────────────────────────────────────────── 입력 다루기
  function autoGrow(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(textarea.scrollHeight, 132) + 'px';
  }

  function setComposerBusy(which, busy) {
    var form = $(which + '-form');
    if (!form) return;
    form.setAttribute('aria-busy', busy ? 'true' : 'false');
    var button = form.querySelector('.send');
    if (button) button.disabled = Boolean(busy);
  }

  function submitDesk() {
    var input = $('desk-input');
    var text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    input.value = '';
    autoGrow(input);
    sendDesk(text);
  }

  function submitRoom() {
    var input = $('room-input');
    var text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    sendRoom(text);
  }

  function pickSeg(ev, groupId, apply) {
    var target = ev.target;
    if (!target || !target.closest) return;
    var btn = target.closest('button');
    if (!btn) return;
    var group = $(groupId);
    if (!group || !group.contains(btn)) return;
    Array.prototype.forEach.call(group.querySelectorAll('.seg__btn, .pill'), function (node) {
      node.classList.remove('is-active');
    });
    btn.classList.add('is-active');
    apply(btn);
  }

  function bindEvents() {
    $('tab-btn-desk').addEventListener('click', function () {
      showTab('desk');
    });
    $('tab-btn-room').addEventListener('click', function () {
      showTab('room');
    });
    $('logout').addEventListener('click', logout);
    $('gate-retry').addEventListener('click', function () {
      state.googleAttempts = 0;
      setupGoogle();
    });

    $('desk-target').addEventListener('click', function (ev) {
      pickSeg(ev, 'desk-target', function (btn) {
        state.desk.target = btn.dataset.source || 'agent-room';
        updateDeskPlaceholder();
      });
    });

    $('room-mode').addEventListener('click', function (ev) {
      pickSeg(ev, 'room-mode', function (btn) {
        state.room.mode = btn.dataset.mode === 'meeting' ? 'meeting' : 'single';
        persistRoomMode();
        renderRoomComposer();
      });
    });

    $('room-turns').addEventListener('click', function (ev) {
      pickSeg(ev, 'room-turns', function (btn) {
        var turns = Number(btn.dataset.turns);
        state.room.turns = turns === 6 || turns === 8 ? turns : 4;
        persistRoomMode();
        renderRoomComposer();
      });
    });

    $('room-target').addEventListener('click', function (ev) {
      pickSeg(ev, 'room-target', function (btn) {
        state.room.target = btn.dataset.source === 'pickle' ? 'pickle' : 'agent-room';
        renderRoomComposer();
      });
    });

    $('tidy').addEventListener('click', toggleTidy);
    $('refresh').addEventListener('click', function () {
      syncRoomFeed();
    });

    $('desk-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      submitDesk();
    });
    $('room-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      submitRoom();
    });

    [['desk-input', submitDesk], ['room-input', submitRoom]].forEach(function (pair) {
      var textarea = $(pair[0]);
      textarea.addEventListener('input', function () {
        autoGrow(textarea);
      });
      textarea.addEventListener('keydown', function (ev) {
        if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
        ev.preventDefault();
        pair[1]();
      });
    });

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && state.session) {
        pollDeskReplies();
        if (state.tab === 'room') syncRoomFeed();
      }
    });

    window.addEventListener('online', function () {
      if (state.session) {
        pollDeskReplies();
        if (state.tab === 'room') syncRoomFeed();
      }
    });
  }

  // ──────────────────────────────────────────────────────────────── 시작점
  function init() {
    bindEvents();
    state.session = loadSession();
    if (state.session) {
      enterApp();
    } else {
      showGate('Google 계정으로 로그인해 주세요.');
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
