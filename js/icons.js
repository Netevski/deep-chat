/**
 * Иконки и пустые состояния: статические SVG-строки без состояния приложения.
 */

export const ICONS = {
  lore: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H11v16H5.5A1.5 1.5 0 0 1 4 18.5Z"/><path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H13v16h5.5a1.5 1.5 0 0 0 1.5-1.5Z"/></svg>',
  character: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',
  notes: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M6 3h9l4 4v14H6z"/><path d="M9 9h6M9 13h6M9 17h4"/></svg>',
  map: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3Z"/><path d="M9 3v15M15 6v15"/></svg>',
  quests: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/></svg>',
  world: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></svg>',
  inv: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h14l-1 12H6Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>',
  dice: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3"/><circle cx="9" cy="9" r="1" fill="currentColor"/><circle cx="15" cy="15" r="1" fill="currentColor"/><circle cx="15" cy="9" r="1" fill="currentColor"/><circle cx="9" cy="15" r="1" fill="currentColor"/></svg>',
  combat: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="m5 19 6-6M14 5l5 5M9 4l11 11M4 9l11 11"/></svg>',
  notebook: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M5 4h14v16H5z"/><path d="M9 4v16M12 8h4M12 12h4"/></svg>',
  assistant: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 6h16v10H9l-5 4z"/><path d="M8 10h8M8 13h5"/></svg>',
  cfg: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>',
  edit: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13"/></svg>',
  pin: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M9 4h6l-1 6 4 3v2H6v-2l4-3z"/><path d="M12 15v6"/></svg>',
  eye: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 3l18 18M10.6 6.2A10 10 0 0 1 22 12c-1 1.6-2.6 3.2-4.4 4.3M6.1 7.7C4.2 8.9 2.8 10.5 2 12c1.4 2.7 5 7 10 7 1.6 0 3-.4 4.3-1"/></svg>',
};

function ico(name) { return ICONS[name] || ''; }

function emptyArt(kind) {
  const art = {
    chat: '<svg viewBox="0 0 120 90" width="120" height="90" fill="none" stroke="currentColor" stroke-width="2" opacity=".55"><rect x="18" y="18" width="84" height="48" rx="12"/><path d="M38 66l-6 14 18-10"/><circle cx="46" cy="42" r="3"/><circle cx="60" cy="42" r="3"/><circle cx="74" cy="42" r="3"/></svg>',
    lore: '<svg viewBox="0 0 120 90" width="120" height="90" fill="none" stroke="currentColor" stroke-width="2" opacity=".55"><path d="M22 18h34v54H22zM64 18h34v54H64z"/><path d="M30 30h18M30 38h18M72 30h18M72 38h18"/></svg>',
    quests: '<svg viewBox="0 0 120 90" width="120" height="90" fill="none" stroke="currentColor" stroke-width="2" opacity=".55"><circle cx="60" cy="45" r="26"/><circle cx="60" cy="45" r="12"/><path d="M60 12v8M60 70v8M27 45h8M85 45h8"/></svg>',
    map: '<svg viewBox="0 0 120 90" width="120" height="90" fill="none" stroke="currentColor" stroke-width="2" opacity=".55"><path d="M18 24l28-10 28 10 28-10v52l-28 10-28-10-28 10z"/><path d="M46 14v52M74 24v52"/></svg>',
    pins: '<svg viewBox="0 0 120 90" width="120" height="90" fill="none" stroke="currentColor" stroke-width="2" opacity=".55"><path d="M60 14c-12 0-20 8-20 18 0 14 20 30 20 30s20-16 20-30c0-10-8-18-20-18z"/><circle cx="60" cy="32" r="7"/></svg>',
    search: '<svg viewBox="0 0 120 90" width="120" height="90" fill="none" stroke="currentColor" stroke-width="2" opacity=".55"><circle cx="54" cy="40" r="20"/><path d="M69 55l14 14"/></svg>',
    dice: '<svg viewBox="0 0 120 90" width="120" height="90" fill="none" stroke="currentColor" stroke-width="2" opacity=".55"><rect x="38" y="18" width="44" height="44" rx="10"/><circle cx="50" cy="30" r="3"/><circle cx="70" cy="30" r="3"/><circle cx="60" cy="40" r="3"/><circle cx="50" cy="50" r="3"/><circle cx="70" cy="50" r="3"/></svg>',
  };
  return '<div class="empty-art">' + (art[kind] || art.chat) + '</div>';
}


export { ico, emptyArt };
