'use strict';

const express = require('express');
const db = require('../services/firebase');
const authService = require('../services/authService');
const { TOURNAMENT_ADMIN_PASSWORD } = require('../config/constants');

const { COLLECTIONS } = db;

function createBoardRouter(io = null) {
  const router = express.Router();

  async function getRequestMember(req) {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) return null;
    return authService.getMemberFromToken(token);
  }

  function isAdminRequest(req) {
    const pwd = req.headers['x-admin-password'] || req.body?.adminPassword || '';
    return String(pwd) === String(TOURNAMENT_ADMIN_PASSWORD);
  }

  // 게시글 목록 조회 (최신순)
  router.get('/posts', async (req, res) => {
    try {
      const limit = Math.min(200, Math.max(10, parseInt(req.query.limit, 10) || 100));
      const docs = await db.listDocs(COLLECTIONS.BOARD_POSTS);
      const posts = docs
        .filter((d) => d && d.title)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
        .slice(0, limit)
        .map((p) => ({
          id: p.id,
          title: p.title,
          content: p.content || '',
          authorName: p.authorName || '익명',
          authorMemberId: p.authorMemberId || null,
          authorSessionId: p.authorSessionId || null,
          isMember: Boolean(p.isMember),
          createdAt: p.createdAt || null,
          updatedAt: p.updatedAt || null,
        }));
      res.json({ ok: true, posts });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 게시글 작성 (회원 / 게스트 모두 가능)
  router.post('/posts', async (req, res) => {
    try {
      const title = String(req.body?.title || '').trim().slice(0, 60);
      const content = String(req.body?.content || '').trim().slice(0, 1000);
      if (!title) {
        return res.status(400).json({ error: '제목을 입력해 주세요.' });
      }
      if (!content) {
        return res.status(400).json({ error: '내용을 입력해 주세요.' });
      }

      const member = await getRequestMember(req);
      const authorName = member
        ? member.nickname
        : (String(req.body?.authorName || '').trim().slice(0, 14) || '게스트');
      const authorSessionId = String(req.body?.sessionId || req.headers['x-session-id'] || '').trim() || null;

      const created = await db.createDoc(COLLECTIONS.BOARD_POSTS, {
        title,
        content,
        authorName,
        authorMemberId: member ? member.id : null,
        authorSessionId: member ? null : authorSessionId,
        isMember: Boolean(member),
      });

      if (io) {
        io.to('lobby').emit('board:updated');
      }

      res.status(201).json({ ok: true, post: created });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 게시글 수정 (작성자 본인 또는 관리자)
  router.put('/posts/:id', async (req, res) => {
    try {
      const post = await db.getDocById(COLLECTIONS.BOARD_POSTS, req.params.id);
      if (!post) {
        return res.status(404).json({ error: '존재하지 않는 게시글입니다.' });
      }

      const adminOk = isAdminRequest(req);
      let authorOk = false;

      if (!adminOk) {
        const member = await getRequestMember(req);
        const sid = String(req.headers['x-session-id'] || req.body?.sessionId || req.query?.sessionId || '').trim();
        if (post.authorMemberId) {
          authorOk = Boolean(member && member.id === post.authorMemberId);
        } else if (post.authorSessionId) {
          authorOk = Boolean(sid && sid === post.authorSessionId);
        }
      }

      if (!adminOk && !authorOk) {
        return res.status(403).json({ error: '작성자 본인 또는 관리자만 수정할 수 있습니다.' });
      }

      const title = String(req.body?.title || '').trim().slice(0, 60);
      const content = String(req.body?.content || '').trim().slice(0, 1000);
      if (!title) {
        return res.status(400).json({ error: '제목을 입력해 주세요.' });
      }
      if (!content) {
        return res.status(400).json({ error: '내용을 입력해 주세요.' });
      }

      const updated = await db.updateDocById(COLLECTIONS.BOARD_POSTS, req.params.id, {
        title,
        content,
        updatedAt: new Date().toISOString(),
      });
      if (io) {
        io.to('lobby').emit('board:updated');
      }
      res.json({ ok: true, post: updated });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 게시글 삭제 (작성자 본인 또는 관리자)
  router.delete('/posts/:id', async (req, res) => {
    try {
      const post = await db.getDocById(COLLECTIONS.BOARD_POSTS, req.params.id);
      if (!post) {
        return res.status(404).json({ error: '존재하지 않는 게시글입니다.' });
      }

      const adminOk = isAdminRequest(req);
      let authorOk = false;

      if (!adminOk) {
        const member = await getRequestMember(req);
        const sid = String(req.headers['x-session-id'] || req.body?.sessionId || req.query?.sessionId || '').trim();
        if (post.authorMemberId) {
          authorOk = Boolean(member && member.id === post.authorMemberId);
        } else if (post.authorSessionId) {
          authorOk = Boolean(sid && sid === post.authorSessionId);
        }
      }

      if (!adminOk && !authorOk) {
        return res.status(403).json({ error: '작성자 본인 또는 관리자만 삭제할 수 있습니다.' });
      }

      await db.deleteDocById(COLLECTIONS.BOARD_POSTS, req.params.id);
      if (io) {
        io.to('lobby').emit('board:updated');
      }
      res.json({ ok: true, deletedId: req.params.id });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = createBoardRouter;
