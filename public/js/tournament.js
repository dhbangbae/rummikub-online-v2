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

  let activeTab = 'apply'; // apply | bracket | report | rank | admin
  let activeRound = 1;
  let filterMyTable = false;
  let checkedInParticipant = null; // { id, name, phone, memberId }
  let adminPassword = sessionStorage.getItem('rummi_t_admin_pwd') || '';
  let isAdmin = Boolean(adminPassword);

  let tState = {
    settings: { round1Games: 4, round2Games: 4, finalGames: 1, maxParticipants: 32 },
    applications: [],
    users: [],
    matches: [],
  };
  let backupHistory = [];

  // 비회원 신청 SMS 상태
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
      const qs = checkedInParticipant ? '?checkedIn=1' : '';
      const data = await tFetch(`/api/tournament/state${qs}`);
      tState = {
        settings: data.settings || tState.settings,
        applications: data.applications || [],
        users: data.users || [],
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
    if (!tState.settings || !tState.settings.showPopup) return;
    const today = new Date().toLocaleDateString();
    if (localStorage.getItem('hide_rummi_t_popup') === today) return;
    const pop = document.getElementById('tournamentIntroPopup');
    if (!pop || pop.dataset.shownOnce === '1') return;
    pop.dataset.shownOnce = '1';
    const body = document.getElementById('tournamentIntroPopupBody');
    if (body) {
      body.innerHTML = `
        <h3 class="text-xl font-black text-amber-300">${esc(tState.settings.popupTitle || '루미큐브 토너먼트 대회')}</h3>
        <div class="flex flex-wrap justify-center gap-1.5 text-xs font-bold text-sky-200 mt-2">
          ${tState.settings.popupDate ? `<span class="px-2.5 py-1 rounded-full bg-blue-950/80 border border-blue-400/40">📅 ${esc(tState.settings.popupDate)}</span>` : ''}
          ${tState.settings.popupLocation ? `<span class="px-2.5 py-1 rounded-full bg-blue-950/80 border border-blue-400/40">📍 ${esc(tState.settings.popupLocation)}</span>` : ''}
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
    activeTab = initialTab;
    modal.classList.remove('hidden');
    updateTabButtons();
    refreshState(isAdmin);
  }

  function closeModal() {
    document.getElementById('tournamentModal')?.classList.add('hidden');
  }

  function updateTabButtons() {
    ['apply', 'bracket', 'report', 'rank', 'admin'].forEach((t) => {
      const btn = document.getElementById(`tTabBtn_${t}`);
      if (!btn) return;
      btn.className = t === activeTab
        ? 'px-3 py-1.5 rounded-xl font-black text-xs bg-amber-400 text-slate-950 shadow whitespace-nowrap transition'
        : 'px-3 py-1.5 rounded-xl font-bold text-xs bg-blue-950/70 text-blue-200 hover:bg-blue-900 border border-blue-500/30 whitespace-nowrap transition';
    });
  }

  function computeRankings() {
    const prelimStats = {};
    const finalStats = {};
    const finalIds = new Set();

    tState.users.forEach((u) => {
      prelimStats[u.id] = { id: u.id, name: u.name, wins: 0, score: 0 };
      finalStats[u.id] = { id: u.id, name: u.name, wins: 0, score: 0 };
    });

    tState.matches.forEach((m) => {
      if (m.round === 3) (m.players || []).forEach((p) => finalIds.add(p.id));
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

  // ==================== TAB 1: 참가신청 / 출석 ====================
  function renderApplyTab(container) {
    const member = window.RummiAuth ? window.RummiAuth.getMember() : null;
    const maxCap = tState.settings.maxParticipants || 32;
    const activeCount = tState.applications.filter((a) => a.status === 'accepted' || (a.status === 'pending' && !a.isWaitlist)).length;

    container.innerHTML = `
      <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <!-- 참가 신청 카드 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-sm font-black text-amber-300">📝 대회 참가 신청</h3>
            <span class="px-2 py-0.5 rounded-full bg-slate-950/70 border border-amber-400/40 text-[11px] font-bold text-amber-200">
              신청현황 ${activeCount} / ${maxCap}명
            </span>
          </div>
          ${member ? `
            <div class="p-3 rounded-xl bg-emerald-950/50 border border-emerald-400/40 text-xs text-emerald-100 space-y-1">
              <div class="font-black">✅ 회원 로그인 상태 (SMS 재인증 생략)</div>
              <div>닉네임: <b class="text-amber-300">${esc(member.nickname)}</b> · 전화번호: <b>${esc(member.phoneMasked)}</b></div>
            </div>
            <div class="space-y-2">
              <label class="block text-[11px] font-bold text-blue-200">대회 참가자 이름 (실명 또는 닉네임)</label>
              <input id="tApplyName" type="text" value="${esc(member.nickname)}" maxlength="20" class="w-full px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-sm font-bold outline-none focus:border-amber-400" />
              <button id="btnTSubmitMemberApply" type="button" class="w-full py-2.5 rounded-xl bg-gradient-to-b from-amber-300 to-amber-500 hover:from-amber-200 hover:to-amber-400 text-slate-950 font-black text-sm shadow transition">
                🏆 원클릭 대회 참가 신청하기
              </button>
            </div>
          ` : `
            <p class="text-[11px] text-blue-200/80">비회원도 휴대폰 인증(Solapi SMS)을 통해 대회에 신청할 수 있습니다.</p>
            <div class="space-y-2">
              <input id="tApplyName" type="text" placeholder="실명 또는 닉네임" maxlength="20" class="w-full px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-xs font-bold outline-none" />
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

        <!-- 당일 출석 체크 카드 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <h3 class="text-sm font-black text-emerald-300">✅ 대회 당일 출석 체크</h3>
          ${checkedInParticipant ? `
            <div class="p-4 rounded-xl bg-emerald-950/60 border border-emerald-400/50 text-center space-y-2">
              <div class="text-emerald-300 font-black text-base">출석 완료!</div>
              <div class="text-white text-sm font-bold">${esc(checkedInParticipant.name)}님 환영합니다.</div>
              <div class="flex gap-2 justify-center pt-1">
                <button id="btnTGoBracket" type="button" class="px-3 py-1.5 rounded-lg bg-amber-400 text-slate-950 font-black text-xs">대진표 보기</button>
                <button id="btnTCheckout" type="button" class="px-3 py-1.5 rounded-lg bg-slate-800 text-blue-200 font-bold text-xs">다른 명의</button>
              </div>
            </div>
          ` : `
            <p class="text-[11px] text-blue-200/80">관리자 승인이 완료된 신청자는 아래에서 출석 체크 후 대진 확인 및 결과 보고가 가능합니다.</p>
            <div class="space-y-2">
              <input id="tCheckinName" type="text" value="${esc(member ? member.nickname : '')}" placeholder="신청 시 입력한 이름" class="w-full px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-xs font-bold outline-none" />
              <input id="tCheckinPhone" type="tel" value="${esc(member ? member.phone : '')}" placeholder="전화번호 11자리" maxlength="11" class="w-full px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-xs font-bold outline-none" />
              <button id="btnTCheckin" type="button" class="w-full py-2.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-sm shadow transition">
                출석 체크하기
              </button>
            </div>
          `}
        </div>
      </div>
    `;

    // Wire events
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

    document.getElementById('btnTCheckin')?.addEventListener('click', async () => {
      const name = (document.getElementById('tCheckinName')?.value || '').trim();
      const phone = (document.getElementById('tCheckinPhone')?.value || '').replace(/[^0-9]/g, '');
      try {
        const res = await tFetch('/api/tournament/checkin', {
          method: 'POST',
          body: JSON.stringify({ name, phone }),
        });
        checkedInParticipant = res.participant;
        toast(res.message, 'success');
        activeTab = 'bracket';
        updateTabButtons();
        refreshState();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('btnTGoBracket')?.addEventListener('click', () => {
      activeTab = 'bracket';
      updateTabButtons();
      renderActiveTab();
    });
    document.getElementById('btnTCheckout')?.addEventListener('click', () => {
      checkedInParticipant = null;
      renderActiveTab();
    });
  }

  // ==================== TAB 2: 대진표 ====================
  function renderBracketTab(container) {
    const gameCount = activeRound === 1
      ? (tState.settings.round1Games || 4)
      : activeRound === 2
        ? (tState.settings.round2Games || 4)
        : (tState.settings.finalGames || 1);

    let list = tState.matches.filter((m) => m.round === activeRound);
    if (filterMyTable && checkedInParticipant) {
      list = list.filter((m) => (m.players || []).some((p) => p.id === checkedInParticipant.id));
    }

    const attended = tState.users;
    const acceptedOnly = tState.applications.filter(
      (a) => a.status === 'accepted' && !attended.some((u) => u.name === a.name)
    );
    const pendingList = tState.applications.filter((a) => a.status === 'pending' && !a.isWaitlist);

    const matchesHtml = list.length === 0
      ? '<div class="p-8 rounded-2xl bg-blue-950/50 border border-blue-500/25 text-center text-xs text-blue-200/70">해당 라운드의 대진표가 아직 생성되지 않았습니다.</div>'
      : `<div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          ${list.map((m) => {
            const seats = (m.players?.length || 4) === 3 ? SEAT_MAP_3 : SEAT_MAP_4;
            return `
              <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
                <div class="flex justify-between items-center border-b border-blue-500/25 pb-2">
                  <span class="font-black text-sm text-amber-300">${m.round === 3 ? '🏆 결승전' : `${m.round}라운드`} · 테이블 ${m.tableNumber}</span>
                  <span class="text-[11px] font-bold text-sky-200 bg-slate-950/60 px-2 py-0.5 rounded-full">${m.players?.length || 4}인조</span>
                </div>
                <div class="overflow-x-auto">
                  <table class="w-full text-center text-xs border-collapse">
                    <thead>
                      <tr class="bg-slate-950/60 text-blue-200 font-black">
                        <th class="p-2 text-left">자리</th>
                        ${Array.from({ length: gameCount }, (_, i) => `<th class="p-2">G${i + 1}</th>`).join('')}
                      </tr>
                    </thead>
                    <tbody class="divide-y divide-blue-900/60">
                      ${seats.map((seat) => `
                        <tr>
                          <td class="p-2 text-left font-bold text-blue-200 whitespace-nowrap">${seat.seatName}</td>
                          ${Array.from({ length: gameCount }, (_, gIdx) => {
                            const pIdx = seat.pIndices[gIdx % seat.pIndices.length];
                            const p = m.players ? m.players[pIdx] : null;
                            const isMe = checkedInParticipant && p && p.id === checkedInParticipant.id;
                            return `<td class="p-2 font-bold whitespace-nowrap ${isMe ? 'text-amber-300 bg-amber-400/10' : 'text-white'}">${p ? esc(p.name) : '-'}</td>`;
                          }).join('')}
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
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
            <span class="text-xs font-bold text-emerald-300">출석자 ${attended.length}명</span>
            ${checkedInParticipant ? `
              <button id="btnTToggleMyTable" type="button" class="px-3 py-1.5 rounded-xl text-xs font-black ${
                filterMyTable ? 'bg-sky-400 text-slate-950' : 'bg-slate-950/70 text-sky-200 border border-sky-400/40'
              }">${filterMyTable ? '전체 보기' : '내 대진만'}</button>
            ` : ''}
          </div>
        </div>
        ${matchesHtml}
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div class="p-3.5 rounded-2xl bg-blue-950/55 border border-emerald-400/35">
            <div class="text-xs font-black text-emerald-300 mb-2">🟢 당일 출석자 (${attended.length}명)</div>
            <div class="flex flex-wrap gap-1">${attended.map((u) => `<span class="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-100 text-[11px] font-bold">${esc(u.name)}</span>`).join('') || '<span class="text-[11px] text-blue-200/50">없음</span>'}</div>
          </div>
          <div class="p-3.5 rounded-2xl bg-blue-950/55 border border-sky-400/35">
            <div class="text-xs font-black text-sky-300 mb-2">🔵 신청 확정자 (${acceptedOnly.length}명)</div>
            <div class="flex flex-wrap gap-1">${acceptedOnly.map((u) => `<span class="px-2 py-0.5 rounded bg-sky-500/20 text-sky-100 text-[11px] font-bold">${esc(u.name)}</span>`).join('') || '<span class="text-[11px] text-blue-200/50">없음</span>'}</div>
          </div>
          <div class="p-3.5 rounded-2xl bg-blue-950/55 border border-amber-400/35">
            <div class="text-xs font-black text-amber-300 mb-2">🟡 승인 대기 (${pendingList.length}명)</div>
            <div class="flex flex-wrap gap-1">${pendingList.map((u) => `<span class="px-2 py-0.5 rounded bg-amber-500/20 text-amber-100 text-[11px] font-bold">${esc(u.name)}</span>`).join('') || '<span class="text-[11px] text-blue-200/50">없음</span>'}</div>
          </div>
        </div>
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
  }

  // ==================== TAB 3: 결과보고 ====================
  function renderReportTab(container) {
    if (!checkedInParticipant) {
      container.innerHTML = `
        <div class="p-8 rounded-2xl bg-blue-950/60 border border-blue-500/35 text-center space-y-3">
          <div class="text-sm font-bold text-blue-100">결과 보고는 당일 출석 체크 완료 후 이용할 수 있습니다.</div>
          <button id="btnTGoCheckin" type="button" class="px-4 py-2 rounded-xl bg-amber-400 text-slate-950 font-black text-xs">출석 체크하러 가기</button>
        </div>
      `;
      document.getElementById('btnTGoCheckin')?.addEventListener('click', () => {
        activeTab = 'apply';
        updateTabButtons();
        renderActiveTab();
      });
      return;
    }

    const myMatches = tState.matches.filter((m) => (m.players || []).some((p) => p.id === checkedInParticipant.id));
    if (myMatches.length === 0) {
      container.innerHTML = '<div class="p-8 rounded-2xl bg-blue-950/60 border border-blue-500/35 text-center text-xs text-blue-200/75">아직 배정된 대진이 없습니다.</div>';
      return;
    }

    container.innerHTML = `
      <div class="space-y-3">
        ${myMatches.map((m) => {
          const existing = m.results?.[checkedInParticipant.id];
          return `
            <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
              <div class="flex justify-between items-center">
                <span class="font-black text-sm text-amber-300">${m.round === 3 ? '🏆 결승전' : `${m.round}라운드`} · 테이블 ${m.tableNumber}</span>
                ${existing ? '<span class="px-2 py-0.5 rounded-full bg-emerald-500/25 text-emerald-200 text-[11px] font-black">제출완료</span>' : '<span class="px-2 py-0.5 rounded-full bg-amber-500/25 text-amber-200 text-[11px] font-black">미제출</span>'}
              </div>
              <div class="grid grid-cols-2 gap-2">
                <div>
                  <label class="block text-[11px] font-bold text-blue-200 mb-1">승수</label>
                  <input type="number" min="0" max="10" id="repWins_${m.id}" value="${existing ? existing.wins : ''}" placeholder="예: 2" class="w-full px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-sm font-black text-center outline-none" />
                </div>
                <div>
                  <label class="block text-[11px] font-bold text-blue-200 mb-1">총 점수 (+ / -)</label>
                  <input type="number" id="repScore_${m.id}" value="${existing ? existing.score : ''}" placeholder="예: 120 또는 -45" class="w-full px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-sm font-black text-center outline-none" />
                </div>
              </div>
              <button type="button" data-match-id="${m.id}" class="btn-submit-report w-full py-2.5 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-xs shadow transition">
                ${existing ? '결과 수정 제출' : '경기 결과 제출'}
              </button>
            </div>
          `;
        }).join('')}
      </div>
    `;

    container.querySelectorAll('.btn-submit-report').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const matchId = btn.dataset.matchId;
        const wins = document.getElementById(`repWins_${matchId}`)?.value;
        const score = document.getElementById(`repScore_${matchId}`)?.value;
        try {
          const res = await tFetch('/api/tournament/report', {
            method: 'POST',
            body: JSON.stringify({ matchId, participantId: checkedInParticipant.id, wins, score }),
          });
          toast(res.message, 'success');
          refreshState();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  // ==================== TAB 4: 순위표 ====================
  function renderRankTab(container) {
    const { finalRankings, prelimRankings, hasFinals } = computeRankings();

    const makeTable = (title, rows, accent) => `
      <div class="rounded-2xl bg-blue-950/65 border ${accent} overflow-hidden">
        <div class="px-4 py-3 bg-slate-950/60 border-b border-blue-500/25 font-black text-sm text-amber-300">${title}</div>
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
              ? '<tr><td colspan="4" class="p-6 text-center text-blue-200/60">아직 집계된 결과가 없습니다.</td></tr>'
              : rows.map((u, idx) => `
                <tr class="${checkedInParticipant && u.id === checkedInParticipant.id ? 'bg-amber-400/15' : ''}">
                  <td class="p-2.5 text-center font-black ${idx < 3 ? 'text-amber-300' : 'text-blue-200'}">${idx + 1}</td>
                  <td class="p-2.5 font-bold text-white">${esc(u.name)}</td>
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

  // ==================== TAB 5: 관리자 ====================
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
        <div class="max-w-xs mx-auto p-6 rounded-2xl bg-blue-950/70 border border-blue-500/40 text-center space-y-3">
          <div class="text-2xl">🔐</div>
          <div class="font-black text-base text-white">토너먼트 관리자 인증</div>
          <input id="tAdminPwdInput" type="password" placeholder="관리자 비밀번호" class="w-full px-3 py-2.5 rounded-xl bg-slate-950/80 border border-blue-500/50 text-white text-center font-black tracking-widest outline-none" />
          <button id="btnTAdminLogin" type="button" class="w-full py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-sm">접속</button>
        </div>
      `;
      document.getElementById('btnTAdminLogin')?.addEventListener('click', async () => {
        const pwd = document.getElementById('tAdminPwdInput')?.value || '';
        try {
          await tFetch('/api/tournament/admin/verify', { method: 'POST', body: JSON.stringify({ password: pwd }) });
          adminPassword = pwd;
          sessionStorage.setItem('rummi_t_admin_pwd', pwd);
          isAdmin = true;
          toast('관리자 인증 완료!', 'success');
          refreshState(true);
        } catch (err) { toast(err.message, 'error'); }
      });
      return;
    }

    const s = tState.settings;
    const pendingRegular = tState.applications.filter((a) => a.status === 'pending' && !a.isWaitlist);
    const pendingWaitlist = tState.applications.filter((a) => a.status === 'pending' && a.isWaitlist);
    const accepted = tState.applications.filter((a) => a.status === 'accepted');

    container.innerHTML = `
      <div class="space-y-4 text-xs">
        <!-- 1. 대회 설정 & 안내 팝업 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <div class="flex items-center justify-between">
            <span class="font-black text-sm text-amber-300">⚙️ 대회 진행 및 팝업 설정</span>
            <label class="flex items-center gap-1.5 font-bold text-blue-100 cursor-pointer">
              <input id="tSetShowPopup" type="checkbox" ${s.showPopup ? 'checked' : ''} />
              <span>안내 팝업 표시</span>
            </label>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div><label class="text-[10px] text-blue-200">최대 정원(32~64)</label><input id="tSetMaxP" type="number" min="4" max="64" value="${s.maxParticipants || 32}" class="w-full mt-0.5 px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
            <div><label class="text-[10px] text-blue-200">1라운드 게임수</label><input id="tSetR1" type="number" min="1" max="4" value="${s.round1Games || 4}" class="w-full mt-0.5 px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
            <div><label class="text-[10px] text-blue-200">2라운드 게임수</label><input id="tSetR2" type="number" min="1" max="4" value="${s.round2Games || 4}" class="w-full mt-0.5 px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
            <div><label class="text-[10px] text-blue-200">결승전 게임수</label><input id="tSetFin" type="number" min="1" max="4" value="${s.finalGames || 1}" class="w-full mt-0.5 px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input id="tSetTitle" type="text" value="${esc(s.popupTitle || '')}" placeholder="대회 제목" class="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" />
            <input id="tSetDate" type="text" value="${esc(s.popupDate || '')}" placeholder="일시 (예: 12월 20일 오후 2시)" class="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" />
            <input id="tSetLoc" type="text" value="${esc(s.popupLocation || '')}" placeholder="장소 (또는 온라인)" class="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" />
            <input id="tSetFee" type="text" value="${esc(s.popupFee || '')}" placeholder="참가비" class="px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold" />
          </div>
          <textarea id="tSetContent" rows="2" placeholder="대회 안내 내용" class="w-full px-2.5 py-1.5 rounded-lg bg-slate-950/80 border border-blue-500/40 text-white font-bold">${esc(s.popupContent || '')}</textarea>
          <button id="btnTSaveSettings" type="button" class="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-black">설정 저장</button>
        </div>

        <!-- 2. 신청자 승인 / 출석 관리 -->
        <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-3">
          <div class="font-black text-sm text-amber-300">👥 신청자 관리 (승인대기 ${pendingRegular.length} / 예비 ${pendingWaitlist.length} / 확정 ${accepted.length})</div>
          <div class="space-y-2 max-h-56 overflow-y-auto custom-scroll pr-1">
            ${[...pendingRegular, ...pendingWaitlist].map((a) => `
              <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-400/35">
                <div>
                  <span class="font-black text-white">${esc(a.name)}</span>
                  ${a.isWaitlist ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-slate-700 text-slate-200 text-[10px]">예비</span>' : '<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-500/30 text-amber-200 text-[10px]">대기</span>'}
                  <div class="text-[11px] text-blue-200/75">${esc(a.phone || a.phoneMasked || '')}</div>
                </div>
                <div class="flex gap-1.5">
                  <button data-approve="${a.id}" class="btn-t-approve px-2.5 py-1 rounded-lg bg-emerald-400 text-slate-950 font-black">승인</button>
                  <button data-reject="${a.id}" class="btn-t-reject px-2.5 py-1 rounded-lg bg-rose-500/80 text-white font-bold">반려</button>
                </div>
              </div>
            `).join('')}
            ${accepted.map((a) => {
              const isAttended = tState.users.some((u) => u.phone === a.phone && u.name === a.name);
              return `
                <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/50 border border-blue-500/30">
                  <div>
                    <span class="font-black text-white">${esc(a.name)}</span>
                    <span class="ml-1 px-1.5 py-0.5 rounded ${isAttended ? 'bg-emerald-500/30 text-emerald-200' : 'bg-sky-500/30 text-sky-200'} text-[10px] font-bold">${isAttended ? '출석완료' : '확정'}</span>
                    <div class="text-[11px] text-blue-200/75">${esc(a.phone || a.phoneMasked || '')}</div>
                  </div>
                  <div class="flex gap-1.5">
                    <button data-toggle-att="${a.id}" class="btn-t-att px-2.5 py-1 rounded-lg ${isAttended ? 'bg-slate-700 text-blue-100' : 'bg-sky-400 text-slate-950'} font-black">${isAttended ? '출석취소' : '출석처리'}</button>
                    <button data-reject="${a.id}" class="btn-t-reject px-2 py-1 rounded-lg bg-rose-900/80 text-rose-200 font-bold">삭제</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <!-- 3. 대진 추첨 & CSV 내보내기 -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-2.5">
            <div class="font-black text-sm text-amber-300">🎲 대진 추첨 (출석자 ${tState.users.length}명)</div>
            <div class="grid grid-cols-3 gap-2">
              <button data-draw="1" class="btn-t-draw py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black">1R 추첨</button>
              <button data-draw="2" class="btn-t-draw py-2 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black">2R 중복방지</button>
              <button data-draw="3" class="btn-t-draw py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-black">결승 TOP4</button>
            </div>
          </div>
          <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-2.5">
            <div class="font-black text-sm text-sky-300">📥 CSV 데이터 내보내기</div>
            <div class="grid grid-cols-3 gap-2">
              <button id="btnTCsvUsers" class="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-blue-400/35 text-blue-100 font-bold">출석자</button>
              <button id="btnTCsvResults" class="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-blue-400/35 text-blue-100 font-bold">경기결과</button>
              <button id="btnTCsvRank" class="py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-blue-400/35 text-blue-100 font-bold">순위표</button>
            </div>
          </div>
        </div>

        <!-- 4. 경기 결과 수동 수정 -->
        ${tState.matches.length > 0 ? `
          <div class="p-4 rounded-2xl bg-blue-950/65 border border-blue-500/35 space-y-2.5">
            <div class="font-black text-sm text-emerald-300">✏️ 테이블별 결과 확인 / 수동 수정</div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
              ${tState.matches.map((m) => `
                <div class="p-2.5 rounded-xl bg-slate-950/55 border border-blue-500/30 space-y-1.5">
                  <div class="flex justify-between font-black text-amber-200">
                    <span>${m.round === 3 ? '결승' : `${m.round}R`} · 테이블 ${m.tableNumber}</span>
                    <span>${Object.keys(m.results || {}).length}/${m.players?.length || 0}</span>
                  </div>
                  ${(m.players || []).map((p) => {
                    const r = m.results?.[p.id] || { wins: '', score: '' };
                    return `
                      <div class="flex items-center gap-1.5">
                        <span class="w-16 truncate font-bold text-white">${esc(p.name)}</span>
                        <input type="number" data-edit-m="${m.id}" data-edit-p="${p.id}" data-field="wins" value="${r.wins ?? ''}" placeholder="승" class="w-12 px-1.5 py-1 rounded bg-slate-900 border border-blue-500/40 text-center text-white font-bold" />
                        <input type="number" data-edit-m="${m.id}" data-edit-p="${p.id}" data-field="score" value="${r.score ?? ''}" placeholder="점수" class="flex-1 px-1.5 py-1 rounded bg-slate-900 border border-blue-500/40 text-center text-white font-bold" />
                      </div>
                    `;
                  }).join('')}
                  <button data-save-match="${m.id}" class="btn-t-save-match w-full py-1.5 rounded-lg bg-emerald-400 text-slate-950 font-black">스코어 저장</button>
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
                  <span class="text-[11px] text-blue-100">${new Date(h.savedAt).toLocaleString('ko-KR')} (출석 ${h.userCount}명)</span>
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
        if (!confirm('해당 참가 신청 내역을 삭제하시겠습니까?')) return;
        try {
          await tFetch(`/api/tournament/admin/applications/${b.dataset.reject}`, { method: 'DELETE' });
          toast('삭제되었습니다.', 'info');
          refreshState(true);
        } catch (err) { toast(err.message, 'error'); }
      });
    });

    container.querySelectorAll('.btn-t-att').forEach((b) => {
      b.addEventListener('click', async () => {
        try {
          await tFetch('/api/tournament/admin/attendance/toggle', {
            method: 'POST',
            body: JSON.stringify({ appId: b.dataset.toggleAtt }),
          });
          toast('출석 상태가 변경되었습니다.', 'success');
          refreshState(true);
        } catch (err) { toast(err.message, 'error'); }
      });
    });

    container.querySelectorAll('.btn-t-draw').forEach((b) => {
      b.addEventListener('click', async () => {
        const r = b.dataset.draw;
        if (!confirm(`${r === '3' ? '결승전' : `${r}라운드`} 대진을 추첨하시겠습니까?`)) return;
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
      let csv = '\uFEFF이름,전화번호\n';
      tState.users.forEach((u) => { csv += `"${u.name}","${u.phone || ''}"\n`; });
      downloadBlob('출석자명단.csv', csv, 'text/csv;charset=utf-8;');
    });
    document.getElementById('btnTCsvResults')?.addEventListener('click', () => {
      let csv = '\uFEFF라운드,테이블,이름,승수,점수\n';
      tState.matches.forEach((m) => {
        (m.players || []).forEach((p) => {
          const r = m.results?.[p.id];
          csv += `"${m.round === 3 ? '결승' : `${m.round}R`}","${m.tableNumber}","${p.name}","${r ? r.wins : ''}","${r ? r.score : ''}"\n`;
        });
      });
      downloadBlob('경기결과.csv', csv, 'text/csv;charset=utf-8;');
    });
    document.getElementById('btnTCsvRank')?.addEventListener('click', () => {
      const { finalRankings, prelimRankings } = computeRankings();
      let csv = '\uFEFF구분,순위,이름,승수,점수\n';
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
      if (!confirm('모든 대진표와 경기 결과를 초기화하시겠습니까?')) return;
      try {
        await tFetch('/api/tournament/admin/reset/matches', { method: 'POST' });
        toast('대진표가 초기화되었습니다.', 'info');
        refreshState(true);
      } catch (err) { toast(err.message, 'error'); }
    });
    document.getElementById('btnTResetAll')?.addEventListener('click', async () => {
      if (!confirm('경고: 모든 신청자, 출석자, 대진표가 삭제됩니다. 진행하시겠습니까?')) return;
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
    if (activeTab === 'apply') renderApplyTab(body);
    else if (activeTab === 'bracket') renderBracketTab(body);
    else if (activeTab === 'report') renderReportTab(body);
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

    ['apply', 'bracket', 'report', 'rank', 'admin'].forEach((t) => {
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
