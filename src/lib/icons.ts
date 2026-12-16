/**
 * One icon, one meaning (DESIGN.md "Icons"). Each thing a person knows in the
 * app has exactly one icon, and an icon never stands for two things. New code
 * takes its icon from here; when a screen needs an icon for something not
 * listed, add it here first (and to DESIGN.md), never reuse one that already
 * means something else.
 */
import {
  ArrowDownToLine, Bell, BookOpen, Bot, CalendarClock, CheckSquare, CircleArrowUp, Clock, CornerDownLeft, CornerUpLeft, FileText, FolderKanban, Gift,
  Hand, Inbox, KeyRound, LayoutTemplate, Mail, Megaphone, MessagesSquare, MoreHorizontal, Paperclip, Receipt, RefreshCw, Repeat,
  RotateCcw, Settings, Target, Trash2, Undo2, Unplug, UserCircle, Users, Video, Webhook, Zap,
  type LucideIcon,
} from 'lucide-react';

export const ICONS = {
  /**
   * AI, always the robot (the AI Agents sidebar icon): My assistant, Connect AI, AI setup, and anything an AI
   * wrote, sorted or suggested. Never a sparkle: the design check fails on Sparkles, WandSparkles and the like.
   */
  ai: Bot,
  /** The same robot as `ai`, kept for callers that mean an agent as a member of the team: the AI Agents home and its sidebar entry, the floating Chat with AI button, the agents list, an agent's profile, a notice from an agent. */
  agent: Bot,
  /** Chats with agents in the app (AI > Chats). */
  chats: MessagesSquare,
  /** Something waiting on this person: Needs you. */
  needsYou: Zap,
  notifications: Bell,
  /** What's new in a release. */
  whatsNew: Gift,
  /** Settings > Updates: installing a new release. */
  update: CircleArrowUp,
  task: CheckSquare,
  project: FolderKanban,
  inbox: Inbox,
  email: Mail,
  meeting: Video,
  lead: Target,
  contact: UserCircle,
  team: Users,
  template: LayoutTemplate,
  /** A schedule: when a template runs. */
  schedule: CalendarClock,
  /** Something that repeats (a task's Repeat row, a scheduled template's chip). */
  repeats: Repeat,
  time: Clock,
  invoice: FileText,
  /** Files attached to a project or task. */
  files: Paperclip,
  billing: Receipt,
  /** An update posted to a project, a section or the portal. */
  postedUpdate: Megaphone,
  /** Greeting a client (the portal welcome). */
  welcome: Hand,
  apiKey: KeyRound,
  webhook: Webhook,
  settings: Settings,
  /** Undo what just happened (UndoLine, toasts). */
  undo: Undo2,
  /** Bring back an earlier state: restore from Trash, reopen, reset to defaults. */
  restore: RotateCcw,
  /** Try again, reload or ask again. */
  retry: RefreshCw,
  /** Hand something back to the agent that sent it. */
  sendBack: CornerUpLeft,
  /** Add a queued message to the current request. */
  sendNow: CornerDownLeft,
  /** Move to Trash. */
  trash: Trash2,
  /** The one row menu trigger (RowActionsMenu). */
  more: MoreHorizontal,
  /** Bringing data in from another app (Settings > Data > Import from Asana). */
  importData: ArrowDownToLine,
  /** A guide that explains how part of the app works (/guides/<slug>). */
  guide: BookOpen,
  /** An agent that cannot answer until it is reconnected (never connected, key expired, stopped responding): chat's can't-connect state. */
  notConnected: Unplug,
} as const satisfies Record<string, LucideIcon>;

export type IconMeaning = keyof typeof ICONS;

/** Each meaning in plain words, for the design page and anywhere the map is listed. */
export const ICON_MEANINGS: Record<IconMeaning, string> = {
  ai: 'AI (assistants, agents, anything AI wrote)',
  agent: 'An agent (the same robot as AI)',
  chats: 'Chats with agents',
  needsYou: 'Needs you',
  notifications: 'Notifications',
  whatsNew: "What's new",
  update: 'Install an update',
  task: 'Task',
  project: 'Project',
  inbox: 'Inbox',
  email: 'Email',
  meeting: 'Meeting',
  lead: 'Lead',
  contact: 'Contact',
  team: 'Team',
  template: 'Template',
  schedule: 'Schedule',
  repeats: 'Repeats',
  time: 'Time',
  invoice: 'Invoice',
  files: 'Files',
  billing: 'Billing',
  postedUpdate: 'Posted update',
  welcome: 'Welcome',
  apiKey: 'API key',
  webhook: 'Webhook',
  settings: 'Settings',
  undo: 'Undo',
  restore: 'Restore or reopen',
  retry: 'Try again',
  sendBack: 'Send back',
  sendNow: 'Send now',
  trash: 'Move to Trash',
  more: 'More actions',
  importData: 'Import data',
  guide: 'Guide',
  notConnected: "Can't connect (an agent to reconnect)",
};
