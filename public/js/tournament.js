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

  let activeTab = 'apply'; // apply | bracket | rank | admin
  let activeRound = 1;
  let filterMyTable = false;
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

  async function refreshState(alsoHistory = false) {
    try {
      const data = await tFetch('/api/tournament/state');
      tState = {
        settings: data.settings || tState.settings,
        applications: data.applications || [],
        matches: data.matches || [],
      };
      isAdmin = Boolean(data.isAdmin);
      if (!isAdmin && adminPassword) {
        adminPassword = '';
        sessionStorage.removeItem('rummi_t_admin_pwd');
      }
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

  function checkIntroPopup() {
    const modal = document.getElementById('tournamentModal');
    if (!modal || modal.classList.contains('hidden')) return;
    if (!tState.settings || !tState.settings.tournamentActive || !tState.settings.showPopup) return;
    const today = new Date().toLocaleDateString();
    if (localStorage.getItem('hide_rummi_t_popup') === today) return;
    const pop = document.getElementById('tournamentIntroPopup');
    if (!pop || pop.dataset.shownOnce === '1') return;
    pop.dataset.shownOnce = '1';
    const body = document.getElementById('tournamentIntroPopupBody');
    if (body) {
      body.innerHTML = `
        <h3 class="text-xl font-black text-amber-300">${esc(tState.settings.popupTitle || '루미큐브 온라인 토너먼트')}</h3>
        <div class="flex flex-wrap justify-center gap-1.5 text-xs font-bold text-sky-200 mt-2">
          ${tState.settings.popupDate ? `<span class="px-2.5 py-1 rounded-full bg-blue-950/80 border border-blue-400/40">📅 ${esc(tState.settings.popupDate)}</span>` : ''}
          ${tState.settings.popupLocation ? `<span class="px-2.5 py-1 rounded-full bg-blue-950/80 border border-blue-400/40">🌐 ${esc(tState.settings.popupLocation)}</span>` : ''}
          ${tState.settings.popupFee ? `<span class="px-2.5 py-1 rounded-full bg-blue-950/80 border border-blue-400/40">🪙 ${esc(tState.settings.popupFee)}</span>` : ''}
        </div>
        ${tState.settings.popupContent ? `<p class="text-xs sm:text-sm text-blue-100 whitespace-pre-line leading-relaxed mt-3 bg-slate-950/50 rounded-xl p-3 border border-blue-500/30">${esc(tState.settings.popupContent)}</p>` : ''}
      `;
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
    const tabBar = document.getElementById('tournamentTabBar');
    const canSeeTabs = Boolean(tState.settings.tournamentActive) || isAdmin;
    if (tabBar) tabBar.classList.toggle('hidden', !canSeeTabs);

    ['apply', 'bracket', 'rank', 'admin'].forEach((t) => {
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
          <p class="text-xs sm:text-sm text-blue-200/75">새로운 온라인 토너먼트가 개설되면 이곳에서 신청 및 참가하실 수 있습니다.</p>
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

  // ==================== TAB 1: 참가신청 (출석체크 없음) ====================
  function renderApplyTab(container) {
    const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
    const maxCap = tState.settings.maxParticipants || 32;
    const acceptedList = tState.applications.filter((a) => a.status === 'accepted');
    const pendingList = tState.applications.filter((a) => a.status === 'pending' && !a.isWaitlist);
    const waitlist = tState.applications.filter((a) => a.status === 'pending' && a.isWaitlist);
    const activeCount = acceptedList.length + pendingList.length;

    container.innerHTML = `
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <!-- 참가 신청 카드 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-black text-amber-300">📝 온라인 대회 참가 신청</h3>
            <span class="px-2 py-0.5 rounded-full bg-slate-950/70 border border-amber-400/40 text-[11px] font-bold text-amber-200">
              신청 ${activeCount} / ${maxCap}명
            </span>
          </div>
          <p class="text-[11px] text-blue-200/80 leading-relaxed">
            별도 출석체크 없이 신청 확정 후 대진이 추첨되면 <b class="text-amber-300">대진표 탭에서 내 전용 게임방으로 바로 입장</b>할 수 있습니다.
          </p>
          ${member ? `
            <div class="p-3 rounded-xl bg-emerald-950/50 border border-emerald-400/40 text-xs text-emerald-100 space-y-1">
              <div class="font-black">✅ 회원 로그인 상태 (SMS 재인증 생략)</div>
              <div>닉네임: <b class="text-amber-300">${esc(member.nickname)}</b> · 전화번호: <b>${esc(member.phoneMasked)}</b></div>
            </div>
            <div class="space-y-2">
              <label class="block text-[11px] font-bold text-blue-200">참가 닉네임</label>
              <input id="tApplyName" type="text" value="${esc(member.nickname)}" maxlength="20" class="w-full px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-sm font-bold outline-none focus:border-amber-400" />
              <button id="btnTSubmitMemberApply" type="button" class="w-full py-2.5 rounded-xl bg-gradient-to-b from-amber-300 to-amber-500 hover:from-amber-200 hover:to-amber-400 text-slate-950 font-black text-sm shadow transition">
                🏆 원클릭 대회 참가 신청하기
              </button>
            </div>
          ` : `
            <div class="space-y-2">
              <input id="tApplyName" type="text" placeholder="게임에서 사용할 닉네임" maxlength="20" class="w-full px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-xs font-bold outline-none" />
              <div class="flex gap-1.5">
                <input id="tApplyPhone" type="tel" placeholder="휴대폰 11자리 (010...)" maxlength="11" class="flex-1 px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-xs font-bold outline-none" />
                <button id="btnTSendSms" type="button" class="px-3 py-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-black text-xs shrink-0">인증요청</button>
              </div>
              <div class="flex gap-1.5">
                <input id="tApplyCode" type="text" placeholder="인증번호 6자리" maxlength="6" class="flex-1 px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-xs font-bold outline-none" />
                <button id="btnTVerifySms" type="button" class="px-3 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs shrink-0">인증확인</button>
              </div>
              <button id="btnTSubmitGuestApply" type="button" class="w-full py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-sm shadow transition">
                신청서 제출
              </button>
            </div>
          `}
        </div>

        <!-- 참가자 현황 카드 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <h3 class="text-sm font-black text-emerald-300">👥 대회 참가자 현황</h3>
          <div class="space-y-3">
            <div>
              <div class="text-xs font-black text-emerald-200 mb-1.5">🟢 참가 확정자 (${acceptedList.length}명)</div>
              <div class="flex flex-wrap gap-1.5">
                ${acceptedList.map((u) => `<span class="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-400/40 text-emerald-100 text-xs font-bold">${esc(u.name)}</span>`).join('') || '<span class="text-xs text-blue-200/50">아직 확정된 참가자가 없습니다.</span>'}
              </div>
            </div>
            <div>
              <div class="text-xs font-black text-amber-200 mb-1.5">🟡 승인 대기 (${pendingList.length}명)</div>
              <div class="flex flex-wrap gap-1.5">
                ${pendingList.map((u) => `<span class="px-2.5 py-1 rounded-lg bg-amber-500/20 border border-amber-400/40 text-amber-100 text-xs font-bold">${esc(u.name)}</span>`).join('') || '<span class="text-xs text-blue-200/50">없음</span>'}
              </div>
            </div>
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
    `;

    document.getElementById('btnTSubmitMemberApply')?.addEventListener('click', async () => {
      const name = (document.getElementById('tApplyName')?.value || '').trim();
      try {
        const res = await tFetch('/api/tournament/apply', {
          method: 'POST',
          body: JSON.stringify({ name }),
        });
        toast(res.message, 'success');
        refreshState();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('btnTSendSms')?.addEventListener('click', async () => {
      const phone = (document.getElementById('tApplyPhone')?.value || '').replace(/[^0-9]/g, '');
      try {
        const res = await tFetch('/api/auth/send-code', {
          method: 'POST',
          body: JSON.stringify({ phone, purpose: 'tournament' }),
        });
        toast(res.devMode && res.devCode ? `[테스트] 인증번호: ${res.devCode}` : '인증번호가 발송되었습니다.', 'success');
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('btnTVerifySms')?.addEventListener('click', async () => {
      const phone = (document.getElementById('tApplyPhone')?.value || '').replace(/[^0-9]/g, '');
      const code = (document.getElementById('tApplyCode')?.value || '').trim();
      try {
        await tFetch('/api/auth/verify-code', { method: 'POST', body: JSON.stringify({ phone, code }) });
        applySmsVerifiedPhone = phone;
        toast('휴대폰 인증이 완료되었습니다!', 'success');
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('btnTSubmitGuestApply')?.addEventListener('click', async () => {
      const name = (document.getElementById('tApplyName')?.value || '').trim();
      const phone = (document.getElementById('tApplyPhone')?.value || '').replace(/[^0-9]/g, '');
      if (applySmsVerifiedPhone !== phone) return toast('먼저 휴대폰 인증번호 확인을 완료해 주세요.', 'error');
      try {
        const res = await tFetch('/api/tournament/apply', {
          method: 'POST',
          body: JSON.stringify({ name, phone }),
        });
        applySmsVerifiedPhone = '';
        toast(res.message, 'success');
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
            const statusBadge = m.status === 'completed'
              ? '<span class="px-2 py-0.5 rounded-full bg-emerald-500/25 border border-emerald-400/50 text-emerald-200 text-[10px] font-black">완료</span>'
              : played > 0
                ? `<span class="px-2 py-0.5 rounded-full bg-amber-500/25 border border-amber-400/50 text-amber-200 text-[10px] font-black">진행중 ${played}/${target}</span>`
                : `<span class="px-2 py-0.5 rounded-full bg-sky-500/20 border border-sky-400/40 text-sky-200 text-[10px] font-black">대기중 (0/${target})</span>`;

            return `
              <div class="p-4 rounded-2xl bg-blue-950/65 border ${amIAssigned ? 'border-amber-400/75 shadow-lg shadow-amber-500/10' : 'border-blue-500/35'} space-y-3">
                <div class="flex justify-between items-center border-b border-blue-500/25 pb-2 gap-2 flex-wrap">
                  <div class="flex items-center gap-2">
                    <span class="font-black text-sm text-amber-300">${m.round === 3 ? '🏆 결승전' : `${m.round}라운드`} · 테이블 ${m.tableNumber}</span>
                    ${statusBadge}
                  </div>
                  ${m.roomCode ? `<span class="text-[11px] font-black text-amber-200 bg-slate-950/75 border border-amber-400/40 px-2 py-0.5 rounded-lg tracking-wider">방 ${esc(m.roomCode)}</span>` : ''}
                </div>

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
                            const isMe = p && isPlayerMe(p);
                            return `<td class="p-2 font-bold whitespace-nowrap ${isMe ? 'text-amber-300 bg-amber-400/15' : 'text-white'}">${p ? esc(p.name) : '-'}${isMe ? ' <span class="text-[9px] text-amber-300">(나)</span>' : ''}</td>`;
                          }).join('')}
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>

                <div class="pt-1">
                  ${amIAssigned ? `
                    <button type="button" data-enter-match="${m.id}" class="btn-t-enter-room w-full py-2.5 rounded-xl bg-gradient-to-b from-emerald-400 to-emerald-600 hover:from-emerald-300 hover:to-emerald-500 text-slate-950 font-black text-xs sm:text-sm shadow-lg transition active:scale-[0.99]">
                      🎮 내 대회방 입장하기 ${m.roomCode ? `(방 ${esc(m.roomCode)})` : ''}
                    </button>
                  ` : `
                    <div class="w-full py-2 rounded-xl bg-slate-950/50 border border-blue-500/20 text-center text-[11px] font-bold text-blue-200/60">
                      🔒 이 테이블에 배정된 참가자만 입장 가능
                    </div>
                  `}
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

    container.innerHTML = `
      <div class="space-y-4">
        ${hasFinals ? makeTable('🏆 결승전 최종 순위', finalRankings, 'border-amber-400/60') : ''}
        ${makeTable('📊 예선 종합 순위 (1~2라운드)', prelimRankings, 'border-blue-500/40')}
      </div>
    `;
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
          <div class="font-black text-base text-white">토너먼트 관리자 인증</div>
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

  function renderActiveTab() {
    const body = document.getElementById('tournamentModalBody');
    if (!body) return;
    updateTabButtons();

    // 진행중인 대회가 없고 관리자도 아닌 경우
    if (!tState.settings.tournamentActive && !isAdmin) {
      if (showingAdminLoginWhenInactive) {
        renderAdminTab(body);
      } else {
        renderInactiveView(body);
      }
      return;
    }

    if (activeTab === 'apply') renderApplyTab(body);
    else if (activeTab === 'bracket') renderBracketTab(body);
    else if (activeTab === 'rank') renderRankTab(body);
    else if (activeTab === 'admin') renderAdminTab(body);
  }

  function wireEvents() {
    document.getElementById('btnOpenTournamentFromAuth')?.addEventListener('click', () => openModal('apply'));
    document.getElementById('btnOpenTournamentFromLobby')?.addEventListener('click', () => openModal('apply'));
    document.getElementById('btnCloseTournamentModal')?.addEventListener('click', closeModal);
    document.getElementById('btnCloseIntroPopup')?.addEventListener('click', () => {
      document.getElementById('tournamentIntroPopup')?.classList.add('hidden');
    });
    document.getElementById('chkHideIntroToday')?.addEventListener('change', (e) => {
      if (e.target.checked) {
        localStorage.setItem('hide_rummi_t_popup', new Date().toLocaleDateString());
        document.getElementById('tournamentIntroPopup')?.classList.add('hidden');
      }
    });

    ['apply', 'bracket', 'rank', 'admin'].forEach((t) => {
      document.getElementById(`tTabBtn_${t}`)?.addEventListener('click', () => {
        activeTab = t;
        updateTabButtons();
        if (t === 'admin' && isAdmin) refreshState(true);
        else renderActiveTab();
      });
    });
  }

  function onSocketUpdate() {
    const modal = document.getElementById('tournamentModal');
    if (modal && !modal.classList.contains('hidden')) {
      refreshState(isAdmin && activeTab === 'admin');
    }
  }

  return {
    openModal,
    closeModal,
    refreshState,
    wireEvents,
    onSocketUpdate,
  };
})();
