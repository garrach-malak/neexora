import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  createAnonymousUser,
  db,
  getDigitalIntelligenceSummary,
  getUserByToken,
  listExams,
  listNotes,
  listSecurityProgress,
  listTasks,
  listTimetable,
  logActivity,
  unlockAchievement,
  updateUserProfile,
} from './server/db.ts';
import {
  attachMultiplayerWebSocket,
  buildRoomState,
  cleanupExpiredRooms,
  createMultiplayerRoom,
  joinMultiplayerRoomByCode,
} from './server/multiplayer.ts';
import { ARENA_QUESTIONS, getQuestionById, selectQuestions } from './server/questions.ts';
import { buildProjectZipBuffer } from './server/zipExport.ts';
import type {
  ArenaCategory,
  ArenaDifficulty,
  ArenaQuestion,
  DailyChallengeState,
  TaskCategory,
  TaskPriority,
  UserProfile,
  UserRole,
} from './src/types/nexora.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  authSource?: 'bearer' | 'cookie';
}

// Server-side authoritative solo sessions so answers aren't exposed before submission
interface SoloSession {
  id: string;
  userId: string;
  category: ArenaCategory;
  difficulty: ArenaDifficulty;
  questions: ArenaQuestion[];
  answeredIndices: Map<number, { selectedIndex: number; isCorrect: boolean; points: number }>;
  streak: number;
  score: number;
  completed: boolean;
}
const soloSessions = new Map<string, SoloSession>();

function parseCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const [k, ...rest] = part.trim().split('=');
    if (k === name) {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const isHttps =
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    (process.env.APP_URL || '').startsWith('https://');
  const attrs = [
    `nexora_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=2592000',
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function verifyMutationOrigin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  if (req.authSource === 'bearer') {
    next();
    return;
  }
  const hasCustomHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';
  const origin = req.headers.origin;
  const expectedHost = (req.headers['x-forwarded-host'] || req.headers.host || '').toString();
  if (hasCustomHeader) {
    next();
    return;
  }
  if (origin && expectedHost) {
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.host === expectedHost) {
        next();
        return;
      }
    } catch {
      // fall through
    }
  }
  res.status(403).json({ error: 'Cross-origin request rejected.' });
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  let token: string | null = null;
  let source: 'bearer' | 'cookie' = 'cookie';

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
    source = 'bearer';
  } else {
    token = parseCookie(req.headers.cookie, 'nexora_session');
    source = 'cookie';
  }

  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const user = getUserByToken(token);
  if (!user) {
    res.status(401).json({ error: 'Session invalid or expired.' });
    return;
  }

  req.user = user;
  req.authSource = source;
  verifyMutationOrigin(req, res, next);
}

function getDailyQuestionForDate(dateStr: string): ArenaQuestion {
  const hash = crypto.createHash('sha256').update(dateStr).digest();
  const idx = hash.readUInt32BE(0) % ARENA_QUESTIONS.length;
  return ARENA_QUESTIONS[idx];
}

function getDailyChallengeState(userId: string): DailyChallengeState {
  const today = new Date().toISOString().slice(0, 10);
  const q = getDailyQuestionForDate(today);
  const row = db
    .prepare(
      `SELECT selected_index, is_correct, points_earned FROM daily_challenges
       WHERE user_id = ? AND challenge_date = ?`
    )
    .get(userId, today) as
    | { selected_index: number | null; is_correct: number | null; points_earned: number }
    | undefined;

  return {
    date: today,
    question: {
      id: q.id,
      category: q.category,
      difficulty: q.difficulty,
      prompt: q.prompt,
      options: q.options,
    },
    completed: Boolean(row),
    isCorrect: row ? row.is_correct === 1 : null,
    selectedIndex: row ? row.selected_index : null,
    correctIndex: row ? q.correctIndex : null,
    explanation: row ? q.explanation : null,
    pointsEarned: row ? row.points_earned : 0,
  };
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '1mb' }));

  // ==================== AUTH ROUTES ====================
  app.get('/api/auth/session', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const cookieToken = parseCookie(req.headers.cookie, 'nexora_session');
    const token = bearer || cookieToken;

    if (token) {
      const user = getUserByToken(token);
      if (user) {
        res.json({ user, sessionToken: token });
        return;
      }
    }
    res.json({ user: null, sessionToken: null });
  });

  app.post('/api/auth/anonymous', (req: Request, res: Response) => {
    const rawNickname = typeof req.body?.nickname === 'string' ? req.body.nickname : undefined;
    const rawRole: UserRole = req.body?.role === 'educator' ? 'educator' : 'student';

    // Check if already authenticated via cookie/bearer
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const cookieToken = parseCookie(req.headers.cookie, 'nexora_session');
    const existingToken = bearer || cookieToken;
    if (existingToken) {
      const existing = getUserByToken(existingToken);
      if (existing) {
        const updated =
          rawNickname && rawNickname.trim().length >= 2
            ? updateUserProfile(existing.id, rawNickname, rawRole)
            : existing;
        setSessionCookie(req, res, existingToken);
        res.json({ user: updated, sessionToken: existingToken });
        return;
      }
    }

    const { user, sessionToken } = createAnonymousUser(rawNickname, rawRole);
    setSessionCookie(req, res, sessionToken);
    res.status(201).json({ user, sessionToken });
  });

  app.patch('/api/auth/profile', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const nickname = typeof req.body?.nickname === 'string' ? req.body.nickname.trim() : '';
    const role: UserRole | undefined =
      req.body?.role === 'educator'
        ? 'educator'
        : req.body?.role === 'student'
        ? 'student'
        : undefined;
    if (nickname.length < 2 || nickname.length > 28) {
      res.status(400).json({ error: 'Nickname must be between 2 and 28 characters.' });
      return;
    }
    const updated = updateUserProfile(req.user!.id, nickname, role);
    res.json({ user: updated });
  });

  // ==================== DASHBOARD & DAILY CHALLENGE ====================
  app.get('/api/dashboard', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const intelligence = getDigitalIntelligenceSummary(userId);
    const tasks = listTasks(userId);
    const exams = listExams(userId);
    const securityProgress = listSecurityProgress(userId);
    const dailyChallenge = getDailyChallengeState(userId);

    res.json({
      user: req.user,
      intelligence,
      tasks,
      exams,
      securityProgress,
      dailyChallenge,
    });
  });

  app.post('/api/daily/answer', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const selectedIndex = Number(req.body?.selectedIndex);
    const today = new Date().toISOString().slice(0, 10);
    const q = getDailyQuestionForDate(today);

    if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= q.options.length) {
      res.status(400).json({ error: 'Invalid answer selection.' });
      return;
    }

    const existing = db
      .prepare(`SELECT id FROM daily_challenges WHERE user_id = ? AND challenge_date = ?`)
      .get(userId, today);
    if (existing) {
      res.json({ dailyChallenge: getDailyChallengeState(userId) });
      return;
    }

    const isCorrect = selectedIndex === q.correctIndex;
    const points = isCorrect ? 30 : 10;
    db.prepare(
      `INSERT INTO daily_challenges (id, user_id, challenge_date, question_id, selected_index, is_correct, points_earned, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      userId,
      today,
      q.id,
      selectedIndex,
      isCorrect ? 1 : 0,
      points,
      new Date().toISOString()
    );

    logActivity(
      userId,
      'daily',
      isCorrect ? 'Solved Daily Challenge correctly' : 'Participated in Daily Challenge',
      points,
      true
    );
    if (isCorrect) {
      unlockAchievement(userId, 'daily_habit');
    }

    res.json({
      dailyChallenge: getDailyChallengeState(userId),
      intelligence: getDigitalIntelligenceSummary(userId),
    });
  });

  // ==================== CYBERSHIELD ====================
  const CYBER_ACTIVITIES: Record<string, { title: string; points: number }> = {
    password_lab: { title: 'Password Entropy & Strength Lab', points: 25 },
    phishing_lab: { title: 'Phishing Signal Inspection Drill', points: 30 },
    url_lab: { title: 'URL Structure & Spoof Audit', points: 30 },
    mfa_checklist: { title: 'Account Hardening & MFA Checklist', points: 25 },
    social_engineering: { title: 'Social Engineering Defense Guide', points: 25 },
  };

  app.get('/api/cybershield/progress', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.json({ progress: listSecurityProgress(req.user!.id) });
  });

  app.post('/api/cybershield/complete', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const activityKey = typeof req.body?.activityKey === 'string' ? req.body.activityKey : '';
    const def = CYBER_ACTIVITIES[activityKey];
    if (!def) {
      res.status(400).json({ error: 'Unknown CyberShield activity.' });
      return;
    }

    const existing = db
      .prepare(`SELECT id FROM security_progress WHERE user_id = ? AND activity_key = ?`)
      .get(userId, activityKey);

    if (!existing) {
      db.prepare(
        `INSERT INTO security_progress (id, user_id, activity_key, title, points_earned, completed_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(crypto.randomUUID(), userId, activityKey, def.title, def.points, new Date().toISOString());

      logActivity(userId, 'cybershield', `Completed ${def.title}`, def.points, true);

      const countRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM security_progress WHERE user_id = ?`)
        .get(userId) as { cnt: number };
      if (countRow.cnt >= 1) unlockAchievement(userId, 'first_defense');
      if (countRow.cnt >= 4) unlockAchievement(userId, 'cyber_sentinel');
    }

    res.json({
      progress: listSecurityProgress(userId),
      intelligence: getDigitalIntelligenceSummary(userId),
    });
  });

  // ==================== STUDENTHUB (STRICT OWNER ISOLATION) ====================
  app.get('/api/studenthub', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    res.json({
      tasks: listTasks(userId),
      notes: listNotes(userId),
      timetable: listTimetable(userId),
      exams: listExams(userId),
    });
  });

  app.post('/api/studenthub/tasks', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const category: TaskCategory = ['Academic', 'Security', 'Project', 'Personal'].includes(
      req.body?.category
    )
      ? req.body.category
      : 'Academic';
    const priority: TaskPriority = ['low', 'medium', 'high'].includes(req.body?.priority)
      ? req.body.priority
      : 'medium';
    const dueDate =
      typeof req.body?.dueDate === 'string' && req.body.dueDate.trim()
        ? req.body.dueDate.trim().slice(0, 20)
        : null;

    if (!title || title.length > 200) {
      res.status(400).json({ error: 'Task title must be between 1 and 200 characters.' });
      return;
    }

    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO tasks (id, user_id, title, category, priority, due_date, completed, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    ).run(id, userId, title, category, priority, dueDate, new Date().toISOString());

    res.status(201).json({ tasks: listTasks(userId) });
  });

  app.patch('/api/studenthub/tasks/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const taskId = req.params.id;
    const existing = db
      .prepare(`SELECT * FROM tasks WHERE id = ? AND user_id = ?`)
      .get(taskId, userId) as
      | {
          id: string;
          title: string;
          category: TaskCategory;
          priority: TaskPriority;
          due_date: string | null;
          completed: number;
          completed_at: string | null;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }

    const nextTitle =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim().slice(0, 200)
        : existing.title;
    const nextCategory = ['Academic', 'Security', 'Project', 'Personal'].includes(req.body?.category)
      ? req.body.category
      : existing.category;
    const nextPriority = ['low', 'medium', 'high'].includes(req.body?.priority)
      ? req.body.priority
      : existing.priority;
    const nextDueDate =
      req.body?.dueDate === null
        ? null
        : typeof req.body?.dueDate === 'string'
        ? req.body.dueDate.trim() || null
        : existing.due_date;

    const nextCompleted =
      typeof req.body?.completed === 'boolean' ? (req.body.completed ? 1 : 0) : existing.completed;

    const justCompleted = existing.completed === 0 && nextCompleted === 1;
    const nextCompletedAt =
      nextCompleted === 1 ? existing.completed_at || new Date().toISOString() : null;

    db.prepare(
      `UPDATE tasks
       SET title = ?, category = ?, priority = ?, due_date = ?, completed = ?, completed_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(nextTitle, nextCategory, nextPriority, nextDueDate, nextCompleted, nextCompletedAt, taskId, userId);

    if (justCompleted && !existing.completed_at) {
      logActivity(userId, 'studenthub', `Completed task: ${nextTitle}`, 15, true);
      const completedCount = (
        db
          .prepare(`SELECT COUNT(*) AS cnt FROM tasks WHERE user_id = ? AND completed = 1`)
          .get(userId) as { cnt: number }
      ).cnt;
      if (completedCount >= 1) unlockAchievement(userId, 'task_starter');
      if (completedCount >= 5) unlockAchievement(userId, 'scholar_focus');
    }

    res.json({
      tasks: listTasks(userId),
      intelligence: getDigitalIntelligenceSummary(userId),
    });
  });

  app.delete('/api/studenthub/tasks/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const result = db
      .prepare(`DELETE FROM tasks WHERE id = ? AND user_id = ?`)
      .run(req.params.id, userId);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ tasks: listTasks(userId) });
  });

  // Notes
  app.post('/api/studenthub/notes', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const subject =
      typeof req.body?.subject === 'string' && req.body.subject.trim()
        ? req.body.subject.trim().slice(0, 60)
        : 'General';
    const content = typeof req.body?.content === 'string' ? req.body.content.slice(0, 15000) : '';

    if (!title || title.length > 160) {
      res.status(400).json({ error: 'Note title is required (max 160 chars).' });
      return;
    }

    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    db.prepare(
      `INSERT INTO notes (id, user_id, title, subject, content, updated_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, userId, title, subject, content, now, now);

    res.status(201).json({ notes: listNotes(userId), createdId: id });
  });

  app.patch('/api/studenthub/notes/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const existing = db
      .prepare(`SELECT * FROM notes WHERE id = ? AND user_id = ?`)
      .get(req.params.id, userId) as
      | { id: string; title: string; subject: string; content: string }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }

    const title =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim().slice(0, 160)
        : existing.title;
    const subject =
      typeof req.body?.subject === 'string' && req.body.subject.trim()
        ? req.body.subject.trim().slice(0, 60)
        : existing.subject;
    const content =
      typeof req.body?.content === 'string' ? req.body.content.slice(0, 15000) : existing.content;

    db.prepare(
      `UPDATE notes SET title = ?, subject = ?, content = ?, updated_at = ? WHERE id = ? AND user_id = ?`
    ).run(title, subject, content, new Date().toISOString(), req.params.id, userId);

    res.json({ notes: listNotes(userId) });
  });

  app.delete('/api/studenthub/notes/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const result = db
      .prepare(`DELETE FROM notes WHERE id = ? AND user_id = ?`)
      .run(req.params.id, req.user!.id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Note not found.' });
      return;
    }
    res.json({ notes: listNotes(req.user!.id) });
  });

  // Timetable
  app.post('/api/studenthub/timetable', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const dayOfWeek = Number(req.body?.dayOfWeek);
    const startTime = typeof req.body?.startTime === 'string' ? req.body.startTime.trim() : '';
    const endTime = typeof req.body?.endTime === 'string' ? req.body.endTime.trim() : '';
    const courseName = typeof req.body?.courseName === 'string' ? req.body.courseName.trim() : '';
    const location = typeof req.body?.location === 'string' ? req.body.location.trim() : '';

    if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6 || !courseName || !startTime || !endTime) {
      res.status(400).json({ error: 'Valid day, start/end times, and course name are required.' });
      return;
    }

    db.prepare(
      `INSERT INTO timetable_entries (id, user_id, day_of_week, start_time, end_time, course_name, location, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      userId,
      dayOfWeek,
      startTime.slice(0, 10),
      endTime.slice(0, 10),
      courseName.slice(0, 100),
      location.slice(0, 80),
      new Date().toISOString()
    );

    res.status(201).json({ timetable: listTimetable(userId) });
  });

  app.delete('/api/studenthub/timetable/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const result = db
      .prepare(`DELETE FROM timetable_entries WHERE id = ? AND user_id = ?`)
      .run(req.params.id, req.user!.id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Timetable entry not found.' });
      return;
    }
    res.json({ timetable: listTimetable(req.user!.id) });
  });

  // Exams
  app.post('/api/studenthub/exams', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const course = typeof req.body?.course === 'string' ? req.body.course.trim() : '';
    const examDate = typeof req.body?.examDate === 'string' ? req.body.examDate.trim() : '';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes.trim() : '';

    if (!title || !course || !examDate) {
      res.status(400).json({ error: 'Exam title, course, and date are required.' });
      return;
    }

    db.prepare(
      `INSERT INTO exams (id, user_id, title, course, exam_date, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      crypto.randomUUID(),
      userId,
      title.slice(0, 120),
      course.slice(0, 80),
      examDate.slice(0, 32),
      notes.slice(0, 400),
      new Date().toISOString()
    );

    res.status(201).json({ exams: listExams(userId) });
  });

  app.delete('/api/studenthub/exams/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const result = db
      .prepare(`DELETE FROM exams WHERE id = ? AND user_id = ?`)
      .run(req.params.id, req.user!.id);
    if (result.changes === 0) {
      res.status(404).json({ error: 'Exam not found.' });
      return;
    }
    res.json({ exams: listExams(req.user!.id) });
  });

  // ==================== CHALLENGE ARENA: SOLO MODE ====================
  app.post('/api/arena/solo/start', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const category: ArenaCategory = [
      'Cybersecurity',
      'Programming',
      'General Knowledge',
      'Technology',
      'True or False',
    ].includes(req.body?.category)
      ? req.body.category
      : 'Cybersecurity';

    const difficulty: ArenaDifficulty = ['Foundations', 'Intermediate', 'Advanced'].includes(
      req.body?.difficulty
    )
      ? req.body.difficulty
      : 'Foundations';

    const count = Math.max(3, Math.min(8, Number(req.body?.count) || 5));
    const questions = selectQuestions(category, difficulty, count);

    const sessionId = crypto.randomUUID();
    soloSessions.set(sessionId, {
      id: sessionId,
      userId: req.user!.id,
      category,
      difficulty,
      questions,
      answeredIndices: new Map(),
      streak: 0,
      score: 0,
      completed: false,
    });

    res.json({
      sessionId,
      category,
      difficulty,
      durationPerQuestionSec: difficulty === 'Advanced' ? 15 : difficulty === 'Intermediate' ? 18 : 22,
      questions: questions.map((q) => ({
        id: q.id,
        category: q.category,
        difficulty: q.difficulty,
        prompt: q.prompt,
        options: q.options,
      })),
    });
  });

  app.post('/api/arena/solo/answer', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
    const questionIndex = Number(req.body?.questionIndex);
    const selectedIndex = Number(req.body?.selectedIndex); // -1 means timeout
    const remainingSec = Math.max(0, Math.min(30, Number(req.body?.remainingSec) || 0));

    const session = soloSessions.get(sessionId);
    if (!session || session.userId !== req.user!.id) {
      res.status(404).json({ error: 'Solo session not found.' });
      return;
    }

    const q = session.questions[questionIndex];
    if (!q) {
      res.status(400).json({ error: 'Question index out of bounds.' });
      return;
    }

    const existing = session.answeredIndices.get(questionIndex);
    if (existing) {
      res.json({
        isCorrect: existing.isCorrect,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
        pointsAwarded: existing.points,
        totalScore: session.score,
        streak: session.streak,
      });
      return;
    }

    const isCorrect = selectedIndex === q.correctIndex;
    session.streak = isCorrect ? session.streak + 1 : 0;
    const diffMult = session.difficulty === 'Advanced' ? 1.4 : session.difficulty === 'Intermediate' ? 1.2 : 1;
    const points = isCorrect
      ? Math.round((100 + remainingSec * 3 + (session.streak > 1 ? session.streak * 10 : 0)) * diffMult)
      : 0;
    session.score += points;
    session.answeredIndices.set(questionIndex, { selectedIndex, isCorrect, points });

    res.json({
      isCorrect,
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      pointsAwarded: points,
      totalScore: session.score,
      streak: session.streak,
    });
  });

  app.post('/api/arena/solo/complete', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : '';
    const session = soloSessions.get(sessionId);
    if (!session || session.userId !== userId) {
      res.status(404).json({ error: 'Solo session not found.' });
      return;
    }

    if (!session.completed) {
      session.completed = true;
      const correctCount = Array.from(session.answeredIndices.values()).filter((a) => a.isCorrect).length;
      const total = session.questions.length;

      db.prepare(
        `INSERT INTO quiz_attempts (id, user_id, mode, category, difficulty, score, correct_count, total_questions, created_at)
         VALUES (?, ?, 'solo', ?, ?, ?, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        userId,
        session.category,
        session.difficulty,
        session.score,
        correctCount,
        total,
        new Date().toISOString()
      );

      const earnedDiPoints = Math.max(10, correctCount * 12);
      logActivity(
        userId,
        'arena',
        `Solo ${session.category} (${session.difficulty}): ${correctCount}/${total} correct`,
        earnedDiPoints,
        true
      );
      unlockAchievement(userId, 'arena_contender');
      if (correctCount === total && total > 0) {
        unlockAchievement(userId, 'perfect_round');
      }
    }

    const correctCount = Array.from(session.answeredIndices.values()).filter((a) => a.isCorrect).length;
    res.json({
      score: session.score,
      correctCount,
      totalQuestions: session.questions.length,
      intelligence: getDigitalIntelligenceSummary(userId),
    });
  });

  app.get('/api/arena/history', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const rows = db
      .prepare(
        `SELECT id, mode, category, difficulty, score, correct_count, total_questions, created_at
         FROM quiz_attempts WHERE user_id = ? ORDER BY created_at DESC LIMIT 12`
      )
      .all(req.user!.id);
    res.json({ attempts: rows });
  });

  // ==================== CHALLENGE ARENA: MULTIPLAYER ROOMS ====================
  app.get('/api/arena/rooms/active', requireAuth, (_req: AuthenticatedRequest, res: Response) => {
    cleanupExpiredRooms();
    const rooms = db
      .prepare(
        `SELECT gr.id, gr.code, gr.category, gr.difficulty, gr.max_players, gr.question_count, gr.created_at,
                (SELECT COUNT(*) FROM room_participants rp WHERE rp.room_id = gr.id) AS player_count,
                (SELECT nickname FROM users u WHERE u.id = gr.host_user_id) AS host_nickname
         FROM game_rooms gr
         WHERE gr.status = 'waiting'
         ORDER BY gr.created_at DESC
         LIMIT 10`
      )
      .all();
    res.json({ rooms });
  });

  app.post('/api/arena/rooms', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const nickname =
      typeof req.body?.nickname === 'string' && req.body.nickname.trim().length >= 2
        ? req.body.nickname.trim().slice(0, 28)
        : req.user!.nickname;

    if (nickname !== req.user!.nickname) {
      updateUserProfile(userId, nickname);
    }

    const category: ArenaCategory = [
      'Cybersecurity',
      'Programming',
      'General Knowledge',
      'Technology',
      'True or False',
    ].includes(req.body?.category)
      ? req.body.category
      : 'Cybersecurity';

    const difficulty: ArenaDifficulty = ['Foundations', 'Intermediate', 'Advanced'].includes(
      req.body?.difficulty
    )
      ? req.body.difficulty
      : 'Foundations';

    const questionCount = Number(req.body?.questionCount) || 6;
    const maxPlayers = Number(req.body?.maxPlayers) || 12;

    const state = createMultiplayerRoom({
      userId,
      nickname,
      category,
      difficulty,
      questionCount,
      maxPlayers,
    });

    res.status(201).json({ state, intelligence: getDigitalIntelligenceSummary(userId) });
  });

  app.post('/api/arena/rooms/join', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const nickname =
      typeof req.body?.nickname === 'string' && req.body.nickname.trim().length >= 2
        ? req.body.nickname.trim().slice(0, 28)
        : req.user!.nickname;

    if (!code.trim()) {
      res.status(400).json({ error: 'Room code is required.' });
      return;
    }

    if (nickname !== req.user!.nickname) {
      updateUserProfile(userId, nickname);
    }

    const result = joinMultiplayerRoomByCode({ code, userId, nickname });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }

    res.json({ state: result.state });
  });

  app.get('/api/arena/rooms/:roomId', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const member = db
      .prepare(`SELECT id FROM room_participants WHERE room_id = ? AND user_id = ?`)
      .get(req.params.roomId, req.user!.id);
    if (!member) {
      res.status(403).json({ error: 'You are not a participant in this room.' });
      return;
    }
    const state = buildRoomState(req.params.roomId);
    if (!state) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    res.json({ state });
  });

  // ==================== PROJECT ZIP EXPORT ====================
  app.get('/api/export-project', async (_req: Request, res: Response) => {
    try {
      const zipBuffer = await buildProjectZipBuffer();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="nexora-project.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.send(zipBuffer);
    } catch (err) {
      console.error('Export zip failed:', err);
      res.status(500).json({ error: 'Unable to package project archive.' });
    }
  });

  // ==================== VITE / STATIC ASSETS ====================
  const server = http.createServer(app);
  attachMultiplayerWebSocket(server);

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`NEXORA server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start NEXORA server:', err);
  process.exit(1);
});
