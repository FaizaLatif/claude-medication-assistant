// The frame of the app: the current screen, and the tab bar at the bottom.
import { useEffect, useState, type ReactNode } from "react";
import { ChatScreen, loadBubbles, saveBubbles, type Bubble } from "./ChatScreen";
import { MedicinesScreen } from "./MedicinesScreen";
import { TodayScreen } from "./TodayScreen";

type Tab = "today" | "chat" | "medicines";

// Simple line icons (drawn with SVG, so no icon package is needed).
const ICONS: Record<Tab, ReactNode> = {
  today: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
    </svg>
  ),
  chat: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 5h16v11H9l-5 4z" />
    </svg>
  ),
  medicines: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="8" width="18" height="8" rx="4" /><path d="M12 8v8" />
    </svg>
  ),
};

const TABS: { id: Tab; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "chat", label: "Chat" },
  { id: "medicines", label: "Medicines" },
];

export function App() {
  const [tab, setTab] = useState<Tab>("today"); // Today is the default screen
  // The chat bubbles live HERE (not in ChatScreen), so they stay when I switch tabs.
  const [bubbles, setBubbles] = useState<Bubble[]>(loadBubbles);
  useEffect(() => saveBubbles(bubbles), [bubbles]);

  return (
    <div className="app">
      <main className="screen">
        {tab === "today" && <TodayScreen onOpenChat={() => setTab("chat")} />}
        {tab === "chat" && <ChatScreen bubbles={bubbles} setBubbles={setBubbles} />}
        {tab === "medicines" && <MedicinesScreen />}
      </main>

      <nav className="tabbar" aria-label="Screens">
        {TABS.map((t) => (
          <button
            key={t.id}
            className="tab"
            aria-current={tab === t.id ? "page" : undefined}
            onClick={() => setTab(t.id)}
          >
            {ICONS[t.id]}
            <span>{t.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
