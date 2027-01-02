'use strict';

window.RummiTournament = (() => {
  const SEAT_MAP_4 = [
    { seatId: 1, seatName: '1번 자리', pIndices: [0, 0, 0, 0] },
    { seatId: 2, seatName: '2번 자리', pIndices: [1, 3, 2, 2] },
    { seatId: 3, seatName: '3번 자리', pIndices: [2, 2, 1, 3] },
    { seatId: 4, seatName: '4번 자리', pIndices: [3, 1, 3, 1] },
  ];
  const SEAT_MAP_3 = [
    { seatId: 1, seatName: '1번 자리', pIndices: [0, 0, 0, 0] },
    { seatId: 2, seatName: '2번 자리', pIndices: [1, 1, 2, 2] },
    { seatId: 3, seatName: '3번 자리', pIndices: [2, 2, 1, 1] },
  ];

  let activeTab = 'apply'; // apply | bracket | rank | instant
  let activeRound = 1;
  let filterMyTable = false;
  const expandedScoreMatchIds = new Set();
  const expandedInstantScoreIds = new Set();
  let instantRoundFilter = 0; // 0 = 전체, 1 | 2 | 3
  let instantState = { active: false, matches: [], standings: [], recentHistory: [], lobbyPreview: {} };
  const expandedHofIds = new Set();
  let adminPassword = sessionStorage.getItem('rummi_t_admin_pwd') || '';
  let isAdmin = Boolean(adminPassword);
  let showingAdminLoginWhenInactive = false;

  let tState = {
    settings: {
      tournamentActive: false,
      round1Games: 4,
      round2Games: 4,
      finalGames: 1,
      maxParticipants: 32,
    },
    applications: [],
    matches: [],
    hallOfFame: [],
  };
  let backupHistory = [];
  let applySmsVerifiedPhone = '';

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg, tone = 'info') {
    if (window.RummiGame && typeof window.RummiGame.showToast === 'function') {
      window.RummiGame.showToast(msg, tone);
    } else {
      alert(msg);
    }
  }

  function getCurrentIdentity() {
    const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
    const guestName = window.RummiGame && typeof window.RummiGame.getPlayerName === 'function'
      ? window.RummiGame.getPlayerName()
      : '';
    return {
      member,
      memberId: member ? member.id : null,
      name: member ? member.nickname : guestName,
    };
  }

  function isMeInMatch(match) {
    const id = getCurrentIdentity();
    const myLower = String(id.name || '').trim().toLowerCase();
    return (match.players || []).some((p) => {
      if (id.memberId && p.memberId && p.memberId === id.memberId) return true;
      return myLower && (
        String(p.name || '').trim().toLowerCase() === myLower ||
        String(p.nickname || '').trim().toLowerCase() === myLower
      );
    });
  }

  function isPlayerMe(p) {
    const id = getCurrentIdentity();
    const myLower = String(id.name || '').trim().toLowerCase();
    if (id.memberId && p.memberId && p.memberId === id.memberId) return true;
    return myLower && (
      String(p.name || '').trim().toLowerCase() === myLower ||
      String(p.nickname || '').trim().toLowerCase() === myLower
    );
  }

  async function tFetch(url, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const token = window.RummiAuth ? window.RummiAuth.getToken() : '';
    if (token) headers.Authorization = `Bearer ${token}`;
    if (adminPassword) headers['x-admin-password'] = adminPassword;
    const res = await fetch(url, { ...options, headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
    return data;
  }

  function syncTournamentButtonVisibility(active) {
    const btn = document.getElementById('btnOpenTournamentFromLobby');
    if (btn) btn.classList.toggle('hidden', !active);
    if (!active && !isAdmin && activeTab !== 'instant') {
      const modal = document.getElementById('tournamentModal');
      if (modal && !modal.classList.contains('hidden')) {
        modal.classList.add('hidden');
      }
    }
  }

  async function refreshState(alsoHistory = false) {
    try {
      const [data, instData] = await Promise.all([
        tFetch('/api/tournament/state'),
        tFetch('/api/tournament/instant/state').catch(() => null),
      ]);
      tState = {
        settings: data.settings || tState.settings,
        applications: data.applications || [],
        matches: data.matches || [],
        hallOfFame: Array.isArray(data.hallOfFame) ? data.hallOfFame : [],
      };
      if (instData) instantState = instData;
      isAdmin = Boolean(data.isAdmin);
      if (!isAdmin && adminPassword) {
        adminPassword = '';
        sessionStorage.removeItem('rummi_t_admin_pwd');
      }
      syncTournamentButtonVisibility(Boolean(tState.settings && tState.settings.tournamentActive));
      if (alsoHistory && isAdmin) {
        const h = await tFetch('/api/tournament/admin/history').catch(() => ({ history: [] }));
        backupHistory = h.history || [];
      }
      renderActiveTab();
      checkIntroPopup();
    } catch (err) {
      console.warn('[TournamentRefresh]', err.message);
    }
  }

  function getMyTournamentApplication() {
    const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
    if (!member) return null;
    return (tState.applications || []).find(
      (a) =>
        !a.isAI && (
          (a.memberId && a.memberId === member.id) ||
          String(a.name || '').trim().toLowerCase() === String(member.nickname || '').trim().toLowerCase()
        )
    ) || null;
  }

  function checkIntroPopup(forceCheck = false) {
    const lobbyEl = document.getElementById('chatLobbyModal');
    const inLobby = Boolean(lobbyEl && !lobbyEl.classList.contains('hidden'));
    if (!inLobby) return;
    if (!tState.settings || !tState.settings.tournamentActive || !tState.settings.showPopup) return;
    const today = new Date().toLocaleDateString();
    if (localStorage.getItem('hide_rummi_t_popup') === today) return;
    const pop = document.getElementById('tournamentIntroPopup');
    if (!pop || pop.dataset.shownOnce === '1') return;
    pop.dataset.shownOnce = '1';

    const maxCap = tState.settings.maxParticipants || 32;
    const acceptedList = (tState.applications || []).filter((a) => a.status === 'accepted');
    const humanCnt = acceptedList.filter((a) => !a.isAI).length;
    const aiCnt = acceptedList.filter((a) => a.isAI).length;
    const totalConfirmed = humanCnt + aiCnt;
    const noticeCapCustom = (tState.settings.noticeCapacity || '').trim();

    const body = document.getElementById('tournamentIntroPopupBody');
    if (body) {
      body.innerHTML = `
        <h3 class="text-lg sm:text-xl font-black text-amber-300">${esc(tState.settings.popupTitle || '루미큐브 온라인 대회')}</h3>
        <div class="flex flex-wrap justify-center gap-1.5 text-xs font-bold text-sky-200 mt-2">
          ${tState.settings.popupDate ? `<span class="px-2.5 py-1 rounded-full bg-blue-950/80 border border-blue-400/40">📅 ${esc(tState.settings.popupDate)}</span>` : ''}
          <span class="px-2.5 py-1 rounded-full bg-emerald-950/80 border border-emerald-400/40 text-emerald-200">👥 현재 신청자 ${humanCnt}명</span>
        </div>
        ${tState.settings.popupContent ? `<p class="text-xs sm:text-sm text-blue-100 whitespace-pre-line leading-relaxed mt-3 bg-slate-950/50 rounded-xl p-3 border border-blue-500/30 text-left">${esc(tState.settings.popupContent)}</p>` : ''}
      `;
    }
    const goBtn = document.getElementById('btnGoTournamentFromPopup');
    if (goBtn) {
      const myApp = getMyTournamentApplication();
      if (myApp) {
        goBtn.textContent = '🏆 대회 보기';
        goBtn.dataset.mode = 'view';
      } else {
        goBtn.textContent = '📝 대회 신청';
        goBtn.dataset.mode = 'apply';
      }
    }
    pop.classList.remove('hidden');
  }

  function openModal(initialTab = 'apply') {
    const modal = document.getElementById('tournamentModal');
    if (!modal) return;
    showingAdminLoginWhenInactive = false;
    activeTab = initialTab;
    modal.classList.remove('hidden');
    updateTabButtons();
    refreshState(isAdmin);
  }

  function closeModal() {
    showingAdminLoginWhenInactive = false;
    document.getElementById('tournamentModal')?.classList.add('hidden');
  }

  function updateTabButtons() {
    const isInstantMode = activeTab === 'instant';
    const tabBar = document.getElementById('tournamentTabBar');
    if (tabBar) tabBar.classList.toggle('hidden', isInstantMode);

    const iconEl = document.getElementById('tournamentModalIcon');
    const titleEl = document.getElementById('tournamentModalTitle');
    const copyBtn = document.getElementById('btnCopyTournamentLink');
    if (iconEl) {
      iconEl.textContent = isInstantMode ? '' : '🏆';
      iconEl.classList.toggle('hidden', isInstantMode);
    }
    if (titleEl) titleEl.textContent = isInstantMode ? '루미큐브 토너먼트' : '루미큐브 대회';
    if (copyBtn) copyBtn.classList.toggle('hidden', isInstantMode);

    ['apply', 'bracket', 'rank'].forEach((t) => {
      const btn = document.getElementById(`tTabBtn_${t}`);
      if (!btn) return;
      btn.className = t === activeTab
        ? 'px-3 py-1.5 rounded-xl font-black text-xs bg-amber-400 text-slate-950 shadow whitespace-nowrap transition'
        : 'px-3 py-1.5 rounded-xl font-bold text-xs bg-blue-950/70 text-blue-200 hover:bg-blue-900 border border-blue-500/30 whitespace-nowrap transition';
    });
  }

  function computeRankings() {
    const accepted = tState.applications.filter((a) => a.status === 'accepted');
    const prelimStats = {};
    const finalStats = {};
    const finalIds = new Set();

    accepted.forEach((u) => {
      prelimStats[u.id] = { id: u.id, name: u.name, wins: 0, score: 0, memberId: u.memberId || null };
      finalStats[u.id] = { id: u.id, name: u.name, wins: 0, score: 0, memberId: u.memberId || null };
    });

    tState.matches.forEach((m) => {
      (m.players || []).forEach((p) => {
        if (!prelimStats[p.id]) prelimStats[p.id] = { id: p.id, name: p.name, wins: 0, score: 0, memberId: p.memberId || null };
        if (!finalStats[p.id]) finalStats[p.id] = { id: p.id, name: p.name, wins: 0, score: 0, memberId: p.memberId || null };
        if (m.round === 3) finalIds.add(p.id);
      });
      if (m.results) {
        Object.entries(m.results).forEach(([uid, r]) => {
          const target = m.round === 3 ? finalStats[uid] : prelimStats[uid];
          if (target) {
            target.wins += parseInt(r.wins, 10) || 0;
            target.score += parseInt(r.score, 10) || 0;
          }
        });
      }
    });

    const finalRankings = Object.values(finalStats)
      .filter((u) => finalIds.has(u.id))
      .sort((a, b) => b.wins - a.wins || b.score - a.score);

    const prelimRankings = Object.values(prelimStats)
      .filter((u) => u.wins > 0 || u.score !== 0)
      .sort((a, b) => b.wins - a.wins || b.score - a.score);

    return { finalRankings, prelimRankings, hasFinals: tState.matches.some((m) => m.round === 3) };
  }

  // ==================== 진행중인 대회 없음 화면 ====================
  function renderInactiveView(container) {
    container.innerHTML = `
      <div class="h-full flex flex-col items-center justify-center text-center py-12 px-4 space-y-4">
        <div class="w-16 h-16 rounded-2xl bg-blue-950/80 border border-blue-400/35 flex items-center justify-center text-3xl shadow-lg">🏆</div>
        <div class="space-y-1.5">
          <h3 class="text-lg sm:text-xl font-black text-white">현재는 진행중인 대회가 없습니다.</h3>
          <p class="text-xs sm:text-sm text-blue-200/75">새로운 온라인 대회가 개설되면 이곳에서 신청 및 참가하실 수 있습니다.</p>
        </div>
        <div class="pt-4">
          <button id="btnTOpenAdminFromEmpty" type="button" class="px-3.5 py-2 rounded-xl bg-slate-950/60 hover:bg-blue-900/70 border border-blue-500/30 text-[11px] font-bold text-blue-200/80 transition">
            ⚙️ 대회 관리자 로그인
          </button>
        </div>
      </div>
    `;
    document.getElementById('btnTOpenAdminFromEmpty')?.addEventListener('click', () => {
      showingAdminLoginWhenInactive = true;
      activeTab = 'admin';
      renderActiveTab();
    });
  }

  // ==================== TAB 1: 참가신청 ====================
  function renderApplyTab(container) {
    const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
    const maxCap = tState.settings.maxParticipants || 32;
    const acceptedList = tState.applications.filter((a) => a.status === 'accepted');
    const heldList = tState.applications.filter((a) => !a.isAI && a.status === 'hold');
    const humanAcceptedList = acceptedList.filter((a) => !a.isAI);
    const aiAcceptedList = acceptedList.filter((a) => a.isAI);
    const pendingList = tState.applications.filter((a) => a.status === 'pending' && !a.isWaitlist && !a.isAI);
    const waitlist = tState.applications.filter((a) => a.status === 'pending' && a.isWaitlist && !a.isAI);
    const humanActiveCount = humanAcceptedList.length + pendingList.length;
    const myApp = member
      ? tState.applications.find(
          (a) =>
            !a.isAI && (
              (a.memberId && a.memberId === member.id) ||
              String(a.name || '').trim().toLowerCase() === String(member.nickname || '').trim().toLowerCase()
            )
        )
      : null;

    const canCancelMyApp = Boolean(myApp && (!tState.matches || tState.matches.length === 0));
    const myStatusHtml = myApp
      ? `<div class="p-3 rounded-xl ${
          myApp.status === 'accepted'
            ? 'bg-emerald-500/15 border border-emerald-400/50 text-emerald-100'
            : myApp.isWaitlist
              ? 'bg-slate-800/70 border border-slate-500/50 text-slate-200'
              : 'bg-amber-500/15 border border-amber-400/50 text-amber-100'
        } text-xs space-y-2">
          <div class="flex items-start justify-between gap-2">
            <div class="space-y-1">
              <div class="font-bold">${
                myApp.status === 'accepted'
                  ? '🟢 대회 참가가 확정되었습니다!'
                  : myApp.status === 'hold'
                    ? '⏸️ 참가 보류 상태입니다 (대진 추첨 제외)'
                    : myApp.isWaitlist
                      ? '⚪ 예비 명단에 등록되었습니다.'
                      : '🟡 대회 참가 신청 완료 (관리자 승인 대기중)'
              }</div>
              <div>신청 닉네임: <b class="text-amber-300">${esc(myApp.name)}</b></div>
            </div>
            ${canCancelMyApp
              ? '<button id="btnTCancelMyApply" type="button" class="px-2.5 py-1.5 rounded-lg bg-rose-600/85 hover:bg-rose-500 text-white font-black text-[11px] shrink-0 transition">참가 취소</button>'
              : '<span class="text-[10px] text-blue-200/70 shrink-0">대진 확정 후 취소 불가</span>'}
          </div>
        </div>`
      : '';

    const noticeTitle = (tState.settings.popupTitle || '루미큐브 온라인 대회').trim();
    const noticeDate = (tState.settings.popupDate || '').trim();
    const totalConfirmed = humanAcceptedList.length + aiAcceptedList.length;
    const noticeCapacityCustom = (tState.settings.noticeCapacity || '').trim();
    const noticeContent = (tState.settings.popupContent || '').trim();

    container.innerHTML = `
      <div class="space-y-4">
        <!-- 대회 공지 카드 -->
        <div class="p-4 rounded-2xl bg-gradient-to-br from-[#143d82]/90 to-[#0c2658]/95 border border-amber-400/50 shadow-lg space-y-2.5">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-2">
              <span class="px-2 py-0.5 rounded-full bg-amber-400/20 border border-amber-300/60 text-[10px] font-bold text-amber-200">📢 토너먼트 공지</span>
              <h3 class="text-sm sm:text-base font-black text-white">${esc(noticeTitle)}</h3>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <span class="px-2.5 py-1 rounded-xl bg-slate-950/65 border border-sky-400/35 text-sky-200">📅 일시: <b class="text-white">${esc(noticeDate || '추후 공지')}</b></span>
            <span class="px-2.5 py-1 rounded-xl bg-slate-950/65 border border-emerald-400/35 text-emerald-200">👥 참가인원: <b class="text-white">${humanAcceptedList.length} / ${maxCap}명</b> <span class="text-[11px] text-emerald-200/80">(유저 ${humanAcceptedList.length} + AI ${aiAcceptedList.length}${noticeCapacityCustom ? ` · ${esc(noticeCapacityCustom)}` : ''})</span></span>
          </div>
          ${noticeContent ? `
            <div class="p-3 rounded-xl bg-slate-950/55 border border-blue-400/25 text-xs text-blue-100 whitespace-pre-line leading-relaxed">${esc(noticeContent)}</div>
          ` : ''}
        </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <!-- 참가 신청 카드 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-black text-amber-300">📝 온라인 대회 참가 신청</h3>
            <span class="px-2 py-0.5 rounded-full bg-slate-950/70 border border-amber-400/40 text-[11px] font-bold text-amber-200">
              ${humanAcceptedList.length} / ${maxCap}명 (유저 ${humanAcceptedList.length} + AI ${aiAcceptedList.length})
            </span>
          </div>
          <p class="text-[11px] text-blue-200/80 leading-relaxed">
            로그인한 회원은 누구나 원클릭으로 신청할 수 있으며, 대진이 추첨되면 <b class="text-amber-300">대진표 탭에서 방을 클릭해 입장하거나 관전</b>할 수 있습니다.
          </p>
          ${member ? `
            <div class="p-3 rounded-xl bg-emerald-950/50 border border-emerald-400/40 text-xs text-emerald-100 space-y-1">
              <div class="font-black">✅ 회원 로그인 상태</div>
              <div>닉네임: <b class="text-amber-300">${esc(member.nickname)}</b>${member.phoneMasked ? ` · ${esc(member.phoneMasked)}` : ''}</div>
            </div>
            ${myStatusHtml || `
              <div class="space-y-2">
                <button id="btnTSubmitMemberApply" type="button" class="w-full py-2.5 rounded-xl bg-gradient-to-b from-amber-300 to-amber-500 hover:from-amber-200 hover:to-amber-400 text-slate-950 font-black text-sm shadow transition">
                  🏆 원클릭 대회 참가 신청하기
                </button>
              </div>
            `}
          ` : `
            <div class="p-4 rounded-xl bg-slate-950/60 border border-amber-400/35 text-center space-y-1.5">
              <div class="text-xs font-bold text-amber-200">🔒 로그인 후 참가 신청 가능</div>
              <p class="text-[11px] text-blue-200/75">카카오 로그인 또는 기존 회원 로그인 후 대회 참가 신청을 할 수 있습니다. 참가자 명단과 대진표는 로그인 없이도 확인할 수 있습니다.</p>
            </div>
          `}
        </div>

        <!-- 참가자 현황 카드 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <h3 class="text-sm font-black text-emerald-300">👥 대회 참가자 현황</h3>
          <div class="space-y-3">
            <div>
              <div class="text-xs font-black text-emerald-200 mb-1.5">🟢 참가 확정자 (${acceptedList.length}명 · 유저 ${humanAcceptedList.length} / AI ${aiAcceptedList.length})</div>
              <div class="flex flex-wrap gap-1.5">
                ${humanAcceptedList.map((u) => `<span class="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-400/40 text-emerald-100 text-xs font-bold">👤 ${esc(u.name)}</span>`).join('')}
                ${aiAcceptedList.map((u) => `<span class="px-2.5 py-1 rounded-lg bg-slate-800/75 border border-blue-400/30 text-blue-200/80 text-xs font-medium">🤖 ${esc(u.name)}</span>`).join('')}
                ${acceptedList.length === 0 ? '<span class="text-xs text-blue-200/50">아직 확정된 참가자가 없습니다.</span>' : ''}
              </div>
            </div>
            ${heldList.length > 0 ? `
              <div>
                <div class="text-xs font-black text-amber-300/90 mb-1.5">⏸️ 참가 보류 (${heldList.length}명 · 대진 제외)</div>
                <div class="flex flex-wrap gap-1.5">
                  ${heldList.map((u) => `<span class="px-2.5 py-1 rounded-lg bg-slate-800/75 border border-amber-400/40 text-amber-200/85 text-xs font-bold">⏸ ${esc(u.name)}</span>`).join('')}
                </div>
              </div>
            ` : ''}
            ${waitlist.length > 0 ? `
              <div>
                <div class="text-xs font-black text-slate-300 mb-1.5">⚪ 예비 명단 (${waitlist.length}명)</div>
                <div class="flex flex-wrap gap-1.5">
                  ${waitlist.map((u) => `<span class="px-2.5 py-1 rounded-lg bg-slate-700/60 text-slate-200 text-xs font-bold">${esc(u.name)}</span>`).join('')}
                </div>
              </div>
            ` : ''}
          </div>
        </div>
      </div>
      </div>
    `;

    document.getElementById('btnTSubmitMemberApply')?.addEventListener('click', async () => {
      try {
        const res = await tFetch('/api/tournament/apply', {
          method: 'POST',
          body: JSON.stringify({}),
        });
        toast(res.message, 'success');
        refreshState();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('btnTCancelMyApply')?.addEventListener('click', async () => {
      if (!confirm('대회 참가 신청을 취소하시겠습니까?')) return;
      try {
        const res = await tFetch('/api/tournament/apply', { method: 'DELETE' });
        toast(res.message || '참가 신청이 취소되었습니다.', 'success');
        refreshState();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // ==================== TAB 2: 대진표 / 온라인 대회방 입장 ====================
  function renderBracketTab(container) {
    const gameCount = activeRound === 1
      ? (tState.settings.round1Games || 4)
      : activeRound === 2
        ? (tState.settings.round2Games || 4)
        : (tState.settings.finalGames || 1);

    let list = tState.matches.filter((m) => m.round === activeRound);
    if (filterMyTable) {
      list = list.filter((m) => isMeInMatch(m));
    }

    const matchesHtml = list.length === 0
      ? '<div class="p-8 rounded-2xl bg-blue-950/50 border border-blue-500/25 text-center text-xs text-blue-200/70">해당 라운드의 대진표가 아직 추첨되지 않았습니다.</div>'
      : `<div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          ${list.map((m) => {
            const seats = (m.players?.length || 4) === 3 ? SEAT_MAP_3 : SEAT_MAP_4;
            const amIAssigned = isMeInMatch(m);
            const target = m.targetGames || gameCount;
            const played = Number(m.setsPlayed || 0);
            const isCompleted = m.status === 'completed' || played >= target;
            const statusBadge = isCompleted
              ? '<span class="px-2 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/50 text-emerald-200 text-[10px] font-black">완료</span>'
              : played > 0
                ? `<span class="px-2 py-0.5 rounded-full bg-amber-500/25 border border-amber-400/50 text-amber-200 text-[10px] font-black">진행중 ${played}/${target}</span>`
                : `<span class="px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-400/40 text-sky-200 text-[10px] font-black">대기중 (0/${target})</span>`;

            const isScoreOpen = expandedScoreMatchIds.has(m.id);
            const scoreBtnHtml = `<button type="button" data-toggle-score="${m.id}" class="btn-t-toggle-score px-2 py-0.5 rounded-full border text-[10px] font-bold transition ${
              isScoreOpen
                ? 'bg-sky-400 text-slate-950 border-sky-200 shadow'
                : 'bg-slate-950/75 hover:bg-blue-900 text-sky-200 border-sky-400/45'
            }">${isScoreOpen ? '▲ 점수닫기' : '📊 점수보기'}</button>`;

            let scoreTableHtml = '';
            if (isScoreOpen) {
              const hasAnyResult = played > 0 || (m.results && Object.keys(m.results).length > 0);
              if (!hasAnyResult) {
                scoreTableHtml = '<div class="p-3 rounded-xl bg-slate-950/65 border border-sky-400/30 text-center text-[11px] text-blue-200/75">아직 종료된 세트가 없습니다.</div>';
              } else {
                const playerScoreRows = (m.players || []).map((p) => {
                  const r = (m.results && m.results[p.id]) || {};
                  const rawSetArr = Array.isArray(r.setScores) ? r.setScores : [];
                  const setVals = Array.from({ length: target }, (_, idx) => {
                    if (rawSetArr[idx] !== undefined && rawSetArr[idx] !== null && rawSetArr[idx] !== '') {
                      return Number(rawSetArr[idx]);
                    }
                    if (rawSetArr.length === 0 && idx === 0 && typeof r.score === 'number' && played >= 1) {
                      return Number(r.score);
                    }
                    return null;
                  });
                  const hasNumeric = setVals.some((v) => typeof v === 'number' && !Number.isNaN(v));
                  const totalScore = hasNumeric
                    ? setVals.reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0)
                    : Number(r.score || 0);
                  const wins = Number(r.wins || 0);
                  return { player: p, setVals, wins, totalScore };
                }).sort((a, b) => (b.wins - a.wins) || (b.totalScore - a.totalScore));

                const fmtScore = (v) => {
                  if (v === null || v === undefined || Number.isNaN(v)) return '<span class="text-slate-500">-</span>';
                  if (v > 0) return `<span class="text-emerald-300">+${v}</span>`;
                  if (v < 0) return `<span class="text-rose-300">${v}</span>`;
                  return '<span class="text-slate-300">0</span>';
                };

                scoreTableHtml = `
                  <div class="rounded-xl bg-slate-950/75 border border-sky-400/40 overflow-x-auto">
                    <table class="w-full text-[11px] border-collapse text-center">
                      <thead>
                        <tr class="bg-sky-950/60 text-sky-200 border-b border-sky-400/25">
                          <th class="py-1.5 px-2">순위</th>
                          <th class="py-1.5 px-2 text-left">참가자</th>
                          ${Array.from({ length: target }, (_, idx) => `<th class="py-1.5 px-1.5">${idx + 1}세트</th>`).join('')}
                          <th class="py-1.5 px-1.5 text-amber-200">승</th>
                          <th class="py-1.5 px-2 text-right text-emerald-200">합계</th>
                        </tr>
                      </thead>
                      <tbody class="divide-y divide-blue-900/50">
                        ${playerScoreRows.map((row, rIdx) => {
                          const isMe = !row.player.isAI && isPlayerMe(row.player);
                          const rankLabel = rIdx === 0 ? '🥇' : rIdx === 1 ? '🥈' : rIdx === 2 ? '🥉' : `${rIdx + 1}`;
                          return `
                            <tr class="${isMe ? 'bg-amber-400/10' : ''}">
                              <td class="py-1.5 px-2 font-bold text-amber-200">${rankLabel}</td>
                              <td class="py-1.5 px-2 text-left font-bold whitespace-nowrap ${isMe ? 'text-amber-300' : 'text-white'}">${esc(row.player.name)}${isMe ? ' <span class="text-[9px]">(나)</span>' : ''}</td>
                              ${row.setVals.map((v) => `<td class="py-1.5 px-1.5 font-bold tabular-nums whitespace-nowrap">${fmtScore(v)}</td>`).join('')}
                              <td class="py-1.5 px-1.5 font-black text-amber-300 tabular-nums">${row.wins}</td>
                              <td class="py-1.5 px-2 text-right font-black tabular-nums whitespace-nowrap">${fmtScore(row.totalScore)}</td>
                            </tr>
                          `;
                        }).join('')}
                      </tbody>
                    </table>
                  </div>
                `;
              }
            }

            return `
              <div class="p-4 rounded-2xl bg-blue-950/65 border ${amIAssigned ? 'border-amber-400/75 shadow-lg shadow-amber-500/10' : 'border-blue-500/35'} space-y-3">
                <div class="flex justify-between items-center border-b border-blue-500/25 pb-2 gap-2 flex-wrap">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-black text-sm text-amber-300">${m.round === 3 ? '🏆 결승전' : `${m.round} 라운드`} ${m.tableNumber}번 테이블</span>
                    ${statusBadge}
                    ${scoreBtnHtml}
                  </div>
                  ${m.roomCode && !isCompleted ? `<button type="button" data-enter-match="${m.id}" class="btn-t-enter-room text-[11px] font-black text-amber-200 bg-slate-950/75 hover:bg-amber-400/20 border border-amber-400/40 px-2 py-0.5 rounded-lg tracking-wider transition">방 ${esc(m.roomCode)}</button>` : (m.roomCode ? `<span class="text-[11px] font-bold text-slate-400 bg-slate-950/50 border border-slate-700 px-2 py-0.5 rounded-lg">방 ${esc(m.roomCode)} (종료)</span>` : '')}
                </div>
                ${scoreTableHtml}

                <div class="overflow-x-auto">
                  <table class="w-full text-center text-xs border-collapse">
                    <thead>
                      <tr class="bg-slate-950/60 text-blue-200 font-black">
                        <th class="p-2 text-left">자리</th>
                        ${Array.from({ length: target }, (_, i) => `<th class="p-2">G${i + 1}</th>`).join('')}
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-blue-900/60">
                      ${seats.map((seat) => `
                        <tr>
                          <td class="p-2 text-left font-bold text-blue-200 whitespace-nowrap">${seat.seatName}</td>
                          ${Array.from({ length: target }, (_, gIdx) => {
                            const pIdx = seat.pIndices[gIdx % seat.pIndices.length];
                            const p = m.players ? m.players[pIdx] : null;
                            const isMe = p && !p.isAI && isPlayerMe(p);
                            const label = p ? `${p.isAI ? '🤖 ' : ''}${esc(p.name)}` : '-';
                            return `<td class="p-2 font-bold whitespace-nowrap ${isMe ? 'text-amber-300 bg-amber-400/15' : (p && p.isAI ? 'text-blue-200/80' : 'text-white')}">${label}${isMe ? ' <span class="text-[9px] text-amber-300">(나)</span>' : ''}</td>`;
                          }).join('')}
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>

                <div class="pt-1">
                  ${isCompleted ? `
                    <div class="w-full py-2.5 rounded-xl bg-slate-900/75 border border-slate-700 text-slate-400 font-bold text-xs sm:text-sm text-center">
                      ✅ 종료된 라운드입니다 (입장 불가)
                    </div>
                  ` : (amIAssigned ? `
                    <button type="button" data-enter-match="${m.id}" class="btn-t-enter-room w-full py-2.5 rounded-xl bg-gradient-to-b from-emerald-400 to-emerald-600 hover:from-emerald-300 hover:to-emerald-500 text-slate-950 font-black text-xs sm:text-sm shadow-lg transition active:scale-[0.99]">
                      🎮 내 대회방 입장하기 ${m.roomCode ? `(방 ${esc(m.roomCode)})` : ''}
                    </button>
                  ` : `
                    <button type="button" data-enter-match="${m.id}" class="btn-t-enter-room w-full py-2.5 rounded-xl bg-sky-900/75 hover:bg-sky-800/85 border border-sky-400/50 text-sky-100 font-bold text-xs sm:text-sm shadow transition active:scale-[0.99]">
                      👀 게임방 참관(관전) 입장하기 ${m.roomCode ? `(방 ${esc(m.roomCode)})` : ''}
                    </button>
                  `)}
                </div>
              </div>
            `;
          }).join('')}
        </div>`;

    container.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-2xl bg-blue-950/65 border border-blue-500/35">
          <div class="flex items-center gap-1.5">
            ${[{ id: 1, label: '1라운드' }, { id: 2, label: '2라운드' }, { id: 3, label: '결승전' }].map((r) => `
              <button type="button" data-round="${r.id}" class="t-round-btn px-3 py-1.5 rounded-xl font-black text-xs transition ${
                activeRound === r.id ? 'bg-amber-400 text-slate-950 shadow' : 'bg-slate-950/60 text-blue-200 hover:bg-blue-900'
              }">${r.label}</button>
            `).join('')}
          </div>
          <div class="flex items-center gap-2">
            <span class="text-[11px] font-bold text-emerald-300">게임 종료 시 결과·순위 자동 기록</span>
            <button id="btnTToggleMyTable" type="button" class="px-3 py-1.5 rounded-xl text-xs font-black ${
              filterMyTable ? 'bg-sky-400 text-slate-950' : 'bg-slate-950/70 text-sky-200 border border-sky-400/40'
            }">${filterMyTable ? '전체 보기' : '내 대진만'}</button>
          </div>
        </div>
        ${matchesHtml}
      </div>
    `;

    container.querySelectorAll('.t-round-btn').forEach((b) => {
      b.addEventListener('click', () => {
        activeRound = parseInt(b.dataset.round, 10);
        renderBracketTab(container);
      });
    });
    document.getElementById('btnTToggleMyTable')?.addEventListener('click', () => {
      filterMyTable = !filterMyTable;
      renderBracketTab(container);
    });
    container.querySelectorAll('.btn-t-toggle-score').forEach((b) => {
      b.addEventListener('click', () => {
        const mid = b.dataset.toggleScore;
        if (!mid) return;
        if (expandedScoreMatchIds.has(mid)) expandedScoreMatchIds.delete(mid);
        else expandedScoreMatchIds.add(mid);
        renderBracketTab(container);
      });
    });
    container.querySelectorAll('.btn-t-enter-room').forEach((b) => {
      b.addEventListener('click', async () => {
        const matchId = b.dataset.enterMatch;
        const id = getCurrentIdentity();
        try {
          const res = await tFetch(`/api/tournament/matches/${matchId}/enter-room`, {
            method: 'POST',
            body: JSON.stringify({ playerName: id.name }),
          });
          if (res && res.roomCode && window.RummiGame && typeof window.RummiGame.joinRoomByCode === 'function') {
            closeModal();
            window.RummiGame.joinRoomByCode(res.roomCode);
          }
        } catch (err) {
          toast(err.message, 'error');
        }
      });
    });
  }

  // ==================== TAB 3: 순위표 (자동 집계) ====================
  function renderRankTab(container) {
    const { finalRankings, prelimRankings, hasFinals } = computeRankings();

    const makeTable = (title, rows, accent) => `
      <div class="rounded-2xl bg-blue-950/65 border ${accent} overflow-hidden">
        <div class="px-4 py-3 bg-slate-950/60 border-b border-blue-500/25 flex items-center justify-between">
          <span class="font-black text-sm text-amber-300">${title}</span>
          <span class="text-[10px] font-bold text-emerald-300">자동 집계</span>
        </div>
        <table class="w-full text-xs">
          <thead>
            <tr class="bg-slate-950/40 text-blue-200/80">
              <th class="p-2.5 text-center">순위</th>
              <th class="p-2.5 text-left">참가자</th>
              <th class="p-2.5 text-center">승수</th>
              <th class="p-2.5 text-right">점수</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-blue-900/50">
            ${rows.length === 0
              ? '<tr><td colspan="4" class="p-6 text-center text-blue-200/60">아직 종료된 경기가 없습니다. 게임이 끝나면 자동으로 집계됩니다.</td></tr>'
              : rows.map((u, idx) => `
                <tr class="${isPlayerMe(u) ? 'bg-amber-400/15' : ''}">
                  <td class="p-2.5 text-center font-black ${idx < 3 ? 'text-amber-300' : 'text-blue-200'}">${idx + 1}</td>
                  <td class="p-2.5 font-bold text-white">${esc(u.name)}${isPlayerMe(u) ? ' <span class="text-[10px] text-amber-300">(나)</span>' : ''}</td>
                  <td class="p-2.5 text-center font-black text-sky-300">${u.wins}승</td>
                  <td class="p-2.5 text-right font-black tabular-nums ${u.score >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${u.score > 0 ? `+${u.score}` : u.score}</td>
                </tr>
              `).join('')}
          </tbody>
        </table>
      </div>
    `;

    const hofList = Array.isArray(tState.hallOfFame) ? tState.hallOfFame.slice(0, 10) : [];
    const formatHofDate = (iso) => {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
    };

    const hofHtml = `
      <div class="rounded-2xl bg-gradient-to-b from-[#17366e]/90 to-[#0c214a]/95 border border-amber-400/55 overflow-hidden h-fit">
        <div class="px-4 py-3 bg-slate-950/65 border-b border-amber-400/30 flex items-center justify-between">
          <span class="font-black text-sm text-amber-300">🏛️ 명예의 전당</span>
          <span class="text-[10px] font-bold text-amber-200/80">최근 10개 대회</span>
        </div>
        <div class="p-3 space-y-2">
          ${hofList.length === 0
            ? '<div class="py-6 text-center text-xs text-blue-200/60">아직 기록된 역대 대회 우승자가 없습니다.<br/>결승전이 종료되면 자동으로 등재됩니다.</div>'
            : hofList.map((item, idx) => {
              const isOpen = expandedHofIds.has(item.id);
              const dateStr = formatHofDate(item.playedAt);
              const finalists = Array.isArray(item.finalists) ? item.finalists : [];
              const opponentsHtml = isOpen
                ? `<div class="mt-2 pt-2 border-t border-amber-400/25 space-y-1 text-[11px]">
                    <div class="text-[10px] font-bold text-sky-200 mb-1">🏆 결승전 최종 결과 (상대 포함)</div>
                    ${finalists.length === 0
                      ? '<div class="text-blue-200/60">결승 상세 기록 없음</div>'
                      : finalists.map((f, fIdx) => `
                        <div class="flex items-center justify-between gap-2 px-2 py-1 rounded-lg ${fIdx === 0 ? 'bg-amber-400/15 text-amber-200' : 'bg-slate-950/55 text-blue-100/90'}">
                          <span class="truncate font-bold">${fIdx === 0 ? '👑 ' : `${fIdx + 1}위 `}${esc(f.name)}</span>
                          <span class="shrink-0 tabular-nums font-bold">${f.wins}승 · <span class="${f.score >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${f.score > 0 ? `+${f.score}` : f.score}점</span></span>
                        </div>
                      `).join('')}
                  </div>`
                : '';

              return `
                <div class="rounded-xl bg-slate-950/60 border ${isOpen ? 'border-amber-400/70' : 'border-blue-500/30 hover:border-amber-400/50'} p-2.5 transition">
                  <button type="button" data-hof-id="${esc(item.id)}" class="btn-t-hof-toggle w-full text-left flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="flex items-center gap-1.5">
                        <span class="px-1.5 py-0.5 rounded bg-amber-400/20 border border-amber-400/45 text-amber-300 text-[10px] font-black shrink-0">${idx + 1}</span>
                        <span class="font-black text-xs text-white truncate">👑 ${esc(item.championName)}</span>
                      </div>
                      <div class="text-[10px] text-blue-200/70 truncate mt-0.5">${esc(item.title)}${dateStr ? ` · ${dateStr}` : ''}</div>
                    </div>
                    <span class="text-[10px] text-sky-300 font-bold shrink-0">${isOpen ? '▲' : '상대보기 ▼'}</span>
                  </button>
                  ${opponentsHtml}
                </div>
              `;
            }).join('')}
        </div>
      </div>
    `;

    container.innerHTML = `
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
        <div class="lg:col-span-2 space-y-4">
          ${hasFinals ? makeTable('🏆 결승전 최종 순위', finalRankings, 'border-amber-400/60') : ''}
          ${makeTable('📊 예선 종합 순위 (1~2라운드)', prelimRankings, 'border-blue-500/40')}
        </div>
        <div class="lg:col-span-1">
          ${hofHtml}
        </div>
      </div>
    `;

    container.querySelectorAll('.btn-t-hof-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const hid = btn.dataset.hofId;
        if (!hid) return;
        if (expandedHofIds.has(hid)) expandedHofIds.delete(hid);
        else expandedHofIds.add(hid);
        renderRankTab(container);
      });
    });
  }

  // ==================== TAB 4: 관리자 ====================
  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function renderAdminTab(container) {
    if (!isAdmin) {
      container.innerHTML = `
        <div class="max-w-xs mx-auto p-6 rounded-2xl bg-blue-950/70 border border-blue-500/40 text-center space-y-3 my-6">
          <div class="text-2xl">🔐</div>
          <div class="font-black text-base text-white">대회 관리자 인증</div>
          <input id="tAdminPwdInput" type="password" placeholder="관리자 비밀번호" class="w-full px-3 py-2.5 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-center font-black tracking-widest outline-none" />
          <button id="btnTAdminLogin" type="button" class="w-full py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-sm">접속</button>
          ${!tState.settings.tournamentActive ? '<button id="btnTAdminBackEmpty" type="button" class="w-full py-2 rounded-xl bg-slate-900 text-blue-200 font-bold text-xs">← 돌아가기</button>' : ''}
        </div>
      `;
      document.getElementById('btnTAdminLogin')?.addEventListener('click', async () => {
        const pwd = document.getElementById('tAdminPwdInput')?.value || '';
        try {
          await tFetch('/api/tournament/admin/verify', { method: 'POST', body: JSON.stringify({ password: pwd }) });
          adminPassword = pwd;
          sessionStorage.setItem('rummi_t_admin_pwd', pwd);
          isAdmin = true;
          showingAdminLoginWhenInactive = false;
          toast('관리자 인증 완료!', 'success');
          updateTabButtons();
          refreshState(true);
        } catch (err) { toast(err.message, 'error'); }
      });
      document.getElementById('btnTAdminBackEmpty')?.addEventListener('click', () => {
        showingAdminLoginWhenInactive = false;
        renderActiveTab();
      });
      return;
    }

    const s = tState.settings;
    const pendingRegular = tState.applications.filter((a) => a.status === 'pending' && !a.isWaitlist);
    const pendingWaitlist = tState.applications.filter((a) => a.status === 'pending' && a.isWaitlist);
    const accepted = tState.applications.filter((a) => a.status === 'accepted');

    container.innerHTML = `
      <div class="space-y-4 text-xs">
        <!-- 0. 대회 진행 활성화 ON/OFF -->
        <div class="p-4 rounded-2xl ${s.tournamentActive ? 'bg-emerald-950/55 border-emerald-400/60' : 'bg-rose-950/45 border-rose-400/50'} border flex items-center justify-between gap-3 flex-wrap">
          <div>
            <div class="font-black text-sm ${s.tournamentActive ? 'text-emerald-300' : 'text-rose-200'}">
              ${s.tournamentActive ? '🟢 현재 대회 진행 중 (사용자 입장 가능)' : '🔴 현재 대회 비활성화 (사용자에게 "진행중인 대회가 없습니다" 표시)'}
            </div>
            <div class="text-[11px] text-blue-100/80 mt-0.5">대회를 열거나 마감할 때 아래 버튼으로 즉시 전환할 수 있습니다.</div>
          </div>
          <button id="btnTToggleActive" type="button" class="px-4 py-2.5 rounded-xl font-black text-xs shadow transition ${
            s.tournamentActive ? 'bg-rose-500 hover:bg-rose-400 text-white' : 'bg-emerald-400 hover:bg-emerald-300 text-slate-950'
          }">${s.tournamentActive ? '대회 종료(비활성화)' : '🏆 대회 시작(활성화)'}</button>
        </div>

        <!-- 1. 수동 신청자 추가 & 참가자 관리 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <div class="font-black text-sm text-amber-300">👥 참가자 관리 (확정 ${accepted.length}명 · 승인대기 ${pendingRegular.length}명 · 예비 ${pendingWaitlist.length}명)</div>

          <!-- 수동 추가 폼 -->
          <div class="p-3 rounded-xl bg-slate-950/55 border border-sky-400/35 space-y-2">
            <div class="font-black text-sky-300">➕ 관리자 수동 신청자 추가 (즉시 확정)</div>
            <div class="flex flex-col sm:flex-row gap-2">
              <input id="tManualName" type="text" maxlength="20" placeholder="참가자 닉네임 (필수)" class="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-blue-500/40 text-white font-bold outline-none" />
              <input id="tManualPhone" type="tel" maxlength="11" placeholder="전화번호 (선택)" class="sm:w-40 px-3 py-2 rounded-xl bg-slate-900 border border-blue-500/40 text-white font-bold outline-none" />
              <button id="btnTAddManual" type="button" class="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-black shrink-0">추가</button>
            </div>
          </div>

          <!-- 신청자/확정자 목록 -->
          <div class="space-y-2 max-h-60 overflow-y-auto custom-scroll pr-1">
            ${[...pendingRegular, ...pendingWaitlist].map((a) => `
              <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-400/35">
                <div>
                  <span class="font-black text-white">${esc(a.name)}</span>
                  ${a.isWaitlist ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-slate-700 text-slate-200 text-[10px]">예비</span>' : '<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-500/30 text-amber-200 text-[10px]">승인대기</span>'}
                  <div class="text-[11px] text-blue-200/75">${esc(a.phone || a.phoneMasked || '')}</div>
                </div>
                <div class="flex gap-1.5">
                  <button data-approve="${a.id}" class="btn-t-approve px-2.5 py-1 rounded-lg bg-emerald-400 text-slate-950 font-black">승인</button>
                  <button data-reject="${a.id}" class="btn-t-reject px-2.5 py-1 rounded-lg bg-rose-500/80 text-white font-bold">삭제</button>
                </div>
              </div>
            `).join('')}
            ${accepted.map((a) => `
              <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/50 border border-emerald-500/30">
                <div>
                  <span class="font-black text-white">${esc(a.name)}</span>
                  <span class="ml-1 px-1.5 py-0.5 rounded bg-emerald-500/30 text-emerald-200 text-[10px] font-bold">확정</span>
                  ${a.isManual ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-sky-500/25 text-sky-200 text-[10px]">수동추가</span>' : ''}
                  <div class="text-[11px] text-blue-200/75">${esc(a.phone || a.phoneMasked || '전화번호 없음')}</div>
                </div>
                <button data-reject="${a.id}" class="btn-t-reject px-2.5 py-1 rounded-lg bg-rose-900/80 hover:bg-rose-800 text-rose-200 font-bold">삭제</button>
              </div>
            `).join('')}
            ${tState.applications.length === 0 ? '<div class="text-center text-blue-200/60 py-3">등록된 참가자가 없습니다.</div>' : ''}
          </div>
        </div>

        <!-- 2. 대진 추첨 (게임방 자동 생성) & CSV -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-2.5">
            <div class="font-black text-sm text-amber-300">🎲 대진 추첨 & 게임방 자동 생성 (확정 ${accepted.length}명)</div>
            <div class="grid grid-cols-3 gap-2">
              <button data-draw="1" class="btn-t-draw py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black">1R 추첨</button>
              <button data-draw="2" class="btn-t-draw py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black">2R 중복방지</button>
              <button data-draw="3" class="btn-t-draw py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-black">결승 TOP4</button>
            </div>
          </div>
          <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-2.5">
            <div class="font-black text-sm text-sky-300">📥 CSV 데이터 내보내기</div>
            <div class="grid grid-cols-3 gap-2">
              <button id="btnTCsvUsers" class="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-blue-400/35 text-blue-100 font-bold">참가자</button>
              <button id="btnTCsvResults" class="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-blue-400/35 text-blue-100 font-bold">경기결과</button>
              <button id="btnTCsvRank" class="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-blue-400/35 text-blue-100 font-bold">순위표</button>
            </div>
          </div>
        </div>

        <!-- 3. 대회 진행 & 안내 팝업 설정 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <div class="flex items-center justify-between">
            <span class="font-black text-sm text-amber-300">⚙️ 대회 진행 및 팝업 설정</span>
            <label class="flex items-center gap-1.5 font-bold text-blue-100 cursor-pointer">
              <input id="tSetShowPopup" type="checkbox" ${s.showPopup ? 'checked' : ''} />
              <span>안내 팝업 표시</span>
            </label>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div><label class="text-[10px] text-blue-200">최대 정원(4~64)</label><input id="tSetMaxP" type="number" min="4" max="64" value="${s.maxParticipants || 32}" class="w-full mt-0.5 px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
            <div><label class="text-[10px] text-blue-200">1라운드 세트수</label><input id="tSetR1" type="number" min="1" max="4" value="${s.round1Games || 4}" class="w-full mt-0.5 px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
            <div><label class="text-[10px] text-blue-200">2라운드 세트수</label><input id="tSetR2" type="number" min="1" max="4" value="${s.round2Games || 4}" class="w-full mt-0.5 px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
            <div><label class="text-[10px] text-blue-200">결승전 세트수</label><input id="tSetFin" type="number" min="1" max="4" value="${s.finalGames || 1}" class="w-full mt-0.5 px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input id="tSetTitle" type="text" value="${esc(s.popupTitle || '')}" placeholder="대회 제목" class="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" />
            <input id="tSetDate" type="text" value="${esc(s.popupDate || '')}" placeholder="일시 (예: 12월 20일 오후 2시)" class="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" />
            <input id="tSetLoc" type="text" value="${esc(s.popupLocation || '')}" placeholder="장소 (예: 온라인 루미큐브 클럽)" class="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" />
            <input id="tSetFee" type="text" value="${esc(s.popupFee || '')}" placeholder="참가비 / 상금" class="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" />
          </div>
          <textarea id="tSetContent" rows="2" placeholder="대회 안내 내용" class="w-full px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold">${esc(s.popupContent || '')}</textarea>
          <button id="btnTSaveSettings" type="button" class="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-black">설정 저장</button>
        </div>

        <!-- 4. 경기 결과 현황 & 수동 보정 -->
        ${tState.matches.length > 0 ? `
          <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-2.5">
            <div class="font-black text-sm text-emerald-300">✏️ 테이블별 자동 기록 현황 / 수동 수정</div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              ${tState.matches.map((m) => `
                <div class="p-2.5 rounded-xl bg-slate-950/55 border border-blue-500/30 space-y-1.5">
                  <div class="flex justify-between font-black text-amber-200">
                    <span>${m.round === 3 ? '결승' : `${m.round}R`} · 테이블 ${m.tableNumber} ${m.roomCode ? `(방 ${esc(m.roomCode)})` : ''}</span>
                    <span>${m.setsPlayed || 0}/${m.targetGames || 4}세트</span>
                  </div>
                  ${(m.players || []).map((p) => {
                    const r = m.results?.[p.id] || { wins: '', score: '' };
                    return `
                      <div class="flex items-center gap-1.5">
                        <span class="w-20 truncate font-bold text-white">${esc(p.name)}</span>
                        <input type="number" data-edit-m="${m.id}" data-edit-p="${p.id}" data-field="wins" value="${r.wins ?? ''}" placeholder="승" class="w-12 px-1.5 py-1 rounded bg-slate-900 border border-blue-500/40 text-center text-white font-bold" />
                        <input type="number" data-edit-m="${m.id}" data-edit-p="${p.id}" data-field="score" value="${r.score ?? ''}" placeholder="점수" class="flex-1 px-1.5 py-1 rounded bg-slate-900 border border-blue-500/40 text-center text-white font-bold" />
                      </div>
                    `;
                  }).join('')}
                  <button data-save-match="${m.id}" class="btn-t-save-match w-full py-1.5 rounded-lg bg-emerald-400 text-slate-950 font-black">스코어 수동 저장</button>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <!-- 5. 단체 문자 발송 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-2">
          <div class="font-black text-sm text-sky-300">📨 단체 문자 발송 (Solapi)</div>
          <textarea id="tBulkSmsText" rows="2" placeholder="참가자 공지 문구를 입력하세요" class="w-full px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white font-bold">${esc(s.smsText || '')}</textarea>
          <div class="grid grid-cols-2 gap-2">
            <button id="btnTSmsAccepted" class="py-2 rounded-xl bg-sky-400 text-slate-950 font-black">확정자 (${accepted.length}명) 발송</button>
            <button id="btnTSmsPending" class="py-2 rounded-xl bg-amber-400 text-slate-950 font-black">대기자 (${pendingRegular.length + pendingWaitlist.length}명) 발송</button>
          </div>
        </div>

        <!-- 6. 백업 및 초기화 -->
        <div class="p-4 rounded-2xl bg-rose-950/35 border border-rose-500/40 space-y-2.5">
          <div class="font-black text-sm text-rose-300">⚠️ 백업 및 데이터 초기화</div>
          <div class="grid grid-cols-3 gap-2">
            <button id="btnTBackup" class="py-2 rounded-xl bg-slate-900 border border-blue-400/40 text-blue-100 font-black">💾 결과 백업</button>
            <button id="btnTResetMatches" class="py-2 rounded-xl bg-rose-900/70 border border-rose-400/40 text-rose-100 font-black">대진표 초기화</button>
            <button id="btnTResetAll" class="py-2 rounded-xl bg-rose-600 text-white font-black">전체 초기화</button>
          </div>
          ${backupHistory.length > 0 ? `
            <div class="space-y-1 pt-1">
              ${backupHistory.slice(0, 5).map((h) => `
                <div class="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-950/60 border border-blue-500/25">
                  <span class="text-[11px] text-blue-100">${new Date(h.savedAt).toLocaleString('ko-KR')} (참가자 ${h.userCount}명)</span>
                  <div class="flex gap-1.5">
                    <button data-dl-hist="${h.id}" class="btn-t-dl-hist px-2 py-0.5 rounded bg-sky-500/30 text-sky-200 font-bold">JSON</button>
                    <button data-del-hist="${h.id}" class="btn-t-del-hist px-2 py-0.5 rounded bg-rose-500/30 text-rose-200 font-bold">삭제</button>
                  </div>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>
      </div>
    `;

    // Wire Admin actions
    document.getElementById('btnTToggleActive')?.addEventListener('click', async () => {
      const nextActive = !s.tournamentActive;
      try {
        await tFetch('/api/tournament/admin/settings', {
          method: 'PUT',
          body: JSON.stringify({ tournamentActive: nextActive }),
        });
        toast(nextActive ? '🏆 대회가 활성화되었습니다!' : '대회가 비활성화(마감)되었습니다.', 'success');
        refreshState(true);
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('btnTAddManual')?.addEventListener('click', async () => {
      const name = (document.getElementById('tManualName')?.value || '').trim();
      const phone = (document.getElementById('tManualPhone')?.value || '').replace(/[^0-9]/g, '');
      if (!name) return toast('추가할 참가자 닉네임을 입력해 주세요.', 'error');
      try {
        const res = await tFetch('/api/tournament/admin/applications/manual', {
          method: 'POST',
          body: JSON.stringify({ name, phone }),
        });
        toast(res.message, 'success');
        refreshState(true);
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('btnTSaveSettings')?.addEventListener('click', async () => {
      try {
        await tFetch('/api/tournament/admin/settings', {
          method: 'PUT',
          body: JSON.stringify({
            showPopup: Boolean(document.getElementById('tSetShowPopup')?.checked),
            maxParticipants: Math.max(4, Math.min(64, parseInt(document.getElementById('tSetMaxP')?.value, 10) || 32)),
            round1Games: parseInt(document.getElementById('tSetR1')?.value, 10) || 4,
            round2Games: parseInt(document.getElementById('tSetR2')?.value, 10) || 4,
            finalGames: parseInt(document.getElementById('tSetFin')?.value, 10) || 1,
            popupTitle: document.getElementById('tSetTitle')?.value || '',
            popupDate: document.getElementById('tSetDate')?.value || '',
            popupLocation: document.getElementById('tSetLoc')?.value || '',
            popupFee: document.getElementById('tSetFee')?.value || '',
            popupContent: document.getElementById('tSetContent')?.value || '',
          }),
        });
        toast('대회 설정이 저장되었습니다.', 'success');
        refreshState(true);
      } catch (err) { toast(err.message, 'error'); }
    });

    container.querySelectorAll('.btn-t-approve').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await tFetch(`/api/tournament/admin/applications/${b.dataset.approve}/approve`, { method: 'POST' });
          toast('참가 신청이 승인되었습니다.', 'success');
          refreshState(true);
        } catch (err) { toast(err.message, 'error'); }
      });
    });

    container.querySelectorAll('.btn-t-reject').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('해당 참가자를 삭제하시겠습니까?')) return;
        try {
          await tFetch(`/api/tournament/admin/applications/${b.dataset.reject}`, { method: 'DELETE' });
          toast('삭제되었습니다.', 'info');
          refreshState(true);
        } catch (err) { toast(err.message, 'error'); }
      });
    });

    container.querySelectorAll('.btn-t-draw').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = b.dataset.draw;
        if (!confirm(`${r === '3' ? '결승전' : `${r}라운드`} 대진을 추첨하고 온라인 게임방을 생성하시겠습니까?`)) return;
        try {
          const res = await tFetch(`/api/tournament/admin/draw/${r}`, { method: 'POST' });
          toast(res.message, 'success');
          refreshState(true);
        } catch (err) { toast(err.message, 'error'); }
      });
    });

    container.querySelectorAll('.btn-t-save-match').forEach((b) => {
      b.addEventListener('click', async () => {
        const mid = b.dataset.saveMatch;
        const scores = {};
        container.querySelectorAll(`input[data-edit-m="${mid}"]`).forEach((inp) => {
          const pid = inp.dataset.editP;
          if (!scores[pid]) scores[pid] = {};
          scores[pid][inp.dataset.field] = inp.value;
        });
        try {
          await tFetch(`/api/tournament/admin/matches/${mid}/scores`, {
            method: 'PUT',
            body: JSON.stringify({ scores }),
          });
          toast('스코어가 저장되었습니다.', 'success');
          refreshState(true);
        } catch (err) { toast(err.message, 'error'); }
      });
    });

    document.getElementById('btnTCsvUsers')?.addEventListener('click', () => {
      let csv = '\uFEFF닉네임,전화번호,상태\n';
      tState.applications.forEach((u) => { csv += `"${u.name}","${u.phone || ''}","${u.status}"\n`; });
      downloadBlob('대회참가자명단.csv', csv, 'text/csv;charset=utf-8;');
    });
    document.getElementById('btnTCsvResults')?.addEventListener('click', () => {
      let csv = '\uFEFF라운드,테이블,방코드,닉네임,승수,점수\n';
      tState.matches.forEach((m) => {
        (m.players || []).forEach((p) => {
          const r = m.results?.[p.id];
          csv += `"${m.round === 3 ? '결승' : `${m.round}R`}","${m.tableNumber}","${m.roomCode || ''}","${p.name}","${r ? r.wins : ''}","${r ? r.score : ''}"\n`;
        });
      });
      downloadBlob('경기결과.csv', csv, 'text/csv;charset=utf-8;');
    });
    document.getElementById('btnTCsvRank')?.addEventListener('click', () => {
      const { finalRankings, prelimRankings } = computeRankings();
      let csv = '\uFEFF구분,순위,닉네임,승수,점수\n';
      finalRankings.forEach((u, i) => { csv += `"결승","${i + 1}","${u.name}","${u.wins}","${u.score}"\n`; });
      prelimRankings.forEach((u, i) => { csv += `"예선","${i + 1}","${u.name}","${u.wins}","${u.score}"\n`; });
      downloadBlob('순위표.csv', csv, 'text/csv;charset=utf-8;');
    });

    const sendBulk = async (targetType) => {
      const text = (document.getElementById('tBulkSmsText')?.value || '').trim();
      if (!text) return toast('발송할 문자를 입력해 주세요.', 'error');
      if (!confirm('단체 문자를 발송하시겠습니까?')) return;
      try {
        const res = await tFetch('/api/tournament/admin/sms/bulk', {
          method: 'POST',
          body: JSON.stringify({ targetType, text }),
        });
        toast(res.devMode ? `[테스트] ${res.count}명 발송 시뮬레이션 완료` : `${res.count}명에게 단체 문자를 발송했습니다!`, 'success');
      } catch (err) { toast(err.message, 'error'); }
    };
    document.getElementById('btnTSmsAccepted')?.addEventListener('click', () => sendBulk('accepted'));
    document.getElementById('btnTSmsPending')?.addEventListener('click', () => sendBulk('pending'));

    document.getElementById('btnTBackup')?.addEventListener('click', async () => {
      try {
        await tFetch('/api/tournament/admin/history/backup', { method: 'POST' });
        toast('대회 결과가 백업되었습니다.', 'success');
        refreshState(true);
      } catch (err) { toast(err.message, 'error'); }
    });
    document.getElementById('btnTResetMatches')?.addEventListener('click', async () => {
      if (!confirm('모든 대진표와 생성된 대회 게임방을 초기화하시겠습니까?')) return;
      try {
        await tFetch('/api/tournament/admin/reset/matches', { method: 'POST' });
        toast('대진표가 초기화되었습니다.', 'info');
        refreshState(true);
      } catch (err) { toast(err.message, 'error'); }
    });
    document.getElementById('btnTResetAll')?.addEventListener('click', async () => {
      if (!confirm('경고: 모든 참가자, 대진표, 대회 게임방이 삭제됩니다. 진행하시겠습니까?')) return;
      try {
        await tFetch('/api/tournament/admin/reset/all', { method: 'POST' });
        toast('전체 데이터가 초기화되었습니다.', 'info');
        refreshState(true);
      } catch (err) { toast(err.message, 'error'); }
    });

    container.querySelectorAll('.btn-t-dl-hist').forEach((b) => {
      b.addEventListener('click', () => {
        const h = backupHistory.find((x) => x.id === b.dataset.dlHist);
        if (h) downloadBlob(`rummi_backup_${Date.now()}.json`, h.snapshot, 'application/json');
      });
    });
    container.querySelectorAll('.btn-t-del-hist').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('백업을 삭제하시겠습니까?')) return;
        try {
          await tFetch(`/api/tournament/admin/history/${b.dataset.delHist}`, { method: 'DELETE' });
          refreshState(true);
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  function renderInstantTab(container) {
    const inst = instantState || {};
    const matches = Array.isArray(inst.matches) ? inst.matches : [];
    const standings = Array.isArray(inst.standings) ? inst.standings : [];
    const recentHistory = Array.isArray(inst.recentHistory) ? inst.recentHistory : [];
    const filteredMatches = instantRoundFilter > 0 ? matches.filter((m) => m.round === instantRoundFilter) : matches;

    const statusBadge = inst.active
      ? `<span class="px-2.5 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/60 text-emerald-200 text-[11px] font-black">🟢 ${inst.capacity}강 진행중 · ${inst.currentRound === 3 ? '결승전' : `${inst.currentRound}라운드`}</span>`
      : inst.champion
        ? '<span class="px-2.5 py-0.5 rounded-full bg-amber-400/25 border border-amber-300/60 text-amber-200 text-[11px] font-black">🏆 종료 (우승 확정)</span>'
        : '<span class="px-2.5 py-0.5 rounded-full bg-slate-800/80 border border-slate-500/50 text-slate-300 text-[11px] font-bold">대기중</span>';

    const matchesHtml = filteredMatches.length === 0
      ? '<div class="p-6 rounded-2xl bg-blue-950/50 border border-blue-500/25 text-center text-xs text-blue-200/75">현재 진행 중인 토너먼트 대진표가 없습니다.</div>'
      : `<div class="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          ${filteredMatches.map((m) => {
            const target = Number(m.targetGames || 4);
            const played = Number(m.setsPlayed || 0);
            const isCompleted = m.status === 'completed' || played >= target;
            const amIAssigned = isMeInMatch(m);
            const isScoreOpen = expandedInstantScoreIds.has(m.id);

            const mStatus = isCompleted
              ? '<span class="px-2 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/50 text-emerald-200 text-[10px] font-black">완료</span>'
              : played > 0
                ? `<span class="px-2 py-0.5 rounded-full bg-amber-500/25 border border-amber-400/50 text-amber-200 text-[10px] font-black">진행중 ${played}/${target}</span>`
                : `<span class="px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-400/40 text-sky-200 text-[10px] font-black">대기중 (0/${target})</span>`;

            let scoreTableHtml = '';
            if (isScoreOpen) {
              const hasAnyResult = played > 0 || (m.results && Object.keys(m.results).length > 0);
              if (!hasAnyResult) {
                scoreTableHtml = '<div class="p-2.5 rounded-xl bg-slate-950/65 border border-cyan-400/30 text-center text-[11px] text-blue-200/75">아직 종료된 세트가 없습니다.</div>';
              } else {
                const setHeaders = Array.from({ length: target }, (_, idx) => `<th class="py-1 px-1 text-center font-bold text-blue-200/75">${idx + 1}세트</th>`).join('');
                const rowsHtml = (m.players || []).map((p) => {
                  const r = (m.results && m.results[p.id]) || {};
                  const rawSetArr = Array.isArray(r.setScores) ? r.setScores : [];
                  const setVals = Array.from({ length: target }, (_, idx) => {
                    if (rawSetArr[idx] !== undefined && rawSetArr[idx] !== null && rawSetArr[idx] !== '') return Number(rawSetArr[idx]);
                    if (rawSetArr.length === 0 && idx === 0 && typeof r.score === 'number' && played >= 1) return Number(r.score);
                    return null;
                  });
                  const hasNumeric = setVals.some((v) => typeof v === 'number' && !Number.isNaN(v));
                  const totalScore = hasNumeric
                    ? setVals.reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0)
                    : Number(r.score || 0);
                  const winsVal = Number(r.wins || 0);
                  const totalCls = totalScore > 0 ? 'text-emerald-300' : totalScore < 0 ? 'text-rose-300' : 'text-slate-300';
                  return `
                    <tr class="border-b border-blue-900/40 last:border-b-0">
                      <td class="py-1.5 px-2 font-bold text-white whitespace-nowrap">${p.isAI ? '🤖 ' : '👤 '}${esc(p.name)}</td>
                      ${setVals.map((v) => {
                        if (v === null) return '<td class="py-1.5 px-1 text-center text-slate-500">-</td>';
                        const vc = v > 0 ? 'text-emerald-300' : v < 0 ? 'text-rose-300' : 'text-slate-200';
                        return `<td class="py-1.5 px-1 text-center font-bold tabular-nums ${vc}">${v > 0 ? `+${v}` : v}</td>`;
                      }).join('')}
                      <td class="py-1.5 px-1 text-center font-black text-amber-300 tabular-nums">${winsVal}승</td>
                      <td class="py-1.5 px-2 text-right font-black tabular-nums ${totalCls}">${totalScore > 0 ? `+${totalScore}` : totalScore}</td>
                    </tr>
                  `;
                }).join('');
                scoreTableHtml = `
                  <div class="rounded-xl bg-slate-950/70 border border-cyan-400/35 overflow-x-auto">
                    <table class="w-full text-[11px]">
                      <thead>
                        <tr class="bg-slate-950/60 border-b border-blue-900/60">
                          <th class="py-1.5 px-2 text-left text-blue-200/80">플레이어</th>
                          ${setHeaders}
                          <th class="py-1.5 px-1 text-center text-amber-300">승</th>
                          <th class="py-1.5 px-2 text-right text-cyan-200">합계</th>
                        </tr>
                      </thead>
                      <tbody>${rowsHtml}</tbody>
                    </table>
                  </div>
                `;
              }
            }

            return `
              <div class="p-3.5 rounded-2xl ${amIAssigned ? 'bg-gradient-to-br from-amber-500/15 to-blue-950/75 border-2 border-amber-400/75' : 'bg-blue-950/60 border border-cyan-400/35'} space-y-2.5">
                <div class="flex items-center justify-between gap-2 flex-wrap">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-black text-xs sm:text-sm text-amber-300">${m.round === 3 ? '결승전' : `${m.round}라운드`} ${m.tableNumber}번 테이블</span>
                    ${mStatus}
                    <button type="button" data-inst-score="${esc(m.id)}" class="px-2 py-0.5 rounded-full border text-[10px] font-bold transition ${isScoreOpen ? 'bg-cyan-400 text-slate-950 border-cyan-200' : 'bg-slate-950/75 hover:bg-blue-900 text-cyan-200 border-cyan-400/45'}">${isScoreOpen ? '▲ 점수닫기' : '📊 점수보기'}</button>
                    ${amIAssigned ? '<span class="px-2 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-black">⭐ 내 방</span>' : ''}
                  </div>
                  ${m.roomCode ? `<span class="px-2 py-0.5 rounded-lg bg-slate-950/80 border border-amber-400/40 text-amber-300 text-[11px] font-black">방 ${esc(m.roomCode)}</span>` : ''}
                </div>

                <div class="flex flex-wrap gap-1.5">
                  ${(m.players || []).map((p) => {
                    const r = m.results?.[p.id];
                    return `<span class="px-2 py-1 rounded-lg bg-slate-950/65 border border-blue-400/25 text-xs font-bold text-white">${p.isAI ? '🤖 ' : '👤 '}${esc(p.name)}${r ? ` <span class="text-amber-300">(${r.wins}승 ${r.score >= 0 ? `+${r.score}` : r.score})</span>` : ''}</span>`;
                  }).join('')}
                </div>

                ${scoreTableHtml}

                ${(() => {
                  const curCode = window.RummiGame && typeof window.RummiGame.getCurrentRoomCode === 'function' ? window.RummiGame.getCurrentRoomCode() : null;
                  if (curCode && m.roomCode && String(curCode) === String(m.roomCode)) {
                    return '<div class="w-full py-2 rounded-xl bg-emerald-500/20 border border-emerald-400/50 text-emerald-200 font-black text-xs text-center">📍 현재 접속중인 게임방</div>';
                  }
                  if (m.roomCode && !isCompleted) {
                    return `<button type="button" data-inst-join="${esc(m.roomCode)}" class="w-full py-2 rounded-xl font-black text-xs shadow transition active:scale-95 ${
                      amIAssigned
                        ? 'bg-gradient-to-r from-amber-400 to-yellow-300 hover:brightness-105 text-slate-950'
                        : 'bg-sky-900/75 hover:bg-sky-800 border border-sky-400/40 text-sky-100'
                    }">${amIAssigned ? `🚪 내 토너먼트방 입장하기 (방 ${esc(m.roomCode)})` : `👀 게임방 참관(관전) 입장하기 (방 ${esc(m.roomCode)})`}</button>`;
                  }
                  return '';
                })()}
              </div>
            `;
          }).join('')}
        </div>`;

    const lobbyPreview = (instantState && instantState.lobbyPreview) || {};
    const lobbyNames = Array.isArray(lobbyPreview.names) ? lobbyPreview.names : [];
    const activeProposal = (instantState && instantState.proposal) || null;

    const idInfo = getCurrentIdentity();
    const mySid = sessionStorage.getItem('rummikub_session_id') || '';
    const isStarter = Boolean(
      inst.active &&
      inst.starterName &&
      (
        (inst.starterId && ((idInfo.memberId && inst.starterId === `inst-u-${idInfo.memberId}`) || (mySid && inst.starterId === `inst-g-${mySid}`))) ||
        (idInfo.name && String(inst.starterName || '').trim().toLowerCase() === String(idInfo.name || '').trim().toLowerCase())
      )
    );

    container.innerHTML = `
      <div class="space-y-4">
        <div class="p-4 rounded-2xl bg-gradient-to-br from-[#132f63] to-[#0a1c3f] border border-cyan-400/50 space-y-2.5">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-sm sm:text-base font-black text-cyan-300">실시간 토너먼트</span>
              ${statusBadge}
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              ${inst.id ? `<span class="text-xs text-blue-100/85">참가 <b class="text-white">${inst.humanCount || 0}명</b> + AI <b class="text-cyan-200">${inst.aiCount || 0}명</b> · 1R ${inst.round1Games || 4} / 2R ${inst.round2Games || 4} / 결승 ${inst.finalGames || 1}세트</span>` : ''}
              ${!inst.active ? `<button id="btnTProposeInstant" type="button" ${activeProposal ? 'disabled' : ''} class="px-3.5 py-1.5 rounded-xl font-black text-xs shadow transition active:scale-95 ${activeProposal ? 'bg-slate-700 text-slate-300 cursor-not-allowed' : 'bg-gradient-to-r from-cyan-400 to-sky-400 hover:brightness-110 text-slate-950'}">${activeProposal ? '⏳ 참가 투표 진행중' : '토너먼트 시작'}</button>` : ''}
              ${isStarter ? `<button id="btnTResetInstant" type="button" class="px-3 py-1.5 rounded-xl font-black text-xs bg-rose-600/85 hover:bg-rose-500 border border-rose-300/50 text-white shadow transition active:scale-95">🔄 토너먼트 초기화</button>` : ''}
            </div>
          </div>
          <div class="pt-2 border-t border-cyan-400/20 flex items-center gap-1.5 flex-wrap">
            <span class="text-[11px] font-black text-cyan-200/90 shrink-0">👥 현재 접속중 (${lobbyNames.length}명):</span>
            ${lobbyNames.length > 0
              ? lobbyNames.map((n) => `<span class="px-2 py-0.5 rounded-full bg-slate-950/65 border border-cyan-400/35 text-cyan-100 text-[11px] font-bold">👤 ${esc(n)}</span>`).join('')
              : '<span class="text-[11px] text-blue-200/65">접속 중인 플레이어가 없습니다.</span>'}
          </div>
          ${inst.champion ? `
            <div class="p-3 rounded-xl bg-amber-400/15 border border-amber-400/60 flex items-center justify-between gap-2 flex-wrap">
              <div class="font-black text-xs sm:text-sm text-amber-200">🏆 우승: <span class="text-white">${esc(inst.champion.name)}</span> (${inst.champion.wins}승 · ${inst.champion.score >= 0 ? `+${inst.champion.score}` : inst.champion.score}점)</div>
              ${inst.champion.opponents?.length ? `<div class="text-[11px] text-amber-100/80">결승 상대: ${inst.champion.opponents.map((o) => esc(o)).join(', ')}</div>` : ''}
            </div>
          ` : ''}
        </div>

        <div class="flex items-center gap-1.5 flex-wrap">
          ${[
            { r: 0, label: '전체' },
            { r: 1, label: '1라운드' },
            { r: 2, label: '2라운드' },
            { r: 3, label: '결승전' },
          ].map((b) => `
            <button type="button" data-inst-round="${b.r}" class="px-3 py-1.5 rounded-xl font-black text-xs transition ${
              instantRoundFilter === b.r ? 'bg-cyan-400 text-slate-950 shadow' : 'bg-blue-950/70 text-blue-200 hover:bg-blue-900 border border-blue-500/30'
            }">${b.label}</button>
          `).join('')}
        </div>

        ${matchesHtml}

        ${(() => {
          const prelimRows = Array.isArray(inst.prelimStandings) ? inst.prelimStandings : standings;
          const finalRows = Array.isArray(inst.finalStandings) ? inst.finalStandings : [];
          const hasFinals = Boolean(inst.hasFinals && finalRows.length > 0);
          const buildRankCard = (cardTitle, rows, borderCls, titleCls) => `
            <div class="rounded-2xl bg-blue-950/65 border ${borderCls} overflow-hidden">
              <div class="px-4 py-2.5 bg-slate-950/60 border-b border-cyan-500/25 flex items-center justify-between">
                <span class="font-black text-sm ${titleCls}">${cardTitle}</span>
                <span class="text-[10px] font-bold text-emerald-300">실시간 자동 집계</span>
              </div>
              <table class="w-full text-xs">
                <thead>
                  <tr class="bg-slate-950/40 text-blue-200/80">
                    <th class="p-2.5 text-center">순위</th>
                    <th class="p-2.5 text-left">참가자</th>
                    <th class="p-2.5 text-center">승수</th>
                    <th class="p-2.5 text-right">총점</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map((u, idx) => `
                    <tr class="border-t border-blue-900/40">
                      <td class="p-2.5 text-center font-black ${idx === 0 ? 'text-amber-300' : 'text-blue-200'}">${idx + 1}위</td>
                      <td class="p-2.5 font-bold text-white">${u.isAI ? '🤖 ' : '👤 '}${esc(u.name)}</td>
                      <td class="p-2.5 text-center font-black text-amber-300 tabular-nums">${u.wins}승</td>
                      <td class="p-2.5 text-right font-black tabular-nums ${u.score > 0 ? 'text-emerald-300' : u.score < 0 ? 'text-rose-300' : 'text-slate-300'}">${u.score > 0 ? `+${u.score}` : u.score}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `;
          let html = '';
          if (hasFinals) {
            html += buildRankCard('🏆 결선 라운드 순위표 (결승전)', finalRows, 'border-amber-400/55', 'text-amber-300');
          }
          if (prelimRows.length > 0) {
            html += buildRankCard('📊 예선 라운드 순위표 (1~2R)', prelimRows, 'border-cyan-400/40', 'text-cyan-300');
          }
          return html;
        })()}

        ${recentHistory.length > 0 ? `
          <div class="p-3.5 rounded-2xl bg-slate-950/55 border border-cyan-400/25 space-y-2">
            <div class="font-black text-xs text-cyan-200">🏅 최근 토너먼트 결과</div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              ${recentHistory.slice(0, 6).map((h) => `
                <div class="px-3 py-2 rounded-xl bg-blue-950/55 border border-blue-500/25 flex items-center justify-between gap-2 text-xs">
                  <div class="truncate"><b class="text-amber-300">🏆 ${esc(h.championName)}</b> <span class="text-[11px] text-blue-200/75">(${h.capacity}강)</span></div>
                  <span class="text-[11px] font-black text-emerald-300 shrink-0">${h.championWins}승 ${h.championScore >= 0 ? `+${h.championScore}` : h.championScore}점</span>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;

    document.getElementById('btnTProposeInstant')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const playerName = window.RummiGame && typeof window.RummiGame.getPlayerName === 'function' ? window.RummiGame.getPlayerName() : '';
        const sessionId = sessionStorage.getItem('rummikub_session_id') || '';
        await tFetch('/api/tournament/instant/propose', {
          method: 'POST',
          body: JSON.stringify({ playerName, sessionId }),
        });
        toast('모든 접속자에게 토너먼트 시작 참가 팝업을 보냈습니다!', 'success');
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });

    document.getElementById('btnTResetInstant')?.addEventListener('click', async (e) => {
      if (!confirm('진행 중인 토너먼트와 게임방을 초기화하시겠습니까?')) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      try {
        const playerName = window.RummiGame && typeof window.RummiGame.getPlayerName === 'function' ? window.RummiGame.getPlayerName() : '';
        const sessionId = sessionStorage.getItem('rummikub_session_id') || '';
        await tFetch('/api/tournament/instant/reset', {
          method: 'POST',
          body: JSON.stringify({ playerName, sessionId }),
        });
        toast('토너먼트가 초기화되었습니다.', 'success');
        await refreshState();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });

    container.querySelectorAll('[data-inst-round]').forEach((btn) => {
      btn.addEventListener('click', () => {
        instantRoundFilter = Number(btn.getAttribute('data-inst-round') || 0);
        renderActiveTab();
      });
    });

    container.querySelectorAll('[data-inst-score]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-inst-score');
        if (!id) return;
        if (expandedInstantScoreIds.has(id)) expandedInstantScoreIds.delete(id);
        else expandedInstantScoreIds.add(id);
        renderActiveTab();
      });
    });

    container.querySelectorAll('[data-inst-join]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const code = btn.getAttribute('data-inst-join');
        if (!code) return;
        closeModal();
        if (window.RummiGame && typeof window.RummiGame.joinRoom === 'function') {
          window.RummiGame.joinRoom(code);
        }
      });
    });
  }

  function renderActiveTab() {
    const body = document.getElementById('tournamentModalBody');
    if (!body) return;
    updateTabButtons();

    if (activeTab === 'apply') renderApplyTab(body);
    else if (activeTab === 'bracket') renderBracketTab(body);
    else if (activeTab === 'rank') renderRankTab(body);
    else if (activeTab === 'instant') renderInstantTab(body);
    else renderApplyTab(body);
  }

  const PENDING_TOURNAMENT_KEY = 'rummi_open_tournament_after_login';

  function detectTournamentDeepLink() {
    try {
      const params = new URLSearchParams(window.location.search || '');
      if (params.get('tab') === 'tournament' || window.location.pathname === '/tournament') {
        sessionStorage.setItem(PENDING_TOURNAMENT_KEY, '1');
        params.delete('tab');
        const nextQs = params.toString();
        const nextUrl = nextQs ? `/?${nextQs}` : '/';
        window.history.replaceState({}, '', nextUrl);
      }
    } catch (_e) {}
  }

  function consumePendingDeepLink() {
    try {
      if (sessionStorage.getItem(PENDING_TOURNAMENT_KEY) === '1') {
        sessionStorage.removeItem(PENDING_TOURNAMENT_KEY);
        openModal('apply');
        return true;
      }
    } catch (_e) {}
    return false;
  }

  async function copyTournamentInviteLink() {
    const shareUrl = `${window.location.origin}/tournament`;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(shareUrl);
      } else {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast('🔗 대회 참가 링크가 복사되었습니다! 카톡에 붙여넣기 하세요.', 'success');
    } catch (_e) {
      window.prompt('아래 대회 참가 링크를 복사해 공유하세요:', shareUrl);
    }
  }

  detectTournamentDeepLink();

  function wireEvents() {
    detectTournamentDeepLink();
    document.getElementById('btnOpenTournamentFromAuth')?.addEventListener('click', () => openModal('apply'));
    document.getElementById('btnOpenInstantTournamentFromLobby')?.addEventListener('click', () => openModal('instant'));
    document.getElementById('btnOpenTournamentFromLobby')?.addEventListener('click', () => openModal('apply'));
    document.getElementById('btnCloseTournamentModal')?.addEventListener('click', closeModal);
    document.getElementById('btnCopyTournamentLink')?.addEventListener('click', copyTournamentInviteLink);
    document.getElementById('btnCloseIntroPopup')?.addEventListener('click', () => {
      document.getElementById('tournamentIntroPopup')?.classList.add('hidden');
    });
    document.getElementById('btnGoTournamentFromPopup')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const mode = btn?.dataset?.mode || 'view';
      const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
      if (mode === 'apply' && member) {
        if (!confirm('대회 신청하시겠습니까?')) return;
        btn.disabled = true;
        try {
          await tFetch('/api/tournament/apply', {
            method: 'POST',
            body: JSON.stringify({}),
          });
          document.getElementById('tournamentIntroPopup')?.classList.add('hidden');
          await refreshState();
          alert('대회 신청이 되었습니다.');
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          btn.disabled = false;
        }
        return;
      }
      document.getElementById('tournamentIntroPopup')?.classList.add('hidden');
      openModal('apply');
    });
    document.getElementById('chkHideIntroToday')?.addEventListener('change', (e) => {
      if (e.target.checked) {
        localStorage.setItem('hide_rummi_t_popup', new Date().toLocaleDateString());
        document.getElementById('tournamentIntroPopup')?.classList.add('hidden');
      }
    });

    ['apply', 'bracket', 'rank', 'instant'].forEach((t) => {
      document.getElementById(`tTabBtn_${t}`)?.addEventListener('click', () => {
        activeTab = t;
        updateTabButtons();
        renderActiveTab();
      });
    });

    // 초기 로비 진입 시 대회 활성화 상태에 맞춰 상단 대회참가 버튼 표시/숨김 동기화
    refreshState(false);
  }

  function onSocketUpdate(payload) {
    if (payload && typeof payload.tournamentActive === 'boolean') {
      tState.settings = { ...(tState.settings || {}), tournamentActive: payload.tournamentActive };
      syncTournamentButtonVisibility(payload.tournamentActive);
    }
    const modal = document.getElementById('tournamentModal');
    if (modal && !modal.classList.contains('hidden')) {
      refreshState(isAdmin && activeTab === 'admin');
    } else if (!payload || typeof payload.tournamentActive !== 'boolean') {
      refreshState(false);
    }
  }

  function onInstantUpdate(payload) {
    if (payload) instantState = payload;
    const modal = document.getElementById('tournamentModal');
    if (modal && !modal.classList.contains('hidden') && activeTab === 'instant') {
      renderActiveTab();
    }
    if (payload && payload.proposal) {
      onInstantProposal(payload.proposal);
    } else {
      closeInstantProposalPopup();
    }
  }

  let proposalCountdownTimer = null;
  function getMyProposalKey(proposal) {
    const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
    if (member && member.id) return `inst-u-${member.id}`;
    const sid = sessionStorage.getItem('rummikub_session_id') || '';
    if (sid && (proposal.targets || []).some((t) => t.id === `inst-g-${sid}`)) return `inst-g-${sid}`;
    const myName = window.RummiGame && typeof window.RummiGame.getPlayerName === 'function' ? window.RummiGame.getPlayerName() : '';
    const found = (proposal.targets || []).find((t) => String(t.name || '').trim().toLowerCase() === String(myName || '').trim().toLowerCase());
    return found ? found.id : (sid ? `inst-g-${sid}` : '');
  }

  function closeInstantProposalPopup() {
    if (proposalCountdownTimer) {
      clearInterval(proposalCountdownTimer);
      proposalCountdownTimer = null;
    }
    document.getElementById('instantProposalPopup')?.remove();
  }

  function onInstantProposal(proposal) {
    if (!proposal || !proposal.id) return;
    if (instantState) instantState.proposal = proposal;

    let pop = document.getElementById('instantProposalPopup');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'instantProposalPopup';
      pop.className = 'fixed inset-0 z-[115] bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4';
      document.body.appendChild(pop);
    }

    const myKey = getMyProposalKey(proposal);
    const myResp = (proposal.responses && myKey) ? proposal.responses[myKey] : null;
    const remSec = Math.max(0, Math.ceil((Number(proposal.deadline || Date.now()) - Date.now()) / 1000));

    pop.innerHTML = `
      <div class="w-full max-w-sm rounded-2xl bg-gradient-to-b from-[#143570] to-[#091c42] border-2 border-cyan-300 shadow-[0_18px_50px_rgba(0,0,0,0.85)] p-5 text-center space-y-3.5">
        <div class="flex items-center justify-between gap-2">
          <span class="px-2.5 py-0.5 rounded-full bg-cyan-400/20 border border-cyan-300/60 text-cyan-200 text-[11px] font-black">실시간 토너먼트</span>
          <span id="instantProposalTimer" class="px-2.5 py-0.5 rounded-full bg-amber-400/20 border border-amber-300/60 text-amber-300 text-xs font-black tabular-nums">${remSec}초</span>
        </div>
        <div class="space-y-1">
          <div class="text-base font-black text-white"><span class="text-amber-300">${esc(proposal.proposerName)}</span>님이 토너먼트를 시작했습니다!</div>
          <div class="text-xs text-blue-100/85">모두 응답하거나 30초 후 수락한 플레이어로 자동 시작됩니다.</div>
        </div>
        <div class="px-3 py-2 rounded-xl bg-slate-950/55 border border-cyan-400/30 text-xs font-bold text-cyan-100 flex items-center justify-center gap-3">
          <span>✅ 수락 <b class="text-emerald-300">${proposal.acceptedCount}</b></span>
          <span>❌ 거절 <b class="text-rose-300">${proposal.declinedCount}</b></span>
          <span>👥 대상 <b>${proposal.totalCount}명</b></span>
        </div>
        ${myResp ? `
          <div class="py-2.5 px-3 rounded-xl font-black text-xs ${myResp === 'accepted' ? 'bg-emerald-500/20 border border-emerald-400/50 text-emerald-200' : 'bg-rose-500/20 border border-rose-400/50 text-rose-200'}">
            ${myResp === 'accepted' ? '✅ 참가 수락 완료! 다른 플레이어 응답 대기 중...' : '❌ 참가를 거절했습니다.'}
          </div>
        ` : `
          <div class="flex gap-2">
            <button type="button" id="btnAcceptInstantProposal" class="flex-1 py-2.5 rounded-xl bg-gradient-to-b from-emerald-300 to-emerald-500 hover:brightness-105 text-slate-950 font-black text-sm shadow-lg transition active:scale-95">✅ 참가 수락</button>
            <button type="button" id="btnDeclineInstantProposal" class="flex-1 py-2.5 rounded-xl bg-rose-600/85 hover:bg-rose-500 text-white font-black text-sm shadow transition active:scale-95">❌ 거절</button>
          </div>
        `}
      </div>
    `;

    const sendResponse = async (decision) => {
      const aBtn = document.getElementById('btnAcceptInstantProposal');
      const dBtn = document.getElementById('btnDeclineInstantProposal');
      if (aBtn) aBtn.disabled = true;
      if (dBtn) dBtn.disabled = true;
      try {
        const playerName = window.RummiGame && typeof window.RummiGame.getPlayerName === 'function' ? window.RummiGame.getPlayerName() : '';
        const sessionId = sessionStorage.getItem('rummikub_session_id') || '';
        const res = await tFetch('/api/tournament/instant/propose/respond', {
          method: 'POST',
          body: JSON.stringify({ proposalId: proposal.id, decision, playerName, sessionId }),
        });
        if (res && res.ended) {
          closeInstantProposalPopup();
        } else if (res && res.proposal) {
          onInstantProposal(res.proposal);
        }
      } catch (err) {
        toast(err.message, 'error');
        if (aBtn) aBtn.disabled = false;
        if (dBtn) dBtn.disabled = false;
      }
    };

    document.getElementById('btnAcceptInstantProposal')?.addEventListener('click', () => sendResponse('accept'));
    document.getElementById('btnDeclineInstantProposal')?.addEventListener('click', () => sendResponse('decline'));

    if (proposalCountdownTimer) clearInterval(proposalCountdownTimer);
    proposalCountdownTimer = setInterval(() => {
      const tEl = document.getElementById('instantProposalTimer');
      if (!tEl) {
        clearInterval(proposalCountdownTimer);
        proposalCountdownTimer = null;
        return;
      }
      const left = Math.max(0, Math.ceil((Number(proposal.deadline || Date.now()) - Date.now()) / 1000));
      tEl.textContent = `${left}초`;
    }, 500);
  }

  function onInstantProposalEnded(payload) {
    if (instantState) instantState.proposal = null;
    closeInstantProposalPopup();
    if (payload && payload.started) {
      closeModal();
    }
    if (payload && payload.message) {
      toast(payload.message, payload.started ? 'success' : 'info');
    }
    const modal = document.getElementById('tournamentModal');
    if (modal && !modal.classList.contains('hidden') && activeTab === 'instant') {
      renderActiveTab();
    }
  }

  return {
    openModal,
    closeModal,
    refreshState,
    checkIntroPopup,
    consumePendingDeepLink,
    wireEvents,
    onSocketUpdate,
    onInstantUpdate,
    onInstantProposal,
    onInstantProposalEnded,
  };
})();
