import { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Download,
  LayoutDashboard,
  Menu,
  Moon,
  ShieldCheck,
  Sparkles,
  Sun,
  Swords,
  User,
  X,
} from 'lucide-react';
import { AICornerModule } from './components/AICornerModule';
import { ChallengeArenaModule } from './components/ChallengeArenaModule';
import { CyberShieldModule } from './components/CyberShieldModule';
import { DashboardView } from './components/DashboardView';
import { NexoraLogo } from './components/NexoraLogo';
import { ProfileModal } from './components/ProfileModal';
import { StudentHubModule } from './components/StudentHubModule';
import {
  completeCyberActivity,
  createExam,
  createNote,
  createTask,
  createTimetableEntry,
  deleteExam,
  deleteNote,
  deleteTask,
  deleteTimetableEntry,
  fetchDashboard,
  fetchStudentHub,
  isStandaloneBrowser,
  restoreOrCreateSession,
  submitDailyAnswer,
  updateNote,
  updateProfile,
  updateTask,
} from './services/api';
import type {
  DailyChallengeState,
  DigitalIntelligenceSummary,
  ExamItem,
  ModuleId,
  SecurityActivityCompletion,
  StudentNote,
  StudentTask,
  ThemeMode,
  TimetableEntry,
  UserProfile,
  UserRole,
} from './types/nexora';

const THEME_STORAGE_KEY = 'nexora_theme';

function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

const NAV_ITEMS: Array<{ id: ModuleId; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'cybershield', label: 'CyberShield', icon: ShieldCheck },
  { id: 'studenthub', label: 'StudentHub', icon: BookOpen },
  { id: 'aicorner', label: 'AI Corner', icon: Sparkles },
  { id: 'arena', label: 'Challenge Arena', icon: Swords },
];

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [activeModule, setActiveModule] = useState<ModuleId>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);

  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [user, setUser] = useState<UserProfile | null>(null);
  const [intelligence, setIntelligence] = useState<DigitalIntelligenceSummary | null>(null);
  const [tasks, setTasks] = useState<StudentTask[]>([]);
  const [notes, setNotes] = useState<StudentNote[]>([]);
  const [timetable, setTimetable] = useState<TimetableEntry[]>([]);
  const [exams, setExams] = useState<ExamItem[]>([]);
  const [securityProgress, setSecurityProgress] = useState<SecurityActivityCompletion[]>([]);
  const [dailyChallenge, setDailyChallenge] = useState<DailyChallengeState | null>(null);

  // Sync Tailwind dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const loadWorkspace = useCallback(async () => {
    setBooting(true);
    setBootError(null);
    try {
      await restoreOrCreateSession();
      const [dash, hub] = await Promise.all([fetchDashboard(), fetchStudentHub()]);
      setUser(dash.user);
      setIntelligence(dash.intelligence);
      setTasks(hub.tasks);
      setNotes(hub.notes);
      setTimetable(hub.timetable);
      setExams(hub.exams);
      setSecurityProgress(dash.securityProgress);
      setDailyChallenge(dash.dailyChallenge);
    } catch (err) {
      setBootError(err instanceof Error ? err.message : 'Unable to initialize workspace.');
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const handleNavigate = (mod: ModuleId) => {
    setActiveModule(mod);
    setMobileMenuOpen(false);
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[#F8F5F8] dark:bg-[#17141D] flex items-center justify-center p-6">
        <div className="w-full max-w-sm bg-white dark:bg-[#28212F] border border-[#DCD2DC] dark:border-[#3B3245] rounded-sm p-6 space-y-4">
          <NexoraLogo />
          <div className="space-y-2">
            <div className="text-sm font-medium text-[#28212C] dark:text-[#F2ECF3]">
              Preparing your NEXORA workspace...
            </div>
            <div className="h-1.5 w-full bg-[#EFE9EF] dark:bg-[#17141D] rounded-sm overflow-hidden">
              <div className="h-full w-1/2 bg-[#72516F] dark:bg-[#D99AB5] animate-pulse" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (bootError || !user || !intelligence || !dailyChallenge) {
    return (
      <div className="min-h-screen bg-[#F8F5F8] dark:bg-[#17141D] flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white dark:bg-[#28212F] border border-[#DCD2DC] dark:border-[#3B3245] rounded-sm p-6 space-y-4">
          <NexoraLogo />
          <h1 className="font-display text-lg font-semibold text-[#28212C] dark:text-[#F2ECF3]">
            Connection Interrupted
          </h1>
          <p className="text-xs text-[#766C79] dark:text-[#ABA0B2]">
            {bootError || 'Could not reach the NEXORA server.'}
          </p>
          <button
            type="button"
            onClick={loadWorkspace}
            className="px-4 py-2 text-xs font-semibold bg-[#72516F] text-white rounded-sm hover:bg-[#5E415B]"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8F5F8] dark:bg-[#17141D] text-[#28212C] dark:text-[#F2ECF3] flex flex-col lg:flex-row">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white dark:bg-[#28212F] border-r border-[#DCD2DC] dark:border-[#3B3245] z-20">
        <div className="px-5 py-5 border-b border-[#DCD2DC] dark:border-[#3B3245] space-y-1">
          <NexoraLogo />
          <p className="text-[11px] text-[#766C79] dark:text-[#ABA0B2]">
            Learn Together. Grow Together.
          </p>
        </div>

        <nav className="flex-1 p-3 space-y-1" aria-label="Primary navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeModule === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavigate(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-sm transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#72516F] text-white'
                    : 'text-[#28212C] dark:text-[#E9DDE8] hover:bg-[#EFE9EF] dark:hover:bg-[#1F1A26]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#DCD2DC] dark:border-[#3B3245] space-y-3">
          <button
            type="button"
            onClick={() => setProfileModalOpen(true)}
            className="w-full p-3 bg-[#F8F5F8] dark:bg-[#17141D] border border-[#DCD2DC] dark:border-[#3B3245] hover:border-[#72516F] rounded-sm text-left flex items-center justify-between gap-2 transition-colors"
          >
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#28212C] dark:text-[#F2ECF3] truncate">
                {user.nickname}
              </div>
              <div className="text-[11px] font-mono text-[#766C79] dark:text-[#ABA0B2]">
                DI Score: {intelligence.totalScore}
              </div>
            </div>
            <User className="w-4 h-4 text-[#72516F] dark:text-[#D99AB5] shrink-0" />
          </button>

          {!isStandaloneBrowser() && (
            <a
              href="/api/export-project"
              download="nexora-project.zip"
              className="w-full px-3 py-2 text-xs font-semibold bg-[#72516F] hover:bg-[#5E415B] text-white rounded-sm flex items-center justify-between transition-colors whitespace-nowrap"
            >
              <span>Download Project (.zip)</span>
              <Download className="w-3.5 h-3.5 shrink-0" />
            </a>
          )}

          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            className="w-full px-3 py-2 text-xs font-medium border border-[#DCD2DC] dark:border-[#3B3245] hover:border-[#72516F] rounded-sm flex items-center justify-between transition-colors"
          >
            <span>{theme === 'dark' ? 'Dark Mode' : 'Light Mode'}</span>
            {theme === 'dark' ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
          </button>
        </div>
      </aside>

      {/* Mobile / Tablet Top Header */}
      <header className="lg:hidden sticky top-0 z-30 bg-white dark:bg-[#28212F] border-b border-[#DCD2DC] dark:border-[#3B3245] px-4 py-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((o) => !o)}
            className="p-2 border border-[#DCD2DC] dark:border-[#3B3245] rounded-sm text-[#28212C] dark:text-[#F2ECF3]"
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
          >
            {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
          </button>
          <NexoraLogo />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!isStandaloneBrowser() && (
            <a
              href="/api/export-project"
              download="nexora-project.zip"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold bg-[#72516F] text-white rounded-sm whitespace-nowrap"
              aria-label="Download project zip"
            >
              <Download className="w-3.5 h-3.5" />
              <span>.zip</span>
            </a>
          )}
          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            className="p-2 border border-[#DCD2DC] dark:border-[#3B3245] rounded-sm"
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => setProfileModalOpen(true)}
            className="px-3 py-1.5 text-xs font-mono font-semibold border border-[#DCD2DC] dark:border-[#3B3245] rounded-sm whitespace-nowrap"
          >
            {user.nickname} · {intelligence.totalScore}
          </button>
        </div>
      </header>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 top-[57px] z-30 bg-black/50">
          <nav
            className="w-64 h-full bg-white dark:bg-[#28212F] border-r border-[#DCD2DC] dark:border-[#3B3245] p-4 space-y-1.5"
            aria-label="Mobile navigation"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeModule === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavigate(item.id)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-sm ${
                    active
                      ? 'bg-[#72516F] text-white'
                      : 'text-[#28212C] dark:text-[#E9DDE8] hover:bg-[#EFE9EF] dark:hover:bg-[#1F1A26]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      )}

      {/* Main Content Viewport */}
      <main className="flex-1 lg:pl-64">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          {activeModule === 'dashboard' && (
            <DashboardView
              user={user}
              intelligence={intelligence}
              tasks={tasks}
              exams={exams}
              securityProgress={securityProgress}
              dailyChallenge={dailyChallenge}
              onNavigate={handleNavigate}
              onToggleTask={async (taskId, completed) => {
                const res = await updateTask(taskId, { completed });
                setTasks(res.tasks);
                if (res.intelligence) setIntelligence(res.intelligence);
              }}
              onAnswerDaily={async (selectedIndex) => {
                const res = await submitDailyAnswer(selectedIndex);
                setDailyChallenge(res.dailyChallenge);
                if (res.intelligence) setIntelligence(res.intelligence);
              }}
              onOpenProfile={() => setProfileModalOpen(true)}
            />
          )}

          {activeModule === 'cybershield' && (
            <CyberShieldModule
              progress={securityProgress}
              onCompleteActivity={async (activityKey) => {
                const res = await completeCyberActivity(activityKey);
                setSecurityProgress(res.progress);
                setIntelligence(res.intelligence);
              }}
            />
          )}

          {activeModule === 'studenthub' && (
            <StudentHubModule
              tasks={tasks}
              notes={notes}
              timetable={timetable}
              exams={exams}
              onCreateTask={async (payload) => {
                const res = await createTask(payload);
                setTasks(res.tasks);
              }}
              onUpdateTask={async (id, payload) => {
                const res = await updateTask(id, payload);
                setTasks(res.tasks);
                if (res.intelligence) setIntelligence(res.intelligence);
              }}
              onDeleteTask={async (id) => {
                const res = await deleteTask(id);
                setTasks(res.tasks);
              }}
              onCreateNote={async (payload) => {
                const res = await createNote(payload);
                setNotes(res.notes);
                return res.createdId;
              }}
              onUpdateNote={async (id, payload) => {
                const res = await updateNote(id, payload);
                setNotes(res.notes);
              }}
              onDeleteNote={async (id) => {
                const res = await deleteNote(id);
                setNotes(res.notes);
              }}
              onCreateTimetable={async (payload) => {
                const res = await createTimetableEntry(payload);
                setTimetable(res.timetable);
              }}
              onDeleteTimetable={async (id) => {
                const res = await deleteTimetableEntry(id);
                setTimetable(res.timetable);
              }}
              onCreateExam={async (payload) => {
                const res = await createExam(payload);
                setExams(res.exams);
              }}
              onDeleteExam={async (id) => {
                const res = await deleteExam(id);
                setExams(res.exams);
              }}
            />
          )}

          {activeModule === 'aicorner' && (
            <AICornerModule
              tasks={tasks}
              exams={exams}
              notes={notes}
              securityProgress={securityProgress}
              intelligence={intelligence}
              onNavigate={handleNavigate}
            />
          )}

          {activeModule === 'arena' && (
            <ChallengeArenaModule
              user={user}
              onScoreUpdate={(intel) => setIntelligence(intel)}
              onReturnDashboard={() => handleNavigate('dashboard')}
            />
          )}
        </div>
      </main>

      <ProfileModal
        open={profileModalOpen}
        user={user}
        intelligence={intelligence}
        onClose={() => setProfileModalOpen(false)}
        onSaveProfile={async (nickname, role: UserRole) => {
          const res = await updateProfile(nickname, role);
          setUser(res.user);
        }}
      />
    </div>
  );
}
