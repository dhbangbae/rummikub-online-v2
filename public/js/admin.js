'use strict';

(() => {
  let adminPwd = sessionStorage.getItem('rummi_t_admin_pwd') || '';
  let activeTab = 'tournament'; // tournament | members | challenge

  let membersData = [];
  let tournamentData = { settings: {}, applications: [], matches: [] };
  let instantData = { active: false, matches: [], standings: [], recentHistory: [], lobbyPreview: {} };
  const expandedInstantMatchIds = new Set();
  let historyData = [];
  let challengeWinners = [];
  let boardPostsData = [];
  let memberSearch = '';
  let memberSort = 'rating'; // rating | coins | gold | oldestLogin | recentLogin | recentSignup
  let dalnimHintEnabled = true;

  function renderDalnimHintToggleBtn() {
    const btn = document.getElementById('btnToggleDalnimHint');
    if (!btn) return;
    btn.textContent = dalnimHintEnabled ? '🎯 달님 힌트 ON' : '🎯 달님 힌트 OFF';
    btn.className = dalnimHintEnabled
      ? 'px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-xs font-black text-emerald-200 whitespace-nowrap transition'
      : 'px-3 py-2 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-rose-400/50 text-xs font-bold text-rose-200 whitespace-nowrap transition';
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtPhone(p) {
    const d = String(p || '').replace(/[^0-9]/g, '');
    return d.length === 11 ? d.replace(/(\d{3})(\d{4})(\d{4})/, '$1-$2-$3') : (p || '-');
  }

  function fmtDateTimeShort(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '-';
    const yy = String(d.getFullYear()).slice(-2);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${yy}.${mm}.${dd} ${hh}:${mi}`;
  }

  function fmtLastLoginBadge(iso) {
    if (!iso) return '<span class="text-slate-400">기록 없음</span>';
    const ms = Date.parse(iso);
    if (Number.isNaN(ms)) return '<span class="text-slate-400">-</span>';
    const diffDays = Math.floor((Date.now() - ms) / (1000 * 60 * 60 * 24));
    const dateText = fmtDateTimeShort(iso);
    const dayTag = diffDays <= 0
      ? '<span class="text-emerald-300">(오늘)</span>'
      : diffDays >= 30
        ? `<span class="text-rose-300 font-black">(${diffDays}일 전)</span>`
        : diffDays >= 14
          ? `<span class="text-amber-300 font-bold">(${diffDays}일 전)</span>`
          : `<span class="text-sky-200/80">(${diffDays}일 전)</span>`;
    return `<span class="tabular-nums">${dateText}</span> ${dayTag}`;
  }

  let toastTimer = null;
  function showToast(msg, isErr = false) {
    const el = document.getElementById('adminToast');
    if (!el) return;
    el.textContent = msg;
    el.className = isErr
      ? 'fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-rose-950/95 border border-rose-400 text-rose-100 text-xs font-black shadow-2xl'
      : 'fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl bg-slate-950/95 border border-emerald-400 text-emerald-200 text-xs font-black shadow-2xl';
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-admin-password': adminPwd,
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
    return data;
  }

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

  function updateTabStyles() {
    ['members', 'tournament', 'challenge', 'board'].forEach((t) => {
      const btn = document.getElementById(`aTab_${t}`);
      if (!btn) return;
      btn.className = t === activeTab
        ? 'px-4 py-2 rounded-xl font-black text-xs sm:text-sm whitespace-nowrap bg-amber-400 text-slate-950 shadow'
        : 'px-4 py-2 rounded-xl font-bold text-xs sm:text-sm whitespace-nowrap bg-blue-950/70 text-blue-200 hover:bg-blue-900 border border-blue-500/30';
    });
  }

  async function loadAllData() {
    try {
      const [mRes, tRes, hRes, cRes, iRes, bRes] = await Promise.all([
        api('/api/admin/members'),
        api('/api/tournament/state'),
        api('/api/tournament/admin/history').catch(() => ({ history: [] })),
        api('/api/admin/challenge/winners'),
        api('/api/tournament/instant/state').catch(() => ({ active: false, matches: [], standings: [], recentHistory: [], lobbyPreview: {} })),
        api('/api/board/posts').catch(() => ({ posts: [] })),
      ]);
      membersData = mRes.members || [];
      if (typeof mRes.dalnimHintEnabled === 'boolean') {
        dalnimHintEnabled = mRes.dalnimHintEnabled;
      }
      renderDalnimHintToggleBtn();
      tournamentData = {
        settings: tRes.settings || {},
        applications: tRes.applications || [],
        matches: tRes.matches || [],
      };
      instantData = iRes || { active: false, matches: [], standings: [], recentHistory: [], lobbyPreview: {} };
      historyData = hRes.history || [];
      challengeWinners = cRes.winners || [];
      boardPostsData = bRes.posts || [];

      const dbBadge = document.getElementById('adminDbBadge');
      if (dbBadge && mRes.dbStatus) {
        dbBadge.textContent = mRes.dbStatus.isFirebaseConnected
          ? '🟢 Firebase Firestore 실시간 연결됨'
          : '🟡 로컬 JSON 테스트 모드 (Firebase 미연결)';
      }
      renderTab();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  // ==================== TAB 1: 회원 명단 & 랭킹 초기화 ====================
  function renderMembersTab(area) {
    const q = memberSearch.trim().toLowerCase();
    const humanMembers = membersData.filter((m) => !m.isAI && !String(m.id || '').startsWith('ai_'));
    const filteredBase = q
      ? humanMembers.filter((m) =>
          m.nickname.toLowerCase().includes(q) ||
          String(m.realName || '').toLowerCase().includes(q) ||
          String(m.phone || '').includes(q)
        )
      : [...humanMembers];

    const toMs = (iso) => {
      if (!iso) return 0;
      const t = Date.parse(iso);
      return Number.isNaN(t) ? 0 : t;
    };
    const filtered = filteredBase.sort((a, b) => {
      if (memberSort === 'oldestLogin') {
        const aMs = toMs(a.lastLoginAt) || toMs(a.createdAt) || 0;
        const bMs = toMs(b.lastLoginAt) || toMs(b.createdAt) || 0;
        return aMs - bMs;
      }
      if (memberSort === 'recentLogin') {
        return toMs(b.lastLoginAt) - toMs(a.lastLoginAt);
      }
      if (memberSort === 'recentSignup') {
        return toMs(b.createdAt) - toMs(a.createdAt);
      }
      if (memberSort === 'coins') {
        return (b.coins - a.coins) || (b.level - a.level);
      }
      if (memberSort === 'gold') {
        return ((b.gold ?? 10000) - (a.gold ?? 10000)) || ((b.rating ?? 1000) - (a.rating ?? 1000));
      }
      const aPlayed = a.hasEloPlayed ? 1 : 0;
      const bPlayed = b.hasEloPlayed ? 1 : 0;
      if (bPlayed !== aPlayed) return bPlayed - aPlayed;
      return ((b.rating ?? 1000) - (a.rating ?? 1000)) || (b.coins - a.coins);
    });

    area.innerHTML = `
      <div class="space-y-4">
        <!-- 수동 회원 추가 폼 -->
        <div class="p-4 rounded-2xl bg-[#0b2047] border border-sky-400/40 space-y-2.5">
          <div class="font-black text-xs sm:text-sm text-sky-300">➕ 수동 회원 추가 (Firebase DB 즉시 등록)</div>
          <div class="grid grid-cols-2 sm:grid-cols-6 gap-2">
            <input id="newMemNick" type="text" maxlength="14" placeholder="닉네임 (필수)" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white text-xs font-bold outline-none focus:border-amber-400" />
            <input id="newMemPhone" type="tel" maxlength="11" placeholder="전화번호 (선택)" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white text-xs font-bold outline-none focus:border-amber-400" />
            <input id="newMemPwd" type="text" maxlength="32" placeholder="비밀번호 (기본 1234)" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white text-xs font-bold outline-none focus:border-amber-400" />
            <input id="newMemLevel" type="number" min="1" value="1" placeholder="레벨" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-sky-300 text-xs font-black text-center outline-none focus:border-amber-400" />
            <input id="newMemCoins" type="number" min="0" value="10000" placeholder="포인트" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-amber-300 text-xs font-black text-right outline-none focus:border-amber-400" />
            <input id="newMemGold" type="number" min="0" value="10000" placeholder="골드" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-yellow-300 text-xs font-black text-right outline-none focus:border-yellow-400" />
            <button id="btnAddManualMember" type="button" class="px-3 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 text-xs font-black shadow transition">회원 추가</button>
          </div>
        </div>

        <div class="p-4 rounded-2xl bg-[#0b2047] border border-blue-400/35 flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2 flex-1 min-w-[220px]">
            <input id="inputMemberSearch" type="text" value="${esc(memberSearch)}" placeholder="닉네임, 이름 또는 전화번호 검색..." class="flex-1 px-3.5 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white text-xs font-bold outline-none focus:border-amber-400" />
            <select id="selectMemberSort" class="px-2.5 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-amber-200 text-xs font-bold outline-none focus:border-amber-400 cursor-pointer">
              <option value="rating" ${memberSort === 'rating' ? 'selected' : ''}>레이팅순 (Elo)</option>
              <option value="coins" ${memberSort === 'coins' ? 'selected' : ''}>포인트순</option>
              <option value="gold" ${memberSort === 'gold' ? 'selected' : ''}>골드순</option>
              <option value="oldestLogin" ${memberSort === 'oldestLogin' ? 'selected' : ''}>오래된 미접속순</option>
              <option value="recentLogin" ${memberSort === 'recentLogin' ? 'selected' : ''}>최근 접속순</option>
              <option value="recentSignup" ${memberSort === 'recentSignup' ? 'selected' : ''}>최근 가입순</option>
            </select>
            <span class="text-xs font-black text-amber-300 shrink-0">총 ${humanMembers.length}명</span>
          </div>
          <div class="flex items-center gap-2 flex-wrap">
            <button id="btnExportMembersCsv" type="button" class="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-blue-400/40 text-blue-100 text-xs font-bold">📥 회원 CSV</button>
            <button id="btnResetAllRanking" type="button" class="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-black shadow">🔄 전체 랭킹/포인트 일괄 초기화</button>
          </div>
        </div>

        <div class="rounded-2xl bg-[#0b2047] border border-blue-400/35 overflow-x-auto">
          <table class="w-full text-xs text-left border-collapse">
            <thead>
              <tr class="bg-slate-950/70 text-blue-200 border-b border-blue-500/30">
                <th class="py-2.5 px-2.5">#</th>
                <th class="py-2.5 px-2">닉네임</th>
                <th class="py-2.5 px-2">이름</th>
                <th class="py-2.5 px-2">전화번호</th>
                <th class="py-2.5 px-2">가입일시</th>
                <th class="py-2.5 px-2">마지막 접속</th>
                <th class="py-2.5 px-2">레벨</th>
                <th class="py-2.5 px-2">레이팅</th>
                <th class="py-2.5 px-2">포인트</th>
                <th class="py-2.5 px-2">골드</th>
                <th class="py-2.5 px-2">승 / 전</th>
                <th class="py-2.5 px-2.5 text-right">관리</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-blue-900/50">
              ${filtered.length === 0
                ? '<tr><td colspan="12" class="p-8 text-center text-blue-200/60">회원이 없습니다.</td></tr>'
                : filtered.map((m, idx) => `
                  <tr class="hover:bg-blue-950/40">
                    <td class="py-2.5 px-2.5 font-black text-amber-300">${idx + 1}</td>
                    <td class="py-2 px-2"><input type="text" data-mid="${m.id}" data-f="nickname" value="${esc(m.nickname)}" class="w-24 px-2 py-1 rounded bg-slate-950/80 border border-blue-500/35 text-white font-bold" /></td>
                    <td class="py-2.5 px-2 text-sky-100 font-bold whitespace-nowrap">${m.realName ? esc(m.realName) : '<span class="text-blue-300/40">-</span>'}</td>
                    <td class="py-2.5 px-2 text-blue-200 font-mono whitespace-nowrap">${m.phone ? esc(fmtPhone(m.phone)) : '<span class="text-blue-300/40">-</span>'}</td>
                    <td class="py-2.5 px-2 text-blue-200/85 tabular-nums whitespace-nowrap text-[11px]">${fmtDateTimeShort(m.createdAt)}</td>
                    <td class="py-2.5 px-2 whitespace-nowrap text-[11px]">${fmtLastLoginBadge(m.lastLoginAt)}</td>
                    <td class="py-2 px-2"><input type="number" min="1" data-mid="${m.id}" data-f="level" value="${m.level}" class="w-14 px-1.5 py-1 rounded bg-slate-950/80 border border-blue-500/35 text-sky-300 font-black text-center" /></td>
                    <td class="py-2 px-2"><input type="number" min="100" data-mid="${m.id}" data-f="rating" value="${m.rating ?? 1000}" class="w-16 px-1.5 py-1 rounded bg-slate-950/80 border border-blue-500/35 ${m.hasEloPlayed ? 'text-amber-300' : 'text-slate-400'} font-black text-center" /></td>
                    <td class="py-2 px-2"><input type="number" min="0" data-mid="${m.id}" data-f="coins" value="${m.coins}" class="w-20 px-2 py-1 rounded bg-slate-950/80 border border-blue-500/35 text-amber-300 font-black text-right" /></td>
                    <td class="py-2 px-2"><input type="number" min="0" data-mid="${m.id}" data-f="gold" value="${m.gold ?? 10000}" class="w-20 px-2 py-1 rounded bg-slate-950/80 border border-blue-500/35 text-yellow-300 font-black text-right" /></td>
                    <td class="py-2 px-2 whitespace-nowrap">
                      <input type="number" min="0" data-mid="${m.id}" data-f="wins" value="${m.wins}" class="w-12 px-1 py-1 rounded bg-slate-950/80 border border-blue-500/35 text-emerald-300 font-bold text-center" />
                      <span class="text-blue-300/60">/</span>
                      <input type="number" min="0" data-mid="${m.id}" data-f="gamesPlayed" value="${m.gamesPlayed}" class="w-12 px-1 py-1 rounded bg-slate-950/80 border border-blue-500/35 text-blue-200 font-bold text-center" />
                    </td>
                    <td class="py-2 px-2.5 text-right whitespace-nowrap space-x-1">
                      <button data-save-member="${m.id}" class="btn-save-m px-2.5 py-1.5 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black">저장</button>
                      <button data-del-member="${m.id}" data-del-nick="${esc(m.nickname)}" class="btn-del-m px-2.5 py-1.5 rounded-lg bg-rose-900/80 hover:bg-rose-700 text-rose-100 font-bold">삭제</button>
                    </td>
                  </tr>
                `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('btnAddManualMember')?.addEventListener('click', async () => {
      const nickname = (document.getElementById('newMemNick')?.value || '').trim();
      const phone = (document.getElementById('newMemPhone')?.value || '').replace(/[^0-9]/g, '');
      const password = (document.getElementById('newMemPwd')?.value || '').trim();
      const level = document.getElementById('newMemLevel')?.value;
      const coins = document.getElementById('newMemCoins')?.value;
      const gold = document.getElementById('newMemGold')?.value;
      if (!nickname) return showToast('닉네임을 입력해 주세요.', true);
      try {
        const res = await api('/api/admin/members', {
          method: 'POST',
          body: JSON.stringify({ nickname, phone, password, level, coins, gold }),
        });
        showToast(res.message || '회원이 추가되었습니다!');
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('inputMemberSearch')?.addEventListener('input', (e) => {
      memberSearch = e.target.value;
      renderMembersTab(area);
    });

    document.getElementById('selectMemberSort')?.addEventListener('change', (e) => {
      memberSort = e.target.value || 'rating';
      renderMembersTab(area);
    });

    document.getElementById('btnExportMembersCsv')?.addEventListener('click', () => {
      let csv = '\uFEFF순위,닉네임,이름,전화번호,가입일시,마지막접속일시,레벨,레이팅,포인트,골드,승,전\n';
      filtered.forEach((m, i) => {
        csv += `"${i + 1}","${m.nickname}","${m.realName || ''}","${m.phone ? fmtPhone(m.phone) : ''}","${fmtDateTimeShort(m.createdAt)}","${fmtDateTimeShort(m.lastLoginAt)}","${m.level}","${m.rating ?? 1000}","${m.coins}","${m.gold ?? 10000}","${m.wins}","${m.gamesPlayed}"\n`;
      });
      downloadBlob('루미큐브_회원명단.csv', csv, 'text/csv;charset=utf-8;');
    });

    document.getElementById('btnResetAllRanking')?.addEventListener('click', async () => {
      if (!confirm('경고: 모든 회원의 포인트(10,000), 골드(10,000), 레벨(1), 승/전 기록을 일괄 초기화하시겠습니까?')) return;
      try {
        const res = await api('/api/admin/ranking/reset', { method: 'POST' });
        showToast(res.message);
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    });

    area.querySelectorAll('.btn-save-m').forEach((b) => {
      b.addEventListener('click', async () => {
        const id = b.dataset.saveMember;
        const payload = {};
        area.querySelectorAll(`input[data-mid="${id}"]`).forEach((inp) => {
          payload[inp.dataset.f] = inp.value;
        });
        try {
          await api(`/api/admin/members/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
          showToast('회원 정보가 Firebase DB에 저장되었습니다!');
          loadAllData();
        } catch (err) { showToast(err.message, true); }
      });
    });

    area.querySelectorAll('.btn-del-m').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm(`[${b.dataset.delNick}] 회원을 Firebase DB에서 완전히 삭제하시겠습니까?`)) return;
        try {
          await api(`/api/admin/members/${b.dataset.delMember}`, { method: 'DELETE' });
          showToast('회원이 삭제되었습니다.');
          loadAllData();
        } catch (err) { showToast(err.message, true); }
      });
    });
  }

  // ==================== TAB 2: 대회(토너먼트) 관리 ====================
  function renderTournamentTab(area) {
    const s = tournamentData.settings || {};
    const apps = tournamentData.applications || [];
    const matches = tournamentData.matches || [];
    const pending = apps.filter((a) => a.status === 'pending');
    const held = apps.filter((a) => a.status === 'hold');
    const accepted = apps.filter((a) => a.status === 'accepted');

    const isMatchCompleted = (m, defGoal) =>
      m.status === 'completed' || Number(m.setsPlayed || 0) >= Number(m.targetGames || defGoal || 4);
    const r1Matches = matches.filter((m) => m.round === 1);
    const r2Matches = matches.filter((m) => m.round === 2);
    const r1AllDone = r1Matches.length > 0 && r1Matches.every((m) => isMatchCompleted(m, s.round1Games || 4));
    const r2AllDone = r2Matches.length > 0 && r2Matches.every((m) => isMatchCompleted(m, s.round2Games || 4));

    // 관리자용 실시간 순위표 집계 (예선 1~2R / 결승전)
    const prelimStats = {};
    const finalStats = {};
    const finalIds = new Set();
    accepted.forEach((u) => {
      prelimStats[u.id] = { id: u.id, name: u.name, isAI: Boolean(u.isAI), wins: 0, score: 0 };
      finalStats[u.id] = { id: u.id, name: u.name, isAI: Boolean(u.isAI), wins: 0, score: 0 };
    });
    matches.forEach((m) => {
      (m.players || []).forEach((p) => {
        if (!prelimStats[p.id]) prelimStats[p.id] = { id: p.id, name: p.name, isAI: Boolean(p.isAI), wins: 0, score: 0 };
        if (!finalStats[p.id]) finalStats[p.id] = { id: p.id, name: p.name, isAI: Boolean(p.isAI), wins: 0, score: 0 };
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
    const adminFinalRankings = Object.values(finalStats)
      .filter((u) => finalIds.has(u.id))
      .sort((a, b) => (b.wins - a.wins) || (b.score - a.score));
    const adminPrelimRankings = Object.values(prelimStats)
      .filter((u) => u.wins > 0 || u.score !== 0)
      .sort((a, b) => (b.wins - a.wins) || (b.score - a.score));
    const hasAdminFinals = matches.some((m) => m.round === 3);

    const renderAdminRankCard = (title, rows, borderCls) => `
      <div class="rounded-xl bg-slate-950/60 border ${borderCls} overflow-hidden">
        <div class="px-3.5 py-2 bg-blue-950/70 border-b border-blue-500/25 flex items-center justify-between">
          <span class="font-black text-xs text-amber-300">${title}</span>
          <span class="text-[10px] text-emerald-300 font-bold">자동 집계</span>
        </div>
        <table class="w-full text-[11px]">
          <thead>
            <tr class="bg-slate-950/50 text-blue-200/80 border-b border-blue-900/60">
              <th class="py-1.5 px-2 text-center">순위</th>
              <th class="py-1.5 px-2 text-left">참가자</th>
              <th class="py-1.5 px-2 text-center">승수</th>
              <th class="py-1.5 px-2 text-right">총점</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-blue-900/50">
            ${rows.length === 0
              ? '<tr><td colspan="4" class="py-4 text-center text-blue-200/55">아직 종료된 경기가 없습니다.</td></tr>'
              : rows.map((u, idx) => `
                <tr>
                  <td class="py-1.5 px-2 text-center font-black ${idx < 3 ? 'text-amber-300' : 'text-blue-200'}">${idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : idx + 1}</td>
                  <td class="py-1.5 px-2 font-bold text-white">${u.isAI ? '<span class="text-blue-300/75">🤖</span> ' : ''}${esc(u.name)}</td>
                  <td class="py-1.5 px-2 text-center font-black text-sky-300 tabular-nums">${u.wins}승</td>
                  <td class="py-1.5 px-2 text-right font-black tabular-nums ${u.score > 0 ? 'text-emerald-300' : u.score < 0 ? 'text-rose-300' : 'text-slate-300'}">${u.score > 0 ? `+${u.score}` : u.score}</td>
                </tr>
              `).join('')}
          </tbody>
        </table>
      </div>
    `;

    let schedDay = '';
    let schedHour = '20';
    let schedMin = '00';
    if (s.scheduledAt) {
      const d = new Date(s.scheduledAt);
      if (!Number.isNaN(d.getTime())) {
        const kst = new Date(d.getTime() + 9 * 60 * 60 * 1000);
        schedDay = `${kst.getUTCFullYear()}-${String(kst.getUTCMonth() + 1).padStart(2, '0')}-${String(kst.getUTCDate()).padStart(2, '0')}`;
        schedHour = String(kst.getUTCHours()).padStart(2, '0');
        schedMin = String(kst.getUTCMinutes()).padStart(2, '0');
      }
    }
    const hourOpts = Array.from({ length: 24 }, (_, h) => {
      const hh = String(h).padStart(2, '0');
      return `<option value="${hh}" ${hh === schedHour ? 'selected' : ''}>${hh}시</option>`;
    }).join('');
    const minOpts = Array.from({ length: 60 }, (_, m) => {
      const mm = String(m).padStart(2, '0');
      return `<option value="${mm}" ${mm === schedMin ? 'selected' : ''}>${mm}분</option>`;
    }).join('');

    const inst = instantData || {};
    const instPrev = inst.lobbyPreview || {};
    const instHumanCnt = Number(instPrev.humanCount || 0);
    const instAutoCap = Number(instPrev.autoCapacity || 8);
    const instAiNeed = Math.max(0, instAutoCap - instHumanCnt);
    const instMatches = Array.isArray(inst.matches) ? inst.matches : [];
    const instStandings = Array.isArray(inst.standings) ? inst.standings : [];
    const instHistory = Array.isArray(inst.recentHistory) ? inst.recentHistory : [];

    area.innerHTML = `
      <div class="space-y-4 text-xs">
        <!-- 즉석 토너먼트 (대화방 실시간) -->
        <div class="p-4 rounded-2xl bg-gradient-to-br from-[#132f63] to-[#0a1c3f] border-2 border-cyan-400/60 shadow-lg space-y-3">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <div class="font-black text-sm text-cyan-300 flex items-center gap-1.5">
                <span>토너먼트 (대화방 실시간)</span>
                ${inst.active ? `<span class="px-2 py-0.5 rounded-full bg-emerald-400/20 border border-emerald-400/60 text-emerald-300 text-[10px] font-black">${inst.capacity}강 진행중 · ${inst.currentRound === 3 ? '결승전' : `${inst.currentRound}라운드`}</span>` : ''}
              </div>
              <div class="text-[11px] text-blue-100/85 mt-0.5">
                현재 대화방 접속자 <b class="text-amber-300">${instHumanCnt}명</b> → 자동 <b class="text-cyan-300">${instAutoCap}강</b> (유저 ${instHumanCnt} + AI ${instAiNeed}) ·
                세트 설정: 1R <b>${instPrev.round1Games || s.round1Games || 4}게임</b> / 2R <b>${instPrev.round2Games || s.round2Games || 4}게임</b> / 결승 <b>${instPrev.finalGames || s.finalGames || 1}게임</b>
              </div>
              ${(instPrev.names || []).length > 0 ? `
                <div class="flex flex-wrap gap-1 mt-1.5">
                  ${instPrev.names.map((n) => `<span class="px-2 py-0.5 rounded-full bg-slate-950/70 border border-cyan-400/40 text-cyan-100 text-[10px] font-bold">👤 ${esc(n)}</span>`).join('')}
                </div>
              ` : '<div class="text-[11px] text-rose-300/90 mt-1">현재 대화방(로비)에 접속 중인 플레이어가 없습니다.</div>'}
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <button id="btnAInstantStart" type="button" class="px-4 py-2 rounded-xl font-black bg-cyan-400 hover:bg-cyan-300 text-slate-950 shadow transition">토너먼트 시작</button>
              <button id="btnAInstantReset" type="button" class="px-3 py-2 rounded-xl font-bold bg-rose-900/75 hover:bg-rose-800 border border-rose-400/50 text-rose-100 transition">초기화</button>
            </div>
          </div>

          ${inst.champion ? (() => {
            const finIso = inst.champion.finishedAt || inst.finishedAt;
            const finStr = finIso
              ? new Date(finIso).toLocaleString('ko-KR', { year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
              : '';
            return `
              <div class="p-3 rounded-xl bg-amber-400/15 border border-amber-400/60 flex items-center justify-between gap-2 flex-wrap">
                <div class="space-y-0.5">
                  <div class="font-black text-amber-200 text-xs sm:text-sm">🏆 토너먼트 우승: <span class="text-white">${esc(inst.champion.name)}</span> (${inst.champion.wins}승 · ${inst.champion.score >= 0 ? `+${inst.champion.score}` : inst.champion.score}점)</div>
                  ${finStr ? `<div class="text-[11px] text-amber-100/80">🕒 우승자 결정: ${esc(finStr)}</div>` : ''}
                </div>
                <div class="text-[11px] text-amber-100/80">${inst.champion.opponents?.length ? `결승 상대: ${inst.champion.opponents.map((o) => esc(o)).join(', ')}` : ''}</div>
              </div>
            `;
          })() : ''}

          ${(instMatches.length > 0 || instStandings.length > 0) ? `
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
              <div class="space-y-2.5">
                ${(() => {
                  const prelimRows = Array.isArray(inst.prelimStandings) ? inst.prelimStandings : instStandings;
                  const finalRows = Array.isArray(inst.finalStandings) ? inst.finalStandings : [];
                  const hasFinals = Boolean(inst.hasFinals && finalRows.length > 0);
                  const makeAdminInstRank = (title, rows, borderCls, headBg, titleCls) => `
                    <div class="rounded-xl bg-slate-950/60 border ${borderCls} overflow-hidden">
                      <div class="px-3 py-1.5 ${headBg} border-b border-cyan-500/25 font-black text-[11px] ${titleCls}">${title}</div>
                      <table class="w-full text-[11px]">
                        <thead>
                          <tr class="bg-slate-950/50 text-blue-200/80 border-b border-blue-900/60">
                            <th class="py-1 px-2 text-center">순위</th>
                            <th class="py-1 px-2 text-left">참가자</th>
                            <th class="py-1 px-2 text-center">승수</th>
                            <th class="py-1 px-2 text-right">총점</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${rows.map((u, idx) => `
                            <tr class="border-b border-blue-900/35">
                              <td class="py-1 px-2 text-center font-black ${idx === 0 ? 'text-amber-300' : 'text-blue-200'}">${idx + 1}위</td>
                              <td class="py-1 px-2 font-bold text-white">${u.isAI ? '🤖 ' : '👤 '}${esc(u.name)}</td>
                              <td class="py-1 px-2 text-center font-black text-amber-300">${u.wins}승</td>
                              <td class="py-1 px-2 text-right font-black tabular-nums ${u.score > 0 ? 'text-emerald-300' : u.score < 0 ? 'text-rose-300' : 'text-slate-300'}">${u.score > 0 ? `+${u.score}` : u.score}</td>
                            </tr>
                          `).join('')}
                        </tbody>
                      </table>
                    </div>
                  `;
                  return (hasFinals ? makeAdminInstRank('🏆 결선 라운드 순위표 (결승전)', finalRows, 'border-amber-400/50', 'bg-amber-950/50', 'text-amber-200') : '') +
                    makeAdminInstRank('📊 예선 라운드 순위표 (1~2R)', prelimRows, 'border-cyan-400/35', 'bg-cyan-950/60', 'text-cyan-200');
                })()}
              </div>
              <div class="rounded-xl bg-slate-950/60 border border-cyan-400/35 p-2.5 space-y-2 max-h-96 overflow-y-auto custom-scroll">
                <div class="flex items-center justify-between">
                  <div class="font-black text-[11px] text-cyan-200">🎲 토너먼트 테이블 현황</div>
                  <span class="text-[10px] text-cyan-200/70">클릭 시 세트별 상세 점수표</span>
                </div>
                ${instMatches.map((m) => {
                  const isOpen = expandedInstantMatchIds.has(m.id);
                  const totalSets = Math.max(1, Number(m.targetGames || 4));
                  const playedSets = Number(m.setsPlayed || 0);
                  let detailHtml = '';
                  if (isOpen) {
                    const setHeaders = Array.from({ length: totalSets }, (_, idx) => `<th class="py-1 px-1 text-center">${idx + 1}세트</th>`).join('');
                    const rowsHtml = (m.players || []).map((p) => {
                      const r = m.results?.[p.id] || {};
                      const rawSetArr = Array.isArray(r.setScores) ? r.setScores : [];
                      const setVals = Array.from({ length: totalSets }, (_, idx) => {
                        if (rawSetArr[idx] !== undefined && rawSetArr[idx] !== null && rawSetArr[idx] !== '') {
                          return Number(rawSetArr[idx]);
                        }
                        if (rawSetArr.length === 0 && idx === 0 && typeof r.score === 'number' && playedSets >= 1) {
                          return Number(r.score);
                        }
                        return null;
                      });
                      const hasNumeric = setVals.some((v) => typeof v === 'number' && !Number.isNaN(v));
                      const rowSum = hasNumeric
                        ? setVals.reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0)
                        : (typeof r.score === 'number' ? r.score : 0);
                      const winsVal = Number(r.wins || 0);
                      const sumCls = rowSum > 0 ? 'text-emerald-300' : rowSum < 0 ? 'text-rose-300' : 'text-slate-300';
                      const sumText = rowSum > 0 ? `+${rowSum}` : String(rowSum);
                      return `
                        <tr class="border-b border-blue-900/45">
                          <td class="py-1 px-1.5 font-bold text-white whitespace-nowrap">${p.isAI ? '🤖 ' : '👤 '}${esc(p.name)}</td>
                          ${setVals.map((v) => {
                            if (v === null) return '<td class="py-1 px-1 text-center text-slate-500">-</td>';
                            const vc = v > 0 ? 'text-emerald-300' : v < 0 ? 'text-rose-300' : 'text-slate-200';
                            return `<td class="py-1 px-1 text-center font-bold tabular-nums ${vc}">${v > 0 ? `+${v}` : v}</td>`;
                          }).join('')}
                          <td class="py-1 px-1 text-center font-black text-amber-300 tabular-nums">${winsVal}승</td>
                          <td class="py-1 px-1.5 text-right font-black tabular-nums ${sumCls}">${sumText}</td>
                        </tr>
                      `;
                    }).join('');
                    detailHtml = `
                      <div class="mt-2 pt-2 border-t border-cyan-400/25 overflow-x-auto">
                        <table class="w-full text-[10px]">
                          <thead>
                            <tr class="bg-slate-950/60 text-blue-200/80 border-b border-blue-900/60">
                              <th class="py-1 px-1.5 text-left">플레이어</th>
                              ${setHeaders}
                              <th class="py-1 px-1 text-center">승</th>
                              <th class="py-1 px-1.5 text-right">합계</th>
                            </tr>
                          </thead>
                          <tbody>${rowsHtml}</tbody>
                        </table>
                      </div>
                    `;
                  }
                  return `
                  <div class="p-2 rounded-lg bg-blue-950/55 border ${isOpen ? 'border-cyan-400/70' : 'border-blue-500/30'} space-y-1">
                    <button type="button" data-inst-toggle="${esc(m.id)}" class="w-full text-left flex items-center justify-between text-[11px] hover:brightness-110 transition">
                      <span class="font-black text-amber-300">${m.round === 3 ? '결승전' : `${m.round}라운드`} ${m.tableNumber}번 방 ${m.roomCode ? `(${m.roomCode})` : ''}</span>
                      <span class="flex items-center gap-1.5">
                        <span class="font-bold ${m.status === 'completed' ? 'text-emerald-300' : 'text-sky-300'}">${m.status === 'completed' ? '완료' : `${playedSets}/${totalSets}`}</span>
                        <span class="px-1.5 py-0.5 rounded bg-slate-900/80 border border-cyan-400/35 text-[10px] text-cyan-200 font-bold">${isOpen ? '▲ 접기' : '📊 상세'}</span>
                      </span>
                    </button>
                    <div class="flex flex-wrap gap-1">
                      ${(m.players || []).map((p) => {
                        const r = m.results?.[p.id];
                        return `<span class="px-1.5 py-0.5 rounded bg-slate-900/80 border border-blue-400/25 text-[10px] text-blue-100">${p.isAI ? '🤖' : '👤'}${esc(p.name)}${r ? ` (${r.wins}승 ${r.score >= 0 ? `+${r.score}` : r.score})` : ''}</span>`;
                      }).join('')}
                    </div>
                    ${detailHtml}
                  </div>
                `;
                }).join('')}
              </div>
            </div>
          ` : ''}

          ${instHistory.length > 0 ? `
            <div class="pt-1 border-t border-cyan-400/20">
              <div class="font-black text-[11px] text-cyan-200/90 mb-1.5">🏅 최근 토너먼트 결과</div>
              <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                ${instHistory.slice(0, 6).map((h) => `
                  <div class="px-2.5 py-1.5 rounded-lg bg-slate-950/60 border border-cyan-400/25 flex items-center justify-between gap-2">
                    <div class="truncate"><b class="text-amber-300">🏆 ${esc(h.championName)}</b> <span class="text-[10px] text-blue-200/75">(${h.capacity}강)</span></div>
                    <span class="text-[10px] font-bold text-emerald-300 shrink-0">${h.championWins}승 ${h.championScore >= 0 ? `+${h.championScore}` : h.championScore}</span>
                  </div>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>

        <div class="p-4 rounded-2xl ${s.tournamentActive ? 'bg-emerald-950/60 border-emerald-400/60' : 'bg-rose-950/45 border-rose-400/50'} border flex items-center justify-between gap-3 flex-wrap">
          <div>
            <div class="font-black text-sm ${s.tournamentActive ? 'text-emerald-300' : 'text-rose-200'}">
              ${s.tournamentActive ? '🟢 대회 활성화 상태' : '🔴 대회 비활성화 상태'}
            </div>
            <div class="text-[11px] text-blue-100/80 mt-0.5">Firebase 대회 설정 및 대진·방 생성을 관리합니다.</div>
          </div>
          <div class="flex items-center gap-2 flex-wrap">
            <button id="btnACopyTLink" type="button" class="px-3.5 py-2 rounded-xl font-black bg-amber-400/20 hover:bg-amber-400/35 border border-amber-400/60 text-amber-200">🔗 참가 링크 복사</button>
            <button id="btnAToggleTournament" class="px-4 py-2 rounded-xl font-black ${s.tournamentActive ? 'bg-rose-500 text-white' : 'bg-emerald-400 text-slate-950'}">
              ${s.tournamentActive ? '대회 비활성화' : '🏆 대회 활성화'}
            </button>
          </div>
        </div>

        <!-- 대회 공지 편집 카드 -->
        <div class="p-4 rounded-2xl bg-[#0b2047] border border-amber-400/45 space-y-3">
          <div class="flex items-center justify-between gap-2 flex-wrap">
            <div class="font-black text-sm text-amber-300">📢 대회 공지 편집 (대회 메뉴 상단에 노출)</div>
            <div class="flex items-center gap-3 flex-wrap">
              <label class="inline-flex items-center gap-1.5 text-xs font-bold text-amber-100 cursor-pointer select-none bg-slate-950/60 border border-amber-400/40 px-2.5 py-1.5 rounded-xl">
                <input id="aNoticeShowPopup" type="checkbox" ${s.showPopup ? 'checked' : ''} class="w-4 h-4 accent-amber-400 rounded cursor-pointer" />
                <span>로그인 시 공지 팝업 띄우기</span>
              </label>
              <button id="btnASaveTNotice" type="button" class="px-4 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs shadow">공지 저장</button>
            </div>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-12 gap-2.5">
            <div class="md:col-span-4">
              <label class="text-[11px] font-bold text-blue-200">대회 제목</label>
              <input id="aNoticeTitle" type="text" value="${esc(s.popupTitle || '루미큐브 온라인 대회')}" placeholder="예: 제1회 루미큐브 클럽 온라인 대회" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white font-bold outline-none focus:border-amber-400" />
            </div>
            <div class="md:col-span-5">
              <label class="text-[11px] font-bold text-blue-200">대회 시작 일시 (설정 시각 자동 시작)</label>
              <div class="flex items-center gap-1.5 mt-1">
                <input id="aNoticeDateDay" type="date" value="${esc(schedDay)}" class="flex-1 min-w-[135px] px-2.5 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white font-bold text-xs outline-none focus:border-amber-400 cursor-pointer" />
                <select id="aNoticeDateHour" class="w-[72px] shrink-0 px-2 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white font-bold text-xs outline-none focus:border-amber-400 cursor-pointer">${hourOpts}</select>
                <select id="aNoticeDateMin" class="w-[72px] shrink-0 px-2 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white font-bold text-xs outline-none focus:border-amber-400 cursor-pointer">${minOpts}</select>
              </div>
              <div class="text-[10px] text-sky-300/80 mt-1">${s.scheduledAt ? `⏰ 예약됨: ${esc(s.popupDate || s.scheduledAt)}` : '날짜 칸을 클릭해 달력에서 일자를 선택하세요'}</div>
            </div>
            <div class="md:col-span-3">
              <label class="text-[11px] font-bold text-blue-200">참가인원 안내 (비워두면 정원 자동 표시)</label>
              <input id="aNoticeCapacity" type="text" value="${esc(s.noticeCapacity || '')}" placeholder="예: 선착순 ${s.maxParticipants || 32}명" class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white font-bold outline-none focus:border-amber-400" />
            </div>
          </div>
          <div>
            <label class="text-[11px] font-bold text-blue-200">대회 내용 / 안내사항</label>
            <textarea id="aNoticeContent" rows="4" placeholder="대회 진행 방식, 상품, 주의사항 등을 입력해 주세요..." class="w-full mt-1 px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white text-xs leading-relaxed outline-none focus:border-amber-400">${esc(s.popupContent || '')}</textarea>
          </div>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <!-- 수동 추가 & 신청자 관리 -->
          <div class="p-4 rounded-2xl bg-[#0b2047] border border-blue-400/35 space-y-3">
            <div class="font-black text-sm text-amber-300">👥 대회 참가자 관리 (확정 ${accepted.length} / 보류 ${held.length}${pending.length > 0 ? ` / 대기 ${pending.length}` : ''})</div>
            <div class="flex gap-2">
              <select id="aManualMemberSelect" class="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white font-bold text-xs outline-none focus:border-amber-400 cursor-pointer">
                <option value="">-- 가입 회원 중 추가할 참가자 선택 --</option>
                ${(() => {
                  const appliedIds = new Set(apps.filter((a) => !a.isAI && a.memberId).map((a) => a.memberId));
                  const appliedNicks = new Set(apps.filter((a) => !a.isAI).map((a) => String(a.name || '').trim().toLowerCase()));
                  const avail = membersData
                    .filter((m) =>
                      !m.isAI &&
                      !String(m.id || '').startsWith('ai_') &&
                      !appliedIds.has(m.id) &&
                      !appliedNicks.has(String(m.nickname || '').trim().toLowerCase())
                    )
                    .sort((a, b) => String(a.nickname || '').localeCompare(String(b.nickname || ''), 'ko'));
                  return avail.map((m) => {
                    const extras = [m.realName, m.phone ? fmtPhone(m.phone) : ''].filter(Boolean).join(' · ');
                    return `<option value="${esc(m.id)}">${esc(m.nickname)}${extras ? ` (${esc(extras)})` : ''}</option>`;
                  }).join('');
                })()}
              </select>
              <button id="btnAAddManual" class="px-4 py-2 rounded-xl bg-sky-400 hover:bg-sky-300 text-slate-950 font-black shrink-0">추가</button>
            </div>
            <div class="space-y-1.5 max-h-64 overflow-y-auto pr-1">
              ${(() => {
                const findMem = (a) => {
                  if (a.isAI) return null;
                  const low = String(a.name || '').trim().toLowerCase();
                  return membersData.find((m) =>
                    (a.memberId && m.id === a.memberId) ||
                    String(m.nickname || '').trim().toLowerCase() === low
                  ) || null;
                };
                const renderRow = (a, kind) => {
                  const mem = findMem(a);
                  const rName = (a.realName || mem?.realName || '').trim();
                  const rPhone = a.phone || mem?.phone || '';
                  if (kind === 'pending') {
                    return `
                      <div class="flex items-center justify-between p-2 rounded-xl bg-amber-500/10 border border-amber-400/35">
                        <div><b class="text-white">${esc(a.name)}</b> <span class="text-amber-300">[대기]</span>${rName ? ` <span class="text-sky-200 font-bold">${esc(rName)}</span>` : ''} <span class="text-blue-200/70">${esc(fmtPhone(rPhone))}</span></div>
                        <div class="flex gap-1">
                          <button data-approve="${a.id}" class="btn-a-approve px-2 py-1 rounded bg-emerald-400 text-slate-950 font-black">승인</button>
                          <button data-delapp="${a.id}" class="btn-a-delapp px-2 py-1 rounded bg-rose-600 text-white font-bold">삭제</button>
                        </div>
                      </div>
                    `;
                  }
                  if (kind === 'hold') {
                    return `
                      <div class="flex items-center justify-between p-2 rounded-xl bg-slate-800/75 border border-amber-400/45">
                        <div><b class="text-slate-200">${esc(a.name)}</b> <span class="text-amber-300 font-bold">[보류]</span>${rName ? ` <span class="text-sky-200/85 font-bold">${esc(rName)}</span>` : ''} <span class="text-blue-200/60">${esc(fmtPhone(rPhone))}</span></div>
                        <div class="flex gap-1 shrink-0">
                          <button data-hold="${a.id}" class="btn-a-hold px-2 py-1 rounded bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black">복귀</button>
                          <button data-delapp="${a.id}" class="btn-a-delapp px-2 py-1 rounded bg-rose-900/80 text-rose-100 font-bold">삭제</button>
                        </div>
                      </div>
                    `;
                  }
                  return `
                    <div class="flex items-center justify-between p-2 rounded-xl bg-slate-950/60 border border-emerald-500/30">
                      <div><b class="text-white">${esc(a.name)}</b> <span class="text-emerald-300">[확정]</span>${rName ? ` <span class="text-sky-200 font-bold">${esc(rName)}</span>` : ''} <span class="text-blue-200/70">${esc(fmtPhone(rPhone))}</span></div>
                      <div class="flex gap-1 shrink-0">
                        ${!a.isAI ? `<button data-hold="${a.id}" class="btn-a-hold px-2 py-1 rounded bg-amber-400/25 hover:bg-amber-400/40 border border-amber-400/60 text-amber-200 font-bold">보류</button>` : ''}
                        <button data-delapp="${a.id}" class="btn-a-delapp px-2 py-1 rounded bg-rose-900/80 text-rose-100 font-bold">삭제</button>
                      </div>
                    </div>
                  `;
                };
                return pending.map((a) => renderRow(a, 'pending')).join('')
                  + held.map((a) => renderRow(a, 'hold')).join('')
                  + accepted.map((a) => renderRow(a, 'accepted')).join('');
              })()}
            </div>
          </div>

          <!-- 대진 추첨 & 설정 -->
          <div class="p-4 rounded-2xl bg-[#0b2047] border border-blue-400/35 space-y-3">
            <div class="font-black text-sm text-amber-300">🎲 대진 추첨 & 게임방 자동 생성</div>
            <div class="grid grid-cols-3 gap-2">
              <button data-draw="1" class="btn-a-draw py-2.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black">1R 추첨</button>
              <button data-draw="2" ${r1AllDone ? '' : 'disabled'} title="${r1AllDone ? '2라운드 조추첨 실행' : '1라운드 모든 경기 종료 후 활성화됩니다'}" class="btn-a-draw py-2.5 rounded-xl font-black transition ${r1AllDone ? 'bg-amber-400 hover:bg-amber-300 text-slate-950' : 'bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed'}">2R 중복방지</button>
              <button data-draw="3" ${r2AllDone ? '' : 'disabled'} title="${r2AllDone ? '결승전 조추첨 실행' : '2라운드 모든 경기 종료 후 활성화됩니다'}" class="btn-a-draw py-2.5 rounded-xl font-black transition ${r2AllDone ? 'bg-sky-400 hover:bg-sky-300 text-slate-950' : 'bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed'}">결승 TOP4</button>
            </div>
            <div class="text-[10px] text-blue-200/75">
              ${!r1AllDone ? 'ℹ️ 1라운드 모든 경기가 종료되면 2라운드 조추첨이 열립니다.' : (!r2AllDone ? '✅ 1라운드 완료! 2라운드 조추첨 가능 (2R 종료 후 결승 추첨 활성화)' : '🏆 2라운드 완료! 결승전 TOP4 조추첨이 가능합니다.')}
            </div>
            <div class="grid grid-cols-4 gap-2 pt-2">
              <div><label class="text-[10px] text-blue-200">정원</label><input id="aMaxP" type="number" value="${s.maxParticipants || 32}" class="w-full mt-0.5 px-2 py-1.5 rounded bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
              <div><label class="text-[10px] text-blue-200">1R 세트</label><input id="aR1" type="number" value="${s.round1Games || 4}" class="w-full mt-0.5 px-2 py-1.5 rounded bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
              <div><label class="text-[10px] text-blue-200">2R 세트</label><input id="aR2" type="number" value="${s.round2Games || 4}" class="w-full mt-0.5 px-2 py-1.5 rounded bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
              <div><label class="text-[10px] text-blue-200">결승 세트</label><input id="aFin" type="number" value="${s.finalGames || 1}" class="w-full mt-0.5 px-2 py-1.5 rounded bg-slate-950/80 border border-blue-500/40 text-white font-bold" /></div>
            </div>
            <button id="btnASaveTSettings" class="w-full py-2 rounded-xl bg-sky-500 text-slate-950 font-black">대회 설정 저장</button>
            <div class="grid grid-cols-2 gap-2 pt-2 border-t border-blue-500/25">
              <button id="btnAResetMatches" class="py-2 rounded-xl bg-rose-900/70 text-rose-100 font-bold">대진 초기화</button>
              <button id="btnAResetAll" class="py-2 rounded-xl bg-rose-600 text-white font-black">대회 전체초기화</button>
            </div>
          </div>
        </div>

        <!-- 관리자용 실시간 대회 순위표 -->
        <div class="p-4 rounded-2xl bg-[#0b2047] border border-amber-400/40 space-y-3">
          <div class="font-black text-sm text-amber-300">🏅 대회 순위표</div>
          <div class="grid grid-cols-1 ${hasAdminFinals ? 'lg:grid-cols-2' : ''} gap-3">
            ${hasAdminFinals ? renderAdminRankCard('🏆 결승전 최종 순위', adminFinalRankings, 'border-amber-400/55') : ''}
            ${renderAdminRankCard('📊 예선 종합 순위 (1~2라운드)', adminPrelimRankings, 'border-blue-500/35')}
          </div>
        </div>

        <!-- 토너먼트 명예의 전당 관리 (삭제 가능) -->
        ${(() => {
          const hofItems = (historyData || [])
            .filter((h) => h && h.type === 'hall_of_fame' && h.championName)
            .sort((a, b) => new Date(b.playedAt || b.savedAt || b.createdAt || 0) - new Date(a.playedAt || a.savedAt || a.createdAt || 0));
          return `
            <div class="p-4 rounded-2xl bg-[#0b2047] border border-amber-400/45 space-y-2.5">
              <div class="flex items-center justify-between gap-2">
                <div class="font-black text-sm text-amber-300">🏛️ 대회 명예의 전당 관리 (${hofItems.length}건)</div>
                <span class="text-[11px] text-blue-200/70">삭제 시 사용자 명예의 전당에서도 즉시 제거됩니다.</span>
              </div>
              ${hofItems.length === 0
                ? '<div class="p-4 text-center text-xs text-blue-200/60 rounded-xl bg-slate-950/50 border border-blue-500/20">등재된 명예의 전당 기록이 없습니다.</div>'
                : `<div class="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                    ${hofItems.map((h) => {
                      const d = h.playedAt || h.savedAt || h.createdAt;
                      const dateStr = d && !Number.isNaN(new Date(d).getTime())
                        ? new Date(d).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
                        : '-';
                      const scoreSign = Number(h.championScore || 0) > 0 ? `+${h.championScore}` : `${Number(h.championScore || 0)}`;
                      const opps = Array.isArray(h.finalists) ? h.finalists.slice(1).map((f) => f.name).join(', ') : '';
                      return `
                        <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/65 border border-amber-400/30">
                          <div class="min-w-0">
                            <div class="text-xs font-bold text-white truncate">👑 <span class="text-amber-300">${esc(h.championName)}</span> <span class="text-emerald-300">(${Number(h.championWins || 0)}승 · ${scoreSign}점)</span> · <span class="text-sky-200">${esc(h.title || '루미큐브 온라인 토너먼트')}</span></div>
                            <div class="text-[10px] text-blue-200/70 truncate mt-0.5">${dateStr}${opps ? ` · 결승 상대: ${esc(opps)}` : ''}</div>
                          </div>
                          <button type="button" data-del-hof="${esc(h.id)}" data-hof-champ="${esc(h.championName)}" class="btn-del-hof px-2.5 py-1.5 rounded-lg bg-rose-900/80 hover:bg-rose-700 text-rose-100 font-bold text-[11px] shrink-0">삭제</button>
                        </div>
                      `;
                    }).join('')}
                  </div>`
              }
            </div>
          `;
        })()}

        ${matches.length > 0 ? `
          <div class="p-4 rounded-2xl bg-[#0b2047] border border-blue-400/35 space-y-3">
            <div class="font-black text-sm text-emerald-300">✏️ 테이블별 결과 및 스코어 수동 수정</div>
            <div class="grid grid-cols-1 xl:grid-cols-2 gap-4">
              ${matches.map((m) => {
                const totalSets = Number(m.targetGames) || (m.round === 1 ? (s.round1Games || 4) : m.round === 2 ? (s.round2Games || 4) : (s.finalGames || 1));
                const setTotals = Array(totalSets).fill(0);
                const setHasVal = Array(totalSets).fill(false);
                let tableWinsTotal = 0;
                let tableGrandTotal = 0;

                const playerRowsHtml = (m.players || []).map((p) => {
                  const r = m.results?.[p.id] || {};
                  const rawSetArr = Array.isArray(r.setScores) ? r.setScores : [];
                  const setVals = Array.from({ length: totalSets }, (_, idx) => {
                    if (rawSetArr[idx] !== undefined && rawSetArr[idx] !== null && rawSetArr[idx] !== '') {
                      return Number(rawSetArr[idx]);
                    }
                    if (rawSetArr.length === 0 && idx === 0 && typeof r.score === 'number' && Number(m.setsPlayed || 0) >= 1) {
                      return Number(r.score);
                    }
                    return null;
                  });

                  const hasNumeric = setVals.some((v) => typeof v === 'number' && !Number.isNaN(v));
                  const rowSum = hasNumeric
                    ? setVals.reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0)
                    : (typeof r.score === 'number' ? r.score : 0);
                  const winsVal = r.wins !== undefined && r.wins !== '' ? Number(r.wins) : 0;

                  setVals.forEach((v, idx) => {
                    if (typeof v === 'number' && !Number.isNaN(v)) {
                      setTotals[idx] += v;
                      setHasVal[idx] = true;
                    }
                  });
                  tableWinsTotal += winsVal;
                  tableGrandTotal += rowSum;

                  const sumCls = rowSum > 0 ? 'text-emerald-300' : rowSum < 0 ? 'text-rose-300' : 'text-slate-300';
                  const sumText = rowSum > 0 ? `+${rowSum}` : String(rowSum);

                  return `
                    <tr class="border-b border-blue-900/50" data-player-row="${m.id}:${p.id}">
                      <td class="py-1.5 pr-2 font-bold text-white whitespace-nowrap max-w-[100px] truncate" title="${esc(p.name)}">
                        ${p.isAI ? '<span class="text-blue-300/80">🤖</span> ' : ''}${esc(p.name)}
                      </td>
                      ${setVals.map((v, idx) => `
                        <td class="p-1 text-center">
                          <input type="number" data-em="${m.id}" data-ep="${p.id}" data-eset="${idx}" value="${v !== null ? v : ''}" placeholder="-" class="w-full min-w-[46px] px-1 py-1 rounded bg-slate-900 border border-blue-500/35 text-center text-white font-bold tabular-nums focus:border-amber-400 outline-none" />
                        </td>
                      `).join('')}
                      <td class="p-1 text-center">
                        <input type="number" data-em="${m.id}" data-ep="${p.id}" data-ef="wins" value="${winsVal}" placeholder="0" class="w-12 px-1 py-1 rounded bg-slate-900 border border-amber-400/40 text-center text-amber-200 font-black tabular-nums focus:border-amber-400 outline-none" />
                      </td>
                      <td class="py-1.5 pl-2 text-right font-black tabular-nums whitespace-nowrap ${sumCls}" data-row-sum="${m.id}:${p.id}">
                        ${sumText}
                      </td>
                    </tr>
                  `;
                }).join('');

                return `
                  <div class="p-3.5 rounded-xl bg-slate-950/65 border border-blue-500/35 space-y-2.5" data-match-card="${m.id}" data-total-sets="${totalSets}">
                    <div class="flex items-center justify-between gap-2 font-black text-amber-300">
                      <span>${m.round === 3 ? '🏆 결승전' : `${m.round} 라운드`} ${m.tableNumber}번 테이블 <span class="text-[11px] font-bold text-sky-300">(총 ${totalSets}세트)</span></span>
                      <span class="px-2 py-0.5 rounded bg-blue-950/90 border border-amber-400/35 text-[11px]">방 ${esc(m.roomCode || '-')}</span>
                    </div>
                    <div class="overflow-x-auto">
                      <table class="w-full text-[11px] border-collapse">
                        <thead>
                          <tr class="border-b border-blue-500/30 text-blue-200/85">
                            <th class="py-1.5 pr-2 text-left font-bold whitespace-nowrap">참가자</th>
                            ${Array.from({ length: totalSets }, (_, idx) => `<th class="p-1 text-center font-bold whitespace-nowrap">${idx + 1}세트</th>`).join('')}
                            <th class="p-1 text-center font-bold text-amber-200 whitespace-nowrap">승</th>
                            <th class="py-1.5 pl-2 text-right font-black text-emerald-200 whitespace-nowrap">합계</th>
                          </tr>
                        </thead>
                        <tbody>
                          ${playerRowsHtml}
                        </tbody>
                        <tfoot>
                          <tr class="bg-blue-950/50 text-[10px] text-blue-200/80 font-bold">
                            <td class="py-1.5 pr-2 pl-1">테이블 합계</td>
                            ${Array.from({ length: totalSets }, (_, idx) => `
                              <td class="p-1 text-center tabular-nums" data-col-sum="${m.id}:${idx}">${setHasVal[idx] ? setTotals[idx] : '-'}</td>
                            `).join('')}
                            <td class="p-1 text-center text-amber-200 tabular-nums" data-wins-sum="${m.id}">${tableWinsTotal}</td>
                            <td class="py-1.5 pl-2 pr-1 text-right font-black tabular-nums" data-grand-sum="${m.id}">${tableGrandTotal}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                    <button data-savem="${m.id}" class="btn-a-savem w-full py-2 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black transition">저장</button>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        ` : ''}
      </div>
    `;

    document.getElementById('btnACopyTLink')?.addEventListener('click', async () => {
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
        showToast(`🔗 참가 링크 복사 완료! (${shareUrl})`);
      } catch (_e) {
        window.prompt('대회 참가 링크를 복사하세요:', shareUrl);
      }
    });

    area.querySelectorAll('[data-inst-toggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-inst-toggle');
        if (!id) return;
        if (expandedInstantMatchIds.has(id)) expandedInstantMatchIds.delete(id);
        else expandedInstantMatchIds.add(id);
        renderTab();
      });
    });

    document.getElementById('btnAInstantStart')?.addEventListener('click', async () => {
      if (!confirm('현재 대화방 접속자 기준으로 토너먼트를 바로 시작하시겠습니까?')) return;
      try {
        const res = await api('/api/tournament/admin/instant/start', { method: 'POST' });
        showToast(res.message || '토너먼트가 시작되었습니다!');
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('btnAInstantReset')?.addEventListener('click', async () => {
      if (!confirm('진행 중인 토너먼트와 게임방을 초기화하시겠습니까?')) return;
      try {
        await api('/api/tournament/admin/instant/reset', { method: 'POST' });
        showToast('토너먼트가 초기화되었습니다.');
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('btnAToggleTournament')?.addEventListener('click', async () => {
      try {
        await api('/api/tournament/admin/settings', { method: 'PUT', body: JSON.stringify({ tournamentActive: !s.tournamentActive }) });
        showToast(!s.tournamentActive ? '대회가 활성화되었습니다.' : '대회가 비활성화되었습니다.');
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    });

    document.getElementById('btnAAddManual')?.addEventListener('click', async () => {
      const memberId = (document.getElementById('aManualMemberSelect')?.value || '').trim();
      if (!memberId) return showToast('추가할 회원을 선택하세요.', true);
      const mem = membersData.find((m) => m.id === memberId);
      if (!mem) return showToast('선택한 회원 정보를 찾을 수 없습니다.', true);
      try {
        const res = await api('/api/tournament/admin/applications/manual', {
          method: 'POST',
          body: JSON.stringify({
            name: mem.nickname,
            realName: mem.realName || '',
            phone: mem.phone || '',
          }),
        });
        showToast(res.message);
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    });

    const dateInput = document.getElementById('aNoticeDateDay');
    if (dateInput) {
      dateInput.addEventListener('click', () => {
        if (typeof dateInput.showPicker === 'function') {
          try { dateInput.showPicker(); } catch (_) {}
        }
      });
    }

    area.querySelectorAll('.btn-a-approve').forEach((b) => b.addEventListener('click', async () => {
      try { await api(`/api/tournament/admin/applications/${b.dataset.approve}/approve`, { method: 'POST' }); showToast('승인 완료'); loadAllData(); }
      catch (err) { showToast(err.message, true); }
    }));

    area.querySelectorAll('.btn-a-hold').forEach((b) => b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/tournament/admin/applications/${b.dataset.hold}/hold`, { method: 'POST' });
        showToast(res.message || '상태가 변경되었습니다.');
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    }));

    area.querySelectorAll('.btn-a-delapp').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('삭제하시겠습니까?')) return;
      try { await api(`/api/tournament/admin/applications/${b.dataset.delapp}`, { method: 'DELETE' }); showToast('삭제 완료'); loadAllData(); }
      catch (err) { showToast(err.message, true); }
    }));

    area.querySelectorAll('.btn-a-draw').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm(`${b.dataset.draw === '3' ? '결승전' : `${b.dataset.draw}라운드`} 대진을 추첨하시겠습니까?`)) return;
      try { const res = await api(`/api/tournament/admin/draw/${b.dataset.draw}`, { method: 'POST' }); showToast(res.message); loadAllData(); }
      catch (err) { showToast(err.message, true); }
    }));

    area.querySelectorAll('.btn-del-hof').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm(`[${b.dataset.hofChamp}]님의 명예의 전당 기록을 삭제하시겠습니까?`)) return;
      try {
        await api(`/api/tournament/admin/history/${b.dataset.delHof}`, { method: 'DELETE' });
        showToast('명예의 전당 기록이 삭제되었습니다.');
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    }));

    const saveTournamentSettingsAndNotice = async (msg = '대회 설정 및 공지 저장 완료!') => {
      try {
        const dayVal = (document.getElementById('aNoticeDateDay')?.value || '').trim();
        const hourVal = (document.getElementById('aNoticeDateHour')?.value || '20').padStart(2, '0');
        const minVal = (document.getElementById('aNoticeDateMin')?.value || '00').padStart(2, '0');
        let scheduledAt = null;
        let popupDate = '';
        if (dayVal) {
          scheduledAt = `${dayVal}T${hourVal}:${minVal}:00+09:00`;
          const parsed = new Date(scheduledAt);
          if (!Number.isNaN(parsed.getTime())) {
            const dows = ['일', '월', '화', '수', '목', '금', '토'];
            const kst = new Date(parsed.getTime() + 9 * 60 * 60 * 1000);
            const y = kst.getUTCFullYear();
            const mo = String(kst.getUTCMonth() + 1).padStart(2, '0');
            const da = String(kst.getUTCDate()).padStart(2, '0');
            const dow = dows[kst.getUTCDay()];
            popupDate = `${y}.${mo}.${da}(${dow}) ${hourVal}:${minVal}`;
          }
        }

        await api('/api/tournament/admin/settings', {
          method: 'PUT',
          body: JSON.stringify({
            maxParticipants: parseInt(document.getElementById('aMaxP')?.value, 10) || 32,
            round1Games: parseInt(document.getElementById('aR1')?.value, 10) || 4,
            round2Games: parseInt(document.getElementById('aR2')?.value, 10) || 4,
            finalGames: parseInt(document.getElementById('aFin')?.value, 10) || 1,
            popupTitle: (document.getElementById('aNoticeTitle')?.value || '').trim(),
            popupDate,
            scheduledAt,
            noticeCapacity: (document.getElementById('aNoticeCapacity')?.value || '').trim(),
            popupContent: (document.getElementById('aNoticeContent')?.value || '').trim(),
            showPopup: Boolean(document.getElementById('aNoticeShowPopup')?.checked),
          }),
        });
        showToast(msg);
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    };

    document.getElementById('btnASaveTNotice')?.addEventListener('click', () => saveTournamentSettingsAndNotice('토너먼트 공지가 저장되었습니다!'));
    document.getElementById('btnASaveTSettings')?.addEventListener('click', () => saveTournamentSettingsAndNotice('토너먼트 설정 저장 완료!'));

    document.getElementById('btnAResetMatches')?.addEventListener('click', async () => {
      if (!confirm('대진표를 모두 초기화하시겠습니까?')) return;
      try { await api('/api/tournament/admin/reset/matches', { method: 'POST' }); showToast('대진표 초기화 완료'); loadAllData(); }
      catch (err) { showToast(err.message, true); }
    });
    document.getElementById('btnAResetAll')?.addEventListener('click', async () => {
      if (!confirm('대회 신청자와 대진표를 모두 삭제하시겠습니까?')) return;
      try { await api('/api/tournament/admin/reset/all', { method: 'POST' }); showToast('대회 전체 초기화 완료'); loadAllData(); }
      catch (err) { showToast(err.message, true); }
    });

    const recalcMatchTableTotals = (mid, autoCalcWins = false) => {
      const card = area.querySelector(`[data-match-card="${mid}"]`);
      if (!card) return;
      const totalSets = parseInt(card.dataset.totalSets, 10) || 4;
      const colSums = Array(totalSets).fill(0);
      const colHas = Array(totalSets).fill(false);
      let grandSum = 0;

      const pIds = Array.from(card.querySelectorAll('[data-player-row]')).map((tr) => tr.dataset.playerRow.split(':')[1]);
      const valMatrix = {};
      pIds.forEach((pid) => {
        valMatrix[pid] = [];
        let pSum = 0;
        for (let idx = 0; idx < totalSets; idx++) {
          const inp = card.querySelector(`input[data-ep="${pid}"][data-eset="${idx}"]`);
          const raw = inp ? inp.value.trim() : '';
          if (raw !== '' && !Number.isNaN(parseInt(raw, 10))) {
            const num = parseInt(raw, 10);
            valMatrix[pid][idx] = num;
            pSum += num;
            colSums[idx] += num;
            colHas[idx] = true;
          } else {
            valMatrix[pid][idx] = null;
          }
        }
        grandSum += pSum;
        const sumEl = card.querySelector(`[data-row-sum="${mid}:${pid}"]`);
        if (sumEl) {
          sumEl.textContent = pSum > 0 ? `+${pSum}` : String(pSum);
          sumEl.className = `py-1.5 pl-2 text-right font-black tabular-nums whitespace-nowrap ${
            pSum > 0 ? 'text-emerald-300' : pSum < 0 ? 'text-rose-300' : 'text-slate-300'
          }`;
        }
      });

      if (autoCalcWins) {
        const winCounts = {};
        pIds.forEach((pid) => { winCounts[pid] = 0; });
        for (let idx = 0; idx < totalSets; idx++) {
          if (!colHas[idx]) continue;
          let bestVal = -Infinity;
          let bestPids = [];
          pIds.forEach((pid) => {
            const v = valMatrix[pid][idx];
            if (typeof v === 'number') {
              if (v > bestVal) { bestVal = v; bestPids = [pid]; }
              else if (v === bestVal) { bestPids.push(pid); }
            }
          });
          if (bestPids.length === 1 && bestVal > 0) {
            winCounts[bestPids[0]] += 1;
          }
        }
        pIds.forEach((pid) => {
          const wInp = card.querySelector(`input[data-ep="${pid}"][data-ef="wins"]`);
          if (wInp) wInp.value = String(winCounts[pid]);
        });
      }

      let winsTotal = 0;
      pIds.forEach((pid) => {
        const wInp = card.querySelector(`input[data-ep="${pid}"][data-ef="wins"]`);
        winsTotal += parseInt(wInp?.value, 10) || 0;
      });

      for (let idx = 0; idx < totalSets; idx++) {
        const colEl = card.querySelector(`[data-col-sum="${mid}:${idx}"]`);
        if (colEl) colEl.textContent = colHas[idx] ? String(colSums[idx]) : '-';
      }
      const wSumEl = card.querySelector(`[data-wins-sum="${mid}"]`);
      if (wSumEl) wSumEl.textContent = String(winsTotal);
      const gSumEl = card.querySelector(`[data-grand-sum="${mid}"]`);
      if (gSumEl) gSumEl.textContent = String(grandSum);
    };

    area.querySelectorAll('input[data-eset]').forEach((inp) => {
      inp.addEventListener('input', () => recalcMatchTableTotals(inp.dataset.em, true));
    });
    area.querySelectorAll('input[data-ef="wins"]').forEach((inp) => {
      inp.addEventListener('input', () => recalcMatchTableTotals(inp.dataset.em, false));
    });

    area.querySelectorAll('.btn-a-savem').forEach((b) => b.addEventListener('click', async () => {
      const mid = b.dataset.savem;
      const card = area.querySelector(`[data-match-card="${mid}"]`);
      const totalSets = parseInt(card?.dataset.totalSets, 10) || 4;
      const scores = {};
      area.querySelectorAll(`input[data-em="${mid}"]`).forEach((inp) => {
        const pid = inp.dataset.ep;
        if (!scores[pid]) scores[pid] = { setScores: Array(totalSets).fill('') };
        if (inp.dataset.eset !== undefined) {
          scores[pid].setScores[parseInt(inp.dataset.eset, 10)] = inp.value.trim();
        } else if (inp.dataset.ef) {
          scores[pid][inp.dataset.ef] = inp.value.trim();
        }
      });
      try { await api(`/api/tournament/admin/matches/${mid}/scores`, { method: 'PUT', body: JSON.stringify({ scores }) }); showToast('스코어 저장 완료'); loadAllData(); }
      catch (err) { showToast(err.message, true); }
    }));
  }

  // ==================== TAB 3: 4연승 챌린지 당첨자 ====================
  function renderChallengeTab(area) {
    area.innerHTML = `
      <div class="space-y-4">
        <!-- 수동 당첨자 추가 폼 -->
        <div class="p-4 rounded-2xl bg-[#0b2047] border border-emerald-400/45 space-y-2.5">
          <div class="font-black text-xs sm:text-sm text-emerald-300">➕ 4연승 챌린지 당첨자 수동 추가</div>
          <div class="grid grid-cols-1 sm:grid-cols-5 gap-2">
            <input id="newWinName" type="text" maxlength="20" placeholder="당첨자 닉네임 (필수)" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white text-xs font-bold outline-none focus:border-emerald-400" />
            <input id="newWinPhone" type="tel" maxlength="11" placeholder="휴대폰 11자리 (선택)" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-white text-xs font-bold outline-none focus:border-emerald-400" />
            <input id="newWinReward" type="text" value="스타벅스 커피 기프티콘" placeholder="사은품명" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-emerald-200 text-xs font-bold outline-none focus:border-emerald-400" />
            <select id="newWinRewarded" class="px-3 py-2 rounded-xl bg-slate-950/80 border border-blue-500/40 text-amber-200 text-xs font-bold outline-none">
              <option value="0">⏳ 미지급</option>
              <option value="1">✅ 지급완료</option>
            </select>
            <button id="btnAddManualWinner" type="button" class="px-3 py-2 rounded-xl bg-emerald-400 hover:bg-emerald-300 text-slate-950 text-xs font-black shadow transition">당첨자 추가</button>
          </div>
        </div>

        <div class="rounded-2xl bg-[#0b2047] border border-emerald-400/40 overflow-x-auto">
          <div class="px-4 py-3 bg-emerald-950/60 border-b border-emerald-400/30 flex items-center justify-between">
            <span class="font-black text-sm text-emerald-300">☕ 스타벅스 4연승 챌린지 당첨자 명단 (${challengeWinners.length}건)</span>
            <span class="text-[11px] text-emerald-100/80">통보 수신번호: 010-6526-9788</span>
          </div>
          <table class="w-full text-xs text-left border-collapse">
            <thead>
              <tr class="bg-slate-950/70 text-blue-200 border-b border-blue-500/30">
                <th class="p-3">달성일시</th>
                <th class="p-3">닉네임</th>
                <th class="p-3">당첨자 휴대폰</th>
                <th class="p-3">사은품</th>
                <th class="p-3 text-center">지급 상태</th>
                <th class="p-3 text-right">관리</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-blue-900/50">
              ${challengeWinners.length === 0
                ? '<tr><td colspan="6" class="p-8 text-center text-blue-200/60">아직 4연승 당첨자가 없습니다.</td></tr>'
                : challengeWinners.map((w) => `
                  <tr class="hover:bg-blue-950/40">
                    <td class="p-3 text-blue-200">${w.createdAt ? new Date(w.createdAt).toLocaleString('ko-KR') : '-'}</td>
                    <td class="p-3 font-black text-white">${esc(w.playerName)}</td>
                    <td class="p-3 font-black text-amber-300 font-mono">${esc(fmtPhone(w.phone))}</td>
                    <td class="p-3 text-emerald-200">${esc(w.reward || '스타벅스 커피')}</td>
                    <td class="p-3 text-center">
                      <button data-toggle-reward="${w.id}" data-cur="${w.rewarded ? '1' : '0'}" class="btn-c-reward px-2.5 py-1 rounded-full font-black text-[11px] ${
                        w.rewarded ? 'bg-emerald-400 text-slate-950' : 'bg-amber-500/25 border border-amber-400 text-amber-200'
                      }">${w.rewarded ? '✅ 지급완료' : '⏳ 미지급'}</button>
                    </td>
                    <td class="p-3 text-right">
                      <button data-del-winner="${w.id}" class="btn-c-del px-2.5 py-1 rounded-lg bg-rose-900/80 hover:bg-rose-700 text-rose-100 font-bold">삭제</button>
                    </td>
                  </tr>
                `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('btnAddManualWinner')?.addEventListener('click', async () => {
      const playerName = (document.getElementById('newWinName')?.value || '').trim();
      const phone = (document.getElementById('newWinPhone')?.value || '').replace(/[^0-9]/g, '');
      const reward = (document.getElementById('newWinReward')?.value || '').trim();
      const rewarded = document.getElementById('newWinRewarded')?.value === '1';
      if (!playerName) return showToast('당첨자 닉네임을 입력해 주세요.', true);
      try {
        const res = await api('/api/admin/challenge/winners', {
          method: 'POST',
          body: JSON.stringify({ playerName, phone, reward, rewarded }),
        });
        showToast(res.message || '당첨자가 추가되었습니다!');
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    });

    area.querySelectorAll('.btn-c-reward').forEach((b) => b.addEventListener('click', async () => {
      const next = b.dataset.cur !== '1';
      try {
        await api(`/api/admin/challenge/winners/${b.dataset.toggleReward}`, { method: 'PUT', body: JSON.stringify({ rewarded: next }) });
        showToast(next ? '지급완료 처리되었습니다.' : '미지급으로 변경되었습니다.');
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    }));

    area.querySelectorAll('.btn-c-del').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('당첨자 기록을 삭제하시겠습니까?')) return;
      try {
        await api(`/api/admin/challenge/winners/${b.dataset.delWinner}`, { method: 'DELETE' });
        showToast('삭제되었습니다.');
        loadAllData();
      } catch (err) { showToast(err.message, true); }
    }));
  }

  let editingAdminBoardId = null;
  function renderBoardTab(area) {
    area.innerHTML = `
      <div class="p-4 rounded-2xl bg-[#0b2047] border border-sky-400/40 space-y-3">
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <div class="font-black text-sm text-sky-300">📋 로비 자유 게시판 관리 (${boardPostsData.length}건)</div>
            <div class="text-[11px] text-blue-200/75 mt-0.5">누구나 작성한 게시글을 조회하고 관리자가 직접 수정·삭제할 수 있습니다.</div>
          </div>
        </div>
        ${boardPostsData.length === 0
          ? '<div class="py-10 text-center text-xs text-blue-200/70">등록된 게시글이 없습니다.</div>'
          : `<div class="space-y-2.5">${boardPostsData.map((p) => {
              const dt = p.createdAt ? new Date(p.createdAt).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
              const editedTag = p.updatedAt ? ' <span class="text-[10px] text-sky-300/75">(수정됨)</span>' : '';
              if (editingAdminBoardId === p.id) {
                return `
                  <div class="p-3 rounded-xl bg-slate-950/85 border-2 border-amber-400/60 space-y-2">
                    <input type="text" data-admin-board-title="${esc(p.id)}" maxlength="60" value="${esc(p.title)}" class="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-blue-500/45 text-white font-bold text-xs sm:text-sm outline-none focus:border-amber-400" />
                    <textarea data-admin-board-content="${esc(p.id)}" rows="3" maxlength="1000" class="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-blue-500/45 text-white text-xs leading-relaxed outline-none focus:border-amber-400">${esc(p.content)}</textarea>
                    <div class="flex justify-end gap-1.5">
                      <button type="button" data-admin-board-cancel="${esc(p.id)}" class="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-blue-200 font-bold text-[11px]">취소</button>
                      <button type="button" data-admin-board-save="${esc(p.id)}" class="px-3 py-1 rounded-lg bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-black text-[11px]">저장</button>
                    </div>
                  </div>
                `;
              }
              return `
                <div class="p-3 rounded-xl bg-slate-950/65 border border-blue-500/30 space-y-1.5">
                  <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0">
                      <div class="font-black text-xs sm:text-sm text-white break-words">${esc(p.title)}</div>
                      <div class="text-[11px] text-blue-200/75 mt-0.5">
                        ${p.isMember ? `👤 <b class="text-amber-300">${esc(p.authorName)}</b> (회원)` : `🚀 <b class="text-sky-200">${esc(p.authorName)}</b> (게스트)`}
                        ${dt ? ` · ${esc(dt)}${editedTag}` : ''}
                      </div>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <button type="button" data-admin-board-edit="${esc(p.id)}" class="px-2.5 py-1 rounded-lg bg-sky-600/85 hover:bg-sky-500 text-white font-bold text-[11px] transition">수정</button>
                      <button type="button" data-admin-board-del="${esc(p.id)}" class="px-2.5 py-1 rounded-lg bg-rose-600/85 hover:bg-rose-500 text-white font-bold text-[11px] transition">삭제</button>
                    </div>
                  </div>
                  <div class="text-xs text-blue-100/90 whitespace-pre-line break-words pt-1 border-t border-blue-500/20">${esc(p.content)}</div>
                </div>
              `;
            }).join('')}</div>`}
      </div>
    `;
    area.querySelectorAll('[data-admin-board-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingAdminBoardId = btn.getAttribute('data-admin-board-edit');
        renderBoardTab(area);
      });
    });
    area.querySelectorAll('[data-admin-board-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingAdminBoardId = null;
        renderBoardTab(area);
      });
    });
    area.querySelectorAll('[data-admin-board-save]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-admin-board-save');
        const title = (area.querySelector(`[data-admin-board-title="${id}"]`)?.value || '').trim();
        const content = (area.querySelector(`[data-admin-board-content="${id}"]`)?.value || '').trim();
        if (!title || !content) return showToast('제목과 내용을 모두 입력하세요.', true);
        try {
          await api(`/api/board/posts/${encodeURIComponent(id)}`, {
            method: 'PUT',
            body: JSON.stringify({ title, content }),
          });
          editingAdminBoardId = null;
          showToast('게시글이 수정되었습니다.');
          await loadAllData();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
    area.querySelectorAll('[data-admin-board-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-admin-board-del');
        if (!id || !confirm('이 게시글을 삭제하시겠습니까?')) return;
        try {
          await api(`/api/board/posts/${encodeURIComponent(id)}`, { method: 'DELETE' });
          if (editingAdminBoardId === id) editingAdminBoardId = null;
          showToast('게시글이 삭제되었습니다.');
          await loadAllData();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  }

  function renderTab() {
    updateTabStyles();
    const area = document.getElementById('adminContentArea');
    if (!area) return;
    if (activeTab === 'members') renderMembersTab(area);
    else if (activeTab === 'tournament') renderTournamentTab(area);
    else if (activeTab === 'challenge') renderChallengeTab(area);
    else if (activeTab === 'board') renderBoardTab(area);
  }

  async function tryEnterDashboard(pwd) {
    adminPwd = pwd;
    await api('/api/admin/verify', { method: 'POST', body: JSON.stringify({ password: pwd }) });
    sessionStorage.setItem('rummi_t_admin_pwd', pwd);
    document.getElementById('adminLoginView')?.classList.add('hidden');
    document.getElementById('adminDashboardView')?.classList.remove('hidden');
    document.getElementById('btnAdminLogout')?.classList.remove('hidden');
    await loadAllData();
  }

  document.getElementById('adminLoginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('adminLoginErr');
    if (errEl) errEl.classList.add('hidden');
    const pwd = document.getElementById('inputAdminPassword')?.value || '';
    try {
      await tryEnterDashboard(pwd);
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    }
  });

  document.getElementById('btnAdminLogout')?.addEventListener('click', () => {
    adminPwd = '';
    sessionStorage.removeItem('rummi_t_admin_pwd');
    document.getElementById('adminDashboardView')?.classList.add('hidden');
    document.getElementById('btnAdminLogout')?.classList.add('hidden');
    document.getElementById('adminLoginView')?.classList.remove('hidden');
  });

  document.getElementById('btnToggleDalnimHint')?.addEventListener('click', async () => {
    const next = !dalnimHintEnabled;
    try {
      const res = await api('/api/admin/hint-setting', {
        method: 'POST',
        body: JSON.stringify({ enabled: next }),
      });
      dalnimHintEnabled = Boolean(res.dalnimHintEnabled);
      renderDalnimHintToggleBtn();
      showToast(dalnimHintEnabled ? '🎯 달님 전용 힌트를 켰습니다 (ON).' : '🎯 달님 전용 힌트를 껐습니다 (OFF).');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('btnAdminRefresh')?.addEventListener('click', loadAllData);
  ['members', 'tournament', 'challenge'].forEach((t) => {
    document.getElementById(`aTab_${t}`)?.addEventListener('click', () => {
      activeTab = t;
      renderTab();
    });
  });

  document.getElementById('aTab_board')?.addEventListener('click', () => {
    activeTab = 'board';
    renderTab();
  });

  // 저장된 세션 자동 복구
  if (adminPwd) {
    tryEnterDashboard(adminPwd).catch(() => {
      adminPwd = '';
      sessionStorage.removeItem('rummi_t_admin_pwd');
    });
  }
})();
