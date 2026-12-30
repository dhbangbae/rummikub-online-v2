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
      if (typeof payload.attendanceGold === 'number' && payload.attendanceGold > 0) {
        window.RummiGame.showToast(`📅 오늘 출석 보상 +${formatCoins(payload.attendanceGold)} 골드가 지급되었습니다!`, 'success');
      } else if (typeof payload.bonusGold === 'number' && payload.bonusGold > 0) {
        window.RummiGame.showToast(`🏆 ${payload.bonusReason || '우승 보너스'} +${formatCoins(payload.bonusGold)} 골드가 지급되었습니다!`, 'success');
      }
      const parts = [];
      if (typeof payload.ratingDelta === 'number') {
        const rSign = payload.ratingDelta > 0 ? '+' : '';
        parts.push(`⭐ 레이팅 ${rSign}${payload.ratingDelta} (현재 ${formatCoins(currentMember.rating ?? 1000)})`);
      }
      if (typeof payload.coinDelta === 'number' && payload.coinDelta !== 0) {
        const cSign = payload.coinDelta > 0 ? '+' : '';
        parts.push(`🪙 ${cSign}${formatCoins(payload.coinDelta)} P`);
      }
      if (typeof payload.goldDelta === 'number' && payload.goldDelta !== 0) {
        const gSign = payload.goldDelta > 0 ? '+' : '';
        parts.push(`💰 ${gSign}${formatCoins(payload.goldDelta)} G`);
      }
      if (typeof payload.xpDelta === 'number' && payload.xpDelta > 0) {
        parts.push(`✨ +${formatCoins(payload.xpDelta)} XP`);
      }
      if (parts.length > 0) {
        window.RummiGame.showToast(
          parts.join(' · '),
          (payload.goldDelta || payload.ratingDelta || 0) >= 0 ? 'success' : 'info'
        );
      }
      if (payload.leveledUp && payload.nextLevel) {
        window.RummiGame.showToast(`🎊 레벨 업! Lv.${payload.prevLevel} → Lv.${payload.nextLevel} 달성!`, 'success');
      }
    }
  }

  function updateProfileUI() {
    const lobbyActualLevelBadge = document.getElementById('lobbyMyActualLevelBadge');
    const lobbyXpWrap = document.getElementById('lobbyMyXpWrap');
    const lobbyXpFill = document.getElementById('lobbyMyXpFill');
    const lobbyXpText = document.getElementById('lobbyMyXpText');
    const lobbyRatingBadge = document.getElementById('lobbyMyLevelBadge');
    const lobbyCoinBadge = document.getElementById('lobbyMyCoinBadge');
    const lobbyGoldBadge = document.getElementById('lobbyMyGoldBadge');
    const lobbyAvatarBtn = document.getElementById('btnOpenAvatarPicker');
    const lobbyAvatarImg = document.getElementById('lobbyMyAvatarImg');
    const btnChangeNick = document.getElementById('btnChangeNickname');
    const btnLogoutLobby = document.getElementById('btnLogoutLobby');
    const hudProfileBadge = document.getElementById('hudProfileBadge');

    if (currentMember) {
      const myLevel = Math.max(1, Math.round(Number(currentMember.level || 1)));
      const myXp = Math.max(0, Math.round(Number(currentMember.xp || 0)));
      const nextXp = Math.max(200, Math.round(Number(currentMember.nextLevelXp || myLevel * 200)));
      const xpPct = Math.min(100, Math.max(0, Math.round((myXp / nextXp) * 100)));
      const myRating = Math.round(Number(currentMember.rating ?? 1000));
      const myGold = Math.max(0, Math.round(Number(currentMember.gold ?? 10000)));
      if (lobbyAvatarImg) {
        lobbyAvatarImg.src = `/images/avatars/${currentMember.avatarId || 'avatar_01'}.png`;
      }
      if (lobbyAvatarBtn) lobbyAvatarBtn.classList.remove('hidden');
      if (lobbyActualLevelBadge) {
        lobbyActualLevelBadge.textContent = `🎖️ Lv.${myLevel}`;
        lobbyActualLevelBadge.classList.remove('hidden');
      }
      if (lobbyXpWrap) {
        lobbyXpWrap.classList.remove('hidden');
        lobbyXpWrap.classList.add('flex');
        lobbyXpWrap.title = `경험치 ${myXp} / ${nextXp} XP (${xpPct}%)`;
      }
      if (lobbyXpFill) lobbyXpFill.style.width = `${xpPct}%`;
      if (lobbyXpText) lobbyXpText.textContent = `${myXp}/${nextXp}`;
      if (lobbyRatingBadge) {
        lobbyRatingBadge.textContent = `⭐ ${formatCoins(myRating)}`;
        lobbyRatingBadge.classList.remove('hidden');
      }
      if (lobbyCoinBadge) {
        lobbyCoinBadge.textContent = `🪙 ${formatCoins(currentMember.coins)} P`;
        lobbyCoinBadge.classList.remove('hidden');
      }
      if (lobbyGoldBadge) {
        lobbyGoldBadge.textContent = `💰 ${formatCoins(myGold)} G`;
        lobbyGoldBadge.classList.remove('hidden');
      }
      if (btnChangeNick) btnChangeNick.classList.remove('hidden');
      if (btnLogoutLobby) btnLogoutLobby.classList.remove('hidden');
      if (hudProfileBadge) {
        hudProfileBadge.textContent = `🎖️ Lv.${myLevel} · ⭐ ${formatCoins(myRating)} · 🪙 ${formatCoins(currentMember.coins)} P · 💰 ${formatCoins(myGold)} G`;
        hudProfileBadge.classList.remove('hidden');
      }
    } else {
      if (lobbyAvatarBtn) lobbyAvatarBtn.classList.add('hidden');
      if (lobbyActualLevelBadge) lobbyActualLevelBadge.classList.add('hidden');
      if (lobbyXpWrap) {
        lobbyXpWrap.classList.add('hidden');
        lobbyXpWrap.classList.remove('flex');
      }
      if (lobbyRatingBadge) lobbyRatingBadge.classList.add('hidden');
      if (lobbyCoinBadge) lobbyCoinBadge.classList.add('hidden');
      if (lobbyGoldBadge) lobbyGoldBadge.classList.add('hidden');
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

  let pendingKakaoSetupToken = '';

  function setKakaoSetupTab(tab) {
    const isLink = tab === 'link';
    const tabNew = document.getElementById('kakaoSetupTab_new');
    const tabLink = document.getElementById('kakaoSetupTab_link');
    const formNew = document.getElementById('kakaoNicknameSetupForm');
    const formLink = document.getElementById('kakaoLinkExistingForm');
    const errEl = document.getElementById('kakaoSetupError');
    if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
    if (tabNew) {
      tabNew.classList.toggle('auth-tab-active', !isLink);
      tabNew.classList.toggle('auth-tab-idle', isLink);
    }
    if (tabLink) {
      tabLink.classList.toggle('auth-tab-active', isLink);
      tabLink.classList.toggle('auth-tab-idle', !isLink);
    }
    if (formNew) formNew.classList.toggle('hidden', isLink);
    if (formLink) formLink.classList.toggle('hidden', !isLink);
  }

  function openKakaoSetupModal(setupToken) {
    pendingKakaoSetupToken = setupToken || '';
    const modal = document.getElementById('kakaoNicknameSetupModal');
    const inp = document.getElementById('inputKakaoSetupNickname');
    const inpId = document.getElementById('inputKakaoLinkId');
    const inpPw = document.getElementById('inputKakaoLinkPassword');
    if (inp) inp.value = '';
    if (inpId) inpId.value = '';
    if (inpPw) inpPw.value = '';
    setKakaoSetupTab('new');
    if (modal) modal.classList.remove('hidden');
    setTimeout(() => inp?.focus(), 60);
  }

  function closeKakaoSetupModal() {
    pendingKakaoSetupToken = '';
    document.getElementById('kakaoNicknameSetupModal')?.classList.add('hidden');
  }

  function openChangeNicknameModal() {
    if (!currentMember) return;
    const modal = document.getElementById('changeNicknameModal');
    const errEl = document.getElementById('changeNicknameError');
    const inp = document.getElementById('inputNewMemberNickname');
    if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }
    if (inp) inp.value = currentMember.nickname || '';
    if (modal) modal.classList.remove('hidden');
    setTimeout(() => { inp?.focus(); inp?.select(); }, 60);
  }

  const ALL_AVATAR_IDS = Array.from({ length: 28 }, (_, i) => `avatar_${String(i + 1).padStart(2, '0')}`);

  function openAvatarPickerModal() {
    if (!currentMember) return;
    const modal = document.getElementById('avatarPickerModal');
    const grid = document.getElementById('avatarPickerGrid');
    const nickInp = document.getElementById('inputProfileNickname');
    const realNameInp = document.getElementById('inputProfileRealName');
    const phoneInp = document.getElementById('inputProfilePhone');
    const nickErr = document.getElementById('profileNicknameError');
    if (!modal || !grid) return;

    if (nickInp) nickInp.value = currentMember.nickname || '';
    if (realNameInp) realNameInp.value = currentMember.realName || '';
    if (phoneInp) phoneInp.value = currentMember.phone || '';
    if (nickErr) { nickErr.textContent = ''; nickErr.classList.add('hidden'); }

    const curId = currentMember.avatarId || '';
    grid.innerHTML = ALL_AVATAR_IDS.map((aid) => {
      const selected = aid === curId;
      return `
        <button type="button" data-avatar-id="${aid}" class="avatar-pick-btn relative aspect-square rounded-full overflow-hidden border-2 transition cursor-pointer hover:scale-105 active:scale-95 ${
          selected ? 'border-amber-300 ring-2 ring-amber-400/80 shadow-[0_0_16px_rgba(251,191,36,0.75)]' : 'border-blue-400/45 hover:border-sky-300'
        }">
          <img src="/images/avatars/${aid}.png" alt="${aid}" class="w-full h-full object-cover rounded-full" loading="lazy" />
          ${selected ? '<span class="absolute bottom-0.5 right-0.5 w-5 h-5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black flex items-center justify-center shadow">✓</span>' : ''}
        </button>
      `;
    }).join('');

    grid.querySelectorAll('.avatar-pick-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const chosenId = btn.dataset.avatarId;
        if (!chosenId) return;
        btn.disabled = true;
        try {
          const data = await apiFetch('/api/auth/avatar', {
            method: 'POST',
            body: JSON.stringify({ avatarId: chosenId }),
          });
          if (data && data.member) {
            currentMember = data.member;
            updateProfileUI();
            modal.classList.add('hidden');
            if (window.RummiGame) {
              window.RummiGame.enterLobbyAsAuthenticated(data.member);
              window.RummiGame.showToast('🎭 캐릭터 아바타가 변경되었습니다!', 'success');
            }
          }
        } catch (err) {
          if (window.RummiGame) window.RummiGame.showToast(err.message || '아바타 변경 실패', 'error');
        } finally {
          btn.disabled = false;
        }
      });
    });

    modal.classList.remove('hidden');
  }

  function closeChangeNicknameModal() {
    document.getElementById('changeNicknameModal')?.classList.add('hidden');
  }

  async function restoreSessionIfAny() {
    let isNewKakao = false;
    try {
      const params = new URLSearchParams(window.location.search || '');
      const kakaoToken = params.get('kakao_token');
      const kakaoSetup = params.get('kakao_setup');
      const kakaoError = params.get('kakao_error');
      isNewKakao = params.get('kakao_new') === '1';

      if (kakaoToken || kakaoSetup || kakaoError) {
        const cleanUrl = window.location.pathname + (window.location.hash || '');
        window.history.replaceState({}, document.title, cleanUrl);
      }

      if (kakaoError) {
        showAuthError(kakaoError);
      }
      if (kakaoSetup) {
        openKakaoSetupModal(kakaoSetup);
        return false;
      }
      if (kakaoToken) {
        authToken = kakaoToken;
        localStorage.setItem(TOKEN_KEY, authToken);
      }
    } catch (_e) {}

    if (!authToken) return false;
    try {
      const data = await apiFetch('/api/auth/me');
      if (data && data.member) {
        currentMember = data.member;
        updateProfileUI();
        if (isNewKakao && window.RummiGame && typeof window.RummiGame.showToast === 'function') {
          setTimeout(() => {
            window.RummiGame.showToast('🎉 카카오 가입 완료! ⭐ 레이팅 1000 · 🪙 10,000 코인 지급!', 'success');
          }, 350);
        }
        return true;
      }
    } catch (_err) {
      logout();
    }
    return false;
  }

  let rankModalActiveTab = 'leaderboard'; // 'leaderboard' | 'history'
  let historyFilterMode = 'all'; // 'all' | 'challenge' | 'practice' | 'tournament'
  let historyFilterScope = 'all'; // 'all' | 'mine'
  let historyTargetMember = null; // { id, nickname } | null

  function formatHistoryDate(iso) {
    try {
      const d = new Date(iso);
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const hh = String(d.getHours()).padStart(2, '0');
      const mi = String(d.getMinutes()).padStart(2, '0');
      return `${mm}/${dd} ${hh}:${mi}`;
    } catch (_e) {
      return '';
    }
  }

  function setRankModalTab(tab) {
    rankModalActiveTab = tab === 'history' ? 'history' : 'leaderboard';
    const lbTab = document.getElementById('btnRankTabLeaderboard');
    const hiTab = document.getElementById('btnRankTabHistory');
    const lbPanel = document.getElementById('leaderboardTabPanel');
    const hiPanel = document.getElementById('historyTabPanel');

    if (lbTab) {
      lbTab.classList.toggle('auth-tab-active', rankModalActiveTab === 'leaderboard');
      lbTab.classList.toggle('auth-tab-idle', rankModalActiveTab !== 'leaderboard');
    }
    if (hiTab) {
      hiTab.classList.toggle('auth-tab-active', rankModalActiveTab === 'history');
      hiTab.classList.toggle('auth-tab-idle', rankModalActiveTab !== 'history');
    }
    if (lbPanel) lbPanel.classList.toggle('hidden', rankModalActiveTab !== 'leaderboard');
    if (hiPanel) {
      hiPanel.classList.toggle('hidden', rankModalActiveTab !== 'history');
      hiPanel.classList.toggle('flex', rankModalActiveTab === 'history');
    }

    if (rankModalActiveTab === 'leaderboard') loadLeaderboardList();
    else loadGameHistoryList();
  }

  function updateHistoryFilterButtons(counts) {
    document.querySelectorAll('.history-mode-btn').forEach((btn) => {
      const m = btn.dataset.historyMode;
      const active = m === historyFilterMode;
      const baseLabel = m === 'challenge' ? '☕ 챌린지' : '전체';
      const cnt = counts && typeof counts[m] === 'number' ? ` (${counts[m]})` : '';
      btn.textContent = `${baseLabel}${cnt}`;
      btn.className = active
        ? 'history-mode-btn px-2.5 py-1 rounded-lg text-[11px] font-medium bg-amber-400 text-slate-950 shadow'
        : 'history-mode-btn px-2.5 py-1 rounded-lg text-[11px] font-medium bg-blue-950/80 text-blue-200 border border-blue-500/35 hover:bg-blue-900';
    });

    const btnAll = document.getElementById('btnHistoryScopeAll');
    const btnMine = document.getElementById('btnHistoryScopeMine');
    if (btnAll) {
      btnAll.className = (!historyTargetMember && historyFilterScope === 'all')
        ? 'px-2.5 py-1 rounded-lg text-[11px] font-medium bg-sky-400 text-slate-950 shadow'
        : 'px-2.5 py-1 rounded-lg text-[11px] font-medium bg-blue-950/80 text-blue-200 border border-blue-500/35 hover:bg-blue-900';
    }
    if (btnMine) {
      btnMine.className = (!historyTargetMember && historyFilterScope === 'mine')
        ? 'px-2.5 py-1 rounded-lg text-[11px] font-medium bg-sky-400 text-slate-950 shadow'
        : 'px-2.5 py-1 rounded-lg text-[11px] font-medium bg-blue-950/80 text-blue-200 border border-blue-500/35 hover:bg-blue-900';
    }
  }

  let leaderboardSortMode = 'rating'; // 'rating' | 'gold'
  let cachedLeaderboardRows = [];

  function updateLeaderboardSortButtons() {
    const lbTab = document.getElementById('btnRankTabLeaderboard');
    if (lbTab) {
      lbTab.textContent = leaderboardSortMode === 'gold' ? '💰 골드순' : '⭐ 레이팅순';
    }
  }

  function renderLeaderboardRows() {
    const listEl = document.getElementById('leaderboardList');
    if (!listEl) return;
    if (!Array.isArray(cachedLeaderboardRows) || cachedLeaderboardRows.length === 0) {
      listEl.innerHTML = '<div class="text-center text-xs text-blue-200/70 py-8">아직 등록된 회원이 없습니다. 첫 회원이 되어보세요!</div>';
      return;
    }
    const rows = [...cachedLeaderboardRows];
    if (leaderboardSortMode === 'gold') {
      rows.sort((a, b) => {
        const aPlayed = a.hasEloPlayed ? 1 : 0;
        const bPlayed = b.hasEloPlayed ? 1 : 0;
        if (bPlayed !== aPlayed) return bPlayed - aPlayed;
        return (Number(b.gold ?? 10000) - Number(a.gold ?? 10000)) || (Number(b.rating ?? 1000) - Number(a.rating ?? 1000));
      });
    }
    listEl.innerHTML = rows.map((u, idx) => {
      const isMe = currentMember && currentMember.id === u.id;
      const badge = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}`;
      const losses = Math.max(0, Number(u.gamesPlayed || 0) - Number(u.wins || 0));
      const rating = Math.round(Number(u.rating ?? 1000));
      const gold = Math.max(0, Math.round(Number(u.gold ?? 10000)));
      const statText = u.isAI
        ? `${u.wins}승 ${losses}패`
        : `${u.wins}승 ${losses}패, ${formatCoins(u.coins)} P`;
      const ratingHtml = `<span class="text-[11px] ${u.hasEloPlayed ? 'text-amber-300' : 'text-slate-400'} tabular-nums">${u.hasEloPlayed ? '⭐' : '<span class="grayscale opacity-65">⭐</span>'} ${formatCoins(rating)}</span>`;
      const goldHtml = `<span class="text-[11px] text-yellow-300 font-semibold tabular-nums">💰 ${formatCoins(gold)}</span>`;
      const rightHtml = leaderboardSortMode === 'gold'
        ? `${goldHtml} <span class="text-blue-300/40">·</span> ${ratingHtml}`
        : `${ratingHtml} <span class="text-blue-300/40">·</span> ${goldHtml}`;
      return `
        <button type="button" data-rank-member-id="${escapeHtml(u.id)}" data-rank-member-nick="${escapeHtml(u.nickname)}" class="rank-member-row w-full text-left flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border transition cursor-pointer hover:border-sky-400/75 hover:bg-blue-900/65 active:scale-[0.99] ${
          isMe ? 'bg-amber-400/15 border-amber-400/60' : 'bg-blue-950/60 border-blue-700/40'
        }" title="레이팅 ${rating} · 골드 ${formatCoins(gold)} · 클릭 시 전체 경기 기록 보기">
          <div class="flex items-center gap-1.5 min-w-0 whitespace-nowrap overflow-hidden">
            <span class="w-5 text-center font-medium text-xs shrink-0 ${idx < 3 ? 'text-amber-300' : 'text-blue-200/70'}">${badge}</span>
            <span class="text-xs text-white truncate">${escapeHtml(u.nickname)}</span>
            <span class="text-[10px] font-bold text-emerald-300 shrink-0">Lv.${Math.max(1, Number(u.level || 1))}</span>
            <span class="text-[11px] text-blue-200/85 tabular-nums shrink-0">${statText}</span>
          </div>
          <div class="flex items-center gap-1 shrink-0">${rightHtml}</div>
        </button>
      `;
    }).join('');

    listEl.querySelectorAll('.rank-member-row').forEach((rowBtn) => {
      rowBtn.addEventListener('click', () => {
        const mid = rowBtn.dataset.rankMemberId;
        const mnick = rowBtn.dataset.rankMemberNick || '';
        if (!mid) return;
        historyTargetMember = { id: mid, nickname: mnick };
        historyFilterMode = 'all';
        setRankModalTab('history');
      });
    });
  }

  async function loadLeaderboardList() {
    const listEl = document.getElementById('leaderboardList');
    if (!listEl) return;
    updateLeaderboardSortButtons();
    listEl.innerHTML = '<div class="text-center text-xs text-blue-200/70 py-8">랭킹을 불러오는 중...</div>';
    try {
      const data = await apiFetch('/api/auth/leaderboard');
      cachedLeaderboardRows = data.leaderboard || [];
      renderLeaderboardRows();
    } catch (err) {
      listEl.innerHTML = `<div class="text-center text-xs text-rose-300 py-8">${escapeHtml(err.message)}</div>`;
    }
  }

  async function loadGameHistoryList() {
    const listEl = document.getElementById('gameHistoryList');
    if (!listEl) return;
    updateHistoryFilterButtons(null);
    listEl.innerHTML = '<div class="text-center text-xs text-blue-200/70 py-8">경기 기록을 불러오는 중...</div>';
    try {
      const targetParam = historyTargetMember && historyTargetMember.id
        ? `&memberId=${encodeURIComponent(historyTargetMember.id)}`
        : '';
      const limitVal = (!historyTargetMember && historyFilterScope === 'mine') ? 10 : 100;
      const qs = `?mode=${encodeURIComponent(historyFilterMode)}&scope=${encodeURIComponent(historyFilterScope)}${targetParam}&limit=${limitVal}`;
      const data = await apiFetch(`/api/auth/history${qs}`);
      updateHistoryFilterButtons(data.counts || null);

      const targetBannerHtml = historyTargetMember
        ? `<div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-amber-400/15 border border-amber-400/55 text-xs text-amber-200">
             <span>👤 <b>${escapeHtml(historyTargetMember.nickname)}</b>님의 전체 경기 기록</span>
             <button id="btnClearTargetMemberHistory" type="button" class="px-2 py-0.5 rounded-lg bg-blue-950/85 hover:bg-blue-900 border border-blue-400/40 text-[11px] text-blue-100">✕ 전체 보기</button>
           </div>`
        : '';

      if (data.requiresLogin) {
        listEl.innerHTML = '<div class="text-center text-xs text-amber-200/90 py-8">회원 로그인 후 [내 기록]을 확인할 수 있습니다.</div>';
        return;
      }

      const records = data.records || [];
      if (records.length === 0) {
        listEl.innerHTML = `${targetBannerHtml}<div class="text-center text-xs text-blue-200/70 py-8">아직 기록된 게임 결과가 없습니다.</div>`;
        document.getElementById('btnClearTargetMemberHistory')?.addEventListener('click', () => {
          historyTargetMember = null;
          historyFilterScope = 'all';
          loadGameHistoryList();
        });
        return;
      }

      const highlightMemberId = historyTargetMember ? historyTargetMember.id : (currentMember ? currentMember.id : null);

      listEl.innerHTML = targetBannerHtml + records.map((rec) => {
        const isChallengeRec = rec.gameMode === 'challenge';
        const streakNote = isChallengeRec && typeof rec.challengeStreak === 'number'
          ? ` · ${rec.challengeStreak}/4연승`
          : '';
        const modeBadgeHtml = isChallengeRec
          ? `<span class="px-2 py-0.5 rounded-full border text-[10px] bg-emerald-950/85 border-emerald-400/50 text-emerald-200">☕ 챌린지${streakNote}</span>`
          : '';
        const gainText = rec.totalWinnerGain > 0 ? ` (+${rec.totalWinnerGain}점)` : '';

        const rowsHtml = (rec.rows || []).map((r) => {
          const isHighlighted = highlightMemberId && r.memberId && r.memberId === highlightMemberId;
          const scoreSign = r.adjustedScore > 0 ? '+' : '';
          const scoreCls = r.adjustedScore > 0 ? 'text-emerald-300' : (r.adjustedScore < 0 ? 'text-rose-300' : 'text-blue-200');
          let ratingPart = '';
          if (typeof r.ratingDelta === 'number') {
            const rSign = r.ratingDelta > 0 ? '+' : '';
            const rCls = r.ratingDelta > 0 ? 'text-sky-300' : (r.ratingDelta < 0 ? 'text-rose-300' : 'text-blue-300/75');
            ratingPart = ` <span class="${rCls}">⭐${rSign}${r.ratingDelta}</span>`;
          }
          let coinPart = '';
          if (typeof r.coinDelta === 'number') {
            const cSign = r.coinDelta > 0 ? '+' : '';
            const cCls = r.coinDelta > 0 ? 'text-amber-300' : (r.coinDelta < 0 ? 'text-rose-300' : 'text-blue-300/80');
            coinPart = ` <span class="${cCls}">🪙${cSign}${Number(r.coinDelta).toLocaleString('ko-KR')}</span>`;
          }
          return `
            <div class="flex items-center justify-between gap-2 text-[11px] py-0.5 ${isHighlighted ? 'text-amber-200' : 'text-blue-100/85'}">
              <span class="truncate">👤 ${escapeHtml(r.name)}${r.isWinner ? ' 👑' : ''} <span class="text-blue-300/65">(남은 패 ${r.leftCount}장)</span></span>
              <span class="shrink-0 tabular-nums"><span class="${scoreCls}">${scoreSign}${r.adjustedScore}점</span>${ratingPart}${coinPart}</span>
            </div>
          `;
        }).join('');

        const replayBtnHtml = rec.hasReplay
          ? `<button type="button" data-replay-id="${escapeHtml(rec.id)}" class="btn-open-replay px-2 py-0.5 rounded-lg bg-sky-500/25 hover:bg-sky-400/35 border border-sky-400/60 text-sky-200 text-[10px] transition cursor-pointer">▶ 리플레이</button>`
          : '';

        return `
          <div class="rounded-xl bg-blue-950/65 border border-blue-500/35 p-3 space-y-2">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-1.5 flex-wrap">
                ${modeBadgeHtml}
                <span class="text-[10px] text-blue-200/75">방 ${escapeHtml(rec.roomCode)} · ${rec.setNumber || 1}세트</span>
              </div>
              <div class="flex items-center gap-1.5">
                ${replayBtnHtml}
                <span class="text-[10px] text-blue-300/70 tabular-nums">${formatHistoryDate(rec.playedAt)}</span>
              </div>
            </div>
            <div class="text-xs text-amber-200">🏆 승자: ${escapeHtml(rec.winnerName)}${gainText}</div>
            <div class="pt-1 border-t border-blue-500/20 space-y-0.5">${rowsHtml}</div>
          </div>
        `;
      }).join('');

      listEl.querySelectorAll('.btn-open-replay').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.replayId;
          if (id && window.RummiGame && typeof window.RummiGame.openReplayById === 'function') {
            window.RummiGame.openReplayById(id);
          }
        });
      });

      document.getElementById('btnClearTargetMemberHistory')?.addEventListener('click', () => {
        historyTargetMember = null;
        historyFilterScope = 'all';
        loadGameHistoryList();
      });
    } catch (err) {
      listEl.innerHTML = `<div class="text-center text-xs text-rose-300 py-8">${escapeHtml(err.message)}</div>`;
    }
  }

  async function openLeaderboardModal(initialTab = 'leaderboard') {
    const modal = document.getElementById('leaderboardModal');
    if (!modal) return;
    if (!modal.classList.contains('hidden') && rankModalActiveTab === initialTab) {
      if (window.RummiLobbyPanels) window.RummiLobbyPanels.close('leaderboardModal');
      else modal.classList.add('hidden');
      return;
    }
    if (window.RummiLobbyPanels) window.RummiLobbyPanels.open('leaderboardModal');
    else modal.classList.remove('hidden');
    setRankModalTab(initialTab);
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

    // ==================== 비밀번호 초기화 (휴대폰 SMS 인증) ====================
    let resetVerifiedPhone = '';
    let resetTimerId = null;
    let resetTimerSec = 0;

    function stopResetTimer() {
      if (resetTimerId) {
        clearInterval(resetTimerId);
        resetTimerId = null;
      }
      resetTimerSec = 0;
    }

    function updateResetTimerDisplay() {
      const el = document.getElementById('resetSmsTimer');
      if (!el) return;
      if (resetVerifiedPhone) {
        el.textContent = '인증완료';
        el.className = 'text-[11px] font-black text-emerald-300';
      } else if (resetTimerSec > 0) {
        const m = Math.floor(resetTimerSec / 60);
        const s = resetTimerSec % 60;
        el.textContent = `${m}:${s < 10 ? '0' : ''}${s}`;
        el.className = 'text-[11px] font-black text-amber-300 tabular-nums';
      } else {
        el.textContent = '';
      }
    }

    const resetBox = document.getElementById('resetPasswordBox');
    document.getElementById('btnToggleResetPwd')?.addEventListener('click', () => {
      showAuthError('');
      showAuthSuccess('');
      if (resetBox) resetBox.classList.toggle('hidden');
    });
    document.getElementById('btnCloseResetPwd')?.addEventListener('click', () => {
      if (resetBox) resetBox.classList.add('hidden');
    });

    const inputResetPhone = document.getElementById('inputResetPhone');
    inputResetPhone?.addEventListener('input', () => {
      const digits = inputResetPhone.value.replace(/[^0-9]/g, '').slice(0, 11);
      inputResetPhone.value = digits;
      if (resetVerifiedPhone && resetVerifiedPhone !== digits) {
        resetVerifiedPhone = '';
        updateResetTimerDisplay();
      }
    });

    document.getElementById('btnSendResetCode')?.addEventListener('click', async () => {
      showAuthError('');
      showAuthSuccess('');
      const phone = (inputResetPhone?.value || '').replace(/[^0-9]/g, '');
      if (phone.length !== 11) {
        showAuthError('가입된 휴대폰 번호 11자리(010...)를 정확히 입력해 주세요.');
        return;
      }
      const btn = document.getElementById('btnSendResetCode');
      if (btn) btn.disabled = true;
      try {
        const data = await apiFetch('/api/auth/send-code', {
          method: 'POST',
          body: JSON.stringify({ phone, purpose: 'reset' }),
        });
        resetVerifiedPhone = '';
        stopResetTimer();
        resetTimerSec = data.expiresInSeconds || 180;
        updateResetTimerDisplay();
        document.getElementById('resetSmsCodeRow')?.classList.remove('hidden');
        resetTimerId = setInterval(() => {
          resetTimerSec = Math.max(0, resetTimerSec - 1);
          updateResetTimerDisplay();
          if (resetTimerSec <= 0) stopResetTimer();
        }, 1000);
        if (data.devMode && data.devCode) {
          showAuthSuccess(`[테스트 모드] 인증번호: ${data.devCode}`);
        } else {
          showAuthSuccess('비밀번호 초기화 인증번호가 문자로 발송되었습니다.');
        }
      } catch (err) {
        showAuthError(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.getElementById('btnVerifyResetCode')?.addEventListener('click', async () => {
      showAuthError('');
      showAuthSuccess('');
      const phone = (inputResetPhone?.value || '').replace(/[^0-9]/g, '');
      const code = (document.getElementById('inputResetCode')?.value || '').trim();
      if (!code) {
        showAuthError('인증번호 6자리를 입력해 주세요.');
        return;
      }
      const btn = document.getElementById('btnVerifyResetCode');
      if (btn) btn.disabled = true;
      try {
        await apiFetch('/api/auth/verify-code', {
          method: 'POST',
          body: JSON.stringify({ phone, code }),
        });
        resetVerifiedPhone = phone;
        stopResetTimer();
        updateResetTimerDisplay();
        showAuthSuccess('휴대폰 인증이 완료되었습니다! 새 비밀번호를 입력하고 완료 버튼을 눌러주세요.');
      } catch (err) {
        showAuthError(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    document.getElementById('resetPasswordForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      showAuthError('');
      showAuthSuccess('');
      const phone = (inputResetPhone?.value || '').replace(/[^0-9]/g, '');
      const code = (document.getElementById('inputResetCode')?.value || '').trim();
      const newPassword = document.getElementById('inputResetNewPassword')?.value || '';
      if (phone.length !== 11) return showAuthError('휴대폰 번호 11자리를 입력해 주세요.');
      if (resetVerifiedPhone !== phone && !code) return showAuthError('휴대폰 인증번호 확인을 완료해 주세요.');
      if (newPassword.length < 4) return showAuthError('새 비밀번호는 4자 이상 입력해 주세요.');

      const btn = document.getElementById('btnSubmitResetPwd');
      if (btn) btn.disabled = true;
      try {
        const data = await apiFetch('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ phone, code, newPassword }),
        });
        resetVerifiedPhone = '';
        stopResetTimer();
        if (resetBox) resetBox.classList.add('hidden');
        document.getElementById('resetPasswordForm')?.reset();
        document.getElementById('resetSmsCodeRow')?.classList.add('hidden');
        const loginIdInp = document.getElementById('inputLoginId');
        if (loginIdInp && data.nickname) loginIdInp.value = data.nickname;
        showAuthSuccess(data.message || '비밀번호가 초기화되었습니다. 새 비밀번호로 로그인해 주세요.');
      } catch (err) {
        showAuthError(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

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
            window.RummiGame.showToast(`🎉 가입 축하합니다! ⭐ 레이팅 1000 · 🪙 10,000 포인트 · 💰 10,000 골드가 지급되었습니다!`, 'success');
          }
        } catch (err) {
          showAuthError(err.message);
        } finally {
          if (btn) btn.disabled = false;
        }
      });
    }

    // 신규 카카오 유저 닉네임 설정 및 기존 회원 연동 탭/제출
    document.getElementById('kakaoSetupTab_new')?.addEventListener('click', () => setKakaoSetupTab('new'));
    document.getElementById('kakaoSetupTab_link')?.addEventListener('click', () => setKakaoSetupTab('link'));
    document.getElementById('btnCancelKakaoSetup')?.addEventListener('click', closeKakaoSetupModal);
    document.getElementById('btnCancelKakaoLink')?.addEventListener('click', closeKakaoSetupModal);
    document.getElementById('kakaoLinkExistingForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const idInp = document.getElementById('inputKakaoLinkId');
      const pwInp = document.getElementById('inputKakaoLinkPassword');
      const errEl = document.getElementById('kakaoSetupError');
      const btn = document.getElementById('btnSubmitKakaoLink');
      const identifier = (idInp?.value || '').trim();
      const password = pwInp?.value || '';
      const setErr = (msg) => {
        if (!errEl) return;
        errEl.textContent = msg || '';
        errEl.classList.toggle('hidden', !msg);
      };
      setErr('');
      if (!identifier || !password) {
        setErr('기존 닉네임(또는 전화번호)과 비밀번호를 입력해 주세요.');
        return;
      }
      if (!pendingKakaoSetupToken) {
        setErr('카카오 인증 세션이 만료되었습니다. 다시 카카오 로그인을 눌러주세요.');
        return;
      }
      if (btn) btn.disabled = true;
      try {
        const data = await apiFetch('/api/auth/kakao/link-existing', {
          method: 'POST',
          body: JSON.stringify({ setupToken: pendingKakaoSetupToken, identifier, password }),
        });
        saveSession(data.token, data.member);
        closeKakaoSetupModal();
        if (window.RummiGame) {
          window.RummiGame.enterLobbyAsAuthenticated(data.member);
          window.RummiGame.showToast(`🔗 [${data.member.nickname}] 기존 계정에 카카오 연동 완료! 다음부터 1초 로그인됩니다.`, 'success');
        }
      } catch (err) {
        setErr(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });
    document.getElementById('kakaoNicknameSetupForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const inp = document.getElementById('inputKakaoSetupNickname');
      const errEl = document.getElementById('kakaoSetupError');
      const btn = document.getElementById('btnSubmitKakaoSetup');
      const nickname = (inp?.value || '').trim();
      const setErr = (msg) => {
        if (!errEl) return;
        errEl.textContent = msg || '';
        errEl.classList.toggle('hidden', !msg);
      };
      setErr('');
      if (nickname.length < 2 || nickname.length > 14) {
        setErr('닉네임은 2~14자로 입력해 주세요.');
        return;
      }
      if (!pendingKakaoSetupToken) {
        setErr('카카오 인증 세션이 만료되었습니다. 다시 카카오 로그인을 눌러주세요.');
        return;
      }
      if (btn) btn.disabled = true;
      try {
        const data = await apiFetch('/api/auth/kakao/complete-signup', {
          method: 'POST',
          body: JSON.stringify({ setupToken: pendingKakaoSetupToken, nickname }),
        });
        saveSession(data.token, data.member);
        closeKakaoSetupModal();
        if (window.RummiGame) {
          window.RummiGame.enterLobbyAsAuthenticated(data.member);
          window.RummiGame.showToast(`🎉 ${data.member.nickname}님 환영합니다! ⭐ 레이팅 1000 · 🪙 10,000 지급!`, 'success');
        }
      } catch (err) {
        setErr(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // 로그인 회원 닉네임 변경 (전적·레이팅·포인트 유지)
    document.getElementById('btnCloseChangeNickname')?.addEventListener('click', closeChangeNicknameModal);
    document.getElementById('changeNicknameForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const inp = document.getElementById('inputNewMemberNickname');
      const errEl = document.getElementById('changeNicknameError');
      const btn = document.getElementById('btnSubmitChangeNickname');
      const nickname = (inp?.value || '').trim();
      const setErr = (msg) => {
        if (!errEl) return;
        errEl.textContent = msg || '';
        errEl.classList.toggle('hidden', !msg);
      };
      setErr('');
      if (nickname.length < 2 || nickname.length > 14) {
        setErr('닉네임은 2~14자로 입력해 주세요.');
        return;
      }
      if (btn) btn.disabled = true;
      try {
        const data = await apiFetch('/api/auth/nickname', {
          method: 'POST',
          body: JSON.stringify({ nickname }),
        });
        saveSession(data.token, data.member);
        closeChangeNicknameModal();
        if (window.RummiGame) {
          window.RummiGame.enterLobbyAsAuthenticated(data.member);
          window.RummiGame.showToast(`✅ 닉네임이 [${data.member.nickname}]으로 변경되었습니다! (전적·레이팅 유지)`, 'success');
        }
      } catch (err) {
        setErr(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // 프로필 설정 모달 열기/닫기 (초상화 클릭 -> 아바타 & 닉네임 통합 변경)
    document.getElementById('btnOpenAvatarPicker')?.addEventListener('click', openAvatarPickerModal);
    document.getElementById('btnCloseAvatarPicker')?.addEventListener('click', () => {
      document.getElementById('avatarPickerModal')?.classList.add('hidden');
    });
    document.getElementById('inputProfilePhone')?.addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/[^0-9]/g, '').slice(0, 11);
    });
    document.getElementById('profileNicknameForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const inp = document.getElementById('inputProfileNickname');
      const realNameInp = document.getElementById('inputProfileRealName');
      const phoneInp = document.getElementById('inputProfilePhone');
      const errEl = document.getElementById('profileNicknameError');
      const btn = document.getElementById('btnSubmitProfileNickname');
      const nickname = (inp?.value || '').trim();
      const realName = (realNameInp?.value || '').trim();
      const phone = (phoneInp?.value || '').replace(/[^0-9]/g, '').slice(0, 11);
      const setErr = (msg) => {
        if (!errEl) return;
        errEl.textContent = msg || '';
        errEl.classList.toggle('hidden', !msg);
      };
      setErr('');
      if (nickname.length < 2 || nickname.length > 14) {
        setErr('닉네임은 2~14자로 입력해 주세요.');
        return;
      }
      if (phone && (phone.length < 10 || phone.length > 11)) {
        setErr('전화번호는 숫자 10~11자리로 입력해 주세요.');
        return;
      }
      if (btn) btn.disabled = true;
      try {
        const data = await apiFetch('/api/auth/profile', {
          method: 'POST',
          body: JSON.stringify({ nickname, realName, phone }),
        });
        saveSession(data.token, data.member);
        document.getElementById('avatarPickerModal')?.classList.add('hidden');
        if (window.RummiGame) {
          window.RummiGame.enterLobbyAsAuthenticated(data.member);
          window.RummiGame.showToast('✅ 내 정보(프로필)가 저장되었습니다!', 'success');
        }
      } catch (err) {
        setErr(err.message);
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // 로그아웃 버튼
    const btnLogout = document.getElementById('btnLogoutLobby');
    if (btnLogout) {
      btnLogout.addEventListener('click', () => {
        logout();
        if (window.RummiGame) window.RummiGame.returnToAuthScreen(true);
      });
    }

    // 랭킹·기록 모달 열기/닫기 및 탭/필터 이벤트
    document.getElementById('btnOpenLeaderboard')?.addEventListener('click', () => openLeaderboardModal('leaderboard'));
    document.getElementById('btnCloseLeaderboard')?.addEventListener('click', () => {
      if (window.RummiLobbyPanels) window.RummiLobbyPanels.close('leaderboardModal');
      else document.getElementById('leaderboardModal')?.classList.add('hidden');
    });
    document.getElementById('btnRankTabLeaderboard')?.addEventListener('click', () => {
      if (rankModalActiveTab === 'leaderboard') {
        leaderboardSortMode = leaderboardSortMode === 'rating' ? 'gold' : 'rating';
        updateLeaderboardSortButtons();
        renderLeaderboardRows();
      } else {
        setRankModalTab('leaderboard');
      }
    });
    document.getElementById('btnRankTabHistory')?.addEventListener('click', () => setRankModalTab('history'));
    document.querySelectorAll('.history-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        historyFilterMode = btn.dataset.historyMode || 'all';
        loadGameHistoryList();
      });
    });
    document.getElementById('btnHistoryScopeAll')?.addEventListener('click', () => {
      historyTargetMember = null;
      historyFilterScope = 'all';
      loadGameHistoryList();
    });
    document.getElementById('btnHistoryScopeMine')?.addEventListener('click', () => {
      historyTargetMember = null;
      historyFilterScope = 'mine';
      loadGameHistoryList();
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
    openChangeNicknameModal,
    openAvatarPickerModal,
  };
})();
