import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./src/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // WhatsApp/Telegram-inspired chat palette
        chat: {
          bg: "var(--chat-bg)",
          panel: "var(--chat-panel)",
          header: "var(--chat-header)",
          bubbleOut: "var(--bubble-out)",
          bubbleIn: "var(--bubble-in)",
          accent: "var(--accent)",
          accentText: "var(--accent-text)",
        },
        border: "var(--border)",
        muted: "var(--muted)",
        fg: "var(--fg)",
      },
      fontFamily: {
        sans: ["var(--font-app)", "system-ui", "sans-serif"],
      },
      keyframes: {
        "fade-in": {
          from: { opacity: "0", transform: "translateY(4px)" },
          to: { opacity: "1", transform: "translateY(0)" },
        },
        "slide-in": {
          from: { transform: "translateX(100%)" },
          to: { transform: "translateX(0)" },
        },
      },
      animation: {
        "fade-in": "fade-in 0.18s ease-out",
        "slide-in": "slide-in 0.22s ease-out",
      },
    },
  },
  plugins: [],
};

export default config;
