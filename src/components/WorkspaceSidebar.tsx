// WorkspaceSidebar — Docent's crisp native-macOS left sidebar.
//
// Replaces the browser tab strip + floating AppsRail with one calm, matte-charcoal rail:
//   • Brand + Space switcher + collapse toggle
//   • New Chat + ⌘K search
//   • Focused core navigation (Chat, Knowledge Base, Documents, Create App, To-Do, Activity)
//   • Recent chat threads (scrollable, click to resume, hover to delete)
//   • Pinned utility footer (Agent Settings, Settings)
import React, { useMemo, useState } from 'react';
import {
  MessageSquare,
  Database,
  FileText,
  Code2,
  CheckSquare,
  Activity,
  Settings,
  SlidersHorizontal,
  Plus,
  Search,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  Trash2,
  Layers,
} from 'lucide-react';
import { DocentMark } from './ui/DocentMark';
import { useSpaceStore } from '../store/useSpaceStore';
import { useChatStore } from '../store/useChatStore';
import { useAgentStore } from '../store/useAgentStore';
import { useUIStore } from '../store/useUIStore';
import type { ToolTabId } from '../types/omniTab';

interface WorkspaceSidebarProps {
  onNewChat?: () => void;
}

export const WorkspaceSidebar: React.FC<WorkspaceSidebarProps> = ({ onNewChat }) => {
  const [collapsed, setCollapsed] = useState(false);
  const [showSpaceMenu, setShowSpaceMenu] = useState(false);

  const spaces = useSpaceStore(s => s.spaces);
  const activeSpaceId = useSpaceStore(s => s.activeSpaceId);
  const omniTabs = useSpaceStore(s => s.omniTabs);
  const activeOmniTabId = useSpaceStore(s => s.activeOmniTabId);

  const chats = useChatStore(s => s.chats);
  const activeChatId = useChatStore(s => s.activeChatId);
  const setActiveChatId = useChatStore(s => s.setActiveChatId);
  const setChats = useChatStore(s => s.setChats);

  const activeTab = omniTabs.find(t => t.id === activeOmniTabId);
  const isChatView = !activeTab || activeTab.type === 'home' || activeTab.type === 'space-log';
  const activeToolId = activeTab?.type === 'tool' ? activeTab.toolId : activeTab?.type;

  const activeSpace = spaces.find(s => s.id === activeSpaceId);

  const goToChat = () => {
    const st = useSpaceStore.getState();
    const homeId = st.ensureHomeTab(st.activeSpaceId ?? undefined);
    st.setActiveTab(homeId);
  };

  const openOrFocusTool = (toolId: ToolTabId, label: string) => {
    const st = useSpaceStore.getState();
    const existing = st.omniTabs.find(t => t.type === 'tool' && t.toolId === toolId);
    if (existing) {
      st.setActiveTab(existing.id);
    } else {
      st.openTab({ type: 'tool', toolId, label });
    }
  };

  const openOrFocusTabType = (type: 'doc' | 'code-canvas', label: string) => {
    const st = useSpaceStore.getState();
    const existing = st.omniTabs.find(t => t.type === type);
    if (existing) {
      st.setActiveTab(existing.id);
    } else {
      st.openTab({ type, label });
    }
  };

  const handleNewChat = () => {
    if (onNewChat) {
      onNewChat();
    } else {
      setActiveChatId(null);
    }
    goToChat();
  };

  const handleOpenAgentSettings = () => {
    const st = useAgentStore.getState();
    const target =
      st.assistants.find((a: any) => a.id === st.activeFolderId) ?? st.assistants[0] ?? null;
    if (target) st.setEditingAssistant({ ...target });
    st.setShowAssistantSettings(true);
  };

  const recentChats = useMemo(() => {
    return [...(chats ?? [])]
      .filter((c: any) => c && c.id && c.kind !== 'channel')
      .sort((a: any, b: any) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
      .slice(0, 25);
  }, [chats]);

  const navItems = [
    {
      id: 'chat',
      label: 'Chat',
      icon: MessageSquare,
      active: isChatView,
      onClick: goToChat,
    },
    {
      id: 'knowledge-graph',
      label: 'Knowledge Base',
      icon: Database,
      active: activeToolId === 'knowledge-graph',
      onClick: () => openOrFocusTool('knowledge-graph', 'Knowledge Base'),
    },
    {
      id: 'doc',
      label: 'Documents',
      icon: FileText,
      active: activeToolId === 'doc',
      onClick: () => openOrFocusTabType('doc', 'Untitled Doc'),
    },
    {
      id: 'code-canvas',
      label: 'Create App',
      icon: Code2,
      active: activeToolId === 'code-canvas',
      onClick: () => openOrFocusTabType('code-canvas', 'Untitled Canvas'),
    },
    {
      id: 'planner',
      label: 'To-Do',
      icon: CheckSquare,
      active: activeToolId === 'planner',
      onClick: () => openOrFocusTool('planner', 'To-Do'),
    },
    {
      id: 'activity',
      label: 'Activity',
      icon: Activity,
      active: activeToolId === 'activity',
      onClick: () => openOrFocusTool('activity', 'Activity'),
    },
  ];

  if (collapsed) {
    return (
      <aside className="w-[56px] h-full bg-base border-r border-edge flex flex-col items-center py-2.5 gap-1 shrink-0 select-none z-20">
        <button
          onClick={() => setCollapsed(false)}
          className="w-9 h-9 rounded-lg flex items-center justify-center text-ink-3 hover:text-ink hover:bg-wash transition-colors mb-1"
          title="Expand sidebar"
        >
          <PanelLeftOpen className="w-4 h-4" />
        </button>
        <button
          onClick={handleNewChat}
          className="w-9 h-9 rounded-lg bg-panel-2 border border-edge hover:bg-wash text-ink flex items-center justify-center transition-colors mb-2"
          title="New Chat"
        >
          <Plus className="w-4 h-4" />
        </button>
        {navItems.map(item => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              onClick={item.onClick}
              title={item.label}
              className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
                item.active
                  ? 'bg-wash text-ink'
                  : 'text-ink-3 hover:text-ink hover:bg-wash/60'
              }`}
            >
              <Icon className={`w-4 h-4 ${item.active ? 'text-accent' : ''}`} />
            </button>
          );
        })}
        <div className="mt-auto flex flex-col items-center gap-1 pt-2 border-t border-edge w-full px-2">
          <button
            onClick={handleOpenAgentSettings}
            title="Agent Settings"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-ink-3 hover:text-ink hover:bg-wash/60 transition-colors"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
          <button
            onClick={() => openOrFocusTool('settings', 'Settings')}
            title="Settings"
            className={`w-9 h-9 rounded-lg flex items-center justify-center transition-colors ${
              activeToolId === 'settings'
                ? 'bg-wash text-ink'
                : 'text-ink-3 hover:text-ink hover:bg-wash/60'
            }`}
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="w-[232px] h-full bg-base border-r border-edge flex flex-col shrink-0 select-none z-20">
      {/* Top brand + space switcher */}
      <div className="h-12 px-3 flex items-center justify-between gap-1 shrink-0">
        <div className="relative min-w-0 flex-1">
          <button
            onClick={() => setShowSpaceMenu(v => !v)}
            className="flex items-center gap-2 px-1.5 py-1 rounded-lg hover:bg-wash transition-colors max-w-full"
            title="Switch Space"
          >
            <span className="w-6 h-6 rounded-md bg-panel-2 border border-edge flex items-center justify-center text-ink shrink-0">
              <DocentMark className="w-3.5 h-3.5" />
            </span>
            <span className="text-[13.5px] font-semibold tracking-tight text-ink truncate">
              Docent
            </span>
            {activeSpace?.name && activeSpace.name !== 'Personal' && (
              <span className="text-[11px] text-ink-3 truncate">· {activeSpace.name}</span>
            )}
            <ChevronDown className="w-3 h-3 text-ink-3 shrink-0" />
          </button>

          {showSpaceMenu && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowSpaceMenu(false)} />
              <div className="absolute top-full left-0 mt-1.5 w-56 z-50 rounded-xl border border-edge-2 bg-panel-2 shadow-2xl overflow-hidden py-1">
                <div className="px-3 py-1.5 text-[11px] font-medium text-ink-3 flex items-center gap-1.5">
                  <Layers className="w-3 h-3" /> Spaces
                </div>
                {spaces
                  .filter(s => s.kind === 'space')
                  .map(space => (
                    <button
                      key={space.id}
                      onClick={() => {
                        useSpaceStore.getState().setActiveSpaceId(space.id);
                        setShowSpaceMenu(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-[13px] transition-colors ${
                        activeSpaceId === space.id
                          ? 'bg-wash text-ink font-medium'
                          : 'text-ink-2 hover:bg-wash/70 hover:text-ink'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          activeSpaceId === space.id ? 'bg-accent' : 'bg-ink-3/50'
                        }`}
                      />
                      <span className="truncate">{space.name}</span>
                    </button>
                  ))}
                <div className="border-t border-edge my-1" />
                <button
                  onClick={() => {
                    useUIStore.getState().openSpaceWizard();
                    setShowSpaceMenu(false);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-[12.5px] text-ink-2 hover:text-ink hover:bg-wash/70 transition-colors"
                >
                  <Plus className="w-3.5 h-3.5 text-ink-3" />
                  New space
                </button>
              </div>
            </>
          )}
        </div>

        <button
          onClick={() => setCollapsed(true)}
          className="p-1.5 rounded-md text-ink-3 hover:text-ink hover:bg-wash transition-colors shrink-0"
          title="Collapse sidebar"
        >
          <PanelLeftClose className="w-4 h-4" />
        </button>
      </div>

      {/* Primary actions: New Chat + ⌘K */}
      <div className="px-2.5 pb-3 flex items-center gap-1.5 shrink-0">
        <button
          onClick={handleNewChat}
          className="flex-1 h-8 px-2.5 rounded-lg bg-panel-2 hover:bg-wash border border-edge text-[12.5px] font-medium text-ink flex items-center gap-2 transition-colors"
        >
          <Plus className="w-3.5 h-3.5 text-ink-2" />
          <span>New chat</span>
        </button>
        <button
          onClick={() => window.dispatchEvent(new CustomEvent('forge:open-cmdk'))}
          className="h-8 px-2 rounded-lg bg-panel-2 hover:bg-wash border border-edge text-[11px] font-medium text-ink-3 hover:text-ink flex items-center gap-1 transition-colors"
          title="Search everything (⌘K)"
        >
          <Search className="w-3.5 h-3.5" />
          <span>⌘K</span>
        </button>
      </div>

      {/* Core navigation */}
      <nav aria-label="Workspace" className="px-2 space-y-0.5 shrink-0">
        {navItems.map(item => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              onClick={item.onClick}
              aria-current={item.active ? 'page' : undefined}
              className={`w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[13px] font-medium transition-colors ${
                item.active
                  ? 'bg-wash text-ink'
                  : 'text-ink-2 hover:text-ink hover:bg-wash/60'
              }`}
            >
              <Icon
                className={`w-[15px] h-[15px] shrink-0 ${
                  item.active ? 'text-accent' : 'text-ink-3'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Recent chats */}
      <div className="flex-1 min-h-0 flex flex-col mt-3 pt-3 border-t border-edge">
        <div className="px-4 pb-1.5 text-[11px] font-medium text-ink-3 shrink-0">Recent</div>
        <div className="flex-1 overflow-y-auto px-2 space-y-0.5 custom-scrollbar">
          {recentChats.length === 0 ? (
            <div className="px-2.5 py-2 text-[12px] text-ink-3/70">No conversations yet</div>
          ) : (
            recentChats.map((chat: any) => {
              const isSelected = isChatView && activeChatId === chat.id;
              return (
                <div
                  key={chat.id}
                  className={`group flex items-center gap-1.5 h-8 px-2.5 rounded-lg transition-colors ${
                    isSelected
                      ? 'bg-wash text-ink'
                      : 'text-ink-2 hover:text-ink hover:bg-wash/60'
                  }`}
                >
                  <button
                    onClick={() => {
                      setActiveChatId(chat.id);
                      goToChat();
                    }}
                    className="flex-1 min-w-0 text-left text-[12.5px] truncate"
                    title={chat.name || 'Untitled chat'}
                  >
                    {chat.name || 'Untitled chat'}
                  </button>
                  <button
                    onClick={e => {
                      e.stopPropagation();
                      setChats(prev => prev.filter((c: any) => c.id !== chat.id));
                      if (activeChatId === chat.id) setActiveChatId(null);
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded text-ink-3 hover:text-danger transition-opacity shrink-0"
                    title="Delete chat"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Pinned utility footer */}
      <div className="p-2 border-t border-edge space-y-0.5 shrink-0">
        <button
          onClick={handleOpenAgentSettings}
          className="w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] font-medium text-ink-2 hover:text-ink hover:bg-wash/60 transition-colors"
        >
          <SlidersHorizontal className="w-[15px] h-[15px] text-ink-3 shrink-0" />
          <span className="truncate">Agent Settings</span>
        </button>
        <button
          onClick={() => openOrFocusTool('settings', 'Settings')}
          aria-current={activeToolId === 'settings' ? 'page' : undefined}
          className={`w-full h-8 px-2.5 rounded-lg flex items-center gap-2.5 text-[12.5px] font-medium transition-colors ${
            activeToolId === 'settings'
              ? 'bg-wash text-ink'
              : 'text-ink-2 hover:text-ink hover:bg-wash/60'
          }`}
        >
          <Settings
            className={`w-[15px] h-[15px] shrink-0 ${
              activeToolId === 'settings' ? 'text-accent' : 'text-ink-3'
            }`}
          />
          <span className="truncate">Settings</span>
        </button>
      </div>
    </aside>
  );
};
