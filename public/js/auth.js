'use strict';

window.RummiAuth = (() => {
  const TOKEN_KEY = 'rummikub_auth_token';

  let authToken = localStorage.getItem(TOKEN_KEY) || '';
  let currentMember = null; // { id, nickname, phone, phoneMasked, level, coins, wins, gamesPlayed }
  let isGuestMode = false;

  // 회원가입 SMS 타이머 상태
  let smsTimerSec = 0;
  let smsTimerId = null;
  let smsVerifiedPhone = '';
  let nicknameCheckedValue = '';
  let nicknameAvailable = false;

  function getToken() { return authToken; }
  function getMember() { return currentMember; }
  function isMember() { return Boolean(currentMember && authToken); }

  function formatCoins(n) {
    return Number(n || 0).toLocaleString('ko-KR');
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function apiFetch(url, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const res = await fetch(url, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
    return data;
  }

  function saveSession(token, member) {
    authToken = token || '';
    currentMember = member || null;
    isGuestMode = false;
    if (authToken) localStorage.setItem(TOKEN_KEY, authToken);
    else localStorage.removeItem(TOKEN_KEY);
    updateProfileUI();
  }

  function logout() {
    authToken = '';
    currentMember = null;
    isGuestMode = false;
    localStorage.removeItem(TOKEN_KEY);
    updateProfileUI();
  }

  function applyProfileUpdate(payload) {
    if (!payload || !payload.member) return;
    currentMember = payload.member;
    updateProfileUI();
    if (window.RummiGame && typeof window.RummiGame.showToast === 'function') {
      if (payload.leveledUp) {
        window.RummiGame.showToast(
          `🎉 레벨 업! Lv.${payload.prevLevel} → Lv.${payload.nextLevel} (🪙 ${formatCoins(currentMember.coins)})`,
          'success'
        );
      } else if (typeof payload.coinDelta === 'number' && payload.coinDelta !== 0) {
        const sign = payload.coinDelta > 0 ? '+' : '';
        window.RummiGame.showToast(
          `🪙 루미코인 ${sign}${formatCoins(payload.coinDelta)} (보유: ${formatCoins(currentMember.coins)})`,
          payload.coinDelta > 0 ? 'success' : 'info'
        );
      }
    }
  }

  function updateProfileUI() {
    const lobbyLevelBadge = document.getElementById('lobbyMyLevelBadge');
    const lobbyCoinBadge = document.getElementById('lobbyMyCoinBadge');
    const btnChangeNick = document.getElementById('btnChangeNickname');
    const btnLogoutLobby = document.getElementById('btnLogoutLobby');
    const hudProfileBadge = document.getElementById('hudProfileBadge');

    if (currentMember) {
      if (lobbyLevelBadge) {
        lobbyLevelBadge.textContent = `Lv.${currentMember.level}`;
        lobbyLevelBadge.classList.remove('hidden');
      }
      if (lobbyCoinBadge) {
        lobbyCoinBadge.textContent = `🪙 ${formatCoins(currentMember.coins)}`;
        lobbyCoinBadge.classList.remove('hidden');
      }
      if (btnChangeNick) btnChangeNick.classList.add('hidden');
      if (btnLogoutLobby) btnLogoutLobby.classList.remove('hidden');
      if (hudProfileBadge) {
        hudProfileBadge.textContent = `Lv.${currentMember.level} · 🪙 ${formatCoins(currentMember.coins)}`;
        hudProfileBadge.classList.remove('hidden');
      }
    } else {
      if (lobbyLevelBadge) lobbyLevelBadge.classList.add('hidden');
      if (lobbyCoinBadge) lobbyCoinBadge.classList.add('hidden');
      if (btnChangeNick) btnChangeNick.classList.remove('hidden');
      if (btnLogoutLobby) btnLogoutLobby.classList.add('hidden');
      if (hudProfileBadge) hudProfileBadge.classList.add('hidden');
    }
  }

  function showAuthError(msg) {
    const box = document.getElementById('nicknameError');
    if (!box) return;
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
    } else {
      box.textContent = msg;
      box.classList.remove('hidden');
    }
  }

  function showAuthSuccess(msg) {
    const box = document.getElementById('authSuccessBox');
    if (!box) return;
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
    } else {
      box.textContent = msg;
      box.classList.remove('hidden');
    }
  }

  function setAuthTab(tabName) {
    showAuthError('');
    showAuthSuccess('');
    ['login', 'signup', 'guest'].forEach((t) => {
      const btn = document.getElementById(`authTabBtn_${t}`);
      const panel = document.getElementById(`authPanel_${t}`);
      if (btn) {
        btn.className = t === tabName
          ? 'flex-1 py-2 rounded-xl font-black text-xs transition auth-tab-active'
          : 'flex-1 py-2 rounded-xl font-bold text-xs transition auth-tab-idle hover:bg-blue-900/70';
      }
      if (panel) panel.classList.toggle('hidden', t !== tabName);
    });
  }

  function stopSmsTimer() {
    if (smsTimerId) {
      clearInterval(smsTimerId);
      smsTimerId = null;
    }
    smsTimerSec = 0;
  }

  function updateSmsTimerDisplay() {
    const el = document.getElementById('signupSmsTimer');
    if (!el) return;
    if (smsVerifiedPhone) {
      el.textContent = '인증완료';
      el.className = 'text-[11px] font-black text-emerald-300';
      return;
    }
    if (smsTimerSec > 0) {
      const m = Math.floor(smsTimerSec / 60);
      const s = smsTimerSec % 60;
      el.textContent = `${m}:${s < 10 ? '0' : ''}${s}`;
      el.className = 'text-[11px] font-black text-amber-300 tabular-nums';
    } else {
      el.textContent = '';
    }
  }

  async function restoreSessionIfAny() {
    if (!authToken) return false;
    try {
      const data = await apiFetch('/api/auth/me');
      if (data && data.member) {
        currentMember = data.member;
        updateProfileUI();
        return true;
      }
    } catch (_err) {
      logout();
    }
    return false;
  }

  async function openLeaderboardModal() {
    const modal = document.getElementById('leaderboardModal');
    const listEl = document.getElementById('leaderboardList');
    if (!modal || !listEl) return;
    modal.classList.remove('hidden');
    listEl.innerHTML = '<div class="text-center text-xs text-blue-200/70 py-8">랭킹을 불러오는 중...</div>';
    try {
      const data = await apiFetch('/api/auth/leaderboard');
      const rows = data.leaderboard || [];
      if (rows.length === 0) {
        listEl.innerHTML = '<div class="text-center text-xs text-blue-200/70 py-8">아직 등록된 회원이 없습니다. 첫 회원이 되어보세요!</div>';
        return;
      }
      listEl.innerHTML = rows.map((u, idx) => {
        const isMe = currentMember && currentMember.id === u.id;
        const badge = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}`;
        return `
          <div class="flex items-center justify-between px-3 py-2.5 rounded-xl border ${
            isMe ? 'bg-amber-400/15 border-amber-400/60' : 'bg-blue-950/60 border-blue-700/40'
          }">
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-6 text-center font-black text-sm ${idx < 3 ? 'text-amber-300' : 'text-blue-200/70'}">${badge}</span>
              <div class="min-w-0">
                <div class="flex items-center gap-1.5">
                  <span class="px-1.5 py-0.5 rounded bg-sky-500/25 border border-sky-400/50 text-sky-200 text-[10px] font-black">Lv.${u.level}</span>
                  <span class="font-extrabold text-xs sm:text-sm text-white truncate">${escapeHtml(u.nickname)}</span>
                  ${isMe ? '<span class="text-[10px] text-amber-300 font-black">(나)</span>' : ''}
                </div>
                <div class="text-[10px] text-blue-200/70">${u.wins}승 / ${u.gamesPlayed}전</div>
              </div>
            </div>
            <div class="text-right shrink-0">
              <div class="font-black text-xs sm:text-sm text-amber-300 tabular-nums">🪙 ${formatCoins(u.coins)}</div>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      listEl.innerHTML = `<div class="text-center text-xs text-rose-300 py-8">${escapeHtml(err.message)}</div>`;
    }
  }

  function wireEvents() {
    // 탭 전환
    ['login', 'signup', 'guest'].forEach((t) => {
      const btn = document.getElementById(`authTabBtn_${t}`);
      if (btn) btn.addEventListener('click', () => setAuthTab(t));
    });

    // 로그인 제출
    const loginForm = document.getElementById('memberLoginForm');
    if (loginForm) {
      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        showAuthError('');
        showAuthSuccess('');
        const identifier = (document.getElementById('inputLoginId')?.value || '').trim();
        const password = document.getElementById('inputLoginPassword')?.value || '';
        const btn = document.getElementById('btnMemberLogin');
        if (!identifier || !password) {
          showAuthError('닉네임(또는 전화번호)과 비밀번호를 입력해 주세요.');
          return;
        }
        if (btn) btn.disabled = true;
        try {
          const data = await apiFetch('/api/auth/login', {
            method: 'POST',
            body: JSON.stringify({ identifier, password }),
          });
          saveSession(data.token, data.member);
          if (window.RummiGame) {
            window.RummiGame.enterLobbyAsAuthenticated(data.member);
          }
        } catch (err) {
          showAuthError(err.message);
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    // 닉네임 중복 확인
    const inputSignupNick = document.getElementById('inputSignupNickname');
    const nickStatusEl = document.getElementById('signupNickStatus');
    const btnCheckNick = document.getElementById('btnCheckNickname');

    if (inputSignupNick) {
      inputSignupNick.addEventListener('input', () => {
        nicknameAvailable = false;
        nicknameCheckedValue = '';
        if (nickStatusEl) nickStatusEl.textContent = '';
      });
    }

    if (btnCheckNick) {
      btnCheckNick.addEventListener('click', async () => {
        const val = (inputSignupNick?.value || '').trim();
        if (val.length < 2) {
          if (nickStatusEl) {
            nickStatusEl.textContent = '닉네임은 2자 이상 입력해 주세요.';
            nickStatusEl.className = 'text-[11px] font-bold text-rose-300 mt-1';
          }
          return;
        }
        try {
          const res = await apiFetch(`/api/auth/check-nickname?nickname=${encodeURIComponent(val)}`);
          nicknameAvailable = Boolean(res.available);
          nicknameCheckedValue = val;
          if (nickStatusEl) {
            nickStatusEl.textContent = res.message;
            nickStatusEl.className = res.available
              ? 'text-[11px] font-bold text-emerald-300 mt-1'
              : 'text-[11px] font-bold text-rose-300 mt-1';
          }
        } catch (err) {
          showAuthError(err.message);
        }
      });
    }

    // 휴대폰 번호 숫자만 입력
    const inputSignupPhone = document.getElementById('inputSignupPhone');
    if (inputSignupPhone) {
      inputSignupPhone.addEventListener('input', () => {
        const digits = inputSignupPhone.value.replace(/[^0-9]/g, '').slice(0, 11);
        inputSignupPhone.value = digits;
        if (smsVerifiedPhone && smsVerifiedPhone !== digits) {
          smsVerifiedPhone = '';
          updateSmsTimerDisplay();
        }
      });
    }

    // Solapi 인증번호 요청
    const btnSendSms = document.getElementById('btnSendSignupCode');
    if (btnSendSms) {
      btnSendSms.addEventListener('click', async () => {
        showAuthError('');
        showAuthSuccess('');
        const phone = (inputSignupPhone?.value || '').replace(/[^0-9]/g, '');
        if (phone.length !== 11) {
          showAuthError('휴대폰 번호 11자리(010...)를 정확히 입력해 주세요.');
          return;
        }
        btnSendSms.disabled = true;
        try {
          const data = await apiFetch('/api/auth/send-code', {
            method: 'POST',
            body: JSON.stringify({ phone, purpose: 'signup' }),
          });
          smsVerifiedPhone = '';
          stopSmsTimer();
          smsTimerSec = data.expiresInSeconds || 180;
          updateSmsTimerDisplay();
          document.getElementById('signupSmsCodeRow')?.classList.remove('hidden');
          smsTimerId = setInterval(() => {
            smsTimerSec = Math.max(0, smsTimerSec - 1);
            updateSmsTimerDisplay();
            if (smsTimerSec <= 0) stopSmsTimer();
          }, 1000);
          if (data.devMode && data.devCode) {
            showAuthSuccess(`[테스트 모드] Solapi 미설정 상태입니다. 인증번호: ${data.devCode}`);
          } else {
            showAuthSuccess('인증번호가 문자로 발송되었습니다. 3분 이내에 입력해 주세요.');
          }
        } catch (err) {
          showAuthError(err.message);
        } finally {
          btnSendSms.disabled = false;
        }
      });
    }

    // 인증번호 확인
    const btnVerifySms = document.getElementById('btnVerifySignupCode');
    if (btnVerifySms) {
      btnVerifySms.addEventListener('click', async () => {
        showAuthError('');
        showAuthSuccess('');
        const phone = (inputSignupPhone?.value || '').replace(/[^0-9]/g, '');
        const code = (document.getElementById('inputSignupCode')?.value || '').trim();
        if (!code) {
          showAuthError('인증번호 6자리를 입력해 주세요.');
          return;
        }
        btnVerifySms.disabled = true;
        try {
          await apiFetch('/api/auth/verify-code', {
            method: 'POST',
            body: JSON.stringify({ phone, code }),
          });
          smsVerifiedPhone = phone;
          stopSmsTimer();
          updateSmsTimerDisplay();
          showAuthSuccess('휴대폰 본인인증이 완료되었습니다!');
        } catch (err) {
          showAuthError(err.message);
        } finally {
          btnVerifySms.disabled = false;
        }
      });
    }

    // 회원가입 제출
    const signupForm = document.getElementById('memberSignupForm');
    if (signupForm) {
      signupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        showAuthError('');
        showAuthSuccess('');
        const nickname = (inputSignupNick?.value || '').trim();
        const phone = (inputSignupPhone?.value || '').replace(/[^0-9]/g, '');
        const password = document.getElementById('inputSignupPassword')?.value || '';

        if (nickname.length < 2) return showAuthError('닉네임은 2~14자로 입력해 주세요.');
        if (smsVerifiedPhone !== phone) return showAuthError('휴대폰 인증번호 확인을 먼저 완료해 주세요.');
        if (password.length < 4) return showAuthError('비밀번호는 4자 이상 입력해 주세요.');

        const btn = document.getElementById('btnMemberSignup');
        if (btn) btn.disabled = true;
        try {
          const data = await apiFetch('/api/auth/register', {
            method: 'POST',
            body: JSON.stringify({ nickname, phone, password }),
          });
          saveSession(data.token, data.member);
          if (window.RummiGame) {
            window.RummiGame.enterLobbyAsAuthenticated(data.member);
            window.RummiGame.showToast(`🎉 가입 축하합니다! Lv.1 · 🪙 10,000 루미코인이 지급되었습니다!`, 'success');
          }
        } catch (err) {
          showAuthError(err.message);
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    // 로그아웃 버튼
    const btnLogout = document.getElementById('btnLogoutLobby');
    if (btnLogout) {
      btnLogout.addEventListener('click', () => {
        logout();
        if (window.RummiGame) window.RummiGame.returnToAuthScreen(true);
      });
    }

    // 랭킹 모달 열기/닫기
    document.getElementById('btnOpenLeaderboard')?.addEventListener('click', openLeaderboardModal);
    document.getElementById('btnCloseLeaderboard')?.addEventListener('click', () => {
      document.getElementById('leaderboardModal')?.classList.add('hidden');
    });
  }

  return {
    getToken,
    getMember,
    isMember,
    formatCoins,
    setAuthTab,
    showAuthError,
    updateProfileUI,
    applyProfileUpdate,
    restoreSessionIfAny,
    logout,
    wireEvents,
    openLeaderboardModal,
  };
})();
